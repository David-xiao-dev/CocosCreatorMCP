import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRecords } from '../extension/task-store.cjs';
import { createTasks } from '../extension/tasks.cjs';
import { execute, assertScalar } from '../extension/workflow.cjs';
import { catalog } from '../scripts/generate-catalog.mjs';
import { startBridge } from '../extension/bridge.cjs';
import { BridgeClient } from '../src/client.mjs';

const make = {id:'make',op:'node.create',params:{name:'Box'},output:'none'};
const gate = {id:'gate',op:'workflow.assert',params:{actual:0,expected:1,operator:'equals'}};
const plan=(steps,options={})=>({name:'Plan',dryRun:false,budgetMs:300000,maxRetries:2,steps,...options});
async function submit(tasks,p){
  const done=Promise.withResolvers();
  const {taskId}=await tasks.submit(p,async work=>done.resolve(await work()));
  await done.promise;
  return taskId;
}
test('named plans sort refs, validate unknowns and reject cycles before enqueue',async t=>{
  const {tasks}=setup(t,()=>assert.fail());
  const read={id:'read',op:'node.inspect',params:{uuid:{$ref:'make#'}}};
  const dry=steps=>tasks.submit(plan(steps,{dryRun:true}));
  assert.deepEqual((await dry([read,make])).plan.map(s=>s.id),['make','read']);
  for(const steps of [[make,make],[read],[{...make,dependsOn:['read']},read],[{...make,op:'unknown'}],[{...make,op:'workflow.submit'}]])await assert.rejects(dry(steps));
  assert.equal(tasks.history({}).total,0);
});
test('acceptance failure after a write retains the receipt and blocks replay',async t=>{
  const {tasks}=setup(t,()=>({uuid:'item',secret:'private-output'}));
  const taskId=await submit(tasks,plan([{...make,accept:{path:'/secret',equals:'private-expected'}}]));
  const r=tasks.report({taskId,details:true});
  assert.equal(r.state,'failed');
  assert.equal(r.verified,0);
  assert.doesNotMatch(JSON.stringify(r),/private-/);
  assert.equal((await tasks.resume({taskId,dryRun:true})).conflicts[0].kind,'writeAlreadyApplied');
});
test('pause waits for the receipt and resumes only the suffix after recreation',async t=>{
  let taskId;
  const {tasks,create}=setup(t,()=>{tasks.pause(taskId);return 'id';});
  const start=Promise.withResolvers();
  ({taskId}=await tasks.submit(plan([make,{...make,id:'end'}]),async work=>start.resolve(await work())));
  await start.promise;
  assert.equal(tasks.report({taskId}).state,'paused');
  const next=create();
  assert.equal((await next.resume({taskId,dryRun:false})).state,'completed');
  assert.deepEqual(next.report({taskId,details:true,offset:1,limit:1}).steps.map(s=>s.attempts),[1]);
});
test('repair review binds task, input and prior state, exhausted retries stop execution',async t=>{
  const {tasks}=setup(t,(op,p)=>assertScalar(p));
  const taskId=await submit(tasks,plan([gate],{maxRetries:1}));
  const p={taskId,dryRun:true,params:{...gate.params,actual:2}};
  const {review,changes}=await tasks.resume(p);
  assert.equal(changes[0].id,'gate');
  assert.equal((await tasks.resume({...p,dryRun:false,review,params:gate.params})).failed.code,'RESUME_BLOCKED');
  assert.equal((await tasks.resume({...p,dryRun:false,review})).state,'failed');
  assert.equal((await tasks.resume(p)).conflicts[0].kind,'retryBudget');
});
test('no improvement after two retries stops further review even with budget',async t=>{
  const {tasks}=setup(t,(op,p)=>assertScalar(p));
  const taskId=await submit(tasks,plan([gate],{maxRetries:5}));
  for(let i=0;i<2;i++){
    const {review}=await tasks.resume({taskId,dryRun:true});
    await tasks.resume({taskId,dryRun:false,review});
  }
  assert.equal((await tasks.resume({taskId,dryRun:true})).conflicts[0].kind,'noImprovement');
});
test('time budget and unload both stop at step boundaries',async t=>{
  let now=0;
  t.mock.method(Date,'now',()=>now);
  const {tasks}=setup(t,()=>{now+=200;return 'id'});
  const taskId=await submit(tasks,plan([make,gate],{budgetMs:100}));
  assert.equal(tasks.report({taskId}).failed.code,'BUDGET_EXCEEDED');
  tasks.stop();
  await assert.rejects(tasks.submit(plan([make])),/unloading/);
});
function setup(t, dispatch) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tasks-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=()=>root;
  const recovery={fingerprint:async()=>({uuid:'scene'}),compare:async()=>[]};
  const batch=({steps},options)=>execute(steps,{catalog,dispatch,...options});
  const create=()=>createTasks({project,catalog,batch,recovery,check:()=>{}});
  return {create,root,tasks:create(),records:createRecords(project,'tasks'),recovery};
}
test('cancelling during build submission preserves the native run and skips later steps',async t=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers(),done=Promise.withResolvers();
  const runId=randomUUID();
  const {tasks}=setup(t,async op=>{
    assert.equal(op,'build.start');
    started.resolve();
    await finish.promise;
    return {runId,platform:'web-mobile',state:'processing',accepted:true};
  });
  const build={id:'exportGame',op:'build.start',params:{scenes:['db://assets/Main.scene']}};
  const {taskId}=await tasks.submit(plan([build,make]),async work=>done.resolve(await work()));
  await started.promise;
  assert.equal(tasks.cancel(taskId).state,'cancelling');
  finish.resolve();
  await done.promise;
  const r=tasks.report({taskId,details:true});
  assert.equal(r.state,'cancelled');
  assert.equal(r.builds[0].state,'processing');
  assert.equal(r.builds[0].runId,runId);
  assert.equal(r.steps[1].attempts,0);
});
test('project identity prevents cross-project report and resume, even for copied receipts',async t=>{
  const first=setup(t,()=> 'created');
  const second=setup(t,()=>assert.fail());
  const taskId=await submit(first.tasks,plan([make]));
  assert.throws(()=>second.tasks.report({taskId}),/Unknown recovery/);
  const dir=path.join('local','cocos-mcp','tasks');
  fs.mkdirSync(path.join(second.root,dir),{recursive:true});
  fs.copyFileSync(path.join(first.root,dir,taskId+'.json'),path.join(second.root,dir,taskId+'.json'));
  await assert.rejects(second.tasks.resume({taskId,dryRun:false}),/project mismatch/);
});
test('new process distinguishes queued, started and received writes without replay',async t=>{
  let edits=0;
  const {create,tasks,records}=setup(t,()=>edits++);
  for(const state of ['pending','started','completed']){
    const taskId=tasks.enqueue({steps:[make]},randomUUID());
    const saved=records.read(taskId);
    saved.steps[0].state=state;
    saved.state='running';
    records.save(taskId,saved);
    const next=create();
    assert.equal(next.history({taskId}).state,({pending:'interrupted',started:'unknown',completed:'completed'})[state]);
    if(state!=='pending')assert.equal((await next.resume({taskId,dryRun:false})).ok,false);
  }
  assert.equal(edits,0);
});
test('restart resumes from known receipts, previews are repeatable and conflicts stop writes',async t=>{
  const calls=[];
  const {create,tasks,recovery}=setup(t,(op,p)=>{
    calls.push(op);
    if(op==='workflow.assert')return assertScalar(p);
    if(op==='node.create')return 'created-id';
    assert.equal(p.uuid,'created-id');
    return {uuid:p.uuid};
  });
  const p={steps:[make,gate,{id:'read',op:'node.inspect',params:{uuid:{$ref:'make#'}}}]};
  const taskId=tasks.enqueue(p,randomUUID());
  assert.equal((await tasks.runQueued({...p,taskId})).state,'failed');
  const next=create();
  const input={taskId,dryRun:true,params:{...gate.params,actual:1}};
  for(let i=0;i<2;i++)assert.equal((await next.resume(input)).canResume,true);
  recovery.compare=async()=>[{kind:'missing',id:'created-id'}];
  assert.equal((await next.resume({...input,dryRun:false})).failed.code,'RESUME_BLOCKED');
  recovery.compare=async()=>[];
  assert.equal((await next.resume({...input,dryRun:false})).state,'completed');
  assert.deepEqual(calls,['node.create','workflow.assert','workflow.assert','node.inspect']);
  assert.deepEqual(next.history({taskId}).steps.map(s=>s.attempts),[1,2,1]);
  assert.equal(next.cancel(taskId).state,'completed');
  assert.deepEqual(next.cleanup({taskId,dryRun:true}).selected,[taskId]);
  assert.deepEqual(next.cleanup({taskId,dryRun:false}).selected,[taskId]);
  assert.throws(()=>next.history({taskId}),/Unknown/);
});
test('cancel bypasses the queue and waits for the running native call',async t=>{
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  let edits=0;
  const {tasks,root}=setup(t,async()=>{edits++;started.resolve();await finish.promise;return 'id'});
  const dispatch=(op,p,capture)=>{
    if(op==='workflow.history')return tasks.history({offset:0,limit:10,...p});
    if(op==='workflow.cancel')return tasks.cancel(p.taskId);
    if(p.steps[0].op==='workflow.cancel')return execute(p.steps,{catalog,dispatch});
    return tasks.runQueued(p,capture);
  };
  const bridge=await startBridge({project:root,dispatch,enqueue:tasks.enqueue});
  try{
    const c=new BridgeClient(root);
    const run=()=>c.call('workflow.execute',{persistent:true,steps:[make,{...make,id:'next'}]});
    const a=run();
    await started.promise;
    const b=run();
    let rows;
    for(let i=0;i<20;i++){
      rows=(await c.call('workflow.history')).result.tasks;
      if(rows.length===2)break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    for(const task of rows){
      const {taskId}=task;
      const cancel=()=>c.call('workflow.execute',{steps:[{id:'stop',op:'workflow.cancel',params:{taskId}}]},{timeout:1000});
      const expected=task.state==='queued'?'cancelled':'cancelling';
      assert.equal((await cancel()).result.steps[0].result.state,expected);
      assert.equal((await cancel()).result.steps[0].result.state,expected);
      assert.deepEqual(tasks.cleanup({taskId,dryRun:false}).selected,[]);
    }
    finish.resolve();
    for(const result of await Promise.all([a,b]))assert.equal(result.result.state,'cancelled');
    assert.equal(edits,1);
  } finally {finish.resolve();await bridge.close()}
});
test('persistent tasks omit scripts and binary output and request missing inputs',async t=>{
  const {tasks,root}=setup(t,(op,p)=>op==='workflow.assert'?assertScalar(p):{data:'private-output'});
  const script={id:'code',op:'editor.script',params:{context:'main',code:'return "private-code"'}};
  const p={steps:[script,gate,{...script,id:'future'}]};
  const taskId=tasks.enqueue(p,randomUUID());
  await tasks.runQueued({...p,taskId});
  const file=path.join(root,'local/cocos-mcp/tasks',taskId+'.json');
  for(const name of [file,file+'.prev'])assert.doesNotMatch(fs.readFileSync(name,'utf8'),/private-/);
  assert.deepEqual((await tasks.resume({taskId,dryRun:true})).missing,['future']);
});
test('disk failures stop before dispatch and preserve a readable prior record',async t=>{
  let writes=0;
  const {tasks,records}=setup(t,()=>writes++);
  const p={steps:[make]};
  const taskId=tasks.enqueue(p,randomUUID());
  const mock=t.mock.method(fs,'fsyncSync',()=>{throw Error('ENOSPC')});
  await assert.rejects(tasks.runQueued({...p,taskId}),/ENOSPC/);
  mock.mock.restore();
  assert.equal(writes,0);
  assert.equal(records.read(taskId).state,'queued');
});
