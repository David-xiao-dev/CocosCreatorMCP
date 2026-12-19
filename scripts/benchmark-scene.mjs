import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createPages } from '../extension/scene-pages.cjs';
const report={scope:'In-process synthetic hierarchy. Request + response JSON bytes. Excludes Creator IPC and MCP framing.',sizes:[]};
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
const fields=['name','active'];
function collect(tree,cache,since){
  const start=performance.now(),rows=[];
  let cursor,revision,requests=0,transfer=0;
  do{
    const p={fields,limit:500,since,cursor};
    const result=cache.page(tree,p,'benchmark');
    transfer+=bytes(p)+bytes(result);
    rows.push(...result.nodes);
    cursor=result.next;
    revision=result.revision;
    requests++;
  }while(cursor);
  return {rows,revision,metrics:{requests,bytes:transfer,ms:performance.now()-start,peakRSSKiB:process.resourceUsage().maxRSS}};
}
function stats(list){
  const sorted=list.map(x=>x.ms).sort((a,b)=>a-b);
  return {requests:list[0].requests,bytes:list[0].bytes,medianMs:(sorted[9]+sorted[10])/2,p95Ms:sorted[18],peakRSSKiB:Math.max(...list.map(x=>x.peakRSSKiB))};
}
for(const size of [100,1000,5000]){
  const full=[],delta=[];
  for(let i=0;i<20;i++){
    const nodes=Array.from({length:size},(_,n)=>({uuid:'node-'+n,name:'Item '+n,active:true,children:[]}));
    for(let i=1;i<size;i++)nodes[Math.floor((i-1)/10)].children.push(nodes[i]);
    const cache=createPages(),before=collect(nodes[0],cache);
    for(let i=0;i<10;i++)nodes[size-1-i].active=false;
    const updated=collect(nodes[0],cache,before.revision);
    const cold=collect(nodes[0],createPages());
    const rebuilt=new Map(before.rows.map(r=>[r.uuid,r]));
    assert.equal(updated.rows.length,10);
    for(const row of updated.rows)rebuilt.set(row.uuid,row);
    assert.deepEqual([...rebuilt.values()],cold.rows);
    assert.equal(rebuilt.size,size);
    for(let n=1;n<size;n++) {
      const row=rebuilt.get(nodes[n].uuid);
      assert.equal(row.parent,nodes[Math.floor((n-1)/10)].uuid);
      assert.equal(row.index,(n-1)%10);
    }
    full.push(cold.metrics);
    delta.push(updated.metrics);
  }
  const summary={size,cold:stats(full),warm:stats(delta),reduction:1-delta[0].bytes/full[0].bytes};
  console.log(JSON.stringify(summary));
  report.sizes.push({...summary,full,delta});
}
const dir=new URL('../artifacts/versions/v1.7.0/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
await fs.writeFile(new URL('scene-performance.json',dir),JSON.stringify(report,null,2));
