import fs from 'node:fs/promises';
import path from 'node:path';
import {zip} from './zip.mjs';
const project=process.argv[2],runId=process.argv[3];
if(!project||!runId?.match(/^[0-9a-f-]{36}$/))throw Error('Supply project and Web build runId.');
const out=new URL('../artifacts/versions/v1.8.0/',import.meta.url);
await fs.mkdir(out,{recursive:true});
const files=[];
for(const f of ['package.json','tsconfig.json','settings/v2/packages/project.json'])files.push(f);
for(const name of ['InventoryDemo.scene','InventoryActions.ts','InventoryItem.prefab','Chime.wav','Idle.anim','Use.anim','Tide.animgraph','Tideheart.glb','Plinth.glb','RelicDisplay.ts']){
  files.push('assets/'+name,'assets/'+name+'.meta');
}
files.push('assets/InventoryArt.meta');
for(const image of ['Amber','Cabinet','Ledger','Night','Prism','Purse','reference']){
  files.push('assets/InventoryArt/'+image+'.png','assets/InventoryArt/'+image+'.png.meta');
}
const entries=[];
for(const name of files)entries.push({name:'InventoryDemo/'+name,data:await fs.readFile(path.join(project,name))});
await fs.writeFile(new URL('Showcase.zip',out),zip(entries));
const web=path.join(project,'build','cocos-mcp','web-'+runId);
const build=[];
for(const name of await fs.readdir(web,{recursive:true})){
  const file=path.join(web,name);
  const stat=await fs.lstat(file);
  if(stat.isFile()&&!name.endsWith('.map'))build.push({name:name.replaceAll('\\','/'),data:await fs.readFile(file)});
}
if(!build.some(f=>f.name==='index.html'))throw Error('Missing index.html');
await fs.writeFile(new URL('Showcase-Web.zip',out),zip(build));
console.log('Exported',entries.length,'project and',build.length,'web files.');
