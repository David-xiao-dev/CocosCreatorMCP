'use strict';
const { sha } = require('./resource-store.cjs');
const { outside } = require('./ui-model.cjs');

function shift(bounds, box, margin) {
  const {x,y,width,height}=bounds;
  if(width+2*margin>box.width || height+2*margin>box.height)return null;
  return {x:Math.max(box.x+margin-x,Math.min(0,box.x+box.width-margin-x-width)),
    y:Math.max(box.y+margin-y,Math.min(0,box.y+box.height-margin-y-height))};
}
function widgetMargins(widget, delta) {
  const changes={};
  for(const [axis,lo,hi,center] of [['x','Left','Right','HorizontalCenter'],['y','Bottom','Top','VerticalCenter']]){
    if(Math.abs(delta[axis])<0.01)continue;
    const sides=[lo,hi,center].filter(key=>widget['isAlign'+key]);
    if(sides.length!==1||!widget['isAbsolute'+sides[0]])return null;
    const key=sides[0][0].toLowerCase()+sides[0].slice(1);
    changes[key]=widget[key]+(sides[0]===hi?-1:1)*delta[axis];
  }
  return changes;
}
function spacing(layout,children,box,margin) {
  const horizontal=layout.type===1;
  if(![1,2].includes(layout.type) || layout.resizeMode!==0 || children.length<2 || layout.affectedByScale)return;
  const field=horizontal?'width':'height', key=horizontal?'spacingX':'spacingY';
  const a=horizontal?layout.paddingLeft:layout.paddingTop, b=horizontal?layout.paddingRight:layout.paddingBottom;
  if(a<margin || b<margin)return;
  const space=(box[field]-a-b-children.reduce((sum,n)=>sum+n.bounds[field],0))/(children.length-1);
  if(!Number.isFinite(space) || space<0 || space>=layout[key])return;
  return {[key]:Math.floor(space*100)/100};
}
function complex(dump) {
  const r=dump.rotation?.value,s=dump.scale?.value;
  return [r?.x,r?.y,r?.z].some(v=>Math.abs(v||0)>.001) || (s && (s.x!==1 || s.y!==1)) ||
    dump.__comps__?.some(c=>['cc.Animation','cc.AnimationController','cc.SafeArea','cc.ScrollView'].includes(c.type));
}
async function plan(dispatch,p) {
  const measurement=await dispatch('ui.measure',{node:p.node,detail:'full'});
  const item=measurement.nodes[0];
  if(!item?.bounds || !item.canvas)throw new Error('Expected active UI inside a Canvas.');
  const uuid=item.uuid;
  const reject=reason=>({uuid,canApply:false,reason,changed:false});
  const node=await dispatch('node.inspect',{uuid});
  const parentId=node.parent?.value?.uuid;
  if(!parentId || uuid===item.canvas.uuid || item.nonPlanar || item.clippedBy?.length)return reject('Unsupported Canvas, projection or mask.');
  const ancestors=[];
  for(const id of item.ancestors) {
    const ancestor=await dispatch('node.inspect',{uuid:id});
    ancestors.push(ancestor);
    if(id===item.canvas.uuid)break;
  }
  if([node,...ancestors].some(complex))return reject('Animation, rotation, scale or dynamic controller needs review.');
  const parent=ancestors[0];
  if(parentId!==item.ancestors[0])return reject('Hierarchy changed.');
  const widgets=node.__comps__.filter(c=>c.type==='cc.Widget');
  const layouts=parent.__comps__.filter(c=>c.type==='cc.Layout');
  if (widgets.length+layouts.length>1)return reject('Multiple layout owners.');
  const area=await dispatch('ui.measure',{node:parentId,subtree:!!layouts.length,detail:'full',maxNodes:2000});
  const box=area.nodes[0]?.bounds;
  if(!box||area.truncated||outside(box,item.canvas.bounds))return reject('Parent bounds unavailable or outside Canvas.');
  const delta=shift(item.bounds,box,p.margin);
  if(!delta)return reject('Node cannot fit within the parent.');
  let owner=uuid,kind='position',old=node.position.value,next={...old,x:old.x+delta.x,y:old.y+delta.y};
  let affected=[uuid],component;
  const before=item.bounds;
  if(!delta.x && !delta.y)return reject('Already within margin.');
  if(widgets.length || layouts.length) {
    kind=widgets.length?'widget':'layout';
    if(layouts.length)owner=parentId;
    const state=await dispatch('ui.layout',{node:owner,component:kind,action:'inspect'});
    const props=state.properties;
    if(!props.enabled || props.target?.uuid && props.target.uuid!==parentId)return reject('Controller is inactive or uses an external target.');
    component=state.component;
    if(widgets.length)next=widgetMargins(props,delta);
    else {
      const children=area.nodes.filter(n=>n.ui && n.ancestors[0]===parentId);
      if(children.some(n=>n.nonPlanar))return reject('Non-planar layout.');
      next=spacing(props,children,box,p.margin);
      affected=children.map(n=>n.uuid);
    }
    if(!next)return reject('Cannot determine safe absolute margin or spacing.');
    old=Object.fromEntries(Object.keys(next).map(k=>[k,props[k]]));
  }
  const revision=sha(JSON.stringify([measurement.scene,uuid,owner,parentId,component,before,box,old,next,affected,node.position.value]));
  return {uuid,owner,kind,component,affected,old,next,before,box,revision,changed:false,canApply:true,reason:'Fit inside parent at requested margin.'};
}
async function fixLayout(dispatch,p) {
  const proposal=await plan(dispatch,p);
  if(p.expectedRevision && proposal.revision!==p.expectedRevision)throw new Error('Layout changed since preview. Inspect again.');
  if(p.dryRun || !proposal.canApply)return {...proposal,dryRun:p.dryRun};
  const {checkpointId}=await dispatch('scene.checkpoint',{});
  const {uuid,owner,kind,next,revision,box}=proposal;
  const before=await dispatch('ui.validate',{node:owner,overlaps:true});
  const current=await plan(dispatch,p);
  if(current.revision!==revision)throw new Error('Concurrent layout change. No edit applied. Checkpoint '+checkpointId);
  try {
    if(kind==='position'){
      const d=await dispatch('node.inspect',{uuid});
      if(JSON.stringify(d.position.value)!==JSON.stringify(proposal.old))throw new Error('Concurrent position change.');
      await dispatch('property.set',{uuid,path:'position',dump:{...d.position,value:next}});
    }else await dispatch('ui.layout',{node:owner,action:'configure',component:kind,properties:next});
    await new Promise(r=>setTimeout(r,120));
    const after=(await dispatch('ui.measure',{node:uuid})).nodes[0]?.bounds;
    const validation=await dispatch('ui.validate',{node:owner,overlaps:true});
    const extra=validation.issues.filter(i=>!before.issues.some(j=>i.node===j.node && i.rule===j.rule));
    const delta=after && shift(after,box,p.margin);
    if(!delta || Math.abs(delta.x)>.5 || Math.abs(delta.y)>.5 || extra.length)throw new Error('No verified improvement or new layout issues. Stop corrections.');
    return {...proposal,checkpointId,changed:true,after,saved:false,attempts:1,verified:'editor bounds only',nextCheck:'Save explicitly and run ui.adaptationTest in a fresh preview.'};
  } catch(error) { throw new Error(error.message+' Inspect partial edits. Use scene.restore with checkpointId='+checkpointId); }
}
module.exports={fixLayout,shift,widgetMargins,spacing};
