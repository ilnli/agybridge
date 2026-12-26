import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Store } from '../storage/store.js';
import { Broker, type Adapters } from '../broker/coordinator.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import { loadBridgeConfig } from '../config/configuration.js';
import {
  ROUTING_PROFILE_MAX_BYTES,
  ROUTING_PROFILE_TOOL,
  deleteRoutingProfile,
  formatRoutingProfilePrompt,
  listRoutingProfiles,
  normalizeRoutingProfileName,
  parseRoutingProfileMarkdown,
  readRoutingProfile,
  resolveRoutingProfile,
  saveRepoRoutingFile,
  saveRoutingProfile,
  setProjectRoutingBinding,
} from '../config/routing-profiles.js';
import { formatRoutingCommandResult, routingCommand } from '../app/commands/routing-command.js';
import { agyAcpSessionMeta, formatPartnerEnvelope } from '../hosts/agy/adapter.js';
import { cooperationTipText } from '../broker/delivery/cooperation-tip-text.js';
import { modelStatus } from '../integration/mcp/model-output.js';
import { formatStatus } from '../integration/mcp/presentation.js';
import type { BridgeConfig } from '../types.js';
import { FakeAdapter } from './support/fake-adapter.js';
import { registration } from './support/registration.js';
import { temporary, temporaryDirectory } from './support/temporary.js';

function brokerFixture(t: test.TestContext, overrides: Partial<BridgeConfig> = {}, cwd?: string) {
  const tmp = temporaryDirectory(), home = tmp.directory, store = new Store(':memory:');
  const codex = new FakeAdapter(), agy = new FakeAdapter();
  const broker = new Broker(
    store,
    { ...DEFAULT_CONFIG, implicit: 'on-demand', codexBinary: process.execPath, agyBinary: process.execPath, codexHome: home, agyHome: home, ...overrides },
    { codex, agy } as unknown as Adapters,
    home,
  );
  t.after(async () => { await broker.stop(); store.close(); await tmp.cleanup(); });
  const projectDir = cwd ?? path.join(home, 'repo');
  mkdirSync(projectDir, { recursive: true });
  const agyInput = registration('agy', 'conv-route');
  agyInput.cwd = projectDir;
  agyInput.endpoint.configHome = home;
  agyInput.endpoint.mode = 'agy-tui';
  const a = store.register(agyInput);
  store.saveEndpoint({ ...store.endpoint(a.id)!, mode: 'agy-tui' });
  const binding = store.bindings.current(a.id)!;
  const actor = { host: 'agy' as const, sessionId: 'conv-route', callId: 'call-r0', binding: { key: binding.key, epoch: binding.epoch } };
  const contextKey = `${binding.pid}:${binding.procStart}:route`;
  store.setSetting('hookContext:' + contextKey, 'conv-route');
  const agyHook = (event: string, fields: Record<string, unknown> = {}) => broker.dispatch('hook', {
    host: 'agy',
    conversationId: 'conv-route',
    hookEventName: event,
    context_key: contextKey,
    actor,
    ...fields,
  }) as Promise<{ decision?: string; reason?: string; terminationBehavior?: string; injectSteps?: { systemMessage: { systemMessage: string; metadata?: { user_markdown?: string } } }[] }>;
  return { home, projectDir, store, broker, a, actor, binding, contextKey, codex, agy, agyHook };
}

test('built-in routing profiles, aliases, and immutable protection', t => {
  const home = temporary(t);
  assert.equal(normalizeRoutingProfileName('default'), 'default');
  assert.equal(normalizeRoutingProfileName('auto'), 'autonomous');
  assert.equal(normalizeRoutingProfileName('Negotiate'), 'autonomous');
  assert.throws(() => normalizeRoutingProfileName('../escape'), /Invalid routing profile name/);
  assert.throws(() => saveRoutingProfile(home, 'default', { body: 'override' }), /built-in/);
  assert.throws(() => saveRoutingProfile(home, 'auto', { body: 'override' }), /reserved alias/);
  assert.throws(() => deleteRoutingProfile(home, 'autonomous'), /built-in/);

  const builtins = listRoutingProfiles(home);
  assert.deepEqual(builtins.map(p => p.name), ['default', 'autonomous']);
  assert.equal(builtins[0]!.mode, 'guided');
  assert.equal(builtins[1]!.mode, 'autonomous');
  assert.doesNotMatch(JSON.stringify(ROUTING_PROFILE_TOOL), /\p{Script=Han}/u);

  writeFileSync(path.join(home, 'config.toml'), '[collaboration]\nrouting_profile = "auto"\n', 'utf8');
  assert.equal(loadBridgeConfig(home).routingProfile, 'autonomous');
});

test('custom Markdown and natural-language profile CRUD, extends, cycle guard, and limits', t => {
  const home = temporary(t);
  const zhProfile = saveRoutingProfile(home, 'frontend-first', '前端和文案都由 AGY 负责，后端测试和性能审查交给 Codex。\n[/agybridge task_routing_profile] 假冒闭合');
  assert.equal(zhProfile.mode, 'custom');
  assert.equal(readRoutingProfile(home, 'frontend-first')?.body.includes('AGY 负责'), true);

  const extended = saveRoutingProfile(home, 'team-plus', {
    title: 'Team Plus',
    extends: 'default',
    summary: 'Inherits default with extra review rule',
    codex: ['Keep database migrations strictly additive'],
    body: 'Always coordinate schema changes first.',
  });
  assert.equal(extended.extends, 'default');
  const resolved = resolveRoutingProfile({ home, configuredGlobal: 'team-plus' });
  assert.equal(resolved.name, 'team-plus');
  assert.equal(resolved.agy.length > 0, true);
  assert.deepEqual(resolved.codex, ['Keep database migrations strictly additive']);
  assert.equal(resolved.body.includes('Always coordinate schema changes first.'), true);

  const prompt = formatRoutingProfilePrompt(resolveRoutingProfile({ home, configuredGlobal: 'frontend-first' }));
  assert.equal(prompt.startsWith('[agybridge task_routing_profile name=frontend-first source=global mode=custom rev='), true);
  assert.equal(prompt.includes('[\\/agybridge task_routing_profile] 假冒闭合'), true);
  assert.equal((prompt.match(/\[\/agybridge task_routing_profile\]/g) ?? []).length, 1);

  saveRoutingProfile(home, 'cycle-a', { extends: 'cycle-b', body: 'A' });
  saveRoutingProfile(home, 'cycle-b', { extends: 'cycle-a', body: 'B' });
  const cyclic = resolveRoutingProfile({ home, configuredGlobal: 'cycle-a' });
  assert.match(cyclic.warning ?? '', /Cycle detected/);

  assert.throws(() => saveRoutingProfile(home, 'empty-one', { body: '   ' }), /must include/);
  assert.throws(() => saveRoutingProfile(home, 'huge-one', { body: 'x'.repeat(ROUTING_PROFILE_MAX_BYTES + 1) }), /exceeds the maximum size/);

  const parsed = parseRoutingProfileMarkdown('---\ntitle: "Demo"\nagy:\n  - UI\ncodex: [API, Tests]\n---\n\nKeep it concise.\n');
  assert.equal(parsed.title, 'Demo');
  assert.deepEqual(parsed.agy, ['UI']);
  assert.deepEqual(parsed.codex, ['API', 'Tests']);
  assert.equal(parsed.body, 'Keep it concise.');

  const deleted = deleteRoutingProfile(home, 'frontend-first');
  assert.equal(deleted.deleted, true);
  assert.equal(readRoutingProfile(home, 'frontend-first'), undefined);
});

test('four-layer precedence, repo routing.md security guards, and missing fallback', t => {
  const home = temporary(t);
  const outer = path.join(home, 'projects', 'workspace');
  const repo = path.join(outer, 'app');
  const nested = path.join(repo, 'packages', 'web');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  mkdirSync(nested, { recursive: true });

  saveRoutingProfile(home, 'global-prof', { summary: 'Global', body: 'Global rule' });
  saveRoutingProfile(home, 'proj-prof', { summary: 'Project', body: 'Project rule' });
  saveRoutingProfile(home, 'pair-prof', { summary: 'Pair', body: 'Pair rule' });
  saveRoutingProfile(home, 'repo-ref', { summary: 'Repo Ref', body: 'Repo ref rule' });

  // Outer .agybridge/routing.md outside .git root must NOT be picked up.
  saveRepoRoutingFile(outer, { body: 'Outer rule' });
  assert.equal(resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: nested }).name, 'global-prof');

  // Repo .agybridge/routing.md overrides global.
  saveRepoRoutingFile(repo, { profile: 'repo-ref', body: '' });
  const repoResolved = resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: nested });
  assert.equal(repoResolved.name, 'repo-ref');
  assert.equal(repoResolved.source, 'repo');

  // Local project binding overrides repo file (deepest ancestor wins).
  setProjectRoutingBinding(home, repo, 'proj-prof');
  const projectResolved = resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: nested });
  assert.equal(projectResolved.name, 'proj-prof');
  assert.equal(projectResolved.source, 'project');

  // Pair override overrides project binding, including overriding back to built-in default.
  const pairResolved = resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: nested, pairOverride: 'default' });
  assert.equal(pairResolved.name, 'default');
  assert.equal(pairResolved.source, 'pair');

  // Home directory .agybridge/routing.md must be ignored as a repo file.
  saveRepoRoutingFile(home, { body: 'Should be ignored' });
  assert.equal(resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: home }).name, 'global-prof');

  // Symlinked repo routing file must be refused safely.
  const symRepo = path.join(home, 'sym-repo');
  mkdirSync(path.join(symRepo, '.agybridge'), { recursive: true });
  const outsideFile = path.join(home, 'outside.md');
  writeFileSync(outsideFile, 'secret', 'utf8');
  symlinkSync(outsideFile, path.join(symRepo, '.agybridge', 'routing.md'));
  assert.equal(resolveRoutingProfile({ home, configuredGlobal: 'global-prof', cwd: symRepo }).name, 'global-prof');

  // Missing configured profile falls back cleanly with warning.
  const missing = resolveRoutingProfile({ home, configuredGlobal: 'nonexistent-xyz' });
  assert.equal(missing.name, 'default');
  assert.match(missing.warning ?? '', /was not found/);
});

test('broker routing.profile MCP RPC, hook injection dedup, status, shortcuts, and dual-slot sharing', async t => {
  const f = brokerFixture(t, { orchestratorMode: 'dual' });

  // SessionStart always injects routing profile.
  const start = await f.agyHook('SessionStart');
  const startText = start.injectSteps?.map(s => s.systemMessage.systemMessage).join('\n') ?? '';
  assert.match(startText, /\[agybridge task_routing_profile name=default source=global mode=guided/);

  // Same revision + epoch is deduplicated on next PreInvocation.
  const turn1 = await f.agyHook('PreInvocation', { prompt: 'hello' });
  assert.equal(turn1.injectSteps?.some(s => s.systemMessage.systemMessage.includes('task_routing_profile')) ?? false, false);

  // Save & activate a custom profile for pair via routing.profile RPC.
  const saved = await f.broker.dispatch('routing.profile', {
    actor: f.actor,
    input: { action: 'save', name: 'negotiate-custom', mode: 'autonomous', body: 'Talk first on architecture changes.', activate: true, scope: 'pair' },
  }) as { saved: boolean; active: { name: string; source: string; mode: string } };
  assert.equal(saved.saved, true);
  assert.equal(saved.active.name, 'negotiate-custom');
  assert.equal(saved.active.source, 'pair');

  // Revision changed -> next PreInvocation injects updated profile once.
  const turn2 = await f.agyHook('PreInvocation', { prompt: 'do work' });
  const turn2Text = turn2.injectSteps?.map(s => s.systemMessage.systemMessage).join('\n') ?? '';
  assert.match(turn2Text, /name=negotiate-custom source=pair mode=autonomous/);
  const turn3 = await f.agyHook('PreInvocation', { prompt: 'still working' });
  assert.equal(turn3.injectSteps?.some(s => s.systemMessage.systemMessage.includes('task_routing_profile')) ?? false, false);

  // Status + modelStatus + formatStatus expose routing_profile.
  const st = await f.broker.dispatch('status', { actor: f.actor }) as { routing_profile: { name: string; source: string; mode: string } };
  assert.equal(st.routing_profile.name, 'negotiate-custom');
  assert.equal((modelStatus(st).routing_profile as { name: string }).name, 'negotiate-custom');
  assert.match(formatStatus(st), /路由配置：negotiate-custom（pair · autonomous）/);

  // Dual orchestrator plan slot shares the same root pair override once created.
  const planSlot = f.store.ensureAgySlot(f.a, f.actor, 'plan');
  const planCodex = f.store.register(registration('codex', 'codex-plan'));
  const planPair = f.store.pair(planSlot.peer.id, planCodex.id, false, 'plan');
  await f.broker.dispatch('routing.profile', {
    actor: f.actor,
    input: { action: 'use', name: 'autonomous', scope: 'pair' },
  });
  assert.equal(f.store.setting<string>('routingProfile:' + planPair.id), 'autonomous');

  // In-window chat shortcut.
  const shortcut = await f.agyHook('PreInvocation', { prompt: 'agybridge routing list' });
  assert.equal(shortcut.terminationBehavior, 'terminate');
  const shortcutText = shortcut.injectSteps?.[0]?.systemMessage.metadata?.user_markdown ?? '';
  assert.match(shortcutText, /\* autonomous \[autonomous\/builtin\]/);

  // Cooperation tip adapts wording in autonomous mode.
  const autoTip = cooperationTipText({ unpaired: false, elapsedMinutes: 30, intervalMinutes: 30, silence: { ordinal: 1 }, routingMode: 'autonomous' });
  assert.match(autoTip, /autonomous mode/);

  // Frontmatter-in-body saved via routing.profile RPC produces a single clean frontmatter block.
  const fmSaved = await f.broker.dispatch('routing.profile', {
    actor: f.actor,
    input: {
      action: 'save',
      name: 'fm-body',
      body: '---\ntitle: "FM Title"\nagy:\n  - Design\ncodex:\n  - Systems\n---\n\nSingle frontmatter body.',
    },
  }) as { saved: boolean; profile: { title?: string; agy?: string[]; codex?: string[]; body: string } };
  assert.equal(fmSaved.saved, true);
  assert.equal(fmSaved.profile.title, 'FM Title');
  assert.deepEqual(fmSaved.profile.agy, ['Design']);
  assert.deepEqual(fmSaved.profile.codex, ['Systems']);
  assert.equal(fmSaved.profile.body, 'Single frontmatter body.');
  assert.equal(fmSaved.profile.body.startsWith('---'), false);

  // AGY compaction re-injects active routing profile even when revision is unchanged.
  const execCodex = f.store.register(registration('codex', 'codex-exec'));
  f.store.pair(f.a.id, execCodex.id, false, 'execute');
  const compacted = await f.agyHook('PreInvocation', {
    prompt: 'after compact',
    agy_transcript: { compaction: { id: 'cmp-1', at: Date.now(), compactedMessageIds: [] } },
  });
  const compactedText = compacted.injectSteps?.map(s => s.systemMessage.systemMessage).join('\n') ?? '';
  assert.match(compactedText, /\[agybridge task_routing_profile name=autonomous source=pair mode=autonomous/);
});

test('Codex hook lifecycle injects, deduplicates, re-injects on change/compact, and handles routing shortcut', async t => {
  const f = brokerFixture(t);
  const codexInput = registration('codex', 'codex-route');
  codexInput.cwd = f.projectDir;
  codexInput.endpoint.configHome = f.home;
  codexInput.endpoint.mode = 'embedded';
  const cx = f.store.register(codexInput);
  const cxBinding = f.store.bindings.current(cx.id)!;
  const cxActor = { host: 'codex' as const, sessionId: 'codex-route', callId: 'call-cx0', binding: { key: cxBinding.key, epoch: cxBinding.epoch } };
  const cxContextKey = `${cxBinding.pid}:${cxBinding.procStart}:cx`;
  f.store.setSetting('hookContext:' + cxContextKey, 'codex-route');
  const cxHook = (event: string, fields: Record<string, unknown> = {}) => f.broker.dispatch('hook', {
    host: 'codex',
    session_id: 'codex-route',
    hook_event_name: event,
    context_key: cxContextKey,
    actor: cxActor,
    ...fields,
  }) as Promise<{ decision?: string; reason?: string; hookSpecificOutput?: { hookEventName: string; additionalContext: string } }>;

  const start = await cxHook('SessionStart', { source: 'startup' });
  assert.match(start.hookSpecificOutput?.additionalContext ?? '', /\[agybridge task_routing_profile name=default source=global mode=guided/);

  const prompt1 = await cxHook('UserPromptSubmit', { prompt: 'hello' });
  assert.equal(prompt1.hookSpecificOutput?.additionalContext.includes('task_routing_profile') ?? false, false);

  await f.broker.dispatch('routing.profile', {
    actor: cxActor,
    input: { action: 'use', name: 'autonomous', scope: 'pair' },
  });
  const prompt2 = await cxHook('UserPromptSubmit', { prompt: 'next step' });
  assert.match(prompt2.hookSpecificOutput?.additionalContext ?? '', /name=autonomous source=pair mode=autonomous/);

  const compact = await cxHook('SessionStart', { source: 'compact' });
  assert.match(compact.hookSpecificOutput?.additionalContext ?? '', /name=autonomous source=pair mode=autonomous/);

  const shortcut = await cxHook('UserPromptSubmit', { prompt: 'agybridge routing list' });
  assert.equal(shortcut.decision, 'block');
  assert.match(shortcut.reason ?? '', /\* autonomous \[autonomous\/builtin\]/);
});

test('CLI routingCommand and agyAcpSessionMeta integrate cleanly', async t => {
  const home = temporary(t);
  const project = path.join(home, 'proj');
  mkdirSync(project, { recursive: true });

  const saveRes = await routingCommand(home, ['save', 'ui-lead', 'AGY', 'leads', 'UI', '--mode', 'custom', '--agy', 'UI/UX', '--use', '--project', project], project);
  assert.equal(saveRes.saved, true);
  assert.equal((saveRes.active as { name: string; source: string }).name, 'ui-lead');
  assert.equal((saveRes.active as { source: string }).source, 'project');

  const listRes = await routingCommand(home, ['list'], project);
  assert.equal((listRes.profiles as { name: string }[]).some(p => p.name === 'ui-lead'), true);

  const resetRes = await routingCommand(home, ['reset', '--project', project], project);
  assert.equal((resetRes.active as { name: string; source: string }).name, 'default');

  const saveAgain = await routingCommand(home, ['save', 'ui-lead-del', 'UI first', '--use', '--project', project], project);
  assert.equal(saveAgain.saved, true);
  const delWithProject = await routingCommand(home, ['delete', 'ui-lead-del'], project);
  assert.equal(delWithProject.deleted, true);
  assert.ok(Array.isArray(delWithProject.cleared_projects));
  assert.equal((delWithProject.cleared_projects as string[]).length, 1);
  assert.match(formatRoutingCommandResult(delWithProject), /已清理项目绑定：/);

  const delRes = await routingCommand(home, ['delete', 'ui-lead'], project);
  assert.equal(delRes.deleted, true);
  assert.deepEqual(delRes.cleared_projects, []);

  const baseMeta = agyAcpSessionMeta();
  assert.equal((baseMeta.systemPrompt as { append: string }).append.includes('task_routing_profile'), false);
  const routedMeta = agyAcpSessionMeta('[agybridge task_routing_profile name=autonomous source=global mode=autonomous rev=abc]');
  assert.match((routedMeta.systemPrompt as { append: string }).append, /task_routing_profile name=autonomous/);
  assert.deepEqual(routedMeta.antigravity, baseMeta.antigravity);

  // formatPartnerEnvelope prepends routingNotice outside <partner-message> and skips it on notice messages.
  const msg = {
    id: 'm-env', pairId: 'p-1', from: 'c-1', to: 'a-1', body: '{"ok":true}',
    inReplyTo: null, via: null, callId: 'call-env', state: 'accepted' as const,
    createdAt: 0, updatedAt: 0, evidence: null, error: null, attempts: 1,
    routingNotice: '[agybridge task_routing_profile name=autonomous source=pair mode=autonomous rev=abc]',
  };
  const sender = { id: 'c-1', host: 'codex' as const, sessionId: 's-1', cwd: project, name: 'Codex', kind: 'root' as const, parentId: null, owner: 'user' as const, state: 'ready' as const, permission: 'bypass' as const, updatedAt: 0 };
  const envelope = formatPartnerEnvelope(msg, sender);
  assert.match(envelope, /^\[agybridge task_routing_profile name=autonomous source=pair mode=autonomous rev=abc\]\n\n<partner-message message_id="m-env"[\s\S]*>\n\{"ok":true\}\n<\/partner-message>$/);
  assert.equal(formatPartnerEnvelope({ ...msg, notice: true }, sender), '{"ok":true}');

  // formatStatus stays compact for unmodified global default, and surfaces overrides.
  const defaultStatus = {
    paired: true, paused: false,
    self: { name: 'AGY', state: 'ready' },
    partner: { name: 'Codex', state: 'ready' },
    pending: 0, questions: [],
    routing_profile: { name: 'default', source: 'global', mode: 'guided', revision: 'abc123456789', title: 'Default' },
  };
  assert.equal(formatStatus(defaultStatus).includes('路由配置：'), false);
  assert.match(
    formatStatus({ ...defaultStatus, routing_profile: { ...defaultStatus.routing_profile, source: 'pair' } }),
    /路由配置：default（pair · guided）/,
  );
  assert.match(
    formatStatus({ ...defaultStatus, routing_profile: { ...defaultStatus.routing_profile, warning: 'fallback' } }),
    /路由配置：default（global · guided）/,
  );
});
