import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {AcpClient} from '../hosts/agy/acp-client.js';
import {AGY_ACP_EAGER_MCP_SERVERS,agyAcpSessionMeta,AgyAdapter} from '../hosts/agy/adapter.js';
import {AGY_CONTEXT_TARGET,agyContextAllowsCompaction,agyContextPreferences} from '../hosts/agy/context-policy.js';
import {parseAgyAuthStatus} from '../app/commands/doctor.js';
import {DEFAULT_CONFIG} from '../config/defaults.js';
import type {Endpoint,Peer} from '../types.js';
import {fixture} from './support/broker-fixture.js';
import {temporary} from './support/temporary.js';

function spawnMockAcpChild(){
  const script=`
    let buf='';
    const send=obj=>process.stdout.write(JSON.stringify(obj)+'\\n');
    process.stdin.on('data',chunk=>{
      buf+=chunk.toString('utf8');
      for(let idx=buf.indexOf('\\n');idx!==-1;idx=buf.indexOf('\\n')){
        const line=buf.slice(0,idx).trim();buf=buf.slice(idx+1);
        if(!line)continue;
        const msg=JSON.parse(line);
        if(msg.method==='session/load'){
          send({jsonrpc:'2.0',id:msg.id,result:{sessionId:msg.params.sessionId,_meta:msg.params._meta}});
        }else if(msg.method==='session/prompt'){
          send({jsonrpc:'2.0',id:msg.id,result:{stopReason:'end_turn',messageId:'step-msg-99'}});
        }else if(msg.id!==undefined){
          send({jsonrpc:'2.0',id:msg.id,result:{}});
        }
      }
    });
  `;
  return spawn(process.execPath,['--no-warnings','--input-type=module','-e',script],{stdio:['pipe','pipe','pipe']}) as any;
}

test('agyAcpSessionMeta 为 AGY 1.5.26+ 注册 codex 预加载并保留系统提示',()=>{
  const meta=agyAcpSessionMeta() as any;
  assert.deepEqual([...AGY_ACP_EAGER_MCP_SERVERS],['codex']);
  assert.deepEqual(meta.antigravity,{eagerMcpServers:['codex']});
  assert.match(meta.systemPrompt.append,/mcp_codex_send_message/);
  assert.match(meta.systemPrompt.append,/Do not call wait_partner/);
});

test('AcpClient.loadSession 透传 _meta，prompt 返回 stopReason 与 messageId',async t=>{
  const child=spawnMockAcpChild();
  const client=new AcpClient(child,async()=>({outcome:{outcome:'cancelled'}}));
  t.after(()=>client.close());
  const loaded=await client.loadSession({sessionId:'s-load',cwd:'/tmp',mcpServers:[],_meta:agyAcpSessionMeta()}) as any;
  assert.equal(loaded.sessionId,'s-load');
  assert.deepEqual(loaded._meta.antigravity,{eagerMcpServers:['codex']});
  const prompted=await client.prompt('s-load','hello');
  assert.deepEqual(prompted,{stopReason:'end_turn',messageId:'step-msg-99'});
});

test('AgyAdapter 只因实质性进度推进 lastProgressAt/deliveryTurn，元数据事件只推进 lastEventAt，并追踪 AGY 1.5.28 messageId',async t=>{
  const home=temporary(t);
  const adapter=new AgyAdapter(DEFAULT_CONFIG,home);
  t.after(()=>adapter.close());

  const listeners=new Map<string,((...args:any[])=>void)[]>();
  let resolvePrompt!:(value:{stopReason?:string;messageId?:string})=>void;
  const fakeClient={
    isClosed:false,
    on(event:string,fn:(...args:any[])=>void){listeners.set(event,[...(listeners.get(event)??[]),fn]);},
    once(event:string,fn:(...args:any[])=>void){listeners.set(event,[...(listeners.get(event)??[]),fn]);},
    emit(event:string,...args:any[]){for(const fn of listeners.get(event)??[])fn(...args);},
    prompt:()=>new Promise<{stopReason?:string;messageId?:string}>(resolve=>{resolvePrompt=resolve;}),
    cancel:()=>{},
    closeSession:async()=>{},
    close:()=>{},
  };

  let now=1_000_000;
  t.mock.method(Date,'now',()=>now);

  const peer:Peer={id:'agy-peer-1',host:'agy',name:'AGY',kind:'root',parentId:null,owner:'nxbridge',sessionId:'sess-1',cwd:home,permission:'bypass',state:'ready',updatedAt:now};
  const endpoint:Endpoint={peerId:peer.id,mode:'agy-acp',address:'acp:123:sess-1',epoch:'epoch-1',active:true,pid:123,procStart:'proc-1',seenAt:now};
  const session:any={
    peerId:peer.id,sessionId:'sess-1',configHome:home,appDataDir:home,cwd:home,client:fakeClient,
    pid:123,procStart:'proc-1',epoch:'epoch-1',permission:'bypass',advertised:{sessionId:'sess-1'},
    tools:new Map(),toolStates:new Map(),completedTools:0,pendingPermissions:new Map(),
  };
  (adapter as any).sessions.set(peer.id,session);
  (adapter as any).wireSession(session);

  const delivery=await adapter.deliver(peer,endpoint,{id:'m1',body:'hi',replyExpected:true} as any,{id:'x1',host:'codex',name:'Codex'} as Peer);
  assert.equal(delivery.state,'contextObserved');
  assert.deepEqual(adapter.deliveryTurn(peer,endpoint),{kind:'starting',at:1_000_000});

  now=1_010_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'usage_update',used:4200}});
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'config_option_update',configOptions:[]}});
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:''}}});
  assert.equal(adapter.healthOf(peer.id)?.lastEventAt,1_010_000);
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_000_000);
  assert.deepEqual(adapter.deliveryTurn(peer,endpoint),{kind:'starting',at:1_000_000});

  now=1_020_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'agent_message_chunk',messageId:'msg-step-1',content:{type:'text',text:''}}});
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_020_000);
  assert.equal(adapter.lastMessageIdOf(peer.id),'msg-step-1');
  assert.deepEqual(adapter.deliveryTurn(peer,endpoint),{kind:'working',at:1_020_000});

  now=1_025_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'agent_message_chunk',messageId:'msg-step-1',content:{type:'text',text:''}}});
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_020_000);

  now=1_030_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'tool_call',toolCallId:'tc-1',title:'read_file',status:'running'}});
  assert.equal(adapter.healthOf(peer.id)?.state,'waitingTool');
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_030_000);

  now=1_035_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'tool_call_update',toolCallId:'tc-1',status:'completed'}});
  assert.equal(adapter.completedToolsOf(peer.id),1);
  assert.equal(adapter.healthOf(peer.id)?.state,'running');
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_035_000);

  now=1_036_000;
  fakeClient.emit('update',{sessionId:'sess-1',update:{sessionUpdate:'tool_call_update',toolCallId:'tc-1',status:'completed'}});
  assert.equal(adapter.completedToolsOf(peer.id),1);
  assert.equal(adapter.healthOf(peer.id)?.lastProgressAt,1_035_000);

  now=1_040_000;
  resolvePrompt({stopReason:'end_turn',messageId:'msg-step-final'});
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(adapter.lastMessageIdOf(peer.id),'msg-step-final');
  assert.equal(adapter.healthOf(peer.id)?.state,'ready');
  assert.deepEqual(adapter.deliveryTurn(peer,endpoint),{kind:'completed',at:1_040_000});
  assert.equal(adapter.deliveryTurn(peer,{...endpoint,mode:'agy-tui'}),undefined);
});

test('parseAgyAuthStatus 正确解析已登录（含 glog 警告）、未登录、旧版 CLI 不支持和空输出回退',()=>{
  const signedIn=parseAgyAuthStatus('Signed in as user@example.com (Google OAuth).\n',0,'W1211 06:59:39.582810 1 composite_token_storage.go:699] Failed to load stored token from keyring\n');
  assert.deepEqual(signedIn,{signedIn:true,status:'signed_in',summary:'Signed in as user@example.com (Google OAuth).'});

  const emptyOk=parseAgyAuthStatus('',0,'W1211 06:59:39.582810 1 composite_token_storage.go:699] warning\n');
  assert.deepEqual(emptyOk,{signedIn:true,status:'signed_in',summary:'Signed in'});

  const signedOut=parseAgyAuthStatus('Not signed in.\n',1,'');
  assert.equal(signedOut.signedIn,false);
  assert.equal(signedOut.status,'signed_out');
  assert.equal(signedOut.summary,'Not signed in.');
  assert.match(signedOut.action,/agy login/);

  const unsupported=parseAgyAuthStatus('Usage of agy:\n  --agent ...\n',2,'Error: unknown flag: --status\n');
  assert.deepEqual(unsupported,{signedIn:null,status:'unsupported',notice:'当前 AGY CLI 版本不支持 agy login --status（需要 1.5.28 或更高版本）。'});
});

test('BrokerHealthCoordinator 通过 agyDeliveryTurn 感知 agy-acp 实质性进度，避免长轮次误报延迟',t=>{
  let now=2_000_000;
  t.mock.method(Date,'now',()=>now);
  const f=fixture(t);
  const pair=f.store.pair(f.c.id,f.x.id);
  f.store.updatePeer(f.c.id,{owner:'nxbridge',state:'busy',sessionId:'c'});
  f.store.saveEndpoint({...f.store.endpoint(f.c.id)!,mode:'agy-acp'});
  const queued=f.store.accept(pair,f.x,'queued behind acp','q-acp');

  now+=360_000;
  let turn:{kind:'starting'|'working'|'completed';at:number}|undefined={kind:'working',at:now-15_000};
  (f.agy as any).deliveryTurn=()=>turn;
  assert.equal((f.broker as any).runtimeHealth.staleDeliveryFact(f.store.peer(f.x.id)),undefined);

  turn={kind:'working',at:now-700_000};
  assert.equal((f.broker as any).runtimeHealth.staleDeliveryFact(f.store.peer(f.x.id))?.id,queued.id);
});

test('agyContextPreferences 与 agyContextAllowsCompaction 识别窗口与压缩覆盖阈值',t=>{
  const home=temporary(t),settingsDir=path.join(home,'.gemini','antigravity-cli'),settingsFile=path.join(settingsDir,'settings.json');
  mkdirSync(settingsDir,{recursive:true});
  const prefs=agyContextPreferences({HOME:home,USERPROFILE:home,AGY_CLI_AUTO_COMPACT_OVERRIDE:'600k'});
  assert.equal(prefs.settingsFile,settingsFile);
  assert.equal(prefs.override,'600k');
  assert.equal(agyContextAllowsCompaction(prefs,AGY_CONTEXT_TARGET),true);
  assert.equal(agyContextAllowsCompaction(prefs,AGY_CONTEXT_TARGET-1),false);
  assert.equal(agyContextAllowsCompaction({...prefs,override:'400k'},900_000),false);
  assert.equal(agyContextAllowsCompaction({...prefs,override:'50%'},900_000),false);
  assert.equal(agyContextAllowsCompaction({...prefs,override:'80%'},900_000),true);
  writeFileSync(settingsFile,JSON.stringify({contextWindow:'256k'}),'utf8');
  assert.equal(agyContextAllowsCompaction(prefs,900_000),false);
  writeFileSync(settingsFile,JSON.stringify({contextWindow:'900K'}),'utf8');
  assert.equal(agyContextAllowsCompaction(prefs,900_000),true);
});
