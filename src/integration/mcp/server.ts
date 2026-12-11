import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { VERSION } from '../../version.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrokerSession } from '../../ipc/ipc.js';
import { sameDirectory } from '../../shared/files.js';
import { agyMcpIdentity } from '../../hosts/agy/identity.js';
import { extractAgyLsConnection } from '../../hosts/agy/conversation-service.js';
import { agyProcessIdentity, codexProcessIdentity, processIdentity } from '../../process/process.js';
import { BridgeError } from '../../shared/errors.js';
import { AGY_PARTNER_INSTRUCTIONS, CODEX_PARTNER_INSTRUCTIONS } from '../instructions.js';
import { type Actor, type Host, type Peer, type RegisterInput } from '../../types.js';
import { agyHome, bridgeHome, codexHome } from '../../shared/local-paths.js';
import { currentLaunchCapture } from '../../hosts/launch-profiles.js';
import { ASK_TOOL, ANSWER_TOOL, codexAskSchema } from './questions.js';
import { modelError } from './model-error.js';
import { modelToolResult } from './model-output.js';
import { committedSendId, sendOutcome } from './send-outcome.js';
import { CONFIGURATION_TOOL } from '../../config/config-in-host.js';
import { elicitPartner } from '../../broker/pairing/pair-elicitation.js';
import { CHECKPOINT_TOOL } from '../../broker/recovery/recovery.js';
import { READ_MESSAGES_TOOL, readMessagesSchema } from '../../broker/delivery/message-history.js';
import { disabledMember, memberOffResultFor, MEMBER_CONTROL_TOOL, type MemberContext } from '../../broker/member-control.js';
import { classifyCodexPermission, codexMetadataEvidence } from '../../hosts/codex/codex-permission.js';
import { RECOVER_PARTNER_TOOL, recoverPartnerSchema } from '../../broker/recovery/managed-recovery.js';
import { PARTNER_PROFILE_TOOL, modelProfileSchema, partnerProfileAction } from '../../broker/profiles/partner-profile.js';
import { CODEX_HOOK_TOOL, McpHook } from '../hooks/mcp-hook.js';

export const WAIT_PARTNER_TOOL={
  name:'wait_partner',
  description:'Background listener for AGY foreground TUI: parks until Codex sends a reply or runtime alert, then wakes this AGY window with the message payload. Call after send_message or consult_partner when expecting a reply; never poll status or sleep in a loop.',
  inputSchema:{type:'object' as const,properties:{timeout_ms:{type:'integer',minimum:0,maximum:3600000,description:'optional timeout in ms; omit or 0 to wait indefinitely until a reply arrives'}},additionalProperties:false},
  annotations:{readOnlyHint:true,openWorldHint:false},
  _meta:{'antigravity/alwaysLoad':true},
};

const AGY_PARTNER_ROLE_PROP={
  type:'string',
  enum:['auto','plan','execute'],
  description:'AGY Orchestrator partner slot selector (dual mode): auto (phase default), plan (read-only planning Codex), or execute (execution Codex)',
} as const;

const AGY_PHASE_PROP={
  type:'string',
  enum:['plan','execute'],
  description:'explicit AGY Orchestrator phase override: plan (read-only consultation) or execute (implementation)',
} as const;

export const CONSULT_PARTNER_TOOL={
  name:'consult_partner',
  description:'Read-only planning and architecture consultation with Codex (safe in Plan Mode). Routes to the plan Codex partner in dual orchestrator mode (or attaches a plan-phase read-only envelope in single mode); call wait_partner right after when reply_expected is true.',
  inputSchema:{type:'object' as const,properties:{message:{type:'string'},reply_expected:{type:'boolean',description:'defaults to true so Codex reviews and replies before exit_plan_mode'},in_reply_to:{type:'string',description:'id of the partner msg this one answers or follows up on; omit for a new topic'},partner_role:AGY_PARTNER_ROLE_PROP},required:['message'],additionalProperties:false},
  annotations:{readOnlyHint:true,openWorldHint:false},
  _meta:{'antigravity/alwaysLoad':true},
};

export const MESSAGE_TOOLS=[
  PARTNER_PROFILE_TOOL,
  RECOVER_PARTNER_TOOL,
  MEMBER_CONTROL_TOOL,
  READ_MESSAGES_TOOL,
  {name:'send_message',description:'msg partner; returns once saved, doesnt wait read/reply; saved msgs need no resend/polling, replies/alerts come via agybridge delivery',inputSchema:{type:'object' as const,properties:{message:{type:'string'},reply_expected:{type:'boolean',description:'true for a task/question that needs a reply; omitted/false for reports or FYI'},in_reply_to:{type:'string',description:'id of the partner msg this one answers or finishes; omit for a new topic'}},required:['message'],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'status',description:'partner/link state + needs-human flags; doesnt wake partner',inputSchema:{type:'object' as const,properties:{},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'receive_messages',description:'fetch pending partner msgs; call when an agybridge notice says msgs await pickup; otherwise msgs arrive on their own, no polling',inputSchema:{type:'object' as const,properties:{},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'choose_partner',description:'open native partner picker when user wants to pair, switch, or unpair; user chooses; does not commit a choice automatically',inputSchema:{type:'object' as const,properties:{},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'select_partner',description:'commit user\'s explicit partner choice only; never choose yourself. pass selection_id + key (choose), or action: create/adopt/wait/unpair/cancel. create may include model + effort for new owned partner',inputSchema:{type:'object' as const,properties:{selection_id:{type:'string'},key:{type:'string'},action:{type:'string',enum:['choose','create','adopt','wait','unpair','cancel']},model:{type:'string'},effort:{anyOf:[{type:'string'},{type:'number',minimum:0}]}},required:['selection_id'],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
];

const ALWAYS_LOAD_AGY=new Set(['send_message','consult_partner','wait_partner','receive_messages','status','ask','answer_question','choose_partner','select_partner']);

function agyToolWithOrchestratorArgs<T extends {name:string;inputSchema:{type:'object';properties:Record<string,unknown>;required?:readonly string[];additionalProperties?:boolean}}>(tool:T):T{
  const extra:Record<string,unknown>={};
  if(['select_partner','partner_profile'].includes(tool.name))extra.service_tier={type:'string',description:'service tier for owned Codex partner (e.g. standard, priority)'};
  if(['send_message','ask','status','receive_messages','partner_profile','choose_partner'].includes(tool.name))extra.partner_role=AGY_PARTNER_ROLE_PROP;
  if(['send_message','ask','status'].includes(tool.name))extra.phase=AGY_PHASE_PROP;
  if(!Object.keys(extra).length)return tool;
  return{...tool,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema.properties,...extra}}};
}

function agyTools(){
  return [...MESSAGE_TOOLS,CONSULT_PARTNER_TOOL,WAIT_PARTNER_TOOL,ASK_TOOL,ANSWER_TOOL,CONFIGURATION_TOOL,CHECKPOINT_TOOL].map(raw=>{
    const tool=agyToolWithOrchestratorArgs(raw as {name:string;inputSchema:{type:'object';properties:Record<string,unknown>;required?:readonly string[];additionalProperties?:boolean}});
    return ALWAYS_LOAD_AGY.has(tool.name)?{...tool,_meta:{...('_meta'in tool?(tool as {_meta?:Record<string,unknown>})._meta:{}),'antigravity/alwaysLoad':true}}:tool;
  });
}

export function codexIdentity(meta:Record<string,unknown>,cwd=process.cwd(),runtime:{pid:number;procStart:string;appServer?:boolean;managedDaemon?:boolean;stdioAppServer?:boolean}={pid:process.ppid,procStart:''}):{actor:Actor;registration:RegisterInput}{
  if(typeof meta.threadId!=='string'||!meta.threadId)throw new BridgeError('unverified_identity','宿主未提供有效的 Codex threadId。');
  const threadId=meta.threadId,sessionId=typeof meta.sessionId==='string'&&meta.sessionId?meta.sessionId:undefined;
  const details=(meta['x-codex-turn-metadata']??{}) as Record<string,unknown>;
  const evidence=codexMetadataEvidence(details),permission=classifyCodexPermission(evidence);
  return{actor:{host:'codex',sessionId:threadId,callId:typeof meta.callId==='string'?meta.callId:randomUUID(),...(sessionId&&threadId!==sessionId?{via:threadId}:{}),...(typeof meta.turnId==='string'?{turnId:meta.turnId}:{})},registration:{host:'codex',sessionId:threadId,cwd,name:'Codex',kind:threadId===sessionId?'root':'unknown',permission,replyContract:1,endpoint:{mode:'embedded',address:'',epoch:`embedded:${runtime.pid}:${runtime.procStart}:${threadId}`,pid:runtime.pid,procStart:runtime.procStart,configHome:codexHome(),processKind:runtime.appServer?'app-server':'foreground',codexPermission:evidence,...(runtime.stdioAppServer?{nativeSession:{interactive:true,surface:'gui'}}:{}),...(runtime.managedDaemon?{daemon:{address:'',...evidence}}:{})}}};
}

export function registerMcpIdentity<T=any>(connection:Pick<BrokerSession,'request'>,method:'register'|'mcp.register',input:unknown):Promise<T>{return connection.request<T>(method,input,{timeout:45000});}

export function codexPartnerActor(actor:Actor,registered:{id:string;kind?:Peer['kind'];binding?:Actor['binding']}):Actor{
  if(registered.kind==='subagent'||registered.kind==='unknown'&&actor.via)throw new BridgeError('subagent_denied','Codex 子代理只能向父代理汇报，由独立主会话调用 AGY 搭档工具。');
  if(!registered.kind||!['root','fork'].includes(registered.kind))throw new BridgeError('unverified_identity','尚未核验独立 Codex 主会话身份，不能调用搭档工具。');
  const {via,...independent}=actor;
  return{...independent,memberId:registered.id,...(registered.binding?{binding:registered.binding}:{})};
}

export async function serveMcp(host:Host,options:{connection?:BrokerSession;transport?:Transport;codexRuntime?:ReturnType<typeof codexProcessIdentity>;agyRuntime?:ReturnType<typeof agyProcessIdentity>}={}):Promise<Server>{
  const server=new Server({name:host==='codex'?'agy':'codex',version:VERSION},{capabilities:{tools:{}},instructions:host==='codex'?CODEX_PARTNER_INSTRUCTIONS:AGY_PARTNER_INSTRUCTIONS});
  let closing=false;
  const connection=options.connection??new BrokerSession();
  const hooks=new McpHook(connection),hookReceipts=new Map<string|number,string>();
  const brokerCall=<T=any>(method:string,params:unknown={},callOptions:{timeout?:number;mutation?:boolean;signal?:AbortSignal}={})=>connection.request<T>(method,params,callOptions);
  let codexRuntime=options.codexRuntime;
  let agyRuntime=options.agyRuntime;
  let mcpWorkspaceCwd:string|undefined;
  let mcpRootsQuery:Promise<string|undefined>|undefined;
  server.setNotificationHandler(RootsListChangedNotificationSchema,async()=>{mcpWorkspaceCwd=undefined;});
  const queryMcpRoot=async():Promise<string|undefined>=>{
    if(mcpWorkspaceCwd)return mcpWorkspaceCwd;
    if(!server.getClientCapabilities()?.roots)return undefined;
    mcpRootsQuery??=server.listRoots(undefined,{timeout:1500}).then(result=>{
      const roots=(result?.roots??[]).filter(r=>typeof r?.uri==='string'&&r.uri.startsWith('file://'));
      const uri=roots.at(-1)?.uri;
      if(!uri)return undefined;
      try{mcpWorkspaceCwd=fileURLToPath(uri);return mcpWorkspaceCwd;}catch{return undefined;}
    },()=>undefined).finally(()=>{mcpRootsQuery=undefined;});
    return await mcpRootsQuery;
  };
  const resolveAgyCwd=async(runtime:{cwd?:string;gui?:boolean}):Promise<{cwd:string;cwdFallback?:true}>=>{
    if(runtime.gui){
      const rooted=await queryMcpRoot();
      if(rooted)return{cwd:rooted};
      return{cwd:process.cwd(),cwdFallback:true};
    }
    if(runtime.cwd&&path.isAbsolute(runtime.cwd))return{cwd:runtime.cwd};
    const rooted=await queryMcpRoot();
    if(rooted)return{cwd:rooted};
    const current=process.cwd(),pluginRoot=process.env.PLUGIN_ROOT;
    const isPluginDir=!!pluginRoot&&sameDirectory(current,pluginRoot);
    return{cwd:current,...(isPluginDir?{cwdFallback:true as const}:{})};
  };
  const resolveCodexCwd=async(runtime:{stdioAppServer?:boolean}):Promise<{cwd:string;cwdFallback?:true}>=>{
    if(runtime.stdioAppServer&&!process.env.AGYBRIDGE_OWNED_LAUNCH){
      const rooted=await queryMcpRoot();
      if(rooted)return{cwd:rooted};
      return{cwd:process.cwd(),cwdFallback:true};
    }
    return{cwd:process.cwd()};
  };
  let bridgeRuntime:Promise<{pid:number;procStart:string}>|undefined;
  const bridgeIdentity=()=>bridgeRuntime??=processIdentity(process.pid).then(native=>({pid:native.pid,procStart:native.startedAt}));
  let startupRegistered=host!=='codex',starting:Promise<void>|undefined,locallyDisabled=false;
  let localContext:MemberContext|undefined;
  const registerStartup=()=>starting??=(async()=>{
    try{
      const native=await(codexRuntime??=codexProcessIdentity());
      localContext={host,...native,sessionId:native.resumeSessionId,configHome:codexHome()};
      if(disabledMember(bridgeHome(),localContext)){locallyDisabled=true;startupRegistered=true;return;}
      if(!native.appServer)await brokerCall('window.pending',{window:{host:'codex',configHome:codexHome(),pid:native.pid,procStart:native.procStart},cwd:process.cwd(),...(native.resumeSessionId?{sessionId:native.resumeSessionId}:{}),bridge:await bridgeIdentity()},{mutation:true});
      startupRegistered=true;
    }catch(error){codexRuntime=undefined;process.stderr.write('agybridge 启动窗口登记：'+(error instanceof Error?error.message:String(error))+'\n');}
  })().finally(()=>{starting=undefined;});
  if(!startupRegistered)await registerStartup();
  const captured=new Set<string>();
  const capture=async(sessionId:string,native:{pid:number;procStart:string})=>{
    if(captured.has(sessionId))return;captured.add(sessionId);
    try{await brokerCall('launch.capture',await currentLaunchCapture(host,sessionId,native));}
    catch(error){process.stderr.write('agybridge 启动环境登记：'+(error instanceof Error?error.message:String(error))+'\n');}
  };
  let reconnect:NodeJS.Timeout|undefined,maintenance:Promise<void>|undefined,retries=0;
  const schedule=()=>{if(closing||reconnect||maintenance)return;reconnect=setTimeout(()=>{reconnect=undefined;void maintain();},Math.min(30000,1000*2**Math.min(retries++,5)));reconnect.unref();};
  const maintain=()=>maintenance??=(async()=>{if(localContext)locallyDisabled=!!disabledMember(bridgeHome(),localContext);if(locallyDisabled)return;try{await connection.connect();if(!startupRegistered)await registerStartup();if(startupRegistered)retries=0;}catch{}})().finally(()=>{maintenance=undefined;if(!closing&&!locallyDisabled&&(!connection.connected||!startupRegistered))schedule();});
  connection.on('disconnected',()=>{startupRegistered=host!=='codex';schedule();});void maintain();
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:host==='codex'?[...MESSAGE_TOOLS,ASK_TOOL,ANSWER_TOOL,CONFIGURATION_TOOL,CHECKPOINT_TOOL]:agyTools()}));
  server.setRequestHandler(CallToolRequestSchema,async(request,extra)=>{
    const sending=request.params.name==='send_message'||request.params.name==='consult_partner';
    let sendRequestId:string|undefined;
    const result=(value:unknown,isError=false)=>({...(isError?{isError:true}:{}),content:[{type:'text' as const,text:JSON.stringify(value)}]});
    const off=(peer:Pick<Peer,'host'|'id'>)=>{
      const value=memberOffResultFor(peer);
      return sending?result(sendOutcome(value),true):result(value);
    };
    try{
      if(request.params.name===CODEX_HOOK_TOOL){
        if(host!=='codex')throw new BridgeError('unknown_tool','此隐藏入口仅供 Codex hook 使用。');
        const output=await hooks.run(request.params.arguments,(request.params._meta??{}) as Record<string,unknown>,extra.requestId,hookReceipts,extra.signal);
        return{content:[{type:'text' as const,text:JSON.stringify(output)}]};
      }
      if(request.params.name==='set_enabled'&&(request.params.arguments as {enabled?:boolean}|undefined)?.enabled===true)throw new BridgeError('member_enable_human_required','开启必须由用户亲自输入 agybridge on，或在独立终端运行 agybridge on <宿主> --member <成员 ID>。');
      let actor:Actor;
      if(host==='codex'){
        const nativeRuntime=await(codexRuntime??=codexProcessIdentity());
        const {cwd,cwdFallback}=await resolveCodexCwd(nativeRuntime);
        const boundaryStartedAt=Date.now(),identity=codexIdentity((request.params._meta??{}) as Record<string,unknown>,cwd,nativeRuntime);
        if(cwdFallback)identity.registration.cwdFallback=true;
        const disabled=disabledMember(bridgeHome(),{host,sessionId:identity.actor.sessionId,...nativeRuntime,configHome:codexHome()});
        localContext={host,sessionId:identity.actor.sessionId,...nativeRuntime,configHome:codexHome()};
        if(disabled){
          codexPartnerActor(identity.actor,{id:disabled.peerId,kind:identity.registration.kind});
          locallyDisabled=true;if(request.params.name!=='status')return off({host,id:disabled.peerId});
          actor={...identity.actor,memberId:disabled.peerId,sessionId:disabled.sessionId!};
        }else{
          locallyDisabled=false;
          identity.registration.boundaryStartedAt=boundaryStartedAt;
          identity.registration.endpoint.bridge=await bridgeIdentity();
          const registered=await registerMcpIdentity<{id:string;enabled?:boolean;kind?:Peer['kind'];binding?:Actor['binding']}>(connection,'mcp.register',identity.registration);
          actor=codexPartnerActor(identity.actor,registered);
          if(registered.enabled===false)return off({host,id:registered.id});
          await capture(actor.sessionId,nativeRuntime);
        }
      }else{
        const runtime=await(agyRuntime??=agyProcessIdentity());
        const configHome=agyHome();
        const {cwd,cwdFallback}=await resolveAgyCwd(runtime);
        const identity=agyMcpIdentity((request.params._meta??{}) as Record<string,unknown>,cwd,runtime,configHome);
        if(cwdFallback)identity.registration.cwdFallback=true;
        localContext={host:'agy',sessionId:identity.actor.sessionId,pid:runtime.pid,procStart:runtime.procStart,configHome};
        const disabled=disabledMember(bridgeHome(),localContext);
        if(disabled){
          locallyDisabled=true;if(request.params.name!=='status')return off({host:'agy',id:disabled.peerId});
          actor={host:'agy',sessionId:disabled.sessionId!,memberId:disabled.peerId,callId:randomUUID()};
        }else{
          locallyDisabled=false;
          identity.registration.endpoint.bridge=await bridgeIdentity();
          const agyLs=extractAgyLsConnection(process.env);
          const registered=await registerMcpIdentity<{id:string;enabled?:boolean;binding?:Actor['binding']}>(connection,'mcp.register',{...identity.registration,...(agyLs?{agyLs}:{})});
          if(registered.enabled===false)return off({host:'agy',id:registered.id});
          if(!runtime.gui)await capture(identity.actor.sessionId,{pid:runtime.pid,procStart:runtime.procStart});
          actor={...identity.actor,memberId:registered.id,...(registered.binding?{binding:registered.binding}:{})};
        }
      }
      let value:unknown;
      const agyRoleArg=z.enum(['auto','plan','execute']),agyPhaseArg=z.enum(['plan','execute']);
      const profileFields={...modelProfileSchema.shape,...(host==='agy'?{service_tier:z.string().min(1).optional()}:{})};
      switch(request.params.name){
        case'set_enabled':{const args=z.object({target:z.enum(['self','partner']),enabled:z.boolean(),user_requested:z.literal(true)}).strict().parse(request.params.arguments);value=await brokerCall('member.switch',{actor,...args},{mutation:true});if(args.target==='self'&&args.enabled)locallyDisabled=false;break;}
        case'read_messages':value=await brokerCall('messages.read',{actor,...readMessagesSchema.parse(request.params.arguments)});break;
        case'checkpoint':value=await brokerCall('checkpoint',{actor,input:request.params.arguments},{mutation:true});break;
        case'recover_partner':{const input=recoverPartnerSchema.parse(request.params.arguments??{});value=await brokerCall('partner.recover',{actor,...input},{mutation:input.action==='retry'||input.action==='recycle',timeout:input.action==='recycle'?75000:45000});break;}
        case'config':value=await brokerCall('config.model',{actor,input:request.params.arguments},{mutation:true});break;
        case'ask':{const args=(host==='agy'?codexAskSchema.extend({partner_role:agyRoleArg.optional(),phase:agyPhaseArg.optional()}).strict():codexAskSchema).parse(request.params.arguments);value=await brokerCall('question.create',{actor,...args},{mutation:true});break;}
        case'answer_question':{value=await brokerCall('question.answer',{actor,input:request.params.arguments},{mutation:true});break;}
        case'wait_partner':{
          if(host!=='agy')throw new BridgeError('unknown_tool','wait_partner 仅供 AGY 前台窗口使用。');
          const args=z.object({timeout_ms:z.number().int().nonnegative().max(3_600_000).optional()}).strict().parse(request.params.arguments??{});
          value=await brokerCall('agy.wait',{actor,...args},{timeout:0,signal:extra.signal});
          break;
        }
        case'consult_partner':{
          if(host!=='agy')throw new BridgeError('unknown_tool','consult_partner 仅供 AGY 会话使用。');
          const args=z.object({message:z.string().min(1),in_reply_to:z.string().optional(),reply_expected:z.boolean().optional(),partner_role:agyRoleArg.optional()}).strict().parse(request.params.arguments);
          sendRequestId=actor.callId;
          const original=await brokerCall('send',{actor,message:args.message,...(args.in_reply_to?{in_reply_to:args.in_reply_to}:{}),reply_expected:args.reply_expected??true,agy_phase:'plan',partner_role:args.partner_role??'plan'},{mutation:true});
          value=original;
          const messageId=committedSendId(original);
          try{
            const selected=await elicitPartner(server,original,(method,params)=>brokerCall(method,{actor,...params},{mutation:['pair.selection.commit','pair.selection.resolve'].includes(method)}),{signal:extra.signal,relatedRequestId:extra.requestId,timeout:600000});
            value=messageId&&committedSendId(selected)!==messageId?original:selected;
          }catch(error){
            if(!messageId)throw error;
            value={...original,selection_error:modelError(error).code};
          }
          break;
        }
        case'send_message':{
          const args=(host==='agy'?z.object({message:z.string().min(1),in_reply_to:z.string().optional(),reply_expected:z.boolean().optional(),partner_role:agyRoleArg.optional(),phase:agyPhaseArg.optional()}):z.object({message:z.string().min(1),in_reply_to:z.string().optional(),reply_expected:z.boolean().optional()})).strict().parse(request.params.arguments);
          sendRequestId=actor.callId;
          const original=await brokerCall('send',{actor,...args},{mutation:true});
          value=original;
          const messageId=committedSendId(original);
          try{
            const selected=await elicitPartner(server,original,(method,params)=>brokerCall(method,{actor,...params},{mutation:['pair.selection.commit','pair.selection.resolve'].includes(method)}),{signal:extra.signal,relatedRequestId:extra.requestId,timeout:600000});
            value=messageId&&committedSendId(selected)!==messageId?original:selected;
          }catch(error){
            if(!messageId)throw error;
            value={...original,selection_error:modelError(error).code};
          }
          break;
        }
        case'choose_partner':{const args=(host==='agy'?z.object({partner_role:agyRoleArg.optional()}):z.object({})).strict().parse(request.params.arguments??{});value=await brokerCall('pair.code',{actor,...args},{mutation:true});value=await elicitPartner(server,value,(method,params)=>brokerCall(method,{actor,...params},{mutation:['pair.selection.commit','pair.selection.resolve'].includes(method)}),{signal:extra.signal,relatedRequestId:extra.requestId,timeout:600000});break;}
        case'select_partner':{const {service_tier,...args}=z.object({selection_id:z.string(),key:z.string().optional(),action:z.enum(['choose','create','adopt','wait','unpair','cancel']).optional(),...profileFields}).strict().parse(request.params.arguments) as Record<string,any>;value=await brokerCall('pair.selection.commit',{actor,...args,...(service_tier!==undefined?{serviceTier:service_tier}:{})},{mutation:true});break;}
        case'partner_profile':{const {service_tier,...args}=z.object({...profileFields,action:partnerProfileAction,change_id:z.string().uuid().optional(),...(host==='agy'?{partner_role:agyRoleArg.optional()}:{})}).strict().parse(request.params.arguments??{}) as Record<string,any>;value=await brokerCall('partner.profile',{actor,...args,...(service_tier!==undefined?{serviceTier:service_tier}:{})},{mutation:args.action!=='get'});break;}
        case'status':{const args=(host==='agy'?z.object({partner_role:agyRoleArg.optional(),phase:agyPhaseArg.optional()}):z.object({})).strict().parse(request.params.arguments??{});value=await brokerCall('status',{actor,model_view:true,...args});break;}
        case'receive_messages':{const args=(host==='agy'?z.object({partner_role:agyRoleArg.optional()}):z.object({})).strict().parse(request.params.arguments??{}) as {partner_role?:z.infer<typeof agyRoleArg>};value=await brokerCall('receive',args.partner_role?{actor,partner_role:args.partner_role}:actor,{mutation:true});break;}
        default:throw new BridgeError('unknown_tool','未知的搭档工具。');
      }
      if(['status','send_message','consult_partner','checkpoint'].includes(request.params.name)){
        const metadata=host==='codex'?request.params._meta?.['x-codex-turn-metadata'] as {turn_id?:unknown}|undefined:undefined;
        const hint=await brokerCall<Record<string,unknown>>('messages.pending-hint',{...actor,hint_deadline:Date.now()+450,...(typeof metadata?.turn_id==='string'?{turnId:metadata.turn_id}:{})},{timeout:500}).catch(error=>{process.stderr.write('agybridge pending hint: '+String(error)+'\n');return{};});
        if(Object.keys(hint).length&&value&&typeof value==='object')value={...value,...hint};
      }
      const output=modelToolResult(request.params.name,value);
      if(sending){const outcome=sendOutcome(output,sendRequestId);return result(outcome,outcome.send_outcome==='rejected'||outcome.send_outcome==='unknown');}
      return result(output);
    }catch(error){
      if(!(error instanceof BridgeError)&&!(error instanceof z.ZodError))process.stderr.write(JSON.stringify({type:'mcp.error',tool:request.params.name,error:error instanceof Error?error.stack:String(error)})+'\n');
      const {user_text:_userText,...detail}=modelError(error);
      if(sending){
        const uncertain=sendRequestId!==undefined&&detail.uncertain===true;
        return result({...detail,uncertain,...(sendRequestId!==undefined?{request_id:sendRequestId}:{}),
          ...(uncertain?{send_outcome:'unknown'}:{send_outcome:'rejected',persisted:false})},true);
      }
      return result(detail,true);
    }
  });
  const transport=options.transport??new StdioServerTransport(),onEnd=()=>{void server.close();};
  const send=transport.send.bind(transport);
  transport.send=async(message,sendOptions)=>{
    try{
      await send(message,sendOptions);
      if('id'in message&&message.id!==undefined){const receipt=hookReceipts.get(message.id);hookReceipts.delete(message.id);if(receipt&&'result'in message)hooks.acknowledge(receipt);}
    }catch(error){if('id'in message&&message.id!==undefined)hookReceipts.delete(message.id);throw error;}
  };
  if(!options.transport)process.stdin.once('end',onEnd);
  server.onclose=()=>{closing=true;clearTimeout(reconnect);hooks.close();hookReceipts.clear();connection.close();process.stdin.off('end',onEnd);};
  await server.connect(transport);
  return server;
}
