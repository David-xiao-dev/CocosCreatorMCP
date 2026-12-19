import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BridgeClient} from '../src/client.mjs';
const arg=process.argv.indexOf('--project');
if(arg<0||!process.argv[arg+1])throw Error('Pass --project <disposable InventoryDemo copy>.');
const client=new BridgeClient(process.argv[arg+1]);
const call=async(op,p={})=>(await client.call(op,p)).result;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const tree=await call('scene.tree');
assert.equal(tree.name,'InventoryDemo');
const db='db://assets/';
const source=fileURLToPath(new URL('../examples/showcase/',import.meta.url));
const info=asset=>call('editor.request',{package:'asset-db',message:'query-asset-info',args:[asset]});
const slot=target=>call('node.resolve',{target});
const exists=async target=>slot(target).catch(()=>null);
const actor='RelicDisplay';
for(const file of ['Tideheart.glb','Plinth.glb','Chime.wav']){
  const url=db+file;
  if(!await info(url))await call('asset.import',{url,source:path.join(source,file)});
}
if(!await info(db+actor+'.ts'))await call('asset.write',{url:db+actor+'.ts',content:await fs.readFile(path.join(source,actor+'.ts'),'utf8')});
const graph={url:db+'Tide.animgraph',idle:db+'Idle.anim',use:db+'Use.anim',duration:.32};
for(const name of ['Idle','Use']){
  const url=db+name+'.anim';
  if(await info(url))continue;
  const duration=name==='Idle'?2:.7;
  const keys=[1,name==='Idle'?1.02:1.24,1].map((value,i)=>({time:duration*i/2,value}));
  await call('animation.create',{url,spec:{name,duration,wrap:'Loop',tracks:[{type:'vector3',property:'scale',channels:{x:keys,y:keys,z:keys}}]}});
}
if(!await info(graph.url)){
  console.log(await call('animation.createGraph',graph));
  console.log(await call('animation.createGraph',{...graph,dryRun:false}));
}
const set=async(uuid,path,value)=>{
  const dump=(await call('node.inspect',{uuid}))[path];
  assert.ok(dump,path);
  await call('property.set',{uuid,path,dump:{...dump,value}});
};
async function make(target,position,model){
  const prior=await exists(target);
  if(prior)return prior.uuid;
  const parts=target.split('/'),name=parts.pop();
  const parent=parts.length?(await slot(parts.join('/'))).uuid:tree.uuid;
  const assetUuid=model?(await call('render.model',{asset:db+model+'.glb'})).subAssets.find(a=>a.type==='cc.Prefab').uuid:undefined;
  const uuid=await call('node.create',{parent,name,assetUuid});
  if(position)await set(uuid,'position',position);
  return uuid;
}
const v=(x,y,z)=>({x,y,z});
const configure=(domain,node,component,properties)=>call(domain+'.configure',{node,component:'cc.'+component,properties,dryRun:false});
const stage=await make('Gallery');
const base=await make('Gallery/Base');
await make('Gallery/Base/Plinth',null,'Plinth');
await configure('physics',base,'BoxCollider',{size:v(3.4,.4,3.4),center:v(0,-.2,0)});
const relic=await make('Gallery/Relic',v(0,1.78,0));
const spin=await make('Gallery/Relic/Spin');
await make('Gallery/Relic/Spin/Tideheart',null,'Tideheart');
await configure('physics',relic,'RigidBody',{type:4,angularFactor:v(0,0,0),linearFactor:v(0,1,0)});
await configure('physics',relic,'BoxCollider',{size:v(1.25,1.96,1.25)});
await configure('audio',relic,'AudioSource',{clip:{$asset:db+'Chime.wav'},playOnAwake:false,volume:.58});
const lens=await make('Gallery/Lens',v(0,3.6,7.6));
const rotate=(id,x,y)=>set(id,'rotation',v(x*180/Math.PI,y*180/Math.PI,0));
await rotate(lens,-.335,0);
await configure('render',lens,'Camera',{priority:0,visibility:1<<30,near:.1,far:100,fov:39,clearColor:{r:8,g:33,b:47,a:255}});
await configure('render','Canvas/Camera','Camera',{priority:10});
const light=await make('Gallery/Sun',v(3,6,3));
await rotate(light,-.84,-.59);
await configure('render',light,'DirectionalLight',{illuminance:54000});
const controller='cc.animation.AnimationController';
if(!(await call('node.inspect',{uuid:spin})).__comps__.some(c=>c.type===controller))await call('component.add',{uuid:spin,component:controller});
await call('component.patch',{node:spin,component:controller,properties:{graph:{$asset:graph.url}}});
const canvas=(await slot('Canvas')).uuid;
if(!await exists('Canvas/Exhibit')){
  const label=(name,string,x,y,width,height,fontSize,color,fontFamily='Arial')=>({name,position:v(x,y,0),size:{width,height},components:[{type:'cc.Label',properties:{string,overflow:1,fontSize,fontFamily,lineHeight:Math.ceil(fontSize*1.15),enableWrapText:false,color,horizontalAlign:1,verticalAlign:1}}]});
  const cream={r:255,g:241,b:207,a:255},mint={r:127,g:226,b:200,a:255};
  const button={name:'Try',position:v(0,-296,0),size:{width:246,height:56},components:[{type:'cc.Sprite',properties:{sizeMode:0,spriteFrame:{$asset:(await call('asset.info',{asset:db+'InventoryArt/Amber.png'})).subAssets.find(i=>i.type==='cc.SpriteFrame').uuid}}}],children:[label('Text','Try relic',0,0,185,48,23,{r:61,g:42,b:14,a:255})]};
  const children=[label('Title','Tideheart Prism',0,288,590,72,48,cream,'Georgia'),label('Series','R E L I C    /    0 1',0,332,340,28,15,mint),
    label('Back','\u2039  Back',-562,303,122,62,22,cream),label('Left','\u2727',-340,0,44,40,26,mint),label('Right','\u2727',340,0,44,40,26,mint),
    {name:'Turn',size:{width:680,height:468}},button];
  await call('ui.build',{tree:{name:'Exhibit',size:{width:1280,height:720},children},parent:canvas});
}
const until=Date.now()+30000;
while(!(await call('script.status',{className:actor,asset:db+actor+'.ts'})).registered){
  if(Date.now()>until)throw Error('Inspect script compile errors.');
  await delay(300);
}
if(!(await call('node.inspect',{uuid:canvas})).__comps__.some(c=>c.type===actor))
  await call('script.attach',{node:canvas,className:actor,asset:db+actor+'.ts'});
await set((await slot('Canvas/Exhibit')).uuid,'active',false);
await set(stage,'active',false);
await call('scene.save');
console.log('PASS native gallery, graph, camera, lights, audio, physics and inventory');
