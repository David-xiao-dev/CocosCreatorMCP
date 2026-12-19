'use strict';
const MAX_ENTRY = 64 * 1024;
const MAX_TOTAL = 4 * 1024 * 1024;
const TTL = 300_000;
const id = value => typeof value === 'string' && /^[\w+/@-]{1,100}$/.test(value) ? value : undefined;
const url = value => typeof value === 'string' && /^db:\/\/assets\/[^?#\x00-\x1f]{1,1000}$/.test(value) ? value : undefined;

// Read only known fields from native results. Projections, messages and arbitrary
// script results can contain private data, even when their keys look like IDs.
function identifiers(action, value) {
  if (!value || value.dryRun) return;
  switch (action) {
    case 'scene.checkpoint': return { checkpointId:id(value.checkpointId), uuid:id(value.uuid) };
    case 'scene.restore': return { uuid:id(value.uuid), url:url(value.url) };
    case 'node.create': return id(value);
    case 'node.duplicate':
    case 'node.reparent': return Array.isArray(value) ? value.filter(id).slice(0,200) : undefined;
    case 'node.resolve':
    case 'scene.save':
    case 'scene.create':
    case 'scene.saveAs':
    case 'asset.write':
    case 'asset.move':
    case 'asset.copy':
    case 'asset.import':
    case 'prefab.create':
    case 'prefab.instantiate':
      if (id(value.uuid) || url(value.url)) return { uuid:id(value.uuid), url:url(value.url) };
      break;
    case 'build.start':
    case 'build.status': if (id(value.runId)) return { runId:value.runId };
  }
}
function collect() {
  const steps = [];
  let size = 0, truncated = false;
  function capture(step, value) {
    const result = identifiers(step.op, value);
    if (result === undefined) return;
    const entry = { id:step.id, op:step.op, result };
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size + bytes > MAX_ENTRY - 1024) { truncated = true; return; }
    steps.push(entry);
    size += bytes;
  }
  function finish(action, value) {
    if (!['workflow.execute','workflow.resume'].includes(action)) return { result:identifiers(action, value) };
    if (value?.dryRun) return {};
    const result = { ok:value?.ok, completed:value?.completed, resumeId:id(value?.resumeId), taskId:id(value?.taskId), steps };
    if (value?.failed) {
      const f = value.failed;
      result.failed = { id:id(f.id), op:idOperation(f.op), code:f.code === 'ASSERTION_FAILED' ? f.code : 'STEP_FAILED' };
    }
    if (value?.failedChecks?.length) result.failedChecks = value.failedChecks.length;
    return { result, truncated };
  }
  return { capture, finish };
}
function idOperation(value) {
  return typeof value === 'string' && /^[\w.]{1,80}$/.test(value) ? value : undefined;
}
function createResults(now = Date.now) {
  const entries = new Map();
  let bytes = 0;
  function remove(key, reason = 'evicted') {
    const entry = entries.get(key);
    if (!entry) return;
    bytes -= entry.size;
    entries.delete(key);
    entry.record.resultAvailable = false;
    entry.record.resultReason = reason;
  }
  function sweep() {
    const time = now();
    for (const [key, entry] of entries) {
      if (entry.expires > time) break;
      remove(key, 'expired');
    }
  }
  function save(record, { result, truncated = false }) {
    if (result === undefined) return;
    const json = JSON.stringify(result);
    const size = Buffer.byteLength(json);
    if (size > MAX_ENTRY) return;
    sweep();
    while (bytes + size > MAX_TOTAL) remove(entries.keys().next().value);
    entries.set(record.requestId, { json, truncated, record, size, expires:now()+TTL });
    bytes += size;
    record.resultAvailable = true;
  }
  function query(record) {
    sweep();
    if (!record) return { state:'unavailable', reason:'unknown' };
    const { requestId, state:operationState } = record;
    const meta = { requestId, operationState };
    if (operationState === 'queued' || operationState === 'running') return { ...meta, state:'pending' };
    const entry = entries.get(requestId);
    if (!entry) return { ...meta, state:'unavailable', reason:record.resultReason || 'not_retained' };
    return { ...meta, state:entry.truncated ? 'truncated' : 'completed', result:JSON.parse(entry.json) };
  }
  return { save, remove, sweep, query };
}
module.exports = { collect, createResults, identifiers };
