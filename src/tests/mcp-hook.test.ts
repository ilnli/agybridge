import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { CODEX_HOOK_TOOL, McpHook, trimCodexHookInput } from '../integration/hooks/mcp-hook.js';
import { McpStdioTransport } from '../integration/mcp/stdio-transport.js';
import { CodexStartup } from '../integration/mcp/codex-startup.js';
import { codexHookContext } from '../hosts/codex/codex-hook-context.js';
import { overrideEnvironment } from './support/environment.js';
import { temporary } from './support/temporary.js';

test('MCP hook 每次核验当前 rollout，fork 独立且子代理不继承根身份',async t=>{
  const transcript=path.join(temporary(t),'rollout.jsonl'),input={session_id:'thread',hook_event_name:'PostToolUse',transcript_path:transcript};
  for(const extra of [{},{forked_from_id:'parent'},{parent_thread_id:'parent'},{source:{subagent:{thread_spawn:{parent_thread_id:'parent'}}}}]){
    writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:'thread',...extra}})+'\n','utf8');
    const result=await codexHookContext(input,'thread',false);
    assert.equal(result.agent_id,'parent_thread_id'in extra||'source'in extra?'thread':undefined);
  }
  writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:'foreign'}})+'\n','utf8');
  await assert.rejects(codexHookContext(input,'thread',true),{code:'unverified_identity'});
  await assert.rejects(codexHookContext({...input,transcript_path:null},'thread',false),{code:'unverified_identity'});
  assert.equal((await codexHookContext({...input,transcript_path:null},'thread',true)).agent_id,undefined);
  writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:'child',parent_thread_id:'thread',source:{subagent:{thread_spawn:{parent_thread_id:'thread'}}}}})+'\n','utf8');
  assert.equal((await codexHookContext(input,'child',false)).agent_id,'child','原生子代理事件的 session_id 保留根线程');
  writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:'child'}})+'\n','utf8');
  await assert.rejects(codexHookContext(input,'child',false),{code:'unverified_identity'});
});

test('MCP hook 截止覆盖连接，迟到连接不提交；故障后不重复等待或重放',async t=>{
  let release!:()=>void,calls=0;
  const connection={connect:()=>new Promise<void>(resolve=>{release=resolve;}),request:async()=>{calls++;return{output:{}};}};
  const hook=new McpHook(connection as any,25),receipts=new Map<string|number,string>(),input={session_id:'root',hook_event_name:'PostToolUse'};t.after(()=>hook.close());
  await assert.rejects(hook.run({...input,hook_event_name:'UserPromptSubmit'},{threadId:'root'},1,receipts),{code:'unverified_identity'});
  await assert.rejects(hook.run(input,{threadId:'root'},1,receipts),{code:'timeout'});
  release();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,0);
  await assert.rejects(hook.run(input,{threadId:'root'},2,receipts),{code:'hook_unavailable'});assert.equal(calls,0);
});

test('MCP hook 提交后断连不重放，正常响应的回执独立确认',async t=>{
  const calls:{method:string;params:any}[]=[];let broken=false;
  const connection={connect:async()=>{},request:async(method:string,params:any)=>{calls.push({method,params});if(broken)throw Object.assign(Error('断连'),{code:'disconnected'});return{output:{ok:true},receipt:'receipt'};}};
  const hook=new McpHook(connection as any),receipts=new Map<string|number,string>();t.after(()=>hook.close());
  assert.deepEqual(await hook.run({session_id:'root',hook_event_name:'PostToolUse'},{threadId:'root'},1,receipts),{ok:true});
  assert.equal(receipts.get(1),'receipt');assert.equal(calls.length,1);assert.equal(calls[0]!.method,'hook.client.mcp');
  hook.acknowledge('receipt');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls[1]!.method,'hook.client.ack');
  broken=true;await assert.rejects(hook.run({session_id:'root',hook_event_name:'PostToolUse'},{threadId:'root'},2,receipts),{code:'disconnected'});
  await assert.rejects(hook.run({session_id:'root',hook_event_name:'PostToolUse'},{threadId:'root'},3,receipts),{code:'hook_unavailable'});assert.equal(calls.length,3);
});

test('MCP hook 后台探测协调器恢复，只提交新的调用',async t=>{
  let online=false,submissions=0,pings=0;
  const connection={connect:async()=>{if(!online)throw Object.assign(Error('协调器离线'),{code:'ECONNREFUSED'});},request:async(method:string)=>{if(method==='ping'){pings++;return{};}submissions++;return{output:{ok:true}};}};
  const hook=new McpHook(connection as any),receipts=new Map<string|number,string>(),input={session_id:'root',hook_event_name:'PostToolUse'};t.after(()=>hook.close());
  await assert.rejects(hook.run(input,{threadId:'root'},1,receipts),{code:'ECONNREFUSED'});
  online=true;
  await assert.rejects(hook.run(input,{threadId:'root'},2,receipts),{code:'hook_unavailable'});
  await new Promise(resolve=>setTimeout(resolve,5200));
  assert.equal(pings,1);assert.equal(submissions,0);
  assert.deepEqual(await hook.run(input,{threadId:'root'},3,receipts),{ok:true});assert.equal(submissions,1);
});

test('trimCodexHookInput 仅保留取件工具完整负载，其它工具只保留健康摘要',()=>{
  const recv={tool_name:'mcp__agy__receive_messages',tool_input:{a:1},tool_response:{messages:[{message_id:'m1'}]}};
  assert.equal(trimCodexHookInput(recv),recv);
  const read={tool_name:'read_messages',tool_input:{message_ids:['m1']},tool_response:{messages:[{message_id:'m1'}]}};
  assert.equal(trimCodexHookInput(read),read);
  const other={tool_name:'shell',tool_input:{cmd:'cat huge'},tool_response:{exit_code:2,status:'failed',stdout:'x'.repeat(10000),error:{code:'E_FAIL',message:'boom'}}};
  assert.deepEqual(trimCodexHookInput(other),{tool_name:'shell',tool_response:{exit_code:2,status:'failed',error:{code:'E_FAIL',message:'boom'}}});
});

test('McpStdioTransport 跳过超限 Codex PostToolUse hook 并拒绝其它超限请求',async t=>{
  const input=new PassThrough(),output=new PassThrough(),replies:any[]=[];
  output.setEncoding('utf8').on('data',chunk=>{for(const line of String(chunk).split('\n').filter(Boolean))replies.push(JSON.parse(line));});
  const transport=new McpStdioTransport('codex',input,output,256);
  await transport.start();
  t.after(()=>transport.close());
  const hookLine=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:CODEX_HOOK_TOOL,_meta:{threadId:'t1'},arguments:{hook_event_name:'PostToolUse',session_id:'s1',tool_response:{text:'x'.repeat(400)}}}})+'\n';
  const toolLine=JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'send_message',_meta:{threadId:'t1'},arguments:{message:'y'.repeat(400)}}})+'\n';
  input.write(hookLine+toolLine);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(replies.length,2);
  assert.deepEqual(replies[0],{jsonrpc:'2.0',id:1,result:{content:[{type:'text',text:'{}'}]}});
  assert.equal(replies[1].id,2);
  assert.equal(replies[1].error.code,-32600);
});

test('CodexStartup 在共享 app-server 下按线程隔离禁用状态',async t=>{
  const home=temporary(t),restore=overrideEnvironment({AGYBRIDGE_HOME:home,CODEX_HOME:home});
  t.after(restore);
  writeFileSync(path.join(home,'member-control.json'),JSON.stringify({
    members:[{peerId:'p-off',host:'codex',sessionId:'disabled-thread',windows:[{pid:111,procStart:'p1',configHome:home,threadScoped:true}]}],
    active:[],
  }),'utf8');
  let connects=0;
  const startup=new CodexStartup({
    connection:{connect:async()=>{connects++;},request:async()=>({})} as any,
    runtime:Promise.resolve({pid:111,procStart:'p1',appServer:true,managedDaemon:false}),
    bridge:async()=>({pid:222,procStart:'b1'}),
  });
  t.after(()=>startup.close());
  const off=await startup.ensure('disabled-thread');
  assert.ok(off.disabled);
  assert.equal(connects,0);
  const on=await startup.ensure('active-thread');
  assert.equal(on.disabled,undefined);
  assert.equal(connects,1);
});
