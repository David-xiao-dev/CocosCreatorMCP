import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {BridgeClient} from '../src/client.mjs';

const project=process.argv[2];
if(!project)throw Error('Supply path to the disposable v1.6 InventoryDemo project.');
const {encode}=await import('../artifacts/token-meter/node_modules/gpt-tokenizer/cjs/encoding/o200k_base.js');
const bridge=new BridgeClient(project);
const call=async(op,p={})=>(await bridge.call(op,p)).result;
assert.equal((await call('scene.tree')).name,'InventoryDemo');
const client=new Client({name:'runtime-meter',version:'1'});
const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../src/server.mjs',import.meta.url)),'--project',project]});
const route='Canvas/Inventory';
const report={encoding:'o200k_base',unit:'tokens',measurements:{}};
async function measure(name,args){
  const r=await client.callTool({name,arguments:args});
  const text=r.content[0].text;
  assert.ok(!r.isError,text);
  const input=encode(JSON.stringify({name,arguments:args})).length;
  const output=encode(text).length;
  return {input,output,total:input+output};
}
async function pair(id,name,a,b){
  const full=await measure(name,a),lean=await measure(name,b);
  report.measurements[id]={full,lean,savingPercent:Math.round((1-lean.total/full.total)*1000)/10};
  assert.ok(lean.total<full.total);
}
let windowId;
try{
  await client.connect(transport);
  const ops=['preview.open','runtime.properties','runtime.clickNode','runtime.waitFor','runtime.performance','preview.close'];
  await pair('schemas','cocos_catalog',{ops},{ops,brief:true});
  const w=await call('preview.open',{width:1024,height:576,fitViewport:true,query:{testSlot:randomUUID()}});
  windowId=w.windowId;
  const checks=[{node:route+'/Coins',path:'/label',expected:'250'},...Object.entries({coins:250,potions:0,transactions:0,ready:true,saved:false}).map(([field,expected])=>({component:'InventoryActions',path:'/'+field,expected}))];
  const params={windowId,node:route,checks};
  await call('runtime.waitFor',{...params,timeoutMs:15000});
  const test={op:'runtime.assert',params};
  await pair('assertion','cocos_observe',{...test,detail:'full'},test);
  const steps=['Buy','Coins','Title','Items','Details'].map((suffix,i)=>({id:'hit'+i,op:'ui.hitTest',params:{windowId,node:route+'/'+suffix}}));
  steps.push({id:'check',...test});
  await pair('batch','cocos_execute',{steps},{steps,reply:'last'});
  const dir=new URL('../artifacts/versions/v1.6.0/',import.meta.url);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(new URL('token-report.json',dir),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
}finally{
  if(windowId)await call('preview.close',{windowId});
  await client.close();
}
