import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { BridgeClient } from '../src/client.mjs';

const arg=name=>process.argv.includes(name)?process.argv[process.argv.indexOf(name)+1]:undefined;
if(!arg('--project'))throw Error('Specify --project <disposable InventoryDemo project> with v1.6 InventoryActions.ts');
const client=new BridgeClient(arg('--project'));
const call=async(op,p={})=>(await client.call(op,p)).result;
const {version}=JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url)));
const dir=new URL('../artifacts/versions/v'+version+'/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
const save=(name,data)=>fs.writeFile(new URL(name,dir),data);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const node='Canvas/Inventory',component='InventoryActions',buy=node+'/Buy';
const runId=arg('--run');
const env=runId?'web-mobile':'editor';
const report={env,runId,passed:false,trials:[],failures:[]};
if(!runId)assert.equal((await call('scene.tree')).name,'InventoryDemo');
let windowId,slot,trial;
const game=(op,p={})=>call(op,{windowId,...p});
const click=(target=buy)=>game('runtime.clickNode',{node:target});
const field=(key,expected)=>({component,path:'/'+key,expected});
const label=(suffix,expected)=>({node:node+'/'+suffix,path:'/label',expected});
async function close(){
  if(windowId)await game('preview.close');
  windowId=undefined;
}
async function open(extra={}){
  await close();
  const params={width:1024,height:576,query:{testSlot:slot,...extra}};
  const w=runId?await call('build.preview',{...params,runId}):await call('preview.open',{...params,fitViewport:true});
  windowId=w.windowId;
  const origin=new URL(w.url).origin;
  if(!trial.origin)trial.origin=origin;
  assert.equal(trial.origin,origin);
  await game('runtime.waitFor',{node,checks:[field('slot',slot),field(extra.clearSlot?'cleared':'ready',true)],timeoutMs:15000,stableFrames:2});
  if(!extra.clearSlot)await sleep(300);
}
async function withSlot(name,fn){
  slot=randomUUID();
  trial={name,slot,assertions:[]};
  report.trials.push(trial);
  try{await fn()}
  finally{
    try{await open({clearSlot:'1'});trial.cleared=true}
    finally{await close()}
  }
  console.log('PASS',env,name);
}
async function check(name,coins,count,transactions,loaded,saved,delta){
  const checks=[label('Coins',String(coins)),field('coins',coins),field('potions',count),
    field('transactions',transactions),field('saved',saved),field('loaded',loaded),
    label('Items/View/Content/Item01','01     Tide Potion   x'+count),
    label('Buy/Text',coins<100?'Not enough coins':'Buy    /    100 coins')];
  if(delta)checks.push({...field('coins',-100),from:coins+100});
  const r=await game('runtime.waitFor',{node,checks,stableFrames:3,timeoutMs:5000});
  trial.assertions.push({name,...r});
}
async function expectFailure(name,checks){
  const action={id:name,op:'runtime.waitFor',params:{windowId,node,checks,timeoutMs:650}};
  const result=await call('workflow.execute',{steps:[action,{id:'never',op:'runtime.clickNode',params:{node:buy,windowId}}]});
  assert.equal(result.failed?.code,'ASSERTION_FAILED',JSON.stringify(result).slice(0,500));
  assert.deepEqual(result.skipped,['never']);
  const ev=result.failed.evidence;
  assert.ok(ev.failureId);
  const image=await game('ui.image',{failureId:ev.failureId});
  const file=env+'-'+name+'.png';
  await save(file,Buffer.from(image.data,'base64'));
  report.failures.push({step:name,slot,origin:trial.origin,...ev,file});
  return ev;
}
async function perf(){
  const sample=()=>game('runtime.performance',{warmupMs:300,durationMs:1000,samples:true});
  const before=await sample(),cycles=[];
  for(let i=0;i<20;i++){
    const start=performance.now();
    for(const open of [false,true]){
      await click(node+'/Purse');
      await game('runtime.waitFor',{node,checks:[field('open',open),field('toggles',2*i+(open?2:1))],timeoutMs:2000});
    }
    cycles.push(Math.round(performance.now()-start));
  }
  const after=await sample();
  report.performance={before,after,cycles,firstMs:cycles[0],lastMs:cycles.at(-1)};
  assert.equal(after.nodes,before.nodes);
  assert.ok(before.fps>0 && after.fps>0);
}
try{
  for(let i=1;i<=3;i++)await withSlot('purchase-'+i,async()=>{
    await open();
    const r=await game('runtime.properties',{node,component,fields:['coins','potions','slot']});
    assert.deepEqual(r.values,{coins:250,potions:0,slot});
    await check('initial',250,0,0,false,false);
    if(i===1)await save(env+'.png',Buffer.from((await game('ui.image')).data,'base64'));
    await click();
    if(i===3)await click();
    await check('first',150,1,1,false,true,true);
    await open();
    await check('reopen',150,1,0,true,true);
    await click();
    await check('second',50,2,1,true,true,true);
    await click();
    await sleep(450);
    await check('insufficient',50,2,1,true,true);
    await open();
    await check('persisted',50,2,0,true,true);
    if(i===1)await perf();
  });
  for(const fault of ['disabled','display','storage','exception'])await withSlot(fault,async()=>{
    await open({fault});
    await click();
    if(fault==='storage'){
      await sleep(550);
      await check('unsaved',150,1,1,false,false);
      await open();
    }
    const ev=await expectFailure(fault,[field('coins',150),label('Coins','150')]);
    assert.equal(ev.checks[0].actual,250);
    assert.equal(ev.checks[1].actual,fault==='display'?'150':'250');
    if(fault==='exception')assert.ok(ev.logs.some(l=>l.message.includes('InventoryActions sample purchase failure')),JSON.stringify(ev.logs));
  });
  report.passed=true;
}finally{
  await close();
  if(runId)report.serverStopped=(await call('build.stopServer',{runId})).stopped;
  await save(env+'.json',JSON.stringify(report,null,2));
}
