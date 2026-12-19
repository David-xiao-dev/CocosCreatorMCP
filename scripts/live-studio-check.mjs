import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BridgeClient } from '../src/client.mjs';
const arg = process.argv.indexOf('--project');
const client = new BridgeClient(arg < 0 ? fileURLToPath(new URL('../test-project', import.meta.url)) : process.argv[arg+1]);
const call = async (op, params = {}) => (await client.call(op, params)).result;
assert.equal((await call('scene.tree')).name, 'MCP_InteractiveDemo', 'Run npm run demo:interactive in test-project first.');
const { windowId } = await call('preview.open', { testEvidence:false, width:1100,height:800 });
const run = (op,p={})=>call(op,{windowId,...p});
const status = expected=>run('runtime.waitFor',{node:'Status',path:'/label',expected});
const report={};
try {
  await status('Ready · click a button');
  assert.ok((await run('runtime.tree')).nodes.some(n=>n.name==='PlayButton'));
  const {baselineId}=await run('ui.capture');
  for(const [button,text] of [['PlayButton','Playing · score 1'],['SettingsButton','Settings opened'],['InventoryButton','Inventory opened · 6 slots']]) {
    await run('runtime.clickNode',{node:button});
    report[button]=await status(text);
  }
  await new Promise(resolve=>setTimeout(resolve,350));
  report.diff=await run('ui.compare',{baselineId,maxRatio:1});
  assert.ok(report.diff.changed>0);
  const check = { id:'check', op:'ui.compare', params:{windowId,baselineId,maxRatio:0}, output:'none' };
  const after = (await call('events')).latest;
  const stopped = await client.call('workflow.execute', { steps:[check,{ id:'save', op:'scene.save' }] });
  assert.equal(stopped.result.failed?.code,'ASSERTION_FAILED');
  assert.deepEqual(stopped.result.skipped,['save']);
  assert.ok(stopped.result.failed.evidence.ratio > 0);
  const sequence = (await call('events',{after})).events.filter(e=>e.type==='workflow.step').map(e=>[e.data.op,e.data.state]);
  assert.deepEqual(sequence,[['ui.compare','running'],['ui.compare','failed']]);
  const recovered = await call('operation.result',{requestId:stopped.requestId});
  assert.equal(recovered.result.resumeId,stopped.result.resumeId);
  const warning = await call('workflow.execute',{steps:[{...check,onCheckFailure:'report'},{id:'next',op:'status',output:'none'}]});
  assert.equal(warning.ok,true);
  assert.equal(warning.completed,2);
  assert.equal(warning.failedChecks.length,1);
  report.acceptance={sequence,stopped,recovered,warning};
  console.log('PASS changed pixels stop save, report continues, recovery matches checkpoint');
  report.performance=await run('runtime.performance');
  report.sizes=await run('ui.adaptationTest',{nodes:['PlayButton'],sizes:[{width:960,height:540},{width:640,height:920}],sizeTolerance:2});
  assert.ok(report.sizes.passed,JSON.stringify(report.sizes));
  console.log('PASS real preview clicks and label changes without demo DOM evidence, pixel changes, viewport samples');
  report.passed=true;
} finally {
  await run('preview.close');
  const dir=new URL('../artifacts/',import.meta.url);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(new URL('live-studio-check.json',dir),JSON.stringify(report,null,2));
}
