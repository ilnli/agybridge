import { z } from 'zod';
import type { Store } from '../../storage/store.js';
import {BridgeError,DeliveryError,describeError} from '../../shared/errors.js';
import {type BridgeConfig,type ModelProfile,type Peer} from '../../types.js';
import { captureFrozenProfile, freezesProfile, profileFields, resolveProfileDefaults, type ProfileField, type ProfileSources } from './frozen-profile.js';
import { TAKEOVER_PERMISSION_TOOL_TEXT } from '../recovery/takeover-permission-copy.js';
import { sameServiceTier, serviceTierNotice } from '../../hosts/codex/codex-service-tier.js';
import { hostControlResult } from '../../shared/host-control-error.js';

export const modelProfileSchema=z.object({model:z.string().trim().min(1).optional(),effort:z.union([z.string().trim().min(1),z.number().finite().nonnegative()]).optional()});
export const modelProfileEffortJson={type:['string','number'],minimum:0};
export const codexProfileSchema=modelProfileSchema.extend({serviceTier:z.string().min(1).optional()});
export const partnerProfileAction=z.enum(['get','set','reset','keep','restore']).default('get');
export const PARTNER_PROFILE_TOOL={name:'partner_profile',description:'view/change model + effort of your current partner (agybridge-owned bg only; user windows refused). set: model and/or effort, any value host accepts (no list; strengths/cost: partner skill). never interrupts: busy -> pending, applied at idle. result = effective (host-reported) + requested + status + delivery_held. host rejects -> partner keeps current profile; pending, mismatch, or unverified settings reported in status only (delivery not held). model switch resets partner prompt cache -> switch only for real reason. reset: drop member choice, live profile kept. global defaults: config propose (user confirms). '+TAKEOVER_PERMISSION_TOOL_TEXT,inputSchema:{type:'object' as const,properties:{action:{type:'string',enum:partnerProfileAction.unwrap().options},change_id:{type:'string'},model:{type:'string'},effort:modelProfileEffortJson},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}};
export interface PartnerProfileIntent {
  requested:ModelProfile;source:'defaults'|'explicit';status:'pending'|'applied'|'failed'|'unknown';
  at:number;sessionId?:string;capture?:boolean;captureEffort?:false;explicitFields?:ProfileField[];sources?:ProfileSources;context?:string;failedAt?:number;blocked?:boolean;resolved?:ModelProfile;error?:{code:string;message:string};warnings?:string[];
  effectiveAtRequest?:ProfileObservation;
}
export type EffectiveModelProfile=Omit<ModelProfile,'serviceTier'>&{requestedModel?:string;serviceTier?:string|null};
const key=(peer:Peer)=>'partnerProfile:'+peer.id;
type ProfileObservation={model?:string|null;effort?:string|number|null;serviceTier?:string|null};
export const profileMatches=(wanted:ModelProfile,actual:ProfileObservation)=>profileFields.every(field=>wanted[field]===undefined||(field==='serviceTier'?sameServiceTier(wanted.serviceTier,actual.serviceTier):wanted[field]===actual[field]));

const verificationProfile=(peer:Peer,wanted:ModelProfile)=>peer.host==='codex'?{model:wanted.model,effort:wanted.effort}:wanted;

const retainsVerification=(peer:Peer,intent:PartnerProfileIntent)=>peer.host==='codex'&&intent.requested.serviceTier!==undefined&&intent.context!==undefined;
export const hasProfile=(profile:ModelProfile)=>profileFields.some(field=>profile[field]!==undefined);
const rejected=(code:string)=>['-32600','-32601','-32602','profile_change_unsupported','agy_control_rejected','claude_control_rejected'].includes(code);
const verificationMessage=(peer:Peer)=>`后台搭档实际用的模型、推理强度或服务档位和所选的不一致，消息继续投递。运行 agybridge status 核对，或用 agybridge partner-profile ${peer.host} --reset 清除这个搭档的单独选择。`;
export function profileChangeFailure(error:unknown,submitted:boolean,accepted=false):DeliveryError{
  const failure=error as {code?:unknown;phase?:string;uncertain?:boolean},code=String(failure.code??'profile_change_failed');
  const uncertain=submitted&&(accepted||failure.uncertain===true||failure.phase==='enqueue'||failure.phase!=='prepare'&&!rejected(code));
  return Object.assign(new DeliveryError(code,describeError(error),uncertain),{phase:uncertain?'enqueue':'prepare'});
}

export class PartnerProfiles {
  constructor(private store:Store,private home:string,private config:BridgeConfig){}
  intent(peer:Peer):PartnerProfileIntent|undefined{
    const saved=this.store.setting<PartnerProfileIntent>(key(peer))??undefined;
    if(saved?.status==='failed'&&peer.host==='agy'&&saved.error?.code==='agy_profile_unverified'){
      const intent:PartnerProfileIntent={...saved,status:'unknown',blocked:false,failedAt:undefined};
      this.store.setSetting(key(peer),intent);return intent;
    }
    return saved;
  }
  warnings():string[]{return this.store.peers().flatMap(peer=>(this.intent(peer)?.warnings??[]).map(warning=>`${peer.id}：${warning}`));}
  requested(peer:Peer):ModelProfile{return this.intent(peer)?.requested??{};}
  launchError(peer:Peer,error:unknown):unknown{
    const intent=this.intent(peer),model=intent?.requested.model;
    if(peer.sessionId||intent?.sources?.model!=='recommended'||!model)return error;
    const failure=error as {code?:unknown;exitCode?:number},native=hostControlResult(error);
    const text=String(native?.code===1?native.stderr:describeError(error)).trim();
    if(peer.host==='codex'&&/service[_ -]?tier/i.test(text))return error;
    const explicit=['model_not_found','model_not_available','model_not_supported'].includes(String(failure.code));
    const nativeRejected=failure.exitCode===1||String(failure.code)==='-32602';
    const reason=text.split(/\r?\n/).find(line=>line.includes(model)&&/\b(?:unknown model|invalid model|unsupported model|model(?:\s+.*?)?\s+(?:is\s+)?(?:not found|not available|not supported|unavailable|does not exist))\b/i.test(line));
    if(!explicit&&!(nativeRejected&&reason))return error;
    const detail=native?native.diagnostic(reason??text):reason??text;
    return new BridgeError('recommended_model_unavailable',`agybridge 推荐的模型 ${model} 在当前模型服务里用不了（${detail.slice(0,300)}）。可以让 AI 新建时指定别的模型，或在终端运行 agybridge config set partners.${peer.host}.profile_source host 改用你自己的配置。`);
  }
  context(peer:Peer):string{const endpoint=this.store.endpoint(peer.id);return JSON.stringify([peer.sessionId,endpoint?.epoch,endpoint?.pid,endpoint?.procStart]);}
  clear(peer:Peer):void{this.store.setSetting(key(peer),null);}
  waiting(peer:Peer,error:unknown):void{const intent=this.intent(peer);if(intent)this.store.setSetting(key(peer),{...intent,error:{code:String((error as BridgeError).code??'profile_unverified'),message:describeError(error)}});}
  initialize(peer:Peer):void{
    if(peer.owner!=='nxbridge'||peer.sessionId||this.intent(peer))return;
    const {profile:requested,sources}=resolveProfileDefaults(this.home,this.config,peer.host,{},peer.orchestratorRole);
    this.store.setSetting(key(peer),{requested,sources,source:'defaults',status:'pending',...(!peer.orchestratorRole&&freezesProfile(this.config,peer.host)?{capture:true}:{}),at:Date.now()} satisfies PartnerProfileIntent);
  }
  set(peer:Peer,profile:ModelProfile,reset=false):void{
    const old=this.intent(peer),changed=profileFields.filter(field=>profile[field]!==undefined);
    const defaults=!peer.sessionId&&(reset||!old)?resolveProfileDefaults(this.home,this.config,peer.host,reset?{}:profile,peer.orchestratorRole):{profile:reset?{}:old?.requested??{},sources:reset?{}:old?.sources??{}};
    const requested={...defaults.profile,...(reset?{}:profile)},explicitFields=reset?[]:[...new Set([...(old?.explicitFields??[]),...changed])];
    const sources:ProfileSources={...defaults.sources,...Object.fromEntries(explicitFields.map(field=>[field,'explicit']))};
    const retained=peer.sessionId&&peer.host==='codex'&&!reset&&changed.length===1&&changed[0]==='serviceTier'&&old?.context!==undefined&&!this.needsVerification(peer,old)
      ? {context:old.context,...(old.resolved?{resolved:{...old.resolved,...profile}}:{})}:{};
    const effectiveAtRequest=Object.fromEntries(profileFields.filter(field=>peer[field]!==undefined).map(field=>[field,peer[field]]));
    this.store.setSetting(key(peer),{requested,sources,explicitFields,source:reset?'defaults':'explicit',status:hasProfile(requested)?'pending':'applied',at:Math.max(Date.now(),(old?.at??0)+1),effectiveAtRequest,...(peer.sessionId?{sessionId:peer.sessionId}:{}),...(!peer.sessionId&&!peer.orchestratorRole&&freezesProfile(this.config,peer.host)&&!explicitFields.includes('model')?{capture:true,...(explicitFields.includes('effort')?{captureEffort:false as const}:{})}:{}),...retained} satisfies PartnerProfileIntent);
  }
  syncConfiguration():void{
    for(const peer of this.store.peers()){const intent=this.intent(peer);if(intent?.capture&&!freezesProfile(this.config,peer.host))this.store.setSetting(key(peer),{...intent,capture:false});}
  }
  observed(peer:Peer,observation?:ProfileObservation):void{
    const intent=this.intent(peer);if(!intent||peer.owner!=='nxbridge')return;
    let changed=false;
    if(intent.capture&&observation?.model){
      captureFrozenProfile(this.home,this.config,peer.host,{model:observation.model,...(intent.captureEffort!==false&&observation.effort!==undefined&&observation.effort!==null?{effort:observation.effort}:{})});
      if(intent.captureEffort===false||observation.effort!==undefined&&observation.effort!==null){intent.capture=false;changed=true;}
    }
    const expected=intent.resolved??intent.requested;
    if((intent.status==='pending'||intent.status==='unknown'||intent.status==='failed'&&intent.blocked)&&observation&&profileMatches(expected,observation)){intent.status='applied';intent.resolved={...expected};intent.sessionId=peer.sessionId??undefined;intent.error=undefined;intent.blocked=false;changed=true;}
    const required=verificationProfile(peer,expected);
    if((intent.status==='applied'||retainsVerification(peer,intent))&&hasProfile(expected)&&observation&&profileMatches(required,observation)){const context=this.context(peer);if(intent.context!==context){intent.context=context;changed=true;}}
    if(changed)this.store.setSetting(key(peer),intent);
  }
  applied(peer:Peer,actual:EffectiveModelProfile):void{
    const intent=this.intent(peer);if(!intent)return;
    const expected={...(intent.resolved??intent.requested),...(intent.requested.model!==undefined&&actual.requestedModel===intent.requested.model&&actual.model?{model:actual.model}:{})};
    this.store.updatePeer(peer.id,Object.fromEntries(profileFields.filter(field=>actual[field]!==undefined).map(field=>[field,actual[field]])));
    const required=verificationProfile(peer,expected),mismatch=profileFields.some(field=>actual[field]!==undefined&&actual[field]!==null&&required[field]!==undefined&&!profileMatches({[field]:required[field]},actual));
    const resolved={...expected,...Object.fromEntries(profileFields.filter(field=>actual[field]!==undefined&&actual[field]!==null).map(field=>[field,actual[field]]))};
    const warnings=(intent.warnings??[]).filter(warning=>warning!==verificationMessage(peer));
    if(mismatch)warnings.push(verificationMessage(peer));
    this.store.setSetting(key(peer),{...intent,status:'applied',resolved,warnings:warnings.length?warnings:undefined,sessionId:peer.sessionId??undefined,context:this.context(peer),blocked:false,failedAt:undefined,error:undefined});
    this.observed(this.store.peer(peer.id),actual);
  }
  failed(peer:Peer,error:unknown):void{
    const intent=this.intent(peer),code=String((error as BridgeError).code??'profile_change_failed');
    if(!intent)return;
    if(code==='profile_verification_failed'){
      this.store.setSetting(key(peer),{...intent,status:'applied',context:this.context(peer),blocked:false,error:undefined,failedAt:undefined,
        warnings:[...new Set([...(intent.warnings??[]),verificationMessage(peer)])]});
      return;
    }
    const failure=error as {uncertain?:boolean};
    if(peer.host==='agy'&&(code==='agy_profile_unverified'||failure.uncertain===true)){
      this.store.setSetting(key(peer),{...intent,status:'unknown',blocked:false,failedAt:undefined,error:{code,message:describeError(error)}});
      return;
    }
    this.store.setSetting(key(peer),{...intent,status:'failed',failedAt:Date.now(),blocked:failure.uncertain??!rejected(code),error:{code,message:describeError(error)}});
  }
  pendingUpdate(peer:Peer,intent:PartnerProfileIntent):ModelProfile{
    return retainsVerification(peer,intent)?{serviceTier:intent.requested.serviceTier}:intent.requested;
  }
  needsReconciliation(peer:Peer,intent:PartnerProfileIntent):boolean{
    if(intent.status==='applied')return intent.context!==this.context(peer);
    if(intent.status==='unknown')return false;
    return intent.status==='failed'&&(intent.blocked!==false||this.needsVerification(peer,intent));
  }
  private needsVerification(peer:Peer,intent:PartnerProfileIntent):boolean{
    const required=verificationProfile(peer,intent.resolved??intent.requested);
    if(!hasProfile(required))return false;
    if(intent.status==='applied')return intent.context!==this.context(peer);
    const retained=retainsVerification(peer,intent);
    if(intent.status==='failed'&&intent.blocked===false&&!retained)return false;
    return !retained||intent.error?.code==='profile_verification_failed'||intent.context!==this.context(peer)||!profileMatches(required,peer);
  }
  verificationPending(peer:Peer):boolean{
    if(peer.owner!=='nxbridge')return false;
    const intent=this.intent(peer);
    return !!intent&&intent.status!=='unknown'&&intent.error?.code!=='profile_verification_failed'&&this.needsVerification(peer,intent);
  }
  blocks(_peer:Peer):boolean{
    return false;
  }
  view(peer:Peer){
    const intent=this.intent(peer),fields=profileFields.filter(field=>peer[field]!==undefined);
    const legacyMismatch=intent?.error?.code==='profile_verification_failed';
    const sources=Object.fromEntries(fields.filter(field=>intent?.requested[field]===undefined).map(field=>[field,'host']));
    const notice=peer.host==='codex'&&intent?.status==='applied'?serviceTierNotice(intent.requested.serviceTier,peer.serviceTier):undefined;
    return{effective:Object.fromEntries(fields.map(field=>[field,peer[field]])),sources:{...sources,...intent?.sources},delivery_held:false,verification_pending:this.verificationPending(peer),...(notice?{tier_notice:notice}:{}),...(intent?{requested:intent.requested,status:legacyMismatch?'applied' as const:intent.status,source:intent.source,at:intent.at,...(intent.error&&!legacyMismatch?{error:intent.error}:{}),...(legacyMismatch?{warnings:[...new Set([...(intent.warnings??[]),verificationMessage(peer)])]}:intent.warnings?.length?{warnings:intent.warnings}:{})}:{status:'host' as const})};
  }
}
