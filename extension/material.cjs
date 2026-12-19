'use strict';
const {assetUrl,createStore,sha}=require('./resource-store.cjs');

function change(source,properties){
  const data=JSON.parse(source);
  if(data.__type__!=='cc.Material'||!Array.isArray(data._props)||!data._props[0])throw Error('Expected serialized Creator material with pass 0.');
  if(!Object.keys(properties).length)throw Error('Select at least one exposed parameter.');
  const before={};
  for(const [key,value] of Object.entries(properties)){
    const current=data._props[0][key];
    if(!Object.hasOwn(data._props[0],key))throw Error('Missing material property: '+key);
    before[key]=current;
    if(current?.__type__==='cc.Color' && typeof value==='string' && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value))
      data._props[0][key]={__type__:'cc.Color',...require('./ui-design.cjs').rgba(value)};
    else if((typeof current==='boolean'||typeof current==='number') && typeof current===typeof value)data._props[0][key]=value;
    else throw Error('Only existing scalar, boolean or Color parameters can be changed.');
  }
  return {before,text:JSON.stringify(data,null,2)};
}

async function material(context,p){
  const store=createStore(context);
  const asset=await store.info(p.asset,true);
  if(!asset.url.endsWith('.mtl')||asset.type!=='cc.Material')throw Error('Use a project .mtl file, not an imported subasset.');
  const {data,revision}=await store.source(asset);
  if(p.expectedRevision && p.expectedRevision!==revision)throw Error('Material revision changed.');
  const {before,text}=change(data.toString(),p.properties);
  const users=await store.db('query-asset-users',asset.uuid,'all');
  if(!Array.isArray(users))throw Error('Unavailable material users.');
  const plan={revision,asset:asset.url,before,properties:p.properties,shared:p.shared,users,dryRun:p.dryRun};
  const binding=async()=>{
    const props=await context.dispatch('component.properties',{node:p.node,component:p.component,names:['sharedMaterials'],valuesOnly:true});
    const slots=props.properties.sharedMaterials;
    if(!slots||slots[p.slot]?.uuid!==asset.uuid)throw Error('Material slot changed. Inspect sharedMaterials.');
    return {node:props.node,component:props.component,slots};
  };
  let target;
  if(!p.shared){
    if(!p.node||!p.url?.endsWith('.mtl'))throw Error('Single-instance copy requires node and a new .mtl URL.');
    assetUrl(p.url);
    if(await store.db('query-asset-info',p.url))throw Error('Material destination already exists.');
    target=await binding();
    Object.assign(plan,{url:p.url,node:target.node,slot:p.slot});
  }else if(p.node||p.url)throw Error('Shared mode edits the original asset. Omit node and url.');
  if(p.dryRun)return plan;
  if(!p.expectedRevision)throw Error('Pass expectedRevision from material preview.');
  await store.clean();
  await store.expect(asset,revision);
  if(p.shared){
    const backup=store.backup([{asset,data,expectedAfter:sha(text)}],'material-edit');
    try{
      await store.db('save-asset',asset.uuid,text);
      await store.expect(asset,sha(text));
      return {...plan,...backup,revision:sha(text)};
    }catch(error){throw Error(error.message+'. Inspect backup '+backup.backupId)}
  }
  const {checkpointId}=await context.dispatch('scene.checkpoint',{});
  await store.db('create-asset',p.url,text,{overwrite:false,rename:false});
  try{
    const copy=await store.info(p.url,true);
    await store.expect(copy,sha(text));
    const latest=await binding();
    if(latest.node!==target.node||latest.component!==target.component||JSON.stringify(target.slots)!==JSON.stringify(latest.slots))throw Error('Concurrent material slot change.');
    const slots=latest.slots.map((v,i)=>i===p.slot?{uuid:copy.uuid}:v?.uuid?{uuid:v.uuid}:null);
    await context.dispatch('component.patch',{node:target.node,component:target.component,properties:{sharedMaterials:slots}});
    return {...plan,checkpointId,copy:copy.uuid,saved:false};
  }catch(error){throw Error(error.message+'. Inspect new asset '+p.url+' and scene checkpoint '+checkpointId)}
}
module.exports={change,material};
