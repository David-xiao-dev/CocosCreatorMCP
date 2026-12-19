import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {BridgeClient} from '../src/client.mjs';
const arg=key=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:undefined;
if(!arg('--project'))throw Error('Use --project <Collection> [--run <Web build id>] [--fault].');
const client=new BridgeClient(arg('--project'));
const runId=arg('--run'),fault=process.argv.includes('--fault');
const metrics={requests:0,textBytes:0,imageBytes:0};
const call=async(op,p={})=>{
  const r=(await client.call(op,p)).result;
  metrics.requests++;
  metrics.textBytes+=Buffer.byteLength(JSON.stringify([op,p,op==='ui.image'?null:r]));
  return r;
};
const env=runId?(await call('build.status',{runId})).platform:fault?'fault':'editor';
const dir=new URL('../artifacts/versions/v2.0.0/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const collectionSlot=randomUUID();
let windowId;
const open=async()=>{
  const options={width:env==='web-desktop'?1450:1024,height:env==='web-desktop'?1120:576,query:{collectionSlot,...(fault?{fault:'charge'}:{})}};
  const w=runId?await call('build.preview',{runId,...options}):await call('preview.open',{...options,fitViewport:true});
  windowId=w.windowId;
  await call('runtime.waitFor',{windowId,node:'Canvas/Inventory/Buy',path:'/active',expected:true,timeoutMs:18000});
  await sleep(600);
};
const shot=async name=>{
  const data=Buffer.from((await call('ui.image',{windowId})).data,'base64');
  metrics.imageBytes+=data.length;
  await fs.writeFile(new URL(env+'-'+name+'.png',dir),data);
};
const tasks=[];
async function plan(name,steps,expected='completed'){
  const {taskId}=await call('workflow.submit',{name,steps,dryRun:false});
  for(let i=0;i<160;i++){
    await sleep(180);
    const r=await call('workflow.report',{taskId});
    if(['running','queued','pausing'].includes(r.state))continue;
    tasks.push(r);
    assert.equal(r.state,expected,JSON.stringify(r));
    if(expected==='completed')assert.equal(r.verified,r.required);
    return r;
  }
  throw Error('Timeout '+taskId);
}
const root='Canvas/Inventory/';
const click=(id,node)=>({id,op:'runtime.clickNode',params:{windowId,node}});
const item=i=>root+'Items/View/Content/Item0'+i;
const verify=(id,checks,component='CollectionGame')=>({id,op:'runtime.waitFor',
  params:{windowId,node:'Canvas',component,stableFrames:2,timeoutMs:2200,
    checks:Object.entries(checks).map(([k,expected])=>({path:'/'+k,expected}))}});
try{
  await open();
  await shot('start');
  await plan('Challenge',[
    verify('initial',{coins:0,owned:false}),click('wrong',item(3)),verify('reset',{progress:0,mistakes:1}),
    click('first',item(2)),verify('one',{progress:1}),click('second',item(4)),verify('two',{progress:2}),
    click('last',item(3)),verify('reward',{coins:150,progress:3,saved:true})]);
  const purchase=await plan('Purchase',[
    click('buy',root+'Buy'),verify('balance',{coins:30,owned:true,saved:true}),
    ...(fault?[{id:'blocked',op:'build.start',params:{scenes:['db://assets/InventoryDemo.scene']}}]:[])],fault?'failed':'completed');
  if(fault){
    const report=await call('workflow.report',{taskId:purchase.taskId,details:true});
    assert.equal(report.failed.id,'balance');
    assert.equal(report.failed.evidence[0].actual,40);
    assert.equal(report.steps.at(-1).attempts,0);
    tasks.push(report);
  }else{
    await plan('Exhibit',[click('select',item(1)),verify('selected',{selected:true}),click('show',root+'Buy'),
      verify('gallery',{open:true},'RelicDisplay')]);
    await sleep(850);
    await shot('exhibit');
    await plan('Return',[click('back','Canvas/Exhibit/Back'),verify('home',{open:false},'RelicDisplay')]);
    await call('preview.close',{windowId});
    windowId=undefined;
    await open();
    await plan('Restore',[verify('restored',{coins:30,loaded:true,owned:true,saved:true})]);
    await shot('restored');
  }
  console.log('PASS',env,metrics);
}finally{
  if(windowId)await call('preview.close',{windowId});
  if(runId)await call('build.stopServer',{runId});
  await fs.writeFile(new URL(env+'.json',dir),JSON.stringify({env,runId,metrics,tasks},null,2));
}
