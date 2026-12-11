import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {Store} from '../storage/store.js';
import {DeliveryHealth,isStaleDeliveryNotice,STALE_DELIVERY_AGE_MS} from '../broker/health/delivery.js';
import {deliveryHealthKey,type RuntimeNotice} from '../broker/health/contracts.js';
import type {BrokerHealthCoordinator} from '../broker/health/coordinator.js';
import {RECENT_PROGRESS_MS,SILENCE_MS} from '../broker/health/turn-health.js';
import {fixture} from './support/broker-fixture.js';
import {registration} from './support/registration.js';
import {temporaryDirectory} from './support/temporary.js';

function ledger(t:TestContext){
  const store=new Store(':memory:');
  t.after(()=>store.close());
  return store;
}

test('配对发件只按当前发送方和原始入账时间排序',t=>{
  const store=ledger(t),a=store.register(registration('agy','a')),x=store.register(registration('codex','x'));
  const pair=store.pair(a.id,x.id);
  let now=1700000000000;t.mock.method(Date,'now',()=>now);
  const incoming=store.accept(pair,a,'搭档发件','a:incoming');
  now++;
  const original=store.accept(pair,x,'需要检查的原件','x:original');
  const cutoff=original.createdAt;
  now+=STALE_DELIVERY_AGE_MS+100;
  assert.equal(store.oldestOutgoing(x.id,cutoff-1),undefined);
  assert.deepEqual(store.oldestOutgoing(x.id,cutoff),{id:original.id,state:'accepted',createdAt:original.createdAt});
  assert.equal(store.oldestOutgoing(x.id,cutoff,undefined,()=>true),undefined);
  assert.deepEqual(store.oldestOutgoing(a.id,cutoff),{id:incoming.id,state:'accepted',createdAt:incoming.createdAt});
  assert.equal(store.claim(original.id),true);
  assert.equal(store.oldestOutgoing(x.id,cutoff),undefined);
  store.transition(original.id,'unknown','原生结果无法确认');
  assert.ok(store.message(original.id).updatedAt>cutoff);
  assert.deepEqual(store.oldestOutgoing(x.id,cutoff),{id:original.id,state:'unknown',createdAt:original.createdAt});
  assert.equal(store.oldestOutgoing(x.id,cutoff,undefined,()=>true)?.state,'unknown');
  store.setPaused(true,pair.id);
  assert.equal(store.oldestOutgoing(x.id,cutoff),undefined);
  store.setPaused(false,pair.id);
  store.transition(original.id,'contextObserved','已经核验原生记录');
  assert.equal(store.oldestOutgoing(x.id,cutoff),undefined);
});

test('AGY 原生进展暂缓排队副本，静默、失败和调度宽限结束后沿用原始年龄',t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const {broker,store,a,x}=fixture(t),pair=store.pair(a.id,x.id);
  store.saveEndpoint({...store.endpoint(a.id)!,mode:'agy-tui'});
  const runtime=(broker as unknown as {runtimeHealth:BrokerHealthCoordinator}).runtimeHealth,health=new DeliveryHealth(store);
  const queued=store.accept(pair,x,'等收件方本轮结束','queued');
  const fact=()=>runtime.staleDeliveryFact(x);
  store.updatePeer(a.id,{state:'busy'});
  now+=7.2*60000;
  assert.equal(fact()?.id,queued.id,'忙碌状态本身不推迟提醒');
  runtime.reconcileStaleDelivery(x);
  const offered=health.peek(pair.id,x.id);
  assert.equal(offered[0]?.factKey,queued.id);
  broker.foregroundHealth.observe(store.peer(a.id),'start','turn');
  assert.deepEqual(runtime.admitNotices(pair,x,offered,runtime.noticeScope(pair,x)),[]);
  assert.equal(fact(),undefined);
  now+=SILENCE_MS;
  broker.foregroundHealth.observe(store.peer(a.id),'progress','turn',undefined,false);
  assert.equal(fact()?.id,queued.id,'心跳不充当实际进展');
  broker.foregroundHealth.observe(store.peer(a.id),'tool_end','turn','tool');
  assert.equal(fact(),undefined);
  broker.foregroundHealth.observe(store.peer(a.id),'ready','turn');
  assert.equal(fact(),undefined,'原生正常结束给既有调度一次机会');
  now+=RECENT_PROGRESS_MS;
  broker.foregroundHealth.observe(store.peer(a.id),'ready','turn');
  assert.deepEqual(fact(),{id:queued.id,state:'accepted',createdAt:queued.createdAt});
  broker.foregroundHealth.observe(store.peer(a.id),'start','failure');
  broker.foregroundHealth.observe(store.peer(a.id),'failed','failure');
  assert.equal(fact()?.id,queued.id,'原生失败不延后发件提醒');
  store.updatePeer(a.id,{state:'offline'});
  assert.equal(fact()?.id,queued.id);
});

test('Codex 活动证据绑定到实际订阅，概要和最新项交替读取均不刷新进展',t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const {broker,store,a,x,codex}=fixture(t),pair=store.pair(a.id,x.id),endpoint=store.endpoint(x.id)!;
  const runtime=(broker as unknown as {runtimeHealth:BrokerHealthCoordinator}).runtimeHealth;
  const queued=store.accept(pair,a,'等活动线程处理','queued');
  const fact=()=>runtime.staleDeliveryFact(a);
  const turn={id:'native-turn',status:'inProgress',items:[]},thread={id:x.sessionId,status:{type:'active'},turns:[turn],progressEvidence:false};
  let subscription:object={};codex.deliveryTurnSubscription=()=>subscription;
  const native=(method:string,params:object)=>codex.emit('native',{address:endpoint.address,
    message:{method,params:{threadId:x.sessionId,...params}},subscription});
  store.updatePeer(x.id,{state:'busy'});
  now+=7.2*60000;
  broker.health.read(endpoint.address,thread);
  assert.equal(fact()?.id,queued.id,'首次状态读取不能当作原生轮次开始');
  native('turn/started',{turn});
  assert.equal(fact(),undefined);
  subscription={};
  assert.equal(fact()?.id,queued.id,'同地址和同线程的新订阅不能借用旧进展');
  native('item/agentMessage/delta',{turnId:turn.id});
  assert.equal(fact(),undefined);
  const before=broker.health.get(endpoint.address,x.sessionId!)?.lastProgressAt;
  now+=SILENCE_MS;
  const latest={...thread,progressEvidence:true,turns:[{...turn,items:[{id:'item',type:'agentMessage',text:'同一条正文'}]}]};
  for(const reading of [latest,thread,latest,thread])broker.health.read(endpoint.address,reading);
  assert.equal(broker.health.get(endpoint.address,x.sessionId!)?.lastProgressAt,before);
  native('item/agentMessage/delta',{});
  assert.equal(fact()?.id,queued.id,'交替轮询不能为旧轮次延期开工');
  turn.status='completed';thread.status.type='idle';
  native('turn/completed',{turn});
  store.updatePeer(x.id,{state:'ready'});
  assert.equal(fact(),undefined);
  now+=RECENT_PROGRESS_MS;
  native('turn/completed',{turn});
  broker.health.read(endpoint.address,{...thread,turns:[{...turn,items:[{id:'late',type:'agentMessage',text:'结果补证'}]}]});
  assert.equal(fact()?.id,queued.id);
  assert.equal(store.message(queued.id).createdAt,queued.createdAt);
});

test('最早发件仅保留一条被动提醒，重新打开账本仍沿用已领取记录',t=>{
  const scratch=temporaryDirectory(),filename=path.join(scratch.directory,'stalled.sqlite');
  let store=new Store(filename);t.after(async()=>{store.close();await scratch.cleanup();});
  const a=store.register(registration('agy','a')),x=store.register(registration('codex','x')),pair=store.pair(a.id,x.id);
  let now=1700000000000;t.mock.method(Date,'now',()=>now);
  const first=store.accept(pair,x,'先发消息','x:first');
  now++;
  const second=store.accept(pair,x,'后发消息','x:second');
  now+=STALE_DELIVERY_AGE_MS;
  let health=new DeliveryHealth(store);
  const reconcile=(scope='current')=>health.reconcileStaleDelivery(pair.id,x.id,scope,store.oldestOutgoing(x.id,now-STALE_DELIVERY_AGE_MS));
  const recorded=()=>store.setting<{notices:RuntimeNotice[]}>(deliveryHealthKey(pair.id,x.id))?.notices.filter(isStaleDeliveryNotice)??[];
  reconcile();
  const original=recorded()[0]!;
  assert.equal(original.factKey,first.id);assert.equal(original.wake,false);assert.equal(original.tier,3);
  assert.equal(store.claim(first.id),true);
  store.transition(first.id,'unknown');
  reconcile('new-scope');
  assert.equal(recorded().length,1);
  assert.equal(recorded()[0]?.id,original.id);
  assert.equal(recorded()[0]?.scope,'new-scope');
  assert.match(recorded()[0]!.message,/unconfirmed/);
  assert.deepEqual(health.peek(pair.id,x.id,true),[]);
  assert.ok(health.prepare(pair.id,x.id,original.id,'new-scope'));
  health.outcome(pair.id,x.id,original.id,'submitted');
  store.close();store=new Store(filename);health=new DeliveryHealth(store);
  reconcile('new-scope');
  assert.equal(health.peek(pair.id,x.id).length,0);
  assert.equal(recorded().length,1);
  store.transition(first.id,'contextObserved','已核验');
  reconcile('new-scope');
  assert.equal(recorded().filter(notice=>notice.retainUntilReconciled).length,1);
  assert.equal(recorded()[0]?.factKey,second.id);
  assert.equal(health.peek(pair.id,a.id).length,0);
});

test('Codex 配对发件通过现有状态、Hook 和取件入口提供被动提醒',async t=>{
  const {store,broker,a,x,agy,codex}=fixture(t),pair=store.pair(a.id,x.id),health=new DeliveryHealth(store);
  const old=Date.now()-STALE_DELIVERY_AGE_MS-10,clock=t.mock.method(Date,'now',()=>old);
  const original=store.accept(pair,x,'只有原收件方应看到的正文','send');
  clock.mock.restore();
  const runtime=(broker as unknown as {runtimeHealth:BrokerHealthCoordinator}).runtimeHealth,oldScope=runtime.noticeScope(pair,x);
  health.observe(pair,x,a,store.deliveryCounts(pair.id,x.id),{state:'reachable',checked_at:Date.now(),reasons:[]},true,oldScope);
  runtime.reconcileStaleDelivery(x);

  store.updatePeer(a.id,{sessionId:'next'});
  runtime.reconcileStaleDelivery(x);
  health.observe(pair,x,store.peer(a.id),store.deliveryCounts(pair.id,x.id),{state:'reachable',checked_at:Date.now(),reasons:[]},
    true,runtime.noticeScope(pair,x));
  const actor={host:'codex',sessionId:x.sessionId!,memberId:x.id,callId:'pickup',turnId:'status-turn'};
  const status=await broker.dispatch('status',{actor,model_view:true}) as {notes:{text:string}[]};
  assert.ok(status.notes.some(note=>note.text.includes(original.id)));
  const output=await broker.dispatch('hook',{actor,session_id:x.sessionId,hook_event_name:'PostToolUse',context_key:`${process.pid}:test:${x.sessionId}`}) as
    {hookSpecificOutput:{additionalContext:string}};
  assert.match(output.hookSpecificOutput.additionalContext,/outgoing delivery status pending/);
  const result=await broker.dispatch('receive',actor) as {messages:unknown[];notices:{notice_id:string;message:string}[]};
  assert.deepEqual(result.messages,[]);
  const notice=result.notices.find(notice=>notice.notice_id==='stale-delivery:'+original.id);
  assert.ok(notice);assert.doesNotMatch(notice.message,/只有原收件方应看到的正文/);
  assert.deepEqual(await broker.dispatch('messages.pending-hint',actor),{});
  assert.equal(agy.delivered.length+codex.delivered.length,0);
});
