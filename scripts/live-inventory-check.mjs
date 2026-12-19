import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { BridgeClient } from '../src/client.mjs';

const index=process.argv.indexOf('--project');
if(index<0 || !process.argv[index+1])throw Error('Supply --project <disposable InventoryDemo project>. This test edits and saves that scene.');
const client=new BridgeClient(process.argv[index+1]);
const call=async(op,p={})=>(await client.call(op,p)).result;
const design=JSON.parse(await fs.readFile(new URL('../examples/inventory/design.json',import.meta.url)));
const dir=new URL('../artifacts/versions/v1.5.0/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tree=await call('scene.tree');
assert.equal(tree.name,'InventoryDemo');
assert.equal(await call('editor.request',{package:'scene',message:'query-dirty',args:[]}),false);
const base='Canvas/Inventory/', buy=base+'Buy', title=base+'Title';
const report={passed:false,paths:[buy,base+'Items',base+'Coins',base+'Details'],checks:[]};
const pass=name=>{report.checks.push(name);console.log('PASS',name)};
const wait=async node=>call('runtime.waitFor',{windowId,node,path:'/active',expected:true,timeoutMs:15000});
let windowId;
const game=(action,p={})=>call(action,{windowId,...p});
async function close(){
  if(windowId)await game('preview.close');
  windowId=undefined;
}
async function open(width,height){
  await close();
  await sleep(500);
  ({windowId}=await call('preview.open',{width,height,fitViewport:true}));
  await wait(buy);
  await sleep(800);
}
async function png(name,p={}){
  const {data,mimeType,...meta}=await game('ui.image',p);
  assert.equal(mimeType,'image/png');
  await fs.writeFile(new URL(name+'.png',dir),Buffer.from(data,'base64'));
  return meta;
}
const setTitle=text=>call('text.configure',{node:title,text,dryRun:false});
const target=(await call('node.resolve',{target:buy})).uuid;
const position=(await call('node.inspect',{uuid:target})).position;
const move=x=>call('property.set',{uuid:target,path:'position',dump:{...position,value:{...position.value,x}}});
const sizes=[{width:1280,height:720},{width:960,height:540},{width:640,height:920},{width:360,height:800}];
const nodes=[{node:buy,require:'clickable',minHeight:32},{node:base+'Coins',require:'visible',minHeight:20}];
let blocker,moved=false,edited=false,widget=false;
try {
  const initial=await call('ui.design',design);
  assert.deepEqual(initial.conflicts,[]);
  assert.deepEqual(initial.changes,[]);
  report.checkpoint=(await call('scene.checkpoint')).checkpointId;
  await setTitle('长标题测试 Long voyage across the midnight ocean');
  edited=true;
  const warnings=await call('ui.validate',{node:title});
  assert.ok(warnings.issues.some(i=>i.rule==='text.possible-truncation'));
  const reimport=await call('ui.design',design);
  assert.ok(reimport.conflicts.some(c=>c.path==='Title'));
  report.conflicts=reimport.conflicts;
  const selected={...design,select:['Coins'],dryRun:false};
  const changed={...selected,layers:design.layers.map(l=>l.path==='Coins'?{...l,text:'2,461'}:l)};
  assert.equal((await call('ui.design',changed)).applied,1);
  assert.match((await call('text.inspect',{node:title,includeText:true})).text,/Long voyage/);
  assert.equal((await call('text.inspect',{node:base+'Coins',includeText:true})).text,'2,461');
  assert.equal((await call('ui.design',selected)).applied,1);
  pass('Selected coin update preserves a conflicting title');
  await setTitle('Relic Satchel');
  edited=false;
  pass('Long Chinese/English text and manual title conflict');
  const widgetEdit=top=>call('ui.layout',{node:title,action:'ensure',component:'widget',properties:{alignTop:true,top,alignMode:'ALWAYS'}});
  await widgetEdit(-12);
  widget=true;
  await sleep(180);
  const params={node:title,margin:42};
  const stale=await call('ui.fixLayout',params);
  await widgetEdit(-18);
  await sleep(180);
  await assert.rejects(call('ui.fixLayout',{...params,dryRun:false,expectedRevision:stale.revision}),/changed/);
  const plan=await call('ui.fixLayout',params);
  const corrected=await call('ui.fixLayout',{...params,dryRun:false,expectedRevision:plan.revision});
  assert.ok(corrected.changed && corrected.checkpointId);
  report.repair=corrected;
  await call('ui.layout',{node:title,component:'widget',action:'remove'});
  widget=false;
  await call('scene.save');
  pass('Stale Widget correction refused, fresh margins checked and checkpointed');
  await open(1024,576);
  const sample=await game('ui.capture');
  const width=Math.round(1280/sample.scale.x),height=Math.round(720/sample.scale.y);
  if(sample.width!==1280 || sample.height!==720)await open(width,height);
  const baseline=await game('ui.capture');
  report.reference=await game('ui.compare',{reference:design.reference,tolerance:8,maxRatio:0.002});
  assert.ok(report.reference.passed,JSON.stringify(report.reference));
  report.noise=await game('ui.compare',{baselineId:baseline.baselineId,tolerance:8,maxRatio:0.0002});
  assert.ok(report.noise.passed);
  report.crop=await png('buy',{node:buy});
  assert.ok(report.crop.crop.width>0);
  await png('inventory');
  await close();
  await move(position.value.x+20);
  moved=true;
  await call('scene.save');
  await open(width,height);
  const drift=await game('ui.compare',{baselineId:baseline.baselineId,heatmap:true,tolerance:8,maxRatio:0.0002});
  assert.equal(drift.passed,false);
  assert.ok(drift.bounds.left<=report.crop.crop.x+24 && drift.bounds.right>=report.crop.crop.x+report.crop.crop.width-2);
  report.drift=drift;
  await png('heatmap',{heatmapId:drift.heatmapId});
  await png('moved');
  await close();
  await move(position.value.x);
  moved=false;
  pass('Static baseline distinguished from 20-unit button drift, crop and heatmap saved');
  const parent=(await call('node.resolve',{target:'Canvas/Inventory'})).uuid;
  blocker=(await call('ui.build',{parent,tree:{name:'ModalTest',size:{width:420,height:100},position:position.value,components:[{type:'cc.BlockInputEvents'}]}})).root;
  await call('scene.save');
  const diagnostic=await call('ui.validate',{node:parent,overlaps:true});
  assert.ok(diagnostic.issues.some(i=>i.rule==='ui.possible-blocker' && i.node===target));
  await open(width,height);
  const blocked=await game('ui.hitTest',{node:buy});
  assert.ok(!blocked.clickable && blocked.blockers.length);
  await assert.rejects(game('runtime.clickNode',{node:buy}),/Blocked/);
  report.blockers=blocked.blockers;
  await close();
  await call('node.remove',{uuids:[blocker]});
  blocker=undefined;
  await call('scene.save');
  await open(width,height);
  report.click=await game('runtime.clickNode',{node:buy,verify:{node:buy+'/Text',path:'/label',expected:'Selected'}});
  assert.equal(report.click.verified,true);
  pass('Overlay prevents input, click after removal changes label');
  const hit=node=>game('ui.hitTest',{node});
  report.scroll=[];
  for(let i=0;i<7;i++){
    const visible=[];
    for(let j=1;j<=24;j++){
      const id='Item'+String(j).padStart(2,'0');
      if((await hit(id)).visible)visible.push(id);
    }
    report.scroll.push(visible);
    if(visible.includes('Item24') || visible.length<2)break;
    await game('runtime.drag',{node:visible.at(-1),to:visible[0],durationMs:230,steps:10});
    await sleep(850);
  }
  assert.ok(report.scroll[0].includes('Item01') && report.scroll.at(-1).includes('Item24'));
  await png('scrolled');
  pass('Real pointer drags reach item 24');
  await open(width,height);
  const adaptation=await game('ui.adaptationTest',{nodes,sizes,sizeTolerance:2,settleMs:600});
  report.sizes=adaptation.results.map(r=>({requested:r.size,actual:r.actualSize,canvas:r.canvas,passed:r.passed}));
  assert.ok(adaptation.passed,JSON.stringify(report.sizes));
  for(const size of sizes){
    await open(size.width,size.height);
    await png(size.width+'x'+size.height);
  }
  pass('All four viewport sizes meet explicit 2 DIP tolerance');
  report.passed=true;
} finally {
  await close();
  if(blocker)await call('node.remove',{uuids:[blocker]});
  if(moved)await move(position.value.x);
  if(edited)await setTitle('Relic Satchel');
  if(widget)await call('ui.layout',{node:title,component:'widget',action:'remove'});
  await fs.writeFile(new URL('inventory-check.json',dir),JSON.stringify(report,null,2));
}
