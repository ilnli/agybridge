import { processAncestors } from '../../process/process.js';
import {BridgeError} from '../../shared/errors.js';
import {type Actor,type Host,type PartnerRole} from '../../types.js';

export interface TargetSelector {
  actor?:Actor;pair_id?:string;peer_id?:string;session_id?:string;role?:PartnerRole;
  native?:{host:Host;pid:number;procStart:string};
}

                                   
export async function administrativeTarget(args:string[]):Promise<TargetSelector>{
  const fields={'--pair':'pair_id','--member':'peer_id','--session':'session_id'} as const;
  const result:TargetSelector={};
  let hasPrimary=false;
  for(let i=0;i<args.length;i++){
    const flag=args[i]!,value=args[++i];
    if(flag==='--role'){
      if((value!=='plan'&&value!=='execute')||result.role)throw new BridgeError('invalid_arguments','--role 只能指定为 plan 或 execute，且不能重复。');
      result.role=value;continue;
    }
    const key=fields[flag as keyof typeof fields];
    if(!key||!value||value.startsWith('-')||hasPrimary)throw new BridgeError('invalid_arguments','目标只能指定一项：--pair <配对 ID>、--member <成员 ID> 或 --session <会话 ID>（可选附带 --role plan|execute）。');
    result[key]=value;hasPrimary=true;
  }
  if(hasPrimary)return result;
  const native=(await processAncestors(process.pid,32)).find(value=>/^(?:codex|agy)(?:\.exe)?$/i.test(value.name));
  return native?{...result,native:{host:/^codex/i.test(native.name)?'codex':'agy',pid:native.pid,procStart:native.startedAt}}:result;
}
