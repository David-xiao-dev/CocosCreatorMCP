'use strict';
const { randomUUID } = require('crypto');
const { createRecords } = require('./task-store.cjs');
const { identifiers } = require('./operation-results.cjs');
const { preflight, isRef, resolve, validate, compilePlan, pointer } = require('./workflow.cjs');
const { sha } = require('./resource-store.cjs');
const digest = v => sha(JSON.stringify(v));
const checks = new Set(['workflow.assert','runtime.assert','runtime.waitFor','ui.compare','ui.adaptationTest']);
const scalar = v => typeof v==='boolean'||Number.isFinite(v)||v===null ? v : undefined;
function evidence(e) {
  if (!e) return;
  const values = (e.checks || [e]).filter(c=>c.passed!==true).slice(0,3);
  return values.map(c=>({ actual:scalar(c.actual),expected:scalar(c.expected),ratio:scalar(c.ratio),unavailable:c.unavailable===true||undefined }));
}

const active = new Set(['queued','running','pausing','cancelling']);
const replayable = new Set(['node.create','node.reparent','node.duplicate','node.remove','node.resolve',
  'node.inspect','component.add','component.remove','script.attach','scene.save','scene.tree',
  'scene.checkpoint','scene.restore','scene.saveAs','prefab.create','prefab.instantiate','prefab.apply',
  'prefab.inspect','prefab.validate','asset.info','workflow.assert','ui.compare','ui.adaptationTest']);
function planStep(step) {
  const { id, op, output, onCheckFailure } = step;
  const params = step.params || {};
  const retain = replayable.has(op) && JSON.stringify(params).length < 16384 &&
    !(op === 'workflow.assert' && [params.actual,params.expected].some(v=>typeof v === 'string'));
  return { id, op, output, onCheckFailure, params:retain ? params : undefined, needsInput:!retain, state:'pending', attempts:0 };
}
function receipt(op, r) {
  if (!r || r.dryRun) return;
  if (op.startsWith('build.') && r.runId) {
    const {runId,platform,state,kind,artifactVerified,deviceVerified,digest}=r;
    return {runId,platform,state,kind,artifactVerified,deviceVerified,digest};
  }
  if (checks.has(op) && op!=='ui.compare') return {passed:r.passed,actual:scalar(r.actual),stableFrames:r.stableFrames};
  if (op === 'scene.checkpoint') return { checkpointId:r.checkpointId, uuid:r.uuid };
  if (op === 'scene.restore') return { uuid:r.uuid, url:r.url };
  if (op === 'component.add') return { uuid:r.uuid };
  if (op === 'script.attach') return { node:r.node, component:r.component };
  if (op.startsWith('prefab.') || op === 'asset.info') {
    return { node:r.node, assetUuid:r.assetUuid, asset:r.asset, revision:r.revision, backupId:r.backupId, uuid:r.uuid, url:r.url };
  }
  if (op === 'ui.compare') return { passed:r.passed, ratio:r.ratio };
  return identifiers(op, r);
}
function publicStep({params,accept,inputsHash,...step}) { return step; }
function brief(t, details = false) {
  const { taskId, requestId, state, updatedAt, createdAt, failed, checkpointIds, backupIds } = t;
  return { taskId, requestId, state, createdAt, updatedAt, failed, checkpointIds, backupIds,
    completed:t.steps.filter(s=>s.state === 'completed').length, total:t.steps.length,
    ...(t.name ? {name:t.name,required:t.steps.filter(s=>s.required).length,
      verified:t.steps.filter(s=>s.required && s.verified).length,elapsedMs:t.elapsedMs,
      current:t.steps.find(s=>s.state==='started')?.id} : {}),
    ...(details ? { steps:t.steps.map(publicStep) } : {}) };
}
function createTasks({ project, catalog, batch, check, recovery, buildReceipt }) {
  const store = createRecords(project, 'tasks');
  const live = new Map();
  let stopped=false;
  function save(t, create = false) {
    t.updatedAt = Date.now();
    store.save(t.taskId, t, create);
  }
  function read(id) {
    const t = store.read(id);
    if (!live.has(id) && active.has(t.state)) {
      const pending = t.steps.find(s=>s.state === 'started');
      if (pending) {
        pending.state = 'unknown';
        t.failed = { id:pending.id, op:pending.op, code:'MISSING_RECEIPT' };
      }
      t.state = pending ? 'unknown' : t.steps.every(s=>s.state==='completed') ? 'completed' : 'interrupted';
      save(t);
    }
    return t;
  }
  function report({taskId,details,offset=0,limit=20}) {
    const t=read(taskId);
    const {budgetMs,maxRetries,retries}=t;
    const builds=t.steps.filter(s=>s.op.startsWith('build.')&&s.result?.runId).map(s=>{
      try { return {...s.result,...buildReceipt?.(s.result.runId,taskId)}; }
      catch { return {...s.result,manifestUnavailable:true}; }
    });
    return {...brief(t),budgetMs,maxRetries,retries,...(builds.length?{builds}:{}),
      ...(details?{offset,steps:t.steps.slice(offset,offset+limit).map(publicStep)}:{})};
  }
  function history({ taskId, state, offset=0, limit=10 }) {
    if (taskId) return brief(read(taskId), true);
    const rows = store.ids().map(id=>{
      try { return brief(read(id)); }
      catch(error) { return { taskId:id, state:'corrupt', error:error.message }; }
    }).filter(t=>!state || t.state===state).sort((a,b)=>b.updatedAt-a.updatedAt);
    return { total:rows.length, tasks:rows.slice(offset,offset+limit) };
  }
  function cleanup({ taskId, retentionDays, dryRun }) {
    const selected = [], skipped = [];
    for (const id of taskId ? [taskId] : store.ids()) {
      let task;
      try { task = read(id); } catch { skipped.push({taskId:id,reason:'unreadable'}); continue; }
      if (live.has(id) || active.has(task.state) || ['unknown','paused'].includes(task.state) ||
          (!taskId && task.updatedAt > Date.now()-retentionDays*86400000)) {
        skipped.push({taskId:id,reason:task.state}); continue;
      }
      selected.push(id);
    }
    if (!dryRun) for (const id of selected) store.remove(id);
    return { dryRun, selected, skipped, backupsPreserved:true };
  }
  function enqueue(p, requestId, plan) {
    preflight(p.steps,catalog);
    if (p.steps.some(s=>['workflow.resume','workflow.cancel','workflow.cleanup','workflow.submit','workflow.pause'].includes(s.op))) {
      throw new Error('Task control operations require a non-persistent batch.');
    }
    const t = { taskId:randomUUID(), requestId, createdAt:Date.now(), state:'queued',
      steps:p.steps.map(planStep), checkpointIds:[], backupIds:[], warnings:[] };
    if(plan) {
      const {name,budgetMs,maxRetries,pauseAfter,ordered}=plan;
      Object.assign(t,{name,budgetMs,maxRetries,pauseAfter,elapsedMs:0,retries:0});
      t.steps.forEach((s,i)=>{
        const {dependsOn,phase,accept}=ordered[i];
        Object.assign(s,{dependsOn,phase,required:!!accept||checks.has(s.op),inputsHash:digest(p.steps[i].params)});
        if (accept) s.accept={path:accept.path,hash:digest(accept.equals)};
      });
    }
    save(t,true);
    live.set(t.taskId,t);
    return t.taskId;
  }
  async function submit(p,schedule) {
    const {ordered,steps}=compilePlan(p,catalog);
    for (const s of steps) await check(s.op,s.params,true);
    if (p.dryRun!==false) return {dryRun:true,plan:ordered.map(({id,op,phase,dependsOn,accept})=>
      ({id,op,phase,dependsOn,required:!!accept||checks.has(op)}))};
    if(stopped) throw Error('Extension unloading.');
    const taskId=enqueue({steps},undefined,{...p,ordered});
    const task=live.get(taskId);
    const queued=brief(task);
    Promise.resolve().then(()=>schedule(()=>run(task,steps))).catch(error=>{
      if (live.delete(taskId)) {
        task.state='failed';
        task.failed={code:'QUEUE_FAILED'};
        save(task);
      }
      console.error('[Cocos MCP] task stopped',taskId,error.code||'TASK_ERROR');
    });
    return queued;
  }
  function pause(id) {
    const t=live.get(id)||read(id);
    if (['queued','running'].includes(t.state)) {
      t.state='pausing';
      save(t);
    }
    return {taskId:id,state:t.state};
  }
  function cancel(id) {
    const stored = read(id);
    const t = live.get(id)||stored;
    if (!['queued','running','pausing','paused'].includes(t.state)) return { taskId:id, state:stored.state };
    t.state = ['queued','paused'].includes(t.state) ? 'cancelled' : 'cancelling';
    save(t);
    return { taskId:id, state:t.state };
  }
  async function run(t, steps, prior = new Map(), capture) {
    const taskId = t.taskId;
    let current, started=Date.now();
    function tick() {
      const now=Date.now();
      t.elapsedMs=(t.elapsedMs||0)+Math.max(0,now-started);
      started=now;
    }
    function boundary() {
      tick();
      if (['cancelling','cancelled'].includes(t.state)) throw Object.assign(new Error('Task cancelled before next step.'),{code:'CANCELLED'});
      if (stopped||t.state==='pausing') throw Object.assign(Error('Paused before next step.'),{code:'PAUSED'});
      if (t.elapsedMs>=t.budgetMs) throw Object.assign(Error('Task time budget exhausted.'),{code:'BUDGET_EXCEEDED'});
    }
    const journal = {
      async start(step,params) {
        boundary();
        current = t.steps.find(s=>s.id===step.id);
        current.startedAt=Date.now();
        const target=params.uuid||params.node||params.url;
        if (!step.op.startsWith('editor.') && typeof target==='string' && /^(db:\/\/assets\/[^?#\n]{1,250}|[\w+/@-]{1,100})$/.test(target)) current.target=target;
        current.state = 'started';
        current.attempts++;
        save(t);
      },
      async complete(step, result, params) {
        const item = receipt(step.op,result);
        if (item?.checkpointId) t.checkpointIds.push(item.checkpointId);
        if (result?.backupId && !step.op.startsWith('editor.') && /^[\da-f-]{36}$/i.test(result.backupId)) t.backupIds.push(result.backupId);
        const operation = catalog.find(o=>o.action===step.op);
        if (!operation.readOnly && !result?.dryRun) {
          t.baseline = await recovery.fingerprint(t.baseline, params, item, step.op);
        }
        if (step.onCheckFailure==='report' && result?.passed===false) t.warnings.push({id:step.id,op:step.op,code:'ASSERTION_FAILED'});
        current.result = item;
        current.durationMs=Date.now()-current.startedAt;
        if (current.required) {
          let actual;
          try { actual=current.accept ? pointer(result,current.accept.path) : result?.passed; } catch {}
          current.verified=!result?.dryRun && (!checks.has(step.op)||result?.passed===true) &&
            (!current.accept||actual!==undefined && digest(actual)===current.accept.hash);
          if (!current.verified) {
            current.applied=!operation.readOnly && !result?.dryRun;
            throw Object.assign(Error('Acceptance condition failed.'),{code:'ASSERTION_FAILED',evidence:{actual:scalar(actual)}});
          }
        }
        current.state = 'completed';
        tick();
        if (t.pauseAfter===step.id && t.state==='running') t.state='pausing';
        save(t);
        current = undefined;
      }
    };
    live.set(taskId,t);
    try {
      if (t.state === 'cancelled') return {ok:false,taskId,state:t.state,completed:0,steps:[],failed:{code:'CANCELLED',error:'Cancelled in queue.'},skipped:steps.map(s=>s.id)};
      if (t.state!=='pausing' && t.state!=='cancelling') t.state='running';
      delete t.failed;
      save(t);
      if (!t.baseline) {
        t.baseline = await recovery.fingerprint();
        save(t);
      }
      const result = await batch({steps},{journal,prior,capture,priorChecks:t.warnings,taskId});
      tick();
      if (!result.ok) {
        const { id, op, code } = result.failed;
        const uncertain = current && !current.applied && !catalog.find(o=>o.action===op)?.readOnly && op!=='ui.adaptationTest';
        const control = !current && ['PAUSED','CANCELLED'].includes(code);
        t.state = control ? code.toLowerCase() : uncertain ? 'unknown' : 'failed';
        if (!control) {
          t.failed = {id,op,code:['ASSERTION_FAILED','BUDGET_EXCEEDED'].includes(code)?code:'STEP_FAILED',
            evidence:evidence(result.failed.evidence)};
          const signature=digest(t.failed);
          t.repeated=t.lastFailure===signature ? (t.repeated||0)+1 : 0;
          t.lastFailure=signature;
        }
        if (current) {
          current.durationMs=Date.now()-current.startedAt;
          current.state = uncertain ? 'unknown' : 'failed';
        }
      } else t.state='completed';
      save(t);
      return {...result,taskId,state:t.state,skippedCompleted:prior.size,
        recovery:result.ok ? undefined : 'Inspect workflow.history and preview workflow.resume using taskId before continuing.'};
    } catch(error) {
      t.state = current ? 'unknown' : 'failed';
      if (current) current.state='unknown';
      t.failed={code:'TASK_ERROR',id:current?.id};
      save(t);
      throw error;
    } finally { live.delete(taskId); }
  }
  async function resume(p, capture) {
    const t = read(p.taskId);
    const prior = new Map();
    const conflicts = [], missing = [];
    if (stopped || live.has(p.taskId) || !['failed','interrupted','cancelled','paused'].includes(t.state)) conflicts.push({kind:'task',state:t.state,failed:t.failed});
    if (t.baseline) conflicts.push(...await recovery.compare(t.baseline));
    const pending = t.steps.find(s=>s.state!=='completed');
    if (pending?.applied) conflicts.push({kind:'writeAlreadyApplied',id:pending.id});
    if (t.elapsedMs>=t.budgetMs) conflicts.push({kind:'timeBudget'});
    if (t.state==='failed' && t.retries>=t.maxRetries) conflicts.push({kind:'retryBudget'});
    if (t.name && t.repeated>=2) conflicts.push({kind:'noImprovement'});
    if (p.failedId && pending?.id !== p.failedId) throw new Error('Failed step ID mismatch.');
    const steps = t.steps.map(s=>{
      const { id, op, output, onCheckFailure } = s;
      if (s.state==='completed') { prior.set(id,s.result); return {id,op,params:s.params || {}}; }
      const params = (s===pending && p.params) || (p.inputs && Object.hasOwn(p.inputs,id) && p.inputs[id]) || s.params;
      if (!params) missing.push(id);
      return {id,op,params,output,onCheckFailure};
    });
    if (!missing.length) {
      preflight(steps,catalog,prior);
      for (const step of steps.slice(prior.size)) {
        try {
          const params = resolve(step.params,prior,true);
          const schema = catalog.find(o=>o.action===step.op).inputSchema;
          validate(schema, params, { previous:new Map(steps.slice(0,steps.indexOf(step)).map(s=>[s.id,null])) });
          await check(step.op,params,true);
          function verifyRefs(value) {
            if (isRef(value)) {
              if (prior.has(value.$ref.split('#')[0]) && resolve(value,prior) === undefined) throw new Error('Prior output not retained.');
            } else if (value && typeof value==='object') Object.values(value).forEach(verifyRefs);
          }
          verifyRefs(step.params);
        } catch (error) { conflicts.push({kind:'input',id:step.id,error:error.message}); }
      }
    }
    const changes=steps.filter((s,i)=>i>=prior.size && s.params && t.steps[i].inputsHash && digest(s.params)!==t.steps[i].inputsHash)
      .map(s=>{
        const old=t.steps.find(item=>item.id===s.id).params;
        const fields=[...new Set([...Object.keys(old||{}),...Object.keys(s.params)])]
          .filter(key=>!old||JSON.stringify(old[key])!==JSON.stringify(s.params[key]));
        return {id:s.id,op:s.op,fields};
      });
    const review=t.name ? digest([t.taskId,t.updatedAt,t.retries,t.failed,pending?.id,steps]) : undefined;
    if (!p.dryRun && (t.name && (t.state==='failed'||changes.length)||p.review) && p.review!==review) conflicts.push({kind:'reviewRequired'});
    if (digest(read(p.taskId))!==digest(t)) conflicts.push({kind:'taskChanged'});
    const canResume = !conflicts.length && !missing.length;
    const preview = { taskId:t.taskId, dryRun:p.dryRun, canResume, conflicts, missing, completed:prior.size,
      reusable:[...prior].filter(([,value])=>value!==undefined).map(([id])=>id), next:pending?.id, state:t.state };
    if (p.dryRun) return {ok:true,...preview,review,changes};
    if (!canResume) return { ...preview,ok:false,steps:[],skipped:steps.slice(prior.size).map(s=>s.id),
      failed:{id:pending?.id,op:pending?.op,code:'RESUME_BLOCKED',error:'Inspect task conflicts and missing inputs.'} };
    for (let i=prior.size;i<steps.length;i++) {
      const {params,needsInput}=planStep(steps[i]);
      Object.assign(t.steps[i],{params,needsInput});
      if (t.name) t.steps[i].inputsHash=digest(steps[i].params);
    }
    if (t.name && t.state==='failed') t.retries++;
    t.state='queued';
    return run(t,steps,prior,capture);
  }
  return { history, cleanup, enqueue, cancel, resume, submit, pause, report,
    stop(){ stopped=true; },
    current(){ const task=[...live.values()].find(t=>t.name); return task && brief(task); },
    runQueued(p,capture) {
    const task = live.get(p.taskId);
    if (!task || !['queued','pausing','cancelling','cancelled'].includes(task.state)) throw new Error('Unknown queued task.');
    return run(task,p.steps,new Map(),capture);
  }};
}
module.exports = { createTasks };
