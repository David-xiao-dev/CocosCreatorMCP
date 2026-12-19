'use strict';
const {createHash,randomUUID}=require('crypto');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function createPages(){
  const snapshots=new Map();
  let epoch=randomUUID();
  function invalidate(){snapshots.clear();epoch=randomUUID()}
  function page(tree,p,project){
    if(!tree?.uuid)throw Error('No scene open.');
    const fields=p.fields||['name','active','components'];
    const key=digest([project,tree.uuid,p.uuid,epoch,fields]);
    const rows=new Map();
    function visit(n,parent,index,route,depth){
      if(depth>100 || rows.size>=10000)throw Error('Scene page exceeds 10000 nodes or 100 levels. Select a smaller subtree.');
      if(!n.uuid || rows.has(n.uuid))throw Error('Invalid or duplicate scene node UUID.');
      const row={uuid:n.uuid,parent,index};
      for(const k of fields)row[k]=k==='path'?route:n[k];
      rows.set(n.uuid,row);
      for(const [i,c] of (n.children||[]).entries())visit(c,n.uuid,i,route?route+'/'+c.name:c.name,depth+1);
    }
    visit(tree,null,0,p.uuid?tree.name:'',0);
    const revision=digest([key,[...rows.values()]]);
    const base=p.since && snapshots.get(p.since);
    if(p.since && base?.key!==key)throw Error('Expired scene revision or changed selection. Request a fresh first page.');
    const changed=[],removed=[];
    for(const [id,row] of rows)if(!base || JSON.stringify(base.rows.get(id))!==JSON.stringify(row))changed.push(row);
    if(base)for(const id of base.rows.keys())if(!rows.has(id))removed.push(id);
    const signature=digest([revision,p.since]);
    const [sig,raw]=p.cursor?.split(':')||[signature,'0'];
    const start=Number(raw),count=changed.length+removed.length,end=start+(p.limit||100);
    if(sig!==signature || !Number.isSafeInteger(start)||start<0||start>count)throw Error('Stale scene cursor. Repeat the first page.');
    if(base){snapshots.delete(p.since);snapshots.set(p.since,base)}
    snapshots.set(revision,{key,rows});
    if(snapshots.size>6)snapshots.delete(snapshots.keys().next().value);
    return {revision,root:tree.uuid,total:rows.size,delta:!!base,changes:count,nodes:changed.slice(start,end),
      removed:removed.slice(Math.max(0,start-changed.length),Math.max(0,end-changed.length)),
      next:end<count?signature+':'+end:null};
  }
  return {page,invalidate};
}
module.exports={createPages};
