import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { BridgeClient } from '../src/client.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { service } from '../extension/service.cjs';
const require = createRequire(import.meta.url);
test('panel settings enforce pause and advanced access on direct and batched RPC, while read operations remain usable', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'cocos-controls-'));
  const previous = globalThis.Editor;
  const calls = [];
  let selected = ['old-node'];
  globalThis.Editor = {
    Project: { path: project }, App: { version: '3.8.8' },
    Message: { request: async (...args) => {
      calls.push(args);
      if (args[1] === 'query-asset-info' && args[2]==='code-id') return {url:'db://assets/Game.ts'};
      if (args[1] === 'query-assets') return [{url:'db://assets/Game.ts'}];
      if (args[0] === 'scene' && args[1] === 'query-node-tree') return { uuid: 'scene', children: [{ uuid: 'canvas' }] };
      if (args[1] === 'query-component') return {value:{node:{value:{uuid:'canvas'}}}};
      if (args[1] === 'remove-component' || args[1] === 'remove-node') return false;
      if (args[0] === 'scene' && args[1] === 'execute-scene-script') return { canvas: 'canvas', missing: [], canvases: [{ uuid: 'canvas', active: true, camera: { active: true, visibility: 1 << 25 } }] };
      return { uuid: 'stub' };
    } },
    Logger: { query: () => [] },
    Selection: { clear: () => { selected = []; }, select: (type, uuids) => { selected.push(...uuids); }, getSelected: () => [...selected] },
  };
  const filename = require.resolve('../extension/main.js'); delete require.cache[filename];
  const extension = require(filename);
  await extension.load();
  t.after(async () => { await extension.unload(); globalThis.Editor = previous; delete require.cache[filename]; await fs.rm(project, { recursive: true, force: true }); });
  const client = new BridgeClient(project);
  extension.methods.setSettings({ paused: true });
  await assert.rejects(client.call('node.create', { name: 'NO_EDIT' }), /paused/);
  await assert.rejects(client.call('workflow.execute', { steps: [{ id: 'no', op: 'node.create', params: { name: 'NO_EDIT' } }] }), /paused/);
  assert.equal((await client.call('status')).result.controls.paused, true);
  assert.equal((await client.call('editor.logs')).result.total, 0);
  assert.equal(calls.length, 0);
  await assert.rejects(extension.methods.prefabAction('prefab.create', { node: 'node', url: 'db://assets/Test.prefab' }), /paused/);
  await assert.rejects(extension.methods.prefabAction('editor.script', {}), /Unsupported/);
  await assert.rejects(extension.methods.workflowAction('build.start', { scenes:['db://assets/Main.scene'] }), /paused/);
  await assert.rejects(extension.methods.workflowAction('text.configure', { node:'node',fontSize:30 }), /paused/);
  await assert.rejects(extension.methods.workflowAction('editor.script', {}), /Unsupported/);
  assert.equal(calls.length, 0, 'panel prefab writes use the same queue/controls');
  extension.methods.setSettings({ paused: false, allowScripts: false });
  for (const op of ['editor.script', 'editor.request']) await assert.rejects(client.call(op, {}), /disabled/);
  await assert.rejects(client.call('workflow.execute', { steps: [
    { id: 'first', op: 'node.create', params: { name: 'NO_EDIT' } },
    { id: 'blocked', op: 'editor.script', params: { context: 'main', code: 'return 1;' } },
  ] }), /disabled/);
  assert.equal(calls.length, 0, 'permission precheck must reject before the first edit');
  await assert.rejects(client.call('component.patch', { node: 'node', component: 'cc.Label', properties: {}, dryRun: 'invalid' }), /expected boolean/);
  assert.equal(calls.length, 0, 'direct bridge requests validate schemas before reaching editor APIs');
  await assert.rejects(client.call('node.remove',{uuids:['canvas']}),/rejected/);
  await assert.rejects(client.call('node.duplicate',{uuids:['canvas']}),/unverified/);
  await assert.rejects(client.call('node.reparent',{uuids:['canvas'],parent:'scene'}),/unverified/);
  await assert.rejects(client.call('node.reparent',{uuids:['canvas'],parent:'canvas'}),/cycle/);
  await assert.rejects(client.call('component.remove',{uuid:'comp'}),/rejected/);
  assert.equal((await extension.methods.workflowAction('ui.layout',{node:'canvas',action:'inspect',component:'mask'})).present,false);
  const {requestId}=await client.call('editor.logs');
  const batch=await client.call('workflow.execute',{steps:[
    {id:'status',op:'status'},{id:'event',op:'events'},{id:'op',op:'operation.status',params:{requestId}},
    {id:'failed',op:'node.resolve',params:{target:'unknown'}},
    {id:'after',op:'operation.status',params:{requestId:{$ref:'op#/requestId'}}},
  ]});
  assert.equal(batch.result.completed,3);
  const resume={resumeId:batch.result.resumeId,failedId:'failed',params:{target:'canvas'},dryRun:false};
  const resumed=await client.call('workflow.resume',resume);
  assert.equal(resumed.result.skippedCompleted,3);
  assert.equal(resumed.result.steps[1].result.requestId,requestId);
  await assert.rejects(client.call('workflow.resume',resume),/checkpoint/);
  const saved = JSON.parse(await fs.readFile(path.join(project, 'local/cocos-mcp/settings.json'), 'utf8'));
  assert.equal(saved.allowScripts, false);
  assert.deepEqual((await extension.methods.workflowAction('selection', { uuids:['new-node'] })).uuids, ['new-node'], 'setting selection must replace rather than append');
  assert.deepEqual((await extension.methods.workflowAction('selection', { uuids:[] })).uuids, [], 'empty selection clears the native selection');
  extension.methods.setSettings({ allowScripts: true });
  assert.equal((await client.call('status')).result.controls.sceneFirst,true);
  await assert.rejects(client.call('editor.script',{}),/所见即所得/);
  await assert.rejects(client.call('workflow.execute',{steps:[
    {id:'a',op:'node.create',params:{name:'NO_EDIT'}},
    {id:'b',op:'asset.write',params:{url:'db://assets/UI.ts',mode:'create',content:'new Node()'}}
  ]}),/所见即所得/);
  const write={id:'write',op:'asset.write',params:{url:'db://assets/Game.ts',content:'example.ts'}};
  const planOnly=async step=>(await client.call('workflow.execute',{steps:[step],dryRun:true})).result;
  assert.equal((await planOnly({...write,params:{...write.params,url:'db://assets/notes.txt'}})).ok,true);
  await assert.rejects(planOnly({id:'move',op:'asset.migrate',params:{moves:[
    {asset:'code-id',url:'db://assets/notes.txt',expectedRevision:'a'.repeat(64)}
  ]}}),/业务脚本/);
  const fromRef=await client.call('workflow.execute',{steps:[
    {id:'query',op:'asset.query',params:{}},
    {...write,params:{...write.params,url:{$ref:'query#/assets/0/url'}}},
  ]});
  assert.match(fromRef.result.failed.error,/业务脚本/);
  const retry={resumeId:fromRef.result.resumeId,failedId:'write'};
  await assert.rejects(client.call('workflow.resume',retry),/业务脚本/);
  await assert.rejects(planOnly({id:'retry',op:'workflow.resume',params:retry}),/业务脚本/);
  const folder=path.join(project,'textures');
  await fs.mkdir(folder);
  const importFolder={id:'import',op:'asset.import',params:{source:folder,url:'db://assets/textures'}};
  assert.equal((await planOnly(importFolder)).ok,true);
  await fs.writeFile(path.join(folder,'Game.ts'),'');
  await assert.rejects(planOnly(importFolder),/业务脚本/);
  extension.methods.setSettings({allowBusinessScripts:true,allowScripts:false});
  assert.equal((await client.call('workflow.resume',retry)).result.dryRun,true);
  assert.equal((await planOnly(write)).ok,true);
  await assert.rejects(planOnly({...write,params:{...write.params,url:'db://assets/Main.scene'}}),/专用操作/);
  await assert.rejects(client.call('editor.request',{}),/disabled/);
  assert.ok(!calls.some(args=>['create-asset','save-asset'].includes(args[1])));
  extension.methods.setSettings({sceneFirst:false,allowScripts:true});
  const plan = await client.call('editor.request', { package: 'cocos-creator-mcp', message: 'run-template', args: ['menu', true] }, { timeout: 1000 });
  assert.equal(plan.result.result.steps[0].result.dryRun, true, 'MCP invoking the panel method must not queue a request behind itself');
  await assert.rejects(client.call('editor.request', { package: 'cocos-creator-mcp', message: 'prefab-action', args: ['editor.script', {}] }), /Unsupported/);
  await assert.rejects(client.call('editor.request', { package: 'cocos-creator-mcp', message: 'workflow-action', args: ['editor.script', {}] }), /Unsupported/);
});

test('HTTP and STDIO both follow live panel settings, previews never edit',async t=>{
  const project=await fs.mkdtemp(path.join(os.tmpdir(),'cocos-permissions-'));
  const previous=globalThis.Editor;
  let edits=0;
  globalThis.Editor={Project:{path:project},App:{version:'3.8.8'},Message:{request:()=>{edits++}}};
  const filename=require.resolve('../extension/main.js');
  delete require.cache[filename];
  const extension=require(filename);
  const setup={ready:true,config:{mcpServers:{cocos_creator:{command:process.execPath,args:[path.resolve('src/server.mjs'),'--project',project]}}}};
  const host=service(project,setup);
  const clients=[];
  t.after(async()=>{
    for(const client of clients)await client.close();
    await host.close();
    await extension.unload();
    globalThis.Editor=previous;
    delete require.cache[filename];
    await fs.rm(project,{recursive:true,force:true});
  });
  await extension.load();
  await host.load();
  for (const transport of [new StdioClientTransport({...setup.config.mcpServers.cocos_creator,stderr:'pipe'}),
    new StreamableHTTPClientTransport(new URL(host.status().url))]) {
    const client=new Client({name:'permissions',version:'1'});
    clients.push(client);
    await client.connect(transport);
  }
  const write={id:'w',op:'asset.write',params:{url:'db://assets/Game.ts',content:'test'}};
  const raw={id:'r',op:'editor.script',params:{context:'main',code:'return 1'}};
  for (const [settings,canWrite,canScript] of [
    [{sceneFirst:true},false,false],
    [{allowBusinessScripts:true},true,false],
    [{paused:true},false,false],
    [{paused:false,sceneFirst:false,allowScripts:false},true,false],
    [{allowScripts:true},true,true],
  ]) {
    extension.methods.setSettings(settings);
    for(const client of clients) for(const [step,allowed] of [[write,canWrite],[raw,canScript]]){
      const reply=await client.callTool({name:'cocos_execute',arguments:{steps:[step],dryRun:true}});
      assert.equal(!reply.isError,allowed,reply.content[0].text);
    }
  }
  assert.equal(edits,0);
});
