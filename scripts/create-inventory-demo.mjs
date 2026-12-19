import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { BridgeClient } from '../src/client.mjs';
const index=process.argv.indexOf('--project');
if(index<0 || !process.argv[index+1])throw Error('Use --project <disposable project> with a clean, saved scene.');
const project=path.resolve(process.argv[index+1]);
const root=fileURLToPath(new URL('../examples/inventory/',import.meta.url));
const read=name=>fs.readFile(path.join(root,name),'utf8');
const design=JSON.parse(await read('design.json')), list=JSON.parse(await read('items.json'));
const client=new BridgeClient(project);
const call=async(action,p={})=>(await client.call(action,p)).result;
const db=(message,...args)=>call('editor.request',{package:'asset-db',message,args});
const scene='db://assets/InventoryDemo.scene', script='db://assets/InventoryActions.ts';
const status=await call('status');
if(status.controls.paused || status.controls.sceneFirst || !status.controls.allowScripts)throw Error('Use a disposable project with editing and advanced messages enabled, sceneFirst=false for PNG import settings.');
if(await call('editor.request',{package:'scene',message:'query-dirty',args:[]}))throw Error('Save the current scene first.');
const previous=(await call('scene.tree')).uuid;
const art=[design.reference,...design.layers.map(l=>l.sprite).filter(Boolean)];
for(const target of [scene,script,list.prefab,...art])if(await db('query-asset-info',target))throw Error('Refusing to overwrite '+target);
await call('scene.create',{url:scene,dryRun:true});
for(const url of art){
  await call('asset.import',{url,source:path.join(root,path.basename(url))});
  if(url===design.reference)continue;
  const meta=await db('query-asset-meta',url);
  if(meta.userData.type!=='sprite-frame'){
    meta.userData.type='sprite-frame';
    await db('save-asset-meta',url,JSON.stringify(meta));
  }
}
await call('asset.write',{url:script,content:await read('InventoryActions.ts')});
const deadline=Date.now()+30000;
while(true){
  const state=await call('script.status',{className:'InventoryActions',asset:script}).catch(()=>null);
  if(state?.registered && state.methods.includes('onBuy'))break;
  if(Date.now()>deadline)throw Error('Script did not register. Inspect editor.logs.');
  await new Promise(r=>setTimeout(r,300));
}
await call('scene.create',{url:scene});
await call('scene.open',{asset:scene});
const plan=await call('ui.design',design);
assert.ok(plan.canApply,JSON.stringify(plan.missing));
const result=await call('ui.design',{...design,dryRun:false});
assert.equal(result.applied,design.layers.length+1);
const m=await call('ui.measure',{node:'Canvas'});
assert.deepEqual(m.nodes[0].size,{width:1280,height:720},'Configure 1280 × 720 design resolution with both fit flags.');
const items=await call('ui.list',{...list,dryRun:false});
assert.equal(items.applied,24);
const node='Canvas/Inventory', component='InventoryActions';
await call('script.attach',{node,className:component,asset:script,requiredMethods:['onBuy']});
await call('component.patch',{node,component,properties:{caption:{$component:{node:node+'/Buy/Text',type:'cc.Label'}}}});
await call('button.events',{node:node+'/Buy',mode:'replace',events:[{target:node,component,handler:'onBuy'}]});
await call('scene.save');
await call('scene.open',{asset:previous});
await call('scene.open',{asset:scene});
for(const name of ['Items','Buy','Coins','Details','Items/View/Content/Item24'])assert.ok((await call('node.resolve',{target:node+'/'+name})).uuid);
const reimport=await call('ui.design',design);
assert.deepEqual(reimport.changes,[]);
assert.deepEqual(reimport.conflicts,[]);
assert.equal((await call('ui.list',list)).applied,0);
console.log('PASS editable inventory, 24 prefab instances, event binding, save and reopen, idempotent reimport');
