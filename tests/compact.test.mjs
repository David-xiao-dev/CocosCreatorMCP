import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { catalog } from '../scripts/generate-catalog.mjs';
const { startBridge } = createRequire(import.meta.url)('../extension/bridge.cjs');
const { execute } = createRequire(import.meta.url)('../extension/workflow.cjs');
test('compact MCP has four discoverable tools, validates readonly access, executes batch refs and returns images', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'cocos-compact-'));
  let calls = 0;
  const dispatch = async (op, params, capture) => {
    if (op === 'workflow.execute') return execute(params.steps, { catalog, dispatch, capture, dryRun: params.dryRun });
    calls++;
    if (op === 'node.create') return 'node-1';
    if (op === 'ui.compare') return {passed:false,ratio:0.7};
    if (op === 'editor.screenshot') return { mimeType: 'image/png', data: 'aGVsbG8=' };
    return { uuid: params.uuid };
  };
  const bridge = await startBridge({ project, version: '3.8.8', dispatch });
  const client = new Client({ name: 'compact-check', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url)), '--project', project], stderr: 'pipe' });
  t.after(async () => { await client.close(); await bridge.close(); await fs.rm(project, { recursive: true, force: true }); });
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, 4);
  const call = (name, args) => client.callTool({ name, arguments: args });
  const schema = JSON.parse((await call('cocos_catalog', { op: 'node.create' })).content[0].text);
  assert.equal(schema.inputSchema.properties.name.type, 'string');
  const schemas = JSON.parse((await call('cocos_catalog', { ops: ['animation.create','spine.configure','build.start'] })).content[0].text);
  assert.equal(schemas.operations.length,3);
  const short=await call('cocos_catalog',{ops:['runtime.waitFor','runtime.properties'],brief:true});
  assert.match(JSON.parse(short.content[0].text).operations[0].params,/checks\?/);
  const names=await call('cocos_catalog',{domain:'runtime',brief:true});
  assert.ok(JSON.parse(names.content[0].text).operations.includes('runtime.properties'));
  assert.equal((await call('cocos_catalog', { ops: ['build.start','invented.op'] })).isError,true);
  assert.equal((await call('cocos_catalog', { op:'build.start', ops:['build.start'] })).isError,true);
  assert.equal((await call('cocos_observe', { op: 'node.create', params: { name: 'A' } })).isError, true);
  assert.equal(calls, 0);
  const batch = await call('cocos_execute', { steps: [
    { id: 'new', op: 'node.create', params: { name: 'A' }, output: 'none' },
    { id: 'check', op: 'node.inspect', params: { uuid: { $ref: 'new#' } }, fields: ['/uuid'] },
  ] });
  const result = JSON.parse(batch.content[0].text).result;
  assert.equal(result.ok, true);
  assert.equal(result.steps[1].result['/uuid'], 'node-1');
  const requestId=JSON.parse(batch.content[0].text).requestId;
  const recovered=await call('cocos_observe',{op:'operation.result',params:{requestId},detail:'full'});
  assert.equal(JSON.parse(recovered.content[0].text).result.result.steps[0].result,'node-1');
  const lean=await call('cocos_execute',{reply:'last',steps:[
    {id:'n',op:'node.create',params:{name:'Lean'}},
    {id:'i',op:'node.inspect',params:{uuid:{$ref:'n#'}}}
  ]});
  const receipt=JSON.parse(lean.content[0].text);
  assert.equal(receipt.result.completed,2);
  assert.equal(receipt.result.steps.length,1);
  assert.equal(receipt.result.steps[0].result.uuid,'node-1');
  const replay=await call('cocos_observe',{op:'operation.result',params:{requestId:receipt.requestId},detail:'full'});
  assert.deepEqual(JSON.parse(replay.content[0].text).result.result.steps,[{id:'n',op:'node.create',result:'node-1'}]);
  const check={op:'ui.compare',params:{windowId:1,baselineId:'b125ef12-85fd-4460-957a-c21d2e0a1a39'}};
  const diagnostic=await call('cocos_observe',check);
  assert.ok(!diagnostic.isError);
  assert.equal(JSON.parse(diagnostic.content[0].text).result.passed,false);
  assert.equal((await call('cocos_execute',{steps:[{id:'check',...check}]})).isError,true);
  const report=await call('cocos_execute',{steps:[{id:'check',...check,onCheckFailure:'report'}]});
  assert.ok(!report.isError);
  assert.equal(JSON.parse(report.content[0].text).result.failedChecks.length,1);
  const screenshot = await call('cocos_observe', { op: 'editor.screenshot', params: { windowId: 1 } });
  assert.equal(screenshot.content[1].type, 'image');
});
