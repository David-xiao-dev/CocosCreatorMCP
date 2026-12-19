'use strict';
const {randomUUID,createHash}=require('crypto');
const {fork}=require('child_process');
const path=require('path');
const fs=require('fs');

function createAnalysis({project,dispatch,compiler}){
  const jobs=new Map();
  let previous,epoch=0;
  function cancel(jobId){
    const job=jobs.get(jobId);
    if(job)job('cancelled');
    return {jobId,cancelled:!!job};
  }
  function dispose(){
    epoch++;previous=undefined;
    for(const id of jobs.keys())cancel(id);
  }
  async function analyze(p,patch){
    const root=project(),jobId=p.jobId||randomUUID(),start=epoch;
    if(jobs.has(jobId))throw Error('Project analysis job already running.');
    let modulePath=compiler||require.resolve('typescript');
    const unpacked=modulePath.replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
    if(fs.existsSync(unpacked))modulePath=unpacked;
    const result=await new Promise((resolve,reject)=>{
      const child=fork(path.join(__dirname,'project-worker.cjs'),[],{
        cwd:root,execArgv:[],windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],
        env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}
      });
      let stderr='',reply,failure;
      child.stderr.on('data',b=>{stderr=(stderr+b).slice(-600)});
      function stop(error){
        failure??=error;
        if(!child.killed)child.kill();
      }
      const timer=setTimeout(()=>stop('timed out'),p.timeoutMs||20000);
      jobs.set(jobId,stop);
      child.once('error',e=>{failure??=e.message});
      child.once('message',msg=>{reply=msg});
      child.once('close',code=>{
        clearTimeout(timer);
        jobs.delete(jobId);
        const error=failure||reply?.error||(!reply?.result && 'worker exited '+code+' '+stderr);
        if(error)reject(Error('Project analysis '+error));
        else resolve(reply.result);
      });
      child.send({root,compiler:modulePath,asset:p.asset,mode:p.mode,patch,previous:previous?.root===root?previous.entries:undefined},e=>{if(e)stop(e.message)});
    });
    if(epoch!==start||root!==project())throw Error('Project changed during analysis. Query again.');
    if(!patch)previous={root,entries:result.entries};
    const {report,diagnostics,issues}=result;
    const token=createHash('sha256').update(JSON.stringify([root,report.revision,p.asset,p.mode,epoch])).digest('hex');
    const [id,offset]=p.cursor?.split(':')||[token,'0'];
    if(id!==token || !/^\d+$/.test(offset))throw Error('Stale project cursor. Repeat the first page.');
    const begin=Number(offset),end=begin+(p.limit||50);
    const next=end<issues.length+diagnostics.length?token+':'+end:null;
    const output={...report,diagnostics:diagnostics.slice(begin,end),
      issues:issues.slice(Math.max(0,begin-diagnostics.length),Math.max(0,end-diagnostics.length)),next};
    if(p.mode==='project' && !patch && !begin){
      output.registration=[];
      for(const c of report.classes?.slice(0,10)||[]){
        try{
          const s=await dispatch('script.status',{className:c.name,asset:p.asset});
          output.registration.push({name:c.name,registered:s.registered,owner:s.scriptUuid,missingMethods:c.methods.filter(k=>!s.methods?.includes(k))});
        }catch(error){output.registration.push({name:c.name,error:error.message})}
      }
      const logs=await dispatch('editor.logs',{level:'error',limit:10});
      output.creatorErrors=logs.logs.filter(l=>/\.ts\b|compil/i.test(l.message)).map(l=>({time:l.time,message:String(l.message).slice(0,300)}));
    }
    return output;
  }
  return {analyze,cancel,dispose,invalidate(){epoch++}};
}
module.exports={createAnalysis};
