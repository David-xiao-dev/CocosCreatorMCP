'use strict';
const fs=require('fs');
const path=require('path');
const {createHash}=require('crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');

function scriptIndex(ts,file,text){
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  const classes=[],loads=[];
  function decorator(n,key){
    const list=ts.getDecorators?.(n)||n.decorators||[];
    return list.map(d=>d.expression).find(e=>(e.expression||e).getText(source).split('.').at(-1)===key);
  }
  function visit(n){
    if(ts.isClassDeclaration(n)){
      const cc=decorator(n,'ccclass');
      if(cc){
        const name=cc.arguments?.[0]?.text||n.name?.text;
        const methods=[],fields={};
        for(const m of n.members){
          const key=m.name?.getText(source);
          if(ts.isMethodDeclaration(m) && !m.modifiers?.some(v=>v.kind===ts.SyntaxKind.StaticKeyword))methods.push(key);
          if(ts.isPropertyDeclaration(m) && decorator(m,'property'))fields[key]=[decorator(m,'property').getText(source),m.type?.getText(source)||m.initializer?.kind];
        }
        if(name)classes.push({name,methods,fields});
      }
    }
    if(ts.isCallExpression(n) && /\.(load|loadDir|loadBundle)$/.test(n.expression.getText(source)) && n.arguments[0] && ts.isStringLiteral(n.arguments[0]))
      loads.push({value:n.arguments[0].text,line:source.getLineAndCharacterOfPosition(n.getStart()).line+1});
    ts.forEachChild(n,visit);
  }
  visit(source);
  return {classes,loads};
}

function serializedIndex(objects){
  if(!Array.isArray(objects))throw Error('Expected serialized object list.');
  const refs=[],events=[],scripts=[];
  function nodePath(node){
    const names=[];
    for(let n=node;n && names.length<100;n=objects[n._parent?.__id__]){
      if(n.__type__==='cc.Scene')break;
      if(n._name)names.unshift(n._name);
    }
    return names.join('/');
  }
  const walk=(v,node)=>{
    if(!v || typeof v!=='object')return;
    if(v.__uuid__)refs.push({id:v.__uuid__,node});
    else for(const value of Object.values(v))walk(value,node);
  };
  for(const obj of objects){
    if(!obj)continue;
    const node=nodePath(objects[obj.node?.__id__]||obj);
    walk(obj,node);
    const type=obj.__type__;
    if(/^[\w+/]{22,23}$/.test(type) && !type.startsWith('CC'))scripts.push({id:type,node});
    if(type==='cc.Button')for(const ref of obj.clickEvents||[]){
      const event=objects[ref.__id__]||ref;
      const target=objects[event.target?.__id__];
      const components=(target?._components||[]).map(c=>objects[c.__id__]?.__type__);
      events.push({node,handler:event.handler,className:event.component,id:event._componentId,components});
    }
  }
  return {refs,events,scripts};
}

function scan(ts,root,previous={},patch){
  const entries={},skipped=[],issues=[],edges=[],ids=new Map(),names=new Map();
  let bytes=0,reused=0;
  function visit(dir){
    for(const d of fs.readdirSync(dir,{withFileTypes:true})){
      const full=path.join(dir,d.name),file=path.relative(root,full).replace(/\\/g,'/');
      if(d.isSymbolicLink()){skipped.push(file);continue}
      if(d.isDirectory()){visit(full);continue}
      if(!/\.(meta|scene|prefab|ts|js)$/.test(file))continue;
      const size=fs.statSync(full).size;
      if(size>16*1024*1024 || (bytes+=size)>128*1024*1024){skipped.push(file);continue}
      const text=fs.readFileSync(full,'utf8');
      const orphan=file.endsWith('.meta') && !fs.existsSync(full.slice(0,-5));
      const digest=hash(orphan?'orphan:'+text:text);
      if(previous[file]?.hash===digest && patch?.file!==file){entries[file]=previous[file];reused++;continue}
      let entry;
      try{
        if(file.endsWith('.meta')){
          const meta=JSON.parse(text);
          entry={ids:[meta.uuid,...Object.values(meta.subMetas||{}).map(s=>s.uuid)].filter(Boolean)};
          if(orphan)entry.orphan=true;
        }else if(/\.(ts|js)$/.test(file)){
          entry=scriptIndex(ts,file,patch?.file===file?patch.text:text);
        }else entry=serializedIndex(JSON.parse(text));
      }catch{entry={invalid:true}}
      entries[file]={...entry,hash:digest};
    }
  }
  visit(path.join(root,'assets'));
  for(const [file,item] of Object.entries(entries)){
    if(item.ids){
      const owner=file.slice(0,-5);
      if(item.orphan)continue;
      for(const id of item.ids){
        ids.set(id,owner);
        const uuid=id.replace(/-/g,'');
        if(/^[0-9a-f]{32}$/i.test(uuid)){
          for(const n of [2,5]){
            const tail=uuid.slice(n);
            const compact=Buffer.from(tail+(n===5?'0':''),'hex').toString('base64').slice(0,tail.length*2/3);
            ids.set(uuid.slice(0,n)+compact,owner);
          }
        }
      }
    }
    for(const c of item.classes||[]) {
      if(!names.has(c.name))names.set(c.name,[]);
      names.get(c.name).push({file,...c});
    }
  }
  for(const [file,item] of Object.entries(entries)){
    const add=(rule,evidence,suggestion,severity='error')=>issues.push({file,node:evidence.node,rule,severity,evidence,suggestion});
    if(item.invalid)add('asset.parse',{},'Check serialized JSON or metadata.');
    for(const c of item.classes||[])if(names.get(c.name).length>1)add('script.duplicate-class',{name:c.name,files:names.get(c.name).map(m=>m.file)},'Use unique ccclass names.');
    for(const l of item.loads||[])add('asset.dynamic-candidate',l,'Confirm runtime bundle and resource path.','info');
    for(const ref of [...(item.refs||[]),...(item.scripts||[])]){
      const dep=ids.get(ref.id);
      if(dep)edges.push([dep,file]);
      else if(!/^0{8}-/.test(ref.id))add('asset.unresolved',ref,'Restore the missing asset or verify an internal asset UUID.');
    }
    for(const e of item.events||[]){
      const candidates=names.get(e.className)||[];
      const cls=e.id?candidates.find(c=>c.file===ids.get(e.id)):candidates[0];
      if(!cls || !e.components.includes(e.id) || !cls.methods.includes(e.handler))
        add('button.handler',{node:e.node,component:e.className,handler:e.handler},'Inspect the target script and rebind the click event. Check inherited handlers manually.');
      else edges.push([cls.file,file]);
    }
  }
  const digest=hash(JSON.stringify([Object.entries(entries).map(([f,e])=>[f,e.hash]),skipped]));
  return {entries,skipped,issues,edges,digest,scanned:{files:Object.keys(entries).length,reused,bytes}};
}
module.exports={scan,serializedIndex,scriptIndex};
