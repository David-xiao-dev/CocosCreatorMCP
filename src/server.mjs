import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createRequire } from 'node:module';
import { BridgeClient } from './client.mjs';
import { operations } from './operations.mjs';
import { catalog } from '../scripts/generate-catalog.mjs';
const { preflight, pointer, compact, outcome } = createRequire(import.meta.url)('../extension/workflow.cjs');
const { version } = createRequire(import.meta.url)('../package.json');
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const client = new BridgeClient(arg('--project') || process.env.COCOS_PROJECT_PATH);
const profile = arg('--tools') || 'compact';
if (!['compact', 'legacy'].includes(profile)) throw new Error('--tools must be compact or legacy.');
function createServer() {
const server = new McpServer({ name:'cocos-creator',version }, {
  instructions: profile==='compact'
    ? 'Creator 3.8.8. Check cocos_status for project controls. Discover unknown operations via cocos_catalog (brief first, exact schemas as needed). Batch dependencies with $ref. Prefer fields and reply=last for low token use. After timeout inspect operation.status before retrying writes. Verify before saving. Preview coordinates use DIP.'
    : 'Creator 3.8.8. Check editor_status and project controls. Inspect before saving. Check editor_operation_status before retrying a timed-out write.'
});
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
function result(value) { return { content: [{ type: 'text', text: JSON.stringify(value) }] }; }
function brief(entry) {
  const type=(schema,depth=0)=>{
    if(schema.enum)return schema.enum.join('|');
    if(schema.anyOf || schema.oneOf)return (schema.anyOf||schema.oneOf).map(s=>type(s,depth)).join('|');
    if(schema.type==='array')return '['+type(schema.items||{},depth+1)+']';
    if(schema.properties && depth<3)return '{'+Object.entries(schema.properties).map(([k,v])=>
      k+(schema.required?.includes(k)?'':'?')+':'+type(v,depth+1)).join(',')+'}';
    return schema.type||'any';
  };
  return {op:entry.action,readOnly:entry.readOnly,params:type(entry.inputSchema)};
}
function register(name, description, schema, annotations, handler) {
  server.registerTool(name, { description, inputSchema: schema, annotations }, async args => {
    try { return await handler(args); }
    catch (error) { return { isError: true, ...result({ error: error.message, ...(error.requestId ? { requestId: error.requestId } : {}) }) }; }
  });
}
function image(output) {
  const { data, mimeType, ...metadata } = output.result;
  return { content: [{ type: 'text', text: JSON.stringify({ requestId: output.requestId, ...metadata }) }, { type: 'image', mimeType, data }] };
}
if (profile === 'legacy') {
  for (const op of operations.values()) register(op.name, op.description, op.schema, op.readOnly ? read : write, async args => {
    const output = await client.call(op.action, op.convert(args));
    return ['editor.screenshot','ui.image'].includes(op.action) ? image(output) :
      { ...result(output), ...(outcome(op.action, output.result) === 'failed' ? { isError:true } : {}) };
  });
} else {
  register('cocos_status', 'Check the configured project, bridge and Creator version. Also reports enabled controls and recent operation counts.', z.object({}).strict(), read, async () => result(await client.call('status')));
  register('cocos_catalog', 'Discover operations offline. op or ops returns schemas. brief=true returns names or short signatures (? optional).', z.object({
    brief:z.boolean().optional(),
    query: z.string().max(100).optional(), domain: z.string().optional(), op: z.string().optional(), ops: z.array(z.string().min(1)).min(1).max(12).optional(),
    offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(50).default(30),
  }).strict(), read, async p => {
    if (p.op && p.ops) throw new Error('Supply op or ops, not both.');
    if (p.op || p.ops) {
      const entries = (p.ops || [p.op]).map(action => {
        const entry = catalog.find(op => op.action === action);
        if (!entry) throw new Error(`Unknown operation: ${action}. Search cocos_catalog first.`);
        return p.brief ? brief(entry) : entry;
      });
      return result(p.ops ? { operations: entries } : entries[0]);
    }
    const matches = catalog.filter(op => (!p.domain || op.domain === p.domain) && (!p.query || `${op.action} ${op.description}`.toLowerCase().includes(p.query.toLowerCase())));
    const page=matches.slice(p.offset,p.offset+p.limit);
    const next=p.offset+page.length<matches.length?p.offset+page.length:null;
    if(p.brief)return result({total:matches.length,operations:page.map(op=>op.action),next});
    return result({ total: matches.length, offset: p.offset, domains: [...new Set(catalog.map(op => op.domain))], operations: page.map(op => ({ op: op.action, readOnly: op.readOnly, description: op.description.split('. ')[0] })), next });
  });
  const step = z.object({ id: z.string().regex(/^[A-Za-z][\w-]{0,39}$/), op: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}), fields: z.array(z.string()).max(30).optional(), output: z.enum(['summary', 'full', 'none']).default('summary'), onCheckFailure: z.enum(['stop','report']).optional() }).strict();
  register('cocos_execute', 'Batch 1-100 steps. Ref {$ref:"id#/path"}. Failure stops later steps, earlier edits remain. reply=last keeps last output and warnings. dryRun validates. persistent journals tasks.', z.object({ steps: z.array(step).min(1).max(100), dryRun: z.boolean().default(false), persistent:z.boolean().optional(),reply:z.enum(['all','last']).optional() }).strict(), write, async p => {
    preflight(p.steps, catalog);
    const {reply,...workflow}=p;
    const output = await client.call('workflow.execute', workflow);
    if(reply==='last' && !p.dryRun && Array.isArray(output.result.steps)){
      const r=output.result;
      r.steps=r.steps.filter((s,i)=>i===r.steps.length-1 || s.outputWarning);
      if(r.failed && r.failedChecks)r.failedChecks=r.failedChecks.filter(f=>f.id!==r.failed.id);
    }
    return { ...(outcome('workflow.execute', output.result) === 'failed' ? { isError: true } : {}), ...result(output) };
  });
  register('cocos_observe', 'Run a read-only catalog operation. params follow its discovered schema. Summary by default; use fields (JSON pointers) or detail=full for precise dumps. editor.screenshot returns image content. Mutating operations are rejected.', z.object({
    op: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}), fields: z.array(z.string()).max(30).optional(), detail: z.enum(['summary', 'full']).default('summary'),
  }).strict(), read, async p => {
    const op = operations.get(p.op);
    if (!op || !op.readOnly) throw new Error('Use a known read-only operation; edits belong in cocos_execute.');
    const output = await client.call(p.op, op.convert(op.schema.parse(p.params)));
    if (['editor.screenshot','ui.image'].includes(p.op)) return image(output);
    const full = output.result;
    output.result = p.fields ? Object.fromEntries(p.fields.map(path => [path, pointer(full, path)])) : p.detail === 'full' ? full : compact(p.op, full);
    return result(output);
  });
}
return server;
}

if (arg('--local-http')) {
  const { serve } = await import('./http.mjs');
  await serve(createServer, Number(arg('--local-http')));
} else {
  await createServer().connect(new StdioServerTransport());
  // The MCP client may keep stdin open long after the project is closed.
  let deadline = performance.now() + 90_000;
  async function checkEditor() {
    try {
      const { result } = await client.call('status', {}, { timeout: 1500, heartbeat: true });
      if (result?.protocol === 1 && result.pid > 0) deadline = performance.now() + 10_000;
    } catch { /* A project reload can temporarily remove connection.json. */ }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      console.error('[Cocos MCP] Editor offline. Reconnect STDIO after opening the project.');
      process.exit(0);
    }
    setTimeout(checkEditor, Math.min(2000, remaining)).unref();
  }
  process.stdin.once('end', () => process.exit(0));
  void checkEditor();
}
