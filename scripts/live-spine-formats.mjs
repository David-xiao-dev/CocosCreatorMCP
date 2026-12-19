import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {BridgeClient} from '../src/client.mjs';
import {robotBinary} from '../examples/animation-spine/binary.mjs';
import {atlas} from '../examples/animation-spine/fixture.mjs';
const i=process.argv.indexOf('--project');
if(i<0 || !process.argv[i+1])throw Error('Pass --project <disposable WorkflowDemo project>.');
const c=new BridgeClient(process.argv[i+1]);
const call=async(a,p={})=>(await c.call(a,p)).result;
const dir=new URL('../artifacts/versions/v1.8.0/',import.meta.url);
await fs.mkdir(dir,{recursive:true});
assert.equal((await call('scene.tree')).name,'MCP_WorkflowDemo');
const base='db://assets/MCP_WorkflowAssets/',node='Canvas/WorkflowDemo/SpineActor',component='sp.Skeleton';
const report=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
for(const [name,bytes] of [['Pilot.atlas',atlas],['Pilot.skel',robotBinary()]]){
  const path=new URL(name,dir);
  await fs.writeFile(path,bytes);
  const url=base+name;
  if(!await call('editor.request',{package:'asset-db',message:'query-asset-info',args:[url]})){
    const {fileURLToPath}=await import('node:url');
    await call('asset.import',{source:fileURLToPath(path),url});
  }
}
const bind=asset=>call('spine.configure',{asset,node,animation:'idle',skin:'default',loop:true});
const mode=defaultCacheMode=>call('component.patch',{node,component,properties:{defaultCacheMode}});
let windowId;
const game=(op,p={})=>call(op,{windowId,...p});
const control=(action,p)=>game('spine.control',{node,action,...p});
const read=async()=>(await game('runtime.inspect',{node})).spine;
try{
  for(const [file,cache] of [['robot.json',0],['Pilot.skel',0],['Pilot.skel',1]]){
    const asset=base+file;
    const meta=await call('spine.inspect',{asset});
    assert.ok(meta.ready);
    assert.equal(meta.binary,file.endsWith('skel'));
    await bind(asset);
    await mode(cache);
    await call('scene.save');
    ({windowId}=await call('preview.open',{width:960,height:640}));
    await game('runtime.waitFor',{node,path:'/active',expected:true,timeoutMs:15000});
    await sleep(550);
    const state=await read();
    assert.equal(state.cached,!!cache);
    if(!cache){
      await control('skin',{skin:'warm'});
      await control('mix',{from:'idle',to:'hop',duration:.25});
      await control('play',{animation:'hop',loop:true});
      await assert.rejects(control('attachment',{slot:'body-slot',attachment:'absent'}),/attachment/i);
      await control('attachment',{slot:'body-slot',attachment:null});
      assert.equal((await read()).attachments[0].attachment,null);
      await control('attachment',{slot:'body-slot',attachment:'robot'});
      assert.equal((await read()).attachments[0].attachment,'robot');
    }else await assert.rejects(control('mix',{from:'idle',to:'hop'}),/realtime/);
    await sleep(220);
    await fs.writeFile(new URL(file+'-'+cache+'.png',dir),Buffer.from((await game('ui.image')).data,'base64'));
    report.push({file,cache,meta,state:await read()});
    console.log('PASS',file,cache);
    await game('preview.close');windowId=undefined;
  }
}finally{
  if(windowId)await game('preview.close');
  await mode(0);
  await bind(base+'robot.json');
  await call('scene.save');
  await fs.writeFile(new URL('spine.json',dir),JSON.stringify(report,null,2));
}
