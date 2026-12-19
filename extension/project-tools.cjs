'use strict';
const fs = require('fs');
const path = require('path');
const { createStore, sha, assetUrl } = require('./resource-store.cjs');
const { serialized } = require('./prefab-model.cjs');

function analyze(ts, fileName, text) {
  const result = ts.transpileModule(text, { fileName, reportDiagnostics:true,
    compilerOptions:{ experimentalDecorators:true, target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.ESNext } });
  return (result.diagnostics || []).map(d => {
    const pos = d.file?.getLineAndCharacterOfPosition(d.start || 0);
    return { code:d.code, message:ts.flattenDiagnosticMessageText(d.messageText,' '), offset:d.start,
      line:(pos?.line ?? 0)+1, column:(pos?.character ?? 0)+1 };
  });
}

function scanStrings(root, target) {
  const relative = target.slice('db://assets/'.length);
  const stem = relative.replace(/^.*?resources\//,'').replace(/\.[^/.]*$/,'');
  const needles = [...new Set([target,relative,stem,path.posix.basename(stem)])].filter(Boolean);
  const matches = [];
  let bytes=0, scanned=0, incomplete=false, visited=0;
  function visit(dir) {
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (++visited>10000 || matches.length>=100 || bytes>32*1024*1024) { incomplete=true; return; }
      const file=path.join(dir,entry.name);
      if (entry.isSymbolicLink()) { incomplete=true; continue; }
      if (entry.isDirectory()) { visit(file); continue; }
      if (!entry.isFile() || !/\.(?:ts|js|mjs|json|txt|csv|xml)$/i.test(entry.name)) continue;
      const url='db://assets/'+path.relative(root,file).replace(/\\/g,'/');
      if (url===target) continue;
      const size=fs.statSync(file).size;
      if(size>2*1024*1024) { incomplete=true; continue; }
      bytes+=size;
      scanned++;
      const text=fs.readFileSync(file,'utf8');
      const match=needles.find(n=>text.includes(n));
      if (match) matches.push({url,match,line:text.slice(0,text.indexOf(match)).split('\n').length});
    }
  }
  visit(root);
  return {scanned,bytes,incomplete,matches,scope:'Literal text candidates only. Computed paths and external bundles may be missed.'};
}

function createProjectTools(context) {
  const { dispatch,project }=context;
  const store=createStore(context);
  const analysis=require('./project-analysis.cjs').createAnalysis(context);
  const actions=new Set(['script.diagnose','script.fix','project.validate','project.cancel','asset.impact','asset.quarantine','asset.migrate','prefab.nesting']);
  async function run(action,p) {
    if(action==='project.cancel')return analysis.cancel(p.jobId);
    if(action==='project.validate'||(action==='script.diagnose' && p.mode==='project')){
      const asset=p.asset?(await store.info(p.asset,true)).url:undefined;
      return analysis.analyze({...p,asset,mode:action==='project.validate'?'validate':'project'});
    }
    if(action==='script.diagnose' && !p.asset)throw Error('Supply a script asset or mode=project.');
    if (action==='prefab.nesting') {
      const queue=[{asset:p.asset,depth:0}], seen=new Set(), nodes=[];
      while(queue.length && nodes.length<p.limit) {
        const {asset,depth}=queue.shift();
        const info=await store.info(asset,true);
        if(seen.has(info.uuid)) continue;
        seen.add(info.uuid);
        const {data,revision}=await store.source(info);
        serialized(data.toString());
        const objects=JSON.parse(data);
        const nested=[...new Set(objects.filter(o=>o?.__type__==='cc.PrefabInfo').map(o=>o.asset?.__uuid__).filter(id=>id && id!==info.uuid))];
        const instances=objects.filter(o=>o?.__type__==='cc.PrefabInstance').map(o=>({
          fileId:o.fileId, mountedChildren:o.mountedChildren?.length || 0,
          mountedComponents:o.mountedComponents?.length || 0, removedComponents:o.removedComponents?.length || 0,
          overrides:(o.propertyOverrides||[]).map(ref=>{
            const edit=objects[ref.__id__] || ref;
            return {path:edit.propertyPath,target:objects[edit.targetInfo?.__id__]?.localID};
          })
        }));
        nodes.push({uuid:info.uuid,url:info.url,depth,revision,nested,instances});
        for(const id of nested) if(!seen.has(id)) queue.push({asset:id,depth:depth+1});
      }
      return {nodes,truncated:queue.length>0};
    }
    if (action==='asset.migrate') {
      const planned=[], sources=new Set(), destinations=new Set();
      for(const move of p.moves) {
        const plan=await dispatch('asset.move',{...move,dryRun:true});
        const key=move.url.toLowerCase();
        if(sources.has(plan.uuid)||destinations.has(key)) throw new Error('Duplicate source or destination.');
        planned.push(plan); sources.add(plan.uuid); destinations.add(key);
      }
      if(p.dryRun) return {dryRun:true,planned};
      const moved=[];
      try {
        for(const move of p.moves) {
          await dispatch('asset.move',{...move,dryRun:false});
          moved.push({...planned[moved.length],dryRun:false});
        }
      } catch(error) {
        const failures=[];
        for(const entry of moved.reverse()) {
          try {
            const asset=await store.info(entry.uuid,true);
            if(asset.url!==entry.destination) throw new Error('Moved again: '+entry.uuid);
            await dispatch('asset.move',{asset:entry.uuid,url:entry.source,expectedRevision:entry.revision,dryRun:false});
          } catch(failure) { failures.push(failure.message); }
        }
        throw new Error(error.message+'. Inspect failed target. Earlier move recovery: '+(failures.join(', ')||'verified'));
      }
      return {moved,atomic:false};
    }
    const asset=await store.info(p.asset,true);
    const {data,revision}=await store.source(asset);
    if(action.startsWith('script.')) {
      if(!asset.url.endsWith('.ts') || asset.url.endsWith('.d.ts') || data.length>1024*1024) throw new Error('Expected a .ts source up to 1 MiB.');
      const ts=require('typescript'), text=data.toString('utf8');
      const diagnostics=analyze(ts,asset.file,text);
      const report={revision,diagnostics,compiler:ts.version,scope:'Single file transpilation, no project type checking.'};
      if(action==='script.diagnose') return report;
      if(p.expectedRevision!==revision) throw new Error('Script revision changed.');
      let next=text;
      if(p.replacements?.length) {
        for(const {find,replace} of p.replacements) {
          if(next.indexOf(find)<0 || next.indexOf(find)!==next.lastIndexOf(find)) throw new Error('Each replacement needs one unique match.');
          next=next.replace(find,()=>replace);
        }
      } else {
        if(!diagnostics.length) return {...report,changed:false};
        const tokens=new Map();
        for(const d of diagnostics) {
          const token=/^'([;,)\]}])' expected\.$/.exec(d.message)?.[1];
          if(d.code!==1005 || !token || !Number.isInteger(d.offset) || tokens.has(d.offset)) throw new Error('No unambiguous punctuation fix. Supply exact replacements.');
          tokens.set(d.offset,token);
        }
        for(const [offset,token] of [...tokens].sort((a,b)=>b[0]-a[0])) next=next.slice(0,offset)+token+next.slice(offset);
      }
      if(Buffer.byteLength(next)>1024*1024 || analyze(ts,asset.file,next).length) throw new Error('Proposed script is oversized or still has diagnostics.');
      const expectedAfter=sha(next);
      const beforeLines=text.split(/\r?\n/),afterLines=next.split(/\r?\n/);
      let first=0;
      while(first<beforeLines.length && beforeLines[first]===afterLines[first])first++;
      report.patch={line:first+1,before:beforeLines.slice(first,first+8),after:afterLines.slice(first,first+8)};
      if(p.mode==='project'){
        report.scope='Project type check and saved asset impact. Verify Creator registration after import.';
        const args={...p,asset:asset.url};
        const before=await analysis.analyze(args);
        const checked=await analysis.analyze(args,{file:asset.url.slice(5),text:next});
        if(before.revision!==checked.revision || (p.expectedProject && p.expectedProject!==before.revision))
          throw Error('Project revision changed. Preview again.');
        const schema=classes=>JSON.stringify(classes?.map(c=>[c.name,c.fields]));
        const schemaChanged=schema(before.classes)!==schema(checked.classes);
        report.review={expectedProject:before.revision,affected:before.affected,schemaChanged,diagnostics:checked.diagnostics,
          issues:checked.issues,canApply:checked.passed&&!schemaChanged};
        if(!p.dryRun && (!p.expectedProject || !report.review.canApply))
          throw Error('Preview with mode=project first. Resolve diagnostics or migrate serialized fields manually.');
      }
      if(p.dryRun || next===text) return {...report,dryRun:p.dryRun,expectedAfter,changed:false,proposed:next};
      await store.clean();
      await store.expect(asset,revision);
      const backup=store.backup([{asset,data,expectedAfter}],'script-fix');
      try {
        await store.db('save-asset',asset.uuid,next);
        await store.expect(asset,expectedAfter);
      } catch(error) { throw new Error(error.message+'. Inspect script and backup '+backup.backupId); }
      return {...backup,revision:expectedAfter,previous:revision,changed:true,diagnostics:[],scope:report.scope,
        ...(report.review?{review:report.review,next:'Recheck project and registration after Creator recompiles.'}:{})};
    }
    const users=new Set();
    for(const id of [asset.uuid,...Object.values(asset.subAssets||{}).map(a=>a.uuid)]) {
      const list=await store.db('query-asset-users',id,'all');
      if(!Array.isArray(list)) throw new Error('Invalid native user list.');
      for(const user of list) if(user!==asset.uuid) users.add(user);
    }
    const strings=scanStrings(path.join(project(),'assets'),asset.url);
    const report={uuid:asset.uuid,url:asset.url,revision,users:[...users],strings,blocked:!!(users.size||strings.matches.length||strings.incomplete)};
    if(action==='asset.impact') return report;
    if(report.blocked) throw new Error('Asset has users, potential literal references or incomplete scan. Review asset.impact.');
    if(/\.(ts|js|scene|prefab)$/i.test(asset.url)) throw new Error('Scripts, scenes and prefabs excluded from quarantine.');
    const destination=assetUrl('db://assets/McpQuarantine_'+asset.uuid+'_'+path.posix.basename(asset.url));
    const move=await dispatch('asset.move',{asset:asset.uuid,url:destination,expectedRevision:p.expectedRevision,dryRun:p.dryRun});
    return {move,restore:{asset:asset.uuid,url:asset.url,expectedRevision:revision},deleted:false};
  }
  return {actions,run,dispose:analysis.dispose,invalidate:analysis.invalidate};
}
module.exports={createProjectTools,analyze,scanStrings};
