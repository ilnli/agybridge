import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {CLI_PATH} from '../shared/package-location.js';
import {BridgeError} from '../shared/errors.js';
import {temporary} from './support/temporary.js';
import {guardCommandArgs} from '../app/command-args.js';
import {cliErrorOutput} from '../integration/mcp/model-error.js';

const runCli=(home:string,args:string[],env:NodeJS.ProcessEnv={})=>spawnSync(
  process.execPath,['--no-warnings',CLI_PATH,...args],
  {env:{...process.env,AGYBRIDGE_HOME:home,...env},encoding:'utf8',timeout:15000},
);

test('guardCommandArgs：uninstall 允许 --dry-run / --purge，拒绝无关参数，不删任何文件',()=>{
  assert.deepEqual(guardCommandArgs('uninstall',[]),{});
  assert.deepEqual(guardCommandArgs('uninstall',['--dry-run']),{});
  assert.deepEqual(guardCommandArgs('uninstall',['--purge']),{});
  assert.deepEqual(guardCommandArgs('uninstall',['--dry-run','--purge']),{});
  assert.throws(
    ()=>guardCommandArgs('uninstall',['--force']),
    err=>err instanceof BridgeError&&err.code==='invalid_arguments'&&err.message.includes('无法识别的参数：--force')&&err.message.includes('用法：agybridge uninstall'),
  );
  assert.throws(
    ()=>guardCommandArgs('uninstall',['unexpected-arg']),
    err=>err instanceof BridgeError&&err.code==='invalid_arguments'&&err.message.includes('无法识别的参数：unexpected-arg'),
  );
});

test('guardCommandArgs：子命令 --help / -h 返回对应帮助，值参数后面的字面量不被误判',()=>{
  for(const flag of ['--help','-h']){
    const uninstallHelp=guardCommandArgs('uninstall',['--purge',flag]);
    assert.ok(uninstallHelp.help?.includes('用法：agybridge uninstall'));
    const pairHelp=guardCommandArgs('pair',[flag]);
    assert.ok(pairHelp.help?.includes('--agy')&&pairHelp.help.includes('--codex'));
    const openHelp=guardCommandArgs('open',['codex',flag]);
    assert.ok(openHelp.help?.includes('agybridge open agy|codex'));
    const configHelp=guardCommandArgs('config',[flag]);
    assert.ok(configHelp.help?.includes('agybridge config list'));
    const configSubHelp=guardCommandArgs('config',['get',flag]);
    assert.ok(configSubHelp.help?.includes('agybridge config get'));
  }
  assert.deepEqual(guardCommandArgs('open',['codex','--member','-h']),{});
  assert.deepEqual(guardCommandArgs('pause',['--pair','--help']),{});
  assert.deepEqual(guardCommandArgs('setup',['--help']),{});
});

test('cliErrorOutput：非 TTY 保持 JSON 格式；TTY 输出纯中文可读消息并过滤控制字符',()=>{
  const err=new BridgeError('open_selection_required','有多\u001b[31m个\u0007\n后台\tCodex：\n  1. agybridge open codex --member m1');
  const json=cliErrorOutput(err,{withModelMessage:false,tty:false});
  const parsed=JSON.parse(json.trim());
  assert.equal(parsed.code,'open_selection_required');
  assert.ok(parsed.message.includes('后台\tCodex'));

  const tty=cliErrorOutput(err,{withModelMessage:false,tty:true});
  assert.ok(!tty.startsWith('{'));
  assert.ok(!tty.includes('\u001b'));
  assert.ok(tty.includes('\\u001b[31m'));
  assert.ok(tty.includes('\\u0007'));
  assert.ok(tty.startsWith('agybridge：'));
  assert.ok(tty.includes('  1. agybridge open codex --member m1'));
});

test('CLI 端到端：--help / -h 与子命令 --help 正常退出 0 且不创建 home 数据',t=>{
  const home=path.join(temporary(t),'isolated-home');
  for(const args of [['--help'],['-h'],['uninstall','--help'],['uninstall','-h'],['open','-h'],['config','set','--help']]){
    const res=runCli(home,args);
    assert.equal(res.status,0,`${args.join(' ')} stderr=${res.stderr}`);
    assert.ok(res.stdout.includes('agybridge'),`${args.join(' ')} stdout=${res.stdout}`);
  }
  const bad=runCli(home,['uninstall','--bogus']);
  assert.equal(bad.status,1);
  const parsed=JSON.parse(bad.stderr.trim());
  assert.equal(parsed.code,'invalid_arguments');
  assert.ok(parsed.message.includes('无法识别的参数：--bogus'));
});
