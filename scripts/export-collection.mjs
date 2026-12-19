import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {zip} from './zip.mjs';
const [project,...ids]=process.argv.slice(2);
if(!project)throw Error('Pass Collection project and optional Web or mini-game run IDs.');
const out=new URL('../artifacts/versions/v2.0.0/',import.meta.url);
await fs.mkdir(out,{recursive:true});
async function pack(dir,files,filename,prefix=''){
  const entries=[];
  for(const raw of files){
    const full=path.join(dir,raw);
    if(!(await fs.lstat(full)).isFile())continue;
    entries.push({name:prefix+raw.replaceAll('\\','/'),data:await fs.readFile(full)});
  }
  const target=new URL(filename+'.zip',out);
  await fs.writeFile(target,zip(entries));
  console.log(filename,entries.length);
}
const assets=await fs.readdir(path.join(project,'assets'),{recursive:true});
assert.ok(assets.includes('CollectionGame.ts')&&assets.includes('InventoryDemo.scene'));
await pack(project,['package.json','settings/v2/packages/project.json',...assets.map(f=>'assets/'+f)],'Collection','Collection/');
for(const id of ids){
  assert.match(id,/^[a-f0-9-]{36}$/);
  const {outputName,platform}=JSON.parse(await fs.readFile(path.join(project,'local/cocos-mcp/build-runs',id+'.json')));
  const web=['web-mobile','web-desktop'].includes(platform);
  assert.ok(web||['wechatgame','bytedance-mini-game'].includes(platform));
  assert.equal(outputName,(web?'web':platform)+'-'+id);
  const dir=path.join(project,'build/cocos-mcp',outputName);
  const files=await fs.readdir(dir,{recursive:true});
  assert.ok(files.includes(web?'index.html':'game.js'));
  await pack(dir,files,'Collection-'+platform);
}
