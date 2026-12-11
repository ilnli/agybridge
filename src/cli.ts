#!/usr/bin/env node
import './sqlite-warning.js';
import {VERSION} from './version.js';
import {HELP_TEXT} from './app/help.js';

async function main():Promise<void>{
  const [command,...args]=process.argv.slice(2);
  if(!command||command==='--help'||command==='-h'||command==='help'){process.stdout.write(HELP_TEXT);return;}
  if(command==='--version'||command==='-V'){process.stdout.write(`agybridge ${VERSION}\n`);return;}
  const {dispatchCommand}=await import('./app/dispatch.js');
  await dispatchCommand(command,args);
}

const MACHINE_COMMANDS=new Set(['mcp','hook','agy-hook','service','service-launch','service-resume-upgrade']);

main().catch(async error=>{
  const {cliErrorOutput}=await import('./integration/mcp/model-error.js');
  const command=process.argv[2];
  const tty=Boolean(process.stderr.isTTY)&&!MACHINE_COMMANDS.has(command??'')&&!process.argv.includes('--json');
  process.stderr.write(cliErrorOutput(error,{withModelMessage:false,tty}));
  process.exitCode=1;
});
