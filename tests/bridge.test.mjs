import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { BridgeClient } from '../src/client.mjs';
const { startBridge } = createRequire(import.meta.url)('../extension/bridge.cjs');
const { collect, createResults } = createRequire(import.meta.url)('../extension/operation-results.cjs');

async function setup(t, dispatch) {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'cocos-mcp-'));
  const bridge = await startBridge({ project, version: '3.8.8', dispatch });
  t.after(async () => { await bridge.close(); await fs.rm(project, { recursive: true, force: true }); });
  const descriptor = JSON.parse(await fs.readFile(path.join(project, 'temp/cocos-mcp/connection.json'), 'utf8'));
  return { bridge, project, descriptor, client: new BridgeClient(project) };
}

test('loopback RPC authenticates, rejects browser origins and cleans up its descriptor', async t => {
  const { descriptor, client } = await setup(t, async () => null);
  for (const headers of [{}, { Authorization: `Bearer ${descriptor.token}`, Origin: 'http://evil.example' }]) {
    const response = await fetch(descriptor.url, { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 401);
  }
  assert.equal((await client.call('status')).result.editorVersion, '3.8.8');
});

test('concurrent edits serialize, a failure does not poison the queue, and duplicate writes are rejected', async t => {
  const order = [];
  const { client, descriptor } = await setup(t, async (action, p) => {
    order.push(`start:${p.n}`);
    await new Promise(resolve => setTimeout(resolve, 20));
    order.push(`end:${p.n}`);
    if (p.fail) throw new Error('edit failed');
    return p.n;
  });
  const results = await Promise.allSettled([client.call('edit', { n: 1, fail: true }), client.call('edit', { n: 2 })]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].value.result, 2);
  // Concurrent HTTP connections can arrive in either order; edits must never overlap.
  assert.deepEqual([order[0], order[2]].sort(), ['start:1', 'start:2']);
  assert.equal(order[1], order[0].replace('start:', 'end:'));
  assert.equal(order[3], order[2].replace('start:', 'end:'));
  const requestId = randomUUID();
  const envelope = JSON.stringify({ requestId, action: 'edit', params: { n: 3 } });
  const options = { method: 'POST', headers: { Authorization: `Bearer ${descriptor.token}` }, body: envelope };
  assert.equal((await fetch(descriptor.url, options)).status, 200);
  assert.equal((await fetch(descriptor.url, options)).status, 409);
  assert.equal((await client.call('operation.status', { requestId })).result.state, 'completed');
  assert.deepEqual(order.slice(-2), ['start:3', 'end:3']);
});

test('timed-out edits remain observable while running and after completion', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { client } = await setup(t, async () => pending);
  let failure;
  try { await client.call('node.create', {}, { timeout: 200 }); } catch (error) { failure = error; }
  assert.ok(failure?.requestId);
  assert.match(failure.message, /do not blindly retry/);
  assert.equal((await client.call('operation.status', { requestId: failure.requestId })).result.state, 'running');
  const requestId = failure.requestId;
  assert.equal((await client.call('operation.result',{requestId})).result.state,'pending');
  finish('created-id');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await client.call('operation.status', { requestId: failure.requestId })).result.state, 'completed');
  assert.equal((await client.call('operation.status',{requestId})).result.resultAvailable,true);
  assert.equal((await client.call('operation.result',{requestId})).result.result,'created-id');
  await assert.rejects(client.call('node.create',{}, {requestId}),/Duplicate/);
});

test('interrupted response bodies and connection failures keep the original ID',async t=>{
  const {client}=await setup(t,()=>null);
  const requestId=randomUUID();
  for(const fetch of [
    async()=>{throw Error('offline')},
    async()=>({ok:true,json:async()=>{throw Error('truncated')}})
  ]) {
    const mock=t.mock.method(globalThis,'fetch',fetch);
    await assert.rejects(client.call('node.create',{}, {requestId}),err=>err.requestId===requestId && err.message.includes(requestId));
    mock.mock.restore();
  }
});

test('bounded recovery omits script output, screenshot, projections and arbitrary error messages',async t=>{
  const secret={ok:false,uuid:'private',url:'db://assets/private',data:'private',passed:false};
  const {client}=await setup(t,(op,p,capture)=>{
    if(op!=='workflow.execute')return secret;
    capture({op:'editor.script',id:'code'},secret);
    capture({op:'asset.write',id:'file'},{url:'db://assets/Test.ts',content:'private'});
    capture({op:'build.start',id:'build'},{runId:'run1',token:'private'});
    return {ok:false,completed:3,steps:[secret],failed:{id:'check',op:'workflow.assert',error:'private',code:'ASSERTION_FAILED'},resumeId:'resume-id'};
  });
  for(const op of ['editor.script','editor.request','editor.screenshot','node.inspect']){
    const {requestId}=await client.call(op);
    assert.equal((await client.call('operation.status',{requestId})).result.state,'completed');
    assert.equal((await client.call('operation.result',{requestId})).result.state,'unavailable');
  }
  const {requestId}=await client.call('workflow.execute');
  const q=(await client.call('operation.result',{requestId})).result;
  assert.equal(q.operationState,'failed');
  assert.doesNotMatch(JSON.stringify(q),/private/);
  assert.equal(q.result.resumeId,'resume-id');
  assert.equal(q.result.steps[1].result.runId,'run1');
});

test('results truncate at 64 KiB, evict by total size, history and time',()=>{
  let now=0;
  const cache=createResults(()=>now);
  const batch=collect();
  for(let i=0;i<100;i++)batch.capture({id:'write'+i,op:'asset.write'},{url:'db://assets/'+'a'.repeat(980)});
  const summary=batch.finish('workflow.execute',{ok:true,completed:100});
  assert.equal(summary.truncated,true);
  assert.ok(Buffer.byteLength(JSON.stringify(summary.result))<=65536);
  const records=Array.from({length:70},(_,i)=>({state:'completed',requestId:String(i)}));
  for(const record of records) cache.save(record,summary);
  assert.equal(cache.query(records[0]).reason,'evicted');
  assert.equal(records[0].resultAvailable,false);
  assert.equal(cache.query(records[69]).state,'truncated');
  cache.remove('68');
  assert.equal(cache.query(records[68]).state,'unavailable');
  now=300000;
  assert.equal(cache.query(records[69]).reason,'expired');
  assert.equal(records[69].resultAvailable,false);
});

test('non-JSON results fail cleanly and the next operation succeeds', async t => {
  const cyclic = {}; cyclic.self = cyclic;
  const { client } = await setup(t, async action => action === 'bad' ? cyclic : { ok: true });
  await assert.rejects(client.call('bad'), /circular/i);
  assert.deepEqual((await client.call('good')).result, { ok: true });
});
