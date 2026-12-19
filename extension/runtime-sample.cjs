'use strict';
// Sent as a self-contained function to an owned preview.
module.exports = async function sample(p, inspect) {
  const cc = window.System?.import ? await window.System.import('cc') : window.cc;
  const root = cc?.director?.getScene();
  if (!root) return { pending:'Game engine/scene is not ready.' };
  const index=[];
  function visit(node,path,depth) {
    if (index.length>=5000 || depth>100) throw Error('Runtime hierarchy exceeds supported bounds.');
    index.push({node,path});
    for(const child of node.children) visit(child,path?path+'/'+child.name:child.name,depth+1);
  }
  visit(root,'',0);
  function find(name) {
    let matches=index.filter(x=>x.node.uuid===name);
    if(!matches.length)matches=index.filter(x=>x.path===name.replace(/^\//,'') || x.node.name===name);
    if(matches.length>1)throw Error('Ambiguous runtime node '+name+'. Supply an exact path or UUID.');
    return matches[0];
  }
  const forbidden=new Set(['__proto__','prototype','constructor']);
  const keyOK=k=>!forbidden.has(k) && !k.startsWith('_') && !/[.()\[\]\/]/.test(k);
  function own(o,k) {
    const d=Object.getOwnPropertyDescriptor(o,k);
    if(!d || !('value' in d))throw Error('Expected own data field, no getters: '+k);
    return d.value;
  }
  let budget=512, chars=16384;
  function copy(v,depth=0){
    if(--budget<0 || depth>5)throw Error('Select smaller fields or a narrower property path.');
    if(v===null || typeof v==='boolean' || Number.isFinite(v))return v;
    if(typeof v==='string' && (chars-=v.length)>=0)return v;
    if(typeof v!=='object' || ![Object.prototype,Array.prototype,null].includes(Object.getPrototypeOf(v)))throw Error('Expected bounded JSON data.');
    const keys=Object.keys(v);
    if(keys.length>budget || (Array.isArray(v) && v.length!==keys.length))throw Error('Expected dense bounded JSON data.');
    const result=Array.isArray(v)?[]:{};
    for(const k of keys) {
      if(!keyOK(k))throw Error('Private child field: '+k);
      result[k]=copy(own(v,k),depth+1);
    }
    return result;
  }
  function property(node,component,parts) {
    const list=node.getComponents(cc.Component).filter(c=>cc.js.getClassName(c)===component);
    if(list.length!==1)throw Error('Expected one '+component+' on '+node.name+', found '+list.length);
    const instance=list[0], cls=own(Object.getPrototypeOf(instance),'constructor');
    const key=Object.hasOwn(cls,'mcpFields')?'mcpFields':'__values__';
    const fields=Object.hasOwn(cls,key)?own(cls,key):[];
    if(!Array.isArray(fields)||!Object.keys(fields).some(i=>own(fields,i)===parts[0])||!parts.every(keyOK))throw Error('Field not exposed: '+component+'.'+parts[0]);
    let v=instance;
    for(const k of parts) {
      if(!v || typeof v!=='object')throw Error('Invalid data path: '+k);
      if(v!==instance && ![Object.prototype,Array.prototype,null].includes(Object.getPrototypeOf(v)))throw Error('Expected plain data at '+k);
      v=own(v,k);
    }
    return copy(v);
  }
  if(p.op==='runtime.properties'){
    const target=find(p.node);
    if(!target)throw Error('Missing runtime node '+p.node);
    return {path:target.path,uuid:target.node.uuid,component:p.component,values:Object.fromEntries(p.fields.map(k=>[k,property(target.node,p.component,[k])]))};
  }
  const frame=cc.director.getTotalFrames();
  const cache=new Map(), values=[];
  for(const test of p.checks) {
    const target=find(test.node);
    if(!target)return {pending:'Missing runtime node '+test.node};
    const parts=test.path.slice(1).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'));
    if(test.component)values.push(property(target.node,test.component,parts));
    else {
      const id=target.node.uuid;
      if(!cache.has(id))cache.set(id,await inspect({domain:'runtime',op:'runtime.inspect',node:id}, {cc,root,nodes:index}));
      let v=cache.get(id);
      for(const k of parts) {
        if(forbidden.has(k)||v==null||!Object.hasOwn(v,k))throw Error('Unknown runtime path '+test.path);
        v=v[k];
      }
      values.push(v);
    }
  }
  return {frame,scene:root.uuid,values};
}
