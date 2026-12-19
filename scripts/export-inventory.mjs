import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { zip } from './zip.mjs';
const index = process.argv.indexOf('--project');
if (index<0 || !process.argv[index+1]) throw Error('Use --project <inventory demo project>.');
const project=path.resolve(process.argv[index+1]);
const {version}=JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url)));
const output=new URL('../artifacts/versions/v'+version+'/',import.meta.url);
const entries=[];
function add(name,data){entries.push({name:'InventoryDemo/'+name,data:Buffer.from(data)})}
add('package.json',JSON.stringify({name:'InventoryDemo',uuid:randomUUID(),version:'1.0.0',creator:{version:'3.8.8'}},null,2));
add('settings/v2/packages/project.json',JSON.stringify({__version__:'1.0.6',general:{designResolution:{width:1280,height:720,fitWidth:true,fitHeight:true}}}));
add('tsconfig.json',JSON.stringify({extends:'./temp/tsconfig.cocos.json',compilerOptions:{strict:false}}));
const scene=JSON.parse(await fs.readFile(path.join(project,'assets/InventoryDemo.scene'),'utf8'));
for (const entry of scene) if(entry.__type__==='cc.SkyboxInfo'){
  for(const key of ['_envmapHDR','_envmap','_envmapLDR'])entry[key]=null;
  entry._enabled=false;
}
add('assets/InventoryDemo.scene',JSON.stringify(scene,null,2));
const design=JSON.parse(await fs.readFile(new URL('../examples/inventory/design.json',import.meta.url)));
const art=[design.reference,...design.layers.map(l=>l.sprite).filter(Boolean)];
for(const file of ['assets/InventoryDemo.scene.meta','assets/InventoryArt.meta',...['assets/InventoryItem.prefab','assets/InventoryActions.ts',...art.map(x=>x.slice(5))].flatMap(s=>[s,s+'.meta'])]){
  add(file,await fs.readFile(path.join(project,file)));
}
await fs.mkdir(output,{recursive:true});
await fs.writeFile(new URL('InventoryDemo.zip',output),zip(entries));
console.log('Exported',entries.length,'project files');
