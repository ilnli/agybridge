import {BridgeError} from '../shared/errors.js';

export interface CommandHelpSpec {
  readonly usage:string;
  readonly valueFlags?:readonly string[];
  readonly allowFlags?:readonly string[];
}

const TARGET_FLAGS=['--member','--pair','--session','--role'] as const;

export const COMMAND_HELP_SPECS:Record<string,CommandHelpSpec>={
  uninstall:{
    allowFlags:['--dry-run','--purge'],
    usage:'用法：agybridge uninstall [--dry-run] [--purge]\n  --dry-run：仅预览卸载变更，不修改文件\n  --purge：同时清理本地状态与配置\n  --help / -h：只显示帮助\n',
  },
  bootstrap:{
    usage:'用法：agybridge bootstrap\n  预检查并准备后台运行环境与协调器\n  --help / -h：只显示帮助\n',
  },
  status:{
    usage:'用法：agybridge status [--json]\n  查看当前配对、成员 ID 与后台状态\n  --json：输出完整 JSON\n  --help / -h：只显示帮助\n',
  },
  reload:{
    usage:'用法：agybridge reload\n  让运行中的协调器重新读取本地配置\n  --help / -h：只显示帮助\n',
  },
  watch:{
    usage:'用法：agybridge watch [--once] [--json]\n  实时观察协调器事件与消息状态\n  --once：仅输出当前快照后退出\n  --json：按行输出 JSON\n  --help / -h：只显示帮助\n',
  },
  open:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge open agy|codex [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID> | --role plan|execute] [--interrupt（仅 agy）]\n  把后台成员切到当前终端前台打开；只有一个后台成员时可省目标\n  --help / -h：只显示帮助\n',
  },
  on:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge on agy|codex [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID>]\n  开启指定成员的 agybridge 通道\n  --help / -h：只显示帮助\n',
  },
  off:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge off agy|codex [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID>]\n  关闭指定成员的 agybridge 通道（保留窗口、配对与排队消息）\n  --help / -h：只显示帮助\n',
  },
  doctor:{
    usage:'用法：agybridge doctor [--current]\n  检查本机安装、插件与后台状态\n  --current：只诊断当前原生窗口的配对\n  --help / -h：只显示帮助\n',
  },
  pause:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge pause [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID> | --role plan|execute]\n  暂停当前配对的自动投递\n  --help / -h：只显示帮助\n',
  },
  resume:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge resume [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID> | --role plan|execute]\n  恢复已暂停配对的自动投递\n  --help / -h：只显示帮助\n',
  },
  unpair:{
    valueFlags:TARGET_FLAGS,
    usage:'用法：agybridge unpair [--member <成员 ID> | --pair <配对 ID> | --session <会话 ID> | --role plan|execute]\n  解除当前配对\n  --help / -h：只显示帮助\n',
  },
  retire:{
    valueFlags:['--member'],
    usage:'用法：agybridge retire --member <已解除配对的托管成员 ID>\n  重新核验并回收该成员的自有后台进程\n  --help / -h：只显示帮助\n',
  },
  restart:{
    valueFlags:['--result',...TARGET_FLAGS],
    usage:'用法：agybridge restart codex [--partner | --member <成员 ID> | --pair <配对 ID> | --session <会话 ID>]\n  agybridge restart codex --result <请求 ID>\n  按原会话重启后台 Codex，或查看重启请求结果\n  --help / -h：只显示帮助\n',
  },
  recover:{
    valueFlags:['--turn','--incident','--revision','--reason',...TARGET_FLAGS],
    usage:'用法：agybridge recover codex [目标] --dry-run\n  agybridge recover codex [目标] --turn <turn ID>\n  agybridge recover codex [目标] --recycle [--incident <ID>] [--revision <版本>] [--reason <原因>]\n  检查或恢复卡住的 Codex 轮次\n  --help / -h：只显示帮助\n',
  },
  retry:{
    usage:'用法：agybridge retry <message-id>\n  重新排队投递指定消息\n  --help / -h：只显示帮助\n',
  },
  connect:{
    valueFlags:['--token-env'],
    usage:'用法：agybridge connect <endpoint> [--token-env <环境变量名>]\n  连接到已运行的 Codex 端点\n  --help / -h：只显示帮助\n',
  },
  adopt:{
    valueFlags:['--home','--cwd',...TARGET_FLAGS],
    usage:'用法：agybridge adopt codex [--session <会话 ID>] [--pair <配对 ID> | --member <成员 ID>] [--home <CODEX_HOME>] [--cwd <目录>]\n  将 Codex 原会话接手到后台托管（保留配对与待处理消息）\n  --help / -h：只显示帮助\n',
  },
  release:{
    valueFlags:['--home','--cwd',...TARGET_FLAGS],
    usage:'用法：agybridge release codex [--session <会话 ID>] [--pair <配对 ID> | --member <成员 ID>] [--home <CODEX_HOME>] [--cwd <目录>]\n  将后台托管的 Codex 会话释放回用户管理\n  --help / -h：只显示帮助\n',
  },
  pair:{
    valueFlags:['--restore','--agy','--codex','--role'],
    usage:'用法：agybridge pair [--agy <窗口编号或 ID> --codex <窗口编号或 ID> [--role plan|execute] [--replace]]\n  agybridge pair --restore <原配对 ID>\n  查看可配对窗口、建立配对或恢复原配对\n  --help / -h：只显示帮助\n',
  },
  'partner-profile':{
    valueFlags:['--model','--effort','--service-tier',...TARGET_FLAGS],
    usage:'用法：agybridge partner-profile codex|agy [目标] [--model <模型>] [--effort <推理强度>] [--service-tier <档位>] [--reset] [--json]\n  查看或修改后台搭档的模型、推理强度和服务档位\n  --help / -h：只显示帮助\n',
  },
  routing:{
    valueFlags:['--pair','--member','--session','--title','--summary','--mode','--extends','--agy','--codex','--shared','--text','--file'],
    usage:'用法：agybridge routing [list | show [name] | use <name> | save <name> [描述] | reset | delete <name>] [选项]\n  作用域：--global（默认）| --project [dir] | --pair/--member/--session <id>\n  保存选项：--title --summary --mode guided|autonomous|custom --extends <name> --agy/--codex/--shared <条款> --text <描述> --file <md> --repo --use\n  查看选项：--json\n  --help / -h：只显示帮助\n',
  },
  broker:{
    usage:'用法：agybridge broker status|stop|restart\n  查看、停止或重启后台协调器；停止后客户端仍可按需启动\n  --help / -h：只显示帮助\n',
  },
  repair:{
    valueFlags:['--member'],
    usage:'用法：agybridge repair [--member <托管成员 ID>] [--apply]\n  默认仅预览待修复项；加 --apply 后执行修复\n  --help / -h：只显示帮助\n',
  },
  'install-wrapper':{
    valueFlags:['--file','--shell'],
    usage:'用法：agybridge install-wrapper --file <profile> [--shell powershell|bash|zsh]\n  在 shell profile 中安装 agybridge codex 包装函数\n  --help / -h：只显示帮助\n',
  },
  'install-alias':{
    valueFlags:['--file','--shell'],
    usage:'用法：agybridge install-alias --file <profile> [--shell powershell|bash|zsh]\n  install-wrapper 的兼容别名，在 shell profile 中安装包装函数\n  --help / -h：只显示帮助\n',
  },
  'remove-wrapper':{
    valueFlags:['--file'],
    usage:'用法：agybridge remove-wrapper --file <profile>\n  从 shell profile 中移除 agybridge 包装函数\n  --help / -h：只显示帮助\n',
  },
};

export const CONFIG_USAGE='用法：agybridge config list\n  agybridge config get <键名>\n  agybridge config set <键名> <值>\n  agybridge config unset <键名>\n  数值和命令数组使用 JSON，字符串可直接传入；自动保存写 config.managed.toml，手写 config.toml 优先\n  --help / -h：只显示帮助\n';

export function guardCommandArgs(command:string|undefined,args:readonly string[]):{help?:string}{
  if(!command)return{};
  if(command==='config'){
    const first=args[0];
    if(first==='--help'||first==='-h'||args.length===2&&['list','get','set','unset'].includes(first??'')&&(args[1]==='--help'||args[1]==='-h'))
      return{help:CONFIG_USAGE};
    return{};
  }
  if(command==='routing'){
    const spec=COMMAND_HELP_SPECS.routing!;
    if(args.length===0)return{};
    const valueFlags=new Set(spec.valueFlags??[]);
    for(let i=0;i<args.length;i++){
      const arg=args[i]!;
      if(arg==='--help'||arg==='-h')return{help:spec.usage};
      if(valueFlags.has(arg)&&args[i+1]!==undefined)i++;
    }
    return{};
  }
  const spec=COMMAND_HELP_SPECS[command];
  if(!spec)return{};
  const valueFlags=new Set(spec.valueFlags??[]);
  for(let i=0;i<args.length;i++){
    const arg=args[i]!;
    if(arg==='--help'||arg==='-h')return{help:spec.usage};
    if(valueFlags.has(arg)){
      if(args[i+1]!==undefined)i++;
    }
  }
  if(spec.allowFlags){
    const allowed=new Set(spec.allowFlags);
    for(const arg of args){
      if(!allowed.has(arg))throw new BridgeError('invalid_arguments',`无法识别的参数：${arg}。\n${spec.usage}`);
    }
  }
  return{};
}
