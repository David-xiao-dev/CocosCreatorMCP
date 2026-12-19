'use strict';
const { randomUUID } = require('crypto');
const { createRecords } = require('./task-store.cjs');
const { identifiers } = require('./operation-results.cjs');
const { preflight, isRef, resolve, validate } = require('./workflow.cjs');

const active = new Set(['queued','running','cancelling']);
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
function brief(t, details = false) {
  const { taskId, requestId, state, updatedAt, createdAt, failed, checkpointIds, backupIds } = t;
  return { taskId, requestId, state, createdAt, updatedAt, failed, checkpointIds, backupIds,
    completed:t.steps.filter(s=>s.state === 'completed').length, total:t.steps.length,
    ...(details ? { steps:t.steps.map(({params, ...step})=>step) } : {}) };
}
function createTasks({ project, catalog, batch, check, recovery }) {
  const store = createRecords(project, 'tasks');
  const live = new Map();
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
  function history({ taskId, state, offset, limit }) {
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
      if (live.has(id) || active.has(task.state) || task.state==='unknown' ||
          (!taskId && task.updatedAt > Date.now()-retentionDays*86400000)) {
        skipped.push({taskId:id,reason:task.state}); continue;
      }
      selected.push(id);
    }
    if (!dryRun) for (const id of selected) store.remove(id);
    return { dryRun, selected, skipped, backupsPreserved:true };
  }
  function enqueue(p, requestId) {
    preflight(p.steps,catalog);
    if (p.steps.some(s=>['workflow.resume','workflow.cancel','workflow.cleanup'].includes(s.op))) {
      throw new Error('Task control operations require a non-persistent batch.');
    }
    const t = { taskId:randomUUID(), requestId, createdAt:Date.now(), state:'queued',
      steps:p.steps.map(planStep), checkpointIds:[], backupIds:[], warnings:[] };
    save(t,true);
    live.set(t.taskId,t);
    return t.taskId;
  }
  function cancel(id) {
    const stored = read(id);
    const t = live.get(id);
    if (!t || !['queued','running'].includes(t.state)) return { taskId:id, state:stored.state };
    t.state = t.state==='queued' ? 'cancelled' : 'cancelling';
    save(t);
    return { taskId:id, state:t.state };
  }
  async function run(t, steps, prior = new Map(), capture) {
    const taskId = t.taskId;
    let current;
    function stopIfCancelled() {
      if (['cancelling','cancelled'].includes(t.state)) throw Object.assign(new Error('Task cancelled before next step.'),{code:'CANCELLED'});
    }
    const journal = {
      async start(step) {
        stopIfCancelled();
        current = t.steps.find(s=>s.id===step.id);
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
        current.state = 'completed';
        save(t);
        current = undefined;
      }
    };
    live.set(taskId,t);
    try {
      if (t.state === 'cancelled') return {ok:false,taskId,state:t.state,completed:0,steps:[],failed:{code:'CANCELLED',error:'Cancelled in queue.'},skipped:steps.map(s=>s.id)};
      t.state='running';
      delete t.failed;
      save(t);
      if (!t.baseline) {
        t.baseline = await recovery.fingerprint();
        save(t);
      }
      const result = await batch({steps},{journal,prior,capture,priorChecks:t.warnings});
      if (!result.ok) {
        const { id, op, code } = result.failed;
        const uncertain = current && !catalog.find(o=>o.action===op)?.readOnly && !['ui.adaptationTest'].includes(op);
        t.state = code==='CANCELLED' ? 'cancelled' : uncertain ? 'unknown' : 'failed';
        t.failed = {id,op,code:code==='ASSERTION_FAILED'||code==='CANCELLED'?code:'STEP_FAILED'};
        if (current) current.state = uncertain ? 'unknown' : 'failed';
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
    if (live.has(p.taskId) || !['failed','interrupted','cancelled'].includes(t.state)) conflicts.push({kind:'task',state:t.state,failed:t.failed});
    if (t.baseline) conflicts.push(...await recovery.compare(t.baseline));
    const pending = t.steps.find(s=>s.state!=='completed');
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
    const canResume = !conflicts.length && !missing.length;
    const preview = { taskId:t.taskId, dryRun:p.dryRun, canResume, conflicts, missing, completed:prior.size,
      reusable:[...prior].filter(([,value])=>value!==undefined).map(([id])=>id), next:pending?.id, state:t.state };
    if (p.dryRun) return {ok:true,...preview};
    if (!canResume) return { ...preview,ok:false,steps:[],skipped:steps.slice(prior.size).map(s=>s.id),
      failed:{id:pending?.id,op:pending?.op,code:'RESUME_BLOCKED',error:'Inspect task conflicts and missing inputs.'} };
    for (let i=prior.size;i<steps.length;i++) {
      const {params,needsInput}=planStep(steps[i]);
      Object.assign(t.steps[i],{params,needsInput});
    }
    t.state='queued';
    return run(t,steps,prior,capture);
  }
  return { history, cleanup, enqueue, cancel, resume, runQueued(p,capture) {
    const task = live.get(p.taskId);
    if (!task || !['queued','cancelled'].includes(task.state)) throw new Error('Unknown queued task.');
    return run(task,p.steps,new Map(),capture);
  }};
}
module.exports = { createTasks };
