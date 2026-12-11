import type { Store } from '../../storage/store.js';
import type { BridgeConfig, ModelProfile, Peer } from '../../types.js';
import type { CodexAdapter } from '../../hosts/codex/adapter.js';
import type { AgyAdapter } from '../../hosts/agy/adapter.js';
import { BridgeError, describeError } from '../../shared/errors.js';
import { hostingGate } from '../recovery/session-hosting.js';
import { PartnerProfiles, codexProfileSchema, hasProfile, type EffectiveModelProfile, type PartnerProfileIntent } from './partner-profile.js';
import { syncFrozenProfiles } from './frozen-profile.js';

interface ProfileEnvironment {
  readonly store:Store;
  readonly config:BridgeConfig;
  readonly adapters:{
    readonly codex:Pick<CodexAdapter,'modelProfile'|'setProfile'|'readProfile'>;
    readonly agy:Pick<AgyAdapter,'modelProfile'|'setProfile'|'readProfile'>;
  };
  readonly home:string;
}
interface ProfileLifecycle {
  stopped:boolean;enabled:boolean;preparing:boolean;restarting:boolean;retiring:boolean;takingOver:boolean;
}
interface ProfileHooks {
  lifecycle:(id:string)=>ProfileLifecycle;
  beginChange:(id:string)=>()=>void;
  pump:()=>Promise<void>;
}

export class PartnerProfileCoordination {
  readonly profiles:PartnerProfiles;
  private profileChecks=new Map<string,{intentAt:number;next:number}>();
  private profileStages=new Set<string>();
  constructor(private readonly environment:ProfileEnvironment,private readonly hooks:ProfileHooks){
    const {store,home,config,adapters}=environment;
    syncFrozenProfiles(home,config);this.profiles=new PartnerProfiles(store,home,config);this.profiles.syncConfiguration();
    const requestedProfile=(peer:Peer)=>this.profiles.requested(peer);
    adapters.codex.modelProfile=requestedProfile;
    adapters.agy.modelProfile=requestedProfile;
  }
  prune(peers:ReadonlyMap<string,unknown>):void{
    for(const id of this.profileChecks.keys())if(!peers.has(id))this.profileChecks.delete(id);
  }
  private operation(peer:Peer,intent:PartnerProfileIntent,ownRestart=false){
    const {store}=this.environment,pairId=store.pairFor(peer.id)?.id,requested=JSON.stringify(intent.requested);
    const scope=(peer:Peer)=>{const ep=store.endpoint(peer.id);return JSON.stringify([peer.sessionId,ep?.epoch,ep?.pid,ep?.procStart,ep?.address,ep?.bindingEpoch]);};
    const context=scope(peer);
    const current=(checkLifecycle=true)=>{
      const target=store.getPeer(peer.id);
      if(!target||target.owner!=='nxbridge')return;
      const pair=store.pairFor(peer.id),latest=this.profiles.intent(target);
      if(pair?.id!==pairId||scope(target)!==context||latest?.at!==intent.at||latest.status!==intent.status||JSON.stringify(latest.requested)!==requested)return;
      if(checkLifecycle){
        const state=this.hooks.lifecycle(peer.id);
        if(state.stopped||!state.enabled||!ownRestart&&state.restarting||state.retiring||state.takingOver||pair?.paused)return;
      }
      return target;
    };
    const guard=()=>{if(!current())throw new BridgeError('session_changed','设置核验期间会话、归属或所选设置已经改变。');};
    return{current,guard};
  }
  async apply(peer:Peer):Promise<void>{
    const {store,adapters}=this.environment,intent=this.profiles.intent(peer),pair=store.pairFor(peer.id),endpoint=store.endpoint(peer.id);
    if(!intent||intent.status!=='pending'||!intent.sessionId||!hasProfile(intent.requested)||peer.owner!=='nxbridge'||peer.state!=='ready'||!endpoint||!pair||pair.paused)return;
    const state=this.hooks.lifecycle(peer.id);
    if(!state.enabled||state.preparing||state.restarting||state.retiring||state.takingOver||hostingGate(store,peer))return;
    const {current,guard}=this.operation(peer,intent,true),release=this.hooks.beginChange(peer.id);
    try{
      guard();
      const actual=await adapters[peer.host].setProfile(peer,endpoint,this.profiles.pendingUpdate(peer,intent),guard);guard();
      this.profiles.applied(peer,actual);store.event('partner.profile.applied',{peerId:peer.id,sessionId:peer.sessionId,...actual});
    }catch(error){const target=current(false);if(target&&(error as BridgeError).code!=='session_busy'){
      this.profiles.failed(target,error);
      store.event('partner.profile.failed',{peerId:peer.id,error:describeError(error)});
    }}finally{release();}
  }
  async verifyInitial(peer:Peer,_wait=false):Promise<void>{
    const {store,adapters}=this.environment,intent=this.profiles.intent(peer);
    if(peer.owner!=='nxbridge'||!peer.sessionId||!intent||intent.sessionId||intent.status!=='pending'||!hasProfile(intent.requested))return;
    const operation=this.operation(peer,intent,true);
    try{
      const endpoint=store.endpoint(peer.id);if(!endpoint)return;
      const actual:EffectiveModelProfile=peer.host==='codex'
        ?await adapters.codex.readProfile(peer,endpoint,operation.guard)
        :await adapters.agy.readProfile(peer,endpoint,operation.guard);
      const current=operation.current();if(current)this.profiles.applied(current,actual);
    }catch(error){const current=operation.current();if(current){
      if((error as BridgeError).code==='profile_verification_failed')this.profiles.failed(current,error);else this.profiles.waiting(current,error);
    }}
  }
  async synchronize(id:string):Promise<void>{
    if(this.profileStages.has(id))return;
    this.profileStages.add(id);
    try{await this.verifyInitial(this.environment.store.peer(id));await this.reconcile(this.environment.store.peer(id));await this.apply(this.environment.store.peer(id));}
    finally{this.profileStages.delete(id);}
  }
  async reconcile(peer:Peer):Promise<void>{
    const {store,adapters}=this.environment,intent=this.profiles.intent(peer),endpoint=store.endpoint(peer.id),pair=store.pairFor(peer.id);
    if(!intent||!hasProfile(intent.requested)||peer.owner!=='nxbridge'||!endpoint||peer.state!=='ready'||!pair||pair.paused)return;
    const state=this.hooks.lifecycle(peer.id);
    if(!state.enabled||state.restarting||state.retiring||state.takingOver||hostingGate(store,peer)||!this.profiles.needsReconciliation(peer,intent))return;
    const operation=this.operation(peer,intent),previous=this.profileChecks.get(peer.id),now=Date.now();
    if(previous?.intentAt===intent.at&&previous.next>now)return;
    this.profileChecks.set(peer.id,{intentAt:intent.at,next:now+5000});
    try{
      operation.guard();
      const actual=peer.host==='codex'
        ?await adapters.codex.readProfile(peer,endpoint,operation.guard)
        :await adapters.agy.readProfile(peer,endpoint,operation.guard);
      const current=operation.current();if(actual&&current)this.profiles.applied(current,actual);
    }catch(error){const current=operation.current();if(current){
      if((error as BridgeError).code==='profile_verification_failed')this.profiles.failed(current,error);else this.profiles.waiting(current,error);
    }}
  }
  async command(peer:Peer,action:'get'|'set'|'reset',profile:ModelProfile):Promise<unknown>{
    if(profile.serviceTier!==undefined&&(peer.host!=='codex'||action!=='set'))throw new BridgeError('invalid_arguments','service_tier 只能用于修改 Codex 后台搭档。');
    if(action!=='get'){
      if(peer.owner!=='nxbridge')throw new BridgeError('process_owned_by_user','只能修改 agybridge 自己启动的后台搭档的模型和推理强度；你自己打开的窗口请在那个窗口里设置。');
      if(action==='set'&&!hasProfile(profile))throw new BridgeError('invalid_arguments','修改时至少要指定模型、推理强度或 Codex 服务档位其中一项。');
      this.profiles.set(peer,codexProfileSchema.parse(profile),action==='reset');await this.apply(peer);
      queueMicrotask(()=>void this.hooks.pump());
    }
    return{member_id:peer.id,host:peer.host,session_id:peer.sessionId,...this.profiles.view(this.environment.store.peer(peer.id))};
  }
}
