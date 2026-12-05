import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Store } from '../storage/store.js';
import { Broker, type Adapters } from '../broker/coordinator.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import { loadBridgeConfig } from '../config/configuration.js';
import { profileDefaults } from '../broker/profiles/frozen-profile.js';
import { ownedCodexPolicy, startOwnedCodex } from '../hosts/owned-launch-policy.js';
import { codexProfileEvidence } from '../hosts/codex/codex-permission.js';
import { codexSubagentLaunchArgs } from '../hosts/codex/adapter.js';
import { CONSULT_PARTNER_TOOL } from '../integration/mcp/server.js';
import type { RpcClient } from '../ipc/rpc.js';
import type { BridgeConfig, Endpoint, ModelProfile, Peer } from '../types.js';
import { FakeAdapter } from './support/fake-adapter.js';
import { registration } from './support/registration.js';
import { temporary, temporaryDirectory } from './support/temporary.js';

function orchestratorFixture(t: test.TestContext, overrides: Partial<BridgeConfig> = {}) {
  const tmp = temporaryDirectory(), home = tmp.directory, store = new Store(':memory:');
  const codex = new FakeAdapter(), agy = new FakeAdapter();
  const baseCreate = codex.create.bind(codex);
  codex.create = async (peer, ...args) => {
    const reg = await baseCreate(peer, ...args);
    const requested = (codex as unknown as { modelProfile?: (p: Peer) => ModelProfile }).modelProfile?.(peer) ?? {};
    return { ...reg, ...(requested.model ? { model: requested.model } : {}), ...(requested.effort !== undefined ? { effort: requested.effort } : {}), ...(requested.serviceTier !== undefined ? { serviceTier: requested.serviceTier } : {}) };
  };
  const broker = new Broker(
    store,
    { ...DEFAULT_CONFIG, implicit: 'on-demand', codexBinary: process.execPath, agyBinary: process.execPath, codexHome: home, agyHome: home, ...overrides },
    { codex, agy } as unknown as Adapters,
    home,
  );
  t.after(async () => { await broker.stop(); store.close(); await tmp.cleanup(); });
  const agyInput = registration('agy', 'conv-orch');
  agyInput.endpoint.configHome = home;
  agyInput.endpoint.mode = 'agy-tui';
  const a = store.register(agyInput);
  store.saveEndpoint({ ...store.endpoint(a.id)!, mode: 'agy-tui' });
  const actor = { host: 'agy' as const, sessionId: 'conv-orch', callId: 'call-0' };
  const hook = (event: string, fields: Record<string, unknown> = {}) => broker.dispatch('hook', {
    host: 'agy', conversationId: 'conv-orch', hookEventName: event, ...fields,
  }) as Promise<{ decision?: string; reason?: string; injectSteps?: { systemMessage: { systemMessage: string } }[] }>;
  return { home, store, broker, a, actor, codex, agy, hook };
}

test('Orchestrator 配置项解析与双槽位推荐模型默认值正确生效', t => {
  const home = temporary(t);
  writeFileSync(path.join(home, 'config.toml'), [
    '[collaboration]',
    'orchestrator_mode = "single"',
    'codex_subagents = "host"',
    '[partners.codex.plan]',
    'model = "gpt-6.2-astra"',
    'effort = "max"',
    'sandbox = "host-default"',
    '[partners.codex.execute]',
    'model = "gpt-6.2-sol"',
    'effort = "high"',
    'service_tier = "fast"',
  ].join('\n'), 'utf8');
  const loaded = loadBridgeConfig(home);
  assert.equal(loaded.orchestratorMode, 'single');
  assert.equal(loaded.codexSubagents, 'host');
  assert.equal(loaded.partnerProfiles?.codexPlan?.model, 'gpt-6.2-astra');
  assert.equal(loaded.partnerProfiles?.codexPlan?.effort, 'max');
  assert.equal(loaded.partnerProfiles?.codexPlan?.sandbox, 'host-default');
  assert.equal(loaded.partnerProfiles?.codexExecute?.model, 'gpt-6.2-sol');
  assert.equal(loaded.partnerProfiles?.codexExecute?.effort, 'high');
  assert.equal(loaded.partnerProfiles?.codexExecute?.serviceTier, 'fast');

  const defaultHome = temporary(t);
  const defaults = loadBridgeConfig(defaultHome);
  assert.equal(defaults.orchestratorMode, 'dual');
  assert.equal(defaults.codexSubagents, 'enabled');
  const planProfile = profileDefaults(defaultHome, defaults, 'codex', {}, 'plan');
  const execProfile = profileDefaults(defaultHome, defaults, 'codex', {}, 'execute');
  assert.equal(planProfile.model, 'gpt-6.2-astra');
  assert.equal(planProfile.effort, 'xhigh');
  assert.equal(execProfile.model, 'gpt-6.2-sol');
  assert.equal(execProfile.effort, 'xhigh');

  assert.deepEqual(codexSubagentLaunchArgs(defaults), ['-c', 'features.multi_agent=true', '-c', 'features.multi_agent_v2=true']);
  assert.deepEqual(codexSubagentLaunchArgs(loaded), []);
  assert.equal(CONSULT_PARTNER_TOOL.annotations.readOnlyHint, true);
  assert.doesNotMatch(JSON.stringify(CONSULT_PARTNER_TOOL), /\p{Script=Han}/u);
});

test('plan 槽位只读启动策略强制 read-only 沙箱并拒绝非只读回执', async () => {
  for (const source of ['prompting', 'bypass', 'unknown'] as const) {
    const policy = ownedCodexPolicy(source, { readOnly: true });
    assert.equal(policy.sandbox, 'read-only');
    assert.equal(policy.approvalPolicy, source === 'bypass' ? 'never' : 'on-request');
  }
  const calls: { method: string; params: any }[] = [];
  const okRpc = {
    request: async (method: string, params: any) => {
      calls.push({ method, params });
      return { thread: { id: 'plan-thread' }, approvalsReviewer: 'user', approvalPolicy: 'never', sandbox: { type: 'readOnly' } };
    },
  } as RpcClient;
  const started = await startOwnedCodex(okRpc, '/project', 'bypass', undefined, undefined, undefined, undefined, { readOnly: true });
  assert.equal(started.thread.id, 'plan-thread');
  assert.equal(calls[0]!.params.sandbox, 'read-only');
  assert.equal(calls[0]!.params.config.sandbox_mode, 'read-only');

  const badRpc = {
    request: async (method: string) => method === 'thread/loaded/list'
      ? { data: [] }
      : { thread: { id: 'bad-thread' }, approvalsReviewer: 'user', approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } },
  } as RpcClient;
  await assert.rejects(
    startOwnedCodex(badRpc, '/project', 'bypass', undefined, undefined, undefined, undefined, { readOnly: true }),
    { code: 'autonomous_policy_unavailable' },
  );
});

test('dual 模式完整 Orchestrator 生命周期：双槽位异构模型、只读沙箱、exit_plan_mode 守卫与跨槽位 nxref 交接', async t => {
  const f = orchestratorFixture(t, { orchestratorMode: 'dual' });

  // 1. PreInvocation with orchestrator model enters plan phase
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Design feature X' });

  // 2. Plan consultation creates read-only plan Codex (default gpt-6.2-astra xhigh)
  const planSent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'consult-1' },
    message: 'Review architecture invariants for feature X',
    reply_expected: true,
    agy_phase: 'plan',
    partner_role: 'plan',
  }) as { message_id: string; partner_role?: string; agy_phase?: string };
  assert.equal(planSent.partner_role, 'plan');
  assert.equal(planSent.agy_phase, 'plan');

  const planSlot = f.store.slotPeers(f.a.id).find(p => p.orchestratorRole === 'plan')!;
  assert.ok(planSlot, 'plan virtual slot peer should exist');
  const planPair = f.store.pairFor(planSlot.id)!;
  assert.equal(planPair.role, 'plan');
  const planCodex = f.store.peer(planPair.codex);
  assert.equal(planCodex.orchestratorRole, 'plan');
  assert.equal(f.codex.createdReadOnly.get(planCodex.id), true);
  assert.equal(f.broker.profiles.intent(planCodex)?.requested.model, 'gpt-6.2-astra');
  assert.equal(planCodex.model, 'gpt-6.2-astra');
  assert.equal(planCodex.effort, 'xhigh');

  // Verify Codex receives agy_phase='plan' and read-only guidance
  const planReceived = f.broker.receive({ host: 'codex', sessionId: planCodex.sessionId!, callId: 'rx-plan' }) as {
    messages: { message_id: string; agy_phase?: string; phase_guidance?: string }[];
  };
  assert.equal(planReceived.messages.length, 1);
  assert.equal(planReceived.messages[0]!.agy_phase, 'plan');
  assert.match(planReceived.messages[0]!.phase_guidance!, /READ-ONLY/);

  // 3. exit_plan_mode denied while reply_expected is unanswered without waiter
  const denyPending = await f.hook('PreToolUse', { toolCall: { id: 'ep-1', name: 'exit_plan_mode', args: { plan: 'draft' } } });
  assert.equal(denyPending.decision, 'deny');
  assert.match(denyPending.reason!, /wait_partner/);

  // 4. Plan Codex replies -> exit_plan_mode still denied while reply is unread in inbox
  const planReply = f.store.accept(planPair, planCodex, 'Invariant critique: enforce idempotency on token bucket', 'plan-reply-1', planSent.message_id);
  const denyUnread = await f.hook('PreToolUse', { toolCall: { id: 'ep-2', name: 'exit_plan_mode', args: { plan: 'draft' } } });
  assert.equal(denyUnread.decision, 'deny');
  assert.match(denyUnread.reason!, /receive_messages|wait_partner/);

  // 5. wait_partner drains plan reply with partner_role='plan'
  const waited = await f.broker.dispatch('agy.wait', { actor: { ...f.actor, callId: 'wait-plan' }, timeout_ms: 1000 }) as {
    status: string;
    messages: { message_id: string; partner_role?: string; message: string }[];
  };
  assert.equal(waited.status, 'received');
  assert.equal(waited.messages.length, 1);
  assert.equal(waited.messages[0]!.message_id, planReply.id);
  assert.equal(waited.messages[0]!.partner_role, 'plan');

  // 6. Now exit_plan_mode is allowed and sets execute phase; TERMINAL_STEP_TYPE Stop preserves state
  const allowExit = await f.hook('PreToolUse', { toolCall: { id: 'ep-3', name: 'exit_plan_mode', args: { plan: 'final' } } });
  assert.equal(allowExit.decision, 'allow');
  assert.deepEqual(await f.hook('Stop', { terminationReason: 'TERMINAL_STEP_TYPE' }), {});

  // 7. Execution turn PreInvocation (even with same lastUserInput and orchestrator modelName) stays in execute phase
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Design feature X' });

  // Capture an AGY subagent output on root to verify cross-slot nxref:agent + nxref:msg
  f.broker.references.capture(f.a, 'sub-research-1', 'Subagent repo findings: module A owns queue');

  // 8. Execute send spawns independent execute Codex (readOnly=false, gpt-6.2-sol) and expands plan reply nxref
  const execSent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'exec-1' },
    message: `Implement per plan.\nCritique: nxref:msg:${planReply.id}\nSurvey: nxref:agent:sub-research-1`,
    reply_expected: true,
  }) as { message_id: string; partner_role?: string; agy_phase?: string };
  assert.equal(execSent.partner_role, 'execute');
  assert.equal(execSent.agy_phase, 'execute');

  const execPair = f.store.pairFor(f.a.id)!;
  assert.notEqual(execPair.id, planPair.id);
  const execCodex = f.store.peer(execPair.codex);
  assert.notEqual(execCodex.id, planCodex.id);
  assert.equal(f.codex.createdReadOnly.get(execCodex.id), false);
  assert.equal(f.broker.profiles.intent(execCodex)?.requested.model, 'gpt-6.2-sol');
  assert.equal(execCodex.model, 'gpt-6.2-sol');
  assert.equal(execCodex.effort, 'xhigh');

  const execReceived = f.broker.receive({ host: 'codex', sessionId: execCodex.sessionId!, callId: 'rx-exec' }) as {
    messages: { message: string; agy_phase?: string; phase_guidance?: string }[];
  };
  assert.equal(execReceived.messages.length, 1);
  assert.equal(execReceived.messages[0]!.agy_phase, 'execute');
  assert.match(execReceived.messages[0]!.message, /enforce idempotency on token bucket/);
  assert.match(execReceived.messages[0]!.message, /Subagent repo findings: module A owns queue/);

  // 9. status reports orchestrator dual view with both slots; partner_role selects specific slot
  const st = await f.broker.dispatch('status', { actor: f.actor, model_view: true }) as any;
  assert.equal(st.paired, true);
  assert.equal(st.partner.member_id, execCodex.id);
  assert.equal(st.orchestrator.mode, 'dual');
  assert.equal(st.orchestrator.phase, 'execute');
  assert.equal(st.orchestrator.slots.plan.paired, true);
  assert.equal(st.orchestrator.slots.plan.partner.member_id, planCodex.id);
  assert.equal(st.orchestrator.slots.plan.partner.sandbox, 'read-only');
  assert.equal(st.orchestrator.slots.execute.paired, true);
  assert.equal(st.orchestrator.slots.execute.partner.member_id, execCodex.id);

  const planSt = await f.broker.dispatch('status', { actor: f.actor, model_view: true, partner_role: 'plan' }) as any;
  assert.equal(planSt.partner.member_id, planCodex.id);
  assert.equal(planSt.partner_role, 'plan');

  // 10. partner_profile targets plan vs execute independently
  const profileUpdates: { peerId: string; profile: ModelProfile }[] = [];
  (f.codex as unknown as { setProfile: (p: Peer, e: Endpoint, profile: ModelProfile, guard: () => void) => Promise<ModelProfile> }).setProfile =
    async (p, _e, profile, guard) => { guard(); profileUpdates.push({ peerId: p.id, profile }); return { model: p.model, effort: p.effort, ...profile }; };
  const planProfileSet = await f.broker.dispatch('partner.profile', {
    actor: { ...f.actor, callId: 'prof-plan' },
    action: 'set',
    partner_role: 'plan',
    model: 'gpt-6.2-astra',
    effort: 'max',
  }) as { partner_role?: string; effective?: ModelProfile };
  assert.equal(planProfileSet.partner_role, 'plan');
  assert.equal(profileUpdates.at(-1)?.peerId, planCodex.id);

  // 11. read_messages spans both plan and execute slots
  const history = await f.broker.dispatch('messages.read', {
    actor: { ...f.actor, callId: 'read-all' },
    message_ids: [planReply.id, execSent.message_id],
  }) as { messages: { message_id: string; partner_role?: string; agy_phase?: string }[] };
  assert.equal(history.messages.length, 2);
  assert.equal(history.messages.find(m => m.message_id === planReply.id)?.partner_role, 'plan');
  assert.equal(history.messages.find(m => m.message_id === execSent.message_id)?.agy_phase, 'execute');

  // 12. Plan Codex question answered by root AGY actor auto-projects to plan slot
  const asked = await f.broker.dispatch('question.create', {
    actor: { host: 'codex', sessionId: planCodex.sessionId!, callId: 'q-plan' },
    questions: [{ id: 'scope', header: 'Scope', question: 'Keep legacy API?' }],
  }) as { request_id: string };
  const answered = await f.broker.dispatch('question.answer', {
    actor: { ...f.actor, callId: 'ans-plan' },
    input: { request_id: asked.request_id, action: 'answer', answers: { scope: { answers: ['Yes'] } }, rationale: 'Required for compatibility' },
  }) as { status: string };
  assert.equal(answered.status, 'answered');

  // 13. choose_partner (pair.code) on plan slot + select_partner cancel auto-projects by selection_id
  const picker = await f.broker.dispatch('pair.code', {
    actor: { ...f.actor, callId: 'pick-plan' },
    partner_role: 'plan',
  }) as { selection_id: string };
  const declined = await f.broker.dispatch('pair.selection.commit', {
    actor: { ...f.actor, callId: 'cancel-plan' },
    selection_id: picker.selection_id,
    action: 'cancel',
  }) as { status: string };
  assert.equal(declined.status, 'selection_declined');

  // 14. enter_plan_mode returns to plan phase; brand-new user prompt also starts in plan phase & reuses plan Codex
  await f.hook('PreToolUse', { toolCall: { id: 'en-1', name: 'enter_plan_mode', args: { reason: 'review' } } });
  await f.hook('PostToolUse', { toolCall: { id: 'en-1', name: 'enter_plan_mode', args: { reason: 'review' } } });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Design feature X' });
  const reviewSent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'review-1' },
    message: 'Review checkpoint',
    reply_expected: false,
  }) as { partner_role?: string; agy_phase?: string };
  assert.equal(reviewSent.partner_role, 'plan');
  assert.equal(reviewSent.agy_phase, 'plan');
  assert.equal(f.codex.created.length, 2, 'reuses existing plan and execute Codex peers without spawning a 3rd');

  await f.hook('PreToolUse', { toolCall: { id: 'ep-4', name: 'exit_plan_mode', args: { plan: 'resume' } } });
  await f.hook('PostToolUse', { toolCall: { id: 'ep-4', name: 'exit_plan_mode', args: { plan: 'resume' } } });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Design feature X' });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Follow-up task Y' });
  const followUp = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'follow-1' },
    message: 'Plan follow-up task Y',
    reply_expected: false,
  }) as { partner_role?: string; agy_phase?: string };
  assert.equal(followUp.partner_role, 'plan');
  assert.equal(followUp.agy_phase, 'plan');
  assert.equal(f.codex.created.length, 2);
});

test('exit_plan_mode 取消不误切 execute、wait_partner 超时不放行守卫、managed+read-only 准确识别只读沙箱', async t => {
  const f = orchestratorFixture(t, { orchestratorMode: 'dual' });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Verify edge cases' });

  const sent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'edge-plan' },
    message: 'Check edge cases',
    reply_expected: true,
    agy_phase: 'plan',
    partner_role: 'plan',
  }) as { message_id: string };

  // wait_partner timing out MUST NOT clear plan reply expectation
  const timedOut = await f.broker.dispatch('agy.wait', { actor: { ...f.actor, callId: 'edge-timeout' }, timeout_ms: 15 }) as { status: string };
  assert.equal(timedOut.status, 'timeout');
  const stillDenied = await f.hook('PreToolUse', { toolCall: { id: 'edge-ep-1', name: 'exit_plan_mode', args: {} } });
  assert.equal(stillDenied.decision, 'deny');

  // Once reply arrives and is drained, allow PreToolUse(exit_plan_mode) — but simulate failed/canceled exit (no PostToolUse, Stop=NO_TOOL_CALL)
  const planSlot = f.store.slotPeers(f.a.id).find(p => p.orchestratorRole === 'plan')!;
  const planPair = f.store.pairFor(planSlot.id)!;
  const planCodex = f.store.peer(planPair.codex);
  f.store.accept(planPair, planCodex, 'All clear', 'edge-reply', sent.message_id);
  const drained = await f.broker.dispatch('agy.wait', { actor: { ...f.actor, callId: 'edge-drain' }, timeout_ms: 1000 }) as { status: string };
  assert.equal(drained.status, 'received');

  const allowedPre = await f.hook('PreToolUse', { toolCall: { id: 'edge-ep-2', name: 'exit_plan_mode', args: {} } });
  assert.equal(allowedPre.decision, 'allow');
  // Exit failed/canceled: normal Stop without TERMINAL_STEP_TYPE or PostToolUse clears stagedTransition
  await f.hook('Stop', { terminationReason: 'NO_TOOL_CALL' });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Verify edge cases' });
  const stillPlan = await f.broker.dispatch('status', { actor: f.actor, model_view: true }) as any;
  assert.equal(stillPlan.orchestrator.phase, 'plan');

  // codexProfileEvidence keeps sandbox='read-only' even when permissionProfile.type==='managed'
  const evidence = codexProfileEvidence({
    verified: true,
    complete: true,
    meta: {},
    settings: {
      permissionProfile: { type: 'managed' } as any,
      sandbox: { type: 'readOnly' } as any,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
    },
  } as any);
  assert.equal(evidence?.sandbox, 'read-only');
  assert.equal(evidence?.approval, 'prompting');
  assert.equal(evidence?.autoReview, true);
});

test('single 模式复用单个 Codex 配对并在 plan/execute 阶段透传 agy_phase 与 exit_plan_mode 守卫', async t => {
  const f = orchestratorFixture(t, { orchestratorMode: 'single' });
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Refactor module Z' });

  const planSent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'single-plan' },
    message: 'Audit module Z before coding',
    reply_expected: true,
    agy_phase: 'plan',
    partner_role: 'plan',
  }) as { message_id: string; agy_phase?: string };
  assert.equal(planSent.agy_phase, 'plan');
  assert.equal(f.store.slotPeers(f.a.id).length, 0, 'single mode does not create virtual plan slots');
  assert.equal(f.codex.created.length, 1);

  const pair = f.store.pairFor(f.a.id)!;
  const sharedCodex = f.store.peer(pair.codex);
  const rxPlan = f.broker.receive({ host: 'codex', sessionId: sharedCodex.sessionId!, callId: 'rx-s1' }) as {
    messages: { agy_phase?: string; phase_guidance?: string }[];
  };
  assert.equal(rxPlan.messages[0]!.agy_phase, 'plan');
  assert.match(rxPlan.messages[0]!.phase_guidance!, /READ-ONLY/);

  // exit_plan_mode blocked until reply received
  assert.equal((await f.hook('PreToolUse', { toolCall: { id: 'sep-1', name: 'exit_plan_mode', args: {} } })).decision, 'deny');
  f.store.accept(pair, sharedCodex, 'Looks safe, watch out for null edge case', 'single-reply', planSent.message_id);
  const drained = await f.broker.dispatch('agy.wait', { actor: { ...f.actor, callId: 'wait-s1' }, timeout_ms: 1000 }) as { status: string };
  assert.equal(drained.status, 'received');
  assert.equal((await f.hook('PreToolUse', { toolCall: { id: 'sep-2', name: 'exit_plan_mode', args: {} } })).decision, 'allow');
  await f.hook('PostToolUse', { toolCall: { id: 'sep-2', name: 'exit_plan_mode', args: {} } });

  // Execute phase reuses the exact same Codex peer with agy_phase='execute'
  await f.hook('PreInvocation', { modelName: 'gemini-pro-orchestrator', lastUserInput: 'Refactor module Z' });
  const execSent = await f.broker.dispatch('send', {
    actor: { ...f.actor, callId: 'single-exec' },
    message: 'Now implement module Z refactor',
    reply_expected: false,
  }) as { agy_phase?: string };
  assert.equal(execSent.agy_phase, 'execute');
  assert.equal(f.codex.created.length, 1);

  const rxExec = f.broker.receive({ host: 'codex', sessionId: sharedCodex.sessionId!, callId: 'rx-s2' }) as {
    messages: { agy_phase?: string; phase_guidance?: string }[];
  };
  assert.equal(rxExec.messages[0]!.agy_phase, 'execute');
  assert.match(rxExec.messages[0]!.phase_guidance!, /Execution phase/);

  const st = await f.broker.dispatch('status', { actor: f.actor, model_view: true }) as any;
  assert.equal(st.orchestrator.mode, 'single');
  assert.equal(st.orchestrator.phase, 'execute');
  assert.equal(st.orchestrator.slots.shared.partner.member_id, sharedCodex.id);
});
