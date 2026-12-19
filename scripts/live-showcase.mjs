import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {BridgeClient} from '../src/client.mjs';
const arg=name=>process.argv.includes(name)?process.argv[process.argv.indexOf(name)+1]:undefined;
if(!arg('--project'))throw Error('Pass --project <Showcase project>.');
const client=new BridgeClient(arg('--project'));
const call=async(op,p={})=>(await client.call(op,p)).result;
const runId=arg('--run'),env=runId?'web-mobile':'editor';
const dir=new URL('../artifacts/versions/v1.8.0/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
const report={env,passed:false,runs:[]};
const item='Gallery/Relic',spin=item+'/Spin',panel='Canvas/Exhibit/';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let windowId;
const game=(op,p={})=>call(op,{...p,windowId});
const click=node=>game('runtime.clickNode',{node});
const shot=async name=>fs.writeFile(new URL(env+'-'+name+'.png',dir),Buffer.from((await game('ui.image')).data,'base64'));
async function wait(open){
  await game('runtime.waitFor',{node:'Canvas',component:'RelicDisplay',path:'/open',expected:open,stableFrames:2,timeoutMs:15000});
}
try{
  report.model=await call('render.model',{asset:'db://assets/Tideheart.glb'});
  assert.equal(report.model.meshes.length,5);
  assert.deepEqual(report.model.issues,[]);
  const w=runId?await call('build.preview',{runId,width:1024,height:576}):await call('preview.open',{width:1024,height:576,fitViewport:true});
  windowId=w.windowId;
  await game('runtime.waitFor',{node:'Canvas/Inventory/Buy',path:'/active',expected:true,timeoutMs:18000});
  await sleep(900);
  let slots;
  for(let i=1;i<=2;i++){
    await click('Canvas/Inventory/Buy');
    await wait(true);
    await sleep(350);
    const render=await game('render.inspect',{node:item,camera:'Gallery/Lens'});
    assert.ok(render.passed && render.meshes.length===5,JSON.stringify(render));
    const bindings=render.meshes.map(m=>m.slots);
    if(slots)assert.deepEqual(bindings,slots);
    slots=bindings;
    const {id}=await game('runtime.monitor',{node:item,controller:spin,audio:item,durationMs:4400,intervalMs:50});
    await sleep(120);
    if(i===1)await shot('idle');
    await click(panel+'Try');
    await sleep(400);
    if(i===1)await shot('use');
    await game('runtime.drag',{node:panel+'Turn',to:panel+'Right',steps:12,durationMs:360});
    let recording;
    for(let j=0;j<24;j++){
      await sleep(250);
      recording=await game('runtime.recording',{id});
      if(recording.done)break;
    }
    const r=await game('runtime.recording',{id,samples:true});
    const {values}=await game('runtime.properties',{node:'Canvas',component:'RelicDisplay',fields:['angle','chimes','contacts','visits','trial']});
    report.runs.push({render,recording:r,values});
    assert.equal(r.reason,'complete');
    assert.ok(Math.abs(values.angle)>45 && values.visits===i);
    assert.ok(r.samples.some(s=>s.current.some(c=>c.name==='Use' && c.weight>.95)));
    assert.equal(r.latest.current[0].name,'Idle');
    for(const name of ['Idle','Use'])assert.ok(r.samples.some(s=>s.transition && s.next.some(c=>c.name===name && c.weight>0 && c.weight<1)));
    assert.ok(r.physicsUpdates>0 && r.samples.some(s=>s.velocity[1]<-.1));
    assert.ok(Math.abs(r.latest.position[1]-.98)<.04 && Math.abs(r.latest.velocity[1])<.03);
    assert.ok(r.events.some(e=>e.type==='onCollisionEnter' && e.other==='Base'));
    assert.equal(values.chimes,1);
    assert.equal(r.events.filter(e=>e.type==='audio-start').length,1);
    assert.ok(r.events.some(e=>e.type==='audio-end') && r.audio.peakTime>.3 && !r.latest.playing);
    if(i===1)await shot('landed');
    await click(panel+'Back');
    await wait(false);
    console.log('PASS',env,i,'mesh slots, Idle/Use blends, rotation, contact, single chime and return');
  }
  report.passed=true;
}finally{
  if(windowId){
    report.errors=(await game('preview.status')).logs.filter(l=>l.level>=3);
    await game('preview.close');
  }
  if(runId)await call('build.stopServer',{runId});
  await fs.writeFile(new URL(env+'.json',dir),JSON.stringify(report,null,2));
}
