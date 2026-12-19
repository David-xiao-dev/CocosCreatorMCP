import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { startBridge } from '../extension/bridge.cjs';

async function until(check, timeout=6000) {
  const deadline=Date.now()+timeout;
  while (!check()) {
    if (Date.now()>deadline) assert.fail('Lifecycle condition timed out');
    await delay(100);
  }
}
async function fixture(t) {
  const project=await fs.mkdtemp(path.join(os.tmpdir(),'creator-lifetime-'));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  return {project,version:'3.8.8',dispatch:async()=>{}};
}

test('STDIO survives bridge reload, then exits with stdin still open and no heartbeat log noise',async t=>{
  const options=await fixture(t);
  let bridge=await startBridge(options);
  t.after(()=>bridge.close());
  await assert.rejects(startBridge(options),/already running/);
  const proc=spawn(process.execPath,['src/server.mjs','--project',options.project],{windowsHide:true});
  t.after(()=>{ if(proc.exitCode===null) proc.kill(); });
  await until(()=>bridge.stdioPids().includes(proc.pid));
  assert.equal(bridge.dashboard().traffic.requests,0);
  await bridge.close();
  await delay(2300);
  bridge=await startBridge(options);
  await until(()=>bridge.stdioPids().includes(proc.pid));
  await bridge.close();
  await until(()=>proc.exitCode!==null,15000);
  assert.equal(proc.exitCode,0);
});

test('replaces broken descriptors, leaves newer connection intact on close',async t=>{
  const options=await fixture(t);
  const file=path.join(options.project,'temp','cocos-mcp','connection.json');
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,'{');
  const bridge=await startBridge(options);
  await fs.writeFile(file,'{"token":"other"}');
  await bridge.close();
  assert.equal(await fs.readFile(file,'utf8'),'{"token":"other"}');
});

test('HTTP child exits after abrupt parent death and frees port',async t=>{
  const {project}=await fixture(t);
  const parent=spawn(process.execPath,['--input-type=commonjs','-e',`
    const project=process.argv[1];
    const host=require('./extension/service.cjs').service(project,{ready:true,config:{mcpServers:{
      cocos_creator:{command:process.execPath,args:[require('path').resolve('src/server.mjs'),'--project',project]}
    }}});
    host.load().then(()=>process.send({pid:host.status().pid,port:host.status().port}));
  `,project],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
  t.after(()=>{if(parent.exitCode===null && !parent.signalCode) parent.kill();});
  const [{pid,port}]=await once(parent,'message',{signal:AbortSignal.timeout(10000)});
  assert.ok(pid);
  parent.kill('SIGKILL');
  await until(()=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}});
  const probe=net.createServer().listen(port,'127.0.0.1');
  await once(probe,'listening');
  probe.close();
});
