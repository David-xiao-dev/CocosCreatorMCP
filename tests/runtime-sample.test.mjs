import {test} from 'node:test';
import assert from 'node:assert/strict';
import sample from '../extension/runtime-sample.cjs';
import {createPreviewTools} from '../extension/preview-tools.cjs';
import {compact,preflight} from '../extension/workflow.cjs';
import {catalog} from '../scripts/generate-catalog.mjs';

function scene(t) {
  let calls=0;
  class Shop {
    static mcpFields=['inventory','coins','handler','getter','parent','_hidden','cyclic'];
    coins=250;
    privateValue=42;
    inventory={potion:[1,2]};
    handler=()=>calls++;
    cyclic={};
    constructor(){
      this.cyclic.self=this.cyclic;
      Object.defineProperty(this,'getter',{get(){calls++;return 5}});
    }
    get parent(){calls++;return 42}
  }
  const component=new Shop();
  const node={name:'Shop',uuid:'id',children:[],getComponents:()=>[component]};
  const root={name:'Scene',uuid:'scene',children:[node]};
  const cc={director:{getScene:()=>root,getTotalFrames:()=>42},js:{getClassName:()=> 'Shop'}};
  globalThis.window={cc};
  t.after(()=>{delete globalThis.window});
  const read=(...fields)=>sample({op:'runtime.properties',component:'Shop',node:'id',fields});
  return {read,node,root,calls:()=>calls,Shop};
}

test('Runtime properties only expose selected own data, never call getters or methods',async t=>{
  const {read,calls,Shop}=scene(t);
  assert.deepEqual((await read('coins','inventory')).values,{coins:250,inventory:{potion:[1,2]}});
  for(const name of ['privateValue','getter','parent','handler','_hidden','cyclic','__proto__','constructor','coins++','coins()'])await assert.rejects(read(name));
  assert.equal(calls(),0);
  delete Shop.mcpFields;
  Shop.__values__=['coins'];
  assert.equal((await read('coins')).values.coins,250);
  await assert.rejects(read('inventory'),/not exposed/);
});
test('Simultaneous sample uses one hierarchy, rejects ambiguous names, retries missing targets',async t=>{
  const {root,node}=scene(t);
  const checks=[{node:'Shop',component:'Shop',path:'/inventory/potion/1'},{node:'id',path:'/label'}];
  const data=await sample({checks},async(p,c)=>{assert.equal(c.root,root);return {label:'250'}});
  assert.deepEqual(data.values,[2,'250']);
  root.children.push({...node,uuid:'id2'});
  await assert.rejects(sample({checks}),/Ambiguous/);
  root.children=[];
  assert.match((await sample({checks})).pending,/Missing/);
});
const options={node:'Shop',windowId:1,checks:[{component:'Shop',path:'/coins',from:250,expected:-100,tolerance:0.1},{node:'Coins',path:'/label',expected:'150'}]};
function tools(runtime){
  return createPreviewTools({windows:new Map([[1,{isDestroyed:()=>false}]]),runtime}).run;
}
test('Stable frame assertion ignores duplicates and resets across skipped frames',async()=>{
  const frames=[4,4,6,7,8];
  const run=tools(async()=>({frame:frames.shift(),scene:'s',values:[150.05,'150']}));
  const r=await run('runtime.waitFor',{...options,stableFrames:3,timeoutMs:1000});
  assert.equal(r.frame,8);
  assert.equal(r.stableFrames,3);
  assert.deepEqual(compact('runtime.waitFor',r).actual,[150.05,'150']);
});
test('Timed out checks preserve per-target values and immediate errors stay distinct',async()=>{
  const run=tools(async()=>({frame:7,values:[250,'150']}));
  await assert.rejects(run('runtime.assert',options),e=>e.code==='ASSERTION_FAILED' && e.evidence.checks[0].actual===250 && e.evidence.checks[1].passed);
  await assert.rejects(run('runtime.assert',{...options,windowId:2}),/owned game preview/);
  let calls=0;
  await assert.rejects(tools(async()=>{calls++;throw Error('Ambiguous')})('runtime.waitFor',options),/Ambiguous/);
  assert.equal(calls,1);
});
test('Preflight rejects malformed runtime checks before a prior click can execute',()=>{
  const plan=p=>preflight([{id:'buy',op:'runtime.clickNode',params:{node:'Buy',windowId:1}},{id:'a',op:'runtime.waitFor',params:p}],catalog);
  plan(options);
  plan({node:'Shop',windowId:1,path:'/active',expected:false});
  assert.throws(()=>plan({...options,path:'/active'}),/either/);
  assert.throws(()=>plan({...options,checks:undefined}),/either/);
  assert.throws(()=>plan({...options,checks:[{path:'/label',expected:'a',from:1}]}),/Numeric/);
});
