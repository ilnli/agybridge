import { BridgeError } from '../../shared/errors.js';
import { modelError, referenceDeny } from '../mcp/model-error.js';

const agentId=/^\/?[\w-]+(?:\/[\w-]+)*$/;
const literalPattern=/(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?^\k<fence>[ \t]*$|(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)|"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}_])'(?:\\.|[^'\\])*'(?![\p{L}\p{N}_])|“[^”]*”|‘[^’]*’/gmu;
const refPattern=/\bnxref:([^\s`<>"()[\]{},;，；。！？]*)/gu;

export function hasBareNxref(text:string):boolean{
  if(!text.includes('nxref:'))return false;
  const literals=[...text.matchAll(literalPattern)].map(m=>({start:m.index,end:m.index+m[0].length}));
  let literal=0;
  for(const match of text.matchAll(refPattern)){
    while(literal<literals.length&&literals[literal]!.end<=match.index)literal++;
    if(literal<literals.length&&literals[literal]!.start<=match.index)continue;
    const token=match[1]!.replace(/[.!?]+$/u,''),ref=/^(msg|agent):(.+)$/.exec(token);
    if(ref&&(ref[1]==='agent'?agentId.test(ref[2]!):/^[\w-]+$/.test(ref[2]!)))return true;
  }
  return false;
}

// The AGY host accepts a replacement argument object only when an argument changed.
export function agyToolReferenceDecision(name:unknown,args:Record<string,unknown>|undefined,expand:((text:string)=>string)|string){
  const field=name==='invoke_subagent'?'Prompt':name==='send_message'?'Message':name==='run_workflow'?'Args':name==='swarm'?'brief':undefined;
  if(!field||!args)return {decision:'allow'};
  let changed=false,expandedBytes=0;
  const visit=(item:unknown):unknown=>{
    if(Array.isArray(item))return item.map(visit);
    if(item&&typeof item==='object')return Object.fromEntries(Object.entries(item).map(([key,child])=>[key,visit(child)]));
    if(typeof item!=='string'||!item.includes('nxref:'))return item;
    if(typeof expand==='string'){
      if(!hasBareNxref(item))return item;
      throw new Error(expand);
    }
    const text=expand(item);
    if(text!==item){
      changed=true;
      expandedBytes+=Buffer.byteLength(text);
      if(expandedBytes>256*1024)throw new BridgeError('ref_too_large','展开正文超过 256 KiB。');
    }
    return text;
  };
  try{
    if(name==='invoke_subagent'&&typeof args.Prompt!=='string'&&Array.isArray(args.Subagents)){
      const subagents=args.Subagents.map(entry=>entry&&typeof entry==='object'&&!Array.isArray(entry)&&typeof (entry as Record<string,unknown>).Prompt==='string'
        ?{...entry as Record<string,unknown>,Prompt:visit((entry as Record<string,unknown>).Prompt)}
        :entry);
      return changed?{decision:'allow',overwrite:{...args,Subagents:subagents}}:{decision:'allow'};
    }
    const value=args[field];
    if(field==='Args'?value===null||typeof value!=='object':typeof value!=='string')return {decision:'allow'};
    const result=visit(value);
    return changed?{decision:'allow',overwrite:{...args,[field]:result}}:{decision:'allow'};
  }catch(error){
    return {decision:'deny',reason:referenceDeny(typeof expand==='string'?expand:modelError(error).message)};
  }
}
