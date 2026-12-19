import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import av from '../extension/av-browser.cjs';
import {change} from '../extension/material.cjs';
import {parseModel} from '../extension/model-inspect.cjs';
import {graphSerialize} from '../extension/engine-tools.cjs';
import {operations} from '../src/operations.mjs';
import {robotBinary} from '../examples/animation-spine/binary.mjs';

test('Original model slots and binary fixture version are reproducible',()=>{
  const model=parseModel(fs.readFileSync(new URL('../examples/showcase/Tideheart.glb',import.meta.url)));
  assert.equal(model.meshes.length,5);
  assert.deepEqual(model.issues,[]);
  assert.ok(model.meshes.some(m=>m.slots.includes('Verdigris')));
  assert.ok(robotBinary().includes('3.8.99'));
});
test('glTF validator distinguishes missing channels, joints, materials and images',()=>{
  const source={asset:{version:'2.0'},meshes:[{primitives:[{material:2}]}],animations:[{name:'Idle'},{name:'Idle',channels:[{target:{node:4}}]}],textures:[{source:2}],skins:[{joints:[3]}]};
  const issues=parseModel(Buffer.from(JSON.stringify(source))).issues;
  assert.deepEqual(issues.map(i=>i.rule),['duplicate-clip','missing-target','missing-joint','missing-material','missing-image']);
  assert.throws(()=>parseModel(Buffer.from('glTF')),/header/);
});
test('Material copy preserves unknown fields and rejects type changes',()=>{
  const source=JSON.stringify({__type__:'cc.Material',_props:[{color:{__type__:'cc.Color',a:200},roughness:.4},{}],_effectAsset:{__uuid__:'test'}});
  const r=change(source,{color:'#003322ff',roughness:.8});
  const after=JSON.parse(r.text);
  assert.equal(after._effectAsset.__uuid__,'test');
  assert.equal(after._props[0].color.g,51);
  assert.equal(r.before.roughness,.4);
  assert.throws(()=>change(source,{roughness:true}),/Only/);
  assert.throws(()=>change(source,{unknown:1}),/Missing/);
  const defaults=operations.get('render.material').schema.parse({asset:'A',properties:{roughness:.5}});
  assert.equal(defaults.shared,false);
  assert.equal(defaults.dryRun,true);
});
test('Graph authoring validates bounds and reports absent native graph classes',async()=>{
  const schema=operations.get('animation.createGraph').schema;
  const p={idle:'a',use:'b',url:'db://assets/x.animgraph'};
  assert.throws(()=>schema.parse({...p,duration:-1}));
  assert.throws(()=>schema.parse({...p,variable:'bad name'}));
  await assert.rejects(graphSerialize({js:{getClassByName:()=>null}},null,p),/Missing native/);
});
function fixture(t){
  const director=new EventEmitter(),collider=new EventEmitter(),node=new EventEmitter();
  const body={linearVelocity:{x:0,y:-1}},source={node,currentTime:.2,playing:true};
  node.uuid='n';node.name='Actor';node.children=[];node.worldPosition={x:0,y:1,z:0};
  node.getComponent=k=>({body,source})[k];node.getComponents=()=>[collider];
  const scene={children:[node],uuid:'s'};
  director.getScene=()=>scene;
  const sound={EventType:{STARTED:'start',ENDED:'end'},toString:()=> 'source'};
  const cc={director,Director:{EVENT_AFTER_PHYSICS:'step'},AudioSource:sound,RigidBody2D:'body',Collider2D:'collider',
    Contact2DType:{BEGIN_CONTACT:'contact'},isValid:()=>true};
  globalThis.window={cc};
  t.after(()=>{delete globalThis.window});
  return {director,collider,node,cc};
}
test('2D sampling removes only owned listeners, records hits and filters stale IDs',async t=>{
  const {director,collider,node}=fixture(t);
  collider.on('contact',()=>{});
  const config={op:'runtime.monitor',id:'a',node:'Actor',dimension:'2d',audio:'Actor',durationMs:60,intervalMs:15};
  await av(config);
  await assert.rejects(av(config),/already active/);
  collider.emit('contact',collider,{node:{name:'Box'}});
  node.emit('start');director.emit('step');
  await new Promise(r=>setTimeout(r,90));
  assert.equal(collider.listenerCount('contact'),1);
  assert.equal(node.listenerCount('start'),0);
  assert.equal(director.listenerCount('step'),0);
  const r=await av({op:'runtime.recording',id:'a'});
  assert.ok(r.done && r.events[0].other==='Box' && r.physicsUpdates===1 && !r.samples);
  await assert.rejects(av({op:'runtime.recording',id:'b'}),/expired/);
});
test('Hidden layer, disabled camera and missing material remain distinct diagnostics',async t=>{
  const {node,cc}=fixture(t);
  node.getComponent=k=>k==='camera'?{enabledInHierarchy:false,visibility:0}:null;
  cc.Camera='camera';
  node.getComponentsInChildren=()=>[{node,enabledInHierarchy:true,mesh:{name:'part'},sharedMaterials:[]}];
  const r=await av({op:'render.inspect',node:'Actor',camera:'Actor'});
  assert.equal(r.passed,false);
  assert.deepEqual(r.meshes[0].errors,['camera-disabled','hidden-layer','missing-material','bounds-unknown']);
});
