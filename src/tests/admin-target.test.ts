import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fixture } from './support/broker-fixture.js';
import { registration } from './support/registration.js';
import { formatGlobalStatus, formatStatus } from '../integration/mcp/presentation.js';
import { HELP_TEXT } from '../app/help.js';
import { selectOpenCandidate } from '../app/commands/open-command.js';
import { processIdentity } from '../process/process.js';

test('多组管理拒绝默认及未知目标，原生窗口和显式选择只作用于对应配对',async t=>{
  const {store,broker,c,x}=fixture(t),p1=store.pair(c.id,x.id);
  const c2=store.register(registration('agy','other-c',{cwd:path.resolve('/other')})),x2=store.register(registration('codex','other-x',{cwd:c2.cwd,endpoint:{mode:'app-server',address:'unix://test-server-2',epoch:'other-x',pid:process.pid,procStart:'test-2'}})),p2=store.pair(c2.id,x2.id);
  store.updatePeer(x.id,{owner:'nxbridge'});store.updatePeer(x2.id,{owner:'nxbridge'});
  const b=store.bindings.activate({host:'agy',configHome:path.resolve('/isolated'),pid:101,procStart:'g'},c2.id,'other-c','verified');
  for(const method of ['pause','resume','unpair','codex.restart.target'])await assert.rejects(broker.dispatch(method,{}),{code:'pair_selector_required'});
  await assert.rejects(broker.dispatch('open',{host:'codex'}),{code:'target_required'});
  await assert.rejects(broker.dispatch('pause',{pair_id:'missing'}),{code:'unpaired'});
  await assert.rejects(broker.dispatch('pause',{session_id:'missing'}),{code:'ambiguous_context'});
  await assert.rejects(broker.dispatch('pause',{native:{host:'agy',pid:101,procStart:'reused'}}),{code:'ambiguous_context'});
  await broker.dispatch('pause',{native:{host:b.host,pid:b.pid,procStart:b.procStart}});
  assert.equal(store.pairFor(c.id)?.paused,false);assert.equal(store.pairFor(c2.id)?.paused,true);
  await broker.dispatch('resume',{peer_id:x2.id});assert.equal(store.pairFor(c2.id)?.paused,false);
  assert.equal((await broker.dispatch('codex.restart.target',{pair_id:p1.id}) as any).peer_id,x.id);
  await broker.dispatch('unpair',{session_id:'other-x'});assert.equal(store.pairFor(c2.id),undefined);assert.equal(store.pairFor(c.id)?.id,p1.id);
  assert.ok(formatGlobalStatus(broker.status()).includes('配对 1'));assert.equal(store.pairById(p2.id)?.archived,true);
  const status:any=broker.status();
  status.capabilities.startupRoutes=[{memberId:x.id,reason:'核对会话记录超时，仍在后台继续。'}];
  assert.ok(formatGlobalStatus(status).includes('会话核对：「'+x.name+'」核对会话记录超时，仍在后台继续。'));
});

test('帮助说明写明 open 为后台转前台、仅一个后台成员时可省目标，且成员 ID 空格统一',()=>{
  assert.match(HELP_TEXT,/后台转前台：agybridge open agy\|codex/);
  assert.match(HELP_TEXT,/只有一个对应的后台成员时不用写目标/);
  assert.match(HELP_TEXT,/成员 ID 见 agybridge status/);
  assert.doesNotMatch(HELP_TEXT,/<成员ID>|<配对ID>|<会话ID>|<请求ID>/);
});

test('两组配对各有空闲后台 Codex 且存在用户前台 Codex 窗口时，open 只列可切到前台的后台成员，仅剩一个时自动选中',async t=>{
  const {store,broker,c,x}=fixture(t),native=await processIdentity(process.pid);
  store.pair(c.id,x.id);
  store.updatePeer(x.id,{owner:'nxbridge',state:'ready'});

  const dir2=path.resolve('/pair-two');
  const c2=store.register(registration('agy','pair2-a',{cwd:dir2,name:'AGY-2'}));
  const x2=store.register(registration('codex','pair2-x',{cwd:dir2,name:'后端 Codex'}));
  store.pair(c2.id,x2.id);
  store.updatePeer(x2.id,{owner:'nxbridge',state:'ready'});

  const dir3=path.resolve('/user-fg');
  const cFg=store.register(registration('agy','fg-a',{cwd:dir3,name:'前台配对 AGY'}));
  const xFg=store.register(registration('codex','fg-x',{cwd:dir3,name:'用户前台 Codex'}));
  store.pair(cFg.id,xFg.id);

  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'target_required');
    assert.ok(message.startsWith('有多个可切到前台的后台成员，请运行下面其中一条命令：\n'));
    assert.ok(message.includes(`${x.cwd} · agybridge open codex --member ${x.id}`));
    assert.ok(message.includes(`后端 Codex（Codex） · ${dir2} · agybridge open codex --member ${x2.id}`));
    assert.ok(!message.includes(xFg.id),'用户前台 Codex 不应出现在后台候选里');
    assert.ok(!message.includes('用户前台 Codex'));
    return true;
  });

  store.updatePeer(x2.id,{enabled:false});
  const opened=await broker.dispatch('open',{host:'codex'}) as {peer:{id:string};leaseId?:string};
  assert.equal(opened.peer.id,x.id);
  assert.ok(opened.leaseId);
  await broker.dispatch('open.return',{peer_id:x.id,session_id:x.sessionId!,lease_id:opened.leaseId!,foreground_outcome:'not_started'});

  store.updatePeer(x2.id,{enabled:true});
  store.updatePeer(c2.id,{cwd:c.cwd});store.updatePeer(x2.id,{cwd:c.cwd});
  const bgList=await broker.dispatch('open.candidates',{cwd:c.cwd,host:'codex',include_all:true}) as {candidates:{member_id:string;partner_name:string}[];reason:string};
  assert.equal(bgList.reason,'background');
  assert.deepEqual(bgList.candidates.map(row=>row.member_id).sort(),[x.id,x2.id].sort());
  assert.ok(bgList.candidates.every(row=>row.partner_name.includes('AGY「')));

  store.updatePeer(c2.id,{enabled:false});
  const soloPartner=await broker.dispatch('open.candidates',{cwd:c.cwd,host:'codex',include_all:true}) as {candidates:{member_id:string;partner_name:string}[]};
  const pair2Row=soloPartner.candidates.find(row=>row.member_id===x2.id)!;
  assert.equal(pair2Row.partner_name,'');

  store.updatePeer(c2.id,{enabled:true});
  store.updatePeer(x.id,{state:'needsHuman'});store.updatePeer(x2.id,{state:'needsHuman'});
  store.saveEndpoint({...store.endpoint(x.id)!,pid:native.pid,procStart:native.startedAt});
  store.saveEndpoint({...store.endpoint(x2.id)!,pid:native.pid,procStart:native.startedAt});
  const nh=await broker.dispatch('open.candidates',{cwd:c.cwd}) as {candidates:{member_id:string;partner_name:string}[]};
  assert.deepEqual(nh.candidates.map(row=>row.member_id).sort(),[x.id,x2.id].sort());
});

test('open agy 过滤用户前台 AGY：1 个后台 + 1 个前台直接选中，2 个后台列出候选并支持 open.candidates',async t=>{
  const {store,broker,c,x,agy}=fixture(t);
  (agy as any).handoffToForeground=async(peer:any)=>({sessionId:peer.sessionId,configHome:'/isolated/agy'});
  store.pair(c.id,x.id);

  const dir2=path.resolve('/bg-agy-1');
  const aBg1=store.register(registration('agy','bg-a1',{cwd:dir2,name:'后台 AGY 1'}));
  const xBg1=store.register(registration('codex','bg-x1',{cwd:dir2,name:'搭档 Codex 1'}));
  store.updatePeer(aBg1.id,{owner:'nxbridge'});
  store.pair(aBg1.id,xBg1.id);

  const one=await broker.dispatch('open',{host:'agy'}) as {peer:{id:string};leaseId?:string};
  assert.equal(one.peer.id,aBg1.id);
  assert.ok(one.leaseId);
  await broker.dispatch('open.return',{peer_id:aBg1.id,session_id:aBg1.sessionId!,lease_id:one.leaseId!,foreground_outcome:'not_started'});

  const agyCand=await broker.dispatch('open.candidates',{cwd:dir2,host:'agy',include_all:true}) as {candidates:{member_id:string;partner_name:string}[]};
  assert.deepEqual(agyCand.candidates.map(row=>row.member_id),[aBg1.id]);
  assert.equal(agyCand.candidates[0]!.partner_name,'Codex「搭档 Codex 1」');

  const dir3=path.resolve('/bg-agy-2');
  const aBg2=store.register(registration('agy','bg-a2',{cwd:dir3,name:'后台 AGY 2'}));
  const xBg2=store.register(registration('codex','bg-x2',{cwd:dir3,name:'搭档 Codex 2'}));
  store.updatePeer(aBg2.id,{owner:'nxbridge'});
  store.pair(aBg2.id,xBg2.id);

  await assert.rejects(broker.dispatch('open',{host:'agy',interrupt:true}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'target_required');
    assert.ok(message.startsWith('有多个可切到前台的后台成员，请运行下面其中一条命令：\n'));
    assert.ok(message.includes(`后台 AGY 1（AGY） · ${dir2} · agybridge open agy --member ${aBg1.id} --interrupt`));
    assert.ok(message.includes(`后台 AGY 2（AGY） · ${dir3} · agybridge open agy --member ${aBg2.id} --interrupt`));
    assert.ok(!message.includes(c.id),'用户前台 AGY 不应出现在候选里');
    return true;
  });
});

test('openTarget 在非 TTY 下不重复打印候选列表，且无启用搭档时不拼出孤立连接符',async()=>{
  const written:string[]=[];
  const result={
    reason:'background' as const,
    candidates:[
      {member_id:'m1',name:'Codex',partner_name:'AGY「主窗口」',session_id:'s1',cwd:'/work/a'},
      {member_id:'m2',name:'后端',partner_name:'',session_id:'s2',cwd:'/work/b'},
    ],
  };
  await assert.rejects(selectOpenCandidate('codex',result,{isTty:false,write:text=>written.push(text)}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'open_selection_required');
    assert.ok(message.includes('这个项目有多个可切到前台的后台 Codex，请运行下面其中一条命令：'));
    assert.ok(message.includes('Codex「Codex」 ↔ AGY「主窗口」 · /work/a · agybridge open codex --member m1'));
    assert.ok(message.includes('Codex「后端」 · /work/b · agybridge open codex --member m2'));
    assert.ok(!message.includes('↔  ·'));
    return true;
  });
  assert.equal(written.length,0,'非 TTY 下不得先向 stdout 重复打印列表');

  const picked=await selectOpenCandidate('codex',result,{isTty:true,write:text=>written.push(text),prompt:async()=>'2'});
  assert.deepEqual(picked,{peer_id:'m2'});
  assert.equal(written.length,1);
});

test('agybridge status 显示成员 ID 和统一的转前台命令，且不泄漏到窗口内状态、不重复启动重试、不给前台/关闭/暂停成员显示',t=>{
  const {store,broker,c,x}=fixture(t);
  store.updatePeer(x.id,{owner:'nxbridge'});
  store.pair(c.id,x.id);
  const pairText=formatGlobalStatus(broker.status());
  assert.ok(pairText.includes(`ID ${c.id}`));
  assert.ok(pairText.includes(`ID ${x.id}`));
  assert.ok(pairText.includes(` · 转前台：agybridge open codex --member ${x.id}`));
  assert.ok(!pairText.includes('后台；转前台：'));

  const inWindow=formatStatus(broker.status({host:'agy',sessionId:'c',callId:'s1'}));
  assert.ok(!inWindow.includes('转前台：'));
  assert.ok(!inWindow.includes(`ID ${x.id}`));

  const retryText=formatGlobalStatus({
    pairs:[{id:'p1',agy:'a1',codex:'x1',paused:false,pending:0}],
    peers:[
      {id:'a1',name:'AGY',host:'agy',kind:'root',owner:'user',state:'ready',cwd:'/work/p',enabled:true},
      {id:'x1',name:'Codex',host:'codex',kind:'root',owner:'nxbridge',state:'offline',cwd:'/work/p',enabled:true,launchFailure:{code:'launch_owner_unverified',message:'需要重试'}},
    ],
    messages:[],questions:[],capabilities:{},
  });
  assert.equal(retryText.split('agybridge open codex --member x1').length-1,1);
  assert.ok(!retryText.includes('转前台：'));

  const suppressedPair=formatGlobalStatus({
    pairs:[
      {id:'p-paused',agy:'ap',codex:'xp',paused:true,pending:0},
      {id:'p-fg',agy:'af',codex:'xf',paused:false,pending:0},
      {id:'p-off',agy:'ao',codex:'xo',paused:false,pending:0},
    ],
    peers:[
      {id:'ap',name:'AGY',host:'agy',kind:'root',owner:'user',state:'ready',cwd:'/work/p',enabled:true},
      {id:'xp',name:'Codex',host:'codex',kind:'root',owner:'nxbridge',state:'ready',cwd:'/work/p',enabled:true},
      {id:'af',name:'AGY',host:'agy',kind:'root',owner:'user',state:'ready',cwd:'/work/p',enabled:true},
      {id:'xf',name:'Codex',host:'codex',kind:'root',owner:'nxbridge',state:'ready',cwd:'/work/p',enabled:true,in_foreground:true},
      {id:'ao',name:'AGY',host:'agy',kind:'root',owner:'user',state:'ready',cwd:'/work/p',enabled:true},
      {id:'xo',name:'Codex',host:'codex',kind:'root',owner:'nxbridge',state:'ready',cwd:'/work/p',enabled:false},
    ],
    messages:[],questions:[],capabilities:{},
  });
  assert.ok(!suppressedPair.includes('转前台：'));
});

test('无可用后台成员时，open 对关闭、前台、混合与零后台情形都给出准确原因和可执行下一步',async t=>{
  const {store,broker,c,x}=fixture(t);
  store.pair(c.id,x.id);

  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    assert.equal((err as {code?:string}).code,'unpaired');
    assert.match((err as {message?:string}).message??'',/agybridge status/);
    return true;
  });

  const dir2=path.resolve('/off-two');
  const c2=store.register(registration('agy','off-a2',{cwd:dir2,name:'AGY 2'}));
  const x2=store.register(registration('codex','off-x2',{cwd:dir2,name:'后台 Codex 2',endpoint:{mode:'app-server',address:'unix://off-2',epoch:'off-x2',pid:process.pid,procStart:'off-2'}}));
  store.pair(c2.id,x2.id);
  store.updatePeer(x.id,{owner:'nxbridge',enabled:false});
  store.updatePeer(x2.id,{owner:'nxbridge',enabled:false});
  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'member_disabled');
    assert.ok(message.includes(`agybridge on codex --member ${x.id}`));
    assert.ok(message.includes(`agybridge on codex --member ${x2.id}`));
    assert.ok(!message.includes('agybridge open codex'));
    return true;
  });

  const ep1=store.endpoint(x.id)!;
  const b1=store.bindings.activate({host:'codex',configHome:path.resolve('/fg-cfg-1'),pid:process.pid,procStart:'fg-1'},x.id,x.sessionId!,'verified');
  store.saveEndpoint({...ep1,bindingEpoch:b1.epoch,pid:b1.pid,procStart:b1.procStart,processKind:'foreground'});
  store.updatePeer(x.id,{enabled:true});
  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'foreground_active');
    assert.ok(message.includes(`ID ${x.id}`));
    assert.ok(message.includes(`agybridge on codex --member ${x2.id}`));
    return true;
  });
  assert.equal((broker as any).takeovers.get(x.id),undefined,'不得建立接管租约');

  const ep2=store.endpoint(x2.id)!;
  const b2=store.bindings.activate({host:'codex',configHome:path.resolve('/fg-cfg-2'),pid:process.pid,procStart:'fg-2'},x2.id,x2.sessionId!,'verified');
  store.saveEndpoint({...ep2,bindingEpoch:b2.epoch,pid:b2.pid,procStart:b2.procStart,processKind:'foreground'});
  store.updatePeer(x2.id,{enabled:true});
  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'foreground_active');
    assert.ok(message.includes('所有后台 Codex 都已切到前台窗口'));
    assert.ok(message.includes(`ID ${x.id}`));
    assert.ok(message.includes(`ID ${x2.id}`));
    return true;
  });

  store.unpair(store.pairFor(c2.id)!.id);
  await assert.rejects(broker.dispatch('open',{host:'codex'}),err=>{
    const message=(err as {code?:string;message?:string}).message??'';
    assert.equal((err as {code?:string}).code,'foreground_active');
    assert.ok(message.includes(`ID ${x.id}`));
    return true;
  });
  assert.equal((broker as any).takeovers.get(x.id),undefined,'无租约的前台窗口不得落入打开流程');
});
