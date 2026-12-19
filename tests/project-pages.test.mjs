import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {operations} from '../src/operations.mjs';
import {createPages} from '../extension/scene-pages.cjs';
import {scan} from '../extension/project-index.cjs';
import {compact,preflight} from '../extension/workflow.cjs';
import {catalog} from '../scripts/generate-catalog.mjs';

const tree=()=>({uuid:'root',children:[{uuid:'a',name:'A'},{uuid:'b',name:'B'}]});
test('Existing tree requests do not opt in to flat pages',()=>{
  assert.deepEqual(operations.get('scene.tree').schema.parse({}),{});
  assert.deepEqual(operations.get('scene.tree').schema.parse({uuid:'a'}),{uuid:'a'});
  assert.throws(()=>preflight([{id:'bad',op:'component.properties',params:{component:'cc.Label'}}],catalog),/node/);
});
test('Reparenting, deletion and inserted siblings reconstruct from pages',()=>{
  const c=createPages(),t=tree(),p={limit:1,fields:['name']};
  const start=c.page(t,p,'project');
  assert.equal(c.page(t,{...p,cursor:start.next},'project').nodes[0].uuid,'a');
  t.children=[{uuid:'c',name:'C',children:[t.children[1]]}];
  const delta={...p,since:start.revision};
  const a=c.page(t,delta,'project'),b=c.page(t,{...delta,cursor:a.next},'project');
  assert.equal(b.nodes[0].parent,'c');
  assert.deepEqual(c.page(t,{...delta,cursor:b.next},'project').removed,['a']);
  assert.throws(()=>c.page(t,{...p,cursor:start.next},'project'),/cursor/);
});
test('Cursor and revision never mix projects, field sets or invalidated scenes',()=>{
  const c=createPages(),t=tree(),p={limit:1},first=c.page(t,p,'one');
  assert.throws(()=>c.page(t,{...p,cursor:first.next},'two'),/cursor/);
  assert.throws(()=>c.page(t,{...p,fields:['path'],since:first.revision},'one'),/revision/);
  c.invalidate();
  assert.throws(()=>c.page(t,{...p,cursor:first.next},'one'),/cursor/);
  assert.throws(()=>c.page(t,{...p,since:first.revision},'one'),/revision/);
});
test('Pages are complete beyond 20 rows and structural limits fail explicitly',()=>{
  const c=createPages(),t={uuid:'s',children:Array.from({length:50},(_,i)=>({uuid:String(i)}))};
  assert.equal(compact('scene.tree',c.page(t,{limit:50},'p')).nodes.length,50);
  assert.throws(()=>c.page({uuid:'s',children:[t]}, {}, 'p'),/duplicate/);
  let deep=t;
  for(let i=0;i<102;i++)deep={uuid:'d'+i,children:[deep]};
  assert.throws(()=>c.page(deep,{},'p'),/100 levels/);
});
test('Index resolves compressed script IDs, locates missing assets and refreshes after metadata changes',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'creator-scan-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'assets'));
  const write=(f,d)=>fs.writeFileSync(path.join(root,'assets',f),JSON.stringify(d));
  write('script.txt','');
  write('script.txt.meta',{uuid:'dded57f9-79dc-42a6-a371-58d1b58d8564'});
  write('Shop.prefab',[{__type__:'cc.Node',_name:'Shop'},{__type__:'dded5f5edxCpqNxWNG1jYVk',node:{__id__:0},icon:{__uuid__:'icon'}}]);
  const a=scan(null,root);
  assert.deepEqual(a.edges,[['assets/script.txt','assets/Shop.prefab']]);
  assert.equal(a.issues.length,1);
  assert.equal(a.issues[0].node,'Shop');
  write('img.png','');
  write('img.png.meta',{uuid:'icon'});
  const b=scan(null,root,a.entries);
  assert.equal(b.scanned.reused,2);
  assert.equal(b.issues.length,0);
  fs.unlinkSync(path.join(root,'assets/img.png'));
  const missing=scan(null,root,b.entries);
  assert.equal(missing.issues.length,1);
  assert.notEqual(missing.digest,b.digest);
});
