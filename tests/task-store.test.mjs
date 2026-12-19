import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRecords } from '../extension/task-store.cjs';

async function project(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cocos-task-store-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({uuid:'12345678-1234-4234-8234-123456789abc'}));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}

test('task records use atomic replacement, retain previous data and reject corruption',async t=>{
  const root=await project(t), records=createRecords(()=>root,'tasks');
  const id='12345678-1234-4234-8234-123456789abd';
  records.save(id,{state:'started',steps:[{id:'a'}]},true);
  assert.deepEqual(records.read(id).steps,[{id:'a'}]);
  records.save(id,{state:'completed',steps:[{id:'a',state:'completed'}]});
  assert.equal(records.read(id).state,'completed');
  const file=path.join(root,'local/cocos-mcp/tasks',id+'.json');
  await fs.writeFile(file, '{"broken":');
  assert.throws(()=>records.read(id),/Corrupt/);
  const previous=JSON.parse(await fs.readFile(file+'.prev','utf8'));
  assert.equal(previous.data.state,'started');
  await fs.copyFile(file+'.prev',file);
  assert.equal(records.read(id).state,'started');
});

test('task records refuse project identity changes and unknown formats',async t=>{
  const root=await project(t), records=createRecords(()=>root,'tasks');
  const id='12345678-1234-4234-8234-123456789abe';
  records.save(id,{state:'queued'},true);
  const file=path.join(root,'local/cocos-mcp/tasks',id+'.json');
  const content=JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file,JSON.stringify({...content,version:2}));
  assert.throws(()=>records.read(id),/Unsupported recovery format/);
  await fs.writeFile(file,JSON.stringify({...content,data:{state:'completed'}}));
  assert.throws(()=>records.read(id),/checksum mismatch/);
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({uuid:'22345678-1234-4234-8234-123456789abc'}));
  assert.throws(()=>records.read(id),/identity changed/);
});
