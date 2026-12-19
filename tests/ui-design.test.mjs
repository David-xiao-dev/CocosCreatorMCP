import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesign, compile, rgba } from '../extension/ui-design.cjs';
import { compare, cropPixels, createPreviewTools } from '../extension/preview-tools.cjs';
import { validateMeasurements } from '../extension/ui-model.cjs';

const theme = { colors: { gold: rgba('#FF990080') }, fonts: { title: {system:'Arial'} } };
const panel = {path:'Panel',x:5,y:10,width:60,height:40};
const title = {...panel,path:'Panel/Title',text:'Title',width:30,height:10,font:'title',color:'gold'};
const design = {name:'HUD',width:100,height:80,layers:[panel,title],colors:{},fonts:{title:'Arial'},dryRun:true};

test('Design layers convert parent-local top-left coordinates and resolve text and sprite tokens',()=>{
  assert.deepEqual(rgba('#ffeedd'),{r:255,g:238,b:221,a:255});
  assert.throws(()=>rgba('abc'),/invalid hex/);
  const {root,paths}=compile({...design,layers:[{...panel,sprite:'art'},title]},theme,new Map([['art','frame']]));
  assert.deepEqual(root.children[0].position,{x:-15,y:10,z:0});
  assert.deepEqual(root.children[0].components[0].properties.spriteFrame,{$asset:'frame'});
  const node=paths.get(title.path);
  assert.deepEqual(node.position,{x:-10,y:5,z:0});
  assert.equal(node.components[0].properties.fontFamily,'Arial');
  assert.deepEqual(node.components[0].properties.color,{r:255,g:153,b:0,a:128});
});

test('Reject invalid paths, hierarchy and ambiguous renderers before editing',()=>{
  for(const layers of [[title],[panel,panel],[{...panel,path:'/Panel'}],[panel,{...title,sprite:'url'}],[panel,{...title,font:'bad'}]]) {
    assert.throws(()=>compile({...design,layers},theme,new Map()));
  }
});

test('Low-confidence layers, missing assets and unannotated images stay in preview',async()=>{
  const run=createDesign({request:async pkg=>{assert.equal(pkg,'asset-db');return null}});
  const input={...design,reference:'db://assets/ref.png',fonts:{a:'db://assets/b.ttf'},layers:[{...panel,sprite:'missing',confidence:0.7}]};
  const result=await run('ui.design',input);
  assert.equal(result.canApply,false);
  assert.deepEqual(result.missing.map(x=>x.kind),['font','reference','low-confidence','spriteFrame']);
  assert.equal((await run('ui.design',{...design,layers:[]})).missing[0].kind,'annotations');
  await assert.rejects(run('ui.design',{...input,dryRun:false}),/Resolve missing/);
});

test('Manual edits and unrelated children survive targeted reimport and removals require review',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cocos-design-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const canvas={name:'Canvas',uuid:'canvas',children:[]};
  const hierarchy={uuid:'scene',children:[canvas]};
  const nodes=new Map();
  const writes=[];
  const request=async(pkg,op,id)=>op==='query-node-tree'?hierarchy:nodes.get(id);
  const dispatch=async(op,p)=>{
    if(op==='scene.checkpoint')return {checkpointId:'safe'};
    if(op==='ui.build' && p.dryRun)return {parent:'canvas'};
    if(op==='ui.build'){
      function create(spec){
        const uuid=spec.name;
        const node={name:spec.name,uuid,children:spec.children.map(create),position:{value:spec.position},__comps__:[]};
        nodes.set(uuid,node);
        return node;
      }
      canvas.children.push(create(p.tree));
      return {parent:'canvas',root:'HUD'};
    }
    if(op==='node.inspect')return nodes.get(p.uuid);
    if(op==='property.set')nodes.get(p.uuid).position=p.dump;
    writes.push(p.uuid||p.node);
  };
  const run=createDesign({dispatch,request,project:()=>dir});
  const input={...design,layers:[panel,{...title,color:'#ff9900'},{...panel,path:'Coins'}],dryRun:false};
  assert.equal((await run('ui.design',input)).applied,4);
  const extra={uuid:'extra',name:'Manual'};
  nodes.get('Panel').children.push(extra);
  assert.equal((await run('ui.design',input)).applied,0);
  nodes.get('Title').position.value.x++;
  const changed={...input,layers:[...input.layers.slice(0,2),{...panel,path:'Coins',x:15}]};
  await assert.rejects(run('ui.design',changed),/conflict/);
  await assert.rejects(run('ui.design',{...changed,select:['Panel']}),/conflict/);
  const result=await run('ui.design',{...changed,select:['Coins']});
  assert.equal(result.applied,1);
  assert.equal(result.conflicts[0].path,'Panel/Title');
  assert.deepEqual([...new Set(writes)],['Coins']);
  assert.ok(nodes.get('Panel').children.includes(extra));
  const removed=await run('ui.design',{...changed,layers:[panel],dryRun:true});
  assert.ok(removed.changes.every(c=>c.kind==='remove' && c.manualOnly));
});

test('Crop coordinates round outwards and clamp to the capture',()=>{
  const viewport={width:80,height:40},image={width:100,height:50};
  assert.deepEqual(cropPixels({left:-5,right:13,top:7,bottom:50},viewport,image),{x:0,width:17,y:8,height:42});
  assert.throws(()=>cropPixels({left:85,right:89,top:0,bottom:4},viewport,image),/outside/);
});

test('Pixel tolerance, heatmap and overlapping ignore areas use comparable pixels only',()=>{
  const a={width:3,height:1,data:Buffer.alloc(12)},heat=Buffer.alloc(12);
  const b={...a,data:Buffer.from([8,0,0,0,0,0,9,0,100,0,0,0])};
  const area={x:2,y:0,width:1,height:1};
  const result=compare(a,b,8,[area,area],heat);
  assert.deepEqual(result,{changed:1,total:2,ratio:0.5,bounds:{left:1,top:0,right:1,bottom:0}});
  assert.deepEqual([...heat],[0,0,0,0,62,81,255,255,0,0,0,0]);
  assert.throws(()=>compare(a,b,0,[{...area,x:-1}]),/integer pixels/);
  assert.throws(()=>compare(a,b,0,[{...area,x:0,width:3}]),/No comparable/);
  assert.throws(()=>compare(a,{...b,height:2},0),/Different image/);
});

test('Adaptation distinguishes visible from clickable, enforces height, restores the window on error',async()=>{
  let restored=0;
  const win={isDestroyed:()=>false,getBounds:()=>({width:700}),setContentSize(){},setBounds:b=>{assert.equal(b.width,700);restored++}};
  const {run}=createPreviewTools({
    windows:new Map([[1,win]]),
    runtime:async(op,{node})=>{
      if(node==='missing')throw Error('Missing node');
      return {visible:true,clickable:node==='buy',bounds:{top:10,bottom:40},width:359,height:800};
    }
  });
  const params={windowId:1,sizes:[{width:359,height:800}],settleMs:0,sizeTolerance:0,
    nodes:[{node:'title',require:'visible',minHeight:30},'title',{node:'buy',require:'clickable',minHeight:31},'buy']};
  const result=await run('ui.adaptationTest',params);
  assert.deepEqual(result.results[0].targets.map(t=>t.passed),[true,false,false,true]);
  assert.equal(result.passed,false);
  await assert.rejects(run('ui.adaptationTest',{...params,nodes:['missing']}),/Missing node/);
  assert.equal(restored,2);
});

test('Click verification requires a transition and suppresses blocked inputs',async()=>{
  const events=[];
  let label='Buy',clickable=false;
  const {run}=createPreviewTools({
    windows:new Map([[1,{isDestroyed:()=>false}]]),
    dispatch:async(op,p)=>{events.push(p.events[0].type);label='Selected'},
    runtime:async op=>op==='ui.hitTest'?{clickable,hit:true,x:5,y:5}:{label}
  });
  const p={node:'Buy',windowId:1,verify:{node:'Buy/Text',path:'/label',expected:'Selected',timeoutMs:1}};
  await assert.rejects(run('runtime.clickNode',p),/Blocked/);
  clickable=true;
  assert.equal((await run('runtime.clickNode',p)).verified,true);
  await assert.rejects(run('runtime.clickNode',p),/already observed/);
  assert.deepEqual(events,['mouseDown','mouseUp']);
});

test('UI warnings distinguish clipping, camera visibility, alpha, truncation and potential blockers',()=>{
  const box={x:0,y:0,width:100,height:100};
  const node={active:true,ui:true,ancestors:[],canvas:{active:true,uuid:'c',bounds:box,camera:{active:true,visibility:2}},size:box,bounds:box,layer:1};
  const mask={...node,uuid:'mask',bounds:{...box,width:60}};
  const button={...node,uuid:'buy',button:true,renderable:true,opacity:0,clippedBy:['mask'],
    text:{enabled:true,overflow:1,wrap:false,estimatedWidth:110,useSystemFont:true}};
  const front={...node,uuid:'front'};
  const rules=overlay=>validateMeasurements([mask,button,overlay],{overlaps:true}).issues.map(i=>i.rule);
  assert.deepEqual(rules(front),['ui.transparent','ui.mask-clip','ui.camera-layer','text.possible-truncation']);
  assert.ok(rules({...front,blockInput:true}).includes('ui.possible-blocker'));
  assert.ok(!rules({...front,blockInput:true,canvas:{...node.canvas,uuid:'other'}}).includes('ui.possible-blocker'));
});
