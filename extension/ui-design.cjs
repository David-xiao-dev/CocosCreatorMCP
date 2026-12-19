'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { sha } = require('./resource-store.cjs');
const { indexTree, resolveNode, decode } = require('./development-model.cjs');

function rgba(hex) {
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) throw new Error('Unknown color token or invalid hex color: '+hex);
  const [r,g,b,a=255] = hex.slice(1).match(/../g).map(x=>parseInt(x,16));
  return {r,g,b,a};
}
function compile(p, theme, frames) {
  const size = ({width,height})=>({width,height});
  const root = {name:p.name,size:size(p),children:[]};
  const paths = new Map([['',root]]);
  if (p.name.includes('/')) throw new Error('Root name cannot contain /.');
  for (const layer of p.layers) {
    const names=layer.path.split('/'), name=names.pop();
    const parent=paths.get(names.join('/'));
    if (!parent || names.includes('') || !name || name.length>100 || names.length>=20 || paths.has(layer.path)) throw new Error('Duplicate path, missing parent or invalid depth: '+layer.path);
    const position = { x:layer.x+(layer.width-parent.size.width)/2, y:(parent.size.height-layer.height)/2-layer.y, z:0 };
    const spec = {name,size:size(layer),position,components:[],children:[]};
    const color=Object.hasOwn(theme.colors,layer.color) ? theme.colors[layer.color] : rgba(layer.color || '#ffffff');
    if (layer.sprite && layer.text!==undefined) throw new Error('Use a child Label for text over a Sprite.');
    if (layer.sprite) spec.components.push({type:'cc.Sprite',properties:{sizeMode:0,spriteFrame:{$asset:frames.get(layer.sprite)},color}});
    if (layer.button) spec.components.push({type:'cc.Button',properties:{transition:3}});
    if (layer.text!==undefined) {
      const fontSize=layer.fontSize ?? 24;
      const font=Object.hasOwn(theme.fonts,layer.font) ? theme.fonts[layer.font] : undefined;
      if (layer.font && !font) throw new Error('Unknown font token: '+layer.font);
      spec.components.push({type:'cc.Label',properties:{string:layer.text,overflow:1,enableWrapText:false,fontSize,lineHeight:Math.ceil(fontSize*1.15),
        horizontalAlign:1,verticalAlign:1,color,...(font?.asset?{font:{$asset:font.asset},useSystemFont:false}:font?{fontFamily:font.system}:{})}});
    }
    parent.children.push(spec);
    paths.set(layer.path,spec);
  }
  return { root, paths };
}
const digest = value=>sha(JSON.stringify(value));
const specHash = ({children,...spec})=>digest(spec);
function createDesign({dispatch,request,project}) {
  const info=asset=>request('asset-db','query-asset-info',asset);
  const tree=()=>request('scene','query-node-tree');
  async function theme(p) {
    const missing=[],fonts=Object.create(null);
    for (const [name,value] of Object.entries(p.fonts)) {
      if (value.startsWith('db://')) {
        const asset=await info(value);
        if (!asset?.imported || !/Font/.test(asset.type)) missing.push({kind:'font',name,url:value});
        fonts[name]={asset:value};
      } else fonts[name]={system:value};
    }
    return {colors:Object.fromEntries(Object.entries(p.colors).map(([name,value])=>[name,rgba(value)])),fonts,missing};
  }
  async function inspect(uuid) {
    const n=await request('scene','query-node',uuid);
    if (!n) throw new Error('Design target disappeared.');
    const components=n.__comps__.filter(c=>['cc.UITransform','cc.Button','cc.Label','cc.Sprite'].includes(c.type));
    return digest([n.name?.value,n.active?.value,n.position?.value,n.scale?.value,n.rotation?.value,
      components.map(c=>[c.type,...['contentSize','anchorPoint','string','fontSize','lineHeight','color','spriteFrame','font','transition'].map(k=>c.value[k] && decode(c.value[k]))])]);
  }
  async function design(p) {
    const palette=await theme(p), missing=palette.missing;
    const frames=new Map();
    if (p.reference && !(await info(p.reference))?.imported) missing.push({kind:'reference',url:p.reference});
    for (const layer of p.layers) {
      if (layer.confidence<0.8) missing.push({kind:'low-confidence',path:layer.path,confidence:layer.confidence});
      if (layer.sprite && !frames.has(layer.sprite)) {
        const asset=await info(layer.sprite);
        const frame=asset?.type==='cc.SpriteFrame'?asset:Object.values(asset?.subAssets || {}).find(a=>a.type==='cc.SpriteFrame');
        if (!frame?.uuid) missing.push({kind:'spriteFrame',path:layer.path,url:layer.sprite});
        frames.set(layer.sprite,frame?.uuid);
      }
    }
    if (!p.layers.length) missing.push({kind:'annotations',note:'Provide reviewed layer rectangles, text and asset URLs for this image.'});
    if (missing.length) {
      if (!p.dryRun) throw new Error('Resolve missing resources or uncertain annotations before importing.');
      return {dryRun:true,canApply:false,missing};
    }
    const {root,paths}=compile(p,palette,frames);
    const hierarchy=await tree();
    const explicit=p.parent ? resolveNode(hierarchy,p.parent).uuid : undefined;
    const build={tree:root,...(explicit?{parent:explicit}:{})};
    const check=await dispatch('ui.build',{...build,dryRun:true});
    const owner=check.createCanvas ? null : indexTree(hierarchy).find(n=>n.uuid===check.parent);
    const find=(parent,name)=>{
      const matches=parent?.children?.filter(n=>n.name===name) || [];
      if (matches.length>1) throw new Error('Ambiguous design child: '+name);
      return matches[0];
    };
    const existing=find(owner,p.name);
    const dir=path.join(project(),'local','cocos-mcp','designs');
    const filename=parent=>path.join(dir,digest([hierarchy.uuid,parent,p.name])+'.json');
    const manifest=owner && fs.existsSync(filename(owner.uuid)) ? JSON.parse(fs.readFileSync(filename(owner.uuid),'utf8')) : {};
    const changes=[],conflicts=[],entries=new Map(Object.entries(manifest)),current=new Map();
    for (const [route,spec] of paths) {
      const parent=route.split('/').slice(0,-1).join('/');
      const node=route ? find(current.get(parent),spec.name) : existing;
      current.set(route,node);
      const prior=entries.get(route);
      const target=route||p.name;
      if (!node) {
        if (prior) conflicts.push({path:target,route,reason:'removed or renamed manually'});
        else changes.push({kind:'add',path:target,route,parent});
      } else if (!prior || prior.uuid!==node.uuid || prior.observed!==await inspect(node.uuid)) {
        conflicts.push({path:target,route,uuid:node.uuid,reason:'manual or untracked changes'});
      } else if (prior.spec!==specHash(spec)) {
        if (prior.types!==JSON.stringify(spec.components?.map(c=>c.type)||[])) conflicts.push({path:target,route,reason:'component type change requires review'});
        else changes.push({kind:'update',path:target,route,uuid:node.uuid});
      }
    }
    for (const [route,entry] of entries) if (!paths.has(route)) changes.push({kind:'remove',path:route,uuid:entry.uuid,manualOnly:true});
    const selected=changes.filter(c=>!c.manualOnly && (!p.select || p.select.includes(c.path)));
    const blocked=conflicts.some(c=>!p.select || !c.route || p.select.some(s=>s===c.route || s.startsWith(c.route+'/') || c.route.startsWith(s+'/')));
    const missingParents=selected.filter(c=>c.kind==='add' && existing && !current.get(c.parent) && !selected.some(s=>s.route===c.parent)).map(c=>c.parent);
    const canApply=!blocked && !missingParents.length && !(!existing && p.select);
    const report={dryRun:p.dryRun,canApply,changes,conflicts,missing,missingParents,root:existing?.uuid};
    if (p.dryRun) return {...report,plan:root};
    if (blocked) throw new Error('Design conflict. Inspect the dryRun and resolve manual edits first.');
    if (!existing && p.select) throw new Error('Initial import requires the complete design.');
    if (missingParents.length) throw new Error('Select missing parents first: '+missingParents.join(', '));
    if (!selected.length) return {...report,applied:0};
    const {checkpointId}=await dispatch('scene.checkpoint',{});
    let parentId=owner?.uuid;
    const applied=[];
    try {
      if (!existing) {
        const latest=await tree();
        if (latest.uuid!==hierarchy.uuid || find(indexTree(latest).find(n=>n.uuid===parentId),p.name)) throw new Error('Concurrent scene or design change.');
        const built=await dispatch('ui.build',build);
        parentId=built.parent;
        report.root=built.root;
      }
      for (const change of selected) {
        const spec=paths.get(change.route);
        if (existing && change.kind==='add') {
          const parent=current.get(change.parent);
          if (!parent) throw new Error('Select parent before adding '+change.path);
          if (find(resolveNode(await tree(),parent.uuid),spec.name)) throw new Error('Concurrent addition: '+change.path);
          const built=await dispatch('ui.build',{tree:{...spec,children:[]},parent:parent.uuid});
          current.set(change.route,{uuid:built.root});
        } else if (change.kind==='update') {
          const uuid=change.uuid;
          if (entries.get(change.route).observed!==await inspect(uuid)) throw new Error('Concurrent change: '+change.path);
          if (spec.position) {
            const node=await dispatch('node.inspect',{uuid});
            await dispatch('property.set',{uuid,path:'position',dump:{...node.position,value:spec.position}});
          }
          await dispatch('component.patch',{node:uuid,component:'cc.UITransform',properties:{contentSize:spec.size}});
          for(const c of spec.components||[]) await dispatch('component.patch',{node:uuid,component:c.type,properties:c.properties});
        }
        applied.push(change.route);
      }
      const after=await tree();
      if (after.uuid!==hierarchy.uuid) throw new Error('Scene changed while applying design.');
      const parent=indexTree(after).find(n=>n.uuid===parentId);
      for (const route of applied) {
        const spec=paths.get(route);
        const node=[p.name,...(route?route.split('/'):[])].reduce(find,parent);
        if (!node) throw new Error('Missing design node: '+route);
        entries.set(route,{uuid:node.uuid,spec:specHash(spec),observed:await inspect(node.uuid),types:JSON.stringify(spec.components?.map(c=>c.type)||[])});
      }
      fs.mkdirSync(dir,{recursive:true});
      const file=filename(parentId), tmp=file+'.'+randomUUID();
      fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(entries)),{flag:'wx'});
      fs.renameSync(tmp,file);
      return {...report,checkpointId,applied:applied.length,saved:false};
    } catch(error) { throw new Error(error.message+' Inspect partial changes. Recovery checkpoint '+checkpointId); }
  }
  async function list(p) {
    const target=resolveNode(await tree(),p.node);
    const {size}= (await dispatch('ui.measure',{node:target.uuid})).nodes[0] || {};
    if (!size) throw new Error('Need a visible UITransform for the list.');
    const height=p.items.length*p.rowHeight;
    if (height>10000) throw new Error('List content exceeds 10000 units.');
    const plan={dryRun:p.dryRun,count:p.items.length,viewport:size,contentHeight:height,prefab:p.prefab};
    const view=target.children?.find(n=>n.name==='View');
    if (target.children?.length || await info(p.prefab)) {
      const content=view?.children?.find(n=>n.name==='Content');
      const asset=await info(p.prefab);
      const linked=asset && content && content.children?.length===p.items.length && content.children.every(n=>n.prefab?.assetUuid===asset.uuid);
      const conflicts=[];
      if (linked) for (const [i,n] of content.children.entries()) {
        const text=await dispatch('text.inspect',{node:n.uuid,includeText:true});
        if (text.text!==p.items[i]) conflicts.push({index:i,uuid:n.uuid,reason:'text differs'});
      }
      if (!linked) conflicts.push({reason:'container or prefab already in use'});
      if (!p.dryRun && conflicts.length) throw new Error('List has existing content. Inspect dryRun first.');
      return {...plan,conflicts,applied:0};
    }
    if (p.dryRun) return {...plan,changes:['View','View/Content',p.prefab],instances:p.items.length};
    const {checkpointId}=await dispatch('scene.checkpoint',{});
    try {
      const {root}=await dispatch('ui.build',{parent:target.uuid,tree:{name:'View',size,components:[{type:'cc.Mask'}],children:[
        {name:'Content',size:{width:size.width,height},position:{x:0,y:(size.height-height)/2,z:0},children:[
          {name:'Item',size:{width:size.width,height:p.rowHeight},components:[{type:'cc.Label',properties:{
            overflow:1,string:p.items[0],fontSize:p.fontSize,lineHeight:p.fontSize+5,color:rgba(p.color),verticalAlign:1,enableWrapText:false
          }}]}
        ]}
      ]}});
      const content=resolveNode(await tree(),root).children.find(n=>n.name==='Content');
      const prefab=await dispatch('prefab.create',{node:content.children[0].uuid,url:p.prefab});
      await dispatch('node.remove',{uuids:[prefab.node]});
      for (const [i,string] of p.items.entries()) {
        const position={x:0,y:height/2-(i+.5)*p.rowHeight,z:0};
        const {node}=await dispatch('prefab.instantiate',{parent:content.uuid,asset:p.prefab,name:'Item'+String(i+1).padStart(2,'0')});
        const dump=await dispatch('node.inspect',{uuid:node});
        await dispatch('property.set',{uuid:node,path:'position',dump:{...dump.position,value:position}});
        await dispatch('component.patch',{node,component:'cc.Label',properties:{string}});
      }
      await dispatch('ui.layout',{node:target.uuid,action:'ensure',component:'scrollView',properties:{content:content.uuid,horizontal:false,vertical:true,elastic:false}});
      return {...plan,checkpointId,content:content.uuid,applied:p.items.length,saved:false};
    } catch(error) { throw new Error(error.message+' Inspect the prefab and scene. Recovery checkpoint '+checkpointId); }
  }
  return (action,p)=>action==='ui.theme'?theme(p):action==='ui.design'?design(p):list(p);
}
module.exports={createDesign,compile,rgba};
