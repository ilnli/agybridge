import { BrokerLifecycleCoordinator, codexRequester, isCodexIdentityError, type StoredLaunchProof } from './lifecycle/coordinator.js';
import { BrokerHealthCoordinator } from './health/coordinator.js';
import { SelectionResolver } from './pairing/selection-resolver.js';
import { text, host, partnerRoleSchema, partnerRoleSelectorSchema, orchestratorPhaseSchema, actorSchema, targetSchema, restartSchema, runtimeRouteSchema, profileSchema, processSchema, registerSchema, mcpRegisterSchema, hookClientSchema, mcpHookClientSchema, agyHookClientSchema, turnStopSchema, turnCompletedSchema, humanPromptSchema } from './requests/contracts.js';
import { codexHookContext } from '../hosts/codex/codex-hook-context.js';
import { VERSION } from '../version.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { permissionGuidance, permissionFacts } from '../integration/mcp/permission-guidance.js';
import { codexHookApproval, observeCodexPermission } from '../hosts/codex/codex-permission.js';
import { authorizeDaemonWake, daemonContextChanged, daemonWakeAuthorized } from '../hosts/codex/daemon-wake.js';
import { changeNotices, settleChangedPair } from './pairing/pair-changes.js';
import { Store, type PendingMessageFacts } from '../storage/store.js';
import { managedCodexRegistration, managedDescendant, clearManagedChildConflict } from '../hosts/managed-registration.js';
import { codexRuntimeChild, codexRuntimeEndpoint, codexRuntimeRoute, codexUserWindow, type CodexRuntimeRoute } from '../hosts/codex/codex-lineage.js';
import { codexOpenRestartEligible } from '../hosts/codex/codex-open.js';
import { addManagedConflict, clearManagedConflict } from './recovery/managed-conflicts.js';
import { observeBrokerReachable, brokerOutageDiagnostic } from './broker-outage.js';
import { CodexAdapter, codexContextReceipts, type CodexContextReceipt, type CodexThread, type CodexRestartOptions } from '../hosts/codex/adapter.js';
import type { CodexHandoffFailure } from '../hosts/codex/codex-handoff.js';
import { readCodexHistory, type HistoryCheckpoint } from '../hosts/codex/codex-history.js';
import { catchUpCodexTurnEvidence } from '../hosts/codex/codex-turn-evidence.js';
import { AgyAdapter } from '../hosts/agy/adapter.js';
import { AgyConversationTracker } from '../hosts/agy/conversation-service.js';
import { agyToolReferenceDecision } from '../integration/hooks/agy-tool-references.js';
import { agyArtifactsDir, detectAgySubagentLineage, mergeAgyNativeSession, type AgyCandidateParent } from '../hosts/agy/identity.js';
import { agyHome } from '../shared/local-paths.js';
import { liveProcess, probeProcesses, processProbeStatus, processAncestryStatus, codexProcessIdentity, agyProcessIdentity } from '../process/process.js';
import { BridgeError, DeliveryError, RuntimeRecoveryHold, describeError } from '../shared/errors.js';
import { redactDiagnosticView } from '../shared/diagnostic-redaction.js';
import { DEFAULT_RETENTION } from '../config/defaults.js';
import { AGY_WAKE_NOTICE, WAKE_NOTICE, HEALTH_WAKE_NOTICE, completionWakeId, isEmbeddedWake, otherHost, type Actor, type BridgeConfig, type Endpoint, type Message, type OrchestratorPhase, type Peer, type Pair, type PartnerRole, type PartnerRoleSelector, type PeerState, type RegisterInput, type Host } from '../types.js';
import { delay } from '../shared/time.js';
import { settleFileRead } from '../shared/file-observation.js';
import { sameDirectory } from '../shared/files.js';
import { hostLabel } from './pairing/pair-presentation.js';
import { retirementViews } from './recovery/retirement-state.js';
import { verifiedLaunchStatus } from '../hosts/session-launch.js';
import { type ServiceOrigin } from '../ipc/ipc.js';
import { Questions } from '../integration/mcp/questions.js';
import { fileHintFields } from './delivery/file-references.js';
import { References } from './delivery/references.js';
import { SubagentCompletions, SUBAGENT_PROGRESS_STALE_MS } from './subagent-completions.js';
import { subagentObservationReason } from './subagent-observation-text.js';
import { TurnEndCoordinator } from './turn-end.js';
import { StartupRoutes, STARTUP_SERVING_METHODS, waitForStartupCatchup } from './startup-routes.js';
import { setImmediate as yieldToIo } from 'node:timers/promises';
import { TurnEndEvidence } from './turn-end-evidence.js';
import type { CompletionHold } from './turn-end-text.js';
import { runtimeProfile } from './profiles/runtime-profile.js';
import { type PartnerProfiles, codexProfileSchema, hasProfile, partnerProfileAction } from './profiles/partner-profile.js';
import { PartnerProfileCoordination } from './profiles/coordination.js';
import { frozenProfileStatus, profileDefaults, syncFrozenProfiles } from './profiles/frozen-profile.js';
import { modelError, modelPeerName, modelStatus, referenceDeny } from '../integration/mcp/model-output.js';
import { manualCodexRestart, type RestartSelector } from '../hosts/codex/codex-restart.js';
import { captureUserLaunch, captureDaemonLaunch, profileMetadata, setPreferredProfiles } from '../hosts/launch-profiles.js';
import { launchStatus, selectHostLaunch, prepareOwnedLaunch, assertLaunchPreconditions } from '../hosts/host-launch.js';
import { loadBridgeConfig, writeConfiguration } from '../config/configuration.js';
import {
  deleteRoutingProfile,
  formatRoutingProfilePrompt,
  listRoutingProfiles,
  normalizeRoutingProfileName,
  readProjectRoutingBindings,
  readRoutingProfile,
  resolveRoutingProfile,
  routingProfileSchema,
  saveRepoRoutingFile,
  saveRoutingProfile,
  setProjectRoutingBinding,
  summarizeRoutingProfile,
  type ResolvedRoutingProfile,
  type RoutingProfileScope,
} from '../config/routing-profiles.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { TurnHealthTracker, RECENT_PROGRESS_MS, type DeliveryTurnEvidence } from './health/turn-health.js';
import { ForegroundHealth, nativeHealthSchema } from './health/foreground-health.js';
import { providerBlocked, modelRequestText } from '../hosts/codex/codex-model-request.js';
import { InHostConfiguration, modelConfigurationSchema, type ConfigurationSession } from '../config/config-in-host.js';
import { configurationText } from '../config/config-text.js';
import { ownedProcessState } from '../process/process-stop.js';
import { WindowsIdentitySession } from '../process/windows/windows-identity-session.js';
import { hook as executeHook, type HookExecution } from '../integration/hooks/hook-control.js';
import { agyControlReply, hookGuardTimeout } from '../integration/hooks/hook-output.js';
import { hookBudget, hookDeadline, remainingTime } from '../shared/time-budget.js';
import { DeliveryHealth, isStaleDeliveryNotice } from './health/delivery.js';
import { runtimeNoticeText, type RuntimeAvailability, type RuntimeNotice } from './health/contracts.js';
import { readCodexThread } from '../hosts/codex/codex-evidence.js';
import { codexThreadIdle } from '../hosts/codex/codex-thread-state.js';
import { RuntimeIncidents } from './health/runtime-incidents.js';
import { SKIPPED } from './fault-boundary.js';
import { CommunicationTips } from './delivery/communication-tips.js';
import { IdleNotices } from './health/idle-notices.js';
import { PairAnomalies, hookPairIssues } from './pairing/pair-anomalies.js';
import { ownedProcesses, ownedRecordMatchesGeneration } from '../process/owned-processes.js';
import { migrateLegacyOwnership } from '../process/legacy-owned.js';
import { processOwnershipSummary } from '../process/process-audit.js';
import { retireUnconfirmedContainers } from '../process/process-cleanup.js';
import { pruneDeadProcessRecords } from '../process/process-records.js';
import { hookContextMatches, registrationWindow, windowKey } from '../integration/hooks/session-bindings.js';
import { preSubmitError } from '../storage/storage-errors.js';
import { contextNotice } from './health/context-notices.js';
import type { TargetSelector } from './pairing/admin-target.js';
import { runtimeFor, localCodexEndpoint, saveManagedRuntime, reconcileManagedRuntimeConflicts, managedRuntimes } from '../hosts/managed-runtimes.js';
import { assertBrokerOwner } from './broker-owner.js';
import { boundCodexRuntime, planDuplicateCodexRetirement, referencesCodexDuplicate } from './recovery/duplicate-codex-runtime.js';
import { supportsDuplicateCodexKeeper, supportsDuplicateCodexStop } from '../hosts/codex/codex-duplicate-retirement.js';
import { commitCodexLaunchProof } from './recovery/codex-launch-proof.js';
import { completeRestartProfile } from '../hosts/codex/codex-restart-profile.js';
import { Recovery } from './recovery/recovery.js';
import { installedCacheStatus } from '../install/installation.js';
import { registerPendingCodex } from './pending-windows.js';
import { WindowRecovery } from './recovery/window-recovery.js';
import { ResourceHealth } from './health/resource-health.js';
import { lossNotices, pairLoss, pairLossKey, type PairLossCause } from './pairing/pair-loss.js';
import { pairLossView, restorableOwnedPartner, partnerConfigHome, refreshRestoreObservations, verifyOwnedPartnerHistories } from './pairing/pair-restore.js';
import { verifySessionHistory } from './recovery/session-history.js';
import { selectionMessageId, type SendIntent } from './pairing/pair-selection.js';
import { EmbeddedWakeSignals } from '../ipc/embedded-wake.js';
import { CodexWakeSignals, CODEX_WAKE_RETRY_MS, codexWakeScope } from '../hosts/codex/codex-wake.js';
import { readMessages, readMessagesSchema } from './delivery/message-history.js';
import { DeletedSessions, sessionPresence } from './deleted-sessions.js';
import { CodexHookTrust, hookApprovalRequired, readCodexHookTrust } from '../hosts/codex/codex-hook-trust.js';
import {hookOpenRestartNotice} from '../hosts/codex/codex-hook-text.js';
import {recordMcpCleanup} from './health/mcp-cleanup.js';
import type {McpCleanupReceipt} from '../process/posix/mcp-groups.js';
import {CodexHooks} from './lifecycle/codex-hooks.js';
import {restartCodexClient} from '../hosts/codex/codex-restart-client.js';
import { CodexDaemons, daemonPermission } from '../hosts/codex/codex-daemon.js';
import { CodexDirectDelivery } from '../hosts/codex/codex-direct.js';
import { noticeSignal } from './health/notice-policy.js';
import { disabledMember, memberEnabled, memberOffResultFor, requireMemberEnabled, writeMemberControls } from './member-control.js';
import { ManagedRecovery, recoverPartnerSchema, recoveryPrecondition } from './recovery/managed-recovery.js';
import { isExternalTerminal, requireExternalTerminal, terminalOriginSchema, HOSTING_TERMINAL_MESSAGE, type TerminalOrigin } from '../hosts/user-origin.js';
import { ConfigurationReload } from '../config/config-reload.js';
import { Takeovers } from './recovery/takeover.js';
import {TakeoverPermissions} from './recovery/takeover-permission.js';
import {takeoverRestoreUnavailable} from '../hosts/codex/codex-takeover-permission.js';
import {takeoverPermissionStatus} from './recovery/takeover-permission-copy.js';
import type {TakeoverPermissionEvidence} from '../hosts/takeover-permission.js';
import { ProviderRecovery } from './recovery/provider-recovery.js';
import { captureLegacyTakeovers } from './recovery/legacy-takeover.js';
import { hostingRecord, hostingGate, hostingStatus, writeHosting, closeHostedWindow, codexForegroundEnd, codexForegroundEndKey, type CodexForegroundEnd, SessionTransfers } from './recovery/session-hosting.js';
import { CodexDeliveryGate } from './delivery/codex-delivery-gate.js';
import { TAKEOVER_VERIFY_STEPS } from './delivery/codex-delivery-hold-text.js';
import { readSessionProfile, sessionFile } from '../hosts/codex/codex-session-profile.js';
import { stopCodexRuntime } from '../hosts/codex/codex-restart.js';
import { timeCodexRestart, traceCodexRestartHeld, traceCodexRestartReplacement, traceCodexRestartTarget, withCodexRestartTiming } from '../hosts/codex/codex-restart-timing.js';
import { CodexForegroundWindows, matchingCodexForegroundWindows, type CodexForegroundWindow } from '../hosts/codex/codex-foreground.js';
import type { CustodyAcquisition, CustodySeal, ParkedCustody } from './broker-custody.js';
import { startupReservationNoticeObserver } from './broker-startup.js';

const RECEIVE_BATCH_BYTES=1024*1024;
const DELIVERY_NOTICE_PICKUP='agybridge pickup notice: outgoing delivery status pending -> receive_messages()';
type RestartRequest=RestartSelector&{request_id?:string};

interface AgyWaiter {
  id:string;
  peerId:string;
  sessionId:string;
  epoch?:string;
  actor:Actor;
  resolve:(value:unknown)=>void;
  timer?:NodeJS.Timeout;
}

interface AgyAwaitReply {
  pairId:string;
  kind:'message'|'question';
  id:string;
  at:number;
}

interface AgyOrchestratorState {
  active:boolean;
  phase:OrchestratorPhase;
  updatedAt:number;
  lastPrompt?:string;
  pendingTransition?:OrchestratorPhase;
  stagedTransition?:OrchestratorPhase;
}

const isOrchestratorModel=(model?:string):boolean=>typeof model==='string'&&/\borchestrator\b/i.test(model);

function codexPhaseFields(message:Message):Record<string,unknown>{
  if(!message.agyPhase)return{};
  return{
    agy_phase:message.agyPhase,
    phase_guidance:message.agyPhase==='plan'
      ?'AGY is in READ-ONLY Planning/Review phase (Planner). Inspect code, stress-test architecture/invariants/edge cases, and reply with findings ONLY; DO NOT modify files or run mutating commands until AGY enters execute phase.'
      :'AGY is in Execution phase (Executor). Implement, edit, and verify within agreed file ownership boundaries.',
  };
}

export interface Adapters {
  codex:CodexAdapter;
  agy:AgyAdapter;
}

interface TurnRecoveryNotice {
  request_id?:string;pair_id:string;peer_id:string;session_id:string|null;turn_id?:string;notice_id:string;
  action:'continue_failed'|'interrupt_stalled';providerIssue:boolean;
}

export class Broker {
  private readonly memberLifecycle:BrokerLifecycleCoordinator;
  readonly profiles:PartnerProfiles;
  private readonly profileCoordination:PartnerProfileCoordination;
  private readonly takeoverPermissions:TakeoverPermissions;
  readonly questions:Questions;
  readonly references:References;
  readonly subagentCompletions:SubagentCompletions;
  readonly turnEnds:TurnEndCoordinator;
  private readonly turnEndEvidence=new TurnEndEvidence();
  readonly recovery:Recovery;
  readonly managedRecovery:ManagedRecovery;
  private takeovers:Takeovers;
  private transfers:SessionTransfers;
  private codexDelivery:CodexDeliveryGate;
  readonly communicationTips:CommunicationTips;
  readonly configuration:InHostConfiguration;
  private readonly configurationReload:ConfigurationReload;
  private configurationWindows=new Map<string,{epoch:string;pid:number;procStart:string}>();
  private timer?:NodeJS.Timeout;
  private pumping?:Promise<void>;
  private pumpRequested=false;
  private readonly deliveryWakes=new Set<string>();
  private stopped=false;
  private handoff:'draining'|'acquiring'|'sealed'|undefined;
  private startupActive=false;
  private startupServing=false;
  private startupCatchups=new Map<string,Promise<void>>();
  private duplicateRetirement?:Promise<boolean>;
  private readonly startupRoutes=new StartupRoutes(id=>{
    if(this.stopped)return;
    this.store.event('broker.route.recovery_pending',{memberId:id});
    queueMicrotask(()=>void this.pump());
  });
  private promotedObservers?:ReadonlySet<string>;
  private scheduling=false;
  private admitted=0;
  private detachObservers:(()=>void)[]=[];
  private codexSubscriptionChecks=new Map<string,Promise<unknown>>();
  private codexObservationChecks=new Map<string,Promise<void>>();
  private codexObservationRefresh=new Set<string>();
  private codexForeground:CodexForegroundWindows;
  private readonly codexTranscript:(peer:Peer)=>string|undefined;
  private readonly selectionResolver:SelectionResolver;
  private pairChanges=0;
  private lifecycle=new Map<string,Promise<unknown>>();
  private changingMembers=new Map<string,{scope:string;count:number}>();
  private windowRecovery:WindowRecovery;
  readonly deletedSessions:DeletedSessions;
  readonly daemons:CodexDaemons;
  private identityConflicts=new Map<string,{endpoint:string;pid:number;procStart:string;error:BridgeError;attempts:number}>();
  private wakeSignals:EmbeddedWakeSignals;
  private codexWake:CodexWakeSignals;
  private codexDirect:CodexDirectDelivery;
  private codexWakeWork=new Map<string,Promise<void|typeof SKIPPED>>();
  private agyWaiters=new Map<string,AgyWaiter>();
  private agyRecentWake=new Map<string,{at:number;interventions?:string[]}>();
  private agySubagentSpawns=new Map<string,Map<string,number>>();
  readonly agyConversations=new AgyConversationTracker();
  private restartRequests=new Set<string>();
  private lastReconcile=0;
  private lastMaintenance=0;
  private recordMaintenance?:Promise<void>;
  private reconciling=new Map<string,Promise<boolean>>();
  private reconcileOffline=new Map<string,{endpoint:Endpoint;sessionId:string|null;retryAt:number}>();
  readonly health=new TurnHealthTracker();
  readonly foregroundHealth:ForegroundHealth;
  readonly deliveryHealth:DeliveryHealth;
  readonly idleNotices:IdleNotices;
  readonly pairAnomalies:PairAnomalies;
  private hookTrust:CodexHookTrust;
  private codexHooks:CodexHooks;
  private hookChecks=new Map<string,Promise<void>>();
  private inFlightSending=new Set<string>();
  private hookIdentity?:WindowsIdentitySession;
  private hookReceipts=new Map<string,{ack:()=>Promise<void>;timer:NodeJS.Timeout}>();
  readonly incidents:RuntimeIncidents;
  private readonly runtimeHealth:BrokerHealthCoordinator;
  private providerRetries=new Map<string,Record<string,unknown>>();
  private providerRecovery:ProviderRecovery;
  private captureLaunch=captureUserLaunch;
  private launchPreferenceKey?:string;
  private readonly observeStartupReservationNotice:()=>boolean;

  constructor(readonly store:Store,readonly config:BridgeConfig,readonly adapters:Adapters,readonly home:string,readonly origin?:ServiceOrigin,readonly runtime?:{entry:string;generation:string;buildId?:string;windowsIndependent?:boolean},readonly resources?:ResourceHealth,configurationReload=new ConfigurationReload(home),private readonly handoffInProgress=()=>false){
    this.selectionResolver=new SelectionResolver(store,config,{actor:(...args)=>this.actor(...args),syncPendingWindows:(...args)=>this.syncPendingWindows(...args),probeRuntime:(...args)=>this.runtimeHealth.probeRuntime(...args),sendWithHealth:(...args)=>this.sendWithHealth(...args),applySelection:(...args)=>this.applySelection(...args),retireImplicitPartner:(...args)=>this.retireImplicitPartner(...args)});
    this.profileCoordination=new PartnerProfileCoordination({store,config,adapters,home},{
      lifecycle:id=>({stopped:this.stopped,enabled:this.enabled(id),preparing:this.memberLifecycle.isPreparing(id),restarting:this.memberLifecycle.isRestarting(id),retiring:this.memberLifecycle.isRetiring(id),takingOver:!!this.takeovers.get(id)}),
      beginChange:id=>this.memberLifecycle.beginRestart(id),
      pump:()=>this.pump(),
    });
    this.profiles=this.profileCoordination.profiles;
    adapters.codex.planSandbox=peer=>peer.host==='codex'&&peer.orchestratorRole==='plan'&&(this.config.partnerProfiles?.codexPlan?.sandbox??'read-only')==='read-only';
    adapters.agy.routingPrompt=peer=>{
      const resolved=this.resolveRouting(peer);
      this.store.setSetting('routingDelivered:'+peer.id,{revision:resolved.revision});
      return formatRoutingProfilePrompt(resolved);
    };
    this.incidents=new RuntimeIncidents(store);
    this.codexForeground=new CodexForegroundWindows(store,window=>this.endCodexForeground(window));
    this.windowRecovery=new WindowRecovery(store,probeProcesses,async peer=>{const endpoint=this.store.endpoint(peer.id);if(peer.host==='codex'&&endpoint){await this.adapters.codex.release(peer,endpoint);this.store.deactivate(peer.id,endpoint.epoch);}else if(peer.host==='agy'&&endpoint?.mode==='agy-acp'){await this.adapters.agy.release(peer);this.store.deactivate(peer.id,endpoint.epoch);}},peer=>this.memberLifecycle.nativeSessionState(peer),async input=>await managedCodexRegistration(store,this.home,input,(runtime,id)=>this.adapters.codex.inspectThread(runtime,id)));
    this.daemons=new CodexDaemons(store,config,home,input=>this.register(input));
    this.wakeSignals=new EmbeddedWakeSignals(store);
    this.codexWake=new CodexWakeSignals(store);
    this.subagentCompletions=new SubagentCompletions(store,this.codexWake);
    this.subagentCompletions.recoverBatches();
    this.codexDirect=new CodexDirectDelivery(store,{
      injectionState:(peer,endpoint,options)=>(endpoint.daemon?this.daemons:adapters.codex).injectionState(peer,endpoint,options),
      inject:(peer,endpoint,callId,output)=>(endpoint.daemon?this.daemons:adapters.codex).inject(peer,endpoint,callId,output),
      continueInjected:async(peer,endpoint,cause:Parameters<CodexAdapter['continueInjected']>[2]='partner')=>{
        const id=this.subagentCompletions.reserve(peer,'native_existing');
        if(!id)throw new DeliveryError('wake_coalesced','父会话已有待消费的唤醒。');
        try{const turn=await(endpoint.daemon?this.daemons:adapters.codex).continueInjected(peer,endpoint,cause);this.subagentCompletions.outcome(peer,id,'submitted',turn);return turn;}
        catch(error){this.subagentCompletions.outcome(peer,id,'not_submitted');throw error;}
      }
    });
    this.foregroundHealth=new ForegroundHealth(store);
    this.questions=new Questions(store,config);
    this.recovery=new Recovery(store);
    this.managedRecovery=new ManagedRecovery(store);
    this.providerRecovery=new ProviderRecovery(store);
    this.takeovers=new Takeovers(store,probeProcesses,undefined,peer=>this.memberLifecycle.nativeSessionState(peer));
    this.deletedSessions=new DeletedSessions(store,config,{
      presence:peer=>sessionPresence(store,peer,probeProcesses,home),
      holder:async peer=>{const state=await this.memberLifecycle.nativeSessionState(peer);if(state!=='dead')return state;try{await this.memberLifecycle.assertNoLiveSessionHolder(peer);return'dead';}catch{return'unknown';}},
      busy:peer=>this.producersPaused||this.startupBlocked(peer.id)||this.memberLifecycle.isPreparing(peer.id)||this.memberLifecycle.isRestarting(peer.id)||this.memberLifecycle.isRetiring(peer.id)||!!this.takeovers.get(peer.id)||!!this.store.setting('managedSessionConflict:'+peer.id)||this.managedRecovery.get(peer.id)?.state==='recovering',
      change:(pair,work)=>this.changePair(work,pair.id,[pair.agy,pair.codex]),cancel:id=>{this.questions.cancelPeer(id);this.cancelAgyWaiter(id,'session_deleted');},
      prepare:async(peer,source,authorize,beforeCreate)=>{await this.memberLifecycle.prepare(peer,{provisional:{peerId:source.id,sessionId:source.sessionId!,authorize,beforeCreate}});},
      beforeCreate:()=>{if(this.stopped)throw new BridgeError('stopping','协调器正在关闭。');this.requireIndependentBackground();},
      retire:id=>{const ids=this.memberLifecycle.queueRetirements([id]);this.background('deleted_replacement_retirement:'+id,()=>this.memberLifecycle.releaseOwned(ids));},
      notifyFailure:(peer,loss)=>this.background('deleted_replacement_notice:'+loss.id,()=>this.runtimeHealth.notifyDeletedReplacementFailure(peer,loss)),
    });
    this.transfers=new SessionTransfers(store,config,home,{hostingStatus:peer=>this.hostingStatus(peer),holder:peer=>this.memberLifecycle.nativeSessionState(peer),loaded:(peer,endpoint)=>adapters.codex.sessionState(peer,endpoint),daemon:async(peer,runtime)=>{
      const configHome=hostingRecord(store,peer)?.configHome;if(!configHome)return'unknown';
      try{const connection=await this.daemons.scan(configHome,runtime,true);return connection?connection.threads.some(thread=>thread.id===peer.sessionId)?'alive':'dead':'unknown';}catch{return'unknown';}
    },inspect:(runtime,id)=>adapters.codex.inspectThread(runtime,id),cleanup:async(peer,address,guard)=>{const note=await adapters.codex.releaseRuntime([],address,[{...peer,owner:'nxbridge'}],{guard});if(note)throw new BridgeError('holder_unknown',note);},prepare:async peer=>{await this.memberLifecycle.prepare(peer);},enabled:peer=>{this.requireEnabled(peer);this.memberLifecycle.codexRecycle.requireUnfenced(peer.id);},stop:async(peer,endpoint,guard)=>{
      const rpc=await adapters.codex.connect(endpoint.address),deadline=Date.now()+15000;
      while(true){const result=await rpc.request('thread/read',{threadId:peer.sessionId,includeTurns:false});if(result.thread?.id!==peer.sessionId)throw new BridgeError('session_changed','原生线程已改变。');const status=result.thread.status;
        if(status?.activeFlags?.some((flag:string)=>/approval|input/i.test(flag)))throw new BridgeError('pending_approval','请先 agybridge open codex 打开原会话并处理审批，再释放后台。');
        if(['idle','notLoaded'].includes(status?.type))break;if(Date.now()>=deadline)throw new BridgeError('native_work_pending','原生任务仍在运行，未停止后台；请等待完成后重试。');await delay(100);
      }
      await this.reconcile(peer.id);guard();
      await stopCodexRuntime({peer,endpoint,home,connect:address=>adapters.codex.connect(address),guard,onStopped:()=>this.retireCodexRuntime(endpoint)});
    }});
    store.applyRotation=rotation=>{this.questions.rotate(rotation);this.recovery.rotated(rotation.peerId);};
    store.applyContextEnd=peerId=>this.questions.endContext(peerId);
    this.deliveryHealth=new DeliveryHealth(store);
    this.takeoverPermissions=new TakeoverPermissions(store,this.deliveryHealth,{
      codex:{observe:(peer,original)=>adapters.codex.observeTakeoverPermission(peer,original),
        probe:(...args)=>adapters.codex.probeTakeoverPermission(...args),restore:(...args)=>adapters.codex.restoreTakeoverPermission(...args),
        probeGeneration:(peer,endpoint)=>adapters.codex.takeoverProbeGeneration(peer,endpoint),
        unavailable:takeoverRestoreUnavailable,references:peer=>adapters.codex.takeoverPermissionReferences(peer)},
    },{
      active:id=>!!this.takeovers.get(id),
      available:(peer,opening)=>{
        const endpoint=store.endpoint(peer.id);
        return peer.state==='ready'&&!this.producersPaused&&!this.startupBlocked(peer.id)&&this.enabled(peer.id)&&!hostingGate(store,peer)
          &&!this.memberLifecycle.isPreparing(peer.id)&&(opening||!this.memberLifecycle.isRestarting(peer.id))&&!this.memberLifecycle.isRetiring(peer.id)
          &&!!endpoint&&!matchingCodexForegroundWindows(store,endpoint.address,peer.sessionId??undefined).length;
      },
      authorized:(peer,endpoint,pair)=>this.enabled(pair.agy)&&this.enabled(pair.codex)&&!this.startupBlocked(peer.id)
        &&![pair.agy,pair.codex].some(id=>store.bindings.current(id)?.transitioning||store.endpoint(id)?.pendingContext)
        &&!this.memberLifecycle.isRetiring(peer.id)&&!matchingCodexForegroundWindows(store,endpoint.address,peer.sessionId??undefined).length,
      occupy:id=>this.memberLifecycle.beginRestart(id),stopped:()=>this.producersPaused,
    });
    this.takeovers.permissions=this.takeoverPermissions;
    adapters.codex.acceptedTakeoverPermission=id=>this.takeoverPermissions.accepted(id);
    this.codexTranscript=peer=>{
      const endpoint=store.endpoint(peer.id),known=store.setting<{sessionId:string;file:string}>('codexTranscript:'+peer.id);
      return endpoint?.nativeSession?.transcriptPath??(known?.sessionId===peer.sessionId?known.file:undefined)??(endpoint?.configHome&&peer.sessionId?sessionFile(endpoint.configHome,peer.sessionId):undefined);
    };
    this.turnEnds=new TurnEndCoordinator(store,this.deliveryHealth,{
      source:this.codexTranscript,
      owned:(peer,endpoint)=>{
        if(peer.owner!=='nxbridge')return false;
        if(peer.host==='codex'){
          const runtime=runtimeFor(home,{endpoint:endpoint.address})?.value;
          if(runtime?.kind!=='owned'||runtime.state!=='ready'||runtime.dedicated!==true||runtime.peerId!==peer.id)return false;
          const proof=store.setting<StoredLaunchProof>('managedLaunchProof:'+peer.id);
          const sessionMatches=runtime.sessionId===peer.sessionId||proof?.sessionId===peer.sessionId&&proof.runtimeId===runtime.id&&!!proof.configHome&&!!runtime.configHome&&sameDirectory(proof.configHome,runtime.configHome);
          return sessionMatches&&!!runtime.configHome&&!!endpoint.configHome&&sameDirectory(runtime.configHome,endpoint.configHome)&&runtime.pid===endpoint.pid&&runtime.procStart===endpoint.procStart
            &&(endpoint.address.startsWith('unix://')||runtime.authenticatedLoopback===true&&/^ws:\/\/127\.0\.0\.1:\d+$/.test(endpoint.address));
        }
        return peer.host==='agy'&&endpoint.mode==='agy-acp'&&endpoint.active===true;
      },
      stats:(peer,turnId,completed)=>{const endpoint=store.endpoint(peer.id);return endpoint?this.turnEndEvidence.get(peer,endpoint,turnId,completed):undefined;},
      gate:(background,foreground,boundary)=>this.completionGate(background,foreground,boundary),
    },()=>this.config.completionWakeLimit);
    const turnOrigin:NonNullable<CodexAdapter['turnOrigin']>=async(peer,cause)=>{
      const pair=store.pairFor(peer.id),endpoint=store.endpoint(peer.id);if(!pair||!endpoint)return;
      const mark=await this.turnEnds.origin(peer,cause);
      if(!this.codexWakeAllowed(peer,endpoint,pair.id))throw new DeliveryError('wake_unavailable','原生轮次准备期间配对或运行状态已改变。');
      return mark;
    };
    adapters.codex.turnOrigin=turnOrigin;this.daemons.turnOrigin=turnOrigin;
    store.onDeliveryObserved=message=>{
      if(store.pairFor(message.to)?.id!==message.pairId||!this.enabled(message.to))return;
      store.faults.sync('functional_delivery:'+message.to,()=>this.runtimeHealth.deliverySucceeded(store.peer(message.to)));
    };
    this.idleNotices=new IdleNotices(store,this.deliveryHealth);
    this.observeStartupReservationNotice=startupReservationNoticeObserver(home);
    this.pairAnomalies=new PairAnomalies(store,this.deliveryHealth,VERSION,resources,home,peer=>this.codexDelivery.hold(peer),peer=>hookPairIssues([
      ...this.codexHooks?.configIssues([peer.id])??[],...this.codexHooks?.runtimeIssues([peer.id])??[],
    ],()=>this.deferOutdatedServiceNotice()));
    this.hookTrust=new CodexHookTrust((configHome,cwd)=>readCodexHookTrust(this.config,this.home,configHome,cwd));
    this.references=new References(store);
    this.communicationTips=new CommunicationTips(store,{
      config:()=>this.config,blocked:peer=>hostingGate(store,peer)||providerBlocked(this.runtimeHealth.peerHealth(peer)),
      idle:peer=>{const pair=store.pairFor(peer.id);if(!pair)return;const other=store.peer(pair[otherHost(peer.host)]),episode=store.setting<{noticeId?:string}>('idleNotice:'+other.id);if(!episode?.noticeId)return;const notice=this.deliveryHealth.get(pair.id,peer.id,episode.noticeId);if(!notice||notice.admitted||notice.state!=='pending')return;return{id:notice.id,messageIds:store.seenSinceLastSendFacts(pair.id,other.id,store.bindings.current(other.id)?.activatedAt??pair.createdAt).map(m=>m.id)};},
      consumeIdle:(peer,id)=>{const pair=store.pairFor(peer.id);if(pair)this.deliveryHealth.outcome(pair.id,peer.id,id,'submitted');},
      routingMode:peer=>this.resolveRouting(peer).mode,
    });
    store.onCooperationChange=ids=>{for(const id of ids)store.faults.sync('cooperation_clock:'+id,()=>this.communicationTips.cooperation.changed(store.peer(id)));};
    store.onPairChange=(agyPeerId,paired)=>{
      try{
        const peer=this.store.getPeer(agyPeerId);
        if(!peer?.sessionId)return;
        const ep=this.store.endpoints(peer.id).filter(e=>e.active).sort((a,b)=>b.seenAt-a.seenAt)[0],native=ep?.native??ep;
        void this.agyConversations.syncPairedBestEffort({pid:native?.pid,procStart:native?.procStart,sessionId:peer.sessionId},paired);
      }catch{/* Best-effort tag sync must never affect pairing state transitions. */}
    };
    store.onPeerReady=peer=>{if(peer.host==='codex')this.recordCodexReady(peer);};
    this.configurationReload=configurationReload;this.configuration=new InHostConfiguration(home,Date.now,()=>this.configurationReload.apply(()=>this.applyConfiguration()),(name,data)=>this.store.event(name,data));
    const cancelContext=(peerId:string,sessionId?:string|null)=>{
      const peer=this.store.getPeer(peerId),targetSession=sessionId??peer?.sessionId;
      if(peer&&targetSession)this.configuration.cancel({host:peer.host,sessionId:targetSession});
      this.cancelAgyWaiter(peerId,sessionId?'context_rotated':'context_ended');
      store.onCooperationChange?.([peerId]);
    };
    store.onRotation=rotation=>cancelContext(rotation.peerId,rotation.oldSessionId);
    store.onContextEnd=peerId=>cancelContext(peerId);
    this.runtimeHealth=new BrokerHealthCoordinator({store,config,adapters,home,resources},{incidents:this.incidents,deliveryHealth:this.deliveryHealth,communicationTips:this.communicationTips,pairAnomalies:this.pairAnomalies,idleNotices:this.idleNotices,profiles:this.profiles,foregroundHealth:this.foregroundHealth,managedRecovery:this.managedRecovery,health:this.health,codexDirect:this.codexDirect,daemons:this.daemons,questions:this.questions,turnEnds:this.turnEnds},{hostingStatus:peer=>this.hostingStatus(peer),stopped:()=>this.producersPaused,startupPending:id=>this.startupBlocked(id),actor:(...args)=>this.actor(...args),enabled:(...args)=>this.enabled(...args),requireEnabled:(...args)=>this.requireEnabled(...args),hasAgyWaiter:id=>this.hasAgyWaiter(id),wakeAgyWaiter:id=>this.wakeAgyWaiter(id),signalCodexWake:(...args)=>this.signalCodexWake(...args),signalEmbeddedWake:(...args)=>this.signalEmbeddedWake(...args),refreshHookTrust:(...args)=>this.refreshHookTrust(...args),runtimeProbeFailed:id=>this.wakeMemberRecovery(id),
      agyDeliveryTurn:(peer,endpoint)=>typeof this.adapters.agy.deliveryTurn==='function'?this.adapters.agy.deliveryTurn(peer,endpoint):undefined,pumpStage:(...args)=>this.pumpStage(...args)});
    this.memberLifecycle=new BrokerLifecycleCoordinator({store,config,adapters,home},{profileCoordination:this.profileCoordination,deletedSessions:this.deletedSessions,takeovers:this.takeovers,takeoverPermissions:this.takeoverPermissions,managedRecovery:this.managedRecovery,transfers:this.transfers,runtimeHealth:this.runtimeHealth,deliveryHealth:this.deliveryHealth,daemons:this.daemons},{ 
      stopped:()=>this.stopped,
      producersPaused:()=>this.producersPaused,
      startupBlocked:id=>this.startupBlocked(id),
      startupRecoveryBlocked:id=>this.startupRecoveryBlocked(id),
      codexHookHold:id=>this.codexHooks?.deliveryHold(id),
      migrateCodexIdentity:(...args)=>this.migrateCodexIdentity(...args),
      restartCodexTransport:(peer,endpoint,options)=>this.restartCodex({peer_id:peer.id},{endpoint,options}),
      foldRecycleReceipt:(peer,receipt)=>this.observeCodexContext(peer,receipt,'回收前后的原生持久历史'),
      queuedDelivery:(id,accepted)=>this.queuedDelivery(id,accepted),
      wakeDelivery:id=>this.wakeScheduledDelivery(id,true),
      observeRuntimeDuplicates:snapshot=>this.scheduleDuplicateRetirement(snapshot),
    });
    this.codexDelivery=new CodexDeliveryGate(store,{
      paused:()=>this.producersPaused,enabled:id=>this.enabled(id),
      activationHold:id=>this.memberLifecycle.deliveryActivationHold(id),
      subscribed:(peer,endpoint)=>adapters.codex.hasSubscription(peer,endpoint),
      profileHeld:peer=>this.profiles.blocks(peer),childRunning:peer=>this.subagentCompletions.running(peer),
      profilePending:peer=>this.profiles.intent(peer)?.status==='pending',takingOver:id=>!!this.takeovers.get(id),
      subscriptionHold:id=>this.memberLifecycle.codexSubscriptionHold(id),
    });
    this.codexHooks=new CodexHooks(store,config,home,this.hookTrust,{
      autoRefresh:()=>this.codexHookAutoRefresh(),
      servingBuildId:()=>this.runtime?.buildId,
      paused:()=>this.producersPaused||this.startupActive,enabled:id=>this.enabled(id),afterPump:()=>this.pumping,
      inFlight:requestId=>this.restartRequests.has(requestId),
      endpoint:peer=>this.runtimeEndpoint(peer.id),evidence:peer=>this.pairAnomalies.evidence(peer),
      progress:(peer,endpoint)=>{
        const evidence=this.pairAnomalies.evidence(peer),health=this.runtimeHealth.peerHealth(peer);
        return[this.codexHookConditions(peer),adapters.codex.hookRestartProgress?.(peer,endpoint),
          evidence.lastHookAt,evidence.hookError,health?.turnId,health?.state,health?.lastProgressAt,
          store.peers().filter(child=>child.kind==='subagent'&&store.endpoints(child.id).some(value=>value.active&&codexRuntimeEndpoint(value,endpoint))).map(child=>[child.id,child.state,child.activityAt])];
      },
      workProgress:(peer,endpoint)=>[this.codexHookConditions(peer),store.peers().filter(member=>member.id===peer.id||member.kind==='subagent'&&store.endpoints(member.id).some(value=>value.active&&codexRuntimeEndpoint(value,endpoint)))
        .sort((left,right)=>left.id.localeCompare(right.id)).map(member=>{const health=this.runtimeHealth.peerHealth(member);return[member.id,member.state,member.model,member.effort,member.serviceTier,member.permission,health?.turnId,health?.state,health?.tools.length];})],
      readiness:(peer,endpoint)=>adapters.codex.hookRestartReadiness(peer,endpoint),
      restart:(peer,endpoint,onRequest)=>restartCodexClient({peer_id:peer.id,session_id:peer.sessionId!,...(store.pairFor(peer.id)?{pair_id:store.pairFor(peer.id)!.id}:{}),expected_runtime:codexRuntimeRoute(endpoint),preserve_pause:true,hooks_refresh:true},home,onRequest),
      changed:peer=>{this.refreshHookTrust(peer);const pair=store.pairFor(peer.id);if(pair)this.runtimeHealth.refreshNoticeConditions(pair,'codex_hooks_changed');},
      track:work=>this.background('codex_hooks_restart',()=>work),
    });
    store.selections.setHostingView(peer=>this.hostingStatus(peer));
    adapters.codex.bindOwnedRoutes?.(id=>this.memberLifecycle.ownedCodexRoute(id),id=>{
      const peer=this.stopped?undefined:this.store.getPeer(id);
      return peer?.host==='codex'&&peer.owner==='nxbridge'?peer.sessionId??undefined:undefined;
    });
    const on=(adapter:CodexAdapter|AgyAdapter,event:string,listener:(...args:any[])=>unknown,synchronous=false)=>{
      const settleReceipt=event==='contextObserved';
      const receive=(...args:any[])=>{
        const handoffFailure=event==='handoffFailed'&&this.handoff==='acquiring'&&!this.stopped;
        if(this.producersPaused&&!(this.handoff==='draining'&&settleReceipt)&&!handoffFailure){
          if(adapter!==adapters.codex||event!=='native')return;
          const {address,message}=args[0],session=message.params?.threadId??message.params?.thread?.id;
          const peer=typeof session==='string'?this.runtimePeer(session,address):undefined;
          if(!peer||!this.promotedObservers?.has(peer.id)&&!this.startupRoutes.incomplete(peer.id))return;
          this.health.observe(address,message);return;
        }
        if(synchronous){listener(...args);return;}
        const first=args[0],id=typeof first==='string'?first:first?.sessionId??first?.message?.params?.threadId??first?.address??'';
        void this.runtimeHealth.trackHealth(this.pumpStage('event:'+event+':'+id,()=>listener(...args)));
      };
      adapter.on(event,receive);this.detachObservers.push(()=>adapter.off?.(event,receive));
    };
    on(adapters.codex,'historyCompatibility',({sessionId,address,status,reason})=>{const peer=this.runtimePeer(sessionId,address);if(peer&&this.enabled(peer.id)){const key='codexHistoryCompatibility:'+peer.id,value={status,...(reason?{reason}:{})};if(JSON.stringify(this.store.setting(key))!==JSON.stringify(value))this.store.setSetting(key,value);}});
    on(adapters.codex,'native',({address,message,subscription,runtime})=>{
      if(message.method==='thread/deleted'){
        const peer=this.runtimePeer(message.params?.threadId,address),endpoint=peer?this.runtimeEndpoint(peer.id):undefined;
        if(peer&&endpoint&&endpoint.address===address)this.deletedSessions.deleted(peer,endpoint);
      }
      const lifecycle=['turn/started','turn/completed','hook/completed','item/started','item/completed','thread/tokenUsage/updated','error'].includes(message.method);
      const owner=lifecycle?this.runtimePeer(message.params?.threadId??message.params?.thread?.id,address):undefined;if(owner&&!this.enabled(owner.id))return;
      this.health.observe(address,message,subscription);if(message.method==='error'||message.method==='turn/completed')this.runtimeHealth.resetTurnCheck();
      const matchingEndpoints=owner?this.store.endpoints(owner.id).filter(endpoint=>endpoint.active&&endpoint.address===address&&(!runtime||codexRuntimeEndpoint(endpoint,{address,...runtime}))):[];
      const observedEndpoint=matchingEndpoints.length===1?matchingEndpoints[0]:undefined;
      if(owner&&observedEndpoint){
        if(message.method==='turn/completed'&&message.params?.turn?.status==='completed'){
          const turnId=message.params.turn.id;
          if(typeof turnId==='string'&&subscription&&subscription===this.adapters.codex.deliveryTurnSubscription?.(owner,observedEndpoint)){
            this.store.faults.sync('wake_completion:'+owner.id,()=>{
              const scope=this.codexWakeObservationScope(owner,observedEndpoint);
              if(scope)this.completeCodexWake(owner,scope,turnId);
            });
          }
          const hosted=hostingRecord(this.store,owner);
          if(hosted?.verified&&!hosted.verifying&&hosted.historyRecovery)writeHosting(this.store,owner,{historyRecovery:undefined});
        }
        this.turnEndEvidence.observe(owner,observedEndpoint,message);
        if(message.method==='turn/started'&&typeof message.params?.turn?.id==='string')this.turnEnds.begin(owner,message.params.turn.id);
        if(message.method==='turn/completed'&&message.params?.turn?.status!=='completed')this.turnEnds.native(owner,{turnId:message.params.turn.id,state:'failed'});
        if(message.method==='turn/completed'&&message.params?.turn?.status==='completed'&&typeof message.params.turn.id==='string')
          this.memberLifecycle.codexRecycle.observeDeliveredTurn(owner,message.params.turn.id,'completed');
      }
      if(owner&&message.method==='thread/tokenUsage/updated'){
        const tokens=message.params?.tokenUsage?.last?.inputTokens;
        if(Number.isSafeInteger(tokens)&&tokens>=0)this.communicationTips.cooperation.usage(owner,{tokens,at:Date.now()});
      }
      if(owner&&message.method==='item/completed'&&message.params?.item?.type==='contextCompaction')this.communicationTips.cooperation.compacted(owner,String(message.params.item.id));
      if(owner&&this.store.pairFor(owner.id)){
        const endpoint=this.store.endpoint(owner.id),budget=this.providerRetries.get(address)??this.store.setting<Record<string,unknown>>('providerRetries:'+address),scope=endpoint?.configHome&&budget?JSON.stringify([endpoint.configHome,address,budget.provider,budget.scope]):undefined;
        if(scope){const notice=this.providerRecovery.observe(owner,scope,message),pair=this.store.pairFor(owner.id);if(notice&&pair){const recipient=this.store.peer(pair[otherHost(owner.host)]);this.deliveryHealth.enqueue(pair.id,recipient.id,{...notice,scope:this.runtimeHealth.noticeScope(pair,recipient)});}}
      }
      if(owner?.state==='needsHuman'&&['item/completed','turn/completed'].includes(message.method)){
        const health=this.health.get(address,owner.sessionId!);
        if(health&&health.turnId===(message.params?.turnId??message.params?.turn?.id)&&health.state!=='needsHuman')this.store.updatePeer(owner.id,{state:['ready','failed'].includes(health.state)?'ready':'busy'});
      }
      if(message.method==='turn/completed'){
        const peer=owner;if(peer&&this.store.reconcilable(peer.id).length)queueMicrotask(()=>this.background('reconcile:'+peer.id,()=>this.reconcile(peer.id)));
        if(peer&&message.params?.turn?.status==='completed'){
          const turnId=message.params.turn.id;
          this.turnEnds.complete(peer,{turnId,completedAt:Date.now(),stats:observedEndpoint?this.turnEndEvidence.get(peer,observedEndpoint,turnId):undefined});
          const known=this.store.setting<{sessionId:string;file:string}>('codexTranscript:'+peer.id);
          if(known?.sessionId===peer.sessionId)this.subagentCompletions.settle(peer,known.file,turnId);
        }
        if(peer)this.background('turn_end:'+peer.id,async()=>{await this.turnEnds.scan(this.store.peer(peer.id));const pair=this.store.pairFor(peer.id);if(pair)this.turnEnds.refresh(pair);});
        if(peer&&message.params?.turn?.status==='failed'&&typeof message.params.turn.id==='string')this.pairAnomalies.integration(peer,{turnFailed:true,turnId:message.params.turn.id});
      }
      const ordinaryInput=(message.method==='item/started'||message.method==='item/completed')&&message.params?.item?.type==='userMessage';
      const peer=(message.method==='turn/started'||message.method==='hook/completed'||ordinaryInput)?owner:undefined;
      if(peer&&message.method==='turn/started'&&typeof message.params?.turn?.id==='string')this.codexDirect.continued(peer.id,message.params.turn.id);
      if(peer&&ordinaryInput&&!message.params.item.content?.some((entry:any)=>isEmbeddedWake(entry.text)))this.store.updatePeer(peer.id,{activityAt:Date.now()});
      if(peer&&message.method==='turn/started')this.pairAnomalies.integration(peer,{turn:true,turnId:message.params?.turn?.id??message.params?.turnId});
      const run=message.params?.run;
      if(peer&&observedEndpoint&&message.method==='hook/completed'&&run?.source==='plugin'&&/(?:agy|nx)bridge/.test(String(run.sourcePath??''))){
        const hookRuntime=codexRuntimeRoute(observedEndpoint);
        const guarded=run.status==='completed'?hookGuardTimeout(run.entries):undefined;
        const nativeHook=typeof run.eventName==='string'&&run.eventName.length<=64&&typeof run.durationMs==='number'&&Number.isFinite(run.durationMs)&&run.durationMs>=0?{event:run.eventName,durationMs:run.durationMs}:undefined;
        if(run.status==='failed'||guarded){
          this.store.event('hook.native.failed',{peerId:peer.id,sessionId:peer.sessionId,turnId:message.params?.turnId,event:run.eventName,startedAt:run.startedAt,completedAt:run.completedAt,durationMs:run.durationMs});
          this.pairAnomalies.integration(peer,{nativeHook,hookRuntime,hookError:guarded||(run.entries??[]).filter((entry:any)=>entry.kind==='error').map((entry:any)=>entry.text).join('; ')||'no detail'});
          this.refreshHookTrust(peer);
        }
        else if(run.status==='completed'){
          const failure=this.store.setting<{error:string}>('hookCallFailure:'+peer.id);
          this.pairAnomalies.integration(peer,{nativeHook,hookRuntime,...(failure?{hookError:failure.error}:{hook:true as const}),turnId:message.params?.turnId});
          const pair=this.store.pairFor(peer.id);if(pair)this.runtimeHealth.refreshNoticeConditions(pair,'codex_hook_completed');
        }
      }
    });
    on(adapters.codex,'providerRetries',({address,budget})=>{this.providerRetries.set(address,budget);this.store.setSetting('providerRetries:'+address,budget);});
    on(adapters.codex,'register',async(r:RegisterInput,memberId?:string)=>{
      if(memberId&&!this.enabled(memberId)||this.disabledRegistration(r))return;
      if(memberId){const peer=this.store.peer(memberId);if(peer.host!=='codex'||peer.sessionId!==r.sessionId||this.store.bindings.current(peer.id))return;this.store.adopt(peer.id,r);const ep=this.runtimeEndpoint(peer.id);if(ep)this.deletedSessions.observe(this.store.peer(peer.id),ep);this.background('codex_observe:'+peer.id,()=>this.observeActiveCodex(this.store.peer(peer.id)));this.wakeScheduledDelivery(peer.id);return;}
      const runtime=runtimeFor(this.home,{endpoint:r.endpoint.address})?.value;
      if(runtime?.peerId){
        const peer=this.store.peer(runtime.peerId);if(!peer.sessionId)return;
        if(r.kind==='subagent'||managedDescendant(this.store,peer,r)){r.kind='subagent';this.store.register(r);clearManagedChildConflict(this.store,peer,runtime.id,r);return;}
        if(peer.sessionId===r.sessionId){if(!this.store.setting('managedSessionConflict:'+peer.id)){this.store.adopt(peer.id,r);const ep=this.runtimeEndpoint(peer.id);if(ep)this.deletedSessions.observe(this.store.peer(peer.id),ep);this.wakeScheduledDelivery(peer.id);}return;}
        addManagedConflict(this.store,peer.id,runtime.id,r.sessionId);return;
      }
      const matches=this.store.peers().filter(p=>p.host==='codex'&&p.sessionId===r.sessionId&&this.store.endpoints(p.id).some(e=>e.mode==='app-server'&&e.address===r.endpoint.address)&&!this.store.bindings.current(p.id));
      if(matches.length>1)return;
      const peer=await this.windowRecovery.register(r),ep=this.runtimeEndpoint(peer.id);if(ep)this.deletedSessions.observe(peer,ep);this.background('codex_observe:'+peer.id,()=>this.observeActiveCodex(peer));this.wakeScheduledDelivery(peer.id);
    });
    on(adapters.codex,'sessionPolicy',({memberId,sessionId,policy,runtimeId,recoveredHistory})=>{const peer=this.store.getPeer(memberId);if(peer&&peer.sessionId===sessionId&&this.store.pairFor(peer.id)&&(!hostingRecord(this.store,peer)?.verificationRuntimeId||hostingRecord(this.store,peer)?.verificationRuntimeId===runtimeId))writeHosting(this.store,peer,{policy,verifying:false,verified:true,verificationError:undefined,...(recoveredHistory?{historyRecovery:recoveredHistory}:{})});},true);
    on(adapters.codex,'sessionVerifying',({memberId,sessionId,runtimeId,endpoint})=>{const peer=this.store.getPeer(memberId);if(peer&&peer.owner==='nxbridge'&&peer.sessionId===sessionId&&this.store.pairFor(peer.id))writeHosting(this.store,peer,{verifying:true,verified:false,verificationRuntimeId:runtimeId,verificationEndpoint:endpoint,verificationTakeoverId:undefined,verificationError:undefined});},true);
    on(adapters.codex,'sessionVerified',({memberId,sessionId,runtimeId})=>{
      this.store.faults.sync('codex_hooks_verified:'+memberId,()=>{
        const peer=this.store.getPeer(memberId),hosting=peer&&hostingRecord(this.store,peer),endpoint=peer&&this.store.endpoint(peer.id);
        if(!peer||peer.owner!=='nxbridge'||peer.sessionId!==sessionId||!endpoint||endpoint.runtimeId!==runtimeId
          ||hosting?.verificationRuntimeId&&hosting.verificationRuntimeId!==runtimeId||!adapters.codex.hasSubscription(peer,endpoint))return;
        this.store.transaction(()=>{
          if(this.store.pairFor(peer.id))writeHosting(this.store,peer,{verified:true,verifying:false,verificationError:undefined});
          if(peer.state==='paused'&&peer.pauseReason==='restart_incomplete')this.store.updatePeer(peer.id,{state:'ready',pauseReason:undefined});
          this.codexHooks.verified(this.store.peer(peer.id),runtimeId);
        });

        const runtime=runtimeFor(this.home,{id:runtimeId,peerId:peer.id,endpoint:endpoint.address})?.value;
        if(runtime&&runtime.sessionVerification?.sessionId===sessionId){completeRestartProfile(this.home,runtime);delete runtime.sessionVerification;saveManagedRuntime(this.home,runtime);}
      });
    },true);
    on(adapters.codex,'sessionVerificationFailed',({memberId,sessionId,runtimeId,endpoint,error,takeover})=>{
      const peer=this.store.getPeer(memberId);
      if(peer&&peer.owner==='nxbridge'&&peer.sessionId===sessionId&&this.store.pairFor(peer.id)&&(takeover||hostingRecord(this.store,peer)?.verificationRuntimeId===runtimeId)){
        const step=takeover?TAKEOVER_VERIFY_STEPS[error.code as keyof typeof TAKEOVER_VERIFY_STEPS]:undefined;
        writeHosting(this.store,peer,{...(takeover?{verifying:true,verified:false,verificationRuntimeId:runtimeId,verificationEndpoint:endpoint}:{}),
          verificationTakeoverId:takeover?this.takeovers.get(peer.id)?.id:undefined,
          verificationError:{...error,message:step?[error.message,step].join(' '):error.message}});
      }
    });
    on(adapters.codex,'state',(id:string,state:PeerState,address?:string)=>{
      if(state==='offline'&&address){const runtime=runtimeFor(this.home,{endpoint:address})?.value;if(runtime?.peerId)clearManagedConflict(this.store,runtime.peerId,runtime.id,id);}
      const p=this.runtimePeer(id,address),newActivity=p&&!['busy','needsHuman'].includes(p.state);
      if(p&&this.enabled(p.id)&&(p.state!=='paused'||p.kind==='subagent')){
        if(state==='ready'&&address!==undefined&&!this.store.endpoints(p.id).some(endpoint=>endpoint.active&&endpoint.address===address))return;
        const current=this.store.updatePeer(p.id,{state});
        if(state==='ready'&&p.state==='ready')this.recordCodexReady(current,address);
      }
      if(p?.kind==='subagent'&&state==='offline')for(const endpoint of this.store.endpoints(p.id))if(endpoint.mode==='app-server'&&endpoint.address===address)this.store.deactivate(p.id,endpoint.epoch);
      if(p&&['busy','needsHuman'].includes(state))return this.observeActiveCodex(this.store.peer(p.id),newActivity);
    });
    on(adapters.codex,'permission',(id:string,permission:Peer['permission'],address?:string)=>{const p=this.runtimePeer(id,address);if(p&&this.enabled(p.id))this.store.updatePeer(p.id,{permission});});
    on(adapters.codex,'profile',(id:string,input:RegisterInput,address?:string)=>{const p=this.runtimePeer(id,address);if(p&&this.enabled(p.id)){const profile=runtimeProfile(p,input);this.profiles.observed(this.store.updatePeer(p.id,{model:profile.model,effort:profile.effort,serviceTier:profile.serviceTier}),input);}});
    on(adapters.codex,'interrupted',(id:string,address?:string,turnId?:string)=>{const p=this.runtimePeer(id,address);if(p&&this.enabled(p.id)&&!this.recoveredCodexInterrupt(p,turnId,address)){this.questions.cancelPeer(p.id);this.store.updatePeer(p.id,{state:'paused',pauseReason:'interrupted'});}});
    on(adapters.codex,'turnStarted',(id:string,address?:string)=>{const p=this.runtimePeer(id,address);if(p&&this.enabled(p.id)&&(p.state!=='paused'||p.kind==='subagent'))this.store.updatePeer(p.id,{state:'busy'});});
    on(adapters.codex,'runtimeStopped',(runtime:Endpoint)=>this.retireCodexRuntime(runtime));
    on(adapters.codex,'threadUnconfirmed',(id:string,address:string)=>{
      const peer=this.runtimePeer(id,address),endpoint=peer?this.store.endpoint(peer.id):undefined;
      if(peer&&endpoint?.address===address)this.runtimeHealth.recordRuntimeProbeFailure(peer,endpoint);
    });
    on(adapters.codex,'disconnected',(address:string)=>{this.health.forget(address);this.turnEndEvidence.disconnected(address,this.store.peers(),peer=>this.store.endpoint(peer.id));this.disconnected(address);});
    on(adapters.codex,'turnOriginObserved',(peerId:string,turnId:string,cause:string)=>{
      const peer=this.store.getPeer(peerId),endpoint=peer?this.store.endpoint(peer.id):undefined;
      if(peer&&endpoint&&cause==='partner')this.turnEndEvidence.partner(peer,endpoint,turnId);
    });
    on(adapters.codex,'diagnostic',(message:string)=>this.store.event('diagnostic',{message}));
    on(adapters.codex,'managedLaunchReady',({peerId,sessionId,runtimeId}:{peerId:string;sessionId:string;runtimeId:string})=>{
      const peer=store.getPeer(peerId);
      if(peer?.sessionId!==sessionId||peer.owner!=='nxbridge'||!this.enabled(peer.id))return;
      store.faults.sync('codex_launch_proof:'+peer.id,()=>{
        const runtime=runtimeFor(this.home,{peerId})?.value;
        if(runtime?.kind==='owned'&&runtime.id===runtimeId)commitCodexLaunchProof(store,peer,runtime);
      });
    },true);
    on(adapters.codex,'handoffFailed',({memberId,stage,code}:CodexHandoffFailure)=>{
      this.store.faults.failed('handoff_'+stage+':'+memberId,new BridgeError(code,'原生订阅交接未完成，原任务已保留（'+code+'）。'));
    },true);
    on(adapters.codex,'contextObserved',(receipt:CodexContextReceipt&{sessionId:string;address:string})=>{
      if(this.stopped)return;
      const peer=this.runtimePeer(receipt.sessionId,receipt.address);
      if(peer&&this.enabled(peer.id)&&this.store.endpoints(peer.id).some(e=>e.active&&e.mode==='app-server'&&e.address===receipt.address))this.observeCodexContext(peer,receipt,'item/completed');
    });
    on(adapters.agy,'state',(sessionId:string,state:PeerState)=>{
      const peer=this.agyRuntimePeer(sessionId);
      if(!peer||!this.enabled(peer.id))return;
      if(peer.state!=='paused')this.store.updatePeer(peer.id,{state});
      if(state==='busy'){
        const turnId=randomUUID();
        this.store.setSetting('agyActiveTurn:'+peer.id,turnId);
        this.turnEnds.begin(peer,turnId);
      }
      if(state==='ready')queueMicrotask(()=>void this.pump());
    });
    on(adapters.agy,'profile',(sessionId:string,input:{model?:string;effort?:string|number})=>{
      const peer=this.agyRuntimePeer(sessionId);
      if(peer&&this.enabled(peer.id)){
        const profile=runtimeProfile(peer,input);
        this.profiles.observed(this.store.updatePeer(peer.id,{model:profile.model,effort:profile.effort}),input);
      }
    });
    on(adapters.agy,'permission',(sessionId:string,permission:Peer['permission'],mode?:string)=>{
      const peer=this.agyRuntimePeer(sessionId);
      if(!peer||!this.enabled(peer.id))return;
      if(peer.permission!==permission)this.store.updatePeer(peer.id,{permission});
      for(const ep of this.store.endpoints(peer.id))if(ep.active&&ep.mode==='agy-acp'){
        this.store.saveEndpoint({...ep,nativePermission:{permission,...(mode?{mode}:ep.nativePermission?.mode?{mode:ep.nativePermission.mode}:{}),observedAt:Date.now()}});
      }
    });
    on(adapters.agy,'usage',(sessionId:string,usage:{tokens:number;at:number})=>{
      const peer=this.agyRuntimePeer(sessionId);
      if(peer&&this.enabled(peer.id)&&Number.isSafeInteger(usage.tokens)&&usage.tokens>=0)this.communicationTips.cooperation.usage(peer,usage);
    });
    on(adapters.agy,'turnCompleted',(sessionId:string)=>{
      const peer=this.agyRuntimePeer(sessionId);
      if(peer&&this.enabled(peer.id)){
        const turnId=this.store.setting<string>('agyActiveTurn:'+peer.id)??randomUUID();
        this.turnEnds.complete(peer,{turnId,completedAt:Date.now()});
        queueMicrotask(()=>void this.pump());
      }
    });
    on(adapters.agy,'disconnected',(epoch:string)=>{
      for(const ep of this.store.endpoints())if(ep.mode==='agy-acp'&&ep.epoch===epoch){
        if(!this.enabled(ep.peerId))continue;
        this.store.saveEndpoint({...ep,active:false});
        const peer=this.store.peer(ep.peerId);
        if(peer.state!=='offline'&&peer.state!=='paused')this.store.updatePeer(peer.id,{state:'offline'});
      }
    });
    on(adapters.agy,'diagnostic',(message:string)=>this.store.event('diagnostic',{message}));
  }

  private agyRuntimePeer(sessionId:string):Peer|undefined{
    const matches=this.store.peers().filter(p=>p.host==='agy'&&p.sessionId===sessionId&&this.store.endpoints(p.id).some(e=>e.mode==='agy-acp'));
    return matches.length===1?matches[0]:this.store.find('agy',sessionId);
  }

  private markAgySubagentSpawn(peerId:string,toolId?:string):void{
    const now=Date.now(),existing=this.agySubagentSpawns.get(peerId)??new Map<string,number>();
    for(const [key,expiresAt] of existing)if(expiresAt<=now)existing.delete(key);
    existing.set(toolId??'__anon__',now+600_000);
    this.agySubagentSpawns.set(peerId,existing);
  }

  private clearAgySubagentSpawn(peerId:string,toolId?:string):void{
    if(!toolId){this.agySubagentSpawns.delete(peerId);return;}
    const existing=this.agySubagentSpawns.get(peerId);
    if(!existing)return;
    existing.delete(toolId);
    existing.delete('__anon__');
    if(!existing.size)this.agySubagentSpawns.delete(peerId);
  }

  private hasActiveAgySubagentSpawn(peerId:string):boolean{
    const existing=this.agySubagentSpawns.get(peerId);
    if(!existing)return false;
    const now=Date.now();
    for(const [key,expiresAt] of existing)if(expiresAt<=now)existing.delete(key);
    if(!existing.size){this.agySubagentSpawns.delete(peerId);return false;}
    return true;
  }

  private resolveAgySubagentRegistration(input:RegisterInput):{parentId?:string}|undefined{
    if(input.kind==='root'&&input.agyRootConfirmed)return;
    const sameSession=this.store.peers().filter(peer=>peer.host==='agy'&&peer.sessionId===input.sessionId);
    const existingChild=sameSession.find(peer=>peer.kind==='subagent');
    if(existingChild)return{parentId:existingChild.parentId??input.parentId};
    const probeWindow=registrationWindow({...input,kind:'root'}),bound=probeWindow?this.store.bindings.get(windowKey(probeWindow)):undefined;
    if(input.kind!=='subagent'&&bound?.active&&bound.sessionId===input.sessionId)return undefined;
    const candidates:AgyCandidateParent[]=[];
    const addCandidate=(peer:Peer|undefined)=>{
      if(!peer?.sessionId||peer.sessionId===input.sessionId||candidates.some(c=>c.sessionId===peer.sessionId))return;
      candidates.push({sessionId:peer.sessionId,artifactsDir:this.store.endpoint(peer.id)?.nativeSession?.artifactsDir});
    };
    if(bound?.active)addCandidate(this.store.getPeer(bound.peerId));
    for(const peer of this.store.peers()){
      if(peer.host!=='agy'||!peer.sessionId)continue;
      if(input.endpoint.pid&&input.endpoint.procStart&&this.store.endpoints(peer.id).some(ep=>{const native=ep.native??ep;return native.pid===input.endpoint.pid&&native.procStart===input.endpoint.procStart;})){
        addCandidate(peer);
      }
    }
    const detected=detectAgySubagentLineage({
      conversationId:input.sessionId,
      configHome:input.endpoint.configHome,
      transcriptPath:input.endpoint.nativeSession?.transcriptPath,
      candidates,
    });
    if(detected?.isSubagent)return{parentId:input.parentId??detected.parentId??(bound?.active&&bound.sessionId!==input.sessionId?bound.sessionId:undefined)};
    if(input.kind==='subagent')return{parentId:input.parentId??(bound?.active&&bound.sessionId!==input.sessionId?bound.sessionId:undefined)};
    if(detected?.isSubagent===false)return undefined;
    if(bound?.active&&bound.sessionId!==input.sessionId&&this.hasActiveAgySubagentSpawn(bound.peerId)&&!this.store.bindings.known(bound.peerId,input.sessionId)){
      return{parentId:bound.sessionId};
    }
    return undefined;
  }

  hasAgyWaiter(peerId:string):boolean{
    return this.agyWaiters.has(this.store.agyRootId(peerId));
  }

  private agyOrchestrator(rootPeerId:string):AgyOrchestratorState|undefined{
    return this.store.setting<AgyOrchestratorState>('agyOrchestrator:'+this.store.agyRootId(rootPeerId));
  }

  private setAgyOrchestrator(rootPeerId:string,state:AgyOrchestratorState):void{
    this.store.setSetting('agyOrchestrator:'+this.store.agyRootId(rootPeerId),state);
  }

  private totalAgyPendingCount(rootPeer:Peer):number{
    return this.store.agyFamilyPeers(rootPeer.id).reduce((sum,member)=>sum+this.store.pendingCount(member.id),0);
  }

  private takeAgyAwaitReply(peerId:string):AgyAwaitReply|undefined{
    const key='agyAwaitReply:'+peerId,expected=this.store.setting<AgyAwaitReply>(key);
    if(expected)this.store.setSetting(key,null);
    return expected;
  }

  private takeFamilyAgyAwaitReplies(rootPeer:Peer):{peer:Peer;expected:AgyAwaitReply}[]{
    const results:{peer:Peer;expected:AgyAwaitReply}[]=[];
    for(const member of this.store.agyFamilyPeers(rootPeer.id)){
      const expected=this.takeAgyAwaitReply(member.id);
      if(expected)results.push({peer:member,expected});
    }
    return results;
  }

  private hasUnresolvedPlanReply(rootPeer:Peer):boolean{
    const orch=this.agyOrchestrator(rootPeer.id);
    for(const member of this.store.agyFamilyPeers(rootPeer.id)){
      const pair=this.store.pairFor(member.id);
      if(!pair||pair.paused||!this.enabled(pair.codex))continue;
      const planExpected=this.store.setting<AgyAwaitReply>('agyPlanAwait:'+member.id);
      if(planExpected){
        if(this.agyReplyUnresolved(member,pair,planExpected))return true;
        this.store.setSetting('agyPlanAwait:'+member.id,null);
      }
      if(orch?.phase==='plan'){
        const expected=this.store.setting<AgyAwaitReply>('agyAwaitReply:'+member.id);
        if(expected&&this.agyReplyUnresolved(member,pair,expected))return true;
      }
    }
    return false;
  }

  private projectAgyActorForPeer(actor:Actor,targetPeerId:string):Actor{
    if(actor.host!=='agy')return actor;
    const base=this.store.resolve(actor);
    if(!base)return actor;
    const rootId=this.store.agyRootId(base.id);
    const target=this.store.getPeer(targetPeerId);
    if(!target||target.slotOf!==rootId||!target.orchestratorRole)return actor;
    return this.store.ensureAgySlot(this.store.peer(rootId),actor,target.orchestratorRole).actor;
  }

  private agyQuestionActor(actor:Actor,requestId:string):Actor{
    if(actor.host!=='agy')return actor;
    const base=this.store.resolve(actor);
    if(!base)return actor;
    const rootId=this.store.agyRootId(base.id);
    try{
      const q=this.store.question(requestId);
      for(const partyId of [q.from,q.to]){
        const party=this.store.getPeer(partyId);
        if(party&&party.host==='agy'&&party.slotOf===rootId)return this.projectAgyActorForPeer(actor,party.id);
      }
    }catch{/* let Questions.get report missing question */}
    return actor;
  }

  private agySelectionActor(actor:Actor,selectionId:string):Actor{
    if(actor.host!=='agy')return actor;
    const targetPeerId=this.store.selections.selectionPeerId(selectionId);
    return targetPeerId?this.projectAgyActorForPeer(actor,targetPeerId):actor;
  }

  private resolveAgyTarget(actor:Actor,partnerRole?:PartnerRoleSelector,phase?:OrchestratorPhase):{peer:Peer;actor:Actor;phase?:OrchestratorPhase;role?:PartnerRole}{
    if(actor.host!=='agy')return{peer:this.partnerActor(actor),actor};
    const base=this.partnerActor(actor),root=this.store.peer(this.store.agyRootId(base.id));
    const orch=this.agyOrchestrator(root.id);
    if(phase){
      this.setAgyOrchestrator(root.id,{...(orch?.lastPrompt!==undefined?{lastPrompt:orch.lastPrompt}:{}),active:true,phase,updatedAt:Date.now()});
    }else if(partnerRole==='plan'||partnerRole==='execute'){
      this.setAgyOrchestrator(root.id,{...(orch?.lastPrompt!==undefined?{lastPrompt:orch.lastPrompt}:{}),active:true,phase:orch?.phase??partnerRole,updatedAt:Date.now()});
    }
    const effectivePhase:OrchestratorPhase|undefined=phase
      ??(partnerRole==='plan'||partnerRole==='execute'?partnerRole:orch?.active?orch.phase:this.store.endpoint(root.id)?.nativePermission?.mode==='plan'?'plan':undefined);
    if(this.config.orchestratorMode==='single'||(effectivePhase===undefined&&(!partnerRole||partnerRole==='auto'))){
      return{peer:root,actor,...(effectivePhase?{phase:effectivePhase}:{})};
    }
    const role:PartnerRole=partnerRole&&partnerRole!=='auto'?partnerRole:(effectivePhase??'execute');
    const slot=this.store.ensureAgySlot(root,actor,role);
    return{peer:slot.peer,actor:slot.actor,phase:effectivePhase??role,role};
  }

  private agyReplyUnresolved(peer:Peer,pair:Pair,expected:AgyAwaitReply):boolean{
    if(expected.pairId!==pair.id)return false;
    if(expected.kind==='question')return this.store.questions(true).some(q=>q.id===expected.id&&q.from===peer.id&&q.pairId===pair.id&&q.expiresAt>Date.now());
    try{
      const m=this.store.message(expected.id);
      return m.pairId===pair.id&&m.from===peer.id&&m.replyExpected===true&&!['responded','refused','expired'].includes(m.state);
    }catch(error){if(error instanceof BridgeError&&error.code==='message_missing')return false;throw error;}
  }

  private cancelAgyWaiter(peerId:string,reason:string):void{
    const rootId=this.store.agyRootId(peerId);
    const root=this.store.getPeer(rootId);
    if(root){
      this.takeFamilyAgyAwaitReplies(root);
      for(const member of this.store.agyFamilyPeers(root.id))this.store.setSetting('agyPlanAwait:'+member.id,null);
    }else{
      this.takeAgyAwaitReply(peerId);
      this.store.setSetting('agyPlanAwait:'+peerId,null);
    }
    const waiter=this.agyWaiters.get(rootId);
    if(!waiter)return;
    this.agyWaiters.delete(rootId);
    if(waiter.timer)clearTimeout(waiter.timer);
    waiter.resolve({status:'cancelled',reason,messages:[]});
  }

  private drainAgyTuiMessages(peer:Peer,pair:Pair,evidence:string):Record<string,unknown>[]{
    return this.store.transaction(()=>{
      const selected=this.store.pending(peer.id),messages:Record<string,unknown>[]=[];
      const expected=this.store.setting<AgyAwaitReply>('agyAwaitReply:'+peer.id);
      const planExpected=this.store.setting<AgyAwaitReply>('agyPlanAwait:'+peer.id);
      let bytes=Buffer.byteLength(JSON.stringify({messages:[],status:'received'}));
      for(const m of selected){
        const body=this.deliveryBody(m);if(body===undefined)continue;
        const message={message_id:m.id,from:modelPeerName(this.store.peer(m.from)),...(pair.role?{partner_role:pair.role}:{}),message:body,...(m.replyExpected?{reply_expected:true}:{}),...(m.inReplyTo?{in_reply_to:m.inReplyTo}:{}),...(m.via?{via:m.via}:{}),...fileHintFields(body,peer.cwd)};
        const size=Buffer.byteLength(JSON.stringify(message))+(messages.length?1:0);
        if(messages.length&&bytes+size>RECEIVE_BATCH_BYTES)break;
        if(!this.store.claim(m.id))continue;
        messages.push(message);bytes+=size;
        this.store.transition(m.id,'contextObserved',evidence);
        if(expected?.pairId===pair.id&&(expected.kind==='message'?m.inReplyTo===expected.id:m.callId==='question-result:'+expected.id)){
          this.store.setSetting('agyAwaitReply:'+peer.id,null);
        }
        if(planExpected?.pairId===pair.id&&(planExpected.kind==='message'?(m.inReplyTo===planExpected.id||(!m.inReplyTo&&m.createdAt>=planExpected.at)):m.callId==='question-result:'+planExpected.id)){
          this.store.setSetting('agyPlanAwait:'+peer.id,null);
        }
        this.communicationTips.partnerReceived(peer,m);
        if(messages.length===20)break;
      }
      if(messages.length){
        const endpoint=this.store.endpoint(peer.id);
        this.runtimeHealth.deliverySucceeded(peer,endpoint);
      }
      return messages;
    });
  }

  private drainAgyTuiFamilyMessages(rootPeer:Peer,evidence:string,partnerRole?:PartnerRoleSelector):Record<string,unknown>[]{
    const targets=this.store.agyFamilyPeers(rootPeer.id).filter(member=>{
      if(!partnerRole||partnerRole==='auto')return true;
      return partnerRole==='plan'?member.orchestratorRole==='plan':!member.slotOf;
    });
    const combined:Record<string,unknown>[]=[];
    for(const member of targets){
      const pair=this.store.pairFor(member.id);
      if(!pair||pair.agy!==member.id||pair.paused||!this.enabled(member.id)||!this.enabled(pair.codex))continue;
      if(combined.length>=20)break;
      combined.push(...this.drainAgyTuiMessages(member,pair,evidence));
    }
    return combined;
  }

  private async drainAgyTuiPayload(rootPeer:Peer,actor:Actor,evidence:string):Promise<{messages:Record<string,unknown>[];notices:{notice_id:string;source:string;message:string}[];interventions:string[]}>{
    const messages=this.drainAgyTuiFamilyMessages(rootPeer,evidence);
    const notices:RuntimeNotice[]=[];
    for(const member of this.store.agyFamilyPeers(rootPeer.id)){
      const pair=this.store.pairFor(member.id);
      if(!pair||pair.agy!==member.id||pair.paused||!this.enabled(member.id)||!this.enabled(pair.codex))continue;
      const slotActor=member.id===rootPeer.id?actor:this.projectAgyActorForPeer(actor,member.id);
      const slotNotices=await this.runtimeHealth.prepareNotices(slotActor,undefined,true,false,true).catch(()=>[] as RuntimeNotice[]);
      notices.push(...slotNotices);
    }
    const interventions:string[]=[];
    for(const notice of notices){
      for(const id of notice.interventionIds??(notice.interventionId?[notice.interventionId]:[])){
        this.turnEnds.entered(rootPeer,id);
        interventions.push(id);
      }
    }
    return{messages,notices:notices.map(n=>({notice_id:n.id,source:n.source??'runtime_monitor',message:n.message})),interventions};
  }

  wakeAgyWaiter(peerId:string):boolean{
    const rootId=this.store.agyRootId(peerId);
    const waiter=this.agyWaiters.get(rootId);
    if(!waiter)return false;
    this.agyWaiters.delete(rootId);
    if(waiter.timer)clearTimeout(waiter.timer);
    const rootPeer=this.store.getPeer(rootId);
    const activePairs=rootPeer?this.store.agyFamilyPeers(rootPeer.id).map(member=>this.store.pairFor(member.id)).filter((p):p is Pair=>!!p&&!p.paused&&this.enabled(p.agy)&&this.enabled(p.codex)):[];
    if(!rootPeer||!activePairs.length||!this.enabled(rootPeer.id)){
      const anyPair=rootPeer?this.store.agyFamilyPeers(rootPeer.id).some(member=>!!this.store.pairFor(member.id)):false;
      this.agyRecentWake.set(rootId,{at:Date.now()});
      waiter.resolve({status:!anyPair?'unpaired':'paused',messages:[]});
      return true;
    }
    void this.drainAgyTuiPayload(rootPeer,waiter.actor,'AGY wait_partner 唤醒返回结果进入上下文').then(({messages,notices,interventions})=>{
      this.agyRecentWake.set(rootId,{at:Date.now(),...(interventions.length?{interventions}:{})});
      waiter.resolve({status:messages.length||notices.length?'received':'woken',messages,...(notices.length?{notices}:{})});
    },error=>{
      this.agyRecentWake.set(rootId,{at:Date.now()});
      this.store.event('agy.waiter.drain_failed',{peerId:rootId,error:describeError(error)});
      waiter.resolve({status:'woken',messages:[]});
    });
    return true;
  }

  private async waitAgyPartner(raw:unknown):Promise<unknown>{
    const p=z.object({actor:actorSchema,timeout_ms:z.number().int().nonnegative().max(3_600_000).optional()}).strict().parse(raw);
    const basePeer=this.partnerActor(p.actor);
    if(basePeer.host!=='agy')throw new BridgeError('invalid_target','wait_partner 仅适用于 AGY 会话。');
    const peer=this.store.peer(this.store.agyRootId(basePeer.id));
    this.takeFamilyAgyAwaitReplies(peer);
    if(!this.enabled(peer.id))return{...this.offResult(peer),messages:[]};
    const pairs=this.store.agyFamilyPeers(peer.id).map(member=>this.store.pairFor(member.id)).filter((pair):pair is Pair=>!!pair&&pair.agy!==undefined);
    if(!pairs.length)return{status:'unpaired',messages:[],notice:'当前 AGY 窗口尚未配对搭档。'};
    const enabledPairs=pairs.filter(pair=>this.enabled(pair.codex));
    if(!enabledPairs.length)return{...this.offResult(this.store.peer(pairs[0]!.codex)),messages:[]};
    if(enabledPairs.every(pair=>pair.paused)||peer.state==='paused'||peer.state==='needsHuman')return{status:'paused',messages:[]};
    const endpoint=this.store.endpoint(peer.id);
    if(endpoint?.mode==='agy-acp')return{status:'automatic',messages:[],notice:'后台 AGY ACP 会话通过原生 prompt 自动收信，无需 wait_partner。'};
    const immediate=await this.drainAgyTuiPayload(peer,p.actor,'AGY wait_partner 立即返回待收消息');
    if(immediate.messages.length||immediate.notices.length){
      this.agyRecentWake.set(peer.id,{at:Date.now(),...(immediate.interventions.length?{interventions:immediate.interventions}:{})});
      return{status:'received',messages:immediate.messages,...(immediate.notices.length?{notices:immediate.notices}:{})};
    }
    const previous=this.agyWaiters.get(peer.id);
    if(previous){
      this.agyWaiters.delete(peer.id);
      if(previous.timer)clearTimeout(previous.timer);
      previous.resolve({status:'replaced',messages:[],notice:'被新的 wait_partner 监听替换。'});
    }
    return new Promise<unknown>(resolve=>{
      const id=randomUUID();
      const waiter:AgyWaiter={id,peerId:peer.id,sessionId:peer.sessionId??p.actor.sessionId,epoch:this.store.bindings.current(peer.id)?.epoch,actor:p.actor,resolve};
      if(p.timeout_ms&&p.timeout_ms>0){
        waiter.timer=setTimeout(()=>{
          if(this.agyWaiters.get(peer.id)?.id===id){
            this.agyWaiters.delete(peer.id);
            resolve({status:'timeout',messages:[]});
          }
        },p.timeout_ms);
        waiter.timer.unref();
      }
      this.agyWaiters.set(peer.id,waiter);
    });
  }

  private retireCodexRuntime(runtime:Pick<Endpoint,'address'|'pid'|'procStart'|'runtimeId'>):void{
    for(const endpoint of this.store.endpoints())if(codexRuntimeEndpoint(endpoint,runtime)){
      this.store.deactivate(endpoint.peerId,endpoint.epoch);
      const peer=this.store.peer(endpoint.peerId);if(peer.kind==='subagent'&&!this.store.endpoint(peer.id))this.store.updatePeer(peer.id,{state:'offline'});
    }
  }
  private runtimePeer(sessionId:string,address?:string):Peer|undefined{
    const matches=this.store.peers().filter(p=>p.host==='codex'&&p.sessionId===sessionId&&!this.store.bindings.current(p.id)&&(!address||this.store.endpoints(p.id).some(e=>e.address===address)));
    return matches.length===1?matches[0]:undefined;
  }
  private observeActiveCodex(peer:Peer,refresh=false):Promise<void>{
    const endpoint=this.store.endpoint(peer.id);
    if(this.stopped||!codexUserWindow(peer)||!this.enabled(peer.id)||hostingGate(this.store,peer)||!['busy','needsHuman'].includes(peer.state)||!peer.sessionId||endpoint?.mode!=='app-server'||endpoint.daemon)return Promise.resolve();
    const key=endpoint.address+'|'+peer.sessionId,pending=this.codexObservationChecks.get(key);
    if(pending){if(refresh)this.codexObservationRefresh.add(key);return pending;}
    const current=()=>!this.stopped&&this.enabled(peer.id)&&codexUserWindow(this.store.peer(peer.id))&&this.store.peer(peer.id).sessionId===peer.sessionId&&this.store.endpoint(peer.id)?.epoch===endpoint.epoch;
    let observed=peer;
    const work=(async()=>{
      do{
        this.codexObservationRefresh.delete(key);
        await this.adapters.codex.observeActive(observed,endpoint);if(!current())return;
        const revision=this.health.revision(endpoint.address,peer.sessionId!),snapshot=await this.adapters.codex.injectionState(peer,endpoint);if(!current())return;
        this.health.read(endpoint.address,snapshot.thread,revision);
        const turn=snapshot.thread.turns?.at(-1);if(turn?.id)this.codexDirect.continued(peer.id,turn.id);
        const receipts=[...snapshot.history.receipts,...(snapshot.thread.turns??[]).flatMap(turn=>(turn.items??[]).flatMap((item:any)=>codexContextReceipts(item,turn.id)))];
        for(const receipt of receipts)this.observeCodexContext(peer,receipt,'恢复运行中观察');
        observed=this.store.peer(peer.id);
      }while(this.codexObservationRefresh.has(key)&&['busy','needsHuman','ready'].includes(observed.state)&&!hostingGate(this.store,observed));
    })().finally(()=>{if(this.codexObservationChecks.get(key)===work){this.codexObservationChecks.delete(key);this.codexObservationRefresh.delete(key);}});
    this.codexObservationChecks.set(key,work);return work;
  }
  private async releaseIdleCodexSubscriptions(address?:string,legacySessionId?:string,wait=true):Promise<void>{
    const adapter=this.adapters.codex;
    const pending:Promise<unknown>[]=[];
    const targets=new Map<string,{peer:Peer;endpoint:Endpoint}>();
    for(const peer of this.store.peers())if(codexUserWindow(peer)&&peer.sessionId)for(const endpoint of this.store.endpoints(peer.id))if(endpoint.active||adapter.hasSubscription(peer,endpoint))targets.set(endpoint.address+'|'+peer.sessionId,{peer,endpoint});
    for(const target of adapter.userSubscriptions())targets.set(target.endpoint.address+'|'+target.peer.sessionId,target);
    for(const {peer,endpoint} of targets.values()){
      if(!codexUserWindow(peer)||!codexUserWindow(this.store.peer(peer.id))||endpoint.mode!=='app-server'||endpoint.daemon||address&&endpoint.address!==address)continue;
      const key=endpoint.address+'|'+peer.sessionId,fenceKey=codexForegroundEndKey(endpoint.address,peer.sessionId!),runtime=runtimeFor(this.home,{endpoint:endpoint.address})?.value;
      if(address&&(!legacySessionId||legacySessionId===peer.sessionId)&&(legacySessionId||adapter.hasSubscription(peer,endpoint)||this.store.pendingCount(peer.id))&&(legacySessionId||runtime?.threadUnloadDelaySecs===0))this.store.setSetting(fenceKey,{runtimeId:runtime?.id,pid:runtime?.pid,procStart:runtime?.procStart,epoch:endpoint.epoch,exact:!!legacySessionId} satisfies CodexForegroundEnd);
      const checking=this.codexSubscriptionChecks.get(key);
      if(checking){pending.push(checking);continue;}
      const observedSession=this.store.peer(peer.id).sessionId;
      const canRelease=()=>{
        const current=this.store.peer(peer.id),pair=this.store.pairFor(peer.id);
        if(this.stopped||!codexUserWindow(current)||current.sessionId!==observedSession||this.takeovers.get(peer.id)||this.memberLifecycle.isPreparing(peer.id)||this.memberLifecycle.isRestarting(peer.id)||this.memberLifecycle.isRetiring(peer.id))return false;
        if(current.sessionId!==peer.sessionId)return true;
        if(codexForegroundEnd(this.store,peer,endpoint))return true;
        if(current.state==='needsHuman'||this.codexDirect.pending(peer.id))return false;
        if(pair){const counts=this.store.deliveryCounts(pair.id,pair[otherHost(peer.host)]);if(counts.accepted+counts.sending+counts.runtimeQueued||this.store.questions(true).some(q=>q.pairId===pair.id)||this.deliveryHealth.peek(pair.id,peer.id).some(n=>n.wake))return false;}
        return true;
      };
      if(!canRelease())continue;
      const work=this.store.faults.run('codex_subscription:'+key,async()=>{
        const result=await adapter.releaseIdle(peer,endpoint,canRelease,!!codexForegroundEnd(this.store,peer,endpoint));
        const ended=codexForegroundEnd(this.store,peer,endpoint),currentRuntime=ended?runtimeFor(this.home,{endpoint:endpoint.address})?.value:undefined;
        const sameRuntime=currentRuntime?.id===ended?.runtimeId&&currentRuntime?.pid===ended?.pid&&currentRuntime?.procStart===ended?.procStart;
        const legacyClosed=sameRuntime&&currentRuntime?.kind==='owned'&&currentRuntime.threadUnloadDelaySecs!==0&&ended?.exact&&(result==='released'||result==='idle');
        if((result==='unloaded'||legacyClosed)&&canRelease()&&this.store.peer(peer.id).sessionId===peer.sessionId&&this.store.endpoint(peer.id)?.epoch===endpoint.epoch){closeHostedWindow(this.store,this.store.peer(peer.id),endpoint.epoch);if(ended)this.store.setSetting(fenceKey,null);}
        else if(ended&&canRelease()){
          if(currentRuntime&&!sameRuntime){this.store.setSetting(fenceKey,null);return;}
          if(sameRuntime&&currentRuntime?.threadUnloadDelaySecs===0&&ended.released&&result==='idle')this.store.setSetting(fenceKey,null);
          else if(result==='released'||result==='idle')this.store.setSetting(fenceKey,{...ended,released:true});
        }
      }).finally(()=>{if(this.codexSubscriptionChecks.get(key)===work)this.codexSubscriptionChecks.delete(key);});
      this.codexSubscriptionChecks.set(key,work);pending.push(work);
    }
    if(wait)await Promise.all(pending);
  }
  private async endCodexForeground(window:CodexForegroundWindow):Promise<void>{
    await this.releaseIdleCodexSubscriptions(window.endpoint,window.sessionId,false);
    for(const peer of this.store.peers())if(codexUserWindow(peer)&&(!window.sessionId||peer.sessionId===window.sessionId))for(const endpoint of this.store.endpoints(peer.id))if(endpoint.active&&endpoint.address===window.endpoint){const native=endpoint.native??endpoint;if(native.pid&&native.procStart&&(await probeProcesses([{pid:native.pid,procStart:native.procStart}]))[0]==='dead')closeHostedWindow(this.store,this.store.peer(peer.id),endpoint.epoch);}
  }
  private refreshHookTrust(peer:Peer):void{
    if(this.producersPaused||this.hookChecks.has(peer.id))return;
    const evidence=this.pairAnomalies.evidence(peer),endpoint=evidence.hookRuntime?this.store.endpoints(peer.id).find(endpoint=>endpoint.active&&codexRuntimeEndpoint(endpoint,evidence.hookRuntime!,'route')):undefined,configHome=endpoint?.configHome??this.config.codexHome;
    if(!endpoint&&evidence.hookTrustIssue)this.pairAnomalies.integration(peer,{hookTrustIssue:null});
    if(!evidence.hookError||!hookApprovalRequired(evidence.hookError)||!configHome||!endpoint)return;
    const identity=codexRuntimeRoute(endpoint);
    const work=(async()=>{
      const trust=await this.hookTrust.check(configHome,peer.cwd);
      if(this.stopped)return;
      const current=this.store.peer(peer.id),fresh=this.pairAnomalies.evidence(current),active=this.store.endpoints(peer.id).find(endpoint=>endpoint.active&&codexRuntimeEndpoint(endpoint,identity,'route'));
      if(!active||fresh.scope!==evidence.scope||fresh.hookError!==evidence.hookError||fresh.lastHookAt!==evidence.lastHookAt
        ||!fresh.hookRuntime||!codexRuntimeEndpoint(active,fresh.hookRuntime,'route')||(active.configHome??this.config.codexHome)!==configHome)return;
      const issue=trust==='required'?'hooks_trust_required':trust==='trusted'?'hooks_restart_required':undefined;
      if(fresh.hookTrustIssue===issue)return;
      this.pairAnomalies.integration(current,{hookTrustIssue:issue??null});
      this.codexHooks.schedule();
      const pair=this.store.pairFor(peer.id);if(pair)this.runtimeHealth.refreshNoticeConditions(pair,'hook_trust_refreshed');
    })();
    this.hookChecks.set(peer.id,work);
    this.background('hook_trust:'+peer.id,()=>work.finally(()=>{if(this.hookChecks.get(peer.id)===work)this.hookChecks.delete(peer.id);}));
  }
  private syncLaunchPreferences():void{
    const preferred:Partial<Record<Host,string>>={},pairs=this.store.pairs();
    if(pairs.length===1)for(const host of ['codex','agy'] as const){const peer=this.store.getPeer(pairs[0]![host]);if(peer?.owner==='user'&&peer.sessionId)preferred[host]=peer.sessionId;}
    const key=JSON.stringify(preferred);if(key===this.launchPreferenceKey)return;
    setPreferredProfiles(this.home,preferred);
    this.launchPreferenceKey=key;
  }
  async start(custody?:CustodyAcquisition,trace?:import('./startup-diagnostics.js').BrokerStartupDiagnostics,onServing?:()=>void):Promise<void>{
    this.startupActive=true;
    if(custody)this.handoff='acquiring';
    trace?.mark('reconcile','begin');
    this.communicationTips.cooperation.restarted();
    await this.pumpStage('startup_legacy',()=>{captureLegacyTakeovers(this.store,this.home);});
    await this.pumpStage('startup_controls',()=>{writeMemberControls(this.home,this.store);});
    await this.pumpStage('startup_managed_runtimes',()=>reconcileManagedRuntimeConflicts(this.home));
    await this.memberLifecycle.reconcileMembersAtStartup(id=>this.runtimeEndpoint(id));
    await this.pumpStage('startup_receipts',()=>this.store.recoverEmbeddedReceipts());
    await this.pumpStage('startup_questions',()=>this.questions.sweep());
    await this.pairAnomalies.reconcileAtStartup();
    await this.pumpStage('startup_migration',async()=>{for(const note of await migrateLegacyOwnership(this.home,this.store))this.store.event('process.migration.failed',{message:note});});
    await this.windowRecovery.reconcileBindingsAtStartup();
    await this.memberLifecycle.reconcileRetirementsAtStartup();
    const interrupted=this.store.interruptedDeliverySnapshot();
    this.store.recover();
    this.questions.recoverAfterStart();
    await this.deliveryHealth.reconcileAtStartup(this.store,interrupted);
    trace?.mark('reconcile','end');
    this.turnEnds.recoverAtStartup(()=>!this.producersPaused);
    this.startupServing=true;onServing?.();trace?.mark('serving','end',undefined,this.runtime?.generation);
    const acquire=()=>this.adapters.codex.acquireHandoff(custody!,trace?.measure);
    const acquisition=custody?await(trace?trace.measure('acquire_routes',acquire):acquire()):undefined;
    if(acquisition)custody?.complete?.(acquisition);
    const promoted=new Set(acquisition?.promoted);
    this.startupRoutes.begin(promoted);
    if(promoted.size)this.promotedObservers=promoted;
    this.handoff=undefined;
    if(process.platform==='win32'){
      this.hookIdentity??=new WindowsIdentitySession(this.home);
      this.background('hook_identity_prepare',()=>this.hookIdentity!.prepare());
    }
    this.background('startup_routes',()=>this.restoreOwnedCodexRoutes());
    this.maintain();
    const catchUp=()=>this.catchUpOwnedRoutes(promoted,trace?.measure);
    const catchingUp=trace?trace.measure('catch_up_routes',catchUp):catchUp();
    this.scheduling=true;this.armSchedulers(promoted);
    await waitForStartupCatchup(catchingUp);
    this.promotedObservers=undefined;
    const endpoints=[...new Set(this.store.endpoints().filter(e=>e.mode==='app-server'&&this.enabled(e.peerId)&&!this.memberLifecycle.ownedCodexRoute(e.peerId)).map(e=>e.address))];
    trace?.mark('connect_other_endpoints','begin');
    await Promise.allSettled(endpoints.map(e=>this.adapters.codex.connect(e).catch(error=>{
      if(isCodexIdentityError(error)){for(const endpoint of this.store.endpoints().filter(value=>value.address===e))this.store.setSetting('codexIdentity:'+endpoint.peerId,redactDiagnosticView({code:error.code,message:'投递已暂停：'+error.message,endpoint:e}));}
      else this.disconnected(e);throw error;
    })));
    trace?.mark('connect_other_endpoints','end');
    this.background('startup_children',()=>this.refreshCodexSubagents());
    if(promoted.size)this.lastReconcile=Date.now();
    this.startupActive=false;
  }
  private armSchedulers(caughtUp?:ReadonlySet<string>):void{
    let patrolAt=0;
    const tick=()=>{
      if(this.producersPaused)return;
      let accepted:string[]=[];
      this.store.faults.sync('timer_pending',()=>{accepted=this.store.pendingRecipients();});
      const targets=this.deliveryCandidates(accepted);
      let deliverable=false;
      for(const id of targets)if(this.deliveryMayAdvance(id))deliverable=true;
      const now=performance.now();
      if(now>=patrolAt||deliverable){
        patrolAt=now+5000;
        this.background('member_recovery_tick',()=>Promise.all(this.schedulePairedRecoveries(targets).values()));
        this.background('managed_exits',()=>this.memberLifecycle.observeManagedExits());
        this.background('timer_pump',()=>this.pump());
      }else{

        for(const id of targets)this.wakeQueuedRecovery(id);
      }
      observeBrokerReachable(this.home);
      if(!this.producersPaused)this.timer=setTimeout(tick,Math.min(targets.size?1000:5000,Math.max(1,Math.ceil(patrolAt-performance.now()))));
    };
    tick();
    this.background('reconcile',()=>this.reconcile(undefined,caughtUp));
  }
  private queuedDelivery(id:string,accepted?:boolean):boolean{
    if(accepted===true)return true;
    let queued=false;
    this.store.faults.sync('delivery_queued:'+id,()=>{
      if(accepted===undefined&&this.store.pendingCount(id)>0){queued=true;return;}
      const peer=this.store.getPeer(id);
      queued=peer?.host==='codex'&&!!peer.sessionId&&(this.codexDirect.pending(id)||this.subagentCompletions.pending(peer))
        &&this.store.pairFor(id)?.paused===false;
    });
    return queued;
  }
  private deliveryCandidates(accepted:Iterable<string>):Set<string>{
    const targets=new Set(accepted);
    this.store.faults.sync('delivery_candidates',()=>{
      for(const pair of this.store.pairs())if(!pair.paused&&!targets.has(pair.codex)&&this.queuedDelivery(pair.codex,false))targets.add(pair.codex);
    });
    return targets;
  }
  private wakeScope(peer:Peer,endpoint:Endpoint,pair:Pair):string{
    return codexWakeScope(peer,endpoint,pair);
  }
  private codexWakeObservationScope(peer:Peer,endpoint:Endpoint):string|undefined{
    if(peer.host!=='codex'||!['root','fork'].includes(peer.kind)||!peer.sessionId||
      this.store.getPeer(peer.id)?.sessionId!==peer.sessionId)return;
    const pair=this.store.pairFor(peer.id),binding=this.store.bindings.current(peer.id),active=this.store.endpoint(peer.id);
    if(!pair||!active?.active||active.pendingContext||!codexRuntimeEndpoint(active,endpoint,'route')||
      active.bindingEpoch!==endpoint.bindingEpoch||active.bindingEpoch!==binding?.epoch||
      binding&&(!binding.active||binding.transitioning||binding.sessionId!==peer.sessionId)||
      (active.native??active).pid!==(endpoint.native??endpoint).pid||(active.native??active).procStart!==(endpoint.native??endpoint).procStart)return;
    return codexWakeScope(peer,active,pair);
  }
  private completeCodexWake(peer:Peer,scope:string,turnId:string):void{
    this.codexWake.complete(peer.id,scope,turnId);
    this.subagentCompletions.completedWake(peer,scope,turnId);
  }
  private async observeCodexWake(peer:Peer,endpoint=this.store.endpoint(peer.id)):Promise<void>{
    if(!endpoint||!peer.sessionId)return;
    const scope=this.codexWakeObservationScope(peer,endpoint);
    if(!scope)return;
    const turns=this.codexWake.pendingTurnIds(peer.id,scope),childWake=this.subagentCompletions.wakeTurn(peer,scope);
    if(childWake&&!turns.includes(childWake))turns.push(childWake);
    if(!turns.length)return;
    const current=()=>this.codexWakeObservationScope(peer,endpoint)===scope;
    const source=this.codexTranscript(peer);
    if(!source)return;
    const evidence=await catchUpCodexTurnEvidence(source,peer.sessionId,current,turns);
    if(evidence.status==='supported'&&evidence.caughtUp&&current()){
      const health=this.health.get(endpoint.address,peer.sessionId);
      for(const turnId of evidence.completedTargets??[])
        if(health?.turnId!==turnId||health.state!=='failed'&&health.completion!=='interrupted')this.completeCodexWake(peer,scope,turnId);
    }
  }
  private async observeCodexHistory(peer:Peer):Promise<void>{
    const file=this.codexTranscript(peer);
    await this.subagentCompletions.observe(peer,file);
    await this.observeCodexWake(peer);
  }
  private async observeCodexRestartWakes(peer:Peer,endpoint:Endpoint):Promise<void>{
    await Promise.all([this.observeCodexWake(peer,endpoint),...this.codexRestartChildren(peer,endpoint).map(child=>this.observeCodexWake(child))]);
  }
  private subagentWakeAnchor(peer:Peer,endpoint:Endpoint,pair:Pair):string|undefined{
    return this.codexDirect.continuationUncertain(peer,endpoint,pair.id)?undefined:this.subagentCompletions.batch(peer);
  }
  private deliveryTarget(id:string,queuedAnchor?:string|null):{peer:Peer;endpoint:Endpoint}|undefined{
    const peer=this.store.getPeer(id);
    if(!peer?.sessionId||this.memberLifecycle.retryPending(id))return;
    const pair=this.store.pairFor(id);
    if(!pair||pair.paused)return;
    const endpoint=this.store.endpoint(id);
    if(!endpoint?.active||!this.incidents.canAttempt(peer,endpoint))return;
    if(peer.host==='codex'){
      if(!this.codexWakeAllowed(peer,endpoint,pair.id)||this.codexWakeWork.has(id)||this.subagentCompletions.blocked(peer,'delivery'))return;
      const scope=this.wakeScope(peer,endpoint,pair),anchor=queuedAnchor===undefined?this.store.firstPendingId(id):queuedAnchor;
      if(endpoint.mode==='embedded'&&!endpoint.daemon){
        if(this.config.compatibilityWake!=='notify'||!(endpoint.configHome??this.config.codexHome)||!this.wakeSignals.ready(id,scope))return;
        if(!anchor&&!this.subagentCompletions.pending(peer))return;
      }else{
        if(endpoint.daemon&&!this.daemons.wakeMayAdvance(peer,endpoint))return;
        const batch=this.codexDirect.continuationUncertain(peer,endpoint,pair.id)?undefined:this.subagentCompletions.pairBatch(peer);
        if(batch&&!this.subagentCompletions.blocked(peer)){if(!this.codexWake.ready(id,scope,batch))return;}
        else if(localCodexEndpoint(this.home,endpoint.address)){
          if(!this.codexDirect.ready(peer,endpoint,pair.id,!!anchor))return;
        }else if(!anchor||!this.codexWake.ready(id,scope,anchor))return;
      }
    }else{
      if(this.producersPaused||!this.enabled(pair.agy)||!this.enabled(pair.codex)||['offline','paused','needsHuman'].includes(peer.state)
        ||this.memberLifecycle.blocksDeliveryActivation(id)
        ||endpoint.pendingContext||this.store.bindings.current(id)?.transitioning||this.profiles.blocks(peer))return;
    }
    return{peer,endpoint};
  }
  private deliveryMayAdvance(id:string):boolean{
    if(!this.store.faults.ready('delivery:'+id)||!this.store.faults.ready('member_recovery:'+id))return false;
    let ready=false;
    this.store.faults.sync('delivery_ready:'+id,()=>{ready=!!this.deliveryTarget(id);});
    return ready;
  }
  private recordCodexReady(peer:Peer,address?:string):void{
    if(this.producersPaused)return;
    this.store.faults.sync('delivery_native_ready:'+peer.id,()=>{
      const pair=this.store.pairFor(peer.id),endpoint=pair?this.store.endpoint(peer.id):undefined;
      if(!pair||!endpoint||address!==undefined&&endpoint.address!==address)return;
      this.codexDirect.nativeReady(peer,endpoint,pair.id);
      if(endpoint.daemon)this.daemons.nativeReady(peer,endpoint);
      this.wakeScheduledDelivery(peer.id);
    });
  }
  private wakeScheduledDelivery(id:string,explicit=false):void{
    if((!this.scheduling&&!explicit)||this.producersPaused)return;
    const waking=this.deliveryWakes.size>0;
    this.deliveryWakes.add(id);
    if(waking)return;
    void this.runtimeHealth.trackHealth((async()=>{

      await this.pumping;
      const ids=[...this.deliveryWakes];this.deliveryWakes.clear();
      if(this.producersPaused)return;
      let ready=false;
      for(const id of ids)if(this.queuedDelivery(id)&&this.deliveryMayAdvance(id))ready=true;
      if(ready)await this.pump();
    })());
  }
  private wakeQueuedRecovery(id:string):void{
    this.background('queued_member_recovery:'+id,async()=>{
      if(this.memberLifecycle.queuedRecoveryDue(id)&&await this.memberLifecycle.schedulePairedRecovery(id,true))this.wakeScheduledDelivery(id);
    });
  }
  private wakeMemberRecovery(id:string):void{
    if(!this.scheduling||this.producersPaused)return;
    this.background('member_recovery_signal:'+id,async()=>{

      await this.memberLifecycle.recoveryWork(id);
      if(this.producersPaused)return;
      if(await this.memberLifecycle.schedulePairedRecovery(id,this.queuedDelivery(id)))this.wakeScheduledDelivery(id);
    });
  }
  private disconnected(address:string):void{
    for(const ep of this.store.endpoints())if(ep.active&&ep.mode==='app-server'&&ep.address===address){
      if(!this.enabled(ep.peerId))continue;
      this.store.saveEndpoint({...ep,active:false});const peer=this.store.peer(ep.peerId);

      if(peer.state!=='offline'&&!(peer.state==='paused'&&this.memberLifecycle.isRestarting(peer.id)))this.store.updatePeer(peer.id,{state:'offline'});
      if(peer.owner==='nxbridge')this.wakeMemberRecovery(peer.id);
    }
  }
  private maintain():void{
    this.lastMaintenance=Date.now();
    this.store.faults.sync('retention',()=>{
      this.store.maintain(this.config.retention);
      for(const peer of this.store.peers()){
        const intent=this.store.setting<{peerId:string;sessionId:string}>('implicitPartner:'+peer.id);
        if(!intent||this.memberLifecycle.isPreparing(intent.peerId)||this.deletedSessions.ownsReservation(peer.id,intent.peerId)||peer.sessionId===intent.sessionId&&peer.state!=='offline'&&this.store.selections.pending(peer.id,intent.sessionId))continue;
        this.retireImplicitPartner({...peer,sessionId:intent.sessionId},intent.peerId);
      }
      const sessions=new Map(this.store.peers().map(peer=>[peer.id,peer.sessionId]));
      this.profileCoordination.prune(sessions);this.managedRecovery.prune(sessions);
      this.runtimeHealth.prune(sessions);this.turnEndEvidence.prune(sessions);this.subagentCompletions.prune(sessions);
      const endpoints=this.store.endpoints();
      this.health.prune(new Set(endpoints.flatMap(endpoint=>sessions.get(endpoint.peerId)?[this.health.key(endpoint.address,sessions.get(endpoint.peerId)!)]:[])),Date.now()-({...DEFAULT_RETENTION,...this.config.retention}).maintenanceIntervalMs);
      this.adapters.codex.prune?.(sessions,endpoints);
    });
    if(!this.recordMaintenance){
      this.recordMaintenance=pruneDeadProcessRecords(this.home,{retention:this.config.retention,referencedPeers:new Set(this.store.peers().filter(peer=>this.store.pairFor(peer.id)||this.managedRecovery.get(peer.id)&&this.managedRecovery.get(peer.id)!.state!=='closed').map(peer=>peer.id))}).then(result=>{
        if(result.owned||result.runtime||result.artifacts||result.notes.length)this.store.event('process.records.maintained',result);
        this.store.checkpoint();
      }).catch(error=>this.pumpFailed('process_maintenance',error)).finally(()=>{this.recordMaintenance=undefined;});
    }
  }
  private get producersPaused():boolean{return this.stopped||this.handoff!==undefined||this.startupActive&&!this.startupServing;}
  private startupBlocked(id:string):boolean{
    const pair=this.store.pairFor(id);
    return this.startupRoutes.blocked(id)||!!pair&&this.startupRoutes.blocked(pair.codex);
  }
  private startupRecoveryBlocked(id:string):boolean{
    const target=this.store.pairFor(id)?.codex??id;
    if(!this.startupRoutes.blocked(target))return false;
    const route=this.memberLifecycle.ownedCodexRoute(target);
    return !!route&&this.adapters.codex.hasSubscription(route.peer,route.endpoint);
  }
  private async track<T>(work:()=>Promise<T>):Promise<T>{
    this.admitted++;
    try{return await work();}finally{this.admitted--;}
  }
  private get workPending():boolean{
    return !!(this.admitted||this.pumping||this.lifecycle.size||this.memberLifecycle.pending||this.reconciling.size||
      this.runtimeHealth.pending||this.recordMaintenance||this.codexWakeWork.size||this.codexSubscriptionChecks.size||
      this.codexObservationChecks.size||this.hookChecks.size||this.codexHooks.pending||this.startupCatchups.size||this.turnEnds.pending);
  }
  private handoffRoutes(){
    return this.store.pairs().flatMap(pair=>{
      if(this.takeovers.get(pair.codex)||this.takeoverPermissions.holdsDelivery(pair.codex))return[];
      const route=this.memberLifecycle.ownedCodexRoute(pair.codex);
      return route&&this.enabled(pair.codex)?[route]:[];
    });
  }
  private async catchUpOwnedRoutes(ids:Iterable<string>,measure?:import('./startup-diagnostics.js').BrokerStartupDiagnostics['measure']):Promise<void>{
    const catchUp=(id:string):Promise<void>=>{
      const pending=this.startupCatchups.get(id);if(pending)return pending;
      if(!this.startupRoutes.claimCheck(id))return Promise.resolve();
      const work=(async()=>{
      await yieldToIo();if(this.producersPaused)return;
      const stage='handoff_catchup:'+id;
      try{
      const route=this.memberLifecycle.ownedCodexRoute(id);if(!route)return;
      const {peer,endpoint}=route;
      if(!this.adapters.codex.hasSubscription(peer,endpoint)){
        this.runtimeHealth.recordRuntimeProbeFailure(peer,endpoint);return;
      }
      let probed=false;
      await this.pumpStage('handoff_native_health:'+id,async()=>{
        try{await this.runtimeHealth.probeTurnHealth(peer,endpoint);probed=true;}
        catch(error){this.runtimeHealth.recordRuntimeProbeFailure(peer,endpoint);throw error;}
      });
      if(this.producersPaused)return;
      const reconciled=await this.reconcile(id);if(this.producersPaused||!probed||!reconciled)return;
      const current=this.memberLifecycle.ownedCodexRoute(id),health=peer.sessionId?this.health.get(endpoint.address,peer.sessionId):undefined;
      if(current?.peer.sessionId!==peer.sessionId||current.endpoint.epoch!==endpoint.epoch)return;
      this.turnEnds.native(peer,health);
      if(current?.peer.sessionId===peer.sessionId&&current?.endpoint.epoch===endpoint.epoch&&current.peer.state!=='paused'&&health){
        const state=health.state==='ready'?'ready':health.state==='needsHuman'?'needsHuman':health.state==='failed'?current.peer.state:'busy';
        if(current.peer.state!==state)this.store.updatePeer(id,{state});
        else if(health.state==='ready')this.recordCodexReady(current.peer,endpoint.address);
      }
      this.startupRoutes.finish(id);this.store.faults.recovered(stage);
      const pair=this.store.pairFor(id);if(pair)this.turnEnds.refresh(pair);
      }catch(error){if(!this.producersPaused)this.pumpFailed(stage,error);}
      finally{if(!this.producersPaused&&!this.memberLifecycle.ownedCodexRoute(id))this.startupRoutes.finish(id);}
      })().finally(()=>{if(this.startupCatchups.get(id)===work)this.startupCatchups.delete(id);});
      this.startupCatchups.set(id,work);return work;
    };
    await Promise.all([...ids].map(id=>measure?measure('route_catch_up',()=>catchUp(id),id):catchUp(id)));
  }
  async sealForHandoff({updateId,signal,commit}:CustodySeal):Promise<ParkedCustody>{
    if(this.producersPaused)throw new BridgeError('handoff_busy','协调器当前不能开始交接。');
    this.questions.pauseWaiters();
    for(const peerId of [...this.agyWaiters.keys()])this.cancelAgyWaiter(peerId,'broker_handoff');
    this.handoff='draining';clearTimeout(this.timer);
    let paused:ReturnType<CodexAdapter['pauseHandoff']>|undefined;
    const overflow=new AbortController();
    let rolledBack=false;
    const rollback=()=>{
      if(rolledBack||this.handoff!=='draining')return;
      rolledBack=true;
      this.handoff=undefined;if(!this.stopped)this.questions.resumeWaiters();
      try{paused?.resume();}finally{
        if(!this.stopped&&this.scheduling){
          const ids=new Set(this.handoffRoutes().map(route=>route.peer.id));
          this.background('handoff_rollback_catchup',()=>this.catchUpOwnedRoutes(ids));
          if(ids.size)this.lastReconcile=Date.now();
          this.armSchedulers(ids);
        }
      }
    };
    try{
      paused=this.adapters.codex.pauseHandoff(()=>{overflow.abort();rollback();});
      const verify=()=>{
        if(overflow.signal.aborted)throw new BridgeError('handoff_observations_busy','原生观察量超过暂存预算，已恢复旧协调器，待空闲后再试。');
        if(signal.aborted||this.stopped)throw new BridgeError('handoff_drain_interrupted','协调器已撤销排空。');
      };
      const waitSettled=async()=>{
        while(this.workPending||this.hookReceipts.size||paused!.pending()){verify();await delay(20);}
        verify();
      };
      await waitSettled();
      const routes=this.handoffRoutes();
      await this.adapters.codex.prepareHandoff(routes,AbortSignal.any([signal,overflow.signal]));
      await waitSettled();
      verify();commit();
      this.handoff='sealed';
      let parked:ParkedCustody|undefined;
      try{
        for(const detach of this.detachObservers.splice(0))detach();
        this.store.applyRotation=this.store.applyContextEnd=this.store.onRotation=this.store.onContextEnd=this.store.onDeliveryObserved=this.store.onCooperationChange=this.store.onPairChange=this.store.onPeerReady=undefined;
        this.questions.markHandoff(this.runtime?.generation??String(process.pid),updateId);
        parked=this.adapters.codex.parkHandoff(routes);
        return parked;
      }catch(error){parked?.close();throw error;}
      finally{
        this.stopped=true;
        try{this.store.seal();}
        finally{
          this.resources?.stop();this.runtimeHealth.abortNotices();this.hookIdentity?.close();
          this.daemons.close();this.adapters.agy.close();if(!parked)this.adapters.codex.close();
        }
      }
    }finally{rollback();}
  }
  async stop(releaseOwned=false,cause:PairLossCause|null={reason:'broker_shutdown'}):Promise<string[]>{
    if(this.handoff==='sealed')return [];
    this.hookIdentity?.close();for(const receipt of this.hookReceipts.values())clearTimeout(receipt.timer);this.hookReceipts.clear();
    for(const peerId of [...this.agyWaiters.keys()])this.cancelAgyWaiter(peerId,'broker_stopping');
    this.resources?.stop();
    this.stopped=true;this.startupRoutes.close();this.questions.stopWaiters();this.runtimeHealth.abortNotices();clearTimeout(this.timer);
    while(this.workPending)await delay(20);
    await Promise.allSettled([this.memberLifecycle.waitForReleases(),...this.codexSubscriptionChecks.values(),...this.codexObservationChecks.values()]);
    this.questions.recover();
    const notes:string[]=[];
    if(releaseOwned){
      for(const pair of this.store.pairs())this.store.unpair(pair.id,cause??undefined);notes.push(...await this.memberLifecycle.releaseOwned(this.store.peers().filter(p=>p.owner==='nxbridge').map(p=>p.id)));
      try{const note=await this.adapters.codex.releaseRuntime(this.store.peers().filter(peer=>peer.owner==='user'&&!(peer.host==='codex'&&peer.kind==='subagent')).flatMap(peer=>this.store.endpoints(peer.id)));if(note)notes.push(note);}catch(error){notes.push('托管 App Server 回收未完成：'+describeError(error));}
    }
    this.daemons.close();this.adapters.codex.close();this.adapters.agy.close();return notes;
  }
  private actor(input:Actor):Peer {
    let peer=this.store.resolve(input);
    if(!peer)throw new BridgeError('unregistered','当前会话尚未登记。');
    if(peer.kind==='unknown')throw new BridgeError('unverified_identity','无法核验该线程是根会话、fork 还是子代理，请从原生 App Server 挂接或通过可信 hooks 登记。');
    const seen=new Set<string>();
    while(peer.kind==='subagent'){
      if(this.config.subagentSend==='deny')throw new BridgeError('subagent_denied','当前配置要求由主会话对外发信。');
      if(!peer.parentId||seen.has(peer.id))throw new BridgeError('unverified_parent','缺少可核验的子代理父链。');
      seen.add(peer.id);const parent:Peer|undefined=peer.rootPeerId?this.store.peer(peer.rootPeerId):this.store.find(peer.host,peer.parentId);if(!parent)throw new BridgeError('unverified_parent','父会话尚未通过宿主登记。');peer=parent;
    }
    if(!['root','fork'].includes(peer.kind))throw new BridgeError('unverified_parent','父链没有到达可核验的独立主会话。');
    return peer;
  }
  private partnerActor(input:Actor):Peer {
    if(input.host!=='codex')return this.actor(input);
    const peer=this.store.resolve(input);
    if(!peer)throw new BridgeError('unregistered','当前会话尚未登记。');
    if(peer.kind==='subagent')throw new BridgeError('subagent_denied','Codex 子代理只能向父代理汇报，由独立主会话与 AGY 搭档通信。');
    if(!['root','fork'].includes(peer.kind))throw new BridgeError('unverified_identity','尚未核验独立 Codex 主会话身份，不能调用搭档工具。');
    return peer;
  }
  private enabled(id:string):boolean{const peer=this.store.getPeer(id);return !!peer&&memberEnabled(this.store,peer);}
  private offResult(peer:Peer){return memberOffResultFor(peer.enabled!==false&&peer.rootPeerId?this.store.getPeer(peer.rootPeerId)??peer:peer);}
  private requireEnabled(peer:Peer):void{requireMemberEnabled(this.store,peer);}
  private async restoreOwnedCodexIngress(input:RegisterInput,peers:Peer[]):Promise<void>{
    const source=input.endpoint;
    if(input.host!=='codex'||source.mode!=='embedded'||source.daemon||source.processKind==='foreground'||!source.pid||!source.procStart)return;
    const routes=peers.filter(peer=>peer.owner==='nxbridge'&&!this.store.bindings.current(peer.id)).flatMap(peer=>this.store.endpoints(peer.id).filter(endpoint=>{
      const native=endpoint.native??endpoint;
      if(endpoint.mode!=='app-server'||endpoint.daemon||!localCodexEndpoint(this.home,endpoint.address)||native.pid!==source.pid||native.procStart!==source.procStart)return false;
      const runtime=runtimeFor(this.home,{peerId:peer.id,endpoint:endpoint.address})?.value;
      return runtime?.kind==='owned'&&runtime.state==='ready'&&runtime.pid===source.pid&&runtime.procStart===source.procStart;
    }).map(endpoint=>({peer,endpoint})));
    if(!routes.length)return;
    if(routes.length!==1)throw new BridgeError('ambiguous_context','原生进程对应多个托管路由，未恢复观察端点。');
    const {peer,endpoint}=routes[0]!;input.endpoint.processKind='app-server';
    if(endpoint.active&&!this.store.endpoints(peer.id).some(value=>value.active&&value.mode==='embedded'))return;
    if((await probeProcesses([{pid:source.pid,procStart:source.procStart}]))[0]!=='alive')throw new BridgeError('process_identity_unknown','托管进程代次未核验，未恢复观察端点。');
    this.requireEnabled(peer);
    const current=this.store.peer(peer.id),endpoints=this.store.endpoints(peer.id);
    const ownIngress=(value:Endpoint)=>value.mode==='embedded'&&value.processKind==='app-server'&&!value.daemon&&value.pid===source.pid&&value.procStart===source.procStart;
    if(this.stopped||current.owner!=='nxbridge'||current.sessionId!==input.sessionId||this.store.bindings.current(peer.id)||endpoints.some(value=>value.active&&value.epoch!==endpoint.epoch&&!ownIngress(value)))throw new BridgeError('session_changed','托管路由或窗口已变化，未恢复观察端点。');
    this.store.transaction(()=>{
      for(const value of endpoints)if(value.active&&ownIngress(value))this.store.deactivate(peer.id,value.epoch);
      this.store.saveEndpoint({...endpoint,active:true,seenAt:Date.now()});
      this.store.updatePeer(peer.id,{...(current.state==='offline'?{state:'unknown' as const}:{}),launchFailure:undefined});
    });
  }
  private staleDeliveryPending(peer:Peer):boolean{
    const pair=this.store.pairFor(peer.id);
    if(!pair||pair.paused)return false;
    const scope=this.runtimeHealth.noticeScope(pair,peer);
    const [pending]=this.deliveryHealth.peek(pair.id,peer.id,false,notice=>isStaleDeliveryNotice(notice)&&notice.scope===scope);
    return !!pending&&pending.factKey===this.runtimeHealth.staleDeliveryFact(peer)?.id;
  }
  private scheduleDuplicateRetirement({records,states}:Awaited<ReturnType<typeof reconcileManagedRuntimeConflicts>>):void{
    if(this.producersPaused||this.handoff||this.duplicateRetirement||!states.size||!this.adapters.codex.retireIdleDuplicate)return;
    try{assertBrokerOwner(this.home);}catch{return;}
    const endpoints=this.store.endpoints();
    for(const id of new Set(records.flatMap(({value})=>value.peerId&&states.get(value.id)==='alive'?[value.peerId]:[]))){
      const peer=this.store.getPeer(id),pair=this.store.pairFor(id);
      if(!peer||!pair||pair.paused||!this.enabled(id))continue;
      const planned=planDuplicateCodexRetirement(peer,endpoints,records,states);
      const duplicate=planned?.duplicates.find(runtime=>this.store.faults.ready('duplicate_codex_runtime:'+runtime.id));
      if(!planned||!duplicate)continue;
      const {endpoint,keeper}=planned;
      const guard=()=>{
        assertBrokerOwner(this.home);
        const current=this.store.peer(id),all=this.store.endpoints(),bound=boundCodexRuntime(current,all,managedRuntimes(this.home)),currentPair=this.store.pairFor(id);
        if(this.producersPaused||this.handoff||!this.enabled(id)||this.startupBlocked(id)||!currentPair||currentPair.id!==pair.id||currentPair.paused
          ||current.sessionId!==peer.sessionId||current.owner!==peer.owner||bound?.keeper.id!==keeper.id||bound.endpoint.bindingEpoch!==endpoint.bindingEpoch||!codexRuntimeEndpoint(bound.endpoint,endpoint,'route')
          ||all.some(value=>referencesCodexDuplicate(value,duplicate))||this.store.bindings.current(id)?.transitioning||this.takeovers.get(id)
          ||hostingGate(this.store,current)||this.takeoverPermissions.blocksControl(id)||this.profiles.blocks(current)||this.store.setting('managedSessionConflict:'+id)
          ||this.memberLifecycle.isPreparing(id)||this.memberLifecycle.isRestarting(id)||this.memberLifecycle.isRetiring(id)||this.memberLifecycle.codexRecycle.fenced(id)
          ||this.codexDirect.pending(id)||this.codexDirect.status(id)?.attempts.length||this.codexDirect.status(id)?.continuation?.uncertain
          ||this.codexWakeWork.has(id)||this.codexWake.status(id)?.attempts||this.store.partnerRestartUnsettled(pair.id,id)
          ||this.store.questions(true).some(question=>question.from===id||question.to===id))
          throw new RuntimeRecoveryHold('runtime_duplicate_in_use','成员的原端点、归属或未结算工作仍需核验，已保留重复后台。');
      };
      const work=this.pumpStage('duplicate_codex_runtime:'+duplicate.id,async()=>{
        guard();
        await this.adapters.codex.retireIdleDuplicate(peer.cwd,keeper,duplicate,guard);
        await reconcileManagedRuntimeConflicts(this.home,{id:duplicate.id},{probeAll:true,validate:()=>assertBrokerOwner(this.home)});
      }).finally(()=>{if(this.duplicateRetirement===work)this.duplicateRetirement=undefined;});
      this.duplicateRetirement=work;
      void this.runtimeHealth.trackHealth(work);
      return;
    }
  }
  private async restoreOwnedCodexRoutes():Promise<void>{
    if(this.producersPaused)return;
    await Promise.allSettled(this.store.pairs().filter(pair=>!pair.paused).map(pair=>this.pumpStage('restore_route:'+pair.codex,async()=>{
      const peer=this.store.peer(pair.codex);
      if(this.startupBlocked(peer.id))return;
      if(hostingGate(this.store,peer))return;
      if(!this.enabled(peer.id)||peer.owner!=='nxbridge'||!peer.sessionId||this.store.bindings.current(peer.id)||['paused','needsHuman'].includes(peer.state)||this.memberLifecycle.isRetiring(peer.id)||this.memberLifecycle.isRestarting(peer.id)||this.memberLifecycle.isPreparing(peer.id)||this.store.setting('managedSessionConflict:'+peer.id)||this.memberLifecycle.retryPending(peer.id))return;
      const endpoints=this.store.endpoints(peer.id);
      if(endpoints.some(value=>value.active&&value.mode==='app-server')&&!endpoints.some(value=>value.active&&value.mode==='embedded'))return;
      try{
        const runtime=runtimeFor(this.home,{peerId:peer.id})?.value;
        if(runtime?.kind!=='owned'||runtime.state!=='ready'||!runtime.pid||!runtime.procStart||!endpoints.some(value=>value.mode==='app-server'&&!value.daemon&&value.address===runtime.endpoint))return;
        await this.restoreOwnedCodexIngress({host:'codex',sessionId:peer.sessionId,cwd:peer.cwd,endpoint:{mode:'embedded',address:'',epoch:'owned-observer',pid:runtime.pid,procStart:runtime.procStart,processKind:'app-server'}},[peer]);
        const restored=this.store.endpoint(peer.id);
        if(restored?.mode==='app-server'&&restored.address===runtime.endpoint)await this.adapters.codex.attach(this.store.peer(peer.id),restored);
      }catch(error){if(isCodexIdentityError(error))return;this.memberLifecycle.delayRetry(peer.id,30000);this.store.event('codex.route.restore.failed',{peerId:peer.id,error:describeError(error)});}
    })));
  }
  private disabledRegistration(input:RegisterInput):Peer|undefined{
    const native=input.endpoint.native??input.endpoint;
    const sharedOrApp=(endpoint:Endpoint)=>Boolean(endpoint.daemon||endpoint.processKind==='app-server'||endpoint.mode==='app-server'||endpoint.mode==='agy-acp'||endpoint.nativeSession?.surface==='gui');
    const exact=this.store.peers().filter(peer=>peer.host===input.host&&this.store.endpoints(peer.id).some(endpoint=>{const saved=endpoint.native??endpoint;return saved.pid===native.pid&&saved.procStart===native.procStart&&(!sharedOrApp(endpoint)||peer.sessionId===input.sessionId||peer.sessionId===input.parentId);}));
    if(exact.some(peer=>this.enabled(peer.id)))return;
    const peer=this.store.peers().find(peer=>peer.host===input.host&&!this.enabled(peer.id)&&(peer.sessionId===input.sessionId||peer.sessionId===input.parentId||this.store.endpoints(peer.id).some(endpoint=>{
      const saved=endpoint.native??endpoint;return !sharedOrApp(endpoint)&&saved.pid===input.endpoint.pid&&saved.procStart===input.endpoint.procStart;
    })));
    if(!peer)return;const binding=this.store.bindings.current(peer.id);return{...peer,enabled:false,...(binding?{binding:{key:binding.key,epoch:binding.epoch}}:{})};
  }
  private switchMember(peer:Peer,enabled:boolean):unknown{
    if(this.memberLifecycle.isRetiring(peer.id))throw new BridgeError('peer_releasing','成员正在释放，无法切换，请等待释放完成。');
    if(peer.enabled!==enabled)this.store.updatePeer(peer.id,{enabled});
    writeMemberControls(this.home,this.store);
    const endpoint=this.runtimeEndpoint(peer.id),pair=this.store.pairFor(peer.id);
    this.adapters[peer.host].setEnabled?.(peer,endpoint,enabled,!enabled&&!this.store.endpoints().some(value=>value.peerId!==peer.id&&value.active&&value.address===endpoint?.address));
    if(!enabled){
      this.wakeSignals.consumed(peer.id);this.codexWake.clear(peer.id);this.subagentCompletions.started(peer,true);this.identityConflicts.delete(peer.id);
      this.cancelAgyWaiter(peer.id,'member_disabled');
      if(pair)for(const id of [pair.agy,pair.codex])for(const notice of this.deliveryHealth.peek(pair.id,id))this.deliveryHealth.cancel(pair.id,id,notice.id);
    }else{
      this.memberLifecycle.clearRetryDelay(peer.id);queueMicrotask(()=>void this.pump());
    }
    this.store.event('member.switch',{peerId:peer.id,enabled});
    return{member_id:peer.id,host:peer.host,enabled,paired:!!pair,message:enabled?'此窗口的 agybridge 已开启；后续安全投递会继续。':'此窗口的 agybridge 已关闭；窗口和配对保留，已有消息保持原状，不会启动替代窗口。'};
  }
  private isForegroundOpen(peer:Peer):boolean{
    if(this.takeovers.get(peer.id))return true;
    const binding=this.store.bindings.current(peer.id);
    let endpoint:Endpoint|undefined;
    try{endpoint=this.store.endpoint(peer.id);}catch{return false;}
    if(!endpoint?.active||endpoint.pendingContext)return false;
    const matchedBinding=Boolean(binding&&!binding.transitioning&&binding.sessionId===peer.sessionId&&binding.epoch===endpoint.bindingEpoch&&binding.pid===endpoint.pid&&binding.procStart===endpoint.procStart);
    if(matchedBinding&&(endpoint.nativeSession?.interactive===true||endpoint.processKind==='foreground'||endpoint.mode==='agy-tui'))return true;
    return Boolean(peer.host==='codex'&&endpoint.mode==='app-server'&&matchingCodexForegroundWindows(this.store,endpoint.address,peer.sessionId??undefined).length);
  }
  private isOperableBackgroundOpen(peer:Peer):boolean{
    if(peer.kind==='subagent'||peer.owner!=='nxbridge')return false;
    if(!this.enabled(peer.id)||this.isForegroundOpen(peer))return false;
    if(peer.host==='codex'&&this.store.endpoint(peer.id)?.daemon)return false;
    return true;
  }
  private formatOpenCandidates(peers:readonly Peer[],command:(peer:Peer)=>string):string{
    const sanitize=(value:string)=>value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    const label=(peer:Peer)=>{
      const hostName=hostLabel(peer.host);
      return peer.name.toLowerCase()===hostName.toLowerCase()?sanitize(peer.name):`${sanitize(peer.name)}（${hostName}）`;
    };
    return peers.map(peer=>`  - ${label(peer)} · ${sanitize(peer.cwd)} · ${command(peer)}`).join('\n');
  }
  private pairedSender(actor:Actor,excluded?:ReadonlyMap<string,number>,existingOnly=false,role?:PartnerRole){
    if(this.stopped)throw new BridgeError('pair_changing','协调器正在关闭，请稍后重试。');
    const sender=this.partnerActor(actor);
    this.requireEnabled(sender);
    if(this.changingMembers.has(sender.id))throw new BridgeError('pair_changing','本窗口的配对正在切换，请等待释放完成后重试。');
    if(this.memberLifecycle.isRetiring(sender.id))throw new BridgeError('peer_releasing','当前会话正在解除配对并释放后台进程，请等待操作结束。');
    let pair=this.store.pairFor(sender.id);
    if(!pair){
      if(existingOnly)throw new BridgeError('starting','协调器正在恢复，请稍后再选择或创建搭档。');
      if(pairLoss(this.store,sender))throw new BridgeError('pair_lost','原配对已解除；请恢复原搭档或明确选择新搭档，未自动创建。');
      this.windowRecovery.assertUnbound(sender);
      const candidates=this.selectionResolver.pairingCandidates(sender,excluded);
      if(candidates.length)throw new BridgeError('selection_required','同项目存在已打开的未配对窗口，需要用户明确选择。');
      if(candidates.length===0&&this.config.implicit==='never')throw new BridgeError('partner_missing','没有对方会话，且隐式创建已关闭。');
      if(candidates.length===0){this.requireIndependentBackground();assertLaunchPreconditions(selectHostLaunch(otherHost(sender.host),this.config,{home:this.home,cwd:sender.cwd}));}
      const effectiveRole=role??sender.orchestratorRole;
      const target=candidates[0]??this.store.placeholder(otherHost(sender.host),sender.cwd,effectiveRole);
      if(this.memberLifecycle.isRetiring(target.id))throw new BridgeError('peer_releasing','候选搭档正在释放，未重新绑定。请等待操作结束。');
      pair=this.store.pair(sender.host==='agy'?sender.id:target.id,sender.host==='codex'?sender.id:target.id,false,effectiveRole);
    }
    this.requireEnabled(this.store.peer(pair[otherHost(sender.host)]));return{sender,pair};
  }
  private requireIndependentBackground():void{
    if(process.platform==='win32'&&this.runtime&&!this.runtime.windowsIndependent)throw new BridgeError('bootstrap_required','要启动独立后台搭档，请在普通 PowerShell 窗口运行一次 agybridge bootstrap，完成后重新发送消息。');
  }
  private async pairCode(actor:Actor,code:string):Promise<unknown>{
    const target=this.actor(actor),binding=this.store.bindings.validate(actor),requester=this.store.selections.codeRequester(code);this.requireEnabled(target);this.requireEnabled(requester.peer);
    if(this.memberLifecycle.isRetiring(target.id)||this.memberLifecycle.isRetiring(requester.peer.id))throw new BridgeError('peer_releasing','所选成员仍在回收，配对没有改变。');
    if(!binding||target.kind==='subagent'||actor.via)throw new BridgeError('unverified_identity','配对码只接受已核验的原生主窗口输入。');
    if(this.store.pairFor(target.id))throw new BridgeError('target_paired','这个窗口已有搭档，配对没有改变。');
    const [sourceState,targetState]=await probeProcesses([requester.binding,binding],10000);
    if(sourceState!=='alive')throw new BridgeError('requester_changed','发起配对的窗口已关闭或无法核验，配对没有改变。');
    if(targetState!=='alive')throw new BridgeError('unverified_identity','当前原生窗口身份无法核验，配对没有改变。');
    const previous=this.store.pairFor(requester.peer.id),result=this.store.selections.commitCode(actor,code,intent=>this.selectionSend(intent));
    await this.finalizeSelection(requester.peer,previous);
    const pair=this.store.pairFor(target.id),permission=pair?permissionGuidance(this.store.peer(pair.codex),this.store.peer(pair.agy),this.store.endpoint(pair.agy)):undefined;
    return{...(await this.selectionDelivery(result,target) as object),requester_name:requester.peer.name,requester_host:requester.peer.host,...(permission?{permission_guidance:permission}:{})};
  }
  private async finalizeSelection(sender:Peer,previous:Pair|undefined):Promise<void>{
    this.deletedSessions.bootstrapSelected(sender);
    this.retireImplicitPartner(sender);
    const pair=this.store.pairFor(sender.id);
    if(previous&&previous.id!==pair?.id){
      for(const id of [previous.agy,previous.codex]){this.questions.cancelPeer(id);this.cancelAgyWaiter(id,'pair_changed');}
      const release=this.memberLifecycle.queueRetirements([previous.agy,previous.codex].filter(id=>id!==pair?.agy&&id!==pair?.codex));this.background('retirements',()=>this.memberLifecycle.releaseOwned(release));
    }
    if(pair)for(const id of [pair.agy,pair.codex]){const target=this.store.peer(id);if(target.owner==='nxbridge'&&!target.sessionId)try{await this.memberLifecycle.prepare(target);}catch(error){this.store.event('pair.partner.start.failed',{peerId:id,error:describeError(error)});}}
    queueMicrotask(()=>void this.pump());
  }
  private selectionSend(intent:SendIntent,wake=true,selectedPair?:Pair):unknown{
    this.deletedSessions.bootstrapSelected(this.actor(intent.actor));
    return selectedPair?this.acceptMessage(this.partnerActor(intent.actor),selectedPair,intent,wake):this.send(intent,wake);
  }
  private async selectionDelivery(result:unknown,target:Peer):Promise<unknown>{
    if(this.deletedSessions.pendingCreation(target.id)){
      const message='partner selected but its session start is unconfirmed: launch sent, identity not verified yet; pairing kept, no second create. wait for it to register (agybridge status); if it never does, tell user (they may unpair or choose another).';
      return{...result as object,status:'launch_precondition',launch_precondition:{code:'session_unverified',message,member_id:target.id},message};
    }
    const failure=this.store.peer(target.id).launchFailure;
    if(failure)return{...result as object,status:'launch_precondition',launch_precondition:{code:failure.code??'launch_pending',message:failure.message},message:failure.message+((result as {message_id?:string}).message_id?' 原消息已保存；完成前置条件后重试同一配对选择即可，不要重发任务。':' 配对已保留；完成前置条件后可继续使用原会话。')};
    const endpoint=this.store.endpoint(target.id);if(!endpoint?.daemon)return result;
    await this.daemons.wakeReady(target,endpoint);
    const guidance=this.runtimeHealth.deliveryGuidance(this.store.peer(target.id)),updated={...(result as Record<string,unknown>),...guidance,message:'paired w/ '+target.name+(guidance.delivery_wait?'; '+guidance.delivery_wait.message:'; queued for bounded daemon delivery; receipt still required')};
    if(!guidance.delivery_wait)delete updated.delivery_wait;return updated;
  }
  private retireImplicitPartner(sender:Peer,expected?:string):void{
    const key='implicitPartner:'+sender.id,intent=this.store.setting<{peerId:string;sessionId:string}>(key);
    if(!intent||intent.sessionId!==sender.sessionId||expected&&intent.peerId!==expected||this.store.pairFor(intent.peerId))return;
    this.store.setSetting(key,null);const release=this.memberLifecycle.queueRetirements([intent.peerId]);this.background('implicit-retirement:'+intent.peerId,()=>this.memberLifecycle.releaseOwned(release));
  }
  private async afterSelectionCommit(receipt:unknown,work:()=>Promise<unknown>):Promise<unknown>{
    try{return await work();}
    catch(error){
      const messageId=selectionMessageId(receipt);
      if(!messageId)throw error;
      const fallback=this.committedSendFallback(messageId,error),saved=receipt as {status?:string};
      return{...saved,...fallback,status:saved.status??fallback.status};
    }
  }
  private async applySelection(raw:unknown):Promise<unknown>{
    const p=z.object({actor:actorSchema,selection_id:text,key:text.optional(),action:z.enum(['choose','create','cancel','unpair','adopt','wait']).optional(),...codexProfileSchema.shape}).parse(raw);
    if(hasProfile(p)&&p.action!=='create')throw new BridgeError('invalid_arguments','模型、推理强度和服务档位只能在新建后台搭档（action=create）时指定；要改当前的后台搭档，用 partner_profile。');
    const root=this.actor(p.actor);if(!['root','fork'].includes(root.kind)||p.actor.via)throw new BridgeError('subagent_denied','搭档选择只能由当前原生主窗口提交。');
    if(p.serviceTier!==undefined&&root.host!=='agy')throw new BridgeError('invalid_arguments','service_tier 只能用于新建 Codex 后台搭档。');
    const view=this.store.selections.view(p.actor,p.selection_id,this.config) as {status:string;reason?:string;hosting_action?:string;candidates?:{key:string;member_id:string;former_partner?:true;continuation_of?:string}[]};
    if(view.candidates?.some(candidate=>candidate.key===p.key&&candidate.former_partner))await this.refreshDeletedHistory(root);
    if(view.reason==='pair_lost'&&['cancel','wait','unpair'].includes(p.action??'')){
      const loss=pairLoss(this.store,root);if(loss?.reason==='session_deleted')this.store.setSetting(pairLossKey(root.id),{...loss,replacement_suppressed:true});
    }
    if(view.reason==='hosting'&&['adopt','wait'].includes(p.action??'')||view.hosting_action){
      const result=this.store.selections.commit(p.actor,p,this.config,intent=>this.selectionSend(intent,false)) as {hosting_action:string},pair=this.store.pairFor(root.id);if(!pair)throw new BridgeError('selection_expired','原配对已经改变。');
      const target=this.store.peer(pair.codex);
      try{const applied=result.hosting_action==='adopt'?await this.transfers.adopt(target):target.owner==='nxbridge'?await this.transfers.release(target):await this.transfers.wait(target);queueMicrotask(()=>void this.pump());return this.store.selections.hostingResult(p.actor,p.selection_id,{...result,...applied as object});}
      catch(error){return this.store.selections.hostingResult(p.actor,p.selection_id,{...result,hosting:this.hostingStatus(this.store.peer(target.id)),error:{code:(error as BridgeError).code,message:describeError(error)}});}
    }
    if(this.store.selections.committed(p.actor,p.selection_id))return this.afterSelectionCommit(view,async()=>{
      const sender=this.actor(p.actor),pair=this.store.pairFor(sender.id);
      if(pair)await this.finalizeSelection(sender,pair);
      return pair?{...await this.selectionDelivery(view,this.store.peer(pair[otherHost(sender.host)])) as object,selection_id:p.selection_id}:view;
    });
    if(view.status==='selection_declined'||view.status==='unpaired')return view;
    if(p.action==='create'){this.requireIndependentBackground();profileDefaults(this.home,this.config,otherHost(root.host),codexProfileSchema.parse(p),root.orchestratorRole);}
    if(!p.action||p.action==='choose'){
      const candidate=view.candidates?.find(c=>c.key===p.key);
      if(!candidate)throw new BridgeError('selection_expired','候选标识无效，请重新选择。');
      const peer=this.store.getPeer(candidate.member_id);if(!peer)throw new BridgeError('selection_expired','候选窗口已消失，请刷新候选。');this.requireEnabled(peer);
      if(this.memberLifecycle.isRetiring(peer.id))throw new BridgeError('peer_releasing','所选成员仍在回收，配对没有改变。');
      if(candidate.former_partner){
        return this.changePair(async()=>{
          if(peer.owner==='nxbridge')await this.memberLifecycle.assertNoLiveSessionHolder(peer);
          const loss=pairLoss(this.store,root),home=partnerConfigHome(this.store,peer,loss?.partner_id===peer.id?loss.partner_config_home:undefined);
          await verifyOwnedPartnerHistories(this.store,[peer],home?new Map([[peer.id,home]]):undefined);
          const sender=this.actor(p.actor),previous=this.store.pairFor(sender.id),result=this.store.selections.commit(p.actor,p,this.config,intent=>this.selectionSend(intent,false,this.store.pairFor(sender.id)!));
          return this.afterSelectionCommit(result,async()=>{
            await this.resumeRestoredPair(this.store.pairFor(peer.id)!,home?new Map([[peer.id,home]]):undefined);await this.finalizeSelection(sender,previous);
            return this.selectionDelivery(result,peer);
          });
        },this.store.pairFor(root.id)?.id,[root.id,peer.id]);
      }
      const availability=await this.runtimeHealth.probeRuntime(peer,true);
      if(!this.selectionResolver.candidateAvailable(peer,availability)){
        if(availability.nativeState==='dead'||!availability.nativeState&&availability.state==='blocked')this.store.updatePeer(peer.id,{state:'offline'});
        throw new BridgeError('selection_expired','候选窗口已关闭或当前无法核验，请刷新候选。');
      }
    }
    const sender=this.actor(p.actor),previous=this.store.pairFor(sender.id),result=this.store.selections.commit(p.actor,p,this.config,intent=>this.selectionSend(intent,false));
    return this.afterSelectionCommit(result,async()=>{
      const selectedPair=this.store.pairFor(sender.id);if(p.action==='create'&&hasProfile(p)&&selectedPair)this.profiles.set(this.store.peer(selectedPair[otherHost(sender.host)]),codexProfileSchema.parse(p));
      const adopted=view.candidates?.find(candidate=>candidate.key===p.key)?.continuation_of,lease=adopted?this.takeovers.get(adopted):undefined;if(adopted&&lease?.adopted)await this.memberLifecycle.returnTakeover(adopted,lease.id);await this.finalizeSelection(sender,previous);const pair=this.store.pairFor(sender.id);
      return pair?{...await this.selectionDelivery(result,this.store.peer(pair[otherHost(sender.host)])) as object,selection_id:p.selection_id}:result;
    });
  }
  private async resumeRestoredPair(pair:Pair,homes?:ReadonlyMap<string,string>):Promise<void>{
    this.memberLifecycle.cancelRetirements([pair.agy,pair.codex]);
    for(const id of [pair.agy,pair.codex]){
      const peer=this.store.peer(id);if(peer.owner!=='nxbridge')continue;
      const saved=this.store.setting<StoredLaunchProof>('managedLaunchProof:'+id);
      const home=partnerConfigHome(this.store,peer,homes?.get(id));
      if(home)this.store.setSetting('managedLaunchProof:'+id,{...(saved?.sessionId===peer.sessionId?saved:{}),sessionId:peer.sessionId!,configHome:home,...(saved?.nativeLaunchId&&saved.sessionId===peer.sessionId?{restorePairId:pair.id}:{})});
      try{await this.memberLifecycle.prepare(peer);}
      catch(error){
        if(error instanceof RuntimeRecoveryHold)continue;
        if(!this.store.peer(id).launchFailure)this.store.updatePeer(id,{launchFailure:{at:Date.now(),...(error instanceof BridgeError?{code:error.code}:{}),message:describeError(error).slice(0,1200)}});
        this.store.event('pair.partner.start.failed',{peerId:id,error:describeError(error)});
      }
    }
    queueMicrotask(()=>void this.pump());
  }
  private async refreshDeletedHistory(peer:Peer):Promise<void>{
    const loss=pairLoss(this.store,peer);if(loss?.reason!=='session_deleted')return;
    const partner=this.store.getPeer(loss.partner_id);if(!partner||partner.sessionId!==loss.partner_session_id)return;
    const endpoint=this.runtimeEndpoint(partner.id);
    if(endpoint)await verifySessionHistory(this.store,partner,endpoint,{fresh:true});
  }
  private async restoreLostPair(id:string):Promise<unknown>{
    const pair=this.store.pairById(id);if(!pair)throw new BridgeError('pair_restore_unavailable','原配对不存在。');
    if(!pair.archived){
      let result:unknown={restored:true,pair_id:id};
      for(const member of [pair.agy,pair.codex]){const peer=this.store.peer(member);if(peer.owner==='nxbridge')result=await this.selectionDelivery(result,peer);}return result;
    }
    const members=[this.store.peer(pair.agy),this.store.peer(pair.codex)];
    const homes=new Map(members.flatMap(member=>{const loss=pairLoss(this.store,member);return loss?.partner_config_home?[[loss.partner_id,loss.partner_config_home] as const]:[];}));
    for(const member of members)this.requireEnabled(member);
    for(const member of members)await this.refreshDeletedHistory(member);
    await verifyOwnedPartnerHistories(this.store,members,homes);
    if(members.some(peer=>this.store.pairFor(peer.id)))throw new BridgeError('pair_exists','原成员已有其他搭档，不能恢复旧配对。');
    for(const peer of members){
      if(this.memberLifecycle.isRetiring(peer.id))throw new BridgeError('peer_releasing','原成员仍在回收，请稍后恢复。');
      const loss=pairLossView(this.store,peer,this.config,true);
      if(!loss&&members.some(member=>{const recovered=pairLossView(this.store,member,this.config,true);return recovered?.pair_id===id&&recovered.reason==='session_deleted'&&recovered.deleted_member_id===peer.id&&recovered.restore_state==='resumable';}))continue;
      if(!loss){
        if(members.some(member=>member.owner==='nxbridge')&&(peer.owner==='user'||restorableOwnedPartner(this.store,peer,partnerConfigHome(this.store,peer,homes.get(peer.id)),true)))continue;
      }else if(loss.pair_id===id&&loss.restore_state!=='gone'&&(this.store.peer(loss.partner_id).owner==='user'||restorableOwnedPartner(this.store,this.store.peer(loss.partner_id),partnerConfigHome(this.store,this.store.peer(loss.partner_id),homes.get(loss.partner_id)),true)))continue;
      throw new BridgeError('pair_restore_unavailable','原会话历史缺失或已切换，未恢复，也未创建新搭档。');
    }
    return this.changePair(async()=>{
      for(const peer of members)if(peer.owner==='nxbridge')await this.memberLifecycle.assertNoLiveSessionHolder(peer);
      for(const peer of members)if(peer.owner==='nxbridge'&&!restorableOwnedPartner(this.store,this.store.peer(peer.id),partnerConfigHome(this.store,this.store.peer(peer.id),homes.get(peer.id)),true))throw new BridgeError('pair_restore_unavailable','原会话历史或配对状态已改变，未恢复配对。');
      const restored=this.store.restorePair(id);authorizeDaemonWake(this.store,restored,'terminal');await this.resumeRestoredPair(restored,homes);
      let result:unknown={restored:true,pair_id:id,agy:pair.agy,codex:pair.codex,sessions:members.map(peer=>({member_id:peer.id,session_id:peer.sessionId}))};
      for(const peer of members)if(peer.owner==='nxbridge')result=await this.selectionDelivery(result,peer);return result;
    },id,[pair.agy,pair.codex]);
  }
  private configurationSession(actor:Actor):ConfigurationSession{
    const peer=this.actor(actor);
    if(peer.sessionId!==actor.sessionId||actor.via)throw new BridgeError('subagent_denied','配置入口只接受当前独立根会话。');
    const endpoint=this.store.endpoint(peer.id);
    const native=this.configurationWindows.get(peer.id),runtime=endpoint?.pid&&endpoint.procStart?endpoint:native?.epoch===endpoint?.epoch?native:undefined;
    if(!endpoint?.active||!runtime?.pid||!runtime.procStart)throw new BridgeError('config_context_unverified','尚未核验当前宿主进程，请重新加载插件后再试。');
    return{host:actor.host,sessionId:actor.sessionId,window:`${runtime.pid}:${runtime.procStart}`,name:peer.name,cwd:peer.cwd};
  }
  private applyConfiguration(force=true):boolean{
    const latest=loadBridgeConfig(this.home);
    if(!force&&isDeepStrictEqual(latest,this.config))return false;
    syncFrozenProfiles(this.home,latest);
    for(const key of Object.keys(this.config))delete(this.config as unknown as Record<string,unknown>)[key];
    Object.assign(this.config,latest);this.memberLifecycle.launchInputsChanged();
    this.profiles.syncConfiguration();
    queueMicrotask(()=>{if(!this.stopped)void this.pump();});
    return true;
  }
  private resolveRoutingPairReadOnly(peer?:Peer,partnerRole?:PartnerRoleSelector):Pair|undefined{
    if(!peer)return undefined;
    if(peer.host==='codex')return this.store.pairFor(peer.id);
    const root=this.store.peer(this.store.agyRootId(peer.id));
    const family=this.store.agyFamilyPeers(root.id);
    if(partnerRole==='plan'){
      const planSlot=family.find(m=>m.orchestratorRole==='plan');
      return planSlot?this.store.pairFor(planSlot.id):undefined;
    }
    if(partnerRole==='execute')return this.store.pairFor(root.id);
    return this.store.pairFor(peer.id)??this.store.pairFor(root.id)??family.map(m=>this.store.pairFor(m.id)).find((p):p is Pair=>!!p);
  }
  private routingOverride(peer:Peer,pair?:Pair):string|undefined{
    const clean=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim():undefined;
    if(pair){
      const direct=clean(this.store.setting<string>('routingProfile:'+pair.id));
      if(direct)return direct;
    }
    if(peer.host==='agy'){
      const rootId=this.store.agyRootId(peer.id);
      for(const member of this.store.agyFamilyPeers(rootId)){
        const memberPair=this.store.pairFor(member.id);
        const value=memberPair?clean(this.store.setting<string>('routingProfile:'+memberPair.id)):undefined;
        if(value)return value;
      }
      return clean(this.store.setting<string>('routingProfilePeer:'+rootId));
    }
    const ownPair=pair??this.store.pairFor(peer.id);
    if(ownPair){
      const value=clean(this.store.setting<string>('routingProfile:'+ownPair.id));
      if(value)return value;
    }
    return clean(this.store.setting<string>('routingProfilePeer:'+peer.id));
  }
  private resolveRouting(peer?:Peer,pair?:Pair):ResolvedRoutingProfile{
    const effectivePair=pair??this.resolveRoutingPairReadOnly(peer);
    const cwd=peer?.cwd?.trim()||(effectivePair?this.store.peer(effectivePair.agy).cwd||this.store.peer(effectivePair.codex).cwd:undefined);
    const pairOverride=peer?this.routingOverride(peer,effectivePair):(effectivePair?this.store.setting<string>('routingProfile:'+effectivePair.id):undefined);
    return resolveRoutingProfile({
      home:this.home,
      configuredGlobal:this.config.routingProfile,
      cwd,
      pairOverride:typeof pairOverride==='string'&&pairOverride.trim()?pairOverride.trim():undefined,
    });
  }
  private peekRoutingContext(peer:Peer,epoch?:string,force=false):{text:string;revision:string}|undefined{
    const resolved=this.resolveRouting(peer);
    const prev=this.store.setting<{revision?:string;epoch?:string}>('routingDelivered:'+peer.id);
    if(!force&&prev?.revision===resolved.revision&&(!epoch||!prev.epoch||prev.epoch===epoch))return undefined;
    return{text:formatRoutingProfilePrompt(resolved),revision:resolved.revision};
  }
  private markRoutingDelivered(peerId:string,revision:string,epoch?:string):void{
    this.store.setSetting('routingDelivered:'+peerId,{revision,...(epoch?{epoch}:{})});
  }
  private routingContextForHook(peer:Peer,epoch?:string,force=false):string|undefined{
    const next=this.peekRoutingContext(peer,epoch,force);
    if(!next)return undefined;
    this.markRoutingDelivered(peer.id,next.revision,epoch);
    return next.text;
  }
  private applyRoutingOverride(value:string|null,peer?:Peer,pair?:Pair):{pairs:string[];peer_key?:string}{
    const pairs:string[]=[];
    let peer_key:string|undefined;
    if(peer?.host==='agy'){
      const rootId=this.store.agyRootId(peer.id);
      for(const member of this.store.agyFamilyPeers(rootId)){
        const mp=this.store.pairFor(member.id);
        if(mp){
          if(value===null)this.store.deleteSetting('routingProfile:'+mp.id);
          else this.store.setSetting('routingProfile:'+mp.id,value);
          pairs.push(mp.id);
        }
      }
      if(value===null)this.store.deleteSetting('routingProfilePeer:'+rootId);
      else this.store.setSetting('routingProfilePeer:'+rootId,value);
      peer_key=rootId;
    }else if(peer?.host==='codex'){
      const cp=pair??this.store.pairFor(peer.id);
      if(cp){
        if(value===null)this.store.deleteSetting('routingProfile:'+cp.id);
        else this.store.setSetting('routingProfile:'+cp.id,value);
        pairs.push(cp.id);
      }
      if(value===null)this.store.deleteSetting('routingProfilePeer:'+peer.id);
      else this.store.setSetting('routingProfilePeer:'+peer.id,value);
      peer_key=peer.id;
    }else if(pair){
      if(value===null)this.store.deleteSetting('routingProfile:'+pair.id);
      else this.store.setSetting('routingProfile:'+pair.id,value);
      pairs.push(pair.id);
    }else{
      throw new BridgeError('routing_profile_missing_pair','Scope "pair" requires an active window, member, or pair target.');
    }
    return{pairs,...(peer_key?{peer_key}:{})};
  }
  private handleRoutingProfile(
    actor:Actor|undefined,
    rawInput:unknown,
    target?:{peer?:Peer;pair?:Pair},
  ):Record<string,unknown>{
    const input=routingProfileSchema.parse(rawInput??{action:'get'});
    let callerPeer=target?.peer;
    if(actor){
      const resolved=this.actor(actor);
      if(!['root','fork'].includes(resolved.kind)||actor.via){
        throw new BridgeError('subagent_denied','Only independent root sessions can manage task routing profiles.');
      }
      callerPeer=resolved;
    }
    const effectivePair=target?.pair??this.resolveRoutingPairReadOnly(callerPeer,input.partner_role);
    const activeCwd=input.cwd?.trim()||callerPeer?.cwd?.trim()||(effectivePair?this.store.peer(effectivePair.agy).cwd||this.store.peer(effectivePair.codex).cwd:undefined);
    const activeForView=()=>summarizeRoutingProfile(this.resolveRouting(callerPeer,effectivePair));
    const applyScope=(profileName:string,scope:RoutingProfileScope)=>{
      if(scope==='global'){
        const origin=actor?(actor.host==='agy'?'agy-model':'codex-model'):'terminal';
        const write=writeConfiguration(this.home,[{key:'collaboration.routing_profile',value:profileName}],origin);
        this.configurationReload.apply(()=>this.applyConfiguration());
        return{scope,config_file:write.filename,changed:write.changed};
      }
      if(scope==='project'){
        if(!activeCwd)throw new BridgeError('routing_profile_missing_cwd','Scope "project" requires a directory (cwd).');
        const binding=setProjectRoutingBinding(this.home,activeCwd,profileName);
        return{scope,...binding};
      }
      return{scope,...this.applyRoutingOverride(profileName,callerPeer,effectivePair)};
    };

    switch(input.action){
      case'get':{
        const resolved=this.resolveRouting(callerPeer,effectivePair);
        return{
          active:{
            ...summarizeRoutingProfile(resolved),
            agy:resolved.agy,
            codex:resolved.codex,
            shared:resolved.shared,
            body:resolved.body,
            ...(resolved.extends?{extends:resolved.extends}:{}),
          },
          global_configured:this.config.routingProfile,
          prompt:formatRoutingProfilePrompt(resolved),
        };
      }
      case'list':{
        return{
          active:activeForView(),
          global_configured:this.config.routingProfile,
          profiles:listRoutingProfiles(this.home).map(p=>({
            name:p.name,
            title:p.title??p.name,
            mode:p.mode??'custom',
            builtin:p.builtin,
            ...(p.extends?{extends:p.extends}:{}),
            ...(p.summary?{summary:p.summary}:{}),
            ...(p.path?{path:p.path}:{}),
          })),
          projects:readProjectRoutingBindings(this.home),
        };
      }
      case'show':{
        const targetName=input.name??this.resolveRouting(callerPeer,effectivePair).name;
        const found=readRoutingProfile(this.home,targetName);
        if(!found)throw new BridgeError('routing_profile_not_found',`Routing profile "${targetName}" was not found.`);
        return{profile:found,active:activeForView()};
      }
      case'save':{
        if(input.write_repo_file&&!input.name){
          const repoPath=saveRepoRoutingFile(activeCwd??'',{
            title:input.title,mode:input.mode,extends:input.extends,summary:input.summary,
            agy:input.agy,codex:input.codex,shared:input.shared,body:input.body??'',
          });
          this.store.event('routing.profile.changed',{action:'save_repo',path:repoPath,peerId:callerPeer?.id});
          return{saved:true,scope:'repo',repo_path:repoPath,active:activeForView()};
        }
        if(!input.name)throw new BridgeError('invalid_arguments','Profile name is required when saving a routing profile.');
        const saved=saveRoutingProfile(this.home,input.name,{
          title:input.title,mode:input.mode,extends:input.extends,summary:input.summary,
          agy:input.agy,codex:input.codex,shared:input.shared,body:input.body??'',
        });
        let repoPath:string|undefined;
        if(input.write_repo_file){
          repoPath=saveRepoRoutingFile(activeCwd??'',{profile:saved.name,body:''});
        }
        let activation:Record<string,unknown>|undefined;
        if(input.activate){
          activation=applyScope(saved.name,input.scope??'global');
        }
        this.store.event('routing.profile.changed',{action:'save',name:saved.name,activated:Boolean(input.activate),scope:input.activate?(input.scope??'global'):undefined,peerId:callerPeer?.id});
        return{saved:true,profile:saved,...(repoPath?{repo_path:repoPath}:{}),...(activation?{activation}:{}),active:activeForView()};
      }
      case'use':{
        if(!input.name)throw new BridgeError('invalid_arguments','Profile name is required for action "use".');
        const normalized=normalizeRoutingProfileName(input.name);
        if(!readRoutingProfile(this.home,normalized)){
          throw new BridgeError('routing_profile_not_found',`Routing profile "${normalized}" was not found. Use list to inspect available profiles.`);
        }
        const scope=input.scope??'global';
        const applied=applyScope(normalized,scope);
        this.store.event('routing.profile.changed',{action:'use',name:normalized,scope,peerId:callerPeer?.id});
        return{updated:true,name:normalized,...applied,active:activeForView()};
      }
      case'reset':{
        const scope=input.scope??'global';
        let detail:Record<string,unknown>;
        if(scope==='global'){
          detail=applyScope('default','global');
        }else if(scope==='project'){
          if(!activeCwd)throw new BridgeError('routing_profile_missing_cwd','Scope "project" requires a directory (cwd).');
          detail={scope,...setProjectRoutingBinding(this.home,activeCwd,null)};
        }else{
          detail={scope,...this.applyRoutingOverride(null,callerPeer,effectivePair)};
        }
        this.store.event('routing.profile.changed',{action:'reset',scope,peerId:callerPeer?.id});
        return{reset:true,...detail,active:activeForView()};
      }
      case'delete':{
        if(!input.name)throw new BridgeError('invalid_arguments','Profile name is required for action "delete".');
        const deleted=deleteRoutingProfile(this.home,input.name);
        let clearedOverrides=0;
        for(const family of ['routingProfile','routingProfilePeer'] as const){
          for(const key of this.store.settingKeys(family)){
            if(this.store.setting<string>(key)===deleted.name){
              this.store.deleteSetting(key);
              clearedOverrides++;
            }
          }
        }
        let clearedGlobal=false;
        let warning:string|undefined;
        if(this.config.routingProfile===deleted.name){
          try{
            const origin=actor?(actor.host==='agy'?'agy-model':'codex-model'):'terminal';
            writeConfiguration(this.home,[{key:'collaboration.routing_profile',value:'default'}],origin);
            this.configurationReload.apply(()=>this.applyConfiguration());
            clearedGlobal=true;
          }catch(error){
            warning=describeError(error);
          }
        }
        this.store.event('routing.profile.changed',{action:'delete',name:deleted.name,clearedOverrides,clearedGlobal,peerId:callerPeer?.id});
        return{name:deleted.name,deleted:deleted.deleted,cleared_projects:deleted.clearedProjects,cleared_overrides:clearedOverrides,cleared_global:clearedGlobal,...(warning?{warning}:{}),active:activeForView()};
      }
    }
  }
  private handleRoutingAdmin(p:{input?:unknown;peer_id?:string;pair_id?:string;session_id?:string;host?:Host}):Record<string,unknown>{
    let peer:Peer|undefined;
    let pair:Pair|undefined;
    if(p.pair_id){
      pair=this.store.pairById(p.pair_id);
      if(!pair)throw new BridgeError('unpaired','所选配对不存在。');
    }
    if(p.peer_id){
      peer=this.store.peer(p.peer_id);
    }else if(p.session_id){
      const matches=this.store.peers().filter(candidate=>candidate.sessionId===p.session_id&&(!p.host||candidate.host===p.host)&&candidate.kind!=='subagent');
      if(matches.length>1)throw new BridgeError('ambiguous_context','同一会话对应多名成员，请用 --member 指定。');
      peer=matches[0];
      if(!peer)throw new BridgeError('peer_missing','未找到对应会话的成员。');
    }
    return this.handleRoutingProfile(undefined,p.input??{action:'get'},{peer,pair});
  }
  private handleRoutingShortcut(actor:Actor,prompt:string,peer:Peer):string{
    const tail=(/^\s*agybridge\s+routing(?:\s+(.*))?$/is.exec(prompt)?.[1]??'').trim();
    if(!tail||/^(?:get|status)$/i.test(tail)){
      const view=this.handleRoutingProfile(actor,{action:'get'}) as {active:{name:string;source:string;mode:string;revision:string;summary?:string}};
      return`当前路由配置：${view.active.name}（来源：${view.active.source} · 模式：${view.active.mode} · rev ${view.active.revision}）${view.active.summary?'\n'+view.active.summary:''}`;
    }
    if(/^list$/i.test(tail)){
      const view=this.handleRoutingProfile(actor,{action:'list'}) as {active:{name:string};profiles:{name:string;mode:string;builtin:boolean;summary?:string}[]};
      return'可用路由配置：\n'+view.profiles.map(item=>`${item.name===view.active.name?'*':' '} ${item.name} [${item.mode}${item.builtin?'/builtin':''}]${item.summary?' - '+item.summary:''}`).join('\n');
    }
    const showMatch=/^show(?:\s+(\S+))?$/i.exec(tail);
    if(showMatch){
      const view=this.handleRoutingProfile(actor,{action:'show',...(showMatch[1]?{name:showMatch[1]}:{})}) as {profile:{name:string;title?:string;mode?:string;summary?:string;agy?:string[];codex?:string[];shared?:string[];body?:string}};
      const pr=view.profile;
      const parts=[`配置：${pr.name}${pr.title?' ('+pr.title+')':''} [${pr.mode??'custom'}]`];
      if(pr.summary)parts.push('摘要：'+pr.summary);
      if(pr.agy?.length)parts.push('AGY：'+pr.agy.join('；'));
      if(pr.codex?.length)parts.push('Codex：'+pr.codex.join('；'));
      if(pr.shared?.length)parts.push('共用：'+pr.shared.join('；'));
      if(pr.body?.trim())parts.push(pr.body.trim());
      return parts.join('\n');
    }
    const useMatch=/^use\s+(\S+)(?:\s+(global|project|pair))?$/i.exec(tail);
    if(useMatch){
      const scope=(useMatch[2]?.toLowerCase() as RoutingProfileScope|undefined)??'global';
      const view=this.handleRoutingProfile(actor,{action:'use',name:useMatch[1]!,scope}) as {name:string;active:{source:string;revision:string}};
      return`已切换路由配置为 ${view.name}（作用域：${scope}；当前生效来源：${view.active.source} · rev ${view.active.revision}）。`;
    }
    const resetMatch=/^reset(?:\s+(global|project|pair))?$/i.exec(tail);
    if(resetMatch){
      const scope=(resetMatch[2]?.toLowerCase() as RoutingProfileScope|undefined)??'global';
      const view=this.handleRoutingProfile(actor,{action:'reset',scope}) as {active:{name:string;source:string;revision:string}};
      return`已重置路由配置（作用域：${scope}；当前生效：${view.active.name} · ${view.active.source} · rev ${view.active.revision}）。`;
    }
    const saveMatch=/^save\s+(\S+)\s+([\s\S]+)$/i.exec(tail);
    if(saveMatch){
      const view=this.handleRoutingProfile(actor,{action:'save',name:saveMatch[1]!,body:saveMatch[2]!.trim(),cwd:peer.cwd,activate:false}) as {profile:{name:string;path?:string}};
      return`已保存路由配置 ${view.profile.name}${view.profile.path?' -> '+view.profile.path:''}。用 agybridge routing use ${view.profile.name} [global|project|pair] 启用。`;
    }
    const deleteMatch=/^delete\s+(\S+)$/i.exec(tail);
    if(deleteMatch){
      const view=this.handleRoutingProfile(actor,{action:'delete',name:deleteMatch[1]!}) as {name:string;deleted:boolean;warning?:string};
      return(view.deleted?`已删除路由配置 ${view.name}。`:`未找到自定义路由配置 ${view.name}（已清理相关绑定）。`)+(view.warning?'\n'+view.warning:'');
    }
    throw new BridgeError('invalid_arguments','用法：agybridge routing [list | show [name] | use <name> [global|project|pair] | reset [global|project|pair] | save <name> <描述> | delete <name>]');
  }
  private syncPartnerProfile(id:string):Promise<void>{return this.profileCoordination.synchronize(id);}
  private async partnerProfile(raw:unknown):Promise<unknown>{
    const p=targetSchema.extend({host:host.optional(),partner_role:partnerRoleSelectorSchema.optional(),action:partnerProfileAction,change_id:z.string().uuid().optional(),...codexProfileSchema.shape}).parse(raw);
    let targetInput:typeof p=p;
    if(p.actor){
      const caller=this.actor(p.actor);
      if(!['root','fork'].includes(caller.kind)||p.actor.via)throw new BridgeError('subagent_denied','只有主会话能修改搭档的模型和推理强度。');
      if(p.host&&p.host===caller.host)throw new BridgeError('invalid_target','这里只能修改你的搭档的模型和推理强度，不能改自己的。');
      if(caller.host==='agy'&&!p.pair_id&&!p.peer_id&&!p.role){
        const routed=this.resolveAgyTarget(p.actor,p.partner_role);
        targetInput={...p,actor:routed.actor,...(routed.role?{role:routed.role}:{})};
      }
    }
    const pair=this.targetPair(targetInput),targetHost=targetInput.actor?otherHost(targetInput.actor.host):targetInput.host;
    if(!targetHost)throw new BridgeError('invalid_arguments','在终端里要指明改哪一方：agybridge partner-profile codex 或 agybridge partner-profile agy。');
    const peer=this.store.peer(pair[targetHost]);this.requireEnabled(peer);
    if(targetInput.peer_id&&targetInput.peer_id!==peer.id)throw new BridgeError('invalid_target','指定的成员不是这一方的搭档。');
    if(targetInput.action==='keep'||targetInput.action==='restore'){
      if(!targetInput.actor||!targetInput.change_id||hasProfile(targetInput)||pair.paused)throw new BridgeError('invalid_arguments','权限选择需要当前搭档、change_id 和有效配对。');
      this.requireEnabled(this.store.peer(pair[targetInput.actor.host]));
      const permission_change=this.takeoverPermissions.decide(peer,targetInput.change_id,targetInput.action);
      if(targetInput.action==='restore')queueMicrotask(()=>void this.pump());
      return{member_id:peer.id,host:peer.host,session_id:peer.sessionId,permission_change};
    }
    if(targetInput.change_id)throw new BridgeError('invalid_arguments','change_id 只用于权限选择。');
    const view=await this.profileCoordination.command(peer,targetInput.action,targetInput) as Record<string,unknown>;
    const permission_change=this.takeoverPermissions.view(this.store.peer(peer.id));
    return{...view,...(pair.role?{partner_role:pair.role}:{}),...(permission_change?{permission_change}:{})};
  }
  private async hostingTarget(p:TargetSelector&{home?:string;cwd?:string},create=false):Promise<Peer>{
    let member=p.peer_id?this.store.peer(p.peer_id):undefined;
    if(p.pair_id){
      const pair=this.store.pairById(p.pair_id);if(!pair)throw new BridgeError('unpaired','所选配对不存在。');
      if(member&&![pair.agy,pair.codex].includes(member.id))throw new BridgeError('pair_selector_mismatch','成员与配对不一致。');
      if(pair.archived){
        if(!create)throw new BridgeError('unpaired','所选配对已归档；只有 adopt 可以明确恢复历史配对。');
        for(const id of [pair.agy,pair.codex]){
          const peer=this.store.peer(id);await this.refreshDeletedHistory(peer);
          const loss=pairLossView(this.store,peer,this.config,true);
          if(loss?.reason==='session_deleted'&&loss.restore_state!=='resumable')throw new BridgeError('pair_restore_unavailable','原会话历史仍然缺失，未恢复托管配对。');
        }
        this.store.restorePair(pair.id);
      }
      member=this.store.peer(pair.codex);
    }
    if(p.session_id){
      let matches=this.store.peers().filter(peer=>peer.host==='codex'&&peer.sessionId===p.session_id&&peer.kind!=='subagent'&&(!p.home||this.store.endpoints(peer.id).some(ep=>ep.configHome&&sameDirectory(ep.configHome,p.home!))||sameDirectory(hostingRecord(this.store,peer)?.configHome??'',p.home!)));
      const paired=matches.filter(peer=>this.store.pairFor(peer.id));if(paired.length)matches=paired;
      if(member?.host==='codex'){if(member.sessionId!==p.session_id)throw new BridgeError('pair_selector_mismatch','成员与原会话 ID 不一致。');matches=[member];}
      if(matches.length>1)throw new BridgeError('ambiguous_context','同一会话对应多名成员或多个配置目录，请用 --member 或 --home 指定。');
      let target=matches[0];
      if(!target&&create){
        if(!member||member.host!=='agy')throw new BridgeError('partner_required','这个会话还没有配对记录；请同时用 --member 指定要配对的 AGY 成员。');
        if(this.store.pairFor(member.id))throw new BridgeError('target_paired','该 AGY 已有搭档，请先通过搭档选择明确更换。');
        const launch=selectHostLaunch('codex',this.config,{home:this.home,cwd:p.cwd??member.cwd,configHome:p.home}),file=sessionFile(p.home??launch.configHome,p.session_id),profile=await readSessionProfile(file,p.session_id);
        if(!profile.verified)throw new BridgeError('session_not_found','所选配置目录中没有原会话持久历史，未创建新会话。');
        target=this.store.register({host:'codex',sessionId:p.session_id,cwd:profile.settings.cwd??profile.meta.cwd??p.cwd??member.cwd,name:'Codex',kind:'root',state:'offline',endpoint:{mode:'app-server',epoch:'adopt:'+randomUUID(),address:'',pid:null,procStart:null,configHome:p.home??launch.configHome}});this.store.deactivate(target.id);this.store.pair(member.id,target.id);
      }
      if(!target)throw new BridgeError('session_not_found','找不到原会话成员；可用 --home 指定配置目录，并用 --member 指定 AGY 搭档。');
      if(member?.host==='agy'&&this.store.pairFor(target.id)?.agy!==member.id)throw new BridgeError('pair_selector_mismatch','所选 AGY 不是原会话的搭档，未更换配对。');member=target;
    }
    if(member?.host==='agy'){const pair=this.store.pairFor(member.id);if(!pair)throw new BridgeError('unpaired','所选 AGY 没有 Codex 搭档。');member=this.store.peer(pair.codex);}
    if(!member)member=this.store.peer(this.targetPair(p).codex);
    if(member.host!=='codex'||!member.sessionId)throw new BridgeError('session_missing','目标不是已有持久 ID 的 Codex 主会话。');
    if(!this.store.pairFor(member.id)){
      if(!create)throw new BridgeError('unpaired','原配对已结束。要接回，在搭档选择里选“之前的后台搭档”，或运行 agybridge pair --restore <原配对ID>。');
      const history=[...new Map(this.store.pairHistory(member.id).filter(pair=>pair.archived&&!this.store.pairFor(pair.agy)&&!this.store.pairFor(pair.codex)).reverse().map(pair=>[pair.agy,pair] as const)).values()];
      if(history.length!==1)throw new BridgeError('pair_selector_required','这个会话配过不止一个搭档，或原搭档已配给别的窗口。用 --pair <原配对ID> 指定要接回哪一组。');
      for(const id of [history[0]!.agy,history[0]!.codex]){
        const peer=this.store.peer(id);await this.refreshDeletedHistory(peer);
        const loss=pairLossView(this.store,peer,this.config,true);
        if(loss?.reason==='session_deleted'&&loss.restore_state!=='resumable')throw new BridgeError('pair_restore_unavailable','原会话历史仍然缺失，未恢复托管配对。');
      }
      this.store.restorePair(history[0]!.id);
    }
    return member;
  }
  private targetPair(raw:unknown):Pair{
    const p=targetSchema.parse(raw??{});
    let member=p.actor?this.actor(p.actor):p.peer_id?this.store.peer(p.peer_id):undefined;
    if(p.native){const matches=this.store.bindings.all().filter(b=>b.active&&!(b.host==='agy'&&b.threadId)&&b.host===p.native!.host&&b.pid===p.native!.pid&&b.procStart===p.native!.procStart);if(matches.length!==1)throw new BridgeError('ambiguous_context','当前原生进程没有唯一窗口绑定，请通过 --pair、--member 或 --session 明确选择。');const current=this.store.peer(matches[0]!.peerId);if(member&&current.id!==member.id)throw new BridgeError('pair_selector_mismatch','指定成员与当前窗口不一致。');member=current;}
    if(p.session_id){if(member){if(member.sessionId!==p.session_id)throw new BridgeError('pair_selector_mismatch','指定会话与成员不一致。');}
      else{const matches=this.store.peers().filter(peer=>peer.sessionId===p.session_id&&peer.kind!=='subagent');if(matches.length!==1)throw new BridgeError('ambiguous_context','会话 ID 不唯一或不存在，请通过 --member 或 --pair 明确选择。');member=matches[0];}}
    if(member?.host==='agy'&&p.role){
      const rootId=this.store.agyRootId(member.id);
      if(p.role==='plan'){
        const slot=this.store.slotPeers(rootId).find(item=>item.orchestratorRole==='plan');
        if(!slot)throw new BridgeError('unpaired','当前 AGY 会话尚未建立 plan 槽位配对。');
        member=slot;
      }else{
        member=this.store.peer(rootId);
      }
    }
    const pair=member?this.store.pairFor(member.id):p.role?(()=>{const matching=this.store.pairs().filter(item=>item.role===p.role||(p.role==='execute'&&!item.role));if(matching.length>1)throw new BridgeError('pair_selector_required','有多组配对，请明确指定配对或窗口。');return matching[0];})():this.store.currentPair(p.pair_id);
    if(!pair)throw new BridgeError('unpaired','找不到这个窗口的当前配对。要接回之前的后台搭档，在 AGY 或 Codex 里输入 agybridge pair，或在终端运行 agybridge pair 查看 ID，再用 agybridge pair --agy <ID> --codex <ID> 配对。');
    if(p.pair_id&&p.pair_id!==pair.id||p.peer_id&&!([pair.agy,pair.codex].includes(p.peer_id)))throw new BridgeError('pair_selector_mismatch','指定配对与当前窗口不一致。');
    return pair;
  }
  private diagnosticContext(raw:unknown):unknown{
    const p=targetSchema.strict().parse(raw??{});
    if(p.peer_id||p.pair_id||p.session_id||!p.native&&!p.actor)throw new BridgeError('diagnostic_context_required','doctor --current 只能读取当前原生窗口，不能选择其他会话。');
    const ids=p.native?[...new Set([
      ...this.store.bindings.all().filter(b=>b.active&&!(b.host==='agy'&&b.threadId)&&b.host===p.native!.host&&b.pid===p.native!.pid&&b.procStart===p.native!.procStart).map(b=>b.peerId),
      ...this.store.endpoints().filter(e=>{const native=e.native??e;return e.active&&native.pid===p.native!.pid&&native.procStart===p.native!.procStart&&this.store.peer(e.peerId).host===p.native!.host;}).map(e=>e.peerId),
    ])]:[this.actor(p.actor!).id];
    if(ids.length!==1)throw new BridgeError('diagnostic_context_required','当前窗口没有唯一登记身份，停止自动诊断并告知用户。');
    const peer=this.store.peer(ids[0]!),binding=this.store.bindings.current(peer.id);
    if(!peer.sessionId||peer.kind==='subagent'||p.actor&&this.actor(p.actor).id!==peer.id)throw new BridgeError('diagnostic_context_required','无法核验当前主会话身份。');
    const pair=this.store.pairFor(peer.id),codex=peer.host==='codex'?peer:pair?this.store.peer(pair.codex):undefined,endpoint=codex?this.store.endpoint(codex.id):undefined;
    return{status:modelStatus(this.status({host:peer.host,memberId:peer.id,sessionId:peer.sessionId,callId:randomUUID(),...(binding?{binding:{key:binding.key,epoch:binding.epoch}}:{})})),...(codex?{codex:{cwd:codex.cwd,configHome:endpoint?.configHome??this.config.codexHome}}:{})};
  }
  private dismissLostPair(raw:unknown):boolean{
    const p=targetSchema.parse(raw??{});let members:Peer[]=[];
    if(p.actor)members=[this.actor(p.actor)];
    else if(p.peer_id)members=[this.store.peer(p.peer_id)];
    else if(p.session_id){members=this.store.peers().filter(peer=>peer.sessionId===p.session_id&&peer.kind!=='subagent');if(members.length!==1)throw new BridgeError('ambiguous_context','会话 ID 不唯一或不存在，请用 --member 指定。');}
    else if(p.native){members=this.store.bindings.all().filter(binding=>binding.active&&!(binding.host==='agy'&&binding.threadId)&&binding.host===p.native!.host&&binding.pid===p.native!.pid&&binding.procStart===p.native!.procStart).map(binding=>this.store.peer(binding.peerId));if(members.length!==1)throw new BridgeError('ambiguous_context','当前窗口绑定无法核验，请用 --member 指定。');}
    else if(p.pair_id){const pair=this.store.pairById(p.pair_id);if(pair?.archived)members=[this.store.peer(pair.agy),this.store.peer(pair.codex)];}
    if(!members.length||members.some(peer=>this.store.pairFor(peer.id)))return false;
    const selected=members.filter(peer=>pairLoss(this.store,peer));if(!selected.length)return false;
    for(const peer of selected)this.store.setSetting(pairLossKey(peer.id),null);
    this.store.event('pair.loss.dismissed',{members:selected.map(peer=>peer.id)});return true;
  }
  send(input:SendIntent,schedule=true,excluded?:ReadonlyMap<string,number>):{message_id:string} {
    const role=input.partner_role==='plan'||input.partner_role==='execute'?input.partner_role:undefined;
    const {sender,pair}=this.pairedSender(input.actor,excluded,false,role);
    return this.acceptMessage(sender,pair,input,schedule);
  }
  private acceptMessage(sender:Peer,pair:Pair,input:SendIntent,schedule:boolean):{message_id:string}{
    const m=this.store.transaction(()=>{
      const callId=`${input.actor.sessionId}:${input.actor.callId}`,previous=this.store.messageByCall(sender.id,callId);
      if(previous)return this.store.accept(pair,sender,input.message,callId,input.in_reply_to??(previous.replySource==='auto'?previous.inReplyTo??undefined:undefined),input.actor.via,previous.replySource,input.reply_expected??previous.replyExpected??false,input.agy_phase??previous.agyPhase);
      let replyTo=input.in_reply_to,source:'explicit'|'auto'='explicit';
      if(!replyTo&&input.auto_reply_to&&input.auto_reply_text&&sender.host==='agy'&&!input.actor.via&&sender.sessionId===input.actor.sessionId){
        try{
          const original=this.store.message(input.auto_reply_to);
          if(original.pairId===pair.id&&original.to===sender.id&&original.from===pair.codex&&input.auto_reply_text.includes(this.references.message(original).replaceAll('</cross-session-message>','&lt;/cross-session-message&gt;'))){replyTo=original.id;source='auto';}
        }catch(error){if(!(error instanceof BridgeError)||!['message_missing','ref_missing'].includes(error.code))throw error;}
      }
      const expanded=this.references.expand(sender,input.message);
      const accepted=this.store.accept(pair,sender,input.message,callId,replyTo,input.actor.via??(sender.sessionId!==input.actor.sessionId?input.actor.sessionId:undefined),source,input.reply_expected??false,input.agy_phase);
      this.turnEnds.sent(sender);const endpoint=this.store.endpoint(sender.id);if(endpoint)this.turnEndEvidence.sent(sender,endpoint);
      if(accepted.replyExpected&&sender.host==='agy'&&!accepted.via&&endpoint?.mode==='agy-tui'){
        const record:AgyAwaitReply={pairId:pair.id,kind:'message',id:accepted.id,at:accepted.createdAt};
        this.store.setSetting('agyAwaitReply:'+sender.id,record);
        if(accepted.agyPhase==='plan'||sender.orchestratorRole==='plan')this.store.setSetting('agyPlanAwait:'+sender.id,record);
      }
      this.references.snapshot(accepted,expanded);this.communicationTips.partnerSent(sender,accepted);return accepted;
    });
    const target=this.store.peer(m.to);
    if(target.host==='agy'&&!pair.paused&&this.enabled(target.id)&&this.hasAgyWaiter(target.id)){
      queueMicrotask(()=>void this.wakeAgyWaiter(target.id));
    }
    if(schedule){
      if(this.scheduling){this.wakeScheduledDelivery(m.to);this.wakeQueuedRecovery(m.to);}
      else queueMicrotask(()=>void this.pump());
    }
    return{message_id:m.id};
  }
  private runtimeEndpoint(peerId:string):Endpoint|undefined{return this.store.endpoint(peerId)??this.store.endpoints(peerId).sort((a,b)=>b.seenAt-a.seenAt)[0];}
  private async sendWithHealth(input:SendIntent,automaticSelection?:string,excluded=new Map<string,number>()):Promise<unknown>{
    if(!automaticSelection&&input.actor.host==='agy'){
      const routed=this.resolveAgyTarget(input.actor,input.partner_role,input.agy_phase);
      input={...input,actor:routed.actor,...(routed.phase?{agy_phase:routed.phase}:{}),...(routed.role?{partner_role:routed.role}:{})};
    }
    const authorize=()=>{if(automaticSelection&&!this.store.selections.automaticDraft(input.actor,automaticSelection,this.config))throw new BridgeError('selection_expired','原发送草稿已结束，未自动启动或重发。');};authorize();
    const invoking=this.partnerActor(input.actor);
    const targetRole:PartnerRole|undefined=invoking.host==='agy'?(invoking.orchestratorRole??(input.partner_role==='plan'||input.partner_role==='execute'?input.partner_role:undefined)):undefined;
    this.requireEnabled(invoking);const invokingPair=this.store.pairFor(invoking.id);if(invokingPair)this.requireEnabled(this.store.peer(invokingPair[otherHost(invoking.host)]));
    if(this.startupActive||invokingPair&&this.startupBlocked(invokingPair.codex)){
      const {sender,pair}=this.pairedSender(input.actor,undefined,true,targetRole),saved=this.acceptMessage(sender,pair,input,false);
      return this.pairSendResult(saved,input,{});
    }
    await this.syncPendingWindows(invokingPair?new Set([invokingPair.agy,invokingPair.codex]):undefined);
    if(!this.store.pairFor(invoking.id))refreshRestoreObservations(this.store,true);
    if(pairLoss(this.store,invoking))return this.store.selections.create(invoking,input.actor,this.config,input,'pair_lost');
    const held=this.windowRecovery.hold(input,this.config);if(held)return held;
    if(!this.store.pairFor(invoking.id))await this.selectionResolver.probeCandidates(invoking,excluded);
    const previouslyPaired=!!this.store.pairFor(invoking.id);
    if(!previouslyPaired&&!this.selectionResolver.pairingCandidates(invoking,excluded).length&&this.config.implicit!=='never'){
      try{await prepareOwnedLaunch(selectHostLaunch(otherHost(invoking.host),this.config,{home:this.home,cwd:invoking.cwd}));}
      catch(error){if(recoveryPrecondition(error))return this.store.selections.launchBlocked(invoking,input.actor,this.config,input,error,this.selectionResolver.currentExclusions(excluded));throw error;}
      if(this.store.pairFor(invoking.id))throw new BridgeError('session_changed','预检期间配对已改变，请重新查看当前搭档。');
    }
    let stagedPartner=false,automaticTarget:Peer|undefined;
    if(!previouslyPaired&&!this.store.pairFor(invoking.id)&&!this.selectionResolver.pairingCandidates(invoking,excluded).length&&this.config.implicit!=='never'){
      authorize();
      const key='implicitPartner:'+invoking.id,previous=this.store.setting<{peerId:string;sessionId:string}>(key),target=previous?.sessionId===invoking.sessionId?this.store.peer(previous.peerId):this.store.placeholder(otherHost(invoking.host),invoking.cwd,targetRole);
      this.store.setSetting(key,{peerId:target.id,sessionId:invoking.sessionId,callId:input.actor.callId});
      try{await this.memberLifecycle.prepare(target,{provisional:{peerId:invoking.id,sessionId:invoking.sessionId!,authorize}});}
      catch(error){if((error as BridgeError).code==='selection_expired')throw error;return this.store.selections.launchBlocked(invoking,input.actor,this.config,input,error,this.selectionResolver.currentExclusions(excluded));}
      authorize();const current=this.partnerActor(input.actor),pair=this.store.pairFor(current.id);
      if(current.sessionId!==invoking.sessionId||pair&&pair[otherHost(current.host)]!==target.id)throw new BridgeError('session_changed','后台就绪前发起窗口或搭档已变化，原消息未发送。');
      if(!pair&&this.selectionResolver.pairingCandidates(current,excluded).length){const choice=this.store.selections.create(current,input.actor,this.config,input) as {selection_id:string};return this.store.selections.refresh(input.actor,choice.selection_id,this.config,this.selectionResolver.currentExclusions(excluded));}
      if(!pair){if(automaticSelection)automaticTarget=target;else this.store.pair(current.host==='agy'?current.id:target.id,current.host==='codex'?current.id:target.id,false,targetRole);}
      if(!automaticSelection)this.store.setSetting(key,null);stagedPartner=true;
    }
    let saved:{message_id:string};
    try{saved=automaticSelection?this.store.selections.commitAutomatic(input.actor,automaticSelection,this.config,intent=>{
      if(automaticTarget){this.store.pair(invoking.host==='agy'?invoking.id:automaticTarget.id,invoking.host==='codex'?invoking.id:automaticTarget.id,false,targetRole);this.store.setSetting('implicitPartner:'+invoking.id,null);}
      return this.send(intent,false,excluded);
    }):this.send(input,false,excluded);}catch(error){if(error instanceof BridgeError&&['selection_required','bootstrap_required'].includes(error.code)){const view=this.store.selections.create(this.actor(input.actor),input.actor,this.config,input,error.code==='bootstrap_required'?error.code:undefined) as {selection_id:string};return excluded.size?this.store.selections.refresh(input.actor,view.selection_id,this.config,this.selectionResolver.currentExclusions(excluded)):view;}throw error;}
    return this.pairSendResult(saved,input,{stagedPartner,previouslyPaired});
  }
  private committedSendFallback(messageId:string,error:unknown){
    this.pumpFailed('send_result:pair',error);
    queueMicrotask(()=>void this.pump());
    return{message_id:messageId,persisted:true,status:'unverified',read_confirmed:false,
      message:'Message saved. Delivery status unavailable. Do not resend.'};
  }
  private async pairSendResult(saved:{message_id:string},input:SendIntent,options:{stagedPartner?:boolean;previouslyPaired?:boolean}){
    try{
      const result=await this.pairSendDetails(saved,input,options);
      this.store.faults.recovered('send_result:pair');
      return result;
    }catch(error){return this.committedSendFallback(saved.message_id,error);}
  }
  private async pairSendDetails(saved:{message_id:string},input:SendIntent,{stagedPartner=false,previouslyPaired=true}:{stagedPartner?:boolean;previouslyPaired?:boolean}){
    const message=this.store.message(saved.message_id),sender=this.store.peer(message.from),partner=this.store.peer(message.to),pair=this.store.pairById(message.pairId)!;
    if(this.startupActive||this.startupBlocked(pair.codex)){
      const observed=['contextObserved','responded'].includes(message.state);
      return{...saved,persisted:true,status:observed?'observed':'queued',delivery_state:message.state,read_confirmed:observed,
        route_recovery_pending:true,message:'saved; route recovery pending; not submitted or awakened by this request'};
    }
    const tip=this.runtimeHealth.communicationTip(sender,input.message,'partner',input.actor,message.id);
    if(hostingGate(this.store,partner)&&message.state==='accepted'){
      const hosting=this.hostingStatus(partner),record=hostingRecord(this.store,partner),choice=partner.owner==='user'&&!record?.released&&!record?.background?this.store.selections.hosting(sender,input.actor,this.config,message.id):undefined;
      return{...saved,persisted:true,delivery_state:message.state,read_confirmed:false,status:'held',holding_reason:hosting?.phase??'window_closed',hosting,...(tip?{tip}:{}),...(choice as object??{})};
    }
    const newPartner=stagedPartner||!previouslyPaired&&partner.owner==='nxbridge'&&!partner.sessionId;
    let availability:RuntimeAvailability;
    try{availability=await this.runtimeHealth.deliveryAvailability(sender,partner);}
    catch{availability={state:'unknown',reasons:['runtime availability check failed'],checked_at:Date.now()};}
    if(this.store.pairFor(sender.id)?.id===pair.id&&!this.store.pairFor(sender.id)?.paused)this.deliveryHealth.observe(pair,sender,partner,this.store.deliveryCounts(pair.id,sender.id),availability);
    const current=this.store.message(saved.message_id),health=this.runtimeHealth.peerHealth(partner),failed=health?.state==='failed'&&current.evidence?.includes('turn='+health.turnId+'，'),observed=['contextObserved','responded'].includes(current.state)&&!failed,paused=this.store.pairFor(sender.id)?.paused||['paused','needsHuman'].includes(this.store.peer(partner.id).state);
    const partnerEndpoint=this.store.endpoint(partner.id);if(partnerEndpoint?.daemon)await this.daemons.wakeReady(this.store.peer(partner.id),partnerEndpoint);
    const guidance=this.runtimeHealth.deliveryGuidance(this.store.peer(partner.id),observed?0:undefined),wait=guidance.delivery_wait;
    const status=observed?'observed':['unknown','refused','expired','held'].includes(current.state)?current.state:paused?'paused':availability.state==='blocked'?'blocked':availability.state==='unknown'?'unverified':availability.state==='starting'?'starting':wait?.state==='waiting_native_input'||wait?.state==='waiting_native_interaction'?wait.state:'queued';
    queueMicrotask(()=>void this.pump());
    const waitingContext=this.store.bindings.current(partner.id)?.transitioning===true||this.store.endpoint(partner.id)?.pendingContext===true;
    const permission=permissionGuidance(this.store.peer(pair.codex),this.store.peer(pair.agy),this.store.endpoint(pair.agy));
    return{...saved,persisted:true,status,delivery_state:current.state,read_confirmed:observed,...(pair.role?{partner_role:pair.role}:{}),...(current.agyPhase?{agy_phase:current.agyPhase}:{}),partner_runtime:availability,notes:this.runtimeHealth.incidentNotes([partner.id],sender.id),...(failed?{processing_failure:{turn_id:health.turnId,error:health.error??'native turn failed',notice:'消息已进入宿主历史，但该轮次失败，不能据此确认模型已处理；请检查原轮次，不要自动重发。'}}:{}),...(waitingContext?{waiting_context:true}:{}),...(newPartner?{notice:`no partner for this window -> started NEW ${partner.host}${pair.role?` (${pair.role})`:''} partner (no prior context; brief fully). expected an existing partner? tell user: agybridge pair`}:{}),
      ...(permission?{permission_guidance:permission}:{}),...(health?.nativeIssue&&health.nativeIssue.kind!=='tool_failed'?{native_issue:health.nativeIssue}:{}),...guidance,
      message:observed?'native context/reply evidence confirmed':status==='unknown'?'submission outcome unknown; may have arrived; NEVER automatically replayed':wait?wait.message:partner.host==='codex'&&this.store.peer(partner.id).state==='paused'?"held: user interrupted codex window; delivers on user's next prompt there. tell user only if waiting matters":['refused','expired','held'].includes(status)?`saved; native delivery ${status}; not confirmed read`:paused?'saved; delivery paused or awaiting human':waitingContext?'accepted; partner context changing; msgs held until next verified native context':status==='blocked'?'saved; delivery blocked; not confirmed read; built-in monitor will report recovery':status==='unverified'?'saved; runtime availability unverified; not confirmed read':status==='starting'?'saved; partner startup pending; not submitted to native runtime yet':'handed to agybridge; it delivers + reports problems itself (routine, not user news)',...(tip?{tip}:{})};
  }
  private async syncPendingWindows(peerIds?:ReadonlySet<string>):Promise<void>{
    if(!peerIds)await this.pumpStage('daemon_sync',()=>this.daemons.sync());
    const peers=peerIds?[...peerIds].map(id=>this.store.peer(id)):this.store.peers();
    await Promise.allSettled(peers.map(peer=>this.pumpStage('paused_window:'+peer.id,async()=>{
      if(peer.state!=='paused'||!this.enabled(peer.id)||this.memberLifecycle.isRestarting(peer.id))return;
      const endpoint=this.store.endpoint(peer.id);if(!endpoint||endpoint.daemon||endpoint.pendingContext)return;
      const value=await this.runtimeHealth.probeRuntime(peer,true);
      if((value.nativeState==='dead'||!value.nativeState&&value.state==='blocked')&&!this.memberLifecycle.isRestarting(peer.id)&&this.store.peer(peer.id).state==='paused'&&this.store.endpoint(peer.id)?.epoch===endpoint.epoch){this.store.deactivate(peer.id,endpoint.epoch);this.store.updatePeer(peer.id,{state:'offline'});}
    })));
    const endpoints=this.store.endpoints().filter(e=>(!peerIds||peerIds.has(e.peerId))&&this.enabled(e.peerId)&&e.active&&e.pendingContext&&e.pid&&e.procStart);
    if(!endpoints.length)return;
    const states=await probeProcesses(endpoints.map(e=>({pid:e.pid!,procStart:e.procStart!})));
    for(let i=0;i<states.length;i++)if(states[i]==='dead')await this.pumpStage('pending_window:'+endpoints[i]!.peerId,()=>{
      const endpoint=endpoints[i]!,peer=this.store.getPeer(endpoint.peerId);
      if(!peer||!this.store.endpoint(peer.id)?.pendingContext)return;
      this.store.deactivate(peer.id,endpoint.epoch);this.store.updatePeer(peer.id,{state:'offline'});
      const record=this.store.setting<{peerId:string;proposedSessionId?:string}>('pendingCodex:'+windowKey({host:'codex',pid:endpoint.pid!,procStart:endpoint.procStart!,configHome:endpoint.configHome!}));
      const pair=this.store.pairFor(peer.id);
      if(pair&&record&&!record.proposedSessionId){for(const m of this.store.pending(peer.id))this.store.transition(m.id,'held','未开始对话的窗口已退出，原配对已解除，消息保留。');this.store.unpair(pair.id,{reason:'window_exit',actor:'native window monitor'});}else if(pair&&peer.sessionId)closeHostedWindow(this.store,peer,endpoint.epoch);
    });
  }
  private async monitorSession(raw:unknown):Promise<unknown>{
    const p=z.object({actor:actorSchema,context_key:text.optional(),admit:z.boolean().optional(),notice_id:text.optional(),ready_boundary:z.boolean().optional()}).strict().parse(raw),sender=this.actor(p.actor),pair=this.store.pairFor(sender.id);
    if(sender.sessionId===p.actor.sessionId&&(sender.host!=='codex'||p.context_key&&this.store.setting('hookContext:'+p.context_key)===sender.sessionId)){const changed=changeNotices(this.store,sender,{admit:p.admit,noticeId:p.notice_id});if(changed.length)return{notices:changed};}
    const loss=pairLoss(this.store,sender);
    if(loss&&sender.sessionId===p.actor.sessionId){
      if(sender.host==='codex'&&(!p.context_key||this.store.setting('hookContext:'+p.context_key)!==sender.sessionId))return{notices:[]};
      return this.store.transaction(()=>({notices:lossNotices(this.store,sender,loss,{admit:p.admit,noticeId:p.notice_id})}));
    }
    if(sender.sessionId!==p.actor.sessionId||!pair||pair[sender.host]!==sender.id||pair.paused)return{notices:[]};
    if(sender.host==='codex'&&(!p.context_key||this.store.setting('hookContext:'+p.context_key)!==sender.sessionId))return{notices:[]};
    const requestedNotice=p.notice_id?this.deliveryHealth.get(pair.id,sender.id,p.notice_id):undefined;
    if(p.admit!==false&&requestedNotice?.readyOnly&&!p.ready_boundary)return{notices:[],deferred:true};
    const scope=this.runtimeHealth.noticeScope(pair,sender),offered=await this.runtimeHealth.prepareNotices(p.actor,p.notice_id?[p.notice_id]:undefined,false);
    if(p.admit!==false&&p.ready_boundary&&sender.host==='agy')await this.turnEnds.scan(this.store.peer(pair.codex));
    return this.store.transaction(()=>{
      const current=this.actor(p.actor),currentPair=this.store.pairFor(current.id);
      if(!currentPair||currentPair.id!==pair.id||currentPair.paused||this.runtimeHealth.noticeScope(currentPair,current)!==scope)return{notices:[]};
      if(p.admit!==false&&p.ready_boundary)this.turnEnds.refresh(currentPair);
      if(p.admit!==false&&requestedNotice?.readyOnly&&!this.turnEnds.ready(currentPair,true))return{notices:[],deferred:true};
      const notices=p.admit===false?offered:this.runtimeHealth.admitNotices(currentPair,current,offered,scope,false,p.ready_boundary===true);
      const rotations:RuntimeNotice[]=this.store.contextNotices(sender.id).map(rotation=>({id:rotation.id,message:contextNotice(rotation,this.store.peer(rotation.peerId)),state:'pending',source:'context_rotation',wake:false}));
      const selected=[...rotations.filter(n=>(!p.notice_id||n.id===p.notice_id)&&(p.admit===false||this.store.admitContextNotice(sender.id,n.id))),...notices];
      const recovery=this.runtimeHealth.outageRecovery(sender,p.admit!==false,p.notice_id);if(recovery)selected.push(recovery);
      return{notices:p.admit===false?selected.filter(n=>!n.readyOnly||this.turnEnds.ready(currentPair)).map(noticeSignal):selected};
    });
  }
  private async register(input:RegisterInput,options:{managedCodexChecked?:boolean}={}):Promise<Peer & {binding?:Actor['binding']}>{
    const disabled=this.disabledRegistration(input);if(disabled)return disabled;
    if(input.host==='codex')for(const managed of this.store.peers().filter(peer=>peer.owner==='nxbridge'&&peer.host===input.host&&peer.sessionId===input.sessionId))
      this.store.faults.sync('register_codex_launch_proof:'+managed.id,()=>{
        const records=managedRuntimes(this.home),bound=boundCodexRuntime(managed,this.store.endpoints(managed.id),records);
        const unresolved=records.filter(({value})=>value.peerId===managed.id&&!value.nativeExited);
        const runtime=bound?.keeper??(unresolved.length===1?unresolved[0]?.value:undefined);
        if(runtime)commitCodexLaunchProof(this.store,managed,runtime);
      });
    const peer=await this.takeovers.registration(input)??await this.windowRecovery.register(input,options),binding=this.store.bindings.current(peer.id)??(input.endpoint.daemon?peer.rootBinding:undefined);
    const activeEndpoint=this.store.endpoint(peer.id);
    if(activeEndpoint)this.deletedSessions.observe(peer,activeEndpoint);
    if(this.store.setting('legacyTakeoverNeedsUser:'+peer.id))this.store.setSetting('legacyTakeoverNeedsUser:'+peer.id,null);
    const lease=this.takeovers.get(peer.id);if(lease?.adopted)await this.memberLifecycle.returnTakeover(peer.id,lease.id);
    this.store.selections.resumeHeld(peer.id,intent=>this.send(intent,false));
    const endpoint=this.store.endpoint(peer.id),evidence=endpoint?.codexPermission??endpoint?.daemon;if(evidence)this.store.updatePeer(peer.id,{permission:daemonPermission(evidence)});
    this.pairAnomalies.integration(peer,{});
    this.wakeScheduledDelivery(peer.id);
    return{...this.store.peer(peer.id),...(binding?{binding:{key:binding.key,epoch:binding.epoch}}:{})};
  }
  private integrationIssues(ids:readonly string[],includeMessage=false,global=false){
    const configs=this.codexHooks.configIssues(global?undefined:ids),runtimes=this.codexHooks.runtimeIssues(ids);
    const issues=this.store.faults.map('status_integration',[...ids],id=>id,peerId=>this.runtimeHealth.integrationIssues(peerId,includeMessage)).flat().filter(issue=>{
      if(issue.code==='hooks_refresh_pending')return false;
      if(issue.code==='hooks_restart_required'&&'owner'in issue&&issue.owner==='user'&&configs.some(config=>config.code==='hooks_restart_required'&&config.user_windows.some(window=>window.peer_id===issue.peerId&&window.certainty==='confirmed')))return false;
      if(issue.code!=='hooks_trust_required')return true;
      const peer=this.store.peer(issue.peerId),configHome=this.runtimeEndpoint(peer.id)?.configHome??this.config.codexHome;
      return !configHome||!configs.some(config=>config.code==='hooks_trust_required'&&sameDirectory(config.config_home,configHome));
    });
    return[...issues,...configs,...runtimes];
  }
  private deferOutdatedServiceNotice():boolean{
    return this.handoffInProgress()||this.observeStartupReservationNotice();
  }
  codexHookAutoRefresh():boolean{return process.platform!=='win32'||this.runtime?.windowsIndependent===true;}
  private duplicateRuntimeStatus(ids:string[]){
    const records=managedRuntimes(this.home),endpoints=this.store.endpoints();
    return ids.flatMap(id=>{
      const pending=records.filter(({value})=>value.peerId===id&&!value.nativeExited);
      if(pending.length<2)return[];
      const peer=this.store.peer(id),bound=boundCodexRuntime(peer,endpoints,records);
      return[{member_id:id,retained_runtime_id:bound?.keeper.id??null,others:pending.filter(({value})=>value.id!==bound?.keeper.id).map(({value})=>({runtime_id:value.id,state:value.state,
        ...(!supportsDuplicateCodexStop(value)||bound&&!supportsDuplicateCodexKeeper(bound.keeper)?{retirement_hold:'runtime_duplicate_endpoint_unverified'}:{})}))}];
    });
  }
  status(actor?:Actor,options?:{partnerRole?:PartnerRoleSelector;phase?:OrchestratorPhase}):unknown{return redactDiagnosticView(this.statusSnapshot(actor,options));}
  private statusSnapshot(actor?:Actor,options?:{partnerRole?:PartnerRoleSelector;phase?:OrchestratorPhase}):unknown {
    for(const pair of this.store.pairs())this.store.faults.sync('subagent_hold:'+pair.codex,()=>this.refreshSubagentHold(this.store.peer(pair.codex)));
    const retirements=Object.entries(this.memberLifecycle.retirements()).map(([peerId,value])=>({peerId,...value,exhausted:value.attempts>=3||value.nextAt===Number.MAX_SAFE_INTEGER,action:'agybridge retire --member '+peerId}));
    const observer=actor?this.actor(actor):undefined;
    const observerRoot=observer?.host==='agy'?this.store.peer(this.store.agyRootId(observer.id)):observer;
    const observerSlotPeers=observerRoot?.host==='agy'?this.store.slotPeers(observerRoot.id):[];
    const observerPlanSlot=observerSlotPeers.find(s=>s.orchestratorRole==='plan');
    const explicitRole=options?.partnerRole==='plan'||options?.partnerRole==='execute'?options.partnerRole:undefined;
    const familyPeers=observerRoot?.host==='agy'?this.store.agyFamilyPeers(observerRoot.id):observer?[observer]:[];
    const scopeMembers=observerRoot?.host==='agy'&&explicitRole
      ?(explicitRole==='plan'?(observerPlanSlot?[observerPlanSlot]:[]):[observerRoot])
      :familyPeers;
    const scopeIds=observer
      ?[...new Set(scopeMembers.flatMap(m=>{const sp=this.store.pairFor(m.id);return sp?[sp.agy,sp.codex]:[m.id];}))]
      :this.store.peers().map(peer=>peer.id);
    if(observerRoot&&!scopeIds.includes(observerRoot.id))scopeIds.unshift(observerRoot.id);
    const ids=scopeIds.filter(id=>this.enabled(id));
    const outgoing=observer?(observer.host==='agy'?scopeMembers.map(member=>this.runtimeHealth.staleDeliveryNote(member)).find(Boolean):this.runtimeHealth.staleDeliveryNote(observer)):undefined;
    const capability={identityIssues:this.store.faults.map('status_identity',ids,id=>id,peerId=>{const issue=this.store.setting('codexIdentity:'+peerId);return issue?[{peerId,...issue as object}]:[];}).flat(),pluginCaches:installedCacheStatus(this.home),processProbes:processProbeStatus(),processAncestry:processAncestryStatus(),...(this.resources?{resources:this.resources.snapshot()}:{}),integrationIssues:this.integrationIssues(ids,true,!observer)};
    this.store.faults.sync('status_runtime_duplicates',()=>{const rows=this.duplicateRuntimeStatus(ids);if(rows.length)Object.assign(capability,{runtime_duplicates:rows});});
    const notes=this.runtimeHealth.incidentNotes(ids,observerRoot?.id);
    Object.assign(capability,{retirements:actor?retirements.filter(value=>ids.includes(value.peerId)):retirements,incidents:this.runtimeHealth.incidentViews(ids),notes:outgoing?[outgoing,...notes]:notes,rpc:this.adapters.codex.rpcMetrics?.(),degraded:this.store.faults.status().filter(value=>value.degraded).map(value=>actor?{stage:value.stage.split(':')[0],count:value.count,retryAt:value.retryAt}:value),outageLedger:brokerOutageDiagnostic(this.home)});
    Object.assign(capability,{codexHookAutoRefresh:this.codexHookAutoRefresh(),startupRoutes:[...this.startupRoutes.status(ids),...this.turnEnds.startupStatus(ids)],hookTimings:ids.flatMap(id=>{const timing=this.pairAnomalies.hookTimings(this.store.peer(id));return timing?[timing]:[];})});
    if(!observer)Object.assign(capability,{managedRecovery:this.store.faults.map('status_recovery',ids,id=>id,id=>{
      const peer=this.store.peer(id),value=this.managedRecovery.get(id);
      return value&&value.sessionId===peer.sessionId&&value.state!=='closed'?[{peer_id:id,state:value.state,precondition:value.preconditionCode,attempts:value.attempts.length,since:value.openedAt}]:[];
    }).flat()});
    const frozen=frozenProfileStatus(this.home,this.config),profileWarnings=[...this.config.profileWarnings??[],...frozen.warnings,...this.profiles.warnings()];Object.assign(capability,{configurationReload:this.configurationReload.status,frozen_profiles:frozen.profiles,...(profileWarnings.length?{profile_warnings:profileWarnings}:{})});
    const artifactPaths=(p:Peer,endpoint:Endpoint|undefined)=>{
      if(p.host!=='agy')return {};
      const directory=endpoint?.nativeSession?.artifactsDir||(p.sessionId&&agyArtifactsDir(endpoint?.configHome??this.config.agyHome??agyHome(),p.sessionId));
      return directory?{artifacts_dir:directory,scratch_dir:path.join(directory,'scratch')}:{};
    };
    const describePeer=(p:Peer)=>{
      const binding=this.store.bindings.current(p.id),endpoint=this.store.endpoint(p.id),health=this.runtimeHealth.peerHealth(p),budget=endpoint?this.providerRetries.get(endpoint.address):undefined;
      return{...p,...artifactPaths(p,endpoint),permission_facts:permissionFacts(p,endpoint),...(this.isForegroundOpen(p)?{in_foreground:true}:{}),...this.runtimeHealth.deliveryGuidance(p),...(this.memberLifecycle.recoveryStatus(p)?{recovery:this.memberLifecycle.recoveryStatus(p)}:{}),...(health?.nativeIssue?{native_issue:health.nativeIssue}:{}),...(p.host==='codex'?{nativeHistory:this.store.setting('codexHistoryCompatibility:'+p.id),directDelivery:this.codexDirect.status(p.id)}:{}),...(p.host==='agy'?{waiterActive:this.hasAgyWaiter(p.id)}:{}),...(binding?{context:{sessionId:binding.sessionId,epoch:binding.epoch,transitioning:binding.transitioning,lineage:this.store.bindings.lineage(p.id)}}:{}),...(health?{health}:{}),...(budget?{retryBudget:budget}:{})};
    };
    const withHealth=(peer:Peer)=>{
      let result:unknown={...peer,diagnosticUnavailable:true};
      this.store.faults.sync('status:'+peer.id,()=>{
        const children=this.subagentCompletions.status(peer),completion=this.turnEnds.status(peer),transport=this.memberLifecycle.transportStatus(peer),permission_change=this.takeoverPermissions.view(peer);
        const status_text=permission_change&&takeoverPermissionStatus(permission_change,{host:peer.host,member_id:peer.id});
        result={...describePeer(peer),partner_profile:{...this.profiles.view(peer),...(permission_change?{permission_change:{...permission_change,...(status_text?{status_text}:{})}}:{})},...(transport?{transport_migration:transport}:{}),...(children?{childCompletions:{...children,hold:this.pairAnomalies.evidence(peer).subagentHold??null}}:{}),completion_guard:completion};
      });return result;
    };
    if(!actor){const pairs=this.store.pairs().map(pair=>({...pair,pending:this.store.pairPendingCount(pair.id)}));return{pairs,...(pairs.length<=1?{pair:pairs[0]??null}:{}),peers:this.store.peers().map(withHealth),lostPairs:this.store.faults.map('status_loss',this.store.peers(),peer=>peer.id,peer=>{const loss=pairLossView(this.store,peer,this.config);return loss?[{...loss,member_id:peer.id,member_name:peer.name}]:[];}).flat(),bindings:this.store.bindings.all(),endpoints:this.store.endpoints(),messages:this.store.messages(100),questions:this.store.questions(),degraded:this.store.faults.status(),communicationTips:this.store.faults.map('status_tips',this.store.peers(),peer=>peer.id,p=>{const stats=this.communicationTips.summary(p.id);return stats?[{peerId:p.id,host:p.host,...stats}]:[];}).flat(),capabilities:{compatibilityWake:this.config.compatibilityWake,hookObserved:this.store.setting('lastHook')??null,...capability}};}
    const basePeer=observer!;
    if(basePeer.host==='agy'){
      const root=observerRoot!;
      const orch=this.agyOrchestrator(root.id);
      const orchestratorVisible=Boolean(orch?.active||observerSlotPeers.length>0||options?.partnerRole||options?.phase||isOrchestratorModel(root.model));
      const effectivePhase:OrchestratorPhase|undefined=options?.phase??(orch?.active?orch.phase:this.store.endpoint(root.id)?.nativePermission?.mode==='plan'?'plan':undefined);
      const describeSlot=(slotPeer:Peer|undefined,slotRole:PartnerRole)=>{
        const sp=slotPeer?this.store.pairFor(slotPeer.id):undefined;
        if(!sp||!slotPeer)return{paired:false,pending:0};
        const codexPeer=this.store.peer(sp.codex);
        const codexSandbox=codexPeer.orchestratorRole==='plan'&&(this.config.partnerProfiles?.codexPlan?.sandbox??'read-only')==='read-only'?'read-only':'host-default';
        return{
          paired:true,
          pair_id:sp.id,
          paused:sp.paused,
          pending:this.store.pendingCount(slotPeer.id),
          partner:{
            member_id:codexPeer.id,
            name:codexPeer.name,
            state:codexPeer.state,
            ...(codexPeer.model?{model:codexPeer.model}:{}),
            ...(codexPeer.effort!==undefined?{effort:codexPeer.effort}:{}),
            ...(slotRole==='plan'?{sandbox:codexSandbox}:{}),
          },
        };
      };
      const orchestratorInfo=orchestratorVisible?{
        mode:this.config.orchestratorMode,
        ...(effectivePhase?{phase:effectivePhase}:{}),
        slots:this.config.orchestratorMode==='dual'
          ?{plan:describeSlot(observerPlanSlot,'plan'),execute:describeSlot(root,'execute')}
          :{shared:describeSlot(root,'execute')},
      }:undefined;
      const wantRole:PartnerRole=this.config.orchestratorMode==='single'
        ?'execute'
        :options?.partnerRole==='plan'?'plan'
        :options?.partnerRole==='execute'?'execute'
        :options?.phase?options.phase
        :orch?.active?orch.phase
        :(observerPlanSlot&&!this.store.pairFor(root.id)&&this.store.pairFor(observerPlanSlot.id)?'plan':'execute');
      const viewPeer:Peer|undefined=this.config.orchestratorMode==='single'||wantRole==='execute'?root:observerPlanSlot;
      const pair=viewPeer?this.store.pairFor(viewPeer.id):undefined;
      const pending=(!options?.partnerRole||options.partnerRole==='auto')?this.totalAgyPendingCount(root):(viewPeer?this.store.pendingCount(viewPeer.id):0);
      const questionMembers=(!options?.partnerRole||options.partnerRole==='auto')?familyPeers:(viewPeer?[viewPeer]:[]);
      const questionPairs=new Map<string,Peer>();
      for(const member of questionMembers){const mp=this.store.pairFor(member.id);if(mp)questionPairs.set(mp.id,member);}
      const questions=this.store.questions().filter(q=>questionPairs.has(q.pairId)&&['pending','awaiting_user','needs_user'].includes(q.status)).map(q=>this.questions.view(questionPairs.get(q.pairId)!,q.id));
      if(!viewPeer||!pair||pair.agy!==viewPeer.id){
        const loss=pairLossView(this.store,viewPeer??root,this.config);
        return{paired:false,self:{...root,...artifactPaths(root,this.store.endpoint(root.id))},routing_profile:summarizeRoutingProfile(this.resolveRouting(viewPeer??root,pair)),...(orchestratorInfo?{orchestrator:orchestratorInfo}:{}),...(pending?{pending}:{}),...(questions.length?{questions}:{}),...capability,...(loss?{pair_lost:loss}:{notice:'需要协作时可直接发信；已有窗口必须由人明确选择，没有候选时才按配置新建后台搭档。'}),...(this.windowRecovery.status(root.id)?{window_recovery:this.windowRecovery.status(root.id)}:{}),communicationTips:this.communicationTips.summary(root.id)};
      }
      const partner=this.store.peer(pair.codex);
      const permission=permissionGuidance(partner,viewPeer,this.store.endpoint(root.id));
      const stuck=this.store.setting<{pairId:string;incidentId:string;line:string}>('codexRecycleUserLine:'+viewPeer.id);
      return{paired:true,pair_id:pair.id,...(pair.role?{partner_role:pair.role}:{}),...(orchestratorInfo?{orchestrator:orchestratorInfo}:{}),routing_profile:summarizeRoutingProfile(this.resolveRouting(viewPeer,pair)),paused:pair.paused,self:withHealth(root),partner:withHealth(partner),...(permission?{permission_guidance:permission}:{}),delivery_admission:this.runtimeHealth.deliveryAdmission(viewPeer,pair),waiting_context:(this.store.bindings.current(partner.id)?.transitioning===true||this.store.endpoint(partner.id)?.pendingContext===true)&&this.store.pendingCount(partner.id)>0,...capability,communicationTips:this.communicationTips.summary(root.id),receive_mode:this.store.endpoint(root.id)?.mode??'unavailable',pending,questions,
        ...(stuck?.pairId===pair.id?{stuck_session_result:{id:stuck.incidentId,line:stuck.line}}:{})};
    }
    const peer=basePeer,pair=this.store.pairFor(peer.id);
    if(!pair||pair[peer.host]!==peer.id){const loss=pairLossView(this.store,peer,this.config);return{paired:false,self:{...peer,...artifactPaths(peer,this.store.endpoint(peer.id))},routing_profile:summarizeRoutingProfile(this.resolveRouting(peer,pair)),...capability,...(loss?{pair_lost:loss}:{notice:'需要协作时可直接发信；已有窗口必须由人明确选择，没有候选时才按配置新建后台搭档。'}),...(this.windowRecovery.status(peer.id)?{window_recovery:this.windowRecovery.status(peer.id)}:{}),communicationTips:this.communicationTips.summary(peer.id)};}
    const partner=this.store.peer(pair[otherHost(peer.host)]);
    const permission=permissionGuidance(this.store.peer(pair.codex),this.store.peer(pair.agy),this.store.endpoint(pair.agy));
    const stuck=this.store.setting<{pairId:string;incidentId:string;line:string}>('codexRecycleUserLine:'+peer.id);
    return{paired:true,pair_id:pair.id,...(pair.role?{partner_role:pair.role}:{}),routing_profile:summarizeRoutingProfile(this.resolveRouting(peer,pair)),paused:pair.paused,self:withHealth(peer),partner:withHealth(partner),...(permission?{permission_guidance:permission}:{}),delivery_admission:this.runtimeHealth.deliveryAdmission(peer,pair),waiting_context:(this.store.bindings.current(partner.id)?.transitioning===true||this.store.endpoint(partner.id)?.pendingContext===true)&&this.store.pendingCount(partner.id)>0,...capability,communicationTips:this.communicationTips.summary(peer.id),receive_mode:this.store.endpoint(peer.id)?.mode??'unavailable',pending:this.store.pendingCount(peer.id),questions:this.store.questions().filter(q=>q.pairId===pair.id&&['pending','awaiting_user','needs_user'].includes(q.status)).map(q=>this.questions.view(peer,q.id)),
      ...(stuck?.pairId===pair.id?{stuck_session_result:{id:stuck.incidentId,line:stuck.line}}:{})};
  }
  receive(actor:Actor,partnerRole?:PartnerRoleSelector):unknown {
    const basePeer=this.partnerActor(actor);
    if(!this.enabled(basePeer.id))return{...this.offResult(basePeer),messages:[]};
    if(basePeer.host==='agy'){
      const root=this.store.peer(this.store.agyRootId(basePeer.id));
      const rootEndpoint=this.store.endpoint(root.id);
      if(rootEndpoint?.mode==='agy-tui'){
        const targets=this.store.agyFamilyPeers(root.id).filter(member=>{
          if(!partnerRole||partnerRole==='auto')return true;
          return partnerRole==='plan'?member.orchestratorRole==='plan':!member.slotOf;
        });
        const pairs=targets.map(member=>({member,pair:this.store.pairFor(member.id)})).filter((item):item is {member:Peer;pair:Pair}=>!!item.pair&&item.pair.agy===item.member.id);
        if(!pairs.length)throw new BridgeError('unpaired','当前窗口不是已配对成员。');
        const disabled=pairs.find(({pair})=>!this.enabled(pair.agy)||!this.enabled(pair.codex));
        if(disabled&&pairs.every(({pair})=>!this.enabled(pair.agy)||!this.enabled(pair.codex))){
          return{...this.offResult(this.store.peer(!this.enabled(disabled.pair.agy)?disabled.pair.agy:disabled.pair.codex)),messages:[]};
        }
        if(this.takeoverPermissions.holdsDelivery(root.id))return{messages:[],status:'held',reason:'permission_restore_unverified'};
        if(hostingGate(this.store,root))return{messages:[],status:'held',hosting:this.hostingStatus(root)};
        if(this.profiles.blocks(root))return{messages:[],status:'held',partner_profile:this.profiles.view(root)};
        if(pairs.every(({pair})=>pair.paused)||root.state==='paused'||root.state==='needsHuman')return{messages:[],status:'paused'};
        const activation=this.memberLifecycle.deliveryActivationHold(root.id);if(activation)return{messages:[],status:'held',reason:activation};
        const key=`receive:${root.id}:${partnerRole??'auto'}:${actor.binding?.epoch??actor.sessionId}:${actor.callId}`,cached=this.store.setting<{messages:Record<string,unknown>[];status:string}>(key);
        if(cached)return cached;
        const messages=this.drainAgyTuiFamilyMessages(root,'AGY MCP receive_messages 返回结果进入上下文',partnerRole);
        const response={messages,status:'received'};
        this.store.setSetting(key,response);
        return response;
      }
    }
    const peer=basePeer,pair=this.store.pairFor(peer.id);
    if(!pair||pair[peer.host]!==peer.id)throw new BridgeError('unpaired','当前窗口不是已配对成员。');
    if(!this.enabled(pair.agy)||!this.enabled(pair.codex))return{...this.offResult(this.store.peer(!this.enabled(pair.agy)?pair.agy:pair.codex)),messages:[]};
    if(this.takeoverPermissions.holdsDelivery(peer.id))return{messages:[],status:'held',reason:'permission_restore_unverified'};
    if(hostingGate(this.store,peer))return{messages:[],status:'held',hosting:this.hostingStatus(peer)};
    if(this.profiles.blocks(peer))return{messages:[],status:'held',partner_profile:this.profiles.view(peer)};
    if(pair.paused||peer.state==='paused'||peer.state==='needsHuman')return{messages:[],status:'paused'};
    const activation=this.memberLifecycle.deliveryActivationHold(peer.id);if(activation)return{messages:[],status:'held',reason:activation};
    const endpoint=this.store.endpoint(peer.id);
    if(endpoint?.mode!=='embedded'&&!(peer.host==='codex'&&endpoint?.mode==='app-server'))return{status:'automatic'};
    const key=`receive:${peer.id}:${actor.binding?.epoch??actor.sessionId}:${actor.callId}`,cached=this.store.setting<{messages:{message:string}[];status:string}>(key);
    const result=cached??this.store.transaction(()=>{
      const selected=this.store.pending(peer.id),messages=[];
      let bytes=Buffer.byteLength(JSON.stringify({messages:[],status:'received'}));
      for(const m of selected){
        const body=this.deliveryBody(m);if(body===undefined)continue;
        const message={message_id:m.id,from:modelPeerName(this.store.peer(m.from)),message:body,...(m.replyExpected?{reply_expected:true}:{}),...(m.inReplyTo?{in_reply_to:m.inReplyTo}:{}),...(m.via?{via:m.via}:{}),...(peer.host==='codex'?codexPhaseFields(m):{})};
        const size=Buffer.byteLength(JSON.stringify(message))+(messages.length?1:0);
        if(messages.length&&bytes+size>RECEIVE_BATCH_BYTES)break;
        if(!this.store.claim(m.id))continue;
        messages.push(message);bytes+=size;this.store.transition(m.id,'unknown','取件结果已生成，等待宿主工具完成证据');
        if(messages.length===20)break;
      }
      const response={messages,status:'received'};this.store.setSetting(key,response);return response;
    });
    return{...result,messages:result.messages.map(m=>({...m,...fileHintFields(m.message,peer.cwd)}))};
  }
  private deliveryBody(message:Message):string|undefined{
    try{return this.references.message(message);}
    catch(error){
      if(!(error instanceof BridgeError)||error.code!=='ref_missing')throw error;
      this.store.transition(message.id,'expired',undefined,describeError(error));return undefined;
    }
  }
  private async checkCodexIdentities():Promise<void>{
    await this.restoreOwnedCodexRoutes();
    await Promise.allSettled(this.store.pairs().filter(pair=>!pair.paused).map(pair=>this.pumpStage('codex_identity:'+pair.codex,async()=>{
      const peer=this.store.peer(pair.codex),endpoint=this.store.endpoint(peer.id);
      if(this.startupBlocked(peer.id))return;
      if(!this.enabled(peer.id)||!peer.sessionId||!endpoint||endpoint.mode!=='app-server'||endpoint.daemon||this.memberLifecycle.isRetiring(peer.id)||this.memberLifecycle.isRestarting(peer.id)||['paused','needsHuman'].includes(peer.state)||this.memberLifecycle.retryPending(peer.id))return;
      const conflict=this.identityConflicts.get(peer.id),runtime=conflict?runtimeFor(this.home,{endpoint:endpoint.address})?.value:undefined;
      if(conflict&&runtime?.pid===conflict.pid&&runtime.procStart===conflict.procStart&&endpoint.address===conflict.endpoint){await this.migrateCodexIdentity(peer,endpoint,conflict.error);return;}
      this.identityConflicts.delete(peer.id);
      try{await this.adapters.codex.connect(endpoint.address);if(this.store.setting('codexIdentity:'+peer.id))this.store.setSetting('codexIdentity:'+peer.id,null);}
      catch(error){if(isCodexIdentityError(error))await this.migrateCodexIdentity(peer,endpoint,error);}
    })));
  }
  private async verifyCodexRestartHistory(peer:Peer,thread:CodexThread,guard:()=>void):Promise<Set<string>>{
    const verified=new Set<string>(),repairKey='codexHistoryRepair:'+peer.id;
    const finish=()=>{if(this.store.setting(repairKey))this.store.setSetting(repairKey,null);return verified;};
    if(!this.store.restartUnsettled(peer.id))return finish();
    const attempts=this.codexDirect.status(peer.id)?.attempts??[],cursor=attempts.flatMap(attempt=>attempt.historyCursor?[attempt.historyCursor]:[]).sort((a,b)=>a.offset-b.offset)[0];
    const scan=this.store.setting<{sessionId:string;path:string;checkpoint:HistoryCheckpoint}>(repairKey);
    let resume=scan?.sessionId===peer.sessionId&&scan.path===thread.path?scan.checkpoint:undefined;
    let history:Awaited<ReturnType<typeof readCodexHistory>>;
    const unsettled=()=>history?.pending
      ?new RuntimeRecoveryHold('history_read_unverified','原会话记录暂时无法完整读取，原进程和消息已保留，稍后重新核验。')
      :new BridgeError('delivery_unsettled','旧投递缺少完整持久历史核验，未停止原运行时；未知消息保持原状，不会自动重发。');
    const readHistory=async()=>{guard();const value=await readCodexHistory(thread.path,peer.sessionId!,cursor?{cursor}:{checkpoint:true,resume});guard();return value;};
    let recoveryDeadline:number|undefined;
    do{
      if(recoveryDeadline!==undefined&&performance.now()>=recoveryDeadline)throw unsettled();
      history=await readHistory();
      if(history.pending&&!history.bytesRead){
        recoveryDeadline??=performance.now()+250;
        if(performance.now()<recoveryDeadline)history=await settleFileRead(readHistory,value=>value.pending===true&&!value.bytesRead,recoveryDeadline);
      }
      if(!cursor)this.store.setSetting(repairKey,history.checkpoint?{sessionId:peer.sessionId,path:thread.path,checkpoint:history.checkpoint}:null);
      if(history.status!=='supported'||!history.complete&&!history.bytesRead)throw unsettled();
      if(!history.complete){resume=history.checkpoint;await delay(0);}
    }while(!history.complete);
    const receipts=[...history.receipts,...(thread.turns??[]).flatMap(turn=>(turn.items??[]).flatMap((item:any)=>codexContextReceipts(item,turn.id)))];
    for(const receipt of receipts)this.observeCodexContext(peer,receipt,'重启前只读历史');
    for(const message of this.store.reconcilable(peer.id))if((!cursor||attempts.some(attempt=>attempt.id===message.id&&attempt.historyCursor))&&!receipts.some(receipt=>receipt.messageId===message.id))verified.add(message.id);
    return verified;
  }
  private async migrateCodexIdentity(peer:Peer,endpoint:Endpoint,error:BridgeError):Promise<void>{
    this.requireEnabled(peer);
    const key='codexIdentity:'+peer.id,pair=this.store.pairFor(peer.id);
    const hold=(reason:string)=>{const value=redactDiagnosticView({code:error.code,sessionId:peer.sessionId,endpoint:endpoint.address,message:'投递已暂停：'+reason});if(JSON.stringify(this.store.setting(key))!==JSON.stringify(value))this.store.setSetting(key,value);};
    if(!this.store.setting(key))hold(error.message);this.memberLifecycle.delayRetry(peer.id,30000);
    if(error.code!=='codex_identity_conflict'||peer.owner!=='nxbridge'||!localCodexEndpoint(this.home,endpoint.address)||endpoint.daemon)throw error;
    const runtime=runtimeFor(this.home,{endpoint:endpoint.address})?.value;
    if(!runtime||runtime.peerId!==peer.id){hold('无法证明此端点是当前成员的专用后台；请在原生宿主中完成重载。');throw error;}
    const previous=this.identityConflicts.get(peer.id),conflict={endpoint:endpoint.address,pid:runtime.pid!,procStart:runtime.procStart!,error,attempts:previous&&previous.pid===runtime.pid&&previous.procStart===runtime.procStart?previous.attempts:0};
    this.identityConflicts.set(peer.id,conflict);
    const absent=new Set<string>();
    const verifyDelivery=async(thread:CodexThread)=>{for(const id of await this.verifyCodexRestartHistory(peer,thread,()=>guard(false)))absent.add(id);};
    const guard=(checkDelivery=true)=>{
      if(!pair||this.store.pairFor(peer.id)?.paused||this.memberLifecycle.isRetiring(peer.id)||this.store.bindings.current(peer.id)?.transitioning||this.store.endpoint(peer.id)?.pendingContext)throw new BridgeError('session_changed','配对或上下文正在变化，等待稳定后迁移。');
      this.restartGuard(peer,endpoint,pair,checkDelivery,undefined,{identityMigration:true,absent});
    };
    if(this.memberLifecycle.isRestarting(peer.id))throw error;
    const releaseRestart=this.memberLifecycle.beginRestart(peer.id);
    try{
      await withCodexRestartTiming({kind:'identity_migration',brokerGeneration:this.runtime?.generation},timing=>this.store.event('codex.restart.timing',timing),async()=>{
        traceCodexRestartTarget(peer,endpoint);timeCodexRestart('guard',()=>guard(false));
        const result=await this.adapters.codex.restart(peer,endpoint,stage=>timeCodexRestart('guard',()=>guard(stage!=='prepare')),{identityMigration:true,requesterSession:codexRequester(this.store,peer),verifyDelivery});
        traceCodexRestartReplacement(undefined,result.pid);
        timeCodexRestart('broker_post_ack',()=>{
          this.store.deactivate(peer.id,endpoint.epoch);this.store.setSetting(key,null);
          for(const id of absent)this.store.retireQueuedDelivery(id,'旧运行时已空闲，原生队列为空，完整持久历史和线程回执均无此消息；原会话身份迁移后保留未知，不自动重发。');
          this.identityConflicts.delete(peer.id);
          this.memberLifecycle.clearBackoff(peer.id);
          this.pairAnomalies.restarted(this.store.peer(peer.id));
          this.store.event('codex.identity.migrated',{peerId:peer.id,sessionId:peer.sessionId,oldPid:result.oldPid,pid:result.pid});
        });
      });
    }catch(failure){
      hold(describeError(failure));this.memberLifecycle.delayRetry(peer.id,Math.min(30000,5000*2**Math.min(conflict.attempts++,3)));
      if(failure instanceof BridgeError&&failure.code==='restart_incomplete')this.store.updatePeer(peer.id,{state:'paused',pauseReason:'restart_incomplete'});
      throw error;
    }finally{releaseRestart();}
  }
  private schedulePairedRecoveries(targets?:ReadonlySet<string>):Map<string,Promise<boolean>>{
    if(this.producersPaused)return new Map();
    this.store.faults.sync('configuration_reload',()=>{
      const hadError=!!this.configurationReload.status.error,result=this.configurationReload.poll(()=>this.applyConfiguration(false));
      if(result==='failed'||result==='applied'||hadError&&!this.configurationReload.status.error)
        this.store.event('configuration.reload.'+(result==='unchanged'?'recovered':result),this.configurationReload.status);
    });
    return this.memberLifecycle.schedulePairedRecoveries(targets);
  }
  pump():Promise<void>{
    if(this.producersPaused)return Promise.resolve();
    if(this.pumping){this.pumpRequested=true;return this.pumping;}
    if(!this.store.faults.ready('pump'))return Promise.resolve();

    const drain=async()=>{
      try{do{this.pumpRequested=false;await this.pumpOnce();}while(this.pumpRequested&&!this.producersPaused);this.store.faults.recovered('pump');}
      catch(error){this.pumpRequested=false;this.pumpFailed('pump',error);}
      finally{this.pumping=undefined;}
    };
    return this.pumping=drain();
  }
  private pumpFailed(stage:string,error:unknown):void{
    this.store.faults.failed(stage,error);
  }
  private background(stage:string,work:()=>unknown|Promise<unknown>):void{
    if(this.producersPaused)return;
    void this.runtimeHealth.trackHealth(this.pumpStage(stage,work));
  }
  private async pumpStage(stage:string,work:()=>unknown|Promise<unknown>):Promise<boolean>{
    const result=await this.store.faults.run(stage,work);
    if(this.startupActive||this.handoffInProgress())await yieldToIo();
    return result;
  }
  private async pumpOnce():Promise<void>{
    this.background('codex_hooks',()=>this.codexHooks.refresh());
    this.turnEnds.retryStartupChecks();
    for(const route of this.startupRoutes.status())if(this.store.faults.ready('handoff_catchup:'+route.memberId))
      void this.catchUpOwnedRoutes([route.memberId]);
    const recoveries=this.schedulePairedRecoveries();
    await this.pumpStage('launch_preferences',()=>this.syncLaunchPreferences());
    if(this.producersPaused)return;
    const foregroundReady=await this.pumpStage('codex_foreground',()=>this.codexForeground.sweep());
    const windowsReady=await this.pumpStage('window_recovery',()=>this.windowRecovery.retry(input=>this.send(input,false)));
    const pendingReady=await this.pumpStage('pending_windows',()=>this.syncPendingWindows());
      await this.pumpStage('questions',()=>this.questions.sweep());
      await this.pumpStage('codex_subscriptions',()=>this.releaseIdleCodexSubscriptions(undefined,undefined,false));
      await this.pumpStage('retirement_schedule',()=>{if(!this.pairChanges)this.memberLifecycle.scheduleDueRetirements();});
      if(this.producersPaused)return;
      this.background('deleted_sessions',()=>this.deletedSessions.sweep());
      for(const pair of this.store.pairs())if(!pair.paused&&!this.startupBlocked(pair.codex))for(const id of [pair.agy,pair.codex])this.background('partner_profile:'+id,()=>this.syncPartnerProfile(id));
      for(const peer of this.store.peers())if(peer.owner==='nxbridge'&&peer.host==='codex')
        this.background('takeover_permission:'+peer.id,async()=>{
          const lease=this.takeovers.get(peer.id);
          if(lease&&!this.startupBlocked(peer.id)&&this.takeoverPermissions.tracked(lease,peer)&&!this.store.pairFor(peer.id))
            await this.memberLifecycle.returnTakeover(peer.id,lease.id);
          await this.takeoverPermissions.synchronize(peer.id);
        });
      if(this.producersPaused)return;
      const identitiesReady=await this.pumpStage('codex_identities',()=>this.checkCodexIdentities());
      if(this.producersPaused)return;
      for(const pair of this.store.pairs())await this.pumpStage('turn_end:'+pair.codex,()=>this.turnEnds.scan(this.store.peer(pair.codex)));
      for(const pair of this.store.pairs())if(this.enabled(pair.codex))await this.pumpStage('subagent_results:'+pair.codex,()=>this.observeCodexHistory(this.store.peer(pair.codex)));
      for(const pair of this.store.pairs())await this.pumpStage('notice_conditions:'+pair.id,()=>{this.refreshSubagentHold(this.store.peer(pair.codex));this.runtimeHealth.refreshNoticeConditions(pair,'periodic_pump');});
      for(const peer of this.store.peers())if(!this.store.pairFor(peer.id)&&['root','fork'].includes(peer.kind))await this.pumpStage('cooperation_unpaired:'+peer.id,()=>this.communicationTips.cooperation.observe(peer));
      await this.pumpStage('delivery_health',()=>this.runtimeHealth.checkDeliveryHealth());
      if(this.producersPaused)return;
      await this.pumpStage('turn_health',()=>this.runtimeHealth.checkTurnHealth());
      if(this.producersPaused)return;
      await this.pumpStage('stale_sending',()=>this.store.settleStaleSending(30000,Date.now(),this.inFlightSending));
      if(Date.now()-this.lastMaintenance>({...DEFAULT_RETENTION,...this.config.retention}).maintenanceIntervalMs)await this.pumpStage('maintenance',()=>this.maintain());
      if(!foregroundReady||!windowsReady||!pendingReady||!identitiesReady)return;
      const byTarget=new Map<string,PendingMessageFacts[]>();for(const m of this.store.pendingFacts()){const list=byTarget.get(m.to)??[];list.push(m);byTarget.set(m.to,list);}
      for(const id of this.deliveryCandidates(byTarget.keys()))if(!byTarget.has(id))byTarget.set(id,[]);
      for(const id of byTarget.keys())if(!recoveries.has(id))recoveries.set(id,this.memberLifecycle.schedulePairedRecovery(id,true));
      const deliveries=[...byTarget].map(([id,messages])=>this.pumpStage('delivery:'+id,async()=>{
        if(this.startupBlocked(id))return SKIPPED;
        const recovering=this.memberLifecycle.recoveryWork(id);if(recovering&&this.memberLifecycle.isRestoring(id))return this.memberLifecycle.deferRecoveryDelivery(id,recovering);
        if(!await recoveries.get(id))return SKIPPED;
        const route=this.deliveryTarget(id,messages[0]?.id??null);if(!route)return SKIPPED;
        const {peer:target,endpoint}=route;
        try{
          if(endpoint.daemon)return this.signalCodexWake(target,endpoint);
          if(endpoint.pid&&!liveProcess(endpoint.pid)){this.store.deactivate(id,endpoint.epoch);this.store.updatePeer(id,{state:'offline'});return SKIPPED;}
          const availability=await this.runtimeHealth.probeRuntime(target);
          if(!this.enabled(id))return SKIPPED;
          if(availability.state==='blocked'){
            this.memberLifecycle.delayRetry(id,5000);
            if(!availability.deliveryIssue){this.store.deactivate(id,endpoint.epoch);this.store.updatePeer(id,{state:'offline'});}
            return SKIPPED;
          }
          if(endpoint.mode==='embedded'){
            if(this.config.compatibilityWake==='notify')await this.signalEmbeddedWake(target,endpoint);
            return;
          }
          if(target.host==='codex'&&endpoint.mode==='app-server'){
            return this.signalCodexWake(target,endpoint);
          }
          if(target.host==='agy'&&endpoint.mode==='agy-tui'){
            this.wakeAgyWaiter(target.id);
            return;
          }
          for(const facts of messages){
            if(this.memberLifecycle.isRetiring(id)||this.memberLifecycle.isRestarting(id))break;
            const currentPair=this.store.pairFor(id),currentTarget=this.store.peer(id),binding=this.store.bindings.current(id);
            if(this.producersPaused||currentPair?.paused||currentPair?.id!==facts.pairId)break;
            if(binding?.transitioning||currentTarget.sessionId!==target.sessionId||['paused','needsHuman'].includes(currentTarget.state))break;
            const message=this.store.pendingMessage(facts);if(!message)continue;
            const body=this.deliveryBody(message);if(body===undefined)continue;
            const sender=this.store.peer(message.from),senderBinding=this.store.bindings.current(sender.id)?.epoch,targetBinding=binding?.epoch;
            if(this.memberLifecycle.isRestarting(id)||!this.store.claim(message.id))continue;
            this.inFlightSending.add(message.id);
            try{
              const routingNote=this.peekRoutingContext(target,endpoint.epoch,false);
              const delivery={...message,body,...(routingNote?{routingNotice:routingNote.text}:{}),...fileHintFields(body,target.cwd),senderSnapshot:()=>this.store.peer(sender.id),beforeSubmit:async()=>{
                const currentTarget=this.store.peer(id),currentSender=this.store.peer(sender.id),pair=this.store.pairFor(id);
                return memberEnabled(this.store,currentTarget)&&memberEnabled(this.store,currentSender)&&!this.profiles.blocks(currentTarget)&&!this.memberLifecycle.isRestarting(id)&&!this.memberLifecycle.isRetiring(id)&&pair?.id===message.pairId&&!pair.paused&&currentTarget.sessionId===target.sessionId&&currentSender.sessionId===sender.sessionId&&this.store.bindings.current(sender.id)?.epoch===senderBinding&&this.store.bindings.current(id)?.epoch===targetBinding;
              }};
              const result=await this.adapters.agy.deliver(target,endpoint,delivery,sender);
              if(result.state!=='expired'){
                this.runtimeHealth.deliverySucceeded(target,endpoint);
                if(routingNote)this.markRoutingDelivered(target.id,routingNote.revision,endpoint.epoch);
              }
              const current=this.store.message(message.id);
              if(current.state==='sending')this.store.transition(message.id,result.state==='expired'?'accepted':result.state,result.evidence);
              if(result.state==='contextObserved')this.communicationTips.partnerReceived(target,message);
              if(result.state==='expired'){this.memberLifecycle.delayRetry(id,1000);break;}
            }catch(error){
              const uncertain=!(error instanceof DeliveryError)||error.uncertain;
              this.store.transition(message.id,uncertain?'unknown':'accepted',undefined,describeError(error));
              throw error;
            }finally{
              this.inFlightSending.delete(message.id);
            }
          }
      }catch(error){
        if(target.host==='codex'&&isCodexIdentityError(error)){const endpoint=this.store.endpoint(id);if(endpoint)await this.migrateCodexIdentity(target,endpoint,error);return;}
        if(error instanceof RuntimeRecoveryHold&&this.memberLifecycle.codexRecycle.noteHold(target,error))return SKIPPED;
        if(target.host!=='codex')this.incidents.failed(target,this.runtimeEndpoint(id),error,messages.map(message=>message.id));
        this.memberLifecycle.delayRetry(id,10000);
        this.store.event('delivery.blocked',{peerId:id,error:describeError(error)});
        if(!target.sessionId)this.store.updatePeer(id,{state:'offline'});
        throw error;
      }
    }));
    await Promise.all(deliveries);
    if(!this.producersPaused&&Date.now()-this.lastReconcile>30000){this.lastReconcile=Date.now();await this.pumpStage('reconcile',()=>this.reconcile());}
  }
  private observeCodexContext(peer:Peer,receipt:CodexContextReceipt,source:string,context?:{sessionId:string|null;epoch?:string}):void{
    if(!this.enabled(peer.id))return;
    let message:Message;
    try{message=this.store.message(receipt.messageId);}catch(error){if(error instanceof BridgeError&&error.code==='message_missing')return;throw error;}
    if(message.to!==peer.id)return;
    this.store.transition(message.id,'contextObserved',`Codex ${source} 确认工具输出进入上下文，thread=${peer.sessionId}，turn=${receipt.turnId}，item=${receipt.itemId}`);
    if(message.pairId===this.store.pairFor(peer.id)?.id&&receipt.turnId!=='persisted-history')
      this.memberLifecycle.codexRecycle.observeDeliveredTurn(peer,receipt.turnId,'received');
    const current=this.store.peer(peer.id);
    if(!context||context.sessionId===current.sessionId&&context.epoch===this.store.bindings.current(peer.id)?.epoch)this.communicationTips.partnerReceived(current,message);
  }
  async reconcile(peerId?:string,exclude?:ReadonlySet<string>):Promise<boolean>{
    if(this.stopped)return false;
    const groups=new Map<string,Set<string>>();
    for(const message of this.store.reconcilable(peerId)){
      if(exclude?.has(message.to))continue;
      const ids=groups.get(message.to)??new Set<string>();ids.add(message.id);groups.set(message.to,ids);
    }
    if(!peerId)for(const id of this.reconcileOffline.keys())if(!groups.has(id))this.reconcileOffline.delete(id);
    const results=await Promise.allSettled([...groups].map(([id,ids])=>{
      if(!this.store.faults.ready('reconcile:'+id))return Promise.resolve(false);
      const pending=this.reconciling.get(id);if(pending)return pending;
      const work=(async()=>{
        let target:{endpoint:Endpoint;sessionId:string|null}|undefined;
        try{
          const peer=this.store.peer(id);if(peer.host!=='codex'||!this.enabled(id))return false;
          const endpoint=this.store.endpoint(id)??this.store.endpoints(id).filter(e=>e.mode==='app-server'||e.daemon).sort((a,b)=>a.seenAt-b.seenAt).at(-1);
          if(endpoint?.mode!=='app-server'&&!endpoint?.daemon)return false;
          target={endpoint,sessionId:peer.sessionId};
          const offline=this.reconcileOffline.get(id);
          if(!endpoint.active&&offline&&offline.sessionId===peer.sessionId&&offline.endpoint.address===endpoint.address&&offline.endpoint.epoch===endpoint.epoch&&offline.endpoint.seenAt===endpoint.seenAt&&Date.now()<offline.retryAt)return false;
          const context={sessionId:peer.sessionId,epoch:this.store.bindings.current(peer.id)?.epoch};
          const since=Math.min(...[...ids].map(messageId=>this.store.message(messageId).createdAt));
          const receipts=await(endpoint.daemon?this.daemons.reconcile(peer,endpoint,{since}):this.adapters.codex.reconcile(peer,endpoint,{since}));if(this.stopped||!this.enabled(id))return false;
          for(const receipt of receipts)if(ids.has(receipt.messageId))this.observeCodexContext(peer,receipt,'thread/read',context);
          this.reconcileOffline.delete(id);
          this.store.faults.recovered('reconcile:'+id);
          return true;
        }catch(error){
          if(this.stopped)return false;
          const code=(error as {code?:string})?.code,missingSocket=code==='ENOENT'&&(error as {syscall?:string}).syscall==='connect';
          if(target&&!target.endpoint.active&&(missingSocket||['ECONNREFUSED','ECONNRESET','EPIPE','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE','proxy_closed','disconnected','timeout'].includes(code??''))){
            if(!this.reconcileOffline.has(id))this.store.event('reconcile.offline',redactDiagnosticView({peerId:id,endpoint:target.endpoint.address,error:describeError(error)}));
            this.reconcileOffline.set(id,{...target,retryAt:Date.now()+60000});this.store.faults.recovered('reconcile:'+id);
          }else{this.reconcileOffline.delete(id);this.pumpFailed('reconcile:'+id,error);}
          return false;
        }
      })();
      this.reconciling.set(id,work);
      void work.then(()=>{if(this.reconciling.get(id)===work)this.reconciling.delete(id);},error=>{this.reconciling.delete(id);this.pumpFailed('reconcile:'+id,error);});
      return work;
    }));
    return results.every(result=>result.status==='fulfilled'&&result.value);
  }
  private serialCodexWake(peer:Peer,work:()=>Promise<void|typeof SKIPPED>):Promise<void|typeof SKIPPED>{
    if(this.producersPaused||this.startupBlocked(peer.id))return Promise.resolve(SKIPPED);
    const active=this.codexWakeWork.get(peer.id);if(active)return active;
    const next=work().finally(()=>{if(this.codexWakeWork.get(peer.id)===next)this.codexWakeWork.delete(peer.id);});
    this.codexWakeWork.set(peer.id,next);return next;
  }
  private codexWakeAllowed(peer:Peer,endpoint:Endpoint,pairId:string):boolean{
    return !this.subagentCompletions.wakeHookPending(peer)&&!this.codexDelivery.hold(peer,endpoint,pairId);
  }
  private hostingStatus(peer:Peer){return hostingStatus(this.store,peer,this.codexDelivery.hold(peer)??null);}
  private completionGate(background:Peer,foreground:Peer,boundaryPeerId?:string):CompletionHold|undefined{
    const pair=this.store.pairFor(background.id);if(this.producersPaused||!pair)return'runtime_unavailable';
    if(this.startupBlocked(background.id))return'native_state_unverified';
    if(pair.paused)return'paused';
    if(!this.enabled(background.id)||!this.enabled(foreground.id))return'disabled';
    if(this.store.questions(true).some(question=>question.pairId===pair.id))return'pending_user';
    const children=background.host==='codex'?this.subagentCompletions.forwardChildren(background):undefined;
    if(children&&(children.pending.length||children.wakePending)||background.host==='codex'&&this.subagentCompletions.running(background))return'background_busy';
    for(const peer of [background,foreground]){
      const endpoint=this.store.endpoint(peer.id);
      if(!endpoint?.active||endpoint.pendingContext||this.store.bindings.current(peer.id)?.transitioning)return'native_state_unverified';
      if(peer.state==='paused')return'paused';
      const health=this.runtimeHealth.peerHealth(peer);
      if(peer.state==='needsHuman'||health?.state==='needsHuman'||health?.humanRequests?.length)return'pending_user';
      if(hostingGate(this.store,peer)||this.profiles.blocks(peer)||this.incidents.current(peer,endpoint)||providerBlocked(health)||health?.state==='failed')return'runtime_unavailable';
      if(this.memberLifecycle.blocksDeliveryActivation(peer.id))return'runtime_unavailable';
      if(peer.id!==boundaryPeerId&&(peer.state!=='ready'||health&&health.state!=='ready'))return peer.id===foreground.id?'foreground_busy':'background_busy';
      if(peer.id===boundaryPeerId&&!['ready','busy'].includes(peer.state))return'runtime_unavailable';
      if(!health&&peer.id!==boundaryPeerId&&!(peer.host==='agy'&&endpoint.mode==='agy-tui'&&peer.state==='ready'&&this.hasAgyWaiter(peer.id)))return'native_state_unverified';
    }
    return;
  }
  private subagentContextAllowed(peer:Peer,synthetic:boolean):boolean{
    const current=this.store.peer(peer.id),pair=this.store.pairFor(peer.id),endpoint=this.store.endpoint(peer.id);
    return !this.producersPaused&&!this.startupBlocked(peer.id)&&!!pair&&!pair.paused&&this.enabled(pair.agy)&&this.enabled(pair.codex)
      &&current.sessionId===peer.sessionId
      &&!hostingGate(this.store,current)&&!this.profiles.blocks(current)&&!['paused','needsHuman','offline'].includes(current.state)
      &&!this.memberLifecycle.blocksDeliveryActivation(peer.id)
      &&!!endpoint?.active&&!endpoint.pendingContext&&!this.store.bindings.current(peer.id)?.transitioning
      &&(!synthetic||!endpoint.daemon||daemonWakeAuthorized(this.store,pair)&&!daemonContextChanged(this.store,current,endpoint));
  }
  private refreshSubagentHold(peer:Peer):void{
    const view=this.subagentCompletions.status(peer),pair=this.store.pairFor(peer.id),endpoint=view?this.store.endpoint(peer.id):undefined,retry=this.codexWake.status(peer.id);
    const observation=view?this.subagentCompletions.observation(peer):{state:'unknown' as const},health=view?this.runtimeHealth.peerHealth(peer):undefined;
    const unavailable=!endpoint||['offline','unknown','starting'].includes(peer.state),waiting=!!endpoint&&this.waitingOwnedCodexSubscription(peer,endpoint);
    const recentNative=observation.state!=='ended'&&peer.state==='busy'&&health&&!['ready','failed','needsHuman'].includes(health.state)
      &&health.progressEvidence!==false&&Date.now()-health.lastProgressAt<SUBAGENT_PROGRESS_STALE_MS;
    let reason:string|undefined,observing=false;
    if(view?.batchId&&pair&&(view.needsWake||view.awaitingContext)){
      if(pair.paused)reason='配对已暂停';
      else if(!this.enabled(pair.agy)||!this.enabled(pair.codex))reason='agybridge 已禁用';
      else if(peer.state==='paused')reason=peer.pauseReason==='interrupted'?'用户已中断主线程':'主线程已暂停';
      else if(peer.state==='needsHuman')reason='原生会话正在等待人工处理';
      else if(hostingGate(this.store,peer))reason='宿主交接尚未完成';
      else if(this.profiles.blocks(peer))reason='模型设置正在核验，投递暂缓';
      else if(this.store.setting('managedSessionConflict:'+peer.id))reason='原生会话身份冲突，投递暂缓';
      else if(observation.state==='running'||recentNative){reason=subagentObservationReason('active');observing=true;}
      else if(observation.state==='checking'&&(unavailable||waiting||peer.state==='busy')){reason=subagentObservationReason('checking');observing=true;}
      else if(unavailable)reason='当前原生会话不可达或尚未核验';
      else if(waiting)reason='后台 Codex 还没重新接上，Codex 子任务的完成提醒先保留，接上后自动送达';
      else if(endpoint.daemon&&(!daemonWakeAuthorized(this.store,pair)||daemonContextChanged(this.store,peer,endpoint)))reason='用户窗口没有当前上下文的主动唤醒授权';
      else if(endpoint.mode==='embedded'&&!endpoint.daemon&&this.config.compatibilityWake!=='notify')reason='此用户窗口未启用兼容唤醒';
      else if(view.wake?.state==='unknown')reason='上次唤醒结果不明，未重复提交';
      else if(view.wake&&Date.now()-view.wake.at>=30000)reason=view.wake.state==='queued'?'提醒已入队，尚未观察到主线程消费':'原生已接受提醒，尚未确认主线程继续';
      else if(view.needsWake&&retry?.anchor===view.batchId&&(retry.exhausted||retry.error))reason=retry.exhausted?'唤醒次数已用完，自动尝试已停止':'唤醒通道未通过核验：'+retry.error;
      else if(observation.state==='stale'||peer.state==='busy'&&observation.state!=='ended')reason=subagentObservationReason('stale');
      else if(peer.state==='busy'&&observation.state==='ended'&&Date.now()-(observation.closedAt??Date.now())>=CODEX_WAKE_RETRY_MS)reason=subagentObservationReason('ended');
    }
    const hold=reason&&view?.batchId?{batchId:view.batchId,reason,...(observing?{observing:true as const}:{})}:null,previous=this.pairAnomalies.evidence(peer).subagentHold;
    if(JSON.stringify(previous??null)===JSON.stringify(hold))return;
    this.pairAnomalies.integration(peer,{subagentHold:hold});
    if(pair)this.runtimeHealth.refreshNoticeConditions(pair,'subagent_completion_hold');
  }
  private waitingOwnedCodexSubscription(peer:Peer,endpoint:Endpoint):boolean{
    return peer.host==='codex'&&peer.owner==='nxbridge'&&endpoint.mode==='app-server'&&!endpoint.daemon
      &&!this.adapters.codex.hasSubscription(peer,endpoint);
  }
  private async submitCodexSignal(peer:Peer,channel:string,guard:()=>boolean,submit:(authorize:()=>Promise<boolean>)=>Promise<void|string|undefined>,queued=false,batchId?:string):Promise<boolean>{
    let id:string|undefined;
    try{
      const result=await submit(async()=>{if(!guard())return false;id=this.subagentCompletions.reserve(peer,channel,batchId);return !!id;});
      if(id)this.subagentCompletions.outcome(peer,id,channel==='native'&&result===undefined?'not_submitted':queued?'queued':'submitted',typeof result==='string'?result:undefined);
      return !!id&&(channel!=='native'||result!==undefined);
    }catch(error){
      const notSubmitted=channel==='queue'?(error as {code?:string}).code!=='queue_result_unknown':(error as {uncertain?:boolean}).uncertain===false;
      if(id)this.subagentCompletions.outcome(peer,id,notSubmitted?'not_submitted':'unknown');
      throw error;
    }
  }
  private async signalSubagentWake(peer:Peer,endpoint:Endpoint,pair:Pair):Promise<void>{
    const target=this.subagentCompletions.pairBatch(peer);if(!target||this.subagentCompletions.blocked(peer))return;
    const batch=typeof target==='string'?target:target.anchor;
    if(!this.subagentCompletions.prepareBatch(peer,batch))return;
    const guard=()=>this.codexWakeAllowed(peer,endpoint,pair.id)&&this.subagentCompletions.pending(peer)&&!this.subagentCompletions.blocked(peer);
    const scope=this.wakeScope(peer,endpoint,pair);
    await this.codexWake.signal(peer.id,scope,target,async accepted=>{
      if(!guard())return false;
      try{
        return await this.submitCodexSignal(peer,'native',guard,async authorize=>{
          const turnId=await(endpoint.daemon?this.daemons.wake(peer,endpoint,authorize):this.adapters.codex.wakeSubagents(peer,endpoint,this.runtimeHealth.abortSignal,authorize));
          if(turnId)accepted(turnId);return turnId;
        },false,batch)?undefined:false;
      }catch(error){
        const safe=error instanceof DeliveryError&&!error.uncertain&&['attach_failed','disconnected','timeout','daemon_identity_changed','-32601','method_not_found','unsupported'].includes(error.code);
        if(!safe||!guard()||peer.owner==='nxbridge'&&!endpoint.daemon&&!this.adapters.codex.hasSubscription(peer,endpoint))throw error;
        this.store.event('subagent.wake.fallback',{peerId:peer.id,batchId:batch,reason:error.code});
        return await this.submitCodexSignal(peer,'queue',guard,authorize=>this.adapters.codex.queueWake(peer,endpoint,async()=>{
          if(!await(endpoint.daemon?this.daemons:this.adapters.codex).queueWakeReady(peer,endpoint)||!await authorize())throw new DeliveryError('wake_unavailable','父会话已不再满足唤醒条件。');
        },()=>{}),true,batch)?undefined:false;
      }
    },batch);
    const budget=this.codexWake.status(peer.id);
    if(budget?.scope===scope&&budget.anchor===batch)this.subagentCompletions.recordBudget(peer,budget);
  }
  private async signalEmbeddedWake(peer:Peer,endpoint:Endpoint):Promise<void>{
    try{await this.serialCodexWake(peer,()=>this.signalEmbeddedWakeInner(peer,endpoint));}finally{this.refreshSubagentHold(this.store.peer(peer.id));}
  }
  private wakeNotices(pair:Pair,peer:Peer):RuntimeNotice[]{return this.deliveryHealth.peek(pair.id,peer.id).filter(notice=>notice.wake===true&&(!notice.readyOnly||this.turnEnds.ready(pair)));}
  private async signalEmbeddedWakeInner(peer:Peer,endpoint:Endpoint):Promise<void>{
    this.requireEnabled(peer);
    const pair=this.store.pairFor(peer.id),current=this.store.peer(peer.id);
    if(!pair||endpoint.mode!=='embedded'||endpoint.daemon||!peer.sessionId||!this.codexWakeAllowed(peer,endpoint,pair.id)||this.subagentCompletions.blocked(peer,'delivery'))return;
    const config={...this.config,...(endpoint.configHome?{codexHome:endpoint.configHome}:{})},home=config.codexHome;
    if(!home)return;
    const needed=()=>this.store.pendingCount(peer.id)>0||this.wakeNotices(pair,peer).length>0||this.subagentCompletions.pending(peer);
    if(!needed())return;
    if(!this.store.pendingCount(peer.id)&&!this.subagentCompletions.pending(peer)&&this.wakeNotices(pair,peer).some(n=>n.source==='background_completed')){
      await this.signalCompletionNotice(peer,endpoint,pair,true);return;
    }
    const scope=this.wakeScope(peer,endpoint,pair);
    const error=await this.wakeSignals.signal(peer.id,scope,home,peer.sessionId,async()=>{
      if(!this.codexWakeAllowed(peer,endpoint,pair.id)||this.subagentCompletions.blocked(peer,'delivery')||!needed())return;
      const message=this.store.pendingCount(peer.id)?WAKE_NOTICE:HEALTH_WAKE_NOTICE;
      await this.submitCodexSignal(peer,'embedded_queue',()=>this.codexWakeAllowed(peer,endpoint,pair.id)&&needed(),authorize=>this.adapters.codex.queueWake(peer,endpoint,async()=>{if(!await authorize())throw new DeliveryError('wake_unavailable','父会话已不再满足唤醒条件。');},()=>{},message),true);
    });
    this.pairAnomalies.integration(current,{wakeQueueError:error});
  }
  private async signalCodexWake(peer:Peer,endpoint:Endpoint):Promise<void|typeof SKIPPED>{
    return this.serialCodexWake(peer,async()=>{
      if(!this.incidents.canAttempt(peer,endpoint))return SKIPPED;
      try{return await this.signalCodexWakeInner(peer,endpoint);}catch(error){this.incidents.failed(peer,endpoint,error,this.store.pendingFacts(peer.id).map(message=>message.id));throw error;}finally{this.refreshSubagentHold(this.store.peer(peer.id));}
    });
  }
  private async signalCodexWakeInner(peer:Peer,endpoint:Endpoint):Promise<void|typeof SKIPPED>{
    this.requireEnabled(peer);
    await this.codexForeground.sweep();
    if(hostingGate(this.store,peer))return SKIPPED;
    const pair=this.store.pairFor(peer.id),current=this.store.peer(peer.id);
    if(!pair||!peer.sessionId||!this.codexWakeAllowed(peer,endpoint,pair.id)||this.subagentCompletions.blocked(peer,'delivery'))return SKIPPED;
    if(endpoint.daemon&&!await this.daemons.wakeReady(peer,endpoint))return SKIPPED;
    if(this.subagentWakeAnchor(peer,endpoint,pair)&&!this.subagentCompletions.blocked(peer))return this.signalSubagentWake(peer,endpoint,pair);
    if(localCodexEndpoint(this.home,endpoint.address)){
      const subagentHeld=this.subagentCompletions.blocked(peer);
      const pendingMessages=this.store.pending(peer.id);
      if(subagentHeld&&!pendingMessages.length)return SKIPPED;
      const actor:Actor={host:'codex',memberId:peer.id,sessionId:peer.sessionId,callId:randomUUID()};
      const notices=subagentHeld?[]:this.wakeNotices(pair,peer).map(notice=>({id:notice.id,pairId:pair.id,from:pair.agy,to:peer.id,body:notice.message,callId:notice.id,state:'accepted' as const,createdAt:Date.now(),updatedAt:Date.now(),attempts:0,inReplyTo:null,via:null,evidence:null,error:null,notice:true}));
      const guard=()=>{const fresh=this.store.pairFor(peer.id),active=this.store.endpoint(peer.id);return !hostingGate(this.store,this.store.peer(peer.id))&&!this.profiles.blocks(this.store.peer(peer.id))&&this.enabled(peer.id)&&!this.stopped&&!this.memberLifecycle.isRestarting(peer.id)&&fresh?.id===pair.id&&!fresh.paused&&this.store.peer(peer.id).sessionId===peer.sessionId&&this.store.peer(peer.id).state==='ready'&&active?.epoch===endpoint.epoch&&!this.store.bindings.current(peer.id)?.transitioning;};
      await this.codexDirect.deliver(current,endpoint,[...pendingMessages,...notices],async message=>{
        if(message.notice){const notice=(await this.runtimeHealth.prepareNotices(actor,[message.id],true,true,true))[0];return notice?JSON.stringify({messages:[],notices:[{notice_id:notice.id,source:notice.source??'runtime_monitor',message:notice.message}]}):undefined;}
        const body=this.deliveryBody(message);return body===undefined?undefined:JSON.stringify({messages:[{message_id:message.id,from:modelPeerName(this.store.peer(message.from)),message:body,...(message.replyExpected?{reply_expected:true}:{}),...(message.inReplyTo?{in_reply_to:message.inReplyTo}:{}),...(message.via?{via:message.via}:{}),...codexPhaseFields(message),...fileHintFields(body,peer.cwd)}],status:'received'});
      },guard,receipt=>{this.observeCodexContext(peer,receipt,'原生持久历史');for(const notice of this.deliveryHealth.outcome(pair.id,peer.id,receipt.messageId,'submitted'))this.turnEnds.entered(peer,notice.id);},id=>this.deliveryHealth.recordedCanWake(pair.id,peer.id,id),turnId=>this.turnEnds.started(peer,turnId),id=>this.store.transaction(()=>this.turnEnds.notSubmitted(peer,this.deliveryHealth.outcome(pair.id,peer.id,id,'pending'))));
      if(this.subagentWakeAnchor(peer,endpoint,pair)&&!this.subagentCompletions.blocked(peer))await this.signalSubagentWake(peer,endpoint,pair);
      return;
    }
    if(!this.store.pendingCount(peer.id)&&this.wakeNotices(pair,peer).some(n=>n.source==='background_completed')){
      await this.signalCompletionNotice(peer,endpoint,pair,false);return;
    }
    const anchor=this.store.firstPendingId(peer.id)??this.wakeNotices(pair,peer)[0]?.id;
    if(!anchor){this.codexWake.clear(peer.id);return;}
    const scope=this.wakeScope(peer,endpoint,pair);
    await this.codexWake.signal(peer.id,scope,anchor,async accepted=>{
      if(!await this.submitCodexSignal(peer,'native_existing',()=>this.codexWakeAllowed(peer,endpoint,pair.id)&&(this.store.pendingCount(peer.id)>0||this.wakeNotices(pair,peer).length>0),authorize=>this.adapters.codex.wake(peer,endpoint,this.runtimeHealth.abortSignal,authorize,WAKE_NOTICE,accepted)))return false;
    });
    const reservation=this.codexWake.status(peer.id);
    if(this.store.pendingCount(peer.id)||this.wakeNotices(pair,peer).length)this.pairAnomalies.integration(current,{pickup:reservation??null});
  }
  private async signalCompletionNotice(peer:Peer,endpoint:Endpoint,pair:Pair,queued:boolean):Promise<void>{
    const candidate=this.deliveryHealth.peek(pair.id,peer.id).find(notice=>notice.source==='background_completed');if(!candidate)return;
    const actor:Actor={host:peer.host,memberId:peer.id,sessionId:peer.sessionId!,callId:randomUUID()};
    let prepared:RuntimeNotice|undefined,closed=false;
    const unsubmitted=(notice:RuntimeNotice)=>this.store.transaction(()=>this.turnEnds.notSubmitted(peer,this.deliveryHealth.outcome(pair.id,peer.id,notice.id,'pending')));
    const authorize=async()=>{
      if(!this.codexWakeAllowed(peer,endpoint,pair.id)||!this.turnEnds.ready(pair))return false;
      const fresh=(await this.runtimeHealth.prepareNotices(actor,[candidate.id],true,true,true))[0];
      if(fresh&&(closed||this.runtimeHealth.abortSignal.aborted||!this.codexWakeAllowed(peer,endpoint,pair.id)||!this.turnEnds.reservedReady(pair,candidate.id))){unsubmitted(fresh);return false;}
      prepared=fresh;return !!prepared;
    };
    const context=()=>`[agybridge completion_notice=${prepared!.interventionIds?.[0]??prepared!.interventionId??prepared!.id}]\n${runtimeNoticeText(prepared!)}`;
    const started=(turnId:string)=>{const id=prepared?.interventionIds?.[0]??prepared?.interventionId;if(id){this.turnEnds.entered(peer,id);this.turnEnds.started(peer,turnId,id);}};
    try{
      if(queued)await this.adapters.codex.queueWake(peer,endpoint,async()=>{if(!await authorize())throw new DeliveryError('wake_unavailable','完成提醒条件已变化，未入队。');},()=>{},HEALTH_WAKE_NOTICE,context);
      else if(endpoint.daemon){const turnId=await this.daemons.wake(peer,endpoint,authorize,()=>HEALTH_WAKE_NOTICE+'\n'+context());if(turnId)started(turnId);}
      else await this.adapters.codex.wake(peer,endpoint,this.runtimeHealth.abortSignal,authorize,()=>HEALTH_WAKE_NOTICE+'\n'+context(),started);
      if(prepared)this.deliveryHealth.outcome(pair.id,peer.id,prepared.id,'submitted');
    }catch(error){
      if(prepared)this.store.transaction(()=>{
        const known=(error as {uncertain?:boolean}).uncertain===false;
        const notices=this.deliveryHealth.outcome(pair.id,peer.id,prepared!.id,known?'pending':'unknown');
        if(known)this.turnEnds.notSubmitted(peer,notices);
      });
      throw error;
    }finally{closed=true;}
  }
  private recoveredCodexInterrupt(peer:Peer,turnId:unknown,address?:string):boolean{
    const incident=this.managedRecovery.get(peer.id),stage=incident?.recycle,stop=stage?.phase==='stop_requested'?stage:
      stage?.phase==='held'&&stage.paused?.phase==='stop_requested'?stage.paused:undefined;
    const endpoint=this.store.endpoint(peer.id),native=endpoint?.native??endpoint;
    if(typeof turnId==='string'&&stop?.signal==='possibly_submitted'&&incident?.state!=='closed'&&incident?.sessionId===peer.sessionId&&
      address===stop.attempt.old.endpoint&&endpoint?.runtimeId===stop.attempt.old.runtimeId&&native?.pid===stop.attempt.old.pid&&native.procStart===stop.attempt.old.procStart&&
      stop.attempt.decision.work.activeTurnIds.includes(turnId))return true;
    const fence=this.store.setting<{sessionId:string;endpointEpoch:string;pairId:string;turnId:string}>('codexRecoveryFence:'+peer.id);
    return typeof turnId==='string'&&fence?.turnId===turnId&&fence.sessionId===peer.sessionId&&fence.endpointEpoch===this.store.endpoint(peer.id)?.epoch&&fence.pairId===this.store.pairFor(peer.id)?.id;
  }
  private turnRecoveryReceipt(request:TurnRecoveryNotice,observed:RuntimeNotice['state']|undefined,error?:string,uncertain=false){
    const {providerIssue,...facts}=request,failed=facts.action==='continue_failed';
    const state=observed==='submitted'?'submitted':observed==='unknown'||uncertain||!observed?'uncertain':observed==='denied'?'stopped':'pending';
    const prefix=failed?'没有中断或重放失败的那一轮；':'已中断卡住的这一轮；';
    const text=state==='submitted'
      ?(failed?'已在原会话中提交一次用户要求的“检查已有进度后继续”指令，没有中断或重放失败轮次；模型服务故障仍需按实际结果处理。':'已中断卡住的这一轮，并在原会话中发出一次“检查已有进度后继续”的指令。')+'文件、后台命令和消息记录都已保留；Codex 是否已经继续工作，请稍后用 agybridge status 确认。'
      :prefix+(state==='pending'
        ?'“检查已有进度后继续”的指令已保留，但还没确认送进原会话，会按正常投递接着送。'+(failed?'不要重发指令；':'不要重发指令，也不要再中断；')+'Codex 是否已经继续工作，请稍后用 agybridge status 确认。'
        :state==='uncertain'
          ?'“检查已有进度后继续”的指令有没有送进原会话暂时确认不了，不会自动重发。'+(failed?'不要重发指令；':'不要重发指令，也不要再中断；')+'请稍后用 agybridge status 确认。'
          :'“检查已有进度后继续”的指令没有送出，也不会再发；请用 agybridge status 查看原会话，再决定要不要重新恢复。')+'文件、后台命令和消息记录都已保留。';
    return {...facts,state,recovered:state==='submitted',text:text+(providerIssue?' 本次明确恢复只缩短原生重试等待，不会修复模型服务。':''),
      ...(state!=='submitted'&&error?{error}:{})};
  }
  private async recoverTurn(turnId?:string,preview=false,requestId?:string,selector:TargetSelector={},terminalOrigin?:TerminalOrigin):Promise<unknown>{
    const selected=this.targetPair(selector);this.requireEnabled(this.store.peer(selected.codex));
    const {pair,peer}=this.restartTarget(selector),endpoint=this.store.endpoint(peer.id);
    if(!pair||pair.paused)throw new BridgeError('unowned_runtime','当前配对不可用或已暂停，未执行恢复；请先查看配对状态。');
    if(peer.owner!=='nxbridge')throw new BridgeError('unowned_runtime','目标由用户窗口管理，未执行自动恢复；请在原生窗口中断。');
    if(endpoint?.mode!=='app-server')throw new BridgeError('unowned_runtime','当前托管 Codex 尚未登记可核验的 App Server 端点，未执行恢复；请等待原宿主完成登记后查看状态。');
    const noTakeover=()=>{if(this.takeovers.get(peer.id))throw new BridgeError('foreground_active','接管窗口仍在使用该会话，未中断或发送恢复输入。');};
    if(!preview)noTakeover();
    const health=await this.runtimeHealth.probeTurnHealth(peer,endpoint);
    const failed=health?.state==='failed',failedKey='codexFailedRecovery:'+peer.id,previous=this.store.setting<{sessionId:string;turnId:string;noticeId:string}>(failedKey),alreadyRequested=failed&&previous?.sessionId===peer.sessionId&&previous.turnId===health.turnId;
    const guard=()=>{
      const current=this.store.peer(peer.id),active=this.store.endpoint(peer.id);
      this.requireEnabled(current);
      noTakeover();
      if(this.stopped||current.owner!=='nxbridge'||current.sessionId!==peer.sessionId||this.store.pairFor(peer.id)?.id!==pair.id||!active?.active||active.epoch!==endpoint.epoch||active.address!==endpoint.address)throw new BridgeError('session_changed','目标会话、配对或原生端点已经变化，未执行恢复。');
      if(this.store.pairFor(peer.id)?.paused||current.state==='paused'||active.pendingContext||this.store.bindings.current(peer.id)?.transitioning)throw new BridgeError('turn_waiting','目标已暂停或正在切换上下文，未执行恢复。');
      if(current.state==='needsHuman'||this.store.questions(true).some(q=>q.from===peer.id||q.to===peer.id))throw new BridgeError('turn_waiting','目标正在等待问题或审批，未执行恢复；请先处理等待。');
    };
    if(preview){
      const eligible=health&&health.progressEvidence!==false&&!health.tools.length&&!health.humanRequests?.length&&health.state!=='needsHuman'&&!this.memberLifecycle.isRestarting(peer.id)&&!alreadyRequested&&(failed||health.state!=='ready'&&health.state!=='networkRetrying'&&!providerBlocked(health)&&Date.now()-health.lastProgressAt>=RECENT_PROGRESS_MS);
      let available=!!eligible;try{guard();}catch{available=false;}
      return{session_id:peer.sessionId,peer_id:peer.id,pair_id:pair.id,runtime:endpoint.pid&&endpoint.procStart?{pid:endpoint.pid,procStart:endpoint.procStart}:undefined,health,...(this.takeovers.get(peer.id)?{recoveryBlocked:'foreground_active'}:alreadyRequested?{recoveryBlocked:'recovery_already_requested',notice_id:previous!.noticeId}:{}),recoveryCommand:available?`agybridge recover codex --member ${peer.id} --turn ${health!.turnId}`:null};
    }
    if(health?.state==='networkRetrying')await requireExternalTerminal(terminalOrigin);
    if(!health||health.turnId!==turnId)throw new BridgeError('turn_changed','活动 turn 已改变，未中断；请重新查看 status。');
    if(health.progressEvidence===false)throw new BridgeError('progress_unverified','无法核验原生最新轮次，未执行恢复；请先查看 status。');
    if(alreadyRequested)throw new BridgeError('recovery_already_requested','已为这一失败轮次提交过继续指令，不会重复提交；请用 agybridge status 核对原会话。');
    if(health.state==='ready'||!failed&&Date.now()-health.lastProgressAt<RECENT_PROGRESS_MS)throw new BridgeError('turn_recovered','Codex 最近 30 秒内仍有进展，或这一轮已经正常结束，未执行恢复。');
    if(health.state==='needsHuman'||health.tools.length||health.humanRequests?.length)throw new BridgeError('turn_waiting','目标正在运行工具、等待问题或审批，未执行恢复；请在原生窗口处理。');
    guard();
    if(this.memberLifecycle.isRestarting(peer.id))throw new BridgeError('restart_in_progress','目标正在恢复，请勿重复提交。');
    const releaseRestart=this.memberLifecycle.beginRestart(peer.id);
    const response={request_id:requestId,pair_id:pair.id,peer_id:peer.id,session_id:peer.sessionId,turn_id:turnId},resultKey='codexRecovery:'+requestId;
    let queued:TurnRecoveryNotice|undefined;
    try{
      this.store.setSetting(resultKey,{...response,state:failed?'preparing':'interrupting'});
      const rpc=await this.adapters.codex.connect(endpoint.address);
      let fresh=this.runtimeHealth.modelRequestHealth(peer,endpoint,this.health.get(endpoint.address,peer.sessionId!));
      if(fresh?.state==='networkRetrying')await requireExternalTerminal(terminalOrigin);
      guard();
      if(failed){
        const thread=await readCodexThread(rpc,peer.sessionId!,{timeout:3000}),latest=thread.turns?.at(-1);
        fresh=this.runtimeHealth.modelRequestHealth(peer,endpoint,this.health.get(endpoint.address,peer.sessionId!));
        guard();
        if(latest?.id!==turnId||latest.status!=='failed'||!codexThreadIdle(thread)||fresh?.turnId!==turnId||fresh.state!=='failed')throw new BridgeError('turn_recovered','执行前复核发现最新失败轮次或原生空闲状态已改变，未追加继续指令。');
      }else{
        if(fresh?.turnId!==turnId||['ready','failed'].includes(fresh.state)||Date.now()-fresh.lastProgressAt<RECENT_PROGRESS_MS)throw new BridgeError('turn_recovered','执行前复核发现 Codex 已有新进展，或这一轮已经变化，未中断。');
        this.store.setSetting('codexRecoveryFence:'+peer.id,{sessionId:peer.sessionId,endpointEpoch:endpoint.epoch,pairId:pair.id,turnId});
        try{await rpc.request('turn/interrupt',{threadId:peer.sessionId,turnId},{mutation:true,timeout:10000,beforeSend:guard});}
        catch(error){if((error as {uncertain?:boolean}).uncertain===false)this.store.setSetting('codexRecoveryFence:'+peer.id,null);throw error;}
        const deadline=Date.now()+10000;
        while(true){
          const result={thread:await readCodexThread(rpc,peer.sessionId!,{turnId,timeout:3000})},turn=result.thread?.turns?.find((t:any)=>t.id===turnId);
          if(turn?.status==='interrupted')break;
          if(turn?.status&&turn.status!=='inProgress')throw new BridgeError('turn_recovered','这一轮已自行结束，未追加继续指令。');
          if(Date.now()>=deadline)throw new DeliveryError('recovery_uncertain','没能确认这一轮已中断；不会重复中断，也不会重发任务，请用 agybridge status 查看。',true);await delay(100);
        }
      }
      guard();
      const noticeId=randomUUID();
      const request:TurnRecoveryNotice={...response,notice_id:noticeId,action:failed?'continue_failed':'interrupt_stalled',providerIssue:!!providerBlocked(health)};
      this.store.transaction(()=>{
        if(failed)this.store.setSetting(failedKey,{sessionId:peer.sessionId,turnId,noticeId,requestId,requestedAt:Date.now()});
        this.deliveryHealth.enqueue(pair.id,peer.id,{id:noticeId,source:'turn_health',state:'pending',kind:'explicit_recovery',scope:this.runtimeHealth.noticeScope(pair,peer),...(failed?{factKey:'explicit_failed:'+peer.sessionId+':'+turnId}:{}),message:(failed?`The user explicitly requested recovery after failed native turn ${turnId}${health.modelRequest?' ('+modelRequestText(health.modelRequest)+')':''}. This does not repair the model provider. `:'Explicit recovery after a stalled turn. ')+'Continue the existing authorized task in this same session. First inspect partial file changes and existing command sessions; a command may still be running or may have completed. Do not rerun completed mutations/tests or resend prior messages. Report any uncertainty and continue from durable state.'});
        this.store.setSetting(resultKey,this.turnRecoveryReceipt(request,'pending'));
      });
      queued=request;
      const current=this.store.updatePeer(peer.id,{state:'ready'});
      this.codexDirect.nativeReady(current,endpoint,pair.id);
      releaseRestart();
      await this.signalCodexWake(current,endpoint);
      const result=this.turnRecoveryReceipt(request,this.deliveryHealth.noticeState(pair.id,peer.id,noticeId));
      this.store.setSetting(resultKey,result);
      return result;
    }catch(error){
      const uncertain=error instanceof DeliveryError&&error.uncertain,detail=describeError(error);
      if(queued){
        const result=this.turnRecoveryReceipt(queued,this.deliveryHealth.noticeState(pair.id,peer.id,queued.notice_id),detail,uncertain);
        this.store.setSetting(resultKey,result);
        if(!uncertain)return result;
      }else this.store.setSetting(resultKey,{...response,state:uncertain?'uncertain':'stopped',error:detail});
      throw error;
    }
    finally{releaseRestart();queueMicrotask(()=>void this.pump());}
  }
  private restartTarget(selector:RestartSelector|string={}):{pair:Pair|undefined;peer:Peer}{
    const input=typeof selector==='string'?{session_id:selector}:selector,sessionId=input.session_id;
    if(input.partner){
      if((input.native?.host??input.actor?.host)!=='agy')throw new BridgeError('partner_context_required','--partner 只能从搭档 AGY 的原生窗口执行，不能由 Codex 自重启或从外部终端选择其他配对。');
      const pair=this.targetPair({actor:input.actor,native:input.native}),caller=this.store.peer(pair.agy),peer=this.store.peer(pair.codex);
      if(!['root','fork'].includes(caller.kind)||input.actor?.via)throw new BridgeError('partner_context_required','仅独立的 AGY 主会话可重启当前搭档。');
      if(input.peer_id&&input.peer_id!==peer.id||input.pair_id&&input.pair_id!==pair.id||sessionId&&sessionId!==peer.sessionId)throw new BridgeError('session_changed','预检后的搭档或配对已经变化，未执行重启。');
      if(peer.owner!=='nxbridge')throw new BridgeError('unowned_runtime','当前搭档由用户窗口管理，不能由 AI 自动重启；请告知用户在原窗口恢复原会话。');
      if(!peer.sessionId||!['root','fork'].includes(peer.kind))throw new BridgeError('invalid_restart_target','当前搭档没有可恢复的独立 Codex 会话。');
      return{pair,peer};
    }
    const direct=input.peer_id?this.store.peer(input.peer_id):undefined,selected=!direct&&sessionId?this.store.find('codex',sessionId):undefined;
    if(sessionId&&!direct&&!selected)throw new BridgeError('session_missing','指定的 Codex 会话未登记，未选择其他配对。');
    const pair=direct?this.targetPair(input):selected?this.store.pairFor(selected.id):Object.keys(input).length||this.store.pairs().length?this.targetPair(input):undefined,peer=direct?.host==='codex'?direct:selected??(pair?this.store.peer(pair.codex):undefined);
    if(!peer?.sessionId)throw new BridgeError('session_missing','没有可选择的 Codex 会话；请通过 --session 指定已登记的原会话 ID。');
    if(direct&&direct.host!=='codex'&&sessionId&&peer.sessionId!==sessionId)throw new BridgeError('session_changed','指定会话与重启目标不一致，未执行重启。');
    if(selected&&input.pair_id&&input.pair_id!==pair?.id)throw new BridgeError('session_changed','预检后的会话、成员或配对已经变化，未执行重启。');
    if(!['root','fork'].includes(peer.kind))throw new BridgeError('invalid_restart_target','只能重启独立的 Codex 主会话或 fork，不能重启子代理。');
    return{pair,peer};
  }
  private async refreshCodexSubagents(root?:Peer,runtime?:Endpoint):Promise<void>{
    const peers=this.store.peers(),endpoints=this.store.endpoints();
    const observations:Promise<unknown>[]=[];
    for(const peer of peers)if(peer.host==='codex'&&peer.kind==='subagent'&&this.enabled(peer.id))
      for(const endpoint of endpoints.filter(ep=>ep.peerId===peer.id&&ep.active&&ep.mode==='app-server'&&(!runtime||ep.address===runtime.address))){
        const current=()=>!this.stopped&&this.enabled(peer.id)&&this.store.getPeer(peer.id)?.sessionId===peer.sessionId
          &&this.store.endpoints(peer.id).some(ep=>ep.epoch===endpoint.epoch&&ep.active&&ep.address===endpoint.address&&ep.pid===endpoint.pid&&ep.procStart===endpoint.procStart&&ep.runtimeId===endpoint.runtimeId);
        observations.push(this.pumpStage('subagent_observe:'+peer.id,async()=>{
          if((!runtime||!codexRuntimeEndpoint(endpoint,runtime))&&endpoint.pid&&endpoint.procStart&&await ownedProcessState({pid:endpoint.pid,startedAt:endpoint.procStart})==='dead'){
            if(current()){this.store.deactivate(peer.id,endpoint.epoch);if(!this.store.endpoint(peer.id))this.store.updatePeer(peer.id,{state:'offline'});}
            return;
          }
          if(root&&(!runtime||!codexRuntimeEndpoint(endpoint,runtime)||!codexRuntimeChild(root,peer,runtime,peers,endpoints)))return;
          if(current())await this.adapters.codex.observe(peer,endpoint);
        }));
      }
    await Promise.all(observations);
  }
  private codexRestartChildren(peer:Peer,runtime:Endpoint):Peer[]{
    const peers=this.store.peers(),endpoints=this.store.endpoints(),children=peers.filter(child=>child.id!==peer.id&&codexRuntimeChild(peer,child,runtime,peers,endpoints)),ids=new Set(children.map(child=>child.id));
    if(endpoints.some(ep=>ep.active&&ep.mode==='app-server'&&ep.address===runtime.address&&ep.peerId!==peer.id&&(!codexRuntimeEndpoint(ep,runtime)||!ids.has(ep.peerId))))
      throw new BridgeError('shared_runtime','这个后台还运行着另一个 Codex 会话，未执行重启。');
    return children;
  }
  private restartWakeCandidate(peer:Peer,endpoint:Endpoint,pair:Pair|undefined){
    if(!pair||pair.paused||endpoint.daemon||this.codexWakeWork.has(peer.id))return;
    const scope=this.wakeScope(peer,endpoint,pair),wake=this.codexWake.restartCandidate(peer.id,scope);
    if(!wake)return;
    const current=this.store.endpoint(peer.id);
    if(!current?.active||!endpoint.pid||!endpoint.procStart||current.pid!==endpoint.pid||current.procStart!==endpoint.procStart||current.runtimeId!==endpoint.runtimeId||current.bindingEpoch!==endpoint.bindingEpoch)return;
    if(this.store.pendingCount(peer.id)||this.store.restartUnsettled(peer.id)||this.deliveryHealth.hasPending(pair.id,peer.id)||this.subagentCompletions.pending(peer)||this.subagentCompletions.blocked(peer))return;
    return wake;
  }
  private codexHookConditions(peer:Peer):unknown[]{
    const pair=this.store.pairFor(peer.id),pending=this.store.restartUnsettled(peer.id),unsettled=pending?this.store.message(pending.id):undefined,
      wake=this.codexWake.pending(peer.id);
    return[this.runtime?.generation,peer.state,peer.pauseReason,pair?.id,pair?.paused,this.takeovers.get(peer.id)?.id,
      this.takeoverPermissions.blocksControl(peer.id),hostingRecord(this.store,peer)?.phase,this.profiles.blocks(peer),this.profiles.intent(peer)?.status,
      unsettled?[unsettled.id,unsettled.state,unsettled.attempts,unsettled.updatedAt]:null,
      wake?[wake.scope,wake.anchor,wake.at,wake.turnId]:null,
      this.store.questions(true).filter(question=>question.from===peer.id||question.to===peer.id).map(question=>[question.id,question.status])];
  }
  private requireRestartEndpoint(endpoint:Endpoint|undefined,expected?:CodexRuntimeRoute):asserts endpoint is Endpoint{
    if(!endpoint||endpoint.mode!=='app-server')throw new BridgeError('unowned_runtime','目标没有可核验的独立 App Server，未执行重启；请通过原生方式恢复原会话。');
    if(expected&&!codexRuntimeEndpoint(endpoint,expected,'route'))throw new BridgeError('session_changed','预检后的后台代次已经改变，未执行重启。');
  }
  private restartGuard(peer:Peer,endpoint:Endpoint,pair:Pair|undefined,checkDelivery=true,selector?:RestartSelector,options:{identityMigration?:boolean;beforeReconcile?:boolean;beforeWakeVerification?:boolean;absent?:ReadonlySet<string>;verifiedUnknown?:ReadonlyMap<string,{attempts:number;updatedAt:number}>}={}):void{
    const {identityMigration=false,beforeReconcile=false,beforeWakeVerification=false,absent,verifiedUnknown}=options;
    this.requireEnabled(peer);
    if(selector?.hooks_refresh){
      if(!selector.expected_runtime)throw new BridgeError('runtime_unverified','自动刷新缺少原运行时代次，未停止会话。');
      this.codexHooks.guard(peer,endpoint);
    }
    if(this.takeovers.get(peer.id))throw new BridgeError('foreground_active','接管窗口仍在使用该后台，未重启。');
    if(this.takeoverPermissions.blocksControl(peer.id))throw new BridgeError('restore_unconfirmed','原生权限恢复结果尚待核验，未重启。');
    if(selector?.partner){
      const selected=this.restartTarget(selector);
      if(selected.pair?.id!==pair?.id||selected.peer.id!==peer.id)throw new BridgeError('session_changed','当前 AGY 的搭档已经改变，未执行重启。');
      if(selected.pair!.paused)throw new BridgeError('pair_paused','当前配对已暂停，未执行自动重启。');
      if(this.store.peer(peer.id).state!=='ready')throw new BridgeError('session_busy','搭档尚未就绪，未执行重启。');
      if([selected.pair!.agy,peer.id].some(id=>this.store.bindings.current(id)?.transitioning||this.store.endpoint(id)?.pendingContext))throw new BridgeError('context_transition','配对窗口正在切换上下文，未执行重启。');
      const unsettled=this.store.partnerRestartUnsettled(selected.pair!.id,peer.id,verifiedUnknown,checkDelivery);
      if(unsettled)throw new BridgeError('delivery_unsettled',`发往目标 Codex 的消息 ${unsettled.id} 仍为 ${unsettled.state}，未执行重启。`);
      checkDelivery=false;
    }
    if(!identityMigration){
      const direct=this.codexDirect.status(peer.id),wake=this.codexWake.pending(peer.id);
      if(direct?.attempts.length||direct?.continuation?.uncertain||this.codexWakeWork.has(peer.id)||this.codexWake.inFlight(peer.id)||wake?.attempts&&!(beforeWakeVerification&&this.restartWakeCandidate(peer,endpoint,pair)))throw new BridgeError('delivery_unsettled','目标仍有未确认的注入、续跑或唤醒预约，未执行重启；先核对宿主接收状态，不会自动重发。');
    }
    const current=this.store.peer(peer.id);
    if(this.stopped||current.owner!=='nxbridge'||current.sessionId!==peer.sessionId)throw new BridgeError('session_changed','会话归属或身份已经变化，未执行重启。');
    if(pair&&this.store.pairFor(peer.id)?.id!==pair.id)throw new BridgeError('session_changed','目标配对已经切换或解除，未执行重启。');
    const currentEndpoint=this.store.endpoint(peer.id)??(identityMigration?this.store.endpoints(peer.id).filter(value=>value.mode==='app-server').sort((a,b)=>b.seenAt-a.seenAt)[0]:undefined);
    if(!codexRuntimeEndpoint(currentEndpoint,endpoint,'route')||this.store.endpoints(peer.id).some(e=>e.active&&e.mode==='embedded'))throw new BridgeError('session_changed','目标端点已经变化或接入用户窗口，未执行重启。');
    if(identityMigration?['paused','needsHuman'].includes(current.state):selector?.preserve_pause?!codexOpenRestartEligible(current):!['ready','paused'].includes(current.state))throw new BridgeError('session_busy','目标未处于空闲状态，未执行重启；不会中断任务、问题或审批。');
    if(this.store.questions(true).some(q=>q.from===peer.id||q.to===peer.id))throw new BridgeError('question_pending','目标有挂起问题，未执行重启；请先回答或升级当前问题。');
    const unsettled=!selector?.partner&&(checkDelivery||!identityMigration&&!beforeReconcile)?this.store.restartUnsettled(peer.id,identityMigration?absent:undefined,{verifiedUnknown,checkUnknown:checkDelivery}):undefined;
    if(unsettled)throw new BridgeError('delivery_unsettled',`消息 ${unsettled.id} 仍为 ${unsettled.state}，未执行重启；先核对宿主接收状态，不会自动重发。`);
    for(const child of this.codexRestartChildren(peer,endpoint)){
      if(this.store.endpoints(child.id).some(ep=>ep.active&&codexRuntimeEndpoint(ep,endpoint))&&!['ready','paused','offline'].includes(child.state))
        throw new BridgeError('subagent_active','Codex 还有子代理在运行，未执行重启；等它们结束后再试一次。');
      if(this.store.questions(true).some(question=>question.from===child.id||question.to===child.id))throw new BridgeError('question_pending','子代理有挂起问题，未执行重启；请先处理当前问题。');
      const direct=this.codexDirect.status(child.id),wake=this.codexWake.pending(child.id),childUnsettled=this.store.subagentRestartUnsettled(child.id);
      if(direct?.attempts.length||direct?.continuation?.uncertain||this.codexWake.inFlight(child.id)||wake?.attempts||childUnsettled)throw new BridgeError('delivery_unsettled','子代理仍有未确认的消息、输入或唤醒预约，未执行重启；先核对宿主接收状态，不会自动重发。');
    }
  }
  private restartCodex(selector:RestartSelector={},transport?:{endpoint:Endpoint;options:CodexRestartOptions}):Promise<unknown>{
    const kind=transport?transport.options.lostSocketRecovery?'transport_recovery':'transport_migration':'command';
    return withCodexRestartTiming({kind,brokerGeneration:this.runtime?.generation},timing=>this.store.event('codex.restart.timing',timing),
      ()=>this.restartCodexInner(selector,transport));
  }
  private async restartCodexInner(selector:RestartRequest,transport?:{endpoint:Endpoint;options:CodexRestartOptions}):Promise<unknown>{

    let stopSubmitted=false;
    try{return await this.performCodexRestart(selector,transport,()=>{stopSubmitted=true;});}
    catch(error){
      if(!stopSubmitted&&error instanceof Error)Object.assign(error,{restartPhase:'before_stop'});
      throw error;
    }
  }
  private async performCodexRestart(selector:RestartRequest,transport:{endpoint:Endpoint;options:CodexRestartOptions}|undefined,onStopSubmitted:()=>void):Promise<unknown>{
    const {pair,peer}=timeCodexRestart('target',()=>this.restartTarget(selector));
    const endpoint=this.store.endpoint(peer.id);
    traceCodexRestartTarget(peer,endpoint??transport?.endpoint);
    if(transport&&peer.owner!=='nxbridge')throw new BridgeError('session_changed','原会话已由用户窗口管理，未自动停止。');
    if(peer.owner==='user'){traceCodexRestartHeld('user_window');return{restarted:false,session_id:peer.sessionId,text:manualCodexRestart(peer)};}
    if(this.memberLifecycle.isRestarting(peer.id)||this.memberLifecycle.isRestartChecking(peer.id))throw new BridgeError('restart_in_progress','目标会话正在重启，请勿重复提交。');
    this.requireRestartEndpoint(endpoint,selector.expected_runtime);
    if(transport&&!codexRuntimeEndpoint(endpoint,transport.endpoint,'route'))throw new BridgeError('session_changed','连接迁移前原端点已改变，未自动停止。');
    const verifiedUnknown=new Map<string,{attempts:number;updatedAt:number}>();
    const guard=(checkDelivery=true,beforeReconcile=false)=>timeCodexRestart('guard',()=>this.restartGuard(peer,endpoint,pair,checkDelivery,selector,{verifiedUnknown,beforeReconcile,beforeWakeVerification:!checkDelivery}));
    let wake:ReturnType<Broker['restartWakeCandidate']>;
    const verifyDelivery=async(thread:CodexThread)=>{
      const unknown=this.store.reconcilable(peer.id).map(value=>this.store.message(value.id)).filter(message=>message.state==='unknown'&&(!selector.partner||message.pairId===pair!.id));
      if(unknown.length){
        const absent=await this.verifyCodexRestartHistory(peer,thread,()=>guard(false));
        for(const message of unknown)if(absent.has(message.id))verifiedUnknown.set(message.id,{attempts:message.attempts,updatedAt:message.updatedAt});
      }
      guard(false);
      if(wake&&thread.id===peer.sessionId&&this.restartWakeCandidate(peer,endpoint,pair)&&this.codexWake.settleQuiesced(peer.id,wake))this.pairAnomalies.integration(peer,{pickup:null});
    };
    await timeCodexRestart('refresh_children',()=>this.refreshCodexSubagents(peer,endpoint));guard(false,true);
    if(this.memberLifecycle.isRestarting(peer.id)||this.memberLifecycle.isRestartChecking(peer.id))throw new BridgeError('restart_in_progress','目标会话正在重启，请勿重复提交。');
    const precheck=selector.hooks_refresh?this.memberLifecycle.prepareRestart(peer.id):undefined;
    const releaseRestart=precheck?.release??this.memberLifecycle.beginRestart(peer.id);
    const recordCleanup=(cleanup:McpCleanupReceipt[]|undefined)=>{
      if(cleanup&&this.store.getPeer(peer.id)?.sessionId===peer.sessionId)this.store.faults.sync('mcp_cleanup_record:'+peer.id,()=>recordMcpCleanup(this.store,peer,cleanup.flatMap(receipt=>receipt.survivors)));
    };
    try{
      await timeCodexRestart('wait_pump',()=>this.pumping);
      await timeCodexRestart('wait_preparation',()=>this.memberLifecycle.preparation(peer.id));guard(false,true);
      await timeCodexRestart('reconcile',()=>this.reconcile(peer.id));
      await timeCodexRestart('wake_history',()=>this.observeCodexRestartWakes(peer,endpoint));guard(false);wake=this.restartWakeCandidate(peer,endpoint,pair);
      const custody=()=>{
        const current=this.store.peer(peer.id),currentPair=this.store.pairFor(peer.id);
        if(this.stopped||current.owner!=='nxbridge'||current.sessionId!==peer.sessionId||currentPair?.id!==pair?.id||currentPair?.paused&&!selector.preserve_pause||!this.enabled(peer.id)||pair&&!this.enabled(pair.agy)||this.takeovers.get(peer.id)||this.memberLifecycle.isRetiring(peer.id))throw new BridgeError('session_changed','原生进程退出后配对、会话或归属已改变，未继续自动启动。');
      };
      const stopGuard=(stage?:'prepare')=>timeCodexRestart('guard',()=>this.restartGuard(peer,endpoint,pair,true,selector,{verifiedUnknown,beforeWakeVerification:stage==='prepare'}));
      const result=await this.adapters.codex.restart(peer,endpoint,stopGuard,{...transport?.options,
        profileReadGuard:()=>guard(false),
        onStopSubmitted:()=>{transport?.options.onStopSubmitted?.();if(selector.hooks_refresh&&selector.request_id)this.codexHooks.stopping(selector.request_id);onStopSubmitted();},
        requesterSession:codexRequester(this.store,peer),verifyDelivery,...(precheck?{
          beforeCommit:async()=>{
            precheck.hold();
            await timeCodexRestart('wait_commit_pump',()=>this.pumping);
            await timeCodexRestart('wait_commit_preparation',()=>this.memberLifecycle.preparation(peer.id));guard(false,true);
            if(selector.request_id)this.codexHooks.committing(selector.request_id);
          },
          beforeStop:()=>this.codexHooks.guard(peer,endpoint),beforeLaunch:custody,
        }:{}),...(transport?{beforeLaunch:async()=>{custody();await transport.options.beforeLaunch?.();custody();}}:{})});
      recordCleanup(result.mcpCleanup);
      traceCodexRestartReplacement(undefined,result.pid);
      if(transport)custody();
      return timeCodexRestart('broker_post_ack',()=>{
        if(!selector.preserve_pause&&this.store.peer(peer.id).state==='paused')this.store.updatePeer(peer.id,{state:'ready'});
        this.store.deactivate(peer.id,endpoint.epoch);
        this.pairAnomalies.restarted(this.store.peer(peer.id));if(pair)this.runtimeHealth.refreshNoticeConditions(pair,'codex_restarted');
        this.memberLifecycle.clearBackoff(peer.id);
        this.codexHooks.completed(peer);
        this.store.event('codex.restarted',{peerId:peer.id,sessionId:peer.sessionId,oldPid:result.oldPid,pid:result.pid});
        return{restarted:true,session_id:peer.sessionId,old_pid:result.oldPid,pid:result.pid,notes:result.notes??[],...(result.mcpCleanup?{mcp_cleanup:result.mcpCleanup}:{}),text:`Codex 已用新运行时恢复原会话 ${peer.sessionId}（进程 ${result.oldPid} → ${result.pid}）。历史、模型 ${result.resumed.model} 和推理强度 ${result.resumed.reasoningEffort??'默认'} 保持；后续调用加载当前 MCP、插件和技能。`+(result.notes?.length?'\n'+result.notes.join('\n'):'')};
      });
    }catch(error){
      recordCleanup((error as {mcpCleanup?:McpCleanupReceipt[]}|null)?.mcpCleanup);
      if(error instanceof BridgeError&&error.code==='restart_incomplete'){
        const current=this.store.peer(peer.id);
        if(!transport&&!(selector.preserve_pause&&current.state==='paused'))this.store.updatePeer(peer.id,{state:'paused',pauseReason:'restart_incomplete'});
        else if(current.owner==='nxbridge'&&current.sessionId===peer.sessionId&&current.state!=='paused')this.store.updatePeer(peer.id,{state:'offline',pauseReason:undefined});
      }
      if(!(error instanceof BridgeError))throw new BridgeError('restart_verification_failed','重启过程中出错，没能确认结果（原会话是否已停止以 agybridge status 为准）。原因：'+describeError(error));
      throw error;
    }finally{releaseRestart();queueMicrotask(()=>void this.pump());}
  }
  async dispatch(method:string,raw:unknown,options?:{connected?:()=>boolean}):Promise<unknown>{
    if(this.stopped)throw new BridgeError('stopping','协调器正在关闭，请等待新实例就绪。');
    const startup=this.startupActive&&this.startupServing&&STARTUP_SERVING_METHODS.has(method);
    if(this.startupActive&&!startup)throw new BridgeError('starting','协调器正在恢复，请稍后重试。');
    const receipt=this.handoff==='draining'&&method==='hook.client.ack'&&(raw as {receipt?:string}|null)?.receipt;
    if(this.producersPaused&&!startup&&!(receipt&&this.hookReceipts.has(receipt)))throw new BridgeError(this.stopped?'stopping':'handoff_retry','协调器暂不接受新请求，请重连后重试。');
    return this.dispatchAdmitted(method,raw,options);
  }
  private dispatchAdmitted(method:string,raw:unknown,options?:{connected?:()=>boolean}):Promise<unknown>{
    return this.track(async()=>{
      try{return await this.dispatchRequest(method,raw,options);}
      catch(error){if(['hook','hook.client','hook.client.mcp','hook.client.agy'].includes(method))this.recordHookFailure(raw,error);throw error;}
    });
  }
  private recordHookFailure(raw:unknown,error:unknown):void{
    if(!raw||typeof raw!=='object')return;
    const input=raw as Record<string,unknown>,event=(input.input??input) as Record<string,unknown>,sessionId=event.session_id??event.conversationId;
    if(typeof sessionId!=='string')return;
    const detail=describeError(error),code=String((error as {code?:unknown})?.code??'hook_failed');
    if(['hook_identity_unavailable','process_identity_unknown','native_identity_unavailable','agy_process_missing'].includes(code))return;
    const key=typeof event.context_key==='string'?event.context_key:undefined;
    if(!key){process.stderr.write(`agybridge hook failed (${code}): ${detail}\n`);return;}
    const candidates=this.store.peers().filter(peer=>{
      const endpoint=this.store.endpoint(peer.id),native=endpoint?.native??endpoint;
      return peer.sessionId===sessionId&&endpoint?.active&&key.startsWith(`${native?.pid}:${native?.procStart}:`);
    });
    for(const peer of candidates){
      const settingKey='hookCallFailure:'+peer.id,previous=this.store.setting<{at:number;error:string}>(settingKey);
      if(!previous||previous.error!==detail||Date.now()-previous.at>=60000){
        this.store.setSetting(settingKey,{at:Date.now(),error:detail});
        this.store.event('hook.broker.failed',{peerId:peer.id,sessionId,event:event.hook_event_name??event.hookEventName,code});
        process.stderr.write(`agybridge hook failed (${peer.id}, ${code}): ${detail}\n`);
      }
      this.pairAnomalies.integration(peer,{hookError:detail});
    }
  }
  private async dispatchRequest(method:string,raw:unknown,options?:{connected?:()=>boolean}):Promise<unknown>{
    const actor=(raw as {actor?:Actor}|undefined)?.actor;
    if(actor&&!['status','member.switch'].includes(method)){
      const peer=this.store.resolve(actor);if(peer&&!this.enabled(peer.id)){
        const input=raw as Record<string,unknown>;
        if(method==='hook'&&input.hook_event_name==='UserPromptSubmit'&&isEmbeddedWake(input.prompt))return{continue:false};
        return{...this.offResult(peer),...(method==='receive'||method==='agy.wait'?{messages:[]}:{})};
      }
    }
    this.questions.sweep();
    this.syncLaunchPreferences();
    switch(method){
      case'agy.wait':return this.waitAgyPartner(raw);
      case'hosting.status':{const p=targetSchema.extend({home:text.optional(),cwd:text.optional()}).strict().parse(raw??{}),peer=await this.hostingTarget(p);return{hosting:this.hostingStatus(peer)};}
      case'hosting.adopt':case'hosting.release':{
        const p=targetSchema.extend({home:text.optional(),cwd:text.optional(),terminal_origin:terminalOriginSchema.optional()}).strict().parse(raw??{});if(!p.terminal_origin)throw new BridgeError('user_terminal_required',HOSTING_TERMINAL_MESSAGE);await requireExternalTerminal(p.terminal_origin);
        const peer=await this.hostingTarget(p,method==='hosting.adopt');this.requireEnabled(peer);
        const result=method==='hosting.adopt'?await this.transfers.adopt(peer,p):await this.transfers.release(peer);queueMicrotask(()=>void this.pump());return result;
      }
      case'member.switch':{
        const p=z.object({actor:actorSchema,target:z.enum(['self','partner']),enabled:z.boolean(),user_requested:z.literal(true),origin:z.literal('composer').optional()}).strict().parse(raw),peer=this.actor(p.actor);
        if(p.actor.via||peer.sessionId!==p.actor.sessionId||!['root','fork'].includes(peer.kind))throw new BridgeError('subagent_denied','开关只接受用户明确要求的原生根窗口操作。');
        const pair=this.store.pairFor(peer.id),target=p.target==='self'?peer:pair?this.store.peer(pair[otherHost(peer.host)]):undefined;
        if(!target)throw new BridgeError('unpaired','没有可切换的搭档。');
        if(p.enabled&&p.origin!=='composer')throw new BridgeError('member_enable_human_required','开启必须由用户亲自输入：agybridge on [codex|agy|self]，或在独立终端运行 agybridge on <宿主> --member <成员 ID>。');
        return this.switchMember(target,p.enabled);
      }
      case'member.switch.terminal':{
        const p=targetSchema.extend({host,enabled:z.boolean(),terminal_origin:terminalOriginSchema.optional()}).strict().parse(raw);
        await requireExternalTerminal(p.terminal_origin);
        const peer=p.peer_id?this.store.peer(p.peer_id):p.session_id?this.store.find(p.host,p.session_id):this.store.peer(this.targetPair(p)[p.host]);
        if(!peer||peer.host!==p.host)throw new BridgeError('target_mismatch','目标成员与指定宿主不符。');return this.switchMember(peer,p.enabled);
      }
      case'launch.status':return launchStatus(this.home,this.config);
      case'launch.capture':{
        const capture=z.object({host,sessionId:text,nativePid:z.number().int().positive(),nativeGeneration:text,sourcePid:z.number().int().positive(),sourceGeneration:text,env:z.record(z.string(),z.string()),force:z.boolean().optional()}).parse(raw);
        const matches=this.store.peers().filter(p=>p.host===capture.host&&p.sessionId===capture.sessionId&&this.store.endpoints(p.id).some(e=>{const native=e.native??e;return native.pid===capture.nativePid&&native.procStart===capture.nativeGeneration;})),peer=matches.length===1?matches[0]:undefined;if(!peer||!this.enabled(peer.id)||!['root','fork'].includes(peer.kind))return{captured:false};
        const owned=peer.owner==='nxbridge'||ownedProcesses(this.home).records.some(record=>ownedRecordMatchesGeneration(record,{pid:capture.nativePid,startedAt:capture.nativeGeneration}));
        const endpoint=this.store.endpoint(peer.id);if(endpoint?.daemon){const observation=await captureDaemonLaunch(this.home,peer,endpoint);this.memberLifecycle.launchInputsChanged(peer.id);if(observation)queueMicrotask(()=>void this.pump());return{captured:!!observation,kind:'daemon'};}
        const result=await this.captureLaunch(this.home,capture,peer,endpoint?.pid,{owned});
        const current=this.store.endpoint(peer.id);
        if(this.enabled(peer.id)&&endpoint&&current?.epoch===endpoint.epoch&&current.bindingEpoch===endpoint.bindingEpoch&&this.store.peer(peer.id).sessionId===peer.sessionId)this.store.saveEndpoint({...current,configHome:result.configHome,...(result.profile?{launchProfileId:result.profile.id}:{})});
        if(!result.cached){this.memberLifecycle.launchInputsChanged(peer.id);this.store.event('launch.capture',{peerId:peer.id,owned:result.owned,profile:result.profile?profileMetadata(result.profile):null});queueMicrotask(()=>void this.pump());}
        return{captured:!!result.profile,owned:result.owned};
      }
      case'ping':{const routes=[...this.startupRoutes.status(),...this.turnEnds.startupStatus()];if(this.stopped)throw new BridgeError('stopping','协调器正在关闭，请等待新实例就绪。');return{...(routes.length?{routeRecovery:routes}:{}),version:VERSION,pid:process.pid,...(this.store.faults.status().some(row=>row.degraded)?{degraded:this.store.faults.status().filter(row=>row.degraded)}:{}),...(this.origin?{origin:this.origin}:{}),...(this.runtime?{runtime:this.runtime}:{})};}
      case'config.model':{const p=z.object({actor:actorSchema,input:modelConfigurationSchema}).strict().parse(raw),session=this.configurationSession(p.actor);return this.configuration.model(session,p.input);}
      case'routing.profile':{const p=z.object({actor:actorSchema,input:routingProfileSchema.optional()}).strict().parse(raw);return this.handleRoutingProfile(p.actor,p.input??{action:'get'});}
      case'routing.admin':{const p=z.object({input:routingProfileSchema.optional(),peer_id:text.optional(),pair_id:text.optional(),session_id:text.optional(),host:host.optional()}).strict().parse(raw);return this.handleRoutingAdmin(p);}
      case'config.human.refused':{
        const p=z.object({actor:actorSchema,origin:z.string().max(64),surfaces:z.array(z.string().max(64)).max(8),command:z.enum(['config','pair','switch']).optional()}).strict().parse(raw),peer=this.actor(p.actor);
        this.store.event('config.human.refused',{peerId:peer.id,sessionId:peer.sessionId,origin:p.origin,surfaces:p.surfaces,command:p.command??'config'});return{recorded:true};
      }
      case'config.human':{
        const p=z.object({actor:actorSchema,origin:z.literal('composer'),args:z.array(z.string())}).strict().parse(raw);
        const session=this.configurationSession(p.actor);return this.configuration.human(session,p.args);
      }
      case'register':{
        const input=registerSchema.extend(profileSchema.shape).extend({ownedLaunch:z.object({peerId:z.string().uuid(),launchId:z.string().uuid()}).optional(),endpoint:registerSchema.shape.endpoint.extend({nativeHealth:nativeHealthSchema.optional()}),expectedBinding:actorSchema.shape.binding,boundaryStartedAt:z.number().finite().optional(),mcpInteraction:z.literal(true).optional()}).parse(raw);
        const peer=await this.register(input);
        const activeEndpoint=this.store.endpoint(peer.id);
        if(input.endpoint.nativeHealth&&activeEndpoint)this.turnEnds.native(peer,activeEndpoint.nativeHealth);
        if(input.mcpInteraction&&peer.host==='agy'&&this.enabled(peer.id)){this.pairAnomalies.integration(peer,{mcp:true});const pair=this.store.pairFor(peer.id);if(pair)this.pairAnomalies.observe(pair,peer,this.runtimeHealth.peerHealth(peer),this.communicationTips.syncReminder(peer,this.config.syncTipMinutes),'mcp_register');}
        return peer;
      }
      case'window.pending':{
        const p=z.object({window:z.object({host:z.literal('codex'),configHome:text,pid:z.number().int().positive(),procStart:text}),cwd:text,sessionId:z.string().uuid().optional(),bridge:processSchema}).strict().parse(raw);
        const disabled=disabledMember(this.home,{...p.window,sessionId:p.sessionId});if(disabled)return memberOffResultFor({host:disabled.host,id:disabled.peerId});
        if((await probeProcesses([p.window]))[0]!=='alive')throw new BridgeError('process_identity_unknown','启动窗口的进程代次尚未核验，未加入候选。');
        return registerPendingCodex(this.store,p);
      }
      case'mcp.register':{
        const {context_key,agyLs,...registration}=mcpRegisterSchema.extend({agyRootConfirmed:z.literal(true).optional()}).parse(raw),input:RegisterInput={...registration,...(context_key?{hookContextKey:context_key}:{})};
        if(input.host==='agy'&&agyLs){
          this.agyConversations.observe({pid:input.endpoint.pid,procStart:input.endpoint.procStart,sessionId:input.sessionId,ls:agyLs});
          const paired=this.store.peers().find(p=>p.host==='agy'&&p.sessionId===input.sessionId&&this.store.pairFor(p.id));
          if(paired)void this.agyConversations.syncPairedBestEffort({pid:input.endpoint.pid,procStart:input.endpoint.procStart,sessionId:input.sessionId},true);
        }
        if(input.host==='codex'){
          const child=this.store.peers().find(peer=>peer.host==='codex'&&peer.sessionId===input.sessionId&&peer.kind==='subagent');
          if(child){input.kind='subagent';input.parentId=child.parentId??undefined;}
        }else if(input.host==='agy'){
          const subagent=this.resolveAgySubagentRegistration(input);
          if(subagent){
            input.kind='subagent';
            if(subagent.parentId)input.parentId=subagent.parentId;
            input.contextStart=false;
          }
        }
        const disabled=this.disabledRegistration(input);if(disabled)return disabled;
        const owned=await managedCodexRegistration(this.store,this.home,input,(runtime,id)=>this.adapters.codex.inspectThread(runtime,id));if(owned)return owned;
        const managedCodexChecked=input.host==='codex';
        if(input.endpoint.daemon){
          const endpoint=input.endpoint;
          if(input.host!=='codex'||!endpoint.configHome||!endpoint.pid||!endpoint.procStart)throw new BridgeError('unverified_identity','daemon 登记缺少原生进程与配置目录。');
          const prior=this.store.bindings.get(windowKey({host:'codex',configHome:endpoint.configHome,pid:endpoint.pid,procStart:endpoint.procStart,threadId:input.sessionId}));
          const verified=await this.daemons.registration(endpoint.configHome,{pid:endpoint.pid,procStart:endpoint.procStart},input.sessionId,input.contextStart);
          return this.register({...verified,permission:input.permission,replyContract:input.replyContract,hookContextKey:context_key,...(prior?.active?{boundaryStartedAt:input.boundaryStartedAt}:{}),contextStart:input.contextStart,contextReason:input.contextReason,endpoint:{...verified.endpoint,...(endpoint.codexPermission?{codexPermission:endpoint.codexPermission}:{}),daemon:{...verified.endpoint.daemon!,...(endpoint.daemon!.sandbox?{sandbox:endpoint.daemon!.sandbox}:{}),...(endpoint.daemon!.approval?{approval:endpoint.daemon!.approval}:{}),...(endpoint.daemon!.autoReview===undefined?{}:{autoReview:endpoint.daemon!.autoReview})},...(endpoint.bridge?{bridge:endpoint.bridge}:{})}});
        }
        const sameSession=this.store.peers().filter(p=>p.host===input.host&&p.sessionId===input.sessionId);
        await this.restoreOwnedCodexIngress(input,sameSession);
        if(input.host==='codex'&&input.endpoint.mode==='embedded'&&input.endpoint.processKind===undefined&&sameSession.some(p=>!this.store.bindings.current(p.id)&&this.store.endpoints(p.id).some(e=>{const native=e.native??e;return e.active&&e.mode==='app-server'&&native.pid===input.endpoint.pid&&native.procStart===input.endpoint.procStart&&native.pid&&native.procStart;})))input.endpoint.processKind='app-server';
        const window=registrationWindow(input),bound=window?this.store.bindings.get(windowKey(window)):undefined;
        const guiSurface=input.endpoint.nativeSession?.surface==='gui';
        const matches=sameSession.filter(p=>guiSurface
          ?this.store.endpoints(p.id).some(e=>{const native=e.native??e;return e.active&&native.pid===input.endpoint.pid&&native.procStart===input.endpoint.procStart&&(!e.nativeSession?.surface||e.nativeSession.surface==='gui');})
          :input.endpoint.processKind!=='app-server'||!this.store.bindings.current(p.id)&&this.store.endpoints(p.id).some(e=>{const native=e.native??e;return native.pid===input.endpoint.pid&&native.procStart===input.endpoint.procStart;}));
        let existing=bound?.active?this.store.peer(bound.peerId):matches.length===1?matches[0]:undefined;
        if(!existing&&input.endpoint.processKind==='app-server'){
          const routes=sameSession.filter(p=>!this.store.bindings.current(p.id));
          if(routes.length===1&&this.store.endpoints(routes[0]!.id).some(e=>e.active&&(e.mode==='app-server'||e.mode==='agy-acp')&&!(e.native??e).pid))existing=routes[0];
          else if(routes.length===1&&input.host==='agy'&&this.store.endpoints(routes[0]!.id).some(e=>e.active&&e.mode==='agy-acp'))existing=routes[0];
          else if(routes.length)throw new BridgeError('ambiguous_context','无法将原生调用唯一关联到现有后台路由，请重新加载插件并核对运行时。');
        }
        if(existing&&!window&&this.store.endpoints(existing.id).some(e=>(e.mode==='app-server'||e.mode==='agy-acp')&&e.active)){
          const endpoint=this.store.endpoint(existing.id)!;
          if(input.endpoint.pid&&input.endpoint.procStart)this.configurationWindows.set(existing.id,{epoch:endpoint.epoch,pid:input.endpoint.pid,procStart:input.endpoint.procStart});
          if(input.host==='codex'&&input.endpoint.mode==='embedded'&&input.endpoint.pid&&input.endpoint.procStart)this.store.saveEndpoint(observeCodexPermission({...endpoint,native:{pid:input.endpoint.pid,procStart:input.endpoint.procStart},...(input.endpoint.bridge?{bridge:input.endpoint.bridge}:{})},existing.sessionId,input.endpoint.codexPermission??{},'mcp'));
          if(input.host==='agy'&&endpoint.mode==='agy-acp'&&input.endpoint.mode==='agy-acp'&&
            input.endpoint.pid&&input.endpoint.procStart&&endpoint.pid===input.endpoint.pid&&endpoint.procStart===input.endpoint.procStart&&
            endpoint.configHome&&input.endpoint.configHome&&sameDirectory(endpoint.configHome,input.endpoint.configHome)){
            const previous=endpoint.nativeSession,session=mergeAgyNativeSession(previous,input);
            if(session&&(session.artifactsDir!==previous?.artifactsDir||session.transcriptPath!==previous?.transcriptPath||session.transcriptPathFallback!==previous?.transcriptPathFallback))this.store.saveEndpoint({...endpoint,nativeSession:session});
          }
          if(input.replyContract===1)this.store.adoptReplyContract(existing.id,'mcp');
          if(input.endpoint.codexPermission&&input.endpoint.pid&&input.endpoint.procStart){const permission=daemonPermission(this.store.endpoint(existing.id)!.codexPermission??{});if(permission!=='unknown')this.store.updatePeer(existing.id,{permission});}
          else if(input.permission&&input.permission!=='unknown')this.store.updatePeer(existing.id,{permission:input.permission});
          return this.store.peer(existing.id);
        }
        return this.register(input,{managedCodexChecked});
      }
      case'context.end':{const p=z.object({actor:actorSchema,reason:z.enum(['reset','switch','fork','unknown']).optional()}).parse(raw);const ended=this.store.endContext(p.actor,p.reason);return{ended};}
      case'context.lookup':{
        const p=z.object({host,configHome:text,pid:z.number().int().positive(),procStart:text,session_id:text,threadId:text.optional(),boundary_started_at:z.number().finite()}).parse(raw),binding=this.store.bindings.get(windowKey(p));
        if(!binding?.active||binding.transitioning||binding.sessionId!==p.session_id||!this.store.bindings.acceptsBoundary(binding,p.session_id,p.boundary_started_at))return{};
        return{binding:{key:binding.key,epoch:binding.epoch}};
      }
      case'peer.state':return this.peerState(z.object({actor:actorSchema,state:z.enum(['ready','busy','needsHuman','offline','paused'])}).extend(profileSchema.shape).parse(raw));
      case'peer.prompt':{
        const p=z.object({actor:actorSchema}).extend(humanPromptSchema.partial().shape).parse(raw),peer=this.actor(p.actor);
        if(p.actor.sessionId!==peer.sessionId)throw new BridgeError('subagent_denied','子代理不能恢复根会话。');
        if(p.human_origin&&p.human_turn_id&&p.human_input_at!==undefined&&peer.host==='agy')this.turnEnds.human(peer,p.human_turn_id,p.human_input_at);
        this.store.updatePeer(peer.id,{state:'busy',activityAt:Date.now()});queueMicrotask(()=>void this.pump());return{resumed:true};
      }
      case'peer.turn.stop':{
        const p=turnStopSchema.extend({actor:actorSchema}).parse(raw),peer=this.actor(p.actor);
        if(peer.host!=='agy'||p.actor.sessionId!==peer.sessionId||p.actor.via)throw new BridgeError('subagent_denied','停止判断只接受当前 AGY 根轮次。');
        const health=this.runtimeHealth.peerHealth(peer);
        if(p.stop_hook_active){
          const confirmed=(!health||health.turnId===p.turn_id)&&this.turnEnds.confirmStop(peer,p.turn_id);
          return{confirmed,...(!confirmed?{stale:true}:{})};
        }
        if(!health||health.turnId!==p.turn_id||['ready','failed'].includes(health.state)||p.deadline_at===undefined)return{};
        const result=this.turnEnds.checkStop(peer,p);
        if(result.block){
          this.store.updatePeer(peer.id,{state:'busy'});
          const endpoint=this.store.endpoint(peer.id);if(endpoint)this.store.saveEndpoint({...endpoint,nativeBackground:{observedAt:Date.now()}});
        }
        return result;
      }
      case'peer.turn.completed':{
        const p=turnCompletedSchema.extend({actor:actorSchema}).parse(raw),peer=this.actor(p.actor);
        if(peer.host!=='agy'||p.actor.sessionId!==peer.sessionId||p.actor.via)throw new BridgeError('subagent_denied','完成事实只接受当前 AGY 根轮次。');
        const health=this.runtimeHealth.peerHealth(peer);
        if(health?.turnId!==p.turn_id||health.state!=='ready'||health.completion!==undefined&&health.completion!=='completed'||p.background.tasks!==0||p.background.crons!==0)
          return{recorded:false,...(health&&health.lastEventAt>=p.completed_at&&(health.turnId!==p.turn_id||health.state==='failed'||['failed','interrupted'].includes(health.completion??''))?{stale:true}:{})};
        this.turnEnds.complete(peer,{turnId:p.turn_id,completedAt:p.completed_at,stats:p.stats,interventions:p.interventions});
        queueMicrotask(()=>void this.pump());return{recorded:true};
      }
      case'ref.expand':{const p=z.object({actor:actorSchema,text}).parse(raw);return{text:this.references.expand(this.actor(p.actor),p.text)};}
      case'tip.agent':{const p=z.object({actor:actorSchema,text}).parse(raw),peer=this.actor(p.actor);return{tip:this.runtimeHealth.communicationTip(peer,p.text,'agent',p.actor)};}
      case'tip.sync':{
        const p=z.object({actor:actorSchema,usage:z.object({tokens:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),observedAt:z.number().finite().nonnegative()}).optional(),compaction:z.object({id:z.string().min(1).max(256),at:z.number().finite().nonnegative()}).optional()}).parse(raw),peer=this.actor(p.actor);
        if(p.actor.sessionId!==peer.sessionId||p.actor.via)return{};
        if(p.compaction)this.communicationTips.cooperation.compacted(peer,p.compaction.id,p.compaction.at);
        if(p.usage)this.communicationTips.cooperation.usage(peer,{tokens:p.usage.tokens,at:p.usage.observedAt});
        return{tip:!providerBlocked(this.runtimeHealth.peerHealth(peer))?this.communicationTips.syncTip(peer,this.config.syncTipMinutes):undefined};
      }
      case'ref.capture':{const p=z.object({actor:actorSchema,agent_id:text,text}).parse(raw),peer=this.actor(p.actor);if(peer.sessionId!==p.actor.sessionId)throw new BridgeError('subagent_denied','最终答案必须由根会话登记。');this.references.capture(peer,p.agent_id,p.text);return{recorded:true};}
      case'question.create':{
        const p=z.object({actor:actorSchema,questions:z.unknown(),turn_id:z.string().optional(),tool_use_id:z.string().optional(),task_message_id:z.string().optional(),partner_role:partnerRoleSelectorSchema.optional(),phase:orchestratorPhaseSchema.optional()}).parse(raw);
        const routed=p.actor.host==='agy'?this.resolveAgyTarget(p.actor,p.partner_role,p.phase):{actor:p.actor,role:undefined as PartnerRole|undefined,phase:undefined as OrchestratorPhase|undefined};
        const {sender,pair}=this.pairedSender(routed.actor,undefined,false,routed.role);
        const value=this.store.transaction(()=>{
          const rootEndpoint=this.store.endpoint(this.store.agyRootId(sender.id));
          const foreground=sender.host==='agy'&&!routed.actor.via&&sender.sessionId===routed.actor.sessionId&&rootEndpoint?.mode==='agy-tui';
          const previous=foreground&&this.store.questionByCall(JSON.stringify([sender.id,routed.actor.sessionId,routed.actor.binding?.epoch??null,routed.actor.callId]));
          const result=this.questions.create(pair,sender,routed.actor,p);
          if(foreground&&!previous&&typeof result.request_id==='string'){
            const record:AgyAwaitReply={pairId:pair.id,kind:'question',id:result.request_id,at:Date.now()};
            this.store.setSetting('agyAwaitReply:'+sender.id,record);
            if(routed.phase==='plan'||sender.orchestratorRole==='plan')this.store.setSetting('agyPlanAwait:'+sender.id,record);
          }
          return result;
        });
        const target=this.store.peer(pair[otherHost(sender.host)]);
        if(target.host==='agy'&&this.hasAgyWaiter(target.id))queueMicrotask(()=>void this.wakeAgyWaiter(target.id));
        queueMicrotask(()=>void this.pump());return value;
      }
      case'question.get':case'question.wait':case'question.cancel':{
        const p=z.object({actor:actorSchema,request_id:text,form_lease:text.optional(),handoff:z.literal(1).optional()}).parse(raw);
        const effectiveActor=this.agyQuestionActor(p.actor,p.request_id);
        const peer=method==='question.cancel'?this.partnerActor(effectiveActor):this.actor(effectiveActor);
        return method==='question.wait'?this.questions.wait(peer,p.request_id,p.handoff===1):method==='question.cancel'?this.questions.cancel(peer,p.request_id,p.form_lease):this.questions.view(peer,p.request_id);
      }
      case'question.cancel_turn':{const p=z.object({actor:actorSchema,turn_id:z.string().optional()}).parse(raw),peer=this.partnerActor(p.actor);for(const q of this.store.questions(true))if((q.from===peer.id&&(!p.turn_id||q.turnId===p.turn_id))||(q.to===peer.id&&q.status==='awaiting_user'))this.questions.cancel(peer,q.id);return{cancelled:true};}
      case'question.answer':case'question.answer_user':{
        const p=z.object({actor:actorSchema,input:z.unknown(),form_lease:text.optional()}).parse(raw);
        const reqId=typeof (p.input as {request_id?:unknown}|null)?.request_id==='string'?(p.input as {request_id:string}).request_id:undefined;
        const effectiveActor=reqId?this.agyQuestionActor(p.actor,reqId):p.actor;
        const value=this.questions.answer(this.partnerActor(effectiveActor),effectiveActor,p.input,method==='question.answer_user',p.form_lease);
        if(p.actor.host==='codex'&&reqId){
          try{const q=this.store.question(reqId);if(this.hasAgyWaiter(q.from))queueMicrotask(()=>void this.wakeAgyWaiter(q.from));}catch{/* ignore */}
        }
        queueMicrotask(()=>void this.pump());return value;
      }
      case'send':{
        const p=z.object({actor:actorSchema,message:text,in_reply_to:z.string().optional(),auto_reply_to:z.string().optional(),auto_reply_text:z.string().optional(),reply_expected:z.boolean().optional(),partner_role:partnerRoleSelectorSchema.optional(),agy_phase:orchestratorPhaseSchema.optional(),phase:orchestratorPhaseSchema.optional()}).parse(raw);
        const {phase,...rest}=p;
        return this.runtimeHealth.trackHealth(this.sendWithHealth({...rest,...(p.agy_phase??phase?{agy_phase:p.agy_phase??phase}:{})}));
      }
      case'pair.selection.get':case'pair.selection.refresh':{
        const p=z.object({actor:actorSchema,selection_id:text}).parse(raw);
        const effectiveActor=this.agySelectionActor(p.actor,p.selection_id),peer=this.actor(effectiveActor);
        await this.syncPendingWindows();
        if(method==='pair.selection.refresh'){await this.refreshDeletedHistory(peer);refreshRestoreObservations(this.store);await this.store.selections.verifyCandidateHistories(this.actor(effectiveActor));}
        return method==='pair.selection.refresh'?this.store.selections.refresh(effectiveActor,p.selection_id,this.config):this.store.selections.view(effectiveActor,p.selection_id,this.config);
      }
      case'pair.selection.commit':{
        const parsed=z.object({actor:actorSchema,selection_id:text}).passthrough().parse(raw);
        const effectiveActor=this.agySelectionActor(parsed.actor,parsed.selection_id);
        return this.selectionResolver.commitSelection({...parsed,actor:effectiveActor});
      }
      case'partner.profile':return this.partnerProfile(raw);
      case'pair.selection.resolve':{
        const parsed=z.object({actor:actorSchema,selection_id:text}).passthrough().parse(raw);
        const effectiveActor=this.agySelectionActor(parsed.actor,parsed.selection_id);
        return this.selectionResolver.resolveSelection({...parsed,actor:effectiveActor});
      }
      case'pair.code':{
        const p=z.object({actor:actorSchema,partner_role:partnerRoleSelectorSchema.optional()}).parse(raw),base=this.actor(p.actor);
        if(!['root','fork'].includes(base.kind)||p.actor.via)throw new BridgeError('subagent_denied','只有当前原生主窗口可以打开搭档选择。');
        const routed=base.host==='agy'?this.resolveAgyTarget(p.actor,p.partner_role):{peer:base,actor:p.actor};
        await this.syncPendingWindows();await this.refreshDeletedHistory(routed.peer);refreshRestoreObservations(this.store);await this.store.selections.verifyCandidateHistories(routed.peer);
        return this.store.selections.create(routed.peer,routed.actor,this.config);
      }
      case'pair.code.commit':{const p=z.object({actor:actorSchema,code:z.string().regex(/^\d{4}$/),origin:z.literal('composer')}).parse(raw);return this.pairCode(p.actor,p.code);}
      case'pair.inventory':{await this.syncPendingWindows();const previous_partners=await this.store.selections.previousPartners();return{pairs:this.store.pairs().map(pair=>({...pair,agy:this.store.peer(pair.agy),codex:this.store.peer(pair.codex)})),members:this.store.selections.inventory(),previous_partners};}
      case'pair.restore':{const p=z.object({pair_id:text}).strict().parse(raw);return this.restoreLostPair(p.pair_id);}
      case'health.monitor':return this.runtimeHealth.trackHealth(this.monitorSession(raw).catch(error=>{throw preSubmitError(error,'health.monitor','prepare');}));
      case'status':{const p=z.object({actor:actorSchema.optional(),model_view:z.boolean().optional(),partner_role:partnerRoleSelectorSchema.optional(),phase:orchestratorPhaseSchema.optional()}).parse(raw??{}),status=this.status(p.actor,{partnerRole:p.partner_role,phase:p.phase}) as Record<string,unknown>;if(!p.actor&&!this.startupActive&&!this.startupRoutes.status().length){const [retirements,launches,processes]=await Promise.all([retirementViews(this.home,this.memberLifecycle.retirements()),verifiedLaunchStatus(this.home,this.config),processOwnershipSummary(this.home)]);(status.capabilities as Record<string,unknown>).retirements=retirements;return{...status,launches,processes};}return p.model_view&&p.actor?modelStatus(status):status;}
      case'receive':{
        const parsed=z.union([
          actorSchema.transform(actor=>({actor,partner_role:undefined as PartnerRoleSelector|undefined})),
          z.object({actor:actorSchema,partner_role:partnerRoleSelectorSchema.optional()}).strict(),
        ]).parse(raw);
        const {actor,partner_role}=parsed,result=this.receive(actor,partner_role) as Record<string,unknown>;
        if(result.status==='paused'||result.status==='automatic'||result.status==='held'&&result.partner_profile)return result;
        const receiver=this.actor(actor);
        const notices:RuntimeNotice[]=[];
        if(receiver.host==='agy'){
          const root=this.store.peer(this.store.agyRootId(receiver.id));
          for(const member of this.store.agyFamilyPeers(root.id)){
            if(partner_role&&partner_role!=='auto'&&(partner_role==='plan'?member.orchestratorRole!=='plan':!!member.slotOf))continue;
            const slotActor=member.id===root.id?actor:this.projectAgyActorForPeer(actor,member.id);
            notices.push(...await this.runtimeHealth.prepareNotices(slotActor));
          }
        }else{
          notices.push(...await this.runtimeHealth.prepareNotices(actor));
          if(!this.store.pendingCount(receiver.id)){this.codexWake.clear(receiver.id);this.pairAnomalies.integration(receiver,{pickup:null});}
        }
        return{...result,...(notices.length?{notices:notices.map(n=>({notice_id:n.id,source:n.source??'runtime_monitor',message:n.message}))}:{})};
      }
      case'checkpoint':{const p=z.object({actor:actorSchema,input:z.unknown()}).strict().parse(raw);return this.recovery.checkpoint(p.actor,p.input);}
      case'messages.pending-hint':{
        const {hint_deadline,...actor}=actorSchema.extend({hint_deadline:z.number().finite().optional()}).parse(raw),peer=this.store.resolve(actor);
        if(!peer||!['root','fork'].includes(peer.kind)||actor.via||!this.enabled(peer.id))return{};
        const agy=peer.host==='agy';
        const rootId=agy?this.store.agyRootId(peer.id):peer.id;
        if(agy&&this.hasAgyWaiter(rootId)||hint_deadline!==undefined&&Date.now()>=hint_deadline)return{};
        const gate=hostingGate(this.store,peer)||this.takeoverPermissions.holdsDelivery(peer.id)||['paused','needsHuman'].includes(peer.state);
        const pending=agy?this.store.agyFamilyPeers(rootId).map(m=>this.store.firstPendingId(m.id)).find((id):id is string=>!!id):this.store.firstPendingId(peer.id);
        const stale=!pending&&(agy?this.store.agyFamilyPeers(rootId).some(m=>this.staleDeliveryPending(m)):this.staleDeliveryPending(peer));
        const hint=pending?(agy?AGY_WAKE_NOTICE:WAKE_NOTICE):stale?DELIVERY_NOTICE_PICKUP:undefined;
        if(!hint||gate)return{};
        const turn=actor.turnId??this.store.setting<string>('communicationTurn:'+rootId)??(pending&&agy?'pending:'+pending:undefined);
        if(!turn||this.store.setting('pendingHintTurn:'+rootId)===turn)return{};
        this.store.setSetting('pendingHintTurn:'+rootId,turn);return{pending_inbound:hint};
      }
      case'recovery.facts':{const p=z.object({actor:actorSchema,include_messages:z.boolean().optional(),message_ids:z.array(z.string().min(1).max(128)).optional()}).strict().parse(raw);return this.recovery.facts(p.actor,{includeMessages:p.include_messages,messageIds:p.message_ids});}
      case'messages.read':{
        const p=readMessagesSchema.extend({actor:actorSchema}).parse(raw),peer=this.store.resolve(p.actor);
        if(!peer)throw new BridgeError('unregistered','当前会话尚未登记。');
        if(peer.kind==='unknown')throw new BridgeError('unverified_identity','尚未核验独立主会话身份，不能读取历史消息。');
        if(!['root','fork'].includes(peer.kind)||p.actor.via)throw new BridgeError('subagent_denied','历史消息入口只接受当前根窗口。');
        return readMessages(this.store,peer,{message_ids:p.message_ids},options);
      }
      case'events':{const p=z.object({after:z.number().int().nonnegative().default(0)}).parse(raw??{});return redactDiagnosticView(this.store.events(p.after));}
      case'message':{const p=z.object({message_id:text}).parse(raw);return this.store.message(p.message_id);}
      case'pair':{
        const p=z.object({agy:text,codex:text,replace:z.boolean().default(false),role:partnerRoleSchema.optional()}).parse(raw);
        const agyInputPeer=this.store.peer(p.agy);
        const targetAgyPeer=p.role==='plan'&&agyInputPeer.host==='agy'&&!agyInputPeer.slotOf
          ?(()=>{
            const root=this.store.peer(this.store.agyRootId(agyInputPeer.id));
            const binding=this.store.bindings.current(root.id);
            const syntheticActor:Actor={host:'agy',memberId:root.id,sessionId:root.sessionId??root.id,callId:randomUUID(),...(binding?{binding:{key:binding.key,epoch:binding.epoch}}:{})};
            return this.store.ensureAgySlot(root,syntheticActor,'plan').peer;
          })()
          :agyInputPeer;
        const targetAgyId=targetAgyPeer.id;
        const scope=this.store.pairFor(targetAgyId)?.id??this.store.pairFor(p.codex)?.id??'admin';
        return this.changePair(async()=>{
          const restoring=[targetAgyId,p.codex].map(id=>this.store.peer(id)).filter(peer=>peer.owner==='nxbridge'&&!!peer.sessionId&&!this.store.pairFor(peer.id)&&(peer.state==='offline'||!this.store.endpoint(peer.id)));
          for(const peer of restoring)await this.memberLifecycle.assertNoLiveSessionHolder(peer);
          const result=this.store.transaction(()=>{
            for(const peer of restoring)if(!restorableOwnedPartner(this.store,this.store.peer(peer.id),undefined,true))throw new BridgeError('pair_restore_unavailable','无法核验原后台会话，配对没有改变；请检查原配置目录与会话历史。');
            const old=[this.store.pairFor(targetAgyId),this.store.pairFor(p.codex)].filter((v):v is Pair=>!!v),pair=this.store.pair(targetAgyId,p.codex,p.replace,p.role);
            const changes=old.filter((value,index)=>value.id!==pair.id&&old.findIndex(other=>other.id===value.id)===index).map(value=>settleChangedPair(this.store,value));
            authorizeDaemonWake(this.store,pair,'terminal');
            for(const previous of old)if(previous.id!==pair.id)for(const id of [previous.agy,previous.codex]){this.questions.cancelPeer(id);this.cancelAgyWaiter(id,'pair_replaced');}
            const release=this.memberLifecycle.queueRetirements([...new Set(old.flatMap(item=>[item.agy,item.codex]))].filter(id=>id!==pair.agy&&id!==pair.codex));
            return{pair,release,cancelled_message_ids:changes.flatMap(value=>value.cancelled_message_ids),uncertain_message_ids:changes.flatMap(value=>value.uncertain_message_ids)};
          });
          this.background('retirements',()=>this.memberLifecycle.releaseOwned(result.release));
          if(restoring.length)await this.resumeRestoredPair(result.pair);
          let delivery:unknown={...result.pair,...(restoring.length?{restored_members:restoring.map(peer=>({member_id:peer.id,host:peer.host,name:peer.name,session_id:peer.sessionId}))}:{}),cancelled_message_ids:result.cancelled_message_ids,uncertain_message_ids:result.uncertain_message_ids,...(result.release.length?{releasePending:result.release}:{})};
          for(const id of [result.pair.agy,result.pair.codex]){const peer=this.store.peer(id);if(peer.owner==='nxbridge')delivery=await this.selectionDelivery(delivery,peer);}return delivery;
        },scope,[targetAgyId,p.codex]);
      }
      case'pause':{const pair=this.targetPair(raw);this.store.setPaused(true,pair.id);this.questions.sweep();this.cancelAgyWaiter(pair.agy,'pair_paused');return{paused:true,pair_id:pair.id};}
      case'reload':{this.configurationReload.apply(()=>this.applyConfiguration());return{reloaded:true};}
      case'runtime.repair':{
        const {peer_id,apply}=z.object({peer_id:z.string().uuid(),apply:z.boolean().default(false)}).strict().parse(raw),peer=this.store.peer(peer_id);
        const pair=this.store.pairFor(peer.id);
        if(peer.host!=='codex'||peer.owner!=='nxbridge'||!pair)throw new BridgeError('runtime_repair_target','请选择仍在配对中的托管 Codex 成员。');
        const validate=()=>{
          if(this.producersPaused)throw new BridgeError('handoff_retry','协调器正在交接，请重连后重试。');
          const current=this.store.peer(peer.id),currentPair=this.store.pairFor(peer.id);
          this.requireEnabled(current);
          if(current.owner!==peer.owner||current.sessionId!==peer.sessionId||currentPair?.id!==pair.id||currentPair.paused)
            throw new BridgeError('session_changed','成员归属、配对或原会话已改变，请重新查看状态。');
        };
        validate();
        const {records,states,exits}=await reconcileManagedRuntimeConflicts(this.home,{peerId:peer.id},{dryRun:!apply,validate});
        const bound=boundCodexRuntime(peer,this.store.endpoints(peer.id),records);
        return{peer_id:peer.id,session_id:peer.sessionId,preview:!apply,confirmed_exits:exits,retained_runtime_id:bound?.keeper.id??null,runtimes:records.map(({value})=>({id:value.id,state:value.state,
          pid:value.pid??null,proc_start:value.procStart??null,native_state:states.get(value.id)??'unchecked',exit_recorded:value.nativeExited===true,
          retained:value.id===bound?.keeper.id,...(!value.nativeExited&&value.id!==bound?.keeper.id&&(!supportsDuplicateCodexStop(value)||bound&&!supportsDuplicateCodexKeeper(bound.keeper))
            ?{retirement_hold:'runtime_duplicate_endpoint_unverified'}:{})}))};
      }
      case'runtime.retire':{
        const {peer_id}=z.object({peer_id:z.string().uuid()}).strict().parse(raw),peer=this.store.peer(peer_id);
        if(peer.owner!=='nxbridge'||this.store.pairFor(peer.id))throw new BridgeError('runtime_in_use','只允许回收已解除配对、由 agybridge 启动的成员；活动配对或用户窗口保持运行。');
        this.requireEnabled(peer);this.memberLifecycle.resetRetirement(peer.id);
        const notes=await this.memberLifecycle.releaseOwned([peer.id]);if(!notes.length)return{released:true,notes};
        const retired=await retireUnconfirmedContainers(this.home,{peerId:peer.id,protectedPeers:this.store.peers().filter(value=>value.owner==='user'||!!this.store.pairFor(value.id)).map(value=>value.id),protectedEndpoints:this.store.peers().filter(value=>value.owner==='user'||!!this.store.pairFor(value.id)).flatMap(value=>this.store.endpoints(value.id)),guard:(ids,endpoints)=>{const protectedPeers=this.store.peers().filter(value=>value.owner==='user'||!!this.store.pairFor(value.id));if(protectedPeers.some(value=>ids.includes(value.id)||this.store.endpoints(value.id).some(endpoint=>endpoint.active&&endpoints.includes(endpoint.address))))throw new BridgeError('runtime_in_use','成员已经重新配对或交给用户窗口，未撤销容器归属。');}});
        if(retired.peerIds.includes(peer.id)){
          this.memberLifecycle.cancelRetirements([peer.id]);this.store.deactivate(peer.id);this.store.updatePeer(peer.id,{state:'offline'});this.store.event('release.unconfirmed_retired',{peerId:peer.id});return{released:true,unconfirmedContainersRetired:true,notes:retired.notes};
        }
        return{released:false,notes:[...notes,...retired.notes]};
      }
      case'resume':{const pair=this.targetPair(raw);this.store.setPaused(false,pair.id);for(const id of [pair.agy,pair.codex]){const p=this.store.peer(id);if(p.state==='paused'||(!p.sessionId&&p.host==='agy'&&p.owner==='nxbridge'))this.store.updatePeer(id,{state:p.sessionId?'ready':'starting'});}void this.pump();return{paused:false,pair_id:pair.id};}
      case'unpair':{if(this.dismissLostPair(raw))return{unpaired:true,dismissed:true};const selected=this.targetPair(raw);return this.changePair(async()=>{const result=this.store.transaction(()=>{const changes=settleChangedPair(this.store,selected),pair=this.store.unpair(selected.id);if(pair)for(const id of [pair.agy,pair.codex]){this.questions.cancelPeer(id);this.cancelAgyWaiter(id,'unpaired');}return{...changes,release:this.memberLifecycle.queueRetirements(pair?[pair.agy,pair.codex]:[])};});this.background('retirements',()=>this.memberLifecycle.releaseOwned(result.release));return{unpaired:true,cancelled_message_ids:result.cancelled_message_ids,uncertain_message_ids:result.uncertain_message_ids,...(result.release.length?{releasePending:result.release}:{})};},selected.id,[selected.agy,selected.codex]);}
      case'retry':{const p=z.object({message_id:text}).parse(raw),m=this.store.message(p.message_id);if(m.state!=='unknown')throw new BridgeError('not_uncertain','仅允许人工重试 unknown 消息。');this.store.transition(m.id,'accepted','用户显式要求重试，目标可能已经收到原消息');return{queued:true};}
      case'doctor.current':return this.diagnosticContext(raw);
      case'hosting.resolve':{
        const p=z.object({session_id:text,home:text,loaded_only:z.boolean().optional()}).strict().parse(raw),runtime=p.loaded_only?await this.adapters.codex.loadedRuntime(p.session_id,p.home):undefined;
        if(p.loaded_only&&!runtime)return{};
        if(runtime?.peerId&&(!this.store.pairFor(runtime.peerId)||this.memberLifecycle.isRetiring(runtime.peerId)||this.memberLifecycle.retirements()[runtime.peerId]))return{unavailable:'此会话刚解除配对或仍在后台收尾，尚不能打开。请稍等几秒再运行 codex resume '+p.session_id+'，或用 agybridge status 查看状态。'};
        const matches=this.store.peers().filter(peer=>peer.host==='codex'&&peer.sessionId===p.session_id&&this.store.pairFor(peer.id)&&this.store.endpoints(peer.id).some(ep=>ep.configHome&&sameDirectory(ep.configHome,p.home)&&(!runtime||ep.address===runtime.endpoint)));
        if(matches.length>1)throw new BridgeError('ambiguous_context','同一会话有多个活动成员，请用 agybridge open/release --member 指定。');const peer=matches[0];return{...(runtime?{endpoint:runtime.endpoint}:{}),...(peer?{member_id:peer.id,owner:peer.owner,cwd:peer.cwd,hosting:this.hostingStatus(peer)}:{})};
      }
      case'codex.endpoint':{const p=z.object({cwd:text.optional(),session_id:text.optional(),home:text.optional()}).parse(raw??{});return{endpoint:await this.adapters.codex.ensureEndpoint(p.cwd,undefined,undefined,p.session_id,p.home)};}
      case'codex.foreground.started':{const p=z.object({endpoint:text,session_id:text.optional(),foreground:processSchema}).strict().parse(raw);this.codexForeground.register({endpoint:p.endpoint,sessionId:p.session_id,foreground:p.foreground});if(p.session_id)this.store.setSetting(codexForegroundEndKey(p.endpoint,p.session_id),null);return{registered:true};}
      case'codex.foreground.prepare':{const p=z.object({endpoint:text,session_id:text,cwd:text,home:text}).strict().parse(raw);this.store.setSetting(codexForegroundEndKey(p.endpoint,p.session_id),null);await this.adapters.codex.resumeForeground(p.endpoint,p.home);return{ready:true};}
      case'codex.foreground.end':{
        const p=z.object({endpoint:text,session_id:text.optional(),foreground:processSchema}).strict().parse(raw);
        await this.codexForeground.end({endpoint:p.endpoint,sessionId:p.session_id,foreground:p.foreground});await Promise.all(this.codexSubscriptionChecks.values());
        return{closed:true};
      }
      case'codex.connect':{const p=z.object({endpoint:text,bearerToken:z.string().optional()}).parse(raw);await this.adapters.codex.connect(p.endpoint,p.bearerToken);return{connected:true};}
      case'codex.restart':{
        const p=restartSchema.extend({request_id:text.optional(),broker_pid:z.number().int().positive().optional(),broker_generation:text.optional()}).strict().parse(raw??{});
        const requestId=p.request_id;
        if(requestId&&(this.restartRequests.has(requestId)||this.store.restartRequest(requestId)))throw new BridgeError('restart_request_exists','原请求已登记，请按请求 ID 查询结果。');
        return withCodexRestartTiming({kind:'command',requestId,brokerGeneration:this.runtime?.generation},timing=>this.store.event('codex.restart.timing',timing),async()=>{
          if(requestId)timeCodexRestart('request_admission',()=>{
            this.store.event('codex.restart.requested',{requestId,brokerPid:process.pid,brokerGeneration:this.runtime?.generation,peerId:p.peer_id,sessionId:p.session_id,expectedRuntime:p.expected_runtime,hooksRefresh:p.hooks_refresh===true});
            this.codexHooks.requested(requestId);
            this.restartRequests.add(requestId);
          });
          try{
            let response:unknown;
            try{
              if((p.broker_pid!==undefined||p.broker_generation!==undefined)&&(p.broker_pid!==process.pid||p.broker_generation!==this.runtime?.generation))throw Object.assign(new BridgeError('broker_changed','协调器在核验后发生变化，未停止 Codex；请在外部终端重试。'),{restartPhase:'before_stop'});
              response=await this.restartCodexInner(p);
            }catch(error){
              const restartBlocker=(error as {restartBlocker?:{pid:number;procStart:string;image?:string}}|null)?.restartBlocker;
              const mcpCleanup=(error as {mcpCleanup?:McpCleanupReceipt[]}|null)?.mcpCleanup;
              const nativeWorkBlocker=(error as {nativeWorkBlocker?:unknown}|null)?.nativeWorkBlocker;
              if(requestId)try{timeCodexRestart('request_result',()=>this.store.event('codex.restart.result',{requestId,error:{code:error instanceof BridgeError?error.code:'internal',message:describeError(error),...(error instanceof DeliveryError?{uncertain:error.uncertain}:{}),...((error as {restartPhase?:string})?.restartPhase==='before_stop'?{restartPhase:'before_stop'}:{}),...((error as {restartMaintenanceResumeSubmitted?:boolean}|null)?.restartMaintenanceResumeSubmitted===true?{restartMaintenanceResumeSubmitted:true}:{}),...(restartBlocker?{restartBlocker}:{}),...(nativeWorkBlocker?{nativeWorkBlocker}:{}),...(mcpCleanup?{mcp_cleanup:mcpCleanup}:{})}}));}
              catch{                        }
              throw error;
            }

            if(requestId)try{timeCodexRestart('request_result',()=>this.store.event('codex.restart.result',{requestId,response}));}
            catch{throw new DeliveryError('restart_result_unknown','重启已返回，但完成回执未能保存。',true);}
            return response;
          }finally{if(requestId)this.restartRequests.delete(requestId);}
        });
      }
      case'codex.restart.target':{
        const p=restartSchema.strict().parse(raw??{}),{pair,peer}=this.restartTarget(p);
        if(peer.owner==='nxbridge'){
          if(this.memberLifecycle.isRestarting(peer.id))throw new BridgeError('restart_in_progress','目标会话正在重启，请勿重复提交。');
          const endpoint=this.store.endpoint(peer.id);this.requireRestartEndpoint(endpoint,p.expected_runtime);
          await this.refreshCodexSubagents(peer,endpoint);
          await this.observeCodexRestartWakes(peer,endpoint);
          this.restartGuard(peer,endpoint,pair,false,p,{beforeWakeVerification:true});
        }
        const endpoint=this.store.endpoint(peer.id);
        return{owner:peer.owner,session_id:peer.sessionId,peer_id:peer.id,pair_id:pair?.id,runtime:endpoint?.pid&&endpoint.procStart?{pid:endpoint.pid,procStart:endpoint.procStart}:undefined,broker:{pid:process.pid,generation:this.runtime?.generation,windowsIndependent:this.runtime?.windowsIndependent},...(peer.owner==='user'?{text:manualCodexRestart(peer)}:{})};
      }
      case'codex.restart.result':{
        const p=z.object({request_id:text}).strict().parse(raw),outcome=this.store.restartRequest(p.request_id);
        if(outcome?.type==='codex.restart.result'&&outcome.error)
          throw Object.assign(new DeliveryError(outcome.error.code,outcome.error.message,outcome.error.uncertain),{operation:'codex.restart',...(outcome.error.restartPhase?{restartPhase:outcome.error.restartPhase}:{}),...(outcome.error.restartMaintenanceResumeSubmitted?{restartMaintenanceResumeSubmitted:true}:{}),...(outcome.error.restartBlocker?{restartBlocker:outcome.error.restartBlocker}:{}),...(outcome.error.nativeWorkBlocker?{nativeWorkBlocker:outcome.error.nativeWorkBlocker}:{})});
        if(outcome?.type==='codex.restart.result'&&Object.hasOwn(outcome,'response'))return outcome.response;
        if(this.restartRequests.has(p.request_id))return{request_id:p.request_id,state:'pending'};
        if(outcome)throw new DeliveryError('restart_result_unknown','请求已登记，但当前协调器没有其完成回执。',true);
        throw new BridgeError('restart_result_missing','没有此请求的完成记录；未自动重复重启，请先检查 status。');
      }
      case'codex.recover':{
        const p=targetSchema.extend({turn_id:text.optional(),preview:z.boolean().default(false),request_id:text.optional(),terminal_origin:terminalOriginSchema.optional(),
          recycle:z.literal(true).optional(),incident_id:text.optional(),evidence_revision:text.optional(),reason:z.string().trim().min(1).max(800).optional()}).strict().parse(raw??{});
        if(!p.recycle){
          const result=await this.recoverTurn(p.turn_id,p.preview,p.request_id,p,p.terminal_origin);
          if(p.preview&&result&&typeof result==='object'&&'peer_id' in result&&typeof result.peer_id==='string'){
            const peer=this.store.getPeer(result.peer_id);
            if(peer)return {...result,...(this.memberLifecycle.recoveryStatus(peer)?{recovery:this.memberLifecycle.recoveryStatus(peer)}:{})};
          }
          return result;
        }
        if(p.turn_id)throw new BridgeError('invalid_arguments','专用后台回收与轮次恢复须分别指定。');
        const pair=this.targetPair(p),peer=this.store.peer(pair.codex);
        let message:string|undefined;
        if(!p.preview){
          await requireExternalTerminal(p.terminal_origin);
          if(!p.incident_id||!p.evidence_revision||!p.reason)throw new BridgeError('invalid_arguments','回收需要当前事件、证据版本及原因。');
          if(this.managedRecovery.get(peer.id)?.id!==p.incident_id)throw new BridgeError('incident_changed','恢复事件已改变，请重新查看状态。');
          message=await this.memberLifecycle.acceptCodexRecycle(peer,{incidentId:p.incident_id,evidenceRevision:p.evidence_revision,reason:p.reason,by:'user'});
          queueMicrotask(()=>void this.pump());
        }
        return{peer_id:peer.id,incident:this.managedRecovery.get(peer.id),recovery:this.memberLifecycle.recoveryStatus(this.store.peer(peer.id)),...(message?{message}:{})};
      }
      case'partner.recover':{
        const p=recoverPartnerSchema.extend({actor:actorSchema}).parse(raw),caller=this.actor(p.actor),pair=this.store.pairFor(caller.id);
        if(p.actor.via||!['root','fork'].includes(caller.kind))throw new BridgeError('subagent_denied','仅当前配对的主窗口可申请搭档恢复。');
        if(!pair||pair.paused)throw new BridgeError('unpaired','当前窗口没有可恢复的活动搭档。');
        const peer=this.store.peer(pair[otherHost(caller.host)]);this.requireEnabled(caller);this.requireEnabled(peer);
        const incident=this.managedRecovery.get(peer.id);
        if(!incident)return{incident:null,...(peer.owner==='user'?{user_step:'agybridge status'}:{})};
        if(incident.pairId!==pair.id||incident.sessionId!==peer.sessionId||p.incident_id&&p.incident_id!==incident.id)throw new BridgeError('incident_changed','配对或恢复事件已经改变，请重新查看状态。');
        let message:string|undefined;
        if(p.action==='retry'){
          if(!p.incident_id||!p.reason)throw new BridgeError('invalid_arguments','额外恢复需要原事件 ID 和记录原因。');
          if(peer.owner!=='nxbridge')throw new BridgeError('process_owned_by_user','用户窗口只能由用户恢复。');
          if(!incident.attempts.some(row=>row.extra))await this.memberLifecycle.recover(peer,p.reason);
        }else if(p.action==='recycle'){
          if(!p.incident_id||!p.evidence_revision||!p.reason)throw new BridgeError('invalid_arguments','回收需要当前事件、证据版本及原因。');
          if(peer.host!=='codex'||peer.owner!=='nxbridge')throw new BridgeError('process_owned_by_user','只有 agybridge 专用的 Codex 后台支持回收。');
          message=await this.memberLifecycle.acceptCodexRecycle(peer,{incidentId:p.incident_id,evidenceRevision:p.evidence_revision,reason:p.reason,by:'partner'});
          queueMicrotask(()=>void this.pump());
        }
        return{incident:this.managedRecovery.get(peer.id),recovery:this.memberLifecycle.recoveryStatus(this.store.peer(peer.id)),...(message?{message}:{})};
      }
      case'codex.recover.result':{
        const p=z.object({request_id:text}).strict().parse(raw),saved=this.store.setting<{request_id:string}>('codexRecovery:'+p.request_id);
        if(saved?.request_id!==p.request_id)throw new BridgeError('recovery_result_missing','找不到这次恢复请求的记录；没有重复中断，请用 agybridge status 核对 Codex 状态。');
        return saved;
      }
      case'open.candidates':{
        const p=z.object({cwd:text,host:host.optional(),include_all:z.boolean().optional()}).strict().parse(raw);
        const targetHost=p.host??'codex';
        const partnerTag=(member:Peer)=>`${hostLabel(member.host)}「${member.name}」`;
        const collect=(predicate:(peer:Peer,endpoint:Endpoint|undefined)=>boolean,requireEnabledPartner:boolean)=>this.store.pairs().flatMap(pair=>{
          const peer=this.store.peer(pair[targetHost]),partner=this.store.peer(pair[otherHost(targetHost)]),endpoint=this.store.endpoint(peer.id);
          const partnerOn=this.enabled(partner.id);
          if(requireEnabledPartner&&!partnerOn)return[];
          const matchesDir=sameDirectory(partner.cwd,p.cwd)||sameDirectory(peer.cwd,p.cwd);
          return matchesDir&&predicate(peer,endpoint)?[{peer,partnerName:partnerOn?partnerTag(partner):'',endpoint}]:[];
        });
        const needsHumanPredicate=(peer:Peer,endpoint:Endpoint|undefined)=>{
          if(!this.isOperableBackgroundOpen(peer)||peer.state!=='needsHuman'||!peer.sessionId)return false;
          if(peer.host==='codex')return Boolean(endpoint?.active&&endpoint.mode==='app-server'&&!endpoint.daemon&&endpoint.pid&&endpoint.procStart);
          return true;
        };
        const needsHumanRaw=collect(needsHumanPredicate,true);
        const needsHuman=targetHost==='codex'
          ?(await probeProcesses(needsHumanRaw.map(row=>({pid:row.endpoint!.pid!,procStart:row.endpoint!.procStart!})))).flatMap((state,index)=>state==='alive'?[needsHumanRaw[index]!]:[])
          :needsHumanRaw;
        const toRow=({peer,partnerName}:{peer:Peer;partnerName:string})=>({member_id:peer.id,name:peer.name,partner_name:partnerName,session_id:peer.sessionId,cwd:peer.cwd});
        if(needsHuman.length||!p.include_all)return{candidates:needsHuman.map(toRow),reason:'needs_human' as const};
        const allRows=collect(peer=>this.isOperableBackgroundOpen(peer),false);
        return{candidates:allRows.map(toRow),reason:'background' as const};
      }
      case'open':{
        const p=targetSchema.extend({host,interrupt:z.boolean().default(false),request_id:text.optional(),terminal_origin:terminalOriginSchema.optional(),controller:processSchema.optional(),
          hook_restart_refused:runtimeRouteSchema.optional()}).parse(raw);
        const hasExplicitSelector=Boolean(p.peer_id||p.pair_id||p.session_id||p.actor||p.role);
        let pair:Pair,peer:Peer;
        if(hasExplicitSelector){
          pair=this.targetPair(raw);
          peer=this.store.peer(pair[p.host]);
        }else{
          const scopePeers=p.native
            ?[this.store.peer(this.targetPair({native:p.native})[p.host])]
            :[...new Map(this.store.pairs().map(item=>{const member=this.store.peer(item[p.host]);return[member.id,member] as const;})).values()];
          const hostMatches=scopePeers.filter(member=>member.kind!=='subagent'&&member.host===p.host);
          const operable=hostMatches.filter(member=>this.isOperableBackgroundOpen(member));
          const openCommand=(member:Peer)=>`agybridge open ${member.host} --member ${member.id}${member.host==='agy'&&p.interrupt?' --interrupt':''}`;
          if(operable.length===1){
            peer=operable[0]!;
          }else if(operable.length>1){
            throw new BridgeError('target_required',`有多个可切到前台的后台成员，请运行下面其中一条命令：\n${this.formatOpenCandidates(operable,openCommand)}`);
          }else{
            const bgOwned=hostMatches.filter(member=>member.owner==='nxbridge'&&!(member.host==='codex'&&this.store.endpoint(member.id)?.daemon));
            const inForeground=bgOwned.filter(member=>this.enabled(member.id)&&this.isForegroundOpen(member));
            const disabledBg=bgOwned.filter(member=>!this.enabled(member.id));
            const bgHost=`后台 ${hostLabel(p.host)}`,bgHostSpaced=`后台 ${hostLabel(p.host)} `;
            const fgLabel=(member:Peer)=>`ID ${member.id}`;
            const onCommand=(member:Peer)=>`agybridge on ${member.host} --member ${member.id}`;
            if(inForeground.length>0&&disabledBg.length>0){
              throw new BridgeError('foreground_active',
                `以下${bgHostSpaced}已在前台窗口，请返回对应窗口：\n${this.formatOpenCandidates(inForeground,fgLabel)}\n`
                +`以下${bgHostSpaced}的 agybridge 已关闭，如需启用请运行：\n${this.formatOpenCandidates(disabledBg,onCommand)}`);
            }
            if(inForeground.length===1){
              const fg=inForeground[0]!;
              if(this.takeovers.get(fg.id))peer=fg;
              else throw new BridgeError('foreground_active',`已有前台窗口连着这个${bgHost}，请返回该窗口：\n${this.formatOpenCandidates([fg],fgLabel)}`);
            }else if(inForeground.length>1){
              throw new BridgeError('foreground_active',`所有${bgHostSpaced}都已切到前台窗口，请返回对应窗口：\n${this.formatOpenCandidates(inForeground,fgLabel)}`);
            }else if(disabledBg.length===1){
              peer=disabledBg[0]!;
            }else if(disabledBg.length>1){
              throw new BridgeError('member_disabled',`所有${bgHostSpaced}的 agybridge 都已关闭，请先运行下面其中一条命令启用：\n${this.formatOpenCandidates(disabledBg,onCommand)}`);
            }else{
              throw new BridgeError('unpaired',`找不到可切到前台的${bgHost}；请运行 agybridge status 查看当前配对与成员。`);
            }
          }
          pair=this.store.pairFor(peer.id)!;
        }
        this.requireEnabled(peer);
        if(p.hook_restart_refused&&!codexRuntimeEndpoint(this.store.endpoint(peer.id),p.hook_restart_refused,'route'))throw new BridgeError('session_changed','原接管后台已经改变，未接入其他代次。');
        if(p.host==='codex')await this.memberLifecycle.requireOpenAllowed(peer);
        if(this.memberLifecycle.isRestarting(peer.id))throw new BridgeError('restart_in_progress','目标会话正在重启，请稍后打开。');
        const releaseRestart=p.host==='agy'?this.memberLifecycle.beginRestart(peer.id):undefined;
        try{
          const old=this.takeovers.get(peer.id);if(old&&!await this.memberLifecycle.returnTakeover(peer.id,old.id))throw new BridgeError('foreground_active','已有接管窗口，请返回该窗口。');
          peer=this.store.peer(peer.id);
          if(this.store.pairFor(peer.id)?.id!==pair.id)throw new BridgeError('session_changed','打开期间配对已改变，未接管。');
          const priorRoute=this.store.endpoint(peer.id);
          if(p.hook_restart_refused&&!codexRuntimeEndpoint(priorRoute,p.hook_restart_refused,'route'))throw new BridgeError('session_changed','原接管后台已经改变，未接入其他代次。');
          if(p.host==='codex'&&peer.owner==='nxbridge'&&peer.sessionId&&codexOpenRestartEligible(peer)&&priorRoute?.mode==='app-server'&&!priorRoute.daemon){
            const sessionId=peer.sessionId,original=codexRuntimeRoute(priorRoute);
            this.refreshHookTrust(peer);const checking=this.hookChecks.get(peer.id);
            if(checking){
              await checking;peer=this.store.peer(peer.id);
              if(peer.owner!=='nxbridge'||peer.sessionId!==sessionId||this.store.pairFor(peer.id)?.id!==pair.id||!codexRuntimeEndpoint(this.store.endpoint(peer.id),original,'route'))
                throw new BridgeError('session_changed','打开期间原会话或后台已改变。');
            }
            const route=this.store.endpoint(peer.id)!;
            const evidence=this.pairAnomalies.evidence(peer);
            if(codexOpenRestartEligible(peer)&&evidence.hookTrustIssue==='hooks_restart_required'&&evidence.hookRuntime&&codexRuntimeEndpoint(route,evidence.hookRuntime,'route')&&!p.hook_restart_refused)
              return{hookRestart:{peer_id:peer.id,pair_id:pair.id,session_id:peer.sessionId,runtime:codexRuntimeRoute(route)},notice:hookOpenRestartNotice(true)};
          }
          if(!p.hook_restart_refused&&(!this.store.endpoint(peer.id)||peer.state==='offline'||!peer.sessionId)){
            const authorization=p.terminal_origin&&await isExternalTerminal(p.terminal_origin)?this.managedRecovery.authorize(peer.id,p.request_id??randomUUID()):undefined;
            await this.memberLifecycle.prepare(peer,{authorization});
          }
          peer=this.store.peer(peer.id);
          if(this.store.pairFor(peer.id)?.id!==pair.id)throw new BridgeError('session_changed','打开期间配对已改变，未接管。');
          if(p.hook_restart_refused&&!codexRuntimeEndpoint(this.store.endpoint(peer.id),p.hook_restart_refused,'route'))throw new BridgeError('session_changed','原接管后台已经改变，未接入其他代次。');
          if(p.host==='agy'&&peer.owner==='nxbridge'){
            const handoff=await this.adapters.agy.handoffToForeground(peer,p.interrupt);
            const endpoint=this.store.endpoint(peer.id),current=this.store.peer(peer.id);
            this.store.deactivate(peer.id);this.questions.cancelPeer(peer.id);this.store.updatePeer(peer.id,{state:'needsHuman'});
            this.store.event('agy.handoff',{peerId:peer.id,sessionId:handoff.sessionId});
            const lease=this.takeovers.begin(this.store.peer(peer.id),endpoint,undefined,p.controller);
            const modelProfile={...(current.model?{model:current.model}:{}),...(current.effort!==undefined?{effort:current.effort}:{})};
            return{peer:this.store.peer(peer.id),endpoint,mode:'agy-acp',sessionId:handoff.sessionId,configHome:handoff.configHome,modelProfile,leaseId:lease.id,notice:'后台 AGY ACP 已暂停并移交前台接管；退出前台后可自动交还后台。'};
          }
          const result={peer,endpoint:this.store.endpoint(peer.id)};
          if(p.host==='codex')this.memberLifecycle.assertOpenAllowed(peer);
          let permission:TakeoverPermissionEvidence|undefined;
          if(peer.owner==='nxbridge'&&p.host==='codex'&&result.endpoint?.mode==='app-server'&&!result.endpoint.daemon){
            if(this.memberLifecycle.isRestarting(peer.id))throw new BridgeError('restart_in_progress','目标会话正在重启，请稍后打开。');
            const release=this.memberLifecycle.beginRestart(peer.id);
            try{
              const endpoint:Endpoint=result.endpoint;
              await this.takeoverPermissions.prepareOpen(peer.id);
              try{permission=await this.adapters.codex.captureTakeoverPermission(peer,endpoint);}
              catch(error){this.store.event('takeover.permission.unverified',{peerId:peer.id,sessionId:peer.sessionId,error:describeError(error)});}
              const current=this.store.peer(peer.id),route=this.store.endpoint(peer.id);
              if(current.sessionId!==peer.sessionId||current.owner!==peer.owner||this.store.pairFor(peer.id)?.id!==pair.id
                ||!codexRuntimeEndpoint(route,endpoint,'route'))
                throw new BridgeError('session_changed','打开期间原会话或后台已改变。');
            }finally{release();}
          }
          const lease=peer.owner==='nxbridge'?this.takeovers.begin(peer,result.endpoint,undefined,p.controller,undefined,permission):undefined;
          return{...result,...(lease?{leaseId:lease.id}:{})};
        }finally{releaseRestart?.();}
      }
      case'open.claim':{
        const p=z.object({peer_id:text,session_id:text,handoff_id:text.optional(),lease_id:text.optional(),foreground:processSchema.optional()}).parse(raw),peer=this.store.peer(p.peer_id);
        if(peer.sessionId!==p.session_id)throw new BridgeError('session_changed','接管会话已经改变。');
        if(p.lease_id&&p.foreground){if((await probeProcesses([p.foreground]))[0]!=='alive')throw new BridgeError('process_identity_unknown','接管窗口代次无法核验。');this.takeovers.claim(peer.id,p.lease_id,p.foreground);}
        else if(peer.owner==='nxbridge')throw new BridgeError('takeover_required','接管需要本次临时控制记录，未永久转交后台归属。');
        return this.store.peer(peer.id);
      }
      case'open.return':{
        const p=z.object({peer_id:text,session_id:text,handoff_id:text.optional(),lease_id:text,foreground_ended:z.boolean().optional(),
          foreground_outcome:z.enum(['ended','not_started']).optional()}).parse(raw);
        return{returned:await this.memberLifecycle.returnTakeover(p.peer_id,p.lease_id,p.foreground_outcome??(p.foreground_ended?'ended':undefined))};
      }
      case'hook.client':return this.clientHook(raw);
      case'hook.client.mcp':return this.clientHook(raw,'codex',true);
      case'hook.client.agy':return this.clientHook(raw,'agy');
      case'hook.client.ack':{
        const {receipt}=z.object({receipt:z.string().uuid()}).strict().parse(raw),pending=this.hookReceipts.get(receipt);
        if(pending){this.hookReceipts.delete(receipt);clearTimeout(pending.timer);await pending.ack();}return{};
      }
      case'hook':return this.hook(z.record(z.string(),z.unknown()).parse(raw));
      case'observe':{
        const p=z.object({actor:actorSchema,message_id:text,state:z.enum(['observed','runtimeQueued','contextObserved','held','refused'])}).parse(raw),peer=this.actor(p.actor),m=this.store.message(p.message_id);
        if(m.to!==peer.id)throw new BridgeError('receipt_target','观察回执不属于当前会话。');
        if(p.state==='observed')this.store.event('message.observed',{messageId:m.id,peerId:peer.id});
        else this.store.transition(m.id,p.state,'目标宿主插件报告');
        if(p.state==='contextObserved')this.communicationTips.partnerReceived(peer,m);
        return{recorded:true};
      }
      default:throw new BridgeError('unknown_method',`不支持的操作：${method}`);
    }
  }
  private peerState(p:{actor:Actor;state:PeerState;model?:string|null;effort?:string|number|null;serviceTier?:string|null}):Peer{
    const peer=this.actor(p.actor);
    if(p.actor.sessionId!==peer.sessionId)throw new BridgeError('subagent_denied','子代理不能改写根会话状态。');
    if(peer.host==='agy')this.turnEnds.native(peer,this.store.endpoint(peer.id)?.nativeHealth);
    if(p.state==='offline'||p.state==='paused'){this.questions.cancelPeer(peer.id);this.cancelAgyWaiter(peer.id,'state_'+p.state);}
    if(p.state==='offline'){this.configuration.cancel(p.actor);this.store.deactivate(peer.id);}
    const profile=runtimeProfile(peer,p),updated=this.store.updatePeer(peer.id,{state:peer.state==='paused'&&p.state!=='offline'?'paused':p.state,model:profile.model,effort:profile.effort,...(profile.serviceTier===undefined?{}:{serviceTier:profile.serviceTier})});this.profiles.observed(updated,p);return updated;
  }
  private changePair<T>(work:()=>Promise<T>,scope='admin',members:string[]=[]):Promise<T>{
    if(this.stopped)return Promise.reject(new BridgeError('stopping','协调器正在关闭，未切换配对。'));
    if(members.some(id=>this.memberLifecycle.isRetiring(id)))return Promise.reject(new BridgeError('peer_releasing','所选旧成员仍在回收，请稍后重新配对。'));
    const scopes=[...new Set(members.flatMap(id=>this.changingMembers.get(id)?.scope??[]))];
    if(scopes.length>1)return Promise.reject(new BridgeError('pair_changing','所选窗口分别正在切换配对，请等待完成后重试。'));
    scope=scopes[0]??scope;
    for(const id of members)this.changingMembers.set(id,{scope,count:(this.changingMembers.get(id)?.count??0)+1});
    this.pairChanges++;
    const next=(this.lifecycle.get(scope)??Promise.resolve()).catch(()=>{}).then(()=>{if(members.some(id=>this.memberLifecycle.isRetiring(id)))throw new BridgeError('peer_releasing','所选旧成员仍在回收，配对没有改变。');return work();}).finally(()=>{this.pairChanges--;for(const id of members){const current=this.changingMembers.get(id)!;if(--current.count===0)this.changingMembers.delete(id);}if(this.lifecycle.get(scope)===next)this.lifecycle.delete(scope);});
    this.lifecycle.set(scope,next);return next;
  }
  private async observeCodexAppServerStart(input:Record<string,unknown>,sessionId:string,configHome:string,native:Awaited<ReturnType<typeof codexProcessIdentity>>,deadline:number):Promise<void>{
    const address=native.appServerListener,transcript=input.transcript_path;
    if(input.hook_event_name!=='SessionStart'||input.agent_id||input.agent_transcript_path||native.managedDaemon||!address||typeof transcript!=='string')return;
    const route=()=>{
      const peers=this.store.peersForSession('codex',sessionId);
      if(peers.length!==1)return;
      const peer=peers[0]!;
      if(!['root','fork'].includes(peer.kind)||!this.enabled(peer.id)||this.store.bindings.current(peer.id))return;
      const endpoints=this.store.endpoints(peer.id).filter(endpoint=>endpoint.active);
      const endpoint=endpoints.length===1?endpoints[0]:undefined;
      if(endpoint?.mode==='app-server'&&endpoint.address===address&&!endpoint.daemon&&!endpoint.runtimeId&&!endpoint.pendingContext&&!endpoint.pid&&!endpoint.procStart)return endpoint;
    };
    const endpoint=route(),previous=endpoint?.native;
    if(!endpoint||previous?.pid===native.pid&&previous.procStart===native.procStart)return;
    try{
      if(previous&&(await probeProcesses([previous],remainingTime(deadline,1000)))[0]!=='dead')return;
      const verified=await this.adapters.codex.verifyHookThread(address,sessionId,configHome,transcript,native,deadline);
      const current=verified?.()&&route();
      if(!current||current.peerId!==endpoint.peerId||current.epoch!==endpoint.epoch||current.native?.pid!==previous?.pid||current.native?.procStart!==previous?.procStart)return;
      const {bridge,...stable}=current;
      this.configurationWindows.delete(current.peerId);
      this.store.saveEndpoint({...stable,native:{pid:native.pid,procStart:native.procStart},nativeSession:{...stable.nativeSession,transcriptPath:transcript}});
    }catch(error){if((error as {code?:string}).code!=='timeout')throw error;}
  }

  private async clientHook(raw:unknown,host:Host='codex',mcp=false):Promise<unknown>{
    if(this.stopped)throw new BridgeError('stopping','协调器正在关闭。');
    const agy=host==='agy'?agyHookClientSchema.parse(raw):undefined,mcpInput=mcp?mcpHookClientSchema.parse(raw):undefined,p=agy??mcpInput??hookClientSchema.parse(raw);
    if(!path.isAbsolute(p.config_home)||process.platform==='win32'&&/^(?:\\\\|\/\/)/.test(p.config_home))throw new BridgeError('hook_identity_unavailable','此配置目录须由 hook 进程直接核验。');
    const rawEvent=p.input.hook_event_name??p.input.hookEventName,rawSessionId=p.input.session_id??p.input.conversationId??agy?.conversation_id;
    const event=z.string().parse(rawEvent),sessionId=z.string().min(1).parse(rawSessionId),home=this.home;
    const rawInputCwd=typeof p.input.cwd==='string'&&p.input.cwd?p.input.cwd:undefined;
    const hasAgyWorkspaces=host==='agy'&&Array.isArray(p.input.workspacePaths)&&p.input.workspacePaths.some((item:unknown)=>typeof item==='string'&&item.length>0);
    let input:any={...p.input,hook_event_name:event,session_id:sessionId,cwd:rawInputCwd??(hasAgyWorkspaces?undefined:p.cwd),...(agy?.root_conversation_id&&!p.input.rootConversationId&&!p.input.root_conversation_id?{rootConversationId:agy.root_conversation_id}:{})};delete input.actor;delete input.context_key;delete input.agybridge_timing;delete input.nxbridge_timing;delete input.agybridge_rule_output_started_at;delete input.nxbridge_rule_output_started_at;
    const deadline=performance.now()+Math.max(1,(host==='codex'&&['SessionEnd','Interrupt'].includes(event)?2300:9000)-Math.max(0,Date.now()-p.started_at));
    const began=performance.now();
    const execution:HookExecution={home,configHome:p.config_home,startedAt:p.started_at,deadline,elapsedMs:p.elapsed_ms,call:async<T>(method:string,params:unknown)=>{remainingTime(deadline,2000);return await this.dispatchAdmitted(method,params) as T;}};
    const nativeIdentity=async(pid:number,timeout=2000)=>{
      this.hookIdentity??=new WindowsIdentitySession(home);return this.hookIdentity.read(pid,timeout,true,host);
    };
    if(host==='codex'){
      execution.runtime=await codexProcessIdentity(remainingTime(deadline,2000),p.hook_pid,process.platform==='win32'?async(pid,_home,_host,timeout)=>nativeIdentity(pid,timeout):undefined,true);
      if(!mcpInput)await this.observeCodexAppServerStart(input,sessionId,p.config_home,execution.runtime,deadline);
    }
    else{
      execution.agy={identity:await agyProcessIdentity(remainingTime(deadline,2000),p.hook_pid,process.platform==='win32'?async(pid,_home,_host,timeout)=>nativeIdentity(pid,timeout):undefined,true),configHome:p.config_home,ownedLaunch:agy?.owned_launch};
      if(agy?.agy_ls){
        this.agyConversations.observe({pid:execution.agy.identity.pid,procStart:execution.agy.identity.procStart,sessionId,ls:agy.agy_ls});
        const paired=this.store.peers().find(peer=>peer.host==='agy'&&peer.sessionId===sessionId&&this.store.pairFor(peer.id));
        if(paired&&['SessionStart','PreInvocation'].includes(event)){
          void this.agyConversations.syncPairedBestEffort({pid:execution.agy.identity.pid,procStart:execution.agy.identity.procStart,sessionId},true);
        }
      }
    }
    if(mcpInput){
      const native=execution.runtime!;
      const known=this.store.peers().filter(peer=>peer.host==='codex'&&peer.sessionId===sessionId&&['root','fork'].includes(peer.kind)&&this.store.endpoints(peer.id).some(endpoint=>{const identity=endpoint.native??endpoint;return endpoint.active&&identity.pid===native.pid&&identity.procStart===native.procStart&&endpoint.configHome&&sameDirectory(endpoint.configHome,p.config_home);}));
      input=await codexHookContext(input,mcpInput.thread_id,known.length===1);
      if(input.agent_id)return{output:{}};
    }
    execution.identityMs=performance.now()-began;
    let acknowledge:(()=>Promise<void>)|undefined;
    let output:unknown;
    try{output=await executeHook(host,input,ack=>{acknowledge=ack;},execution);}
    catch(error){throw new DeliveryError('hook_execution_failed',describeError(error),(error as {uncertain?:boolean}).uncertain===true);}
    let receipt:string|undefined;
    if(acknowledge){receipt=randomUUID();const key=receipt,timer=setTimeout(()=>this.hookReceipts.delete(key),10000);timer.unref();this.hookReceipts.set(receipt,{ack:acknowledge,timer});}
    return{output,...(input.agybridge_disabled||input.nxbridge_disabled?{disabled:true}:{}),...(receipt?{receipt}:{})};
  }

  private async agyHook(p:Record<string,unknown>,id:string,event:string,actor:Actor,peer:Peer|undefined):Promise<unknown>{
    const prompt=typeof p.lastUserInput==='string'?p.lastUserInput:typeof p.prompt==='string'?p.prompt:undefined;
    const toolCall=p.toolCall&&typeof p.toolCall==='object'?p.toolCall as {id?:unknown;name?:unknown;args?:unknown}:undefined;
    const toolName=typeof toolCall?.name==='string'?toolCall.name:undefined;
    const toolArgs=toolCall?.args&&typeof toolCall.args==='object'?toolCall.args as Record<string,unknown>:undefined;
    const toolId=typeof toolCall?.id==='string'?toolCall.id:undefined;
    const isSubagent=Boolean(actor.via||peer?.kind==='subagent');
    const rootPeer=peer?this.store.peer(this.store.agyRootId(peer.id)):undefined;

    const mcpToolMethod=toolName==='call_mcp_tool'&&typeof toolArgs?.ToolName==='string'?toolArgs.ToolName:toolName;
    const isOurCodexMcpTool=Boolean(toolName&&(/^mcp_(?:agybridge_)?codex_/.test(toolName)||toolName==='call_mcp_tool'&&(toolArgs?.ServerName==='agybridge_codex'||toolArgs?.ServerName==='codex')&&typeof toolArgs?.ToolName==='string'));

    if(event==='PreToolUse'){
      if(!isSubagent&&rootPeer&&toolName==='exit_plan_mode'){
        if(this.totalAgyPendingCount(rootPeer)>0){
          return{decision:'deny',reason:'agybridge orchestrator guard: unread partner reply messages are waiting in your inbox. Call mcp_agybridge_codex_receive_messages (or wait_partner) and incorporate Codex feedback into the plan before calling exit_plan_mode.'};
        }
        if(this.hasUnresolvedPlanReply(rootPeer)){
          return{decision:'deny',reason:'agybridge orchestrator guard: you sent a reply_expected message or question to Codex without receiving the reply yet. Call mcp_agybridge_codex_wait_partner first so Codex replies before you call exit_plan_mode.'};
        }
        const prev=this.agyOrchestrator(rootPeer.id);
        this.setAgyOrchestrator(rootPeer.id,{...(prev??{active:true,phase:'plan'}),active:true,stagedTransition:'execute',updatedAt:Date.now()});
        return{decision:'allow'};
      }
      if(!isSubagent&&rootPeer&&toolName==='enter_plan_mode'){
        const prev=this.agyOrchestrator(rootPeer.id);
        this.setAgyOrchestrator(rootPeer.id,{...(prev??{active:true,phase:'execute'}),active:true,stagedTransition:'plan',updatedAt:Date.now()});
        return{decision:'allow'};
      }
      if(!isSubagent&&rootPeer){
        const prev=this.agyOrchestrator(rootPeer.id);
        if(prev?.stagedTransition){
          const {stagedTransition:_cleared,...rest}=prev;
          this.setAgyOrchestrator(rootPeer.id,{...rest,updatedAt:Date.now()});
        }
      }
      if(isOurCodexMcpTool){
        const activeTurn=rootPeer?this.store.setting<string>('agyActiveTurn:'+rootPeer.id):undefined;
        if(rootPeer&&!isSubagent&&mcpToolMethod&&!mcpToolMethod.endsWith('wait_partner')&&!mcpToolMethod.endsWith('receive_messages'))this.foregroundHealth.observe(rootPeer,'tool_start',activeTurn,toolId,true);
        return{decision:'allow'};
      }
      const decision=agyToolReferenceDecision(toolName,toolArgs,rootPeer&&!isSubagent&&['root','fork'].includes(rootPeer.kind)
        ?text=>this.references.expand(rootPeer,text):isSubagent?'subagent context cannot expand root nxref':'root session not registered');
      if(decision.decision==='allow'&&rootPeer&&!isSubagent&&(toolName==='invoke_subagent'||toolName==='run_workflow')){
        this.markAgySubagentSpawn(rootPeer.id,toolId);
      }
      return decision;
    }
    if(isSubagent)return{};
    const transcript=rootPeer&&p.agy_transcript&&(event==='PreInvocation'||event==='PostToolUse')?z.object({
      compaction:z.object({id:z.string().min(1).max(256),at:z.number().finite().nonnegative(),compactedMessageIds:z.array(z.string().min(1).max(128))}).optional(),
      usage:z.object({tokens:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),at:z.number().finite().nonnegative()}).optional(),
      subagents:z.array(z.object({id:z.string(),text:z.string()})).optional(),
    }).safeParse(p.agy_transcript).data:undefined;
    if(rootPeer&&transcript?.subagents){
      for(const report of transcript.subagents){
        try{this.references.capture(rootPeer,report.id,report.text);}catch{/* A skipped report must not interrupt the native hook. */}
      }
    }
    if(rootPeer&&transcript?.compaction)this.communicationTips.cooperation.compacted(rootPeer,transcript.compaction.id,transcript.compaction.at);
    if(rootPeer&&transcript?.usage)this.communicationTips.cooperation.usage(rootPeer,transcript.usage);
    if(event==='PostToolUse'){
      if(rootPeer&&(toolName==='exit_plan_mode'||toolName==='enter_plan_mode')){
        const prev=this.agyOrchestrator(rootPeer.id),phase:OrchestratorPhase=toolName==='exit_plan_mode'?'execute':'plan';
        this.setAgyOrchestrator(rootPeer.id,{active:true,phase,pendingTransition:phase,...(prev?.lastPrompt!==undefined?{lastPrompt:prev.lastPrompt}:{}),updatedAt:Date.now()});
      }
      if(rootPeer&&(toolName==='invoke_subagent'||toolName==='run_workflow'))this.clearAgySubagentSpawn(rootPeer.id,toolId);
      if(rootPeer&&isOurCodexMcpTool){
        const activeTurn=this.store.setting<string>('agyActiveTurn:'+rootPeer.id);
        this.foregroundHealth.observe(rootPeer,'tool_end',activeTurn,toolId,!mcpToolMethod?.endsWith('receive_messages'),undefined,mcpToolMethod);
      }
      return{};
    }

    const recentWake=rootPeer?this.agyRecentWake.get(rootPeer.id):undefined;
    const isWaiterWake=event==='PreInvocation'&&recentWake!==undefined&&Date.now()-recentWake.at<10000;
    if(isWaiterWake&&rootPeer)this.agyRecentWake.delete(rootPeer.id);

    if(event==='PreInvocation'&&!isWaiterWake&&typeof prompt==='string'&&/^\s*agybridge\s+pair(?:\s|$)/.test(prompt)){
      let reason:string;
      try{
        if(/^\s*agybridge\s+pair\s*$/.test(prompt)){
          if(!rootPeer||!['root','fork'].includes(rootPeer.kind)||actor.via)throw new BridgeError('subagent_denied','只有原生主窗口可以选择搭档。');
          this.store.updatePeer(rootPeer.id,{state:'busy',activityAt:Date.now()});
          return{injectSteps:[{systemMessage:{systemMessage:'User requested the native partner picker. Call codex.choose_partner now; user selects in the native form. Do not send partner messages or perform other task work. Current pairing stays unless user explicitly changes it. After the tool returns, briefly report the result; pick_in_chat -> discuss candidates with user and use select_partner only after their explicit choice.'}}]};
        }
        const match=/^\s*agybridge\s+pair\s+(\d{4})\s*$/.exec(prompt);
        if(!match)throw new BridgeError('pairing_code_invalid','输入 agybridge pair 打开搭档选择，或输入 agybridge pair 和四位配对码。');
        const binding=this.store.bindings.validate(actor);
        if(!binding||typeof p.context_key!=='string'||!p.context_key.startsWith(binding.pid+':'+binding.procStart+':'))throw new BridgeError('unverified_identity','配对码必须由当前已登记的原生主窗口输入。');
        const result=await this.pairCode(actor,match[1]!) as {requester_name:string;message_id?:string};
        reason='已与 Codex 窗口「'+result.requester_name+'」配对。'+(result.message_id?'对方的消息已送出。':'');
      }catch(error){reason=describeError(error);}
      return agyControlReply(reason||'配对操作已处理。');
    }

    if(event==='PreInvocation'&&!isWaiterWake&&typeof prompt==='string'&&/^\s*agybridge\s+config\s+(?:pending|confirm)(?:\s|$)/.test(prompt)){
      let reason:string;
      try{
        const match=/^\s*agybridge config (pending|confirm(?: ([a-f0-9]{16})))\s*$/.exec(prompt);
        if(!match)throw new BridgeError('invalid_arguments','请完整输入提案给出的 agybridge config confirm 确认行。');
        const session=this.configurationSession(actor);
        if(!rootPeer||typeof p.context_key!=='string'||!p.context_key.startsWith(session.window+':'))throw new BridgeError('config_context_unverified','确认不是当前已登记的原生根窗口输入，请重新加载 agybridge 插件后再提出变更。');
        if(match[1]==='pending'){const pending=this.configuration.pending(session);reason=configurationText(pending)??JSON.stringify(pending,null,2);}
        else{const result=this.configuration.confirm(session,match[2]!) as {notice:string};reason=result.notice;}
      }catch(error){reason=describeError(error);}
      return agyControlReply(reason||'配置操作已处理。');
    }

    if(event==='PreInvocation'&&!isWaiterWake&&typeof prompt==='string'&&/^\s*agybridge\s+routing(?:\s|$)/i.test(prompt)){
      let reason:string;
      try{
        const binding=this.store.bindings.validate(actor);
        if(!rootPeer||!binding||typeof p.context_key!=='string'||!p.context_key.startsWith(binding.pid+':'+binding.procStart+':'))throw new BridgeError('unverified_identity','路由配置命令必须由当前已登记的原生主窗口输入。');
        reason=this.handleRoutingShortcut(actor,prompt,rootPeer);
      }catch(error){reason=describeError(error);}
      return agyControlReply(reason||'路由配置操作已处理。');
    }

    if(!rootPeer){
      this.store.warnHookContext(typeof p.context_key==='string'?p.context_key:undefined,id,event,'unregistered');
      return{};
    }

    const timing=z.object({identityMs:z.number().nonnegative(),registrationMs:z.number().nonnegative(),elapsedBeforeBrokerMs:z.number().nonnegative()}).safeParse(p.agybridge_timing??p.nxbridge_timing);
    this.store.setSetting('lastHook',{peerId:rootPeer.id,event,at:Date.now(),...(timing.success?{timing:timing.data}:{})});
    this.store.setSetting('hookCallFailure:'+rootPeer.id,null);
    this.pairAnomalies.integration(rootPeer,{hookSeen:true,...(event==='SessionStart'?{sessionStart:true as const}:{}),...(event==='PreInvocation'&&!isWaiterWake?{nativeInput:true as const}:{})});

    if(typeof p.modelName==='string'&&p.modelName){
      const profile=runtimeProfile(rootPeer,{model:p.modelName});
      this.store.updatePeer(rootPeer.id,{model:profile.model,effort:profile.effort});
    }
    if(typeof p.transcriptPath==='string'&&p.transcriptPath){
      const endpoint=this.runtimeEndpoint(rootPeer.id);
      if(endpoint)this.deletedSessions.observe(rootPeer,endpoint,p.transcriptPath);
    }

    if(event==='SessionStart'||event==='PreInvocation'){
      const existingOrch=this.agyOrchestrator(rootPeer.id);
      const explicitModelOrch=isOrchestratorModel(typeof p.modelName==='string'&&p.modelName?p.modelName:undefined);
      const knownModelOrch=explicitModelOrch||isOrchestratorModel(this.store.peer(rootPeer.id).model);
      const promptPlan=event==='PreInvocation'&&!isWaiterWake&&typeof prompt==='string'&&/^\s*\/plan(?:\s|$)/i.test(prompt);
      const nativePlan=this.store.endpoint(rootPeer.id)?.nativePermission?.mode==='plan';
      const trimmedPrompt=typeof prompt==='string'&&prompt.trim()?prompt:undefined;
      if(existingOrch?.pendingTransition&&event==='PreInvocation'){
        this.setAgyOrchestrator(rootPeer.id,{active:true,phase:existingOrch.pendingTransition,...((trimmedPrompt??existingOrch.lastPrompt)!==undefined?{lastPrompt:trimmedPrompt??existingOrch.lastPrompt}:{}),updatedAt:Date.now()});
      }else if(promptPlan||nativePlan){
        this.setAgyOrchestrator(rootPeer.id,{active:true,phase:'plan',...((trimmedPrompt??existingOrch?.lastPrompt)!==undefined?{lastPrompt:trimmedPrompt??existingOrch?.lastPrompt}:{}),updatedAt:Date.now()});
      }else if(!existingOrch?.active&&knownModelOrch){
        this.setAgyOrchestrator(rootPeer.id,{active:true,phase:'plan',...(trimmedPrompt!==undefined?{lastPrompt:trimmedPrompt}:{}),updatedAt:Date.now()});
      }else if(existingOrch?.active&&event==='PreInvocation'&&!isWaiterWake&&trimmedPrompt&&trimmedPrompt!==existingOrch.lastPrompt){
        this.setAgyOrchestrator(rootPeer.id,{active:true,phase:'plan',lastPrompt:trimmedPrompt,updatedAt:Date.now()});
      }
    }

    const contexts:string[]=[];
    if(event==='PreInvocation'){
      this.clearAgySubagentSpawn(rootPeer.id);
      const turnId=typeof p.turn_id==='string'?p.turn_id:randomUUID();
      this.store.setSetting('agyActiveTurn:'+rootPeer.id,turnId);
      this.store.setSetting('communicationTurn:'+rootPeer.id,turnId);
      this.foregroundHealth.observe(rootPeer,'start',turnId);
      this.turnEnds.begin(rootPeer,turnId);
      if(isWaiterWake&&recentWake?.interventions?.length){
        for(const interventionId of recentWake.interventions)this.turnEnds.started(rootPeer,turnId,interventionId);
      }else if(!isWaiterWake&&typeof prompt==='string'&&prompt.trim()){
        this.turnEnds.human(rootPeer,turnId,Date.now());
      }
      this.store.updatePeer(rootPeer.id,{state:'busy',...(!isWaiterWake&&typeof prompt==='string'&&prompt.trim()?{activityAt:Date.now()}:{})});
      for(const slot of this.store.slotPeers(rootPeer.id))this.store.updatePeer(slot.id,{state:'busy'});
      queueMicrotask(()=>void this.pump());
      if(!isWaiterWake&&typeof prompt==='string'&&/^\s*agybridge\s+(?:pickup|收信)\s*$/i.test(prompt)){
        contexts.push('agybridge pickup trigger: collect pending partner messages with codex.receive_messages. This trigger grants no approvals and supplies no selection or task answer. If the inbox is empty, report that fact without starting another task.');
        this.store.event('message.pickup.requested',{peerId:rootPeer.id,sessionId:rootPeer.sessionId});
      }
      if(!hostingGate(this.store,this.store.peer(rootPeer.id))&&this.totalAgyPendingCount(rootPeer)&&!['paused','needsHuman'].includes(this.store.peer(rootPeer.id).state)){
        contexts.push(AGY_WAKE_NOTICE);
      }
      if(!isWaiterWake&&!providerBlocked(this.runtimeHealth.peerHealth(rootPeer))){
        const tip=this.communicationTips.syncTip(rootPeer,this.config.syncTipMinutes);
        if(tip)contexts.push(tip);
      }
    }

    if(event==='SessionStart'&&this.totalAgyPendingCount(rootPeer)&&!['paused','needsHuman'].includes(rootPeer.state))contexts.push(AGY_WAKE_NOTICE);
    if(event==='SessionStart'||event==='PreInvocation'){
      const key='agyCompaction:'+rootPeer.id,compaction=transcript?.compaction;
      const unseen=compaction&&this.store.setting<string>(key)!==compaction.id?compaction:undefined;
      const epochKey='agyRecoveryEpoch:'+rootPeer.id,currentEpoch=actor.binding?.epoch;
      const resumed=event==='PreInvocation'&&!isWaiterWake&&currentEpoch&&
        this.store.setting<string>(epochKey)!==currentEpoch&&this.store.bindings.lineage(rootPeer.id).length>1;
      const hasAnyPair=this.store.agyFamilyPeers(rootPeer.id).some(m=>!!this.store.pairFor(m.id));
      const hasFamilyLoss=this.store.agyFamilyPeers(rootPeer.id).some(m=>!!pairLoss(this.store,m));
      if((event==='SessionStart'||resumed||unseen)&&(hasAnyPair||hasFamilyLoss)){
        const recovery=this.recovery.facts(actor,unseen?{includeMessages:true,messageIds:unseen.compactedMessageIds}:{includeMessages:false});
        if(recovery?.text){
          contexts.push(recovery.text);
          if(currentEpoch&&(event==='SessionStart'||resumed))this.store.setSetting(epochKey,currentEpoch);
          if(unseen)this.store.setSetting(key,unseen.id);
        }
      }
      if(event==='SessionStart'||!isWaiterWake){
        const routingCtx=this.routingContextForHook(rootPeer,actor.binding?.epoch,event==='SessionStart'||Boolean(resumed||unseen));
        if(routingCtx)contexts.push(routingCtx);
      }
      return contexts.length?{injectSteps:contexts.map(text=>({systemMessage:{systemMessage:text}}))}:{};
    }

    if(event==='Stop'){
      this.clearAgySubagentSpawn(rootPeer.id);
      const activeTurn=typeof p.turn_id==='string'?p.turn_id:this.store.setting<string>('agyActiveTurn:'+rootPeer.id);
      const reason=typeof p.terminationReason==='string'?p.terminationReason:undefined;
      if(reason==='USER_CANCELED'){
        for(const member of this.store.agyFamilyPeers(rootPeer.id))this.questions.cancelPeer(member.id);
        this.cancelAgyWaiter(rootPeer.id,'user_canceled');
        this.store.updatePeer(rootPeer.id,{state:'paused',pauseReason:'interrupted'});
        for(const slot of this.store.slotPeers(rootPeer.id))this.store.updatePeer(slot.id,{state:'paused',pauseReason:'interrupted'});
        this.foregroundHealth.observe(rootPeer,'paused',activeTurn);
        return{};
      }
      if(reason==='TERMINAL_STEP_TYPE'){
        const prev=this.agyOrchestrator(rootPeer.id);
        if(prev?.stagedTransition){
          this.setAgyOrchestrator(rootPeer.id,{active:true,phase:prev.stagedTransition,pendingTransition:prev.stagedTransition,...(prev.lastPrompt!==undefined?{lastPrompt:prev.lastPrompt}:{}),updatedAt:Date.now()});
        }
        return{};
      }
      const prevOrch=this.agyOrchestrator(rootPeer.id);
      if(prevOrch?.stagedTransition){
        const {stagedTransition:_cleared,...rest}=prevOrch;
        this.setAgyOrchestrator(rootPeer.id,{...rest,updatedAt:Date.now()});
      }
      const awaited=this.takeFamilyAgyAwaitReplies(rootPeer);
      if(reason&&reason!=='NO_TOOL_CALL')return{};
      if(rootPeer.state!=='paused'){
        this.store.updatePeer(rootPeer.id,{state:'ready'});
        for(const slot of this.store.slotPeers(rootPeer.id))if(slot.state!=='paused')this.store.updatePeer(slot.id,{state:'ready'});
      }
      this.foregroundHealth.observe(rootPeer,'ready',activeTurn);
      const activePairs=this.store.agyFamilyPeers(rootPeer.id).map(m=>this.store.pairFor(m.id)).filter((pair):pair is Pair=>!!pair&&!pair.paused&&this.enabled(pair.codex));
      if(p.continuationActive===true||this.hasAgyWaiter(rootPeer.id)||!activePairs.length||hostingGate(this.store,rootPeer)||rootPeer.state==='paused')return{};
      if(this.totalAgyPendingCount(rootPeer)>0){
        if(activeTurn)this.turnEnds.confirmStop(rootPeer,activeTurn);
        return{decision:'continue',reason:AGY_WAKE_NOTICE};
      }
      if(this.store.endpoint(rootPeer.id)?.mode==='agy-tui'&&awaited.some(({peer:m,expected})=>{const mp=this.store.pairFor(m.id);return!!mp&&!mp.paused&&this.enabled(mp.codex)&&this.agyReplyUnresolved(m,mp,expected);})){
        if(activeTurn)this.turnEnds.confirmStop(rootPeer,activeTurn);
        return{decision:'continue',reason:"agybridge wake guard: you sent a reply_expected message or question to Codex without arming wait_partner. Call codex.wait_partner once now and end your turn so Codex's reply wakes you automatically."};
      }
      if(activeTurn){
        this.turnEnds.stopped(rootPeer,activeTurn);
        if(rootPeer.owner==='nxbridge')this.turnEnds.complete(rootPeer,{turnId:activeTurn,completedAt:Date.now()});
      }
      queueMicrotask(()=>void this.pump());
      return{};
    }

    return{};
  }

  private async hook(p:Record<string,unknown>):Promise<unknown>{
    const id=z.string().parse(p.session_id??p.conversationId),event=z.string().parse(p.hook_event_name??p.hookEventName);
    const rawHost=p.host==='agy'?'agy':'codex';
    const actor:Actor=p.actor?actorSchema.parse(p.actor):{host:rawHost,sessionId:id,callId:randomUUID()};
    const ruleStartedAt=typeof p.context_key==='string'&&actor.host==='codex'&&!actor.via?
      z.number().finite().optional().parse(p.agybridge_rule_output_started_at??p.nxbridge_rule_output_started_at):undefined;
    if(!actor.memberId&&!actor.binding&&typeof p.context_key==='string'){
      const key=p.context_key,candidates=this.store.peers().filter(peer=>peer.host===actor.host&&peer.sessionId===id&&this.store.endpoints(peer.id).some(endpoint=>{
        const native=endpoint.native??endpoint;return endpoint.active&&!!native.pid&&!!native.procStart&&hookContextMatches(key,id,{host:peer.host,pid:native.pid,procStart:native.procStart});
      }));
      if(candidates.length>1)throw new BridgeError('ambiguous_context','同一原生代次对应多个活动会话，hook 未执行。');
      if(candidates.length===1)actor.memberId=candidates[0]!.id;
    }
    const peer=this.store.resolve(actor);
    if(actor.host==='agy'){
      if(peer&&!this.enabled(peer.id))return event==='PreToolUse'?{decision:'allow'}:{};
      return this.agyHook(p,id,event,actor,peer);
    }

    if(peer&&this.enabled(peer.id)&&typeof p.context_key==='string'&&!p.agent_id&&!p.agent_transcript_path&&!actor.via&&['root','fork'].includes(peer.kind)&&actor.host==='codex'&&actor.sessionId===id){
      const key='hookContext:'+p.context_key;
      if(this.store.setting(key)===undefined){
        const binding=this.store.bindings.validate(actor);let native:{pid:number|null;procStart:string|null}|undefined=binding;
        if(!native&&!this.store.bindings.current(peer.id))try{const endpoint=this.store.endpoint(peer.id);if(endpoint?.active)native=endpoint.native??endpoint;}catch(error){if((error as {code?:string}).code!=='ambiguous_endpoint')throw error;this.store.warnHookContext(p.context_key,id,event,'ambiguous_endpoint',peer.id);}
        if(native?.pid&&native.procStart&&hookContextMatches(p.context_key,id,{host:peer.host,pid:native.pid,procStart:native.procStart})){
          this.store.transaction(()=>{this.store.setSetting(key,id);this.store.event('hook.context.recovered',{peerId:peer.id,sessionId:id,event});});
        }
      }
    }
    if(peer&&!this.enabled(peer.id))return event==='UserPromptSubmit'&&isEmbeddedWake(p.prompt)?{continue:false}:{};
    if(peer&&this.store.bindings.current(peer.id)&&!actor.binding){this.store.warnHookContext(typeof p.context_key==='string'?p.context_key:undefined,id,event,'missing_binding',peer.id);return{};}
    if(event==='UserPromptSubmit'&&!p.agent_id&&!p.agent_transcript_path&&typeof p.prompt==='string'&&/^\s*agybridge\s+pair(?:\s|$)/.test(p.prompt)){
      let reason:string;
      try{
        const binding=this.store.bindings.validate(actor);
        if(!binding||typeof p.context_key!=='string'||!p.context_key.startsWith(binding.pid+':'+binding.procStart+':')||this.store.setting('hookContext:'+p.context_key)!==id)throw new BridgeError('unverified_identity','配对码必须由当前已登记的原生主窗口输入。');
        if(/^\s*agybridge\s+pair\s*$/.test(p.prompt)){
          if(!peer||!['root','fork'].includes(peer.kind)||actor.via)throw new BridgeError('subagent_denied','只有原生主窗口可以选择搭档。');
          this.store.updatePeer(peer.id,{state:'busy',activityAt:Date.now()});
          return{hookSpecificOutput:{hookEventName:event,additionalContext:'User requested the native partner picker. Call agy.choose_partner now; user selects in the native form. Do not send partner messages or perform other task work. Current pairing stays unless user explicitly changes it. After the tool returns, briefly report the result; pick_in_chat -> discuss candidates with user and use select_partner only after their explicit choice.'}};
        }
        const match=/^\s*agybridge\s+pair\s+(\d{4})\s*$/.exec(p.prompt);
        if(!match)throw new BridgeError('pairing_code_invalid','输入 agybridge pair 打开搭档选择，或输入 agybridge pair 和四位配对码。');
        const result=await this.pairCode(actor,match[1]!) as {requester_name:string;message_id?:string};
        reason='已与 AGY 窗口「'+result.requester_name+'」配对。'+(result.message_id?'对方的消息已送出。':'');
      }catch(error){reason=describeError(error);}
      return{decision:'block',reason};
    }
    if(event==='UserPromptSubmit'&&!p.agent_id&&!p.agent_transcript_path&&typeof p.prompt==='string'&&/^\s*agybridge\s+config\s+(?:pending|confirm)(?:\s|$)/.test(p.prompt)){
      let reason:string;
      try{
        const match=/^\s*agybridge config (pending|confirm(?: ([a-f0-9]{16})))\s*$/.exec(p.prompt);
        if(!match)throw new BridgeError('invalid_arguments','请完整输入提案给出的 agybridge config confirm 确认行。');
        const session=this.configurationSession(actor);
        if(!peer||typeof p.context_key!=='string'||!p.context_key.startsWith(session.window+':')||this.store.setting('hookContext:'+p.context_key)!==id)throw new BridgeError('config_context_unverified','确认不是当前已登记的原生根窗口输入，请重新加载并信任 agybridge hooks 后再提出变更。');
        if(match[1]==='pending'){const pending=this.configuration.pending(session);reason=configurationText(pending)??JSON.stringify(pending,null,2);}
        else{const result=this.configuration.confirm(session,match[2]!) as {notice:string};reason=result.notice;}
      }catch(error){reason=describeError(error);}
      return{decision:'block',reason};
    }
    if(event==='UserPromptSubmit'&&!p.agent_id&&!p.agent_transcript_path&&typeof p.prompt==='string'&&/^\s*agybridge\s+routing(?:\s|$)/i.test(p.prompt)){
      let reason:string;
      try{
        const binding=this.store.bindings.validate(actor);
        if(!peer||!binding||typeof p.context_key!=='string'||!p.context_key.startsWith(binding.pid+':'+binding.procStart+':')||this.store.setting('hookContext:'+p.context_key)!==id)throw new BridgeError('unverified_identity','路由配置命令必须由当前已登记的原生根窗口输入。');
        reason=this.handleRoutingShortcut(actor,p.prompt,peer);
      }catch(error){reason=describeError(error);}
      return{decision:'block',reason};
    }
    const tool=p.tool_input as Record<string,unknown>|undefined;
    const expand=event==='PreToolUse'&&typeof p.tool_name==='string'&&/(?:^|[._]|^collaboration)spawn_agent$/.test(p.tool_name)&&typeof tool?.message==='string'&&tool.message.includes('nxref:');
    const deny=(reason:string)=>({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:referenceDeny(reason)}});
    if(!peer){this.store.warnHookContext(typeof p.context_key==='string'?p.context_key:undefined,id,event,'unregistered');return expand?deny('root session not registered'):{};}
    if(typeof p.context_key==='string'){
      const key='hookContext:'+p.context_key;
      if(this.store.setting(key)!==id){this.store.warnHookContext(p.context_key,id,event,this.store.setting(key)===undefined?'missing':'mismatch',peer.id);return expand?deny('root context unverified'):{};}
    }
    if(event==='SubagentStop'&&typeof p.agent_id==='string'){
      if(typeof p.last_assistant_message==='string'&&p.last_assistant_message.trim()){
        this.references.capture(peer,p.agent_id,p.last_assistant_message);
        if(typeof p.agent_path==='string')this.references.capture(peer,p.agent_path,p.last_assistant_message);
      }
      this.subagentCompletions.record(peer,p.agent_id,p.turn_id,p.agent_path,p.transcript_path);
      queueMicrotask(()=>void this.pump());
      return{};
    }
    if(expand){
      try{return{hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{...tool,message:this.references.expand(peer,tool!.message as string)}}};}
      catch(error){return deny(modelError(error).message);}
    }
    if(p.agent_id||p.agent_transcript_path)return{};
    const rootRuleStartedAt=['root','fork'].includes(peer.kind)?ruleStartedAt:undefined;
    const synthetic=event==='UserPromptSubmit'&&isEmbeddedWake(p.prompt);
    const completionContext=event==='UserPromptSubmit'?this.subagentCompletions.context(peer):undefined;
    if(event==='SessionStart'&&p.source!=='compact'||event==='UserPromptSubmit'&&typeof p.prompt==='string'&&p.prompt.trim()&&!synthetic)this.daemons.nativeInteraction(peer);
    const wakeContexts:string[]=[];
    const completionNotice=event==='UserPromptSubmit'?completionWakeId(p.prompt):undefined;
    const nativeTurnId=typeof p.turn_id==='string'&&p.turn_id?p.turn_id:undefined,toolId=typeof p.tool_use_id==='string'?p.tool_use_id:undefined;
    const hookBoundary=rootRuleStartedAt??null;
    if(synthetic){
      const endpoint=this.store.endpoint(peer.id);
      const current=()=>{
        const pair=this.store.pairFor(peer.id);
        return !!completionContext&&!!pair&&this.subagentCompletions.context(peer)===completionContext&&!!endpoint&&codexRuntimeEndpoint(this.store.endpoint(peer.id),endpoint,'route');
      };
      const allowed=()=>this.subagentContextAllowed(peer,true);
      const currentTurn=()=>endpoint?.mode!=='embedded'||!nativeTurnId||hookBoundary===null||this.foregroundHealth.canStart(peer,nativeTurnId,hookBoundary);
      if(!completionContext||!current()||!currentTurn())return{continue:false};
      const release=this.subagentCompletions.holdWakeHook(peer,completionContext,
        hookDeadline(hookBoundary??Date.now(),hookBudget(actor.host,event).request));
      if(!release)return{continue:false};
      try{
        await this.runtimeHealth.refreshCodexPermission(peer,p.transcript_path);
        if(!release.current()||!current()||!currentTurn())return{continue:false};
        if(completionNotice&&!this.turnEnds.consumeQueued(peer,completionNotice,nativeTurnId))return{continue:false};
        if(!allowed())return{continue:false};
        if(!completionNotice&&!this.store.pendingCount(peer.id)){
          const discard=()=>{this.store.event('wake.discarded',{peerId:peer.id,sessionId:id});return{continue:false};};
          const pair=this.store.pairFor(peer.id);
          if(!pair)return discard();
          const scope=this.runtimeHealth.noticeScope(pair,peer),offered=await this.runtimeHealth.prepareNotices(actor,undefined,false);
          const currentPair=this.store.pairFor(peer.id);
          if(!release.current()||!current()||!currentTurn()||!allowed()||!currentPair||this.runtimeHealth.noticeScope(currentPair,peer)!==scope)return discard();
          const notices=this.runtimeHealth.admitNotices(currentPair,peer,offered,scope,true,true);
          if(!notices.length&&!this.subagentCompletions.available(peer)&&!this.store.pendingCount(peer.id))return discard();
          if(notices.length){
            for(const notice of notices)for(const noticeId of notice.interventionIds??(notice.interventionId?[notice.interventionId]:[])){this.turnEnds.entered(peer,noticeId);if(nativeTurnId)this.turnEnds.started(peer,nativeTurnId,noticeId);}
            wakeContexts.push('agybridge: runtime health facts only; no partner message pickup required',...notices.map(runtimeNoticeText));
          }
        }
        if(endpoint&&nativeTurnId&&this.store.pendingCount(peer.id))this.turnEndEvidence.partner(peer,endpoint,nativeTurnId,this.store.pendingFacts(peer.id).map(message=>message.id));
        this.wakeSignals.consumed(peer.id);
        this.subagentCompletions.started(peer,true);
      }finally{release();}
    }
    const timing=z.object({identityMs:z.number().nonnegative(),registrationMs:z.number().nonnegative(),elapsedBeforeBrokerMs:z.number().nonnegative()}).safeParse(p.agybridge_timing??p.nxbridge_timing);
    this.store.setSetting('lastHook',{peerId:peer.id,event,at:Date.now(),...(typeof p.turn_id==='string'?{turnId:p.turn_id}:{}),...(timing.success?{timing:timing.data}:{})});
    this.store.setSetting('hookCallFailure:'+peer.id,null);
    this.pairAnomalies.integration(peer,{hookSeen:true,...(event==='SessionStart'?{sessionStart:true as const}:{}),...(event==='UserPromptSubmit'?{nativeInput:true as const}:{})});
    const recoveredInterrupt=event==='Interrupt'&&this.recoveredCodexInterrupt(peer,p.turn_id);
    if(event==='Interrupt'&&!recoveredInterrupt){this.questions.cancelPeer(peer.id);this.store.updatePeer(peer.id,{state:'paused',pauseReason:'interrupted'});}
    if(event==='SessionEnd'){this.configuration.cancel({host:'codex',sessionId:id});this.store.endContext(actor);return{};}
    if(event==='UserPromptSubmit'){
      if(this.store.endpoint(peer.id)?.mode==='embedded'){
        const observed=this.foregroundHealth.observe(peer,'start',nativeTurnId,undefined,!synthetic,undefined,undefined,hookBoundary);
        if(!observed&&!synthetic)return{};
      }
      this.store.setSetting('communicationTurn:'+peer.id,randomUUID());
      if(typeof p.turn_id==='string')this.turnEnds.begin(peer,p.turn_id);
      this.store.updatePeer(peer.id,{state:'busy',...(!synthetic&&typeof p.prompt==='string'&&p.prompt.trim()?{activityAt:Date.now()}:{})});
    }
    if(typeof p.transcript_path==='string'){
      const endpoint=this.runtimeEndpoint(peer.id);if(endpoint)this.deletedSessions.observe(peer,endpoint,p.transcript_path);
      const known=this.store.setting<{sessionId:string;file:string}>('codexTranscript:'+peer.id);
      if(known?.sessionId!==peer.sessionId||known.file!==p.transcript_path)this.store.setSetting('codexTranscript:'+peer.id,{sessionId:peer.sessionId,file:p.transcript_path});
    }
    if(event==='PreToolUse')this.foregroundHealth.observe(peer,'tool_start',nativeTurnId,toolId,!String(p.tool_name).endsWith('receive_messages'),undefined,undefined,hookBoundary);
    if(event==='PostToolUse')this.foregroundHealth.observe(peer,'tool_end',nativeTurnId,toolId,!String(p.tool_name).endsWith('receive_messages'),p.tool_response,typeof p.tool_name==='string'?p.tool_name:undefined,hookBoundary);
    if(event==='PermissionRequest')this.foregroundHealth.observe(peer,'human',nativeTurnId,toolId,true,undefined,undefined,hookBoundary);
    if(event==='Interrupt'&&!recoveredInterrupt)this.foregroundHealth.observe(peer,'paused',nativeTurnId,undefined,true,undefined,undefined,hookBoundary);
    if(event==='Stop'){
      const health=this.runtimeHealth.peerHealth(peer);
      const endpoint=this.store.endpoint(peer.id);
      if(endpoint&&nativeTurnId&&(!health||health.turnId===nativeTurnId)){
        if(p.stop_hook_active===true)this.turnEnds.confirmStop(peer,nativeTurnId);
        const stats=this.turnEndEvidence.get(peer,endpoint,nativeTurnId)??{startedAt:Date.now(),covered:false,actions:0,workTools:0};
        const result=this.turnEnds.checkStop(peer,{turn_id:nativeTurnId,stop_hook_active:p.stop_hook_active===true,stats});
        if(result.block){this.store.updatePeer(peer.id,{state:'busy'});return{decision:'block',reason:result.block};}
        this.turnEnds.stopped(peer,nativeTurnId);
      }
      this.subagentCompletions.settle(peer,p.transcript_path,nativeTurnId);
      this.foregroundHealth.observe(peer,'ready',nativeTurnId,undefined,true,undefined,undefined,hookBoundary);
      queueMicrotask(()=>void this.pump());
    }
    const permission=p.permission_mode;
    if(typeof p.model==='string'){const profile=runtimeProfile(peer,{model:p.model});this.store.updatePeer(peer.id,{model:profile.model,effort:profile.effort});}
    if(typeof permission==='string'&&codexHookApproval(permission)!=='unknown'){
      const endpoint=this.store.endpoint(peer.id);
      if(endpoint){const observed=observeCodexPermission(endpoint,peer.sessionId,{approval:codexHookApproval(permission)},'native-hook');this.store.saveEndpoint(observed);this.store.updatePeer(peer.id,{permission:daemonPermission(observed.codexPermission??{})});}
    }
    if(!synthetic)await this.runtimeHealth.refreshCodexPermission(peer,p.transcript_path);
    if(event==='PostToolUse'&&typeof p.tool_name==='string'&&(p.tool_name.endsWith('receive_messages')||/^(?:mcp__(?:agy|agybridge_codex|plugin_agybridge_(?:agy|codex))__|agy\.)?read_messages$/.test(p.tool_name))){
      for(const msgId of receivedIds(p.tool_response))try{const m=this.store.message(msgId);if(m.to===peer.id&&['unknown','runtimeQueued'].includes(m.state)){this.store.transition(m.id,'contextObserved','宿主 PostToolUse 确认取件输出进入上下文');this.communicationTips.partnerReceived(peer,m);}}catch{}
    }
    const contexts:string[]=[...wakeContexts];
    if(event==='UserPromptSubmit'){
      if(this.subagentContextAllowed(peer,synthetic)){const completion=this.subagentCompletions.consume(peer,completionContext);if(completion)contexts.push(completion);}
    }
    if(event==='UserPromptSubmit'&&typeof p.prompt==='string'&&/^\s*agybridge\s+(?:pickup|收信)\s*$/i.test(p.prompt)){
      contexts.push('agybridge pickup trigger: collect pending partner messages with receive_messages. This trigger grants no approvals and supplies no selection or task answer. If the inbox is empty, report that fact without starting another task.');
      this.store.event('message.pickup.requested',{peerId:peer.id,sessionId:peer.sessionId});
    }
    if(event==='SessionStart'&&['compact','resume'].includes(String(p.source))&&this.store.pairFor(peer.id)){
      const messageIds=z.array(z.string().min(1).max(128)).optional().parse(p.agybridge_compacted_message_ids??p.nxbridge_compacted_message_ids);
      const recovery=this.recovery.facts(actor,{includeMessages:p.source==='compact',messageIds});if(recovery)contexts.push(recovery.text);
    }
    if(event==='SessionStart'||(event==='UserPromptSubmit'&&!synthetic)){
      const routingCtx=this.routingContextForHook(peer,actor.binding?.epoch,event==='SessionStart');
      if(routingCtx)contexts.push(routingCtx);
    }
    if(['PostToolUse','UserPromptSubmit'].includes(event)&&!hostingGate(this.store,this.store.peer(peer.id))&&!['paused','needsHuman'].includes(this.store.peer(peer.id).state)){
      if(this.store.pendingCount(peer.id))contexts.push(WAKE_NOTICE);
      else if(this.staleDeliveryPending(peer))contexts.push(DELIVERY_NOTICE_PICKUP);
    }
    if(event==='PostToolUse'&&!providerBlocked(this.runtimeHealth.peerHealth(peer))){const tip=this.communicationTips.syncTip(peer,this.config.syncTipMinutes);if(tip)contexts.push(tip);}
    if(contexts.length)return{hookSpecificOutput:{hookEventName:event,additionalContext:contexts.join('\n')}};
    return{};
  }
}

function receivedIds(response:any):string[]{
  if(typeof response==='string'){try{return receivedIds(JSON.parse(response));}catch{return[];}}
  if(!response||typeof response!=='object')return[];
  if(Array.isArray(response.messages))return response.messages.map((m:any)=>m?.message_id).filter((id:unknown)=>typeof id==='string');
  return Array.isArray(response.content)?response.content.filter((c:any)=>c.type==='text').flatMap((c:any)=>receivedIds(c.text)):[];
}
