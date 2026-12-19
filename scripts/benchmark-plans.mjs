import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const project=process.argv[2];
if(!project)throw Error('Supply path to the project and task ID.');
const {encode}=await import('../artifacts/token-meter/node_modules/gpt-tokenizer/cjs/encoding/o200k_base.js');
const client=new Client({name:'runtime-meter',version:'1'});
const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../src/server.mjs',import.meta.url)),'--project',project]});

const report={encoding:'o200k_base',unit:'tokens',measurements:{}};
async function measure(name,args){
  const r=await client.callTool({name,arguments:args});
  const text=r.content[0].text;
  assert.ok(!r.isError,text);
  const input=encode(JSON.stringify({name,arguments:args})).length;
  const output=encode(text).length;
  return {input,output,total:input+output};
}
await client.connect(transport);
try {
  const taskId=process.argv[3];
  for(const details of [false,true])report.measurements[details?'details':'summary']=await measure('cocos_execute',{steps:[{id:'r',op:'workflow.report',params:{taskId,details}}]});
  console.log(report);
  const dir=new URL('../artifacts/versions/v2.0.0/',import.meta.url);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(new URL('tokens.json',dir),JSON.stringify(report,null,2));
} finally {await client.close();}
