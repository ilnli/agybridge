import {BridgeError,DeliveryError,describeError} from '../../shared/errors.js';
import { storageError, type StoragePhase } from '../../storage/storage-errors.js';
import {KNOWN_HOSTS,type Host} from '../../types.js';

export const errors:Record<string,string>={
  shared_runtime:'runtime also hosts another Codex root session; restart refused; nothing stopped; tell user',
  subagent_active:'own subagent thread(s) still running on this runtime; restart refused; nothing stopped; retry once after they finish; no loop',
  subagent_control_unverified:'subagent workload check unconfirmed; runtime preserved; retry after native child unload; no loop',
  storage_busy:'agybridge storage busy; retry only when uncertain=false and phase=prepare|enqueue; otherwise check delivery before retry',
  member_disabled:'agybridge is off for this member; nothing sent or started; pair + queued msgs kept. Human re-enables from either window: agybridge on <host>, or independent terminal agybridge on <host> --member <id>',
  member_enable_human_required:'only human input can enable either side: agybridge on [codex|agy|self], or independent terminal agybridge on <host> --member <id>',
  unregistered:'session not registered',unverified_identity:'cant verify root/fork/subagent identity; human: attach native app-server or trusted hooks',
  pair_lost:'former pair ended; no new partner started; inspect status for restore command or explicitly choose a new partner',pair_restore_unavailable:'original session history missing or changed; no new session created; inspect status/config home, or explicitly choose a new partner',
  subagent_denied:'root-session-only op (cfg subagent_send=deny may also apply); nothing done; if subagent -> report to parent',unverified_parent:'subagent parent chain unverified',not_current_partner:'nothing sent: several unpaired windows here; ask user which; commit only explicit choice via select_partner; never choose yourself',
  ambiguous_partner:'nothing sent: several unpaired windows here; ask user which; commit only explicit choice via select_partner; never choose yourself',partner_missing:'no partner; implicit start disabled',unpaired:'this window not paired',
  selection_required:'nothing sent: existing unpaired window(s) require user confirmation, even a single candidate; show candidates + delivery limits; commit only explicit user choice via select_partner (selection_id + key); never choose yourself',
  selection_expired:'selection expired/changed; nothing sent; resend for fresh choices',selection_declined:'nothing sent: user declined; dont resend unless user asks',
  creation_evidence_missing:"start result can't be proven (ownership or exit proof missing or unverifiable, eg older agybridge records); original work kept + agybridge won't create another; clears only if the original session reappears or its exit is verified, no forced clear; tell user; other windows unaffected",
  session_unverified:"waiting for native session verification; agybridge won't create another; details in agybridge status",
  bootstrap_required:'nothing sent/started: AI may run `agybridge bootstrap`; it proves independent launch before handover. if refused, tell user: open normal PowerShell outside AGY/Codex, run `agybridge bootstrap`, then resend',
  lineage_unverified:'held: this window has an earlier partner whose state cant be verified yet; agybridge retries, msg kept; still unverified -> user picks via agybridge pair',
  lineage_choice:'nothing sent: this conversation still runs in another window paired with your earlier partner (or several match); no new partner started. tell user to pick via agybridge pair, or close the other window',
  stale_context:'native context changed; old callback rejected; use current conversation',obsolete_form:'native form obsolete; old answer/cancel rejected; pending q kept in current context',
  ambiguous_context:'same history in several windows; reload plugin for verified window identity',pair_selector_required:'several pairs; human must select pair/member/session explicitly',
  plugin_unavailable:'partner plugin unavailable',unknown_turn_source:'task origin not verified as current codex partner',
  not_uncertain:'only unknown delivery can be retried',session_changed:'session changed; retry once; repeats -> tell user',receipt_target:'receipt target mismatch',
  unknown_method:'unsupported operation',starting:'broker starting; retry',broker_timeout:'broker connect timeout',uninstalled:'agybridge uninstalled; human re-enables via agybridge setup',
  broker_start_failed:'broker start failed; log: ~/.agybridge/run/broker.log',already_running:'broker already running',invalid_socket:'invalid broker socket',
  broker_busy:'broker writer is alive but unresponsive; this call not submitted; AI may run agybridge repair, then agybridge repair --apply for verified targets; do not replay earlier unknown writes',
  broker_owner_busy:'broker writer still held; no second broker started; AI may run agybridge repair to inspect',
  broker_owner_changed:'broker writer authority changed; business fenced; AI may run agybridge repair to inspect',
  broker_owner_unverified:'broker ownership unverified; nothing stopped; AI may run agybridge repair to inspect',
  broker_legacy_unverified:'old broker ownership unverified; new writer blocked; AI may run agybridge repair; unknown processes preserved',
  broker_start_backoff:'previous broker start failed; automatic starts backing off; AI may run agybridge repair to inspect',
  broker_upgrade_pending:'broker upgrade not finished; no new writer started; AI may run agybridge update to finish verified recovery',
  invalid_arguments:'invalid args',token_missing:'auth token env missing',partner_starting:'partner not ready',embedded_active:'embedded session active; release before remote resume',
  unknown_tool:'unknown partner tool',stale_session:'stale session process',
  agy_identity_missing:'agy process identity unavailable',agy_acp_offline:'background agy acp session offline',agy_launch_failed:'background agy acp launch failed',agy_turn_busy:'background agy turn is busy; use --interrupt to take over',
  offline:'partner offline',stale_endpoint:'stale endpoint; re-register',peer_key_mismatch:'peer key/process mismatch',
  ambiguous_implicit:'multiple background sessions; human must select',
  ambiguous_background:'background handle not unique',ambiguous_endpoint:'multiple live endpoints; human must select',
  resume_identity_mismatch:'resume identity mismatch; keep pair, check duplicate session',invalid_endpoint:'endpoint must be unix:// or ws(s)://',
  app_server_start_failed:'app-server start failed; see codex log',invalid_config:'invalid agybridge config',identity_unavailable:'OS identity unavailable',
  cli_shim:'use native binary or JS entry, not shell shim',cli_missing:'native CLI missing',process_missing:'session process exited',codex_process_missing:'codex process identity unavailable',
  input_too_large:'input too large',disconnected:'connection lost; check delivery before retry',timeout:'confirmation timeout; check delivery before retry',
  idempotency_conflict:'same call id has different input',paused:'pair paused',question_pending:'q already pending in pair (max 1): yours -> wait for result; partner\'s -> answer_question or escalate, no counter-ask',
  ambiguous_questions:'question ids/text must be unique',not_question_party:'not a question party',not_question_respondent:'only respondent can answer',
  question_expired:'q ended or pair changed/paused; no late answers',question_mismatch:'question echo differs from saved snapshot',invalid_upgrade:'invalid escalation: user must decide -> action=needs_user + rationale, omit answers',
  awaiting_user:'native user answer pending; dont answer or reopen',invalid_answer:'all answers + rationale required',invalid_source:'user answer requires active native escalation',
  incomplete_answer:'answer every question, no extras',invalid_choice:'answer must be exact listed option label',question_missing:'question not found',peer_missing:'session not found',
  peer_already_paired:'session already paired',invalid_pair:'pair independent agy/codex roots only',pair_exists:'pair exists; human must explicitly replace',
  invalid_message:'msg empty or >256 KiB; long content -> summary + file refs',invalid_reply:'in_reply_to must be id of a msg current partner sent you',message_missing:'msg not found',
  ref_invalid:'invalid nxref; need standalone nxref:msg:<id> or nxref:agent:<id>; literal syntax -> wrap in backticks or quotes',ref_missing:'nxref not found: msg must be in current pair; agent must be own finished subagent (id, not name)',ambiguous_ref:'nxref matches several msgs; use longer msg id',ref_cycle:'cyclic nxref',ref_too_large:'expanded text exceeds 256 KiB',
  agent_incomplete:'subagent final answer unavailable',
  pair_changing:'pair switching/closing; retry after it settles',peer_releasing:'this session is being unpaired + its bg processes released; wait',
  host_update_unverified:'running host has an update-renamed image, but the current executable in the same directory is missing; tell user to reopen the original session at a safe point; plugin reload cannot fix host identity',
  native_identity_unavailable:'Windows native identity helper unavailable; inspect agybridge doctor in the originating window',
  process_owned_by_user:'session handed to user window; agybridge wont restore/stop it',process_identity_unknown:'native process identity could not be verified; operation unconfirmed; inspect agybridge doctor in the originating window',process_record_changed:'ownership record changed/unverifiable; nothing stopped',
};
export const MODEL_ERROR_FALLBACK='call failed (unmapped agybridge error); tell user (originating window)';
export const referenceDeny=(reason:string)=>`nxref not expanded: ${reason}; fix ref or inline text`;

export function modelError(error:unknown):{code:string;message:string;user_text?:string;host?:Host;recoverable?:true;uncertain?:boolean;phase?:StoragePhase;operation?:string;sqliteCode?:number;enable_command?:string;status_text?:{en:string;zh:string}}{
  error=storageError(error,'sqlite');
  const detail=(error??{}) as {code?:unknown;message?:unknown;model_message?:string;user_text?:string;host?:unknown;recoverable?:unknown;uncertain?:boolean;phase?:StoragePhase;operation?:string;sqliteCode?:number;enable_command?:unknown;issues?:{path:unknown[];message:string}[]};
  const code=error instanceof BridgeError?error.code:typeof detail?.code==='string'?detail.code:detail?.issues?'invalid_arguments':'tool_error';
  const enable_command=code==='member_disabled'&&typeof detail.enable_command==='string'?detail.enable_command:undefined;
  const user_text=detail?.user_text;
  const host=KNOWN_HOSTS.find(h=>h===detail?.host);
  const message=detail?.model_message??(detail?.issues?'invalid args: '+detail.issues.map(i=>`${i.path.join('.')||'$'}: ${i.message.replace(/\s+/g,' ')}`).join('; '):['disconnected','timeout'].includes(code)?
    `${code==='disconnected'?'connection lost':'confirmation timeout'}; ${detail?.uncertain===true?'outcome unknown, may have applied; resend may duplicate':'no unconfirmed write; retry ok'}`:enable_command?`agybridge is off for this member; nothing sent or started; pair + queued msgs kept; human re-enables in an independent terminal: ${enable_command}`:code==='process_identity_unknown'&&typeof detail.message==='string'?errors[code]+'; '+detail.message:errors[code]??MODEL_ERROR_FALLBACK);
  const status_text=code==='broker_busy'?{en:'Broker unresponsive; AI can run agybridge repair to inspect and repair --apply for verified targets.',zh:'协调器持续未响应；AI 可运行 agybridge repair 查看，再用 agybridge repair --apply 修复已核验的目标。'}:
    code==='broker_upgrade_pending'?{en:'Broker upgrade pending; automatic broker recovery will resume with backoff. AI can run agybridge update or agybridge repair to inspect.',zh:'协调器升级尚未完成，将按退避策略自动续跑恢复；AI 也可运行 agybridge update 或 agybridge repair 查看。'}:undefined;
  return{code,message,...(user_text?{user_text}:{}),...(host?{host}:{}),...(code==='stale_context'&&detail.recoverable===true?{recoverable:true}:{}),...(enable_command?{enable_command}:{}),...(status_text?{status_text}:{}),...(code==='storage_busy'?{uncertain:detail.uncertain!==false}:error instanceof DeliveryError||typeof detail?.uncertain==='boolean'?{uncertain:detail.uncertain===true}:{}),...(detail.phase?{phase:detail.phase}:{}),...(detail.operation?{operation:detail.operation}:{}),...(detail.sqliteCode===undefined?{}:{sqliteCode:detail.sqliteCode})};
}

export function errorLine(error:unknown,withModelMessage=true):string{
  const {code,message,...detail}=modelError(error);
  return JSON.stringify({code,message:describeError(error),...(withModelMessage?{model_message:message}:{}),...detail})+'\n';
}
const stripCliControl=(value:string)=>value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));

export function cliErrorOutput(error:unknown,{withModelMessage=true,tty=false}:{withModelMessage?:boolean;tty?:boolean}={}):string{
  if(!tty)return errorLine(error,withModelMessage);
  const {code}=modelError(error);
  const raw=describeError(error).trim();
  const body=raw?stripCliControl(raw):code;
  return `${body.startsWith('agybridge：')?body:`agybridge：${body}`}\n`;
}
