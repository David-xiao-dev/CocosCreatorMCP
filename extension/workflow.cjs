'use strict';
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const visualChecks = new Set(['ui.compare', 'ui.adaptationTest']);
const refPattern = /^([A-Za-z][\w-]{0,39})#((?:\/(?:[^~]|~[01])*)*)$/;
const isRef = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$ref === 'string';
function reference(value, previous) {
  const match = refPattern.exec(value);
  if (!match || !previous.has(match[1])) throw new Error(`Invalid or forward result reference: ${value}`);
  return match;
}
function pointer(value, path) {
  if (!path) return value;
  for (const key of path.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    if (FORBIDDEN.has(key) || value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error(`Result path not found: ${path}`);
    value = value[key];
  }
  return value;
}
function resolve(value, results, partial = false) {
  if (isRef(value)) {
    if (partial && !results.has(value.$ref.split('#')[0])) return value;
    const [, id, path] = reference(value.$ref, results);
    return pointer(results.get(id), path);
  }
  if (Array.isArray(value)) return value.map(item => resolve(item, results, partial));
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN.has(key)) throw new Error(`Forbidden key: ${key}`);
      output[key] = resolve(item, results, partial);
    }
    return output;
  }
  return value;
}
// Validate the generated operation schemas in both the extension and MCP process.
// References defer only the referenced value; every constant is checked before edits.
function validate(schema, value, { root = schema, previous, path = '$', depth = 0 } = {}) {
  if (depth > 80) throw new Error('Input nesting exceeds 80 levels.');
  const fail = message => { throw new Error(`${path}: ${message}`); };
  if (previous && isRef(value)) { reference(value.$ref, previous); return; }
  if (schema.$ref) return validate(pointer(root, schema.$ref.slice(1)), value, { root, previous, path, depth: depth + 1 });
  if (schema.anyOf) {
    for (const option of schema.anyOf) {
      try { validate(option, value, { root, previous, path, depth: depth + 1 }); return; } catch {}
    }
    return fail('does not match an allowed value');
  }
  if (schema.enum && !schema.enum.includes(value)) fail(`expected one of ${schema.enum.join(', ')}`);
  if (Object.hasOwn(schema, 'const') && value !== schema.const) fail('unexpected constant');
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected object');
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) fail(`missing ${key}`);
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN.has(key)) fail(`forbidden key ${key}`);
      const child = schema.properties?.[key] ?? schema.additionalProperties;
      if (child === false) fail(`unknown field ${key}`);
      if (child && typeof child === 'object') validate(child, item, { root, previous, path: `${path}.${key}`, depth: depth + 1 });
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('expected array');
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail('array length out of range');
    value.forEach((item, i) => validate(schema.items || {}, item, { root, previous, path: `${path}[${i}]`, depth: depth + 1 }));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') fail('expected string');
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) fail('string length out of range');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail('invalid string pattern');
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) fail(`expected ${schema.type}`);
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail('number out of range');
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) fail('number below exclusive minimum');
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) fail('number above exclusive maximum');
  } else if (schema.type === 'boolean' && typeof value !== 'boolean') fail('expected boolean');
  else if (schema.type === 'null' && value !== null) fail('expected null');
}
function compilePlan(p,catalog){
  if(!Array.isArray(p.steps)||!p.steps.length||p.steps.length>100)throw Error('Expected 1-100 plan steps.');
  const byId=new Map(p.steps.map(s=>[s.id,s])),seen=new Set(),pending=new Set(),ordered=[];
  if(byId.size!==p.steps.length)throw Error('Duplicate step ID.');
  if(p.pauseAfter&&!byId.has(p.pauseAfter))throw Error('Unknown pauseAfter step.');
  for(const s of p.steps)if(['workflow.submit','workflow.resume','workflow.cancel','workflow.pause','workflow.cleanup','project.cancel'].includes(s.op))throw Error('Task controls cannot be nested.');
  function visit(id){
    if(seen.has(id))return;
    if(pending.has(id))throw Error('Cyclic dependency at '+id);
    const s=byId.get(id);
    if(!s)throw Error('Unknown dependency '+id);
    pending.add(id);
    const deps=new Set(s.dependsOn||[]);
    function collect(v,depth=0){
      if(depth>80)throw Error('Plan input too deep.');
      if(isRef(v))deps.add(v.$ref.split('#')[0]);
      else if(v && typeof v==='object')for(const item of Object.values(v))collect(item,depth+1);
    }
    collect(s.params);
    for(const dep of deps)visit(dep);
    seen.add(id);pending.delete(id);
    ordered.push({...s,dependsOn:[...deps]});
  }
  for(const s of p.steps)visit(s.id);
  for(const s of ordered)if(s.accept && !refPattern.test('id#'+s.accept.path))throw Error('Invalid acceptance pointer.');
  const steps=ordered.map(({id,op,params})=>({id,op,params:params||{},output:'none'}));
  preflight(steps,catalog);
  return {steps,ordered};
}
function preflight(steps, catalog, completed = new Map()) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) throw new Error('Use 1–100 steps.');
  const previous = new Map();
  for (const step of steps) {
    if (!step || !/^[A-Za-z][\w-]{0,39}$/.test(step.id) || previous.has(step.id)) throw new Error('Each step needs a unique id (1–40 letters, digits, _ or -; start with a letter).');
    if (Object.keys(step).some(k => !['id', 'op', 'params', 'fields', 'output', 'onCheckFailure'].includes(k))) throw new Error(`Unknown step field: ${step.id}`);
    if (step.onCheckFailure !== undefined && (!visualChecks.has(step.op) || !['stop','report'].includes(step.onCheckFailure))) {
      throw new Error('onCheckFailure is stop or report, only for ui.compare and ui.adaptationTest.');
    }
    const operation = catalog.find(op => op.action === step.op);
    if (!operation) throw new Error(`Unknown operation: ${step.op}`);
    if (['workflow.cancel','workflow.pause','workflow.submit'].includes(step.op) && steps.length!==1)throw Error('Use '+step.op+' alone.');
    if (step.op === 'project.cancel' && steps.length !== 1) throw new Error('Use project.cancel alone.');
    if (step.op === 'script.diagnose' && !step.params?.asset && step.params?.mode!=='project') throw Error('Supply a script asset or mode=project.');
    if (step.op === 'component.properties' && (step.params?.batch ? step.params.node || step.params.component : !step.params?.node || !step.params?.component)) throw Error('Supply node and component, or batch.');
    if (step.op === 'workflow.resume') {
      const p = step.params || {};
      if (p.taskId ? p.resumeId !== undefined : !p.resumeId || !p.failedId || p.inputs) throw new Error('Supply taskId or resumeId with failedId.');
    }
    if (['editor.screenshot','ui.image'].includes(step.op)) throw new Error('Screenshots must use cocos_observe, which returns MCP image content.');
    if (step.op === 'ui.compare' && !!step.params?.baselineId === !!step.params?.reference) throw new Error('Expected exactly one baselineId or reference.');
    if (['runtime.assert','runtime.waitFor'].includes(step.op)) {
      const p=step.params||{};
      if (p.checks ? ['path','expected','from','tolerance'].some(k=>p[k]!==undefined) || p.operator && p.operator!=='equals'
        : !p.path || p.expected===undefined) throw Error('Use either checks or path + expected.');
      for (const c of p.checks ? (Array.isArray(p.checks)?p.checks:[]) : [p]) {
        if (!c || isRef(c) || isRef(c.expected) || isRef(c.operator))continue;
        if ((c.from!==undefined||c.tolerance!==undefined||['gte','lte'].includes(c.operator)) &&
          (typeof c.expected!=='number'||c.operator==='contains'))throw Error('Numeric comparison needs a numeric expected value.');
      }
    }
    if (step.fields !== undefined && (!Array.isArray(step.fields) || step.fields.length > 30 || step.fields.some(p => typeof p !== 'string' || (p !== '' && !p.startsWith('/'))))) throw new Error('fields must contain up to 30 JSON pointers.');
    if (step.output && !['summary', 'full', 'none'].includes(step.output)) throw new Error('Invalid output mode.');
    function scan(value, depth = 0) {
      if (depth > 80) throw new Error('Input nesting exceeds 80 levels.');
      if (isRef(value)) { reference(value.$ref, previous); return; }
      if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN.has(key)) throw new Error(`Forbidden key: ${key}`);
        scan(child, depth + 1);
      }
    }
    if (!completed.has(step.id)) {
      if(step.op==='workflow.submit'){
        validate(operation.inputSchema,step.params||{});
        compilePlan(step.params,catalog);
      }else{
        scan(step.params);
        validate(operation.inputSchema, step.params || {}, { previous });
      }
    }
    previous.set(step.id, null);
  }
  return steps.map(step => ({ id: step.id, op: step.op, readOnly: catalog.find(op => op.action === step.op).readOnly }));
}
function defaults(schema, value, root = schema) {
  if (isRef(value)) return value;
  if (schema.$ref) return defaults(pointer(root, schema.$ref.slice(1)), value, root);
  if (value === undefined && Object.hasOwn(schema, 'default')) return JSON.parse(JSON.stringify(schema.default));
  if (schema.type === 'object' && value && typeof value === 'object') {
    const result = { ...value };
    for (const [key, child] of Object.entries(schema.properties || {})) {
      const applied = defaults(child, result[key], root);
      if (applied !== undefined) result[key] = applied;
    }
    return result;
  }
  if (schema.type === 'array' && Array.isArray(value)) return value.map(item => defaults(schema.items || {}, item, root));
  return value;
}
function compact(action, value) {
  if(['workflow.submit','workflow.report'].includes(action)||action==='workflow.resume'&&value?.dryRun)return value;
  if(action==='runtime.recording')return value;
  if(action==='render.model' && value?.subAssets){
    const {subAssets,dependencies,...rest}=value;
    return {...summary(rest),imported:subAssets.length,dependencyCount:dependencies.length};
  }
  if((action==='scene.tree' && value?.revision) || (action==='component.properties' && value?.items))return value;
  if(['script.diagnose','project.validate'].includes(action) && value?.scanned){
    const {affected,classes,skipped,...report}=value;
    return {...report,skipped:summary(skipped),...(affected?{affected:summary(affected)}:{}),
      ...(classes?{classes:summary(classes.map(c=>({name:c.name,methods:c.methods.length,fields:Object.keys(c.fields)})))}:{})};
  }
  if(action==='script.fix' && value?.proposed){
    const {proposed,...brief}=value;
    return {...brief,sourceAvailable:true};
  }
  if(action==='runtime.properties')return value;
  if(['runtime.assert','runtime.waitFor'].includes(action) && value?.passed && value.checks)
    return {passed:true,actual:value.checks.map(c=>summary(c.actual)),stableFrames:value.stableFrames,elapsedMs:value.elapsedMs};
  if(action==='ui.hitTest' && value?.samples){
    const {samples,...main}=value;
    return {...main,visibleSamples:samples.filter(s=>s.visible).length,sampleCount:samples.length};
  }
  if(action==='ui.design' && value?.plan){
    const {plan,...report}=value;
    return {...summary(report),planAvailable:true};
  }
  if(action==='preview.status' && value?.logs){
    const {logs,...rest}=value;
    const relevant=logs.filter(l=>l.level>=2 || ['warning','error'].includes(l.level)).slice(-5);
    return {...summary(rest),logs:summary(relevant),hiddenLogs:logs.length-relevant.length};
  }
  if (action === 'component.add' && value?.__comps__) return { uuid: value.uuid?.value, components: value.__comps__.map(c => ({ type: c.type, uuid: c.value?.uuid?.value })) };
  if (action === 'asset.query' && value?.assets) return { ...value, assets: value.assets.map(a => ({ uuid: a.uuid, url: a.url, type: a.type, name: a.name })) };
  return summary(value);
}
function summary(value, depth = 0) {
  if (typeof value === 'string' && value.length > 600) return { preview: value.slice(0, 600), truncated: true, totalCharacters: value.length };
  if (!value || typeof value !== 'object') return value;
  if (depth >= 4) return { truncated: true, kind: Array.isArray(value) ? 'array' : 'object' };
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map(item => summary(item, depth + 1));
    return value.length <= 20 ? items : { items, total: value.length, truncated: true };
  }
  const entries = Object.entries(value);
  return Object.fromEntries([...entries.slice(0, 30).map(([key, item]) => [key, summary(item, depth + 1)]), ...(entries.length > 30 ? [['__summary', { truncated: true, totalKeys: entries.length }]] : [])]);
}
function outcome(op, result) {
  if (op === 'workflow.execute' || op === 'workflow.resume') {
    if (result?.ok === false) return 'failed';
    if (result?.failedChecks?.length) return 'warning';
  }
  if (visualChecks.has(op) && result?.passed === false) return 'warning';
  if (op === 'build.status' || op === 'build.start') {
    if (['waiting','processing'].includes(result?.state)) return 'pending';
    if (['failure','cancel'].includes(result?.state)) return 'warning';
  }
  return 'completed';
}
function assertScalar({ actual, operator, expected }) {
  const numeric = Number.isFinite(actual) && Number.isFinite(expected);
  const sameType = actual === null || expected === null ? actual === expected : typeof actual === typeof expected;
  const passed = operator === 'equals' ? sameType && actual === expected
    : numeric && (operator === 'gte' ? actual >= expected : operator === 'lte' && actual <= expected);
  if (!passed) throw Object.assign(new Error('Scalar assertion failed.'), {
    code: 'ASSERTION_FAILED', evidence: { operator, actual: summary(actual), expected: summary(expected) }
  });
  return { passed: true };
}
function visualFailure(step, params, result) {
  const evidence = step.op === 'ui.compare' ? { ratio: result.ratio, maxRatio: params.maxRatio }
    : { failedSizes: result.results?.filter(r => !r.passed).map(r => r.size), sizeTolerance: params.sizeTolerance };
  return { id: step.id, op: step.op, code: 'ASSERTION_FAILED', error: 'Visual acceptance check failed.', evidence };
}
async function execute(steps, { catalog, dispatch, check = () => {}, progress = () => {}, dryRun = false, prior = new Map(), checkpoint, record = () => {}, ready, capture, priorChecks = [], journal }) {
  const plan = preflight(steps, catalog, prior);
  for (const item of steps.slice(prior.size)) {
    if (item.op==='workflow.submit') {
      await check(item.op,item.params,true);
      for(const step of compilePlan(item.params,catalog).steps) await check(step.op,step.params,true);
    } else await check(item.op, resolve(item.params || {}, prior, true), true);
  }
  if (dryRun) return { ok: true, dryRun: true, plan, note: 'Checked schema, references and permissions on known targets. Dynamic values and permissions are checked again at execution. No edits made.' };
  ready?.();
  const results = new Map(prior);
  const completed = [];
  const failedChecks = [...priorChecks];
  for (const step of steps.slice(prior.size)) {
    let params, result;
    try {
      const operation = catalog.find(op => op.action === step.op);
      params = defaults(operation.inputSchema, step.op==='workflow.submit'?step.params:resolve(step.params || {}, results));
      validate(operation.inputSchema, params);
      await check(step.op, params);
      await journal?.start(step, params);
      progress({ id: step.id, op: step.op, state: 'running' });
      result = await dispatch(step.op, params, capture);
      if (visualChecks.has(step.op)) {
        if (typeof result?.passed !== 'boolean') throw new Error('Missing visual check verdict.');
        if (!result.passed) {
          const failure = visualFailure(step, params, result);
          if (step.onCheckFailure !== 'report') throw Object.assign(new Error(failure.error), failure);
          failedChecks.push(failure);
        }
      }
      if (step.op === 'workflow.resume') {
        failedChecks.push(...(result.failedChecks || []));
        if (!result.ok) {
          record(step.op, params, result);
          progress({ id:step.id, op:step.op, state:'failed', error:result.failed.error });
          return { ok:false, atomic:false, completed:completed.length, steps:completed,
            failed:{ ...result.failed, resumeStep:step.id }, resumeId:result.resumeId, taskId:result.taskId, conflicts:result.conflicts, missing:result.missing, failedChecks,
            resumed:{ completed:result.completed, skippedCompleted:result.skippedCompleted, steps:result.steps },
            skipped:[...result.skipped, ...steps.slice(results.size + 1).map(s => s.id)], recovery:result.recovery };
        }
      }
      await journal?.complete(step, result, params);
      results.set(step.id, result);
      capture?.(step, result);
      let output, outputWarning;
      try { output = step.output === 'none' ? undefined : step.fields ? Object.fromEntries(step.fields.map(p => [p, pointer(result, p)])) : step.output === 'full' ? result : compact(step.op, result); }
      catch (error) { output = compact(step.op, result); outputWarning = `Operation completed, but output projection failed: ${error.message}. Do not replay this edit.`; }
      completed.push({ id: step.id, ok: true, ...(output !== undefined ? { result: output } : {}), ...(outputWarning ? { outputWarning } : {}) });
      progress({ id: step.id, op: step.op, state: 'completed', outcome: outcome(step.op, result) });
      record(step.op, params, result);
    } catch (error) {
      record(step.op, params || step.params, result, error);
      progress({ id: step.id, op: step.op, state: 'failed', error: error.message });
      const failed = { id: step.id, op: step.op, error: error.message, code: error.code || 'STEP_FAILED' };
      if (error.code === 'ASSERTION_FAILED') {
        failed.evidence = error.evidence;
        failedChecks.push(failed);
      }
      let resumeId;
      try { if (!journal) resumeId = await checkpoint?.(steps, results, failedChecks.filter(f => f !== failed)); }
      catch { /* Preserve original failure even if the editor is unavailable. */ }
      return { ok: false, atomic: false, completed: completed.length, steps: completed, failed, failedChecks, resumeId, skipped: steps.slice(results.size + 1).map(s => s.id), recovery: 'Earlier steps remain applied. Inspect partial effects of the failed step before using workflow.resume.' };
    }
  }
  return { ok: true, atomic: false, completed: completed.length, steps: completed, ...(failedChecks.length ? { failedChecks } : {}) };
}
module.exports = { isRef, pointer, resolve, validate, defaults, preflight, summary, compact, execute, outcome, assertScalar, compilePlan };
