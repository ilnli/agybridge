import {fstatSync,openSync,closeSync,type BigIntStats} from 'node:fs';
import {currentRollout,currentZstdRollout,isZstdRolloutPath,matchesRolloutPosition,matchesRolloutSeam,observeRolloutHeader,openRolloutSync,parseCodexRolloutRecord,readRolloutSeam,rolloutChanged,rolloutMetadata,rolloutPosition,rolloutReads,rolloutRecordPrefix,rolloutSeamDigest,RolloutFrames,ROLLOUT_HEADER_BYTES,sameRollout,sameRolloutVersion,scanRollout,scanZstdRollout,settleRollout,type RolloutFrame,type RolloutPosition,type RolloutRead,type RolloutSeam} from './codex-rollout.js';

export interface HistoryReceipt {messageId:string;turnId:string;itemId:string;callId:string}
export type HistoryCursor=RolloutPosition;
export interface HistoryEvidence {status:'supported'|'unsupported'|'unavailable';receipts:HistoryReceipt[];calls:string[];complete?:boolean;pending?:true;reason?:string;cursor?:HistoryCursor;bytesRead?:number;checkpoint?:HistoryCheckpoint}
type ReadTool='receive_messages'|'read_messages';
interface Call {count:number;receive:boolean;turnId:string;tool?:ReadTool}
interface Output {count:number;ids:string[];itemId:string;afterCall:boolean}
export interface HistoryCheckpoint {cursor:HistoryCursor;turnId:string;calls:[string,Call][];outputs:[string,Output][]}
interface ReadOptions {cursor?:HistoryCursor;tail?:boolean;since?:number;receiptSuffix?:true;checkpoint?:boolean;resume?:HistoryCheckpoint}
interface HistorySeek {before:number;headerEnd:number;suffix:Buffer}
interface ArchivedTurns {starts:number[];calls:Map<string,number>;outputs:Map<string,number>}
interface ObservedHistory {evidence:HistoryEvidence;outputEnds?:ReadonlyMap<string,number>;archive?:ArchivedTurns}
const archives=new Map<string,{stat:BigIntStats;result:ObservedHistory}>();
interface HistoryRead extends ObservedHistory {stat?:BigIntStats}
interface Cache {stat:BigIntStats;frames:RolloutFrames;invalid:boolean;damaged?:true;turnId:string;calls:Map<string,Call>;outputs:Map<string,Output>;seek?:HistorySeek;seam?:RolloutSeam;result?:ObservedHistory;outputEnds?:Map<string,number>}
const READ_BYTES=8*1024*1024,LINE_BYTES=2*1024*1024,READ_MS=75;
const SEEK_CHUNK=256*1024,SEEK_SUFFIX=16*1024;
const CATCH_UP_BATCHES=4,CATCH_UP_MS=1500;
const caches=new Map<string,Cache>(),pending=new Map<string,{stat:BigIntStats;work:Promise<ObservedHistory>}>();
const receiptSuffixBytes=READ_BYTES/2;
const staleCursor=():HistoryEvidence=>({status:'unavailable',receipts:[],calls:[],complete:false,reason:'持久历史已轮换、截断或无法确认旧游标的文件编号，旧游标不能证明提交结果'});
const unreadable=(error:unknown):HistoryEvidence=>({status:'unavailable',receipts:[],calls:[],reason:'原生持久历史不可读取：'+(error as NodeJS.ErrnoException).code,
  ...((error as NodeJS.ErrnoException).code==='history_changed'?{pending:true as const}:{})});


async function seekSince(read:RolloutRead,cache:Cache,since:number,started:number):Promise<number>{
  const seek=cache.seek!;
  let bytesRead=0;
  while(seek.before>seek.headerEnd&&bytesRead<READ_BYTES&&performance.now()-started<READ_MS){
    const right=seek.before,left=Math.max(seek.headerEnd,right-Math.min(READ_BYTES-bytesRead,SEEK_CHUNK));
    const bytes=await read(left,right-left);
    if(bytes.length!==right-left)throw rolloutChanged();
    bytesRead+=bytes.length;
    const window=seek.suffix.length?Buffer.concat([bytes,seek.suffix]):bytes;
    let end=window.lastIndexOf(10);
    while(end>=0){
      const previous=end?window.lastIndexOf(10,end-1):-1,line=previous+1;
      if(previous<0&&left!==seek.headerEnd)break;
      if(line<bytes.length&&end-line<=SEEK_SUFFIX){
        const text=window.subarray(line,end);
        if(text.includes('task_started')||text.includes('turn_started')){
          const row=parseCodexRolloutRecord(text);

          if(row?.type==='event_msg'&&['task_started','turn_started'].includes(row.payload?.type)&&Date.parse(row.timestamp)<since){
            cache.frames=new RolloutFrames(left+line,LINE_BYTES);delete cache.seek;return bytesRead;
          }
        }
      }
      end=previous;
    }
    seek.before=left;seek.suffix=Buffer.from(window.subarray(0,SEEK_SUFFIX));
  }
  if(seek.before===seek.headerEnd){cache.frames=new RolloutFrames(seek.headerEnd,LINE_BYTES);delete cache.seek;}
  return bytesRead;
}

function irrelevantLargeLine(head:Buffer,cache:Cache):boolean{
  const {type,payload}=rolloutRecordPrefix(head);
  if(type!=='response_item')return type!==undefined;
  if(!payload.type||payload.call_id?.startsWith('nxbridge-'))return false;
  if(payload.type==='function_call')return !!payload.name&&!codexReadToolName(payload.name);
  if(payload.type==='function_call_output')return !!payload.call_id&&cache.calls.get(payload.call_id)?.receive===false;
  return true;
}
function codexReadToolName(name:unknown):ReadTool|undefined{
  if(name==='receive_messages'||name==='mcp__agy__receive_messages')return 'receive_messages';
  if(name==='read_messages'||name==='mcp__agy__read_messages')return 'read_messages';
}
const codexReadNamespace=(namespace:unknown)=>namespace==='agy'||namespace==='mcp__agy';
/** Resolves an unqualified or namespaced agybridge message-read tool call. */
export function codexMessageReadTool(name:unknown,namespace:unknown):ReadTool|undefined{
  if(codexReadNamespace(namespace)||namespace===undefined&&(name==='mcp__agy__receive_messages'||name==='mcp__agy__read_messages'))
    return codexReadToolName(name);
}

/** Extracts message and notice receipt IDs from a native tool output object. */
export function codexOutputReceiptIds(output:unknown):string[]{
  const value=output as {messages?:unknown;notices?:unknown}|undefined;
  const ids:string[]=[];
  for(const message of Array.isArray(value?.messages)?value.messages:[])
    if(typeof message?.message_id==='string'&&message.message_id)ids.push(message.message_id);
  for(const notice of Array.isArray(value?.notices)?value.notices:[])
    if(typeof notice?.notice_id==='string'&&notice.notice_id)ids.push(notice.notice_id);
  return ids;
}

/** Recursively collects receipt message/notice IDs from native tool output payloads. */
export function codexToolOutputReceiptIds(output:unknown,skipPlainText=false):string[]{
  if(typeof output==='string'){
    if(skipPlainText&&!/^\s*(?:\{|\[|")/.test(output))return[];
    try{return codexToolOutputReceiptIds(JSON.parse(output),skipPlainText);}catch{return[];}
  }
  if(Array.isArray(output))return output.filter(item=>item?.type==='text'||item?.type==='input_text').flatMap(item=>codexToolOutputReceiptIds(item.text,skipPlainText));
  if(!output||typeof output!=='object')return[];
  const value=output as any;
  if(Array.isArray(value.messages)||Array.isArray(value.notices))return codexOutputReceiptIds({messages:value.messages,notices:value.notices});
  return Array.isArray(value.content)?value.content.filter((item:any)=>item?.type==='text').flatMap((item:any)=>codexToolOutputReceiptIds(item.text,skipPlainText)):[];
}
function damagedLine(cache:Cache):void{
  cache.damaged=true;cache.turnId='persisted-history';

  for(const [id,call] of cache.calls)if(call.receive&&!cache.outputs.has(id))cache.calls.set(id,{...call,receive:false});
}
function accept(cache:Cache,line:Buffer,end:number,archive?:ArchivedTurns):void{
  const row=parseCodexRolloutRecord(line);if(row===undefined)return;
  if(row===null){damagedLine(cache);return;}

  if(row.type==='session_meta')return;
  if(row.type==='event_msg'&&['task_started','turn_started'].includes(row.payload?.type)){
    if(typeof row.payload.turn_id==='string')cache.turnId=row.payload.turn_id;
    archive?.starts.push(Date.parse(row.timestamp));
  }
  if(row.type!=='response_item')return;
  const item=row.payload;if(!item||typeof item!=='object'){cache.invalid=true;return;}
  if(item.type!=='function_call'&&item.type!=='function_call_output'||typeof item.call_id!=='string'||!item.call_id)return;
  if(item.type==='function_call'){
    archive?.calls.set(item.call_id,archive.starts.length);
    const old=cache.calls.get(item.call_id),tool=codexMessageReadTool(item.name,item.namespace);
    cache.calls.set(item.call_id,{count:(old?.count??0)+1,receive:tool!==undefined,turnId:cache.turnId,...(tool?{tool}:{})});
    return;
  }
  archive?.outputs.set(item.call_id,archive.starts.length);
  const old=cache.outputs.get(item.call_id),call=cache.calls.get(item.call_id);
  const namespace=item.namespace===undefined?'agy':item.namespace;
  const tool=codexMessageReadTool(item.name,namespace);
  const valid=item.name===undefined?codexReadNamespace(namespace):!!tool&&(!call?.tool||call.tool===tool);
  const ids=valid?codexToolOutputReceiptIds(item.output,call?.count===1&&!call.receive&&!old):[];
  cache.outputs.set(item.call_id,{count:(old?.count??0)+1,afterCall:cache.calls.has(item.call_id),itemId:typeof item.id==='string'?item.id:item.call_id,ids});
  if(ids.length&&call?.receive)cache.outputEnds?.set(item.call_id,end);
}

export async function readCodexHistory(filename:unknown,sessionId:string,options:ReadOptions={}):Promise<HistoryEvidence>{
  return(await readHistory(filename,sessionId,options)).evidence;
}
function archiveSince(result:ObservedHistory,since?:number):ObservedHistory{
  const {archive,evidence}=result;
  if(!archive||since===undefined)return result;
  const lastBefore=archive.starts.findLastIndex(time=>time<since);
  if(lastBefore<0)return result;
  const start=lastBefore+2;
  return {...result,evidence:{...evidence,
    receipts:evidence.receipts.filter(value=>(archive.calls.get(value.callId)??0)>=start),
    calls:evidence.calls.filter(id=>(archive.calls.get(id)??0)>=start||(archive.outputs.get(id)??0)>=start)}};
}

function acceptFrame(cache:Cache,frame:RolloutFrame,archive?:ArchivedTurns):void{
  if(frame.kind==='line')accept(cache,frame.bytes,frame.end,archive);
  else if(frame.kind==='oversize'){
    if(frame.nul)damagedLine(cache);
    else if(!irrelevantLargeLine(frame.head,cache))cache.invalid=true;
  }
}

async function readArchive(file:string,sessionId:string,key:string,fd:number,stat:BigIntStats):Promise<ObservedHistory>{
  const cached=archives.get(key);
  if(cached&&sameRolloutVersion(cached.stat,stat)){
    currentZstdRollout(file,stat);
    return{...cached.result,evidence:{...cached.result.evidence,bytesRead:0}};
  }
  const frames=new RolloutFrames(0,LINE_BYTES);
  const cache:Cache={stat,frames,invalid:false,turnId:'persisted-history',calls:new Map(),outputs:new Map()};
  const archive:ArchivedTurns={starts:[],calls:new Map(),outputs:new Map()};
  let verified=false,result:ObservedHistory;
  try{
    await scanZstdRollout(file,stat,rolloutReads(fd),frames,frame=>{
      if(!verified){
        if(frame.kind!=='line'||frame.end>ROLLOUT_HEADER_BYTES+1)return false;
        const row=parseCodexRolloutRecord(frame.bytes);if(row===undefined)return;
        if(!rolloutMetadata(row,sessionId))return false;
        verified=true;return;
      }
      acceptFrame(cache,frame,archive);
      if(cache.invalid)return false;
    });
    if(frames.partial)frames.finish(frame=>{if(verified)acceptFrame(cache,frame,archive);});
    if(!verified)return{evidence:{status:'unsupported',receipts:[],calls:[],complete:false,reason:'压缩历史首条身份不完整或与目标不符'}};
    if(cache.invalid)return{evidence:{status:'unsupported',receipts:[],calls:[],complete:false,reason:'压缩历史格式、行大小或目标线程无法完整核验'}};
    const receipts:HistoryReceipt[]=[];
    for(const [callId,value] of cache.outputs){
      const call=cache.calls.get(callId);if(!call?.receive||call.count!==1||value.count!==1||!value.afterCall)continue;
      for(const messageId of value.ids)receipts.push({messageId,callId,turnId:call.turnId,itemId:value.itemId});
    }
    result={evidence:{status:'supported',receipts,calls:[...new Set([...cache.calls.keys(),...cache.outputs.keys()])],complete:!cache.damaged,bytesRead:Number(stat.size),
      ...(cache.damaged?{reason:'压缩历史有损坏行，无法据此证明消息未提交'}:{})},archive};
    archives.delete(key);archives.set(key,{stat,result});while(archives.size>8)archives.delete(archives.keys().next().value!);
    return result;
  }catch(error){archives.delete(key);return{evidence:unreadable(error)};}
  finally{closeSync(fd);}
}

async function readHistory(filename:unknown,sessionId:string,options:ReadOptions):Promise<HistoryRead>{
  if(typeof filename!=='string'||!filename)return{evidence:{status:'unavailable',receipts:[],calls:[],reason:'官方线程没有提供可读取的持久历史路径'}};
  let file=filename,fd:number|undefined,stat:BigIntStats;
  try{({file,fd}=openRolloutSync(filename,true));stat=fstatSync(fd,{bigint:true});}catch(error){if(fd!==undefined)closeSync(fd);return{evidence:unreadable(error)};}
  if(isZstdRolloutPath(file)){
    const key=JSON.stringify([file,sessionId]);
    const running=pending.get(key);
    if(running){
      closeSync(fd);
      if(sameRolloutVersion(running.stat,stat))return{...archiveSince(await running.work,options.since),stat};
      await running.work;
      return readHistory(filename,sessionId,options);
    }
    const work=readArchive(file,sessionId,key,fd,stat).finally(()=>pending.delete(key));pending.set(key,{stat,work});
    return{...archiveSince(await work,options.since),stat};
  }
  if(options.resume&&options.resume.cursor.seam===undefined)options={...options,resume:undefined};
  const cursor=options.cursor??options.resume?.cursor;
  if(cursor&&!matchesRolloutPosition(cursor,stat)){
    closeSync(fd);return{evidence:staleCursor()};
  }
  const key=JSON.stringify([file,sessionId,options.checkpoint?'repair':options.cursor??(options.since===undefined?options.receiptSuffix?'receipt-suffix':options.tail?'tail':'full':{since:options.since})]);
  const running=pending.get(key);
  if(running){
    closeSync(fd);
    if(sameRolloutVersion(running.stat,stat))return{...await running.work,stat};
    await running.work;
    return readHistory(file,sessionId,options);
  }
  const work=read(file,sessionId,key,options,fd,stat).finally(()=>pending.delete(key));pending.set(key,{stat,work});
  return{...await work,stat};
}


export async function catchUpCodexHistory(filename:unknown,sessionId:string,since:number):Promise<HistoryEvidence>{
  const started=performance.now(),options={since};
  let scan=await readHistory(filename,sessionId,options);
  if(scan.evidence.status!=='supported'||scan.evidence.complete||performance.now()-started>=CATCH_UP_MS)return scan.evidence;
  const suffix=await readHistory(filename,sessionId,{receiptSuffix:true});
  for(let batch=1;batch<CATCH_UP_BATCHES&&performance.now()-started<CATCH_UP_MS&&scan.evidence.status==='supported'&&!scan.evidence.complete&&scan.evidence.bytesRead;batch++)
    scan=await readHistory(filename,sessionId,options);
  const result=scan.evidence;
  if(result.status!=='supported'||result.complete||!suffix.evidence.receipts.length||!scan.stat||!suffix.stat||!sameRolloutVersion(scan.stat,suffix.stat))return result;

  const seen=new Set(result.calls);
  const boundary=result.cursor?.offset??0;
  const receipts=suffix.evidence.receipts.filter(receipt=>!seen.has(receipt.callId)&&(suffix.outputEnds?.get(receipt.callId)??0)>boundary);
  if(receipts.length)return{...result,receipts:[...result.receipts,...receipts]};
  return result;
}

async function read(filename:string,sessionId:string,key:string,options:ReadOptions,fd:number,stat:BigIntStats):Promise<ObservedHistory>{
  try{
    const size=Number(stat.size),read=rolloutReads(fd);let cache=caches.get(key);
    if(!stat.isFile()||!Number.isSafeInteger(size))return{evidence:staleCursor()};
    const cursor=options.cursor??options.resume?.cursor;
    const unchanged=cache&&sameRolloutVersion(cache.stat,stat);
    if(unchanged&&cache!.frames.offset>=size&&cache!.result){
      currentRollout(filename,stat);return{...cache!.result,evidence:{...cache!.result.evidence,bytesRead:0}};
    }
    if(cache&&!unchanged&&(!sameRollout(cache.stat,stat)||stat.size<=cache.stat.size||!cache.seam||
      (options.receiptSuffix&&cache.frames.offset<size-receiptSuffixBytes)||!await matchesRolloutSeam(read,cache.seam))){
      caches.delete(key);cache=undefined;
    }
    const snapshotSeam=cache?.seam?.end===size?cache.seam:await readRolloutSeam(read,size);
    if(!cache){
      const observation=await observeRolloutHeader(read,size,sessionId),{header}=observation;
      if(!header)return{evidence:{status:observation.pending?'unavailable':'unsupported',receipts:[],calls:[],complete:false,...(observation.pending?{pending:true as const}:{}),
        reason:observation.pending?'原生持久历史首条身份尚未完整写入，这次不能作为回执证明':'持久历史首条身份不完整或与目标不符'}};
      let offset=header.end,skip=false;
      if(cursor){
        if(cursor.offset<header.end||(await read(cursor.offset-1,1))[0]!==10||cursor.seam!==undefined&&cursor.seam!==rolloutSeamDigest(await readRolloutSeam(read,cursor.offset)))return{evidence:staleCursor()};
        offset=cursor.offset;
      }else if(options.receiptSuffix){
        offset=Math.max(header.end,size-receiptSuffixBytes);skip=(await read(offset-1,1))[0]!==10;
      }else if(options.tail){
        const start=Math.max(header.end,size-65536),tail=await read(start,size-start),last=tail.lastIndexOf(10);
        if(last<0&&start!==header.end)return{evidence:{status:'unavailable',receipts:[],calls:[],complete:false,reason:'持久历史尾部尚无可核验的完整行边界'}};
        offset=start+last+1;
      }
      cache={stat,frames:new RolloutFrames(offset,LINE_BYTES,skip),invalid:false,turnId:options.resume?.turnId??'persisted-history',calls:new Map(options.resume?.calls),outputs:new Map(options.resume?.outputs)};
      if(options.receiptSuffix)cache.outputEnds=new Map();
      if(options.since!==undefined&&!cursor)cache.seek={before:size,headerEnd:header.end,suffix:Buffer.alloc(0)};
    }else if(cursor?.seam!==undefined&&cursor.seam!==rolloutSeamDigest(await readRolloutSeam(read,cursor.offset)))return{evidence:staleCursor()};
    caches.delete(key);caches.set(key,cache);while(caches.size>16)caches.delete(caches.keys().next().value!);
    const active=cache,started=performance.now(),seekBytes=active.seek?await seekSince(read,active,options.since!,started):0;
    const {frames}=active,before=frames.offset;
    if(!active.seek&&seekBytes<READ_BYTES&&(seekBytes===0||performance.now()-started<READ_MS)){
      await scanRollout(read,frames,Math.min(size,before+READ_BYTES-seekBytes),frame=>{
        if(frame.kind==='line')accept(active,frame.bytes,frame.end);
        else if(frame.kind==='oversize'){
          if(frame.nul)damagedLine(active);
          else if(!irrelevantLargeLine(frame.head,active))active.invalid=true;
        }
      },started+READ_MS);
    }
    const saved=options.receiptSuffix||active.seek?undefined:frames.boundary===size?snapshotSeam:await readRolloutSeam(read,frames.boundary);
    cache.seam=active.seek||frames.offset===size?snapshotSeam:await readRolloutSeam(read,frames.offset);
    const current=await settleRollout(filename,stat,read,snapshotSeam);
    cache.stat=stat;
    if(cache.seek)return cache.result={evidence:{status:'supported',receipts:[],calls:[],complete:false,bytesRead:seekBytes}};
    const extra={complete:!cache.damaged&&!options.receiptSuffix&&frames.offset>=size&&current.size===stat.size&&!frames.partial,
      cursor:saved?rolloutPosition(stat,saved):undefined,bytesRead:seekBytes+frames.offset-before};
    if(cache.invalid)return cache.result={evidence:{status:'unsupported',receipts:[],calls:[],...extra,complete:false,reason:'原生持久历史格式、行大小或目标线程无法完整核验'}};
    const receipts:HistoryReceipt[]=[];
    for(const [callId,value] of cache.outputs){
      const call=cache.calls.get(callId);if(!call?.receive||call.count!==1||value.count!==1||!value.afterCall)continue;
      for(const messageId of value.ids)receipts.push({messageId,callId,turnId:call.turnId,itemId:value.itemId});
    }

    return cache.result={evidence:{status:'supported',receipts,calls:[...new Set([...cache.calls.keys(),...cache.outputs.keys()])],...extra,
      ...(!cache.damaged&&(frames.partial||current.size!==stat.size)?{pending:true as const}:{}),
      ...(cache.damaged?{reason:'原生持久历史有损坏行，无法据此证明消息未提交'}:options.checkpoint&&extra.cursor&&!extra.complete?{checkpoint:{cursor:extra.cursor,turnId:cache.turnId,calls:[...cache.calls],outputs:[...cache.outputs]}}:{})},
      outputEnds:cache.outputEnds?new Map(cache.outputEnds):undefined};
  }catch(error){caches.delete(key);return{evidence:unreadable(error)};}
  finally{closeSync(fd);}
}
