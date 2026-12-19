import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { catalog } from '../scripts/generate-catalog.mjs';

const compare = { id:'check', op:'ui.compare', params:{windowId:1,baselineId:'b125ef12-85fd-4460-957a-c21d2e0a1a39',maxRatio:0.01} };
const save = { id:'save', op:'scene.save' };
test('failed checks stop before saving regardless of output projection', async () => {
  for (const view of [{output:'summary'},{output:'full'},{output:'none'},{fields:['/total']}]) {
    const calls=[];
    const response=await execute([{...compare,...view},save],{catalog,dispatch:async op=>{
      calls.push(op);
      return {passed:false,ratio:0.6,total:100};
    }});
    assert.deepEqual(calls,['ui.compare']);
    assert.equal(response.ok,false);
    assert.equal(response.completed,0);
    assert.equal(response.failed.code,'ASSERTION_FAILED');
    assert.equal(response.failed.id,'check');
    assert.deepEqual(response.skipped,['save']);
    assert.equal(response.failed.evidence.ratio,0.6);
    assert.equal(response.failed.evidence.maxRatio,0.01);
  }
});

test('passing and report-only checks continue, invalid policies reject before edits',async()=>{
  for(const passed of [true,false]){
    const response=await execute([{...compare,onCheckFailure:'report'},save],{catalog,dispatch:async op=>op==='ui.compare'?{passed,ratio:passed?0:0.6}:{dirty:false}});
    assert.equal(response.completed,2);
    assert.equal(response.failedChecks?.length??0,passed?0:1);
  }
  for(const invalid of [{...save,onCheckFailure:'report'},{...compare,onCheckFailure:'skip'}]){
    let writes=0;
    await assert.rejects(execute([{...save,id:'first'},invalid],{catalog,dispatch:()=>writes++}),/onCheckFailure/);
    assert.equal(writes,0);
  }
});
const { execute, preflight, assertScalar } = createRequire(import.meta.url)('../extension/workflow.cjs');

test('strict scalar assertions resolve false, null and inclusive bounds without evaluating expressions', async () => {
  for (const [actual, operator, expected, pass] of [
    [false,'equals',false,true],[null,'equals',null,true],[null,'lte',1,false],
    ['1','equals',1,false],['1','gte',1,false],[2,'lte',2,true],[0,'gte',0,true],
    [2,'lte',1,false],[1,'gte',2,false],['1+1','equals',2,false],
  ]) {
    const response = await execute([
      {id:'read',op:'scene.tree',output:'none'},
      {id:'check',op:'workflow.assert',params:{actual:{$ref:'read#/value'},operator,expected}}, save
    ],{catalog,dispatch:(op,p)=>op==='workflow.assert'?assertScalar(p):{value:actual}});
    assert.equal(response.ok,pass);
    if (!pass) {
      assert.deepEqual(response.failed.evidence,{actual,operator,expected});
      assert.deepEqual(response.skipped,['save']);
    }
  }
  const check={id:'check',op:'workflow.assert',params:{actual:{$ref:'read#/missing'},operator:'equals',expected:null}};
  const missing=await execute([{id:'read',op:'scene.tree'},check,save],{catalog,dispatch:()=>({})});
  assert.match(missing.failed.error,/path not found/);
  assert.throws(()=>preflight([{...check,params:{actual:2,operator:'eval',expected:'1+1'}}],catalog));
});

test('adaptation failures carry sizes and report cannot suppress exceptions',async()=>{
  const size={width:600,height:400};
  const step={id:'view',op:'ui.adaptationTest',params:{windowId:1,nodes:['Target'],sizes:[size]}};
  const response=await execute([step,save],{catalog,dispatch:()=>({passed:false,results:[{size,passed:false}]})});
  assert.deepEqual(response.failed.evidence.failedSizes,[size]);
  for(const dispatch of [()=>{throw Error('preview closed')},()=>({})]){
    const r=await execute([{...step,onCheckFailure:'report'},save],{catalog,dispatch});
    assert.equal(r.ok,false);
    assert.deepEqual(r.skipped,['save']);
  }
});

test('resume preserves hidden refs and never replays the preceding creation',async()=>{
  const steps=[{id:'make',op:'node.create',params:{name:'root'},output:'none'},compare,
    {id:'read',op:'node.inspect',params:{uuid:{$ref:'make#'}}}];
  let prior, created=0;
  const dispatch=(op,p)=>{
    if(op==='node.create'){created++;return 'uuid'}
    if(op==='ui.compare')return {passed:!!prior,ratio:prior?0:1};
    return {uuid:p.uuid,active:false};
  };
  const first=await execute(steps,{catalog,dispatch,checkpoint:(_,results)=>{prior=results;return 'checkpoint'}});
  assert.equal(first.resumeId,'checkpoint');
  const next=await execute(steps,{catalog,dispatch,prior});
  assert.equal(next.ok,true);
  assert.equal(created,1);
  assert.deepEqual(next.steps[1].result,{uuid:'uuid',active:false});
});

test('generated catalog agrees with source schemas', async () => {
  assert.deepEqual(JSON.parse(await fs.readFile(new URL('../extension/operations.json', import.meta.url), 'utf8')), catalog);
});
test('all constant errors and forward references are rejected before any edit', async () => {
  let calls = 0;
  for (const bad of [
    { id: 'bad', op: 'node.create', params: { name: 7 } },
    { id: 'bad', op: 'node.create', params: { name: 'X', typo: true } },
    { id: 'bad', op: 'node.create', params: { name: 'X', parent: { $ref: 'later#' } } },
    { id: 'bad', op: 'property.set', params: { uuid: 'u', path: 'name', dump: { value: { $ref: 'later#' } } } },
    { id: 'bad', op: 'not.real', params: {} },
  ]) await assert.rejects(execute([{ id: 'create', op: 'node.create', params: { name: 'A' } }, bad], { catalog, dispatch: () => calls++ }));
  assert.equal(calls, 0);
});
test('batch refs use full results despite omitted output, and defaults are applied', async () => {
  const calls = [];
  const result = await execute([
    { id: 'create', op: 'node.create', params: { name: 'A' }, output: 'none' },
    { id: 'inspect', op: 'node.inspect', params: { uuid: { $ref: 'create#' } }, output: 'none' },
    { id: 'set', op: 'property.set', params: { uuid: { $ref: 'inspect#/uuid/value' }, path: 'name', dump: { type: 'String', value: 'B' } } },
  ], { catalog, dispatch: async (op, p) => { calls.push({ op, p }); return op === 'node.create' ? 'abc' : op === 'node.inspect' ? { uuid: { value: 'abc' } } : { applied: true }; } });
  assert.equal(result.ok, true);
  assert.equal(calls[0].p.nameIncrease, false);
  assert.equal(calls[1].p.kind, 'node');
  assert.equal(calls[2].p.uuid, 'abc');
  assert.equal(result.steps[0].result, undefined);
});
test('failure stops later writes and exposes completed/failed/skipped without claiming rollback', async () => {
  const calls = [];
  const steps = ['one', 'two', 'three'].map(id => ({ id, op: 'node.create', params: { name: id } }));
  const result = await execute(steps, { catalog, dispatch: async (op, p) => { calls.push(p.name); if (p.name === 'two') throw new Error('native failed'); return p.name; } });
  assert.equal(result.atomic, false);
  assert.equal(result.completed, 1);
  assert.equal(result.failed.id, 'two');
  assert.deepEqual(result.skipped, ['three']);
  assert.deepEqual(calls, ['one', 'two']);
});
test('dry-run does not dispatch, disabled operations reject the entire plan, and UI recursive schema is checked', async () => {
  let calls = 0;
  const steps = [{ id: 'a', op: 'node.create', params: { name: 'A' } }];
  assert.equal((await execute(steps, { catalog, dryRun: true, dispatch: () => calls++ })).dryRun, true);
  await assert.rejects(execute(steps, { catalog, dispatch: () => calls++, check: () => { throw new Error('paused'); } }), /paused/);
  assert.equal(calls, 0);
  assert.throws(() => preflight([{ id: 'ui', op: 'ui.build', params: { tree: { name: 'A', children: [{ name: 3 }] } } }], catalog), /expected string/);
});
test('bad result projections never report an applied edit as unexecuted', async () => {
  const result = await execute([{ id: 'create', op: 'node.create', params: { name: 'A' }, fields: ['/not-found'] }], { catalog, dispatch: async () => 'created-id' });
  assert.equal(result.ok, true);
  assert.equal(result.steps[0].result, 'created-id');
  assert.match(result.steps[0].outputWarning, /Operation completed/);
});
