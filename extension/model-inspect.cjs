'use strict';
const {createStore}=require('./resource-store.cjs');

function parseModel(data){
  if(data.length>64*1024*1024)throw Error('Model source exceeds 64 MiB.');
  if(data.toString('ascii',0,4)==='glTF'){
    if(data.length<20||data.readUInt32LE(4)!==2||data.readUInt32LE(8)!==data.length||data.toString('ascii',16,20)!=='JSON'||data.readUInt32LE(12)>data.length-20)throw Error('Invalid glTF 2.0 header.');
    data=data.subarray(20,20+data.readUInt32LE(12));
  }
  const g=JSON.parse(data.toString('utf8'));
  if(g.asset?.version!=='2.0')throw Error('Expected glTF 2.0.');
  const issues=[],names=new Set();
  const clips=(g.animations||[]).map((a,index)=>{
    if(a.name && names.has(a.name))issues.push({rule:'duplicate-clip',name:a.name});
    names.add(a.name);
    for(const c of a.channels||[])if(!g.nodes?.[c.target?.node])issues.push({rule:'missing-target',clip:index,node:c.target?.node});
    return a.name||index;
  });
  const skins=(g.skins||[]).map(s=>({name:s.name,joints:s.joints.map(j=>{
    if(!g.nodes?.[j])issues.push({rule:'missing-joint',joint:j});
    return g.nodes?.[j]?.name||j;
  })}));
  const meshes=(g.meshes||[]).map((mesh,index)=>({name:mesh.name||index,slots:mesh.primitives.map(p=>{
    if(p.material===undefined)return null;
    if(!g.materials?.[p.material])issues.push({rule:'missing-material',mesh:index,slot:p.material});
    return g.materials?.[p.material]?.name??p.material;
  })}));
  const textures=(g.textures||[]).map((t,i)=>{
    const image=g.images?.[t.source];
    if(!image)issues.push({rule:'missing-image',texture:i});
    return image?.name||(!image?.uri?.startsWith('data:')&&image?.uri)||'embedded';
  });
  return {meshes,skins,textures,clips,issues};
}
async function inspectModel(context,asset){
  const store=createStore(context),info=await store.info(asset,true);
  if(!/\.(glb|gltf|fbx)$/i.test(info.url))throw Error('Expected glTF, GLB or FBX.');
  const subAssets=Object.values(info.subAssets||{}).map(({url,type,uuid})=>({url,type,uuid}));
  const graph=await context.dispatch('asset.graph',{asset:info.uuid,depth:2,direction:'dependencies',maxNodes:200});
  const imported={url:info.url,subAssets,missing:graph.missing,dependencies:graph.nodes.map(x=>x.url),truncated:graph.truncated};
  if(/\.fbx$/i.test(info.url))return {...imported,scope:'Imported subassets only'};
  const {data,revision}=await store.source(info);
  return {...imported,revision,...parseModel(data)};
}
module.exports={inspectModel,parseModel};
