import test from 'node:test';
import assert from 'node:assert/strict';
import {compare,createPreviewTools} from '../extension/preview-tools.cjs';
import {serializeScene,patchBatch} from '../extension/studio.cjs';
import {validateOutput} from '../extension/build.cjs';
import {scanStrings} from '../extension/project-tools.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('empty scene remaps environment links and drops children, copy preserves nodes',()=>{
  const source=[{__type__:'cc.SceneAsset',scene:{__id__:1}},{__type__:'cc.Scene',_children:[{__id__:2}],_globals:{__id__:3}},{__type__:'cc.Node'},{fog:true}];
  const copy=JSON.parse(serializeScene(source,'Copy',false));
  const empty=JSON.parse(serializeScene(source,'Empty',true));
  assert.equal(copy[1]._children.length,1);
  assert.equal(empty.length,3);
  assert.equal(empty[empty[1]._globals.__id__].fog,true);
  assert.notEqual(copy[1]._id,empty[1]._id);
  assert.throws(()=>serializeScene([],'Scene',true),/serialized/);
});

test('batch restores earlier typed edits while preserving concurrent changes',async()=>{
  for (const concurrent of [true,false]) {
    let value=1;
    const dispatch=async(op,p)=>{
      if(op==='component.properties') return {...p,properties:{mass:{value:p.component==='a'?value:1}}};
      if(p.dryRun) return p;
      if(p.component==='b') { if(concurrent)value=10; throw Error('injected'); }
      value=p.properties.mass;
    };
    const edits=['a','b'].map(component=>({node:'x',component,properties:{mass:5}}));
    await assert.rejects(patchBatch(dispatch,{edits}),concurrent?/Concurrent change/:/verified/);
    assert.equal(value,concurrent?10:1);
  }
});

test('image comparison uses per-channel tolerance and exact changed bounds',()=>{
  const a={width:2,height:2,data:Buffer.alloc(16)}, b={...a,data:Buffer.alloc(16)};
  b.data[0]=8; b.data[13]=20;
  const diff=compare(a,b,8);
  assert.deepEqual(diff.bounds,{left:1,right:1,top:1,bottom:1});
  assert.equal(diff.ratio,.25);
  assert.throws(()=>compare(a,{...b,width:1},8),/sizes/);
});

test('preview rejects blocked clicks and restores original bounds when sampling fails',async()=>{
  let restored=false;
  const win={isDestroyed:()=>false,getBounds:()=>({width:500}),setContentSize(){},setBounds(b){restored=b.width===500}};
  const {run}=createPreviewTools({windows:new Map([[1,win]]),runtime:async(op,p)=>{
    if(p.node==='absent')throw Error('missing');
    return {clickable:false};
  }});
  await assert.rejects(run('runtime.clickNode',{windowId:1,node:'blocked'}),/Blocked/);
  await assert.rejects(run('ui.adaptationTest',{windowId:1,nodes:['absent'],sizes:[{width:300,height:300}],settleMs:0}),/missing/);
  assert.ok(restored);
});

test('non-Web export classes do not conflate native resources with packages',()=>{
  const files=(...paths)=>paths.map(path=>({path,bytes:42}));
  assert.equal(validateOutput('android',files('data/main.js')),'native-resources');
  assert.equal(validateOutput('android',files('app.apk')),'native-package');
  assert.equal(validateOutput('ios',files('app.ipa')),'native-package');
  assert.equal(validateOutput('wechatgame',files('game.js','game.json')),'mini-game-project');
  assert.throws(()=>validateOutput('bytedance-mini-game',files('index.html')),/mini-game/);
});

test('asset impact finds extensionless resources references with locations', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp-impact-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'load.ts'),"// test\nresources.load('icons/star')");
  const report=scanStrings(root,'db://assets/resources/icons/star.png');
  assert.deepEqual(report.matches,[{url:'db://assets/load.ts',line:2,match:'icons/star'}]);
});
