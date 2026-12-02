import test from 'node:test';
import assert from 'node:assert/strict';
import { codexDeliveryHoldText, TAKEOVER_VERIFY_STEPS, type CodexDeliveryHoldCode } from '../broker/delivery/codex-delivery-hold-text.js';
import { formatStatus } from '../integration/mcp/presentation.js';

const hold = (code: CodexDeliveryHoldCode) => ({ code, ...codexDeliveryHoldText(code) });

test('后台 Codex 正在工作时模型与状态文本分别提供紧凑英文原因和中文暂缓说明', () => {
  const busy = hold('session_busy');
  assert.equal(busy.model, 'queued: partner busy; picked up at its next tool call or turn end');
  assert.match(busy.status, /对方正在工作/);
  const pendingUser = hold('pending_user');
  assert.match(pendingUser.status, /对方在等你批准操作或回答问题/);
  const takeoverUnverified = hold('takeover_unverified');
  assert.match(takeoverUnverified.status, /没法确认是 agybridge 打开的/);
});

test('agybridge status 写出消息暂缓的原因，对方正在工作也写', () => {
  const peer = (name: string, extra: object = {}) => ({ id: name, name, host: name, state: 'busy', ...extra });
  const text = formatStatus({ paired: true, pending: 1, questions: [], self: peer('agy'),
    partner: peer('codex', { hosting: { phase: 'background', held_unsent: 1, delivery_hold: hold('session_busy') } }) });
  assert.match(text, /消息暂缓：对方正在工作，下次调用工具或这一轮结束时会取到/);
});

test('原会话记录暂时核对不全时只说证据不够，不请用户改设置', () => {
  const step = TAKEOVER_VERIFY_STEPS.restart_profile_unverified;
  assert.match(step, /暂时没法完整核对/);
  assert.doesNotMatch(step, /改回|--reset/);
});

const pendingText='权限改动待你决定：你在接手窗口里改了后台 Codex 的审批方式 on-request → never，现在按新设置运行；要改回原来的，跟 AI 说一声';
const change=(state:string,status_text?:string)=>({change_id:'c-1',state,changed_fields:[{field:'approval_policy',before:'on-request',after:'never'}],...(status_text?{status_text}:{})});

test('agybridge status 写出权限改动的各个状态；改回结果待核对时只留“消息暂缓”一行', () => {
  const peer = (name: string, extra: object = {}) => ({ id: name, name, host: name, state: 'ready', ...extra });
  const show = (partner: object) => formatStatus({ paired: true, pending: 0, questions: [], self: peer('agy'), partner: peer('codex', partner) });
  assert.ok(show({ permission_change: change('pending', pendingText) }).includes(pendingText));
  assert.match(show({ permission_change: change('failed', '后台 Codex 的权限没能改回：窗口关闭后权限又变了，没有改动') }), /没能改回：窗口关闭后权限又变了/);
  assert.match(show({ permission_change: change('restored', '后台 Codex 的权限已改回原设置') }), /已改回原设置/);
  const restoring = change('restoring', '正在把后台 Codex 的权限改回原设置并核对');
  assert.match(show({ permission_change: restoring }), /正在把后台 Codex 的权限改回原设置并核对/);
  const held = show({ permission_change: restoring, hosting: { phase: 'background', held_unsent: 1, delivery_hold: hold('permission_restore_unverified') } });
  assert.match(held, /消息暂缓：/);
  assert.doesNotMatch(held, /正在把后台 Codex 的权限改回/);
  assert.doesNotMatch(show({ permission_change: change('kept') }), /权限/);
});

test('agybridge status 区分不可自动恢复的启动失败与可修复重试的启动失败', () => {
  const peer = (name: string, extra: object = {}) => ({ id: name, name, host: name, state: 'offline', ...extra });
  const message = '上次启动后台一直没有结果，也找不到能核对的进程';
  const text = formatStatus({ paired: true, pending: 0, questions: [], self: peer('codex', { state: 'ready' }),
    partner: peer('agy', { launchFailure: { code: 'claude_release_unresolved', message } }) });
  assert.match(text, /没法自动恢复：上次启动后台一直没有结果/);
  assert.doesNotMatch(text, /修复后重试/);
  const other = formatStatus({ paired: true, pending: 0, questions: [], self: peer('codex', { state: 'ready' }),
    partner: peer('agy', { launchFailure: { code: 'workspace_untrusted', message: '项目目录还没被信任' } }) });
  assert.match(other, /启动失败：项目目录还没被信任；消息已保留。修复后重试：agybridge open agy --member agy/);
});
