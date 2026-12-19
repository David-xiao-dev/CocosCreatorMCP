'use strict';
const http = require('http');
const { timingSafeEqual, randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');
const { outcome } = require('./workflow.cjs');
const { createResults, collect } = require('./operation-results.cjs');

const MAX_BODY = 2 * 1024 * 1024;
const MAX_RESPONSE = 24 * 1024 * 1024;
const IMMEDIATE = new Set(['status', 'operation.status', 'operation.result', 'events', 'workflow.history', 'workflow.report','workflow.pause','workflow.cancel','project.cancel']);

async function stillListening(previous) {
  if (!Number.isSafeInteger(previous?.pid) || previous.pid <= 0) return false;
  try { process.kill(previous.pid,0); } catch(e) { if (e.code==='ESRCH') return false; }
  let url;
  try { url=new URL(previous.url); } catch { return false; }
  if (url.hostname!=='127.0.0.1' || !url.port || url.pathname!=='/rpc') return false;
  return new Promise(resolve=>{
    const socket=require('node:net').connect(Number(url.port),'127.0.0.1');
    const finish=alive=>{ socket.destroy(); resolve(alive); };
    socket.once('connect',()=>finish(true));
    socket.once('error',err=>finish(err.code!=='ECONNREFUSED'));
    socket.setTimeout(1000,()=>finish(true));
  });
}

function jsonValue(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

async function startBridge({ project, version, dispatch, controls = () => ({}), record = () => {}, enqueue }) {
  project = fs.realpathSync(project);
  const token = randomBytes(32).toString('hex');
  const descriptor = path.join(project, 'temp', 'cocos-mcp', 'connection.json');
  function removeDescriptor() {
    try {
      if (JSON.parse(fs.readFileSync(descriptor, 'utf8')).token === token) fs.unlinkSync(descriptor);
    } catch (error) { if (error.code !== 'ENOENT') console.warn('[Cocos MCP] Connection descriptor cleanup:', error.message); }
  }
  const operations = new Map();
  const results = createResults();
  const clients = new Map();
  function stdioPids() {
    for (const [pid, seen] of clients) if (Date.now()-seen > 6500) clients.delete(pid);
    return [...clients.keys()];
  }
  const events = [];
  let sequence = 0;
  let queue = Promise.resolve();
  const traffic = { requests: 0, requestBytes: 0, responseBytes: 0 };
  const event = (type, data) => {
    events.push({ sequence: ++sequence, time: new Date().toISOString(), type, data: jsonValue(data) });
    if (events.length > 500) events.shift();
  };
  const getStatus = () => ({ protocol: 1, project, editorVersion: version, pid: process.pid, operations: operations.size, controls: controls() });
  const perform = async (action, params, capture) => {
    if (action === 'status') return getStatus();
    if (action === 'events') {
      const after = params.after ?? 0;
      return { events: events.filter(e => e.sequence > after), latest: sequence, oldest: events[0]?.sequence ?? sequence };
    }
    if (action === 'operation.result') return results.query(operations.get(params.requestId));
    if (action === 'operation.status') {
      results.sweep();
      const operation = operations.get(params.requestId);
      if (!operation) throw new Error('Unknown operation; it may have expired from the 200-entry history.');
      return { ...operation };
    }
    return dispatch(action, params, capture);
  };
  async function invoke(action, params, capture) {
    try {
      const result = jsonValue(await perform(action, params, capture));
      if (action !== 'workflow.execute' || result?.dryRun) record(action, params, result);
      return result;
    } catch (error) {
      record(action, params, null, error);
      throw error;
    }
  }
  function send(res, status, value) {
    if (res.destroyed || res.writableEnded) return;
    let body;
    try {
      body = JSON.stringify(value);
      if (Buffer.byteLength(body) > MAX_RESPONSE) throw new Error('Response exceeds 24 MiB; narrow the query.');
    } catch (error) {
      status = 500;
      body = JSON.stringify({ ok: false, error: error.message });
    }
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    traffic.responseBytes += Buffer.byteLength(body);
    res.end(body);
  }
  const server = http.createServer(async (req, res) => {
    // This is a privileged local RPC endpoint, never a browser-facing web service.
    const expected = Buffer.from(`Bearer ${token}`);
    const received = Buffer.from(req.headers.authorization || '');
    if (req.headers.origin || received.length !== expected.length || !timingSafeEqual(received, expected)) {
      req.resume();
      return send(res, 401, { ok: false, error: 'Local bridge authentication failed.' });
    }
    if (req.method !== 'POST' || req.url !== '/rpc') {
      req.resume();
      return send(res, 404, { ok: false, error: 'Unknown endpoint.' });
    }
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > MAX_BODY) {
          req.resume();
          return send(res, 413, { ok: false, error: 'Request exceeds 2 MiB.' });
        }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.action === 'status' && Number.isSafeInteger(body.stdioPid) && body.stdioPid > 0) {
        stdioPids();
        if (clients.size < 100) clients.set(body.stdioPid, Date.now());
        return send(res, 200, { ok:true, requestId:body.requestId, result:getStatus() });
      }
      traffic.requests++; traffic.requestBytes += length;
      const { action, params = {}, requestId } = body;
      if (typeof action !== 'string' || !params || typeof params !== 'object' || Array.isArray(params) ||
          typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId)) {
        return send(res, 400, { ok: false, error: 'Invalid RPC envelope.' });
      }
      if (IMMEDIATE.has(action)) {
        return send(res, 200, { ok: true, requestId, result: await invoke(action, params) });
      }
      if (operations.has(requestId)) return send(res, 409, { ok: false, requestId, error: 'Duplicate request ID. Inspect operation.status instead of retrying.' });
      // Evict only finished operations. Never lose track of an in-flight edit.
      if (operations.size >= 200) {
        const finished = [...operations].find(([, value]) => ['completed', 'failed'].includes(value.state));
        if (finished) { operations.delete(finished[0]); results.remove(finished[0]); }
        else return send(res, 429, { ok: false, requestId, error: 'Operation queue is full.' });
      }
      const record = { requestId, action, state: 'queued', resultAvailable:false, queuedAt: new Date().toISOString() };
      const singleCancel = action === 'workflow.execute' && !params.persistent && params.steps?.length === 1 &&
        ['workflow.cancel','workflow.pause','project.cancel','workflow.report','workflow.history','workflow.submit'].includes(params.steps[0]?.op);
      if (action === 'workflow.execute' && params.persistent && !params.dryRun && enqueue) {
        record.taskId = enqueue(params, requestId);
      }
      operations.set(requestId, record);
      const run = (singleCancel ? Promise.resolve() : queue).then(async () => {
        record.state = 'running';
        record.startedAt = new Date().toISOString();
        event('operation.started', { requestId, action });
        try {
          const collector = collect();
          const result = await invoke(action, record.taskId ? { ...params, taskId:record.taskId } : params, collector.capture);
          record.outcome = outcome(action, result);
          record.state = record.outcome === 'failed' ? 'failed' : 'completed';
          if (record.state === 'failed') record.error = 'Workflow reported failure.';
          results.save(record, collector.finish(action, result));
          event(`operation.${record.state}`, { requestId, action });
          return result;
        } catch (error) {
          record.state = 'failed';
          record.error = ['editor.script','editor.request'].includes(action) ? 'Editor operation failed.' : error.message || String(error);
          event('operation.failed', { requestId, action, error: record.error });
          throw error;
        } finally {
          record.finishedAt = new Date().toISOString();
        }
      });
      if (!singleCancel) queue = run.catch(() => {});
      try { send(res, 200, { ok: true, requestId, result: await run }); }
      catch (error) { send(res, 500, { ok: false, requestId, error: error.message || String(error) }); }
    } catch (error) {
      send(res, 400, { ok: false, error: error.message || String(error) });
    }
  });
  server.requestTimeout = 30_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const connection = { ...getStatus(), url: `http://127.0.0.1:${server.address().port}/rpc`, token };
  try {
    fs.mkdirSync(path.dirname(descriptor), { recursive: true });
    let prior;
    try { prior=fs.readFileSync(descriptor,'utf8'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (prior !== undefined) {
      let previous;
      try { previous=JSON.parse(prior); } catch { /* interrupted write */ }
      if (previous?.url !== connection.url && await stillListening(previous)) throw new Error('A Creator bridge is already running for this project (PID '+previous.pid+').');
      if (fs.readFileSync(descriptor,'utf8')!==prior) throw new Error('Bridge ownership changed.');
      fs.unlinkSync(descriptor);
    }
    const temporary=descriptor+'.'+randomBytes(8).toString('hex');
    fs.writeFileSync(temporary, JSON.stringify(connection, null, 2), { mode: 0o600, flag:'wx' });
    try {
      try { fs.linkSync(temporary, descriptor); }
      catch (error) {
        if (!['EPERM','ENOSYS','ENOTSUP','EOPNOTSUPP','EINVAL'].includes(error.code)) throw error;
        fs.copyFileSync(temporary, descriptor, fs.constants.COPYFILE_EXCL);
      }
    } finally { fs.unlinkSync(temporary); }
    process.once('exit', removeDescriptor);
  } catch (error) {
    await new Promise(resolve => server.close(resolve));
    throw error;
  }
  const expiry = setInterval(results.sweep, 10_000);
  expiry.unref?.();
  return {
    event, getStatus, stdioPids,
    schedule(work) {
      const run=queue.then(work);
      queue=run.catch(()=>{});
      return run;
    },
    query(action, params) {
      if (!IMMEDIATE.has(action)) throw new Error('Unknown immediate query.');
      return perform(action, params);
    },
    runLocal(action, params = {}) {
      const requestId = require('crypto').randomUUID();
      return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/rpc', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (!body.ok) throw new Error(body.error);
              resolve(body);
            } catch (error) { reject(error); }
          });
        });
        req.on('error', reject);
        req.setTimeout(90_000, () => req.destroy(new Error(`Request timed out. Inspect requestId=${requestId} before retrying.`)));
        req.end(JSON.stringify({ requestId, action, params }));
      });
    },
    dashboard() {
      results.sweep();
      const history = [...operations.values()].slice(-30).reverse();
      const counts = { queued: 0, running: 0, completed: 0, failed: 0 };
      for (const op of operations.values()) counts[op.state]++;
      return { ...getStatus(), history, counts, traffic: { ...traffic }, latestEvent: sequence };
    },
    async close() {
      clearInterval(expiry);
      process.off('exit', removeDescriptor);
      removeDescriptor();
      await new Promise(resolve => {
        const force = setTimeout(() => server.closeAllConnections?.(), 2000);
        server.close(() => { clearTimeout(force); resolve(); });
        server.closeIdleConnections?.();
      });
    },
  };
}

module.exports = { startBridge };
