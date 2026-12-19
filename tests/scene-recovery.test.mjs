import test from 'node:test';
import assert from 'node:assert/strict';
import { differences } from '../extension/scene-recovery.cjs';
import { createRecovery } from '../extension/scene-recovery.cjs';
import { createRecords } from '../extension/task-store.cjs';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

test('modified checkpoint cannot create a scene, even when it has a valid envelope',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cocos-scene-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=()=>root;
  const checkpointId=randomUUID();
  const records=createRecords(project,'scene-checkpoints');
  records.save(checkpointId,{state:{digest:'original'},data:[{changed:true}],backupIds:[]},true);
  let calls=0;
  const recovery=createRecovery({project,request:()=>{calls++}});
  await assert.rejects(recovery.restore({checkpointId,url:'db://assets/Copy.scene',dryRun:false}),/content changed/);
  assert.equal(calls,0);
});

test('scene recovery reports missing, changed, added objects and resource conflicts',()=>{
  const before={uuid:'scene',url:'db://assets/Main.scene',revision:'a',digest:'x',
    objects:[{id:'root',type:'cc.Scene',digest:'same',fields:{_children:'1'}},{id:'old',type:'cc.Node',digest:'old',fields:{_name:'a'}}],
    assets:{asset:{url:'db://assets/a.png',revision:'one'}}};
  const after={uuid:'scene',url:'db://assets/Main.scene',revision:'b',digest:'y',
    objects:[{id:'root',type:'cc.Scene',digest:'changed',fields:{_children:'2'}},{id:'new',type:'cc.Node',digest:'new',fields:{_name:'b'}}],
    assets:{asset:{url:'db://assets/a.png',revision:'two'}}};
  const found=differences(before,after);
  assert.ok(found.some(c=>c.kind==='missing'&&c.id==='old'));
  assert.ok(found.some(c=>c.kind==='added'&&c.id==='new'));
  assert.ok(found.some(c=>c.kind==='property'&&c.id==='root'));
  assert.ok(found.some(c=>c.kind==='resource'&&c.uuid==='asset'));
  assert.ok(found.some(c=>c.kind==='revision'));
});

test('scene recovery does not treat changed project or URL as a clean match',()=>{
  const before={uuid:'scene',url:'db://assets/Main.scene',revision:'a',digest:'x',objects:[],assets:{}};
  const after={uuid:'other',url:'db://assets/Other.scene',revision:'a',digest:'x',objects:[],assets:{}};
  const found=differences(before,after);
  assert.deepEqual(found.slice(0,2).map(c=>c.kind),['uuid','url']);
});
