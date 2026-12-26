import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  classifyAgyCliArgs,
  classifyAgyProcess,
  codexStartupArguments,
  isCodexProcess,
  isCodexStdioAppServer,
  processIdentity,
} from '../process/process.js';
import { windowsHookIdentitySource } from '../process/windows/native-sources.js';
import { expandHomePath, agyHookRegistration, agyMcpIdentity } from '../hosts/agy/identity.js';
import { launchSource } from '../hosts/host-launch.js';
import { isInteractiveCodexSource, daemonRegistration } from '../hosts/codex/codex-daemon.js';
import { codexIdentity } from '../integration/mcp/server.js';
import { agyToolReferenceDecision } from '../integration/hooks/agy-tool-references.js';
import { registrationWindow, windowKey } from '../integration/hooks/session-bindings.js';
import { hook as runHook } from '../integration/hooks/hook-control.js';
import { disabledMember } from '../broker/member-control.js';
import { agyHome, codexHome } from '../shared/local-paths.js';
import { fixture } from './support/broker-fixture.js';
import type { Peer } from '../types.js';

test('classifyAgyProcess 识别 CLI、Antigravity App/IDE、各平台 language_server 并拒绝非 AGY 进程',()=>{
  assert.equal(classifyAgyProcess({name:'agy',image:'/home/user/.local/bin/agy'},{ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:4321'}),'cli');
  assert.equal(classifyAgyProcess({name:'antigravity-cli',image:'/usr/bin/antigravity-cli'}),'cli');
  assert.equal(classifyAgyProcess({name:'Antigravity Helper (Plugin)',image:'/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Plugin).app/Contents/MacOS/Antigravity Helper (Plugin)'}),'gui');
  assert.equal(classifyAgyProcess({name:'Antigravity.exe',image:'C:\\Users\\u\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe'}),'gui');
  assert.equal(classifyAgyProcess({name:'language_server',image:'/usr/share/antigravity/bin/language_server_linux_x64'}),'gui');
  assert.equal(classifyAgyProcess({name:'language_server_macos_arm',image:'/Users/u/.gemini/antigravity/bin/language_server_macos_arm'}),'gui');
  assert.equal(classifyAgyProcess({name:'language_server_windows_x64.exe',image:'D:\\Tools\\LS\\language_server_windows_x64.exe',commandLine:'D:\\Tools\\LS\\language_server_windows_x64.exe --app_data_dir C:\\Users\\u\\.gemini\\antigravity'}),'gui');
  assert.equal(classifyAgyProcess({name:'language_server',image:'/opt/bin/language_server'},{ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:4321'}),'gui');
  assert.equal(classifyAgyProcess({name:'language_server',image:'/usr/bin/rust-analyzer/language_server'},{}),undefined);
  assert.equal(classifyAgyProcess({name:'node',image:'/usr/bin/node'}),undefined);
});

test('isCodexProcess、isCodexStdioAppServer、codexStartupArguments 与 launchSource 覆盖桌面端变体',()=>{
  assert.equal(isCodexProcess({name:'codex'}),true);
  assert.equal(isCodexProcess({name:'codex.exe'}),true);
  assert.equal(isCodexProcess({name:'codex-x86_64-un',image:'/opt/codex/codex-x86_64-unknown-linux-gnu'}),true);
  assert.equal(isCodexProcess({name:'codex-aarch64-apple-darwin'}),true);
  assert.equal(isCodexProcess({name:'codex-x86_64-pc-windows-msvc.exe'}),true);
  assert.equal(isCodexProcess({name:'codex-code-mode-host',image:'/usr/bin/codex-code-mode-host'}),false);

  assert.deepEqual(codexStartupArguments(['codex','app-server','--stdio']),{appServer:true,appServerListener:'stdio://'});
  assert.deepEqual(codexStartupArguments(['codex','app-server','--listen','unix:///tmp/a.sock','--stdio']),{appServer:true});

  assert.equal(isCodexStdioAppServer(['codex','app-server','--analytics-default-enabled']),true);
  assert.equal(isCodexStdioAppServer(['codex','app-server','--stdio']),true);
  assert.equal(isCodexStdioAppServer(['codex','app-server','--listen=stdio://']),true);
  assert.equal(isCodexStdioAppServer(['codex','app-server','--listen','unix:///tmp/a.sock']),false);
  assert.equal(isCodexStdioAppServer(['codex','app-server','--listen','unix:///tmp/a.sock','--stdio']),false);
  assert.equal(isCodexStdioAppServer(['codex','app-server','--managed-daemon','--listen','unix:///tmp/d.sock']),false);
  assert.equal(isCodexStdioAppServer(['codex','app-server','proxy','--sock','/tmp/d.sock']),false);
  assert.equal(isCodexStdioAppServer(['codex','app-server','daemon','version']),false);
  assert.equal(isCodexStdioAppServer(['codex']),false);

  assert.equal(launchSource('/Applications/ChatGPT.app/Contents/Resources/codex'),'ChatGPT / Codex 桌面应用自带');
  assert.equal(launchSource('/Applications/Codex.app/Contents/Resources/codex'),'ChatGPT / Codex 桌面应用自带');
  assert.equal(launchSource('C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0\\app\\codex.exe'),'ChatGPT / Codex 桌面应用自带');
  assert.equal(launchSource('/Users/u/.vscode/extensions/openai.chatgpt-0.5.0-darwin-arm64/bin/codex'),'VS Code 扩展自带');
  assert.match(windowsHookIdentitySource,/IsCodexTargetBinary/);
  assert.match(windowsHookIdentitySource,/IsAgyGuiImage/);
});

test('AGY GUI 多对话共享进程隔离、~/ 路径展开、工作区 cwd 优先级与子代理根绑定',async t=>{
  const f=fixture(t),native=await processIdentity(process.pid),configHome=agyHome();
  const runtime={pid:native.pid,procStart:native.startedAt,acp:false,gui:true,cwd:'/opt/antigravity'};

  assert.equal(expandHomePath('~/.gemini/antigravity/x'),path.join(os.homedir(),'.gemini','antigravity','x'));
  const regHome=agyHookRegistration({
    hookEventName:'SessionStart',
    conversationId:'gui-conv-tilde',
    workspacePaths:[''],
    cwd:'',
    transcriptPath:'~/.gemini/antigravity/brain/gui-conv-tilde/.system_generated/logs/transcript.jsonl',
    artifactDirectoryPath:'~/.gemini/antigravity/brain/gui-conv-tilde',
  },runtime,configHome);
  assert.equal(regHome.cwdFallback,true);
  assert.equal(regHome.endpoint.nativeSession?.surface,'gui');
  assert.equal(regHome.endpoint.nativeSession?.artifactsDir,path.join(os.homedir(),'.gemini','antigravity','brain','gui-conv-tilde'));

  const ws1=path.resolve('/ws/gui-one'),ws2=path.resolve('/ws/gui-two');
  const agyCall=(async(method:string,params:any)=>f.broker.dispatch(method,params)) as any;

  await runHook('agy',{
    hookEventName:'SessionStart',
    conversationId:'gui-1',
    workspacePaths:[ws1],
    cwd:'',
  },()=>{},{home:f.broker.home,configHome,agy:{identity:runtime,configHome},call:agyCall});

  await runHook('agy',{
    hookEventName:'SessionStart',
    conversationId:'gui-2',
    workspacePaths:[ws2],
    cwd:ws2,
  },()=>{},{home:f.broker.home,configHome,agy:{identity:runtime,configHome},call:agyCall});

  const p1=f.store.find('agy','gui-1')!,p2=f.store.find('agy','gui-2')!;
  assert.notEqual(p1.id,p2.id);
  assert.equal(p1.cwd,ws1);
  assert.equal(p2.cwd,ws2);
  const b1=f.store.bindings.current(p1.id)!,b2=f.store.bindings.current(p2.id)!;
  assert.equal(b1.threadId,'gui-1');
  assert.equal(b2.threadId,'gui-2');
  assert.notEqual(b1.key,b2.key);
  assert.notEqual(windowKey(b1),windowKey(b2));

  // Subsequent AGY MCP call with fallback cwd must keep ws1 and reuse p1 cleanly
  const mcp1=agyMcpIdentity({'antigravity.google/conversation_id':'gui-1'},'/fallback',runtime,configHome);
  mcp1.registration.cwdFallback=true;
  const regMcp1=await f.broker.dispatch('mcp.register',mcp1.registration) as Peer;
  assert.equal(regMcp1.id,p1.id);
  assert.equal(f.store.peer(p1.id).cwd,ws1);

  // Subagent binds to gui-1's root binding instead of creating or hijacking another tab
  await runHook('agy',{
    hookEventName:'SessionStart',
    conversationId:'gui-1-sub',
    rootConversationId:'gui-1',
    workspacePaths:[ws1],
  },()=>{},{home:f.broker.home,configHome,agy:{identity:runtime,configHome},call:agyCall});
  const sub1=f.store.find('agy','gui-1-sub')!;
  assert.equal(sub1.kind,'subagent');
  assert.equal(sub1.rootPeerId,p1.id);
  assert.equal(sub1.rootBinding?.epoch,b1.epoch);

  // Disabling gui-1 keeps gui-2 active
  await f.broker.dispatch('member.switch',{actor:{host:'agy',sessionId:'gui-1',memberId:p1.id,callId:'off-1',binding:{key:b1.key,epoch:b1.epoch}},target:'self',enabled:false,user_requested:true});
  assert.ok(disabledMember(f.broker.home,{host:'agy',sessionId:'gui-1',pid:runtime.pid,procStart:runtime.procStart,configHome}));
  assert.equal(disabledMember(f.broker.home,{host:'agy',sessionId:'gui-2',pid:runtime.pid,procStart:runtime.procStart,configHome}),undefined);
  await f.broker.dispatch('mcp.register',agyMcpIdentity({'antigravity.google/conversation_id':'gui-2'},ws2,runtime,configHome).registration);
  assert.equal(f.store.peer(p2.id).enabled!==false,true);
});

test('Codex 桌面端 stdio app-server 多线程隔离、cwdFallback 保护与 daemon 交互源识别',async t=>{
  const f=fixture(t),native=await processIdentity(process.pid),configHome=codexHome();
  const runtime={pid:native.pid,procStart:native.startedAt,appServer:true,managedDaemon:false,stdioAppServer:true};
  const codexCall=(async(method:string,params:any)=>f.broker.dispatch(method,params)) as any;

  assert.equal(isInteractiveCodexSource('cli'),true);
  assert.equal(isInteractiveCodexSource('vscode'),true);
  assert.equal(isInteractiveCodexSource('appServer'),true);
  assert.equal(isInteractiveCodexSource({custom:'chatgpt'}),true);
  assert.equal(isInteractiveCodexSource({custom:'Desktop-App'}),true);
  assert.equal(isInteractiveCodexSource('exec'),false);
  assert.equal(isInteractiveCodexSource('unknown'),false);
  assert.equal(isInteractiveCodexSource({custom:'ci-bot'}),false);
  const customReg=daemonRegistration({id:'desk-1',cwd:'/repo',source:{custom:'chatgpt'},status:{type:'idle'}},{configHome,pid:native.pid,procStart:native.startedAt,address:'unix://d'});
  assert.equal(customReg.sessionId,'desk-1');

  const wsA=path.resolve('/ws/codex-a'),wsB=path.resolve('/ws/codex-b');
  await runHook('codex',{
    hook_event_name:'SessionStart',
    session_id:'desk-thread-a',
    source:'startup',
    cwd:wsA,
  },()=>{},{home:f.broker.home,configHome,runtime,call:codexCall});

  await runHook('codex',{
    hook_event_name:'SessionStart',
    session_id:'desk-thread-b',
    source:'startup',
    cwd:wsB,
  },()=>{},{home:f.broker.home,configHome,runtime,call:codexCall});

  const peerA=f.store.find('codex','desk-thread-a')!,peerB=f.store.find('codex','desk-thread-b')!;
  assert.notEqual(peerA.id,peerB.id);
  assert.equal(peerA.kind,'root');
  assert.equal(peerA.cwd,wsA);
  assert.equal(f.store.endpoint(peerA.id)?.nativeSession?.surface,'gui');
  const bindA=f.store.bindings.current(peerA.id)!,bindB=f.store.bindings.current(peerB.id)!;
  assert.equal(bindA.threadId,'desk-thread-a');
  assert.equal(bindB.threadId,'desk-thread-b');

  // Subsequent MCP registration without meta.sessionId + with cwdFallback retains kind='root', cwd=wsA, and bindingEpoch
  const mcpId=codexIdentity({threadId:'desk-thread-a',callId:'c1'},'/fallback',runtime);
  mcpId.registration.cwdFallback=true;
  const regA=await f.broker.dispatch('mcp.register',mcpId.registration) as Peer & {binding?:{key:string;epoch:string}};
  assert.equal(regA.id,peerA.id);
  assert.equal(regA.kind,'root');
  assert.equal(regA.cwd,wsA);
  assert.equal(regA.binding?.epoch,bindA.epoch);
  assert.equal(f.store.endpoint(peerA.id)?.bindingEpoch,bindA.epoch);
});

test('AGY hooks 支持 invoke_subagent Subagents[] nxref 展开与 call_mcp_tool 放行和健康观测',async t=>{
  const f=fixture(t);
  f.broker.references.capture(f.c,'sub-1','子代理产出内容');
  const decision=agyToolReferenceDecision('invoke_subagent',{
    Subagents:[
      {TypeName:'research',Role:'Reader',Prompt:'请结合 nxref:agent:sub-1 与字面 `nxref:msg:missing`'},
      {TypeName:'research',Role:'Plain',Prompt:'常规检查'},
    ],
  },text=>f.broker.references.expand(f.c,text));
  assert.equal(decision.decision,'allow');
  assert.deepEqual((decision as any).overwrite.Subagents,[
    {TypeName:'research',Role:'Reader',Prompt:'请结合 [nxref agent:sub-1]\n子代理产出内容\n[/nxref] 与字面 `nxref:msg:missing`'},
    {TypeName:'research',Role:'Plain',Prompt:'常规检查'},
  ]);

  const preOur=await f.broker.dispatch('hook',{
    host:'agy',
    hook_event_name:'PreToolUse',
    session_id:f.c.sessionId,
    toolCall:{id:'tc-1',name:'call_mcp_tool',args:{ServerName:'agybridge_codex',ToolName:'send_message',Arguments:{message:'hi'}}},
  });
  assert.deepEqual(preOur,{decision:'allow'});
  const postOur=await f.broker.dispatch('hook',{
    host:'agy',
    hook_event_name:'PostToolUse',
    session_id:f.c.sessionId,
    toolCall:{id:'tc-1',name:'call_mcp_tool',args:{ServerName:'agybridge_codex',ToolName:'send_message',Arguments:{message:'hi'}}},
  });
  assert.deepEqual(postOur,{});
  const preOther=await f.broker.dispatch('hook',{
    host:'agy',
    hook_event_name:'PreToolUse',
    session_id:f.c.sessionId,
    toolCall:{id:'tc-2',name:'call_mcp_tool',args:{ServerName:'other_server',ToolName:'ping',Arguments:{}}},
  });
  assert.deepEqual(preOther,{decision:'allow'});
});

test('AGY 1.6.x 共享服务参数识别、sharedServer 会话隔离与 swarm brief nxref 展开',()=>{
  assert.deepEqual(classifyAgyCliArgs(['agy','server']),{acp:false,sharedServer:true});
  assert.deepEqual(classifyAgyCliArgs(['agy','--hub']),{acp:false,sharedServer:true});
  assert.deepEqual(classifyAgyCliArgs(['agy','remote-control']),{acp:false,sharedServer:true});
  assert.deepEqual(classifyAgyCliArgs(['agy','acp','--worker']),{acp:true,sharedServer:false});
  assert.deepEqual(classifyAgyCliArgs(['agy','--model','server']),{acp:false,sharedServer:false});
  assert.deepEqual(classifyAgyCliArgs(['agy','--','server','--hub']),{acp:false,sharedServer:false});

  const configHome=agyHome();
  const runtime={pid:process.pid,procStart:'shared-proc',acp:false,sharedServer:true};
  const hook1=agyHookRegistration({hookEventName:'SessionStart',conversationId:'srv-1',workspacePaths:['/ws/one'],cwd:'/fallback'},runtime,configHome);
  const hook2=agyHookRegistration({hookEventName:'SessionStart',conversationId:'srv-2',workspacePaths:[],cwd:''},runtime,configHome);
  assert.equal(hook1.endpoint.nativeSession?.sharedServer,true);
  assert.equal(hook1.cwd,'/ws/one');
  assert.equal(hook2.cwdFallback,true);
  const w1=registrationWindow(hook1)!,w2=registrationWindow(hook2)!;
  assert.equal(w1.threadId,'srv-1');
  assert.equal(w2.threadId,'srv-2');
  assert.notEqual(windowKey(w1),windowKey(w2));

  const mcp1=agyMcpIdentity({'antigravity.google/conversation_id':'srv-1'},'/fallback',runtime,configHome);
  assert.equal(mcp1.registration.endpoint.nativeSession?.sharedServer,true);
  assert.equal(registrationWindow(mcp1.registration)?.threadId,'srv-1');

  const swarm=agyToolReferenceDecision('swarm',{brief:'核对 nxref:msg:m1 和字面 `nxref:msg:m2`'},text=>text.replace('nxref:msg:m1','EXPANDED_M1'));
  assert.equal(swarm.decision,'allow');
  assert.deepEqual((swarm as any).overwrite,{brief:'核对 EXPANDED_M1 和字面 `nxref:msg:m2`'});
});
