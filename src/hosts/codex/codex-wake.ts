import type { Store } from '../../storage/store.js';
import type { Endpoint, Peer } from '../../types.js';
import {describeError} from '../../shared/errors.js';
import {redactDiagnosticText} from '../../shared/diagnostic-redaction.js';

export const CODEX_WAKE_RETRY_MS=30000,CODEX_WAKE_MAX_ATTEMPTS=3;
interface WakeReservation {scope:string;anchor:string;attempts:number;at:number;error?:string;exhausted?:boolean;turnId?:string;completed?:true}
interface WakeSubmission {scope:string;completed:Set<string>}

/** Computes the wake reservation isolation scope for a Codex peer endpoint. */
export function codexWakeScope(peer:Peer,endpoint:Endpoint,pair:Pick<{id:string},'id'>):string{
  return JSON.stringify([pair.id,peer.sessionId,endpoint.epoch,endpoint.bindingEpoch]);
}

export class CodexWakeSignals {
  private active=new Map<string,WakeSubmission>();
  constructor(private store:Store,private now=Date.now){}
  status(peerId:string):WakeReservation|undefined{return this.store.setting<WakeReservation>('codexWake:'+peerId);}
  pending(peerId:string):WakeReservation|undefined{
    const value=this.status(peerId);
    if(value&&!value.completed)return value;
  }
  inFlight(peerId:string):boolean{return this.active.has(peerId);}
  pendingTurnIds(peerId:string,scope:string):string[]{
    const wake=this.pending(peerId);
    return wake?.scope===scope&&wake.turnId?[wake.turnId]:[];
  }
  complete(peerId:string,scope:string,turnId:string):boolean{
    if(!turnId)return false;
    const active=this.active.get(peerId);
    if(active?.scope===scope)active.completed.add(turnId);
    const wake=this.pending(peerId);
    if(!wake||wake.scope!==scope||wake.turnId!==turnId)return false;
    this.store.transaction(()=>{
      this.store.setSetting('codexWake:'+peerId,{...wake,completed:true});
      this.store.event('wake.completed',{peerId,turnId});
    });
    return true;
  }
  private disposition(previous:WakeReservation|undefined,scope:string,anchor:string):'fresh'|'retry'|'waiting'|'exhaust'|'exhausted'{
    if(previous?.scope!==scope||previous.anchor!==anchor)return'fresh';
    if(previous.exhausted)return'exhausted';
    if(this.now()-previous.at<CODEX_WAKE_RETRY_MS)return'waiting';
    return previous.attempts>=CODEX_WAKE_MAX_ATTEMPTS?'exhaust':'retry';
  }
  ready(peerId:string,scope:string,anchor:string):boolean{
    if(this.active.has(peerId))return false;
    const state=this.disposition(this.status(peerId),scope,anchor);
    return state!=='waiting'&&state!=='exhausted';
  }
  clear(peerId:string):void{if(this.status(peerId))this.store.setSetting('codexWake:'+peerId,null);}
  restartCandidate(peerId:string,scope:string):WakeReservation|undefined{
    const value=this.pending(peerId);
    if(!this.active.has(peerId)&&value?.scope===scope&&value.attempts===1&&value.error===undefined&&!value.exhausted)return value;
  }
  settleQuiesced(peerId:string,expected:WakeReservation):boolean{
    const current=this.restartCandidate(peerId,expected.scope);
    if(!current||current.anchor!==expected.anchor||current.at!==expected.at||current.turnId!==expected.turnId)return false;
    this.clear(peerId);this.store.event('wake.quiesced',{peerId,attempts:current.attempts,turnId:current.turnId});return true;
  }
  async signal(peerId:string,scope:string,anchor:string,submit:(accepted:(turnId:string)=>void)=>Promise<void|false>):Promise<void>{
    if(this.active.has(peerId))return;
    const work:WakeSubmission={scope,completed:new Set()};
    this.active.set(peerId,work);
    try{
      const previous=this.status(peerId),state=this.disposition(previous,scope,anchor);
      if(state==='waiting'||state==='exhausted')return;
      if(state==='exhaust'){
        this.store.setSetting('codexWake:'+peerId,{...previous!,exhausted:true});this.store.event('wake.exhausted',{peerId,anchor,attempts:previous!.attempts});
        return;
      }
      const reservation:WakeReservation={scope,anchor,attempts:state==='retry'?previous!.attempts+1:1,at:this.now()};
      this.store.setSetting('codexWake:'+peerId,reservation);
      const isPending=()=>{
        const value=this.status(peerId);
        return value?.scope===scope&&value.anchor===anchor&&value.at===reservation.at&&!value.completed?value:undefined;
      };
      try{
        const accepted=(turnId:string)=>{
          const value=isPending();if(!turnId||!value||value.turnId||this.active.get(peerId)!==work)return;
          this.store.setSetting('codexWake:'+peerId,{...value,turnId});
          if(work.completed.has(turnId))this.complete(peerId,scope,turnId);
        };
        if(await submit(accepted)===false&&isPending())this.store.setSetting('codexWake:'+peerId,previous??null);
      }
      catch(error){
        const value=isPending();if(!value)return;
        const detail=redactDiagnosticText(describeError(error)).slice(0,1200);
        this.store.setSetting('codexWake:'+peerId,{...value,error:detail});
        this.store.event('wake.unknown',{peerId,error:detail});
      }
    }finally{this.active.delete(peerId);}
  }
}
