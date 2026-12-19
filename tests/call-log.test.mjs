import test from 'node:test';
import assert from 'node:assert/strict';
import {createLog} from '../extension/call-log.cjs';
import {execute} from '../extension/workflow.cjs';
import {catalog} from '../scripts/generate-catalog.mjs';

test('logs distinguish report, stop, pending builds, and ordinary false values',()=>{
  const log=createLog();
  log.record('node.inspect',{},false);
  log.record('editor.script',{},{ok:false,passed:false});
  log.record('build.status',{},{state:'processing'});
  log.record('ui.compare',{},{passed:false});
  log.record('ui.compare',{},{passed:false},Object.assign(Error(),{code:'ASSERTION_FAILED'}));
  const {rows}=log.read();
  assert.deepEqual(rows.map(row=>row.failed),[false,false,false,false,true]);
  assert.match(rows[2].text,/未完成/);
  assert.equal(rows[3].warning,true);
  assert.match(rows[4].text,/验收未通过/);
});

test('log bounds rows, hides code, input, errors and script results',()=>{
  const log=createLog();
  log.record('editor.script',{code:'secret'},'secret');
  log.record('editor.input',{text:'secret'},null,Error('secret'));
  log.record('node.create',{name:'multi\nline'+'x'.repeat(500)},'id');
  const page=log.read();
  assert.equal(page.rows.length,3);
  for(const row of page.rows) {
    assert.doesNotMatch(row.text,/secret|\n/);
    assert.ok(row.text.length<=64);
  }
  for(let i=0;i<302;i++) log.record('status',{},{});
  assert.equal(log.read().rows.length,300);
  log.clear();
  assert.equal(log.read().rows.length,0);
  log.record('scene.save',{},{});
  assert.equal(log.read(305,page.session).rows.length,1);
});
test('batch logs resolved targets, preview and failure, omits skipped commands',async()=>{
  const log=createLog();
  await execute([
    {id:'create',op:'node.create',params:{name:'Panel'}},
    {id:'layout',op:'ui.layout',params:{node:{$ref:'create#'},action:'ensure',component:'widget',dryRun:true}},
    {id:'bad',op:'node.resolve',params:{target:'missing'}},
    {id:'skip',op:'scene.save'}
  ],{catalog,record:log.record,dispatch:async(op)=>{
    if(op==='node.create')return 'node-id';
    if(op==='node.resolve')throw Error('Node not found');
    return {dryRun:true};
  }});
  const {rows}=log.read();
  assert.equal(rows.length,3);
  assert.match(rows[0].text,/Panel.*成功/);
  assert.match(rows[1].text,/node-id.*预检通过/);
  assert.match(rows[2].text,/missing.*失败/);
  assert.equal(rows[2].failed,true);
});
