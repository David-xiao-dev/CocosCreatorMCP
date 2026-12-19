import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { BridgeClient } from '../src/client.mjs';
import { contained, sha } from '../extension/resource-store.cjs';
const [runId,projectArg,serial] = process.argv.slice(2);
if(!/^[\da-f-]{36}$/.test(runId||'') || (serial && !/^[\w.:-]+$/.test(serial))) throw Error('Use android:debug -- runId [project] [deviceSerial]');
const project = fs.realpathSync(projectArg || fileURLToPath(new URL('../test-project',import.meta.url)));
const client = new BridgeClient(project);
const state = (await client.call('build.status',{runId})).result;
if(state.platform!=='android' || state.state!=='success') throw Error('An exported Android project is required.');
const cwd=contained(project,path.join(project,'build','cocos-mcp','android-'+runId,'proj'));
const windows=process.platform==='win32';
const stage = windows && cwd.length>75 ? fs.mkdtempSync(path.join(os.tmpdir(),'cc-')) : null;
const args=['assembleDebug','--no-daemon','--max-workers=4','--console=plain'];
if(stage) {
  fs.copyFileSync(new URL('./android-stage.gradle',import.meta.url),path.join(stage,'stage.gradle'));
  args.push('--init-script','"%COCOS_MCP_CMAKE_STAGE%\\stage.gradle"');
}
try {
  execFileSync(windows?'cmd.exe':'gradle',[...(windows?['/d','/c','gradle.bat']:[]),...args],{
    cwd,windowsVerbatimArguments:windows,stdio:'inherit',timeout:1800000,env:stage?{...process.env,COCOS_MCP_CMAKE_STAGE:stage}:process.env
  });
} finally {
  if(stage && path.dirname(stage)===path.resolve(os.tmpdir()) && path.basename(stage).startsWith('cc-'))fs.rmSync(stage,{recursive:true,force:true});
}
const dir=contained(cwd,path.join(cwd,'build','CocosMCP','outputs','apk','debug'));
const packages=fs.readdirSync(dir).filter(f=>f.endsWith('.apk'));
if(packages.length!==1) throw Error('Expected one debug APK.');
const apk=contained(dir,path.join(dir,packages[0]));
const data=fs.readFileSync(apk);
if(data.readUInt32LE()!==0x04034b50) throw Error('Invalid APK header.');
const report={runId,workflowTaskId:state.workflowTaskId,platform:'android',kind:'debug-apk',deviceVerified:false,bytes:data.length,sha256:sha(data),deviceChecked:false};
if(serial) {
  const adb=(...args)=>execFileSync('adb',['-s',serial,...args],{encoding:'utf8',timeout:120000}).trim();
  if(adb('get-state')!=='device') throw Error('Device unavailable.');
  const metadata=JSON.parse(fs.readFileSync(contained(dir,path.join(dir,'output-metadata.json')),'utf8'));
  const id=metadata.applicationId;
  if(!/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(id)) throw Error('Invalid Android application ID.');
  if(!adb('install',apk).includes('Success')) throw Error('Installation failed. Existing apps are preserved.');
  adb('shell','monkey','-p',id,'-c','android.intent.category.LAUNCHER','1');
  await new Promise(resolve=>setTimeout(resolve,5000));
  const pid=adb('shell','pidof',id);
  if(!pid) throw Error('Application process missing after startup.');
  Object.assign(report,{deviceChecked:true,model:adb('shell','getprop','ro.product.model'),os:adb('shell','getprop','ro.build.version.release'),scope:'Process alive after 5s only'});
}
const folder=contained(project,path.join(project,'local','cocos-mcp','build-runs'));
fs.writeFileSync(path.join(folder,runId+'.device-'+Date.now()+'.json'),JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify(report,null,2));
