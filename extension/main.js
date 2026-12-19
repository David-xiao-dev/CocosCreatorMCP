'use strict';
const fs = require('fs');
const path = require('path');
const { startBridge } = require('./bridge.cjs');
const workflow = require('./workflow.cjs');
const { createStudio } = require('./studio.cjs');
const catalog = require('./operations.json');
const { createFeatures } = require('./features.cjs');
const { createDevelopment } = require('./development.cjs');
const { createPrefabs } = require('./prefab.cjs');
const { createResources } = require('./resources.cjs');
const { createAnimation } = require('./animation.cjs');
const { createBuild } = require('./build.cjs');
const { createTypography } = require('./typography.cjs');
const { createEditorView } = require('./editor-view.cjs');
const { createUILayout } = require('./ui-layout.cjs');
const runtimeBrowser = require('./runtime-browser.cjs');
const sampleRuntime = require('./runtime-sample.cjs');
const { connection } = require('./connection.cjs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let bridge, httpService, tasks, recovery;
const previewWindows = new Map();
const previewTools = require('./preview-tools.cjs').createPreviewTools({ windows:previewWindows, dispatch, runtime:dispatch,
  imagePath:url=>projectPath(require('./resource-store.cjs').assetUrl(url).slice(5)) });
const previewLogs = new Map();
const previewOrigins = new Map();
let settings = { paused: false, allowScripts: true, sceneFirst: true, allowBusinessScripts: false };
const settingsFile = () => path.join(Editor.Project.path, 'local', 'cocos-mcp', 'settings.json');
function checkTarget(value) {
  if (typeof value !== 'string') return;
  const target = value.replace(/[. ]+$/, '');
  if (/\.(scene|prefab)$/i.test(target)) throw new Error('所见即所得已启用。请使用场景和预制体专用操作。');
  if (!settings.allowBusinessScripts && /\.[cm]?[jt]sx?$/i.test(target)) {
    throw new Error('所见即所得已启用。请在 MCP 面板单独允许业务脚本写入。');
  }
}
async function checkImport(source) {
  const root = await fs.promises.realpath(source);
  checkTarget(root);
  if (!(await fs.promises.stat(root)).isDirectory()) return;
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    for (const entry of await fs.promises.readdir(dir, { withFileTypes:true })) {
      if (entry.isSymbolicLink()) throw new Error('所见即所得模式下无法确认目录内符号链接的导入目标。');
      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
      else checkTarget(entry.name);
    }
  }
}
async function check(action, params = {}, preflight = false) {
  if (action === 'workflow.execute') return;
  const op = catalog.find(item => item.action === action);
  if (settings.paused && !op?.readOnly && !['workflow.cancel','workflow.pause','project.cancel'].includes(action)) throw new Error('Editor writes are paused in the Cocos MCP control panel.');
  if (!settings.allowScripts && ['editor.script', 'editor.request'].includes(action)) throw new Error('Advanced script/message access is disabled in the Cocos MCP control panel.');
  if (preflight && action === 'workflow.resume' && typeof params.resumeId === 'string') {
    const { steps, prior } = readCheckpoint(params);
    const results = new Map(prior);
    for (const step of steps.slice(prior.length)) await check(step.op, workflow.resolve(step.params || {}, results, true));
  }
  if (settings.sceneFirst) {
    if (['editor.script','editor.request'].includes(action)) {
      throw new Error('所见即所得已启用。请使用专用操作，通用脚本和消息已限制。');
    }
    if (action === 'script.fix' && !settings.allowBusinessScripts) throw new Error('所见即所得已启用。请单独允许业务脚本写入。');
    if (action === 'asset.write') checkTarget(params.url);
    if (action === 'asset.import') {
      checkTarget(params.url);
      checkTarget(params.source);
      if (typeof params.source === 'string' && path.isAbsolute(params.source)) await checkImport(params.source);
    }
    const moves = action === 'asset.migrate' ? params.moves :
      ['asset.copy','asset.move','asset.quarantine'].includes(action) ? [params] : [];
    if (Array.isArray(moves)) for (const move of moves) {
      checkTarget(move.url);
      if (typeof move.asset !== 'string') continue;
      const url = move.asset.startsWith('db://') ? move.asset : (await request('asset-db','query-asset-info',move.asset))?.url;
      if (!url) throw new Error('Cannot verify source asset URL.');
      checkTarget(url);
    }
    for (const target of resources.writeTargets(action, params)) checkTarget(target);
  }
}
const features = createFeatures({ request: (...args) => request(...args), dispatch: (...args) => dispatch(...args) });
const development = createDevelopment({ request: (...args) => request(...args) });
const prefabs = createPrefabs({ request: (...args) => request(...args), project: () => Editor.Project.path });
const resources = createResources({ request: (...args) => request(...args), project: () => Editor.Project.path });
const animation = createAnimation({ request: (...args) => request(...args), project: () => Editor.Project.path, dispatch: (...args) => dispatch(...args) });
const build = createBuild({ request: (...args) => request(...args), project: () => Editor.Project.path, openPreview: (...args) => openPreviewUrl(...args) });
const typography = createTypography({request:(...args)=>request(...args),dispatch:(...args)=>dispatch(...args)});
const editorView = createEditorView({request:(...args)=>request(...args)});
const uiLayout = createUILayout({dispatch:(...args)=>dispatch(...args)});
const design = require('./ui-design.cjs').createDesign({request:(...args)=>request(...args),dispatch,project:()=>Editor.Project.path});

const request = (pkg, message, ...args) => Editor.Message.request(pkg, message, ...args);
const studio = createStudio({ request, dispatch, project: () => Editor.Project.path });
const projectTools = require('./project-tools.cjs').createProjectTools({request,dispatch,project:()=>Editor.Project.path});
const scenePages = require('./scene-pages.cjs').createPages();
const checkpoints = new Map();
function readCheckpoint(p) {
  const entry = checkpoints.get(p.resumeId);
  if (!entry || Date.now() > entry.expires) throw new Error('Expired or unknown checkpoint.');
  const data = JSON.parse(entry.data);
  const failed = data.steps[data.prior.length];
  if (typeof p.failedId === 'string' && failed.id !== p.failedId) throw new Error('Failed step ID mismatch.');
  if (p.params) failed.params = p.params;
  return data;
}
const callLog = require('./call-log.cjs').createLog();
async function batch(p, options = {}) {
  return workflow.execute(p.steps, {
    catalog, dispatch:(op,p,capture)=>dispatch(op,p,capture,options.taskId), check, dryRun: !!p.dryRun, ...options,
    record:(op,params,result,error)=>callLog.record(op,params,result,error,options.taskId),
    progress: progress => bridge?.event('workflow.step', progress),
    async checkpoint(steps, results, priorChecks) {
      if (steps.some(s => s.op === 'workflow.resume')) return;
      const scene = (await request('scene','query-node-tree'))?.uuid;
      if (!scene) return;
      const data = JSON.stringify({ steps, prior: [...results], scene, priorChecks });
      if (Buffer.byteLength(data) > 2 * 1024 * 1024) return;
      if (checkpoints.size >= 8) checkpoints.delete(checkpoints.keys().next().value);
      const id = require('crypto').randomUUID();
      checkpoints.set(id, { data, expires: Date.now() + 300000 });
      return id;
    },
  });
}
const clean = value => value === undefined ? null : JSON.parse(JSON.stringify(value));

function projectPath(relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error('Use a project-relative path.');
  const root = fs.realpathSync(Editor.Project.path);
  const resolved = fs.realpathSync(path.resolve(root, relative));
  const rel = path.relative(root, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Path escapes the project, including through a symlink.');
  if (rel === 'temp' || rel.startsWith(`temp${path.sep}`)) throw new Error('temp/ is internal; use editor_events for bridge events.');
  return resolved;
}

function electron() { return require('electron'); }
function getWindow(id) {
  const win = electron().BrowserWindow.fromId(id);
  if (!win || win.isDestroyed()) throw new Error(`Editor window ${id} is closed or unavailable.`);
  return win;
}

async function messages(params) {
  const packages = Editor.Package.getPackages();
  const list = Array.isArray(packages) ? packages : Object.values(packages);
  const result = [];
  for (const pkg of list) {
    if (pkg.enable === false || pkg.invalid) continue;
    const info = pkg.info || pkg.package || (pkg.path ? JSON.parse(fs.readFileSync(path.join(pkg.path, 'package.json'), 'utf8')) : pkg);
    const name = info.name || pkg.name;
    if (params.package && name !== params.package) continue;
    for (const [message, metadata] of Object.entries(info.contributions?.messages || {})) {
      if (params.filter && !`${name}:${message}`.toLowerCase().includes(params.filter.toLowerCase())) continue;
      if (params.publicOnly && !metadata.public) continue;
      const entry = { package: name, message, public: !!metadata.public };
      for (const key of ['description', 'doc', 'example']) {
        if (metadata[key]) entry[key] = metadata[key].startsWith('i18n:') ? Editor.I18n.t(metadata[key].slice(5)) : metadata[key];
      }
      result.push(entry);
    }
  }
  const offset = params.offset || 0;
  const limit = Math.min(params.limit || 100, 500);
  return { total: result.length, offset, messages: result.slice(offset, offset + limit) };
}

function menuItems(menu, parent = []) {
  return (menu?.items || []).map((item, index) => {
    const route = [...parent, index];
    return { path: route, label: item.label, type: item.type, enabled: item.enabled, visible: item.visible,
      accelerator: item.accelerator, children: menuItems(item.submenu, route) };
  });
}

async function openPreviewUrl(url, p) {
  for(const [k,v] of Object.entries(p.query||{}))url.searchParams.set(k,v);
  let win = [...previewWindows.values()].find(w => !w.isDestroyed());
  if (!win) {
    win = new (electron().BrowserWindow)({ width: p.width || 1100, height: p.height || 800, show: true, title: 'Cocos MCP · Game Preview', webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    previewWindows.set(win.id, win);
    previewLogs.set(win.id, []);
    const id = win.id;
    win.on('closed', () => { previewWindows.delete(id); previewLogs.delete(id); previewOrigins.delete(id); });
    win.webContents.on('console-message', (...args) => {
      const details = typeof args[1] === 'number' ? { level: args[1], message: args[2], line: args[3], source: args[4] } : args[1] || args[0];
      const logs = previewLogs.get(id);
      if (!logs) return;
      const redact=s=>String(s||'').replace(/(bearer\s+|(?:token|password|secret|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)([^,;"'\s]+)/gi,'$1[redacted]').replace(/([?&][\w-]+=)[^&\s]*/g,'$1[redacted]');
      logs.push({ time: Date.now(), level: details.level, message:redact(details.message).slice(0,2000), line: details.lineNumber ?? details.line, source:redact(details.sourceId ?? details.source).split('?')[0] });
      if (logs.length > 200) {logs.shift();logs.dropped=(logs.dropped||0)+1}
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, target) => { if (new URL(target).origin !== previewOrigins.get(id)) event.preventDefault(); });
  } else win.setSize(p.width || 1100, p.height || 800);
  previewOrigins.set(win.id, url.origin);
  previewLogs.set(win.id, []);
  if (win.mcpFit) { win.webContents.removeListener('did-finish-load',win.mcpFit); delete win.mcpFit; }
  await win.loadURL(url.href); win.show(); win.setContentSize(p.width || 1100, p.height || 800);
  if (p.fitViewport) {
    // A scene save may cause a second navigation. Reapply to each loaded document.
    const fit = async () => {
      const web=win.webContents;
      await web.insertCSS('.toolbar{display:none!important}#content,#content .contentWrap,#GameDiv{position:fixed!important;inset:0!important;top:0!important;width:100vw!important;height:100vh!important;transform:none!important;margin:0!important;padding:0!important}');
      await web.executeJavaScript(`(()=>{
        if (window.__mcpFitInstalled) return;
        window.__mcpFitInstalled=true;
        const deadline=performance.now()+15000;
        const timer=setInterval(async()=>{
          if(performance.now()>deadline){clearInterval(timer);return}
          if(!window.System?.import || !document.getElementById('GameCanvas')?.width)return;
          const cc=await window.System.import('cc');
          if(!cc.director?.getScene())return;
          clearInterval(timer);
          const resize=()=>{cc.screen.windowSize=new cc.Size(Math.round(innerWidth*devicePixelRatio),Math.round(innerHeight*devicePixelRatio))};
          window.addEventListener('resize',()=>requestAnimationFrame(resize));
          resize();
        },200);
      })()`);
    };
    const apply=()=>fit().catch(()=>{ /* navigation can destroy the prior document */ });
    win.webContents.on('did-finish-load',apply);
    win.mcpFit=apply;
    void apply();
  }
  return { windowId: win.id, url: url.href, loaded: true, runtimeVerified: false, note: 'Page loaded, not proof the game is ready. Observe screenshot and runtime evidence, then use editor.input.' };
}

async function dispatch(action, p, capture, workflowTaskId) {
  await check(action, p);
  const operation = catalog.find(op => op.action === action);
  if (operation) { p = workflow.defaults(operation.inputSchema, p || {}); workflow.validate(operation.inputSchema, p); }
  if (['status', 'operation.status', 'operation.result', 'events'].includes(action)) return bridge.query(action, p);
  if (action === 'workflow.history') return tasks.history(p);
  if (action === 'workflow.report') return tasks.report(p);
  if (action === 'workflow.pause') return tasks.pause(p.taskId);
  if (action === 'workflow.submit') return tasks.submit(p,work=>bridge.schedule(work));
  if (action === 'workflow.cancel') return tasks.cancel(p.taskId);
  if (action === 'workflow.cleanup') return tasks.cleanup(p);
  if (action === 'scene.checkpoint') return recovery.checkpoint(p);
  if (action === 'scene.restore') return recovery.restore(p);
  if (projectTools.actions.has(action)) return projectTools.run(action,p);
  if (previewTools.actions.has(action)) return previewTools.run(action,p);
  if(action==='render.model')return require('./model-inspect.cjs').inspectModel({request,dispatch,project:()=>Editor.Project.path},p.asset);
  if(action==='render.material')return require('./material.cjs').material({request,dispatch,project:()=>Editor.Project.path},p);
  if(['render.inspect','runtime.monitor','runtime.recording'].includes(action)){
    const win=previewWindows.get(p.windowId);
    if(!win||win.isDestroyed())throw Error('Expected an owned game preview.');
    const args={...p,op:action};
    if(action==='runtime.monitor')args.id=require('crypto').randomUUID();
    return win.webContents.executeJavaScript(`(${require('./av-browser.cjs')})(${JSON.stringify(args)})`);
  }
  if (['runtime.inspect','runtime.properties','runtime.sample','runtime.tree','runtime.performance','animation.control','animation.graph','spine.control','ui.hitTest'].includes(action)) {
    const win = previewWindows.get(p.windowId);
    if (!win || win.isDestroyed()) throw new Error('Runtime operations require a dedicated MCP preview window.');
    if(action==='runtime.properties'||action==='runtime.sample') {
      const result=await win.webContents.executeJavaScript(`(${sampleRuntime})(${JSON.stringify({...p,op:action})},${runtimeBrowser})`);
      if(action==='runtime.properties' && result.pending)throw Error(result.pending);
      return result;
    }
    return win.webContents.executeJavaScript(`(${runtimeBrowser.toString()})(${JSON.stringify({ ...p, op:action, domain: action.split('.')[0] })})`);
  }
  if (action.startsWith('build.')) return build.dispatch(action, p, workflowTaskId);
  if (['font.inspect','text.inspect','text.configure','ui.measure','ui.validate'].includes(action)) return typography.dispatch(action,p);
  if (action === 'ui.layout') return uiLayout.dispatch(action, p);
  if (['ui.theme','ui.design','ui.list'].includes(action)) return design(action,p);
  if (['scene.view','reference.image'].includes(action)) return editorView.dispatch(action,p);
  if (action.startsWith('animation.') || action.startsWith('spine.')) return animation.dispatch(action, p);
  if (['asset.info', 'asset.graph', 'asset.import', 'asset.copy', 'asset.move', 'asset.reimport', 'asset.replace.plan', 'asset.replace.apply', 'asset.restore'].includes(action)) return resources.dispatch(action, p);
  if (action.startsWith('prefab.')) return prefabs.dispatch(action, p);
  if (['node.resolve', 'component.properties', 'component.patch', 'script.status', 'script.attach', 'button.events'].includes(action)) return development.dispatch(action, p);
  if (action === 'workflow.assert') return workflow.assertScalar(p);
  if (action === 'workflow.execute') {
    if (p.persistent && p.dryRun && p.steps?.some(s=>['workflow.submit','workflow.pause','workflow.resume','workflow.cancel','workflow.cleanup'].includes(s.op))) {
      throw new Error('Task control operations require a non-persistent batch.');
    }
    return p.persistent && !p.dryRun ? tasks.runQueued(p,capture) : batch(p, { capture });
  }
  if (action === 'workflow.resume') {
    if (p.taskId) {
      if (p.resumeId) throw new Error('Supply only one recovery ID.');
      return tasks.resume(p,capture);
    }
    if (!p.failedId || !p.resumeId || p.inputs) throw new Error('Supply resumeId and failedId.');
    const { steps, prior, scene, priorChecks } = readCheckpoint(p);
    if ((await request('scene','query-node-tree'))?.uuid !== scene) throw new Error('Scene changed since checkpoint.');
    const result = await batch({ steps, dryRun: p.dryRun }, {
      prior: new Map(prior), priorChecks, capture, ready: () => checkpoints.delete(p.resumeId)
    });
    return { ...result, skippedCompleted: prior.length };
  }
  if (studio.actions.has(action)) return studio.run(action, p);
  if (['ui.build', 'ui.templates', 'scene.snapshot', 'scene.diff', 'scene.validate', 'knowledge.query'].includes(action)) return features.dispatch(action, p);
  switch (action) {
    case 'preview.open': {
      if (await request('scene', 'query-dirty')) throw new Error('Save the scene explicitly before previewing; preview must represent saved project content.');
      const url = new URL(await request('preview', 'query-preview-url'));
      if (url.protocol !== 'http:' || !url.port || url.username || url.password) throw new Error('Creator did not provide a supported local HTTP preview URL.');
      url.hostname = '127.0.0.1';
      if (p.testEvidence) url.searchParams.set('mcp-test', '1');
      return openPreviewUrl(url, p);
    }

    case 'preview.status': {
      const win = previewWindows.get(p.windowId);
      if (!win || win.isDestroyed()) throw new Error('This is not a preview window owned by the MCP.');
      const page = await win.webContents.executeJavaScript(`({readyState:document.readyState, canvases:Array.from(document.querySelectorAll('canvas')).map(c=>{const r=c.getBoundingClientRect();return {id:c.id,width:c.width,height:c.height,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}}),testEvidence:document.getElementById('mcp-demo-evidence')?.textContent || null,testClickTargets:document.getElementById('mcp-demo-evidence')?.dataset.clickTargets || null})`);
      const logs = (previewLogs.get(win.id) || []).filter(item => !p.since || item.time >= p.since);
      return { windowId: win.id, url: win.webContents.getURL(), loading: win.webContents.isLoading(), contentBounds: win.getContentBounds(), page, logs: logs.slice(-(p.limit || 30)), totalRetainedLogs: logs.length,
        droppedLogs:previewLogs.get(win.id)?.dropped||0, omittedLogs:Math.max(0,logs.length-(p.limit||30)),
        note: 'DOM loaded/canvas existence is not game-ready. testEvidence is supplied only by an explicitly instrumented sample. Logs cover this preview window since its latest load.' };
    }
    case 'preview.close': {
      const win = previewWindows.get(p.windowId);
      if (!win || win.isDestroyed()) throw new Error('This is not a preview window owned by the MCP.');
      win.destroy(); return { closed: p.windowId };
    }
    case 'editor.messages': return messages(p);
    case 'editor.logs': {
      const all = Editor.Logger.query();
      const logs = all.filter(log => (!p.level || log.type === p.level) && (!p.filter || String(log.message).toLowerCase().includes(p.filter.toLowerCase())) && (!p.since || log.time >= p.since));
      return { total: logs.length, logs: clean(logs.slice(-(p.limit || 100))) };
    }
    case 'editor.api': {
      let filename;
      if (p.source === 'editor') filename = path.join(Editor.App.path, 'node_modules', '@cocos', 'creator-types', 'editor', 'editor.d.ts');
      else if (p.source === 'engine') filename = path.join(Editor.Project.path, 'temp', 'declarations', 'cc.d.ts');
      else {
        const packages = Editor.Package.getPackages();
        const list = Array.isArray(packages) ? packages : Object.values(packages);
        const pkg = list.find(item => item.name === p.package);
        if (!pkg) throw new Error('Package not installed.');
        filename = path.join(pkg.path, '@types', p.source === 'types' ? 'public.d.ts' : 'message.d.ts');
      }
      if (!fs.existsSync(filename)) throw new Error('This package does not publish that declaration file. Use editor_messages documentation or inspect the package via editor_script.');
      const lines = fs.readFileSync(filename, 'utf8').split(/\r?\n/);
      const start = p.startLine || 1;
      const matches = p.search ? lines.map((text, i) => ({ line: i + 1, text })).filter(x => x.text.toLowerCase().includes(p.search.toLowerCase())) : [];
      return { source: p.source, totalLines: lines.length, startLine: start,
        lines: p.search ? matches.slice(0, p.limit || 100) : lines.slice(start - 1, start - 1 + (p.limit || 100)).map((text, i) => ({ line: start + i, text })),
        ...(p.search ? { totalMatches: matches.length } : {}) };
    }
    case 'editor.request': {
      if (p.package === 'cocos-creator-mcp' && p.message === 'workflow-action' && p.mode !== 'send') {
        workflowPanelAction(p.args?.[0]);
        return dispatch(p.args[0], p.args[1]);
      }
      if (p.package === 'cocos-creator-mcp' && p.message === 'prefab-action' && p.mode !== 'send') {
        prefabPanelAction(p.args?.[0]);
        return dispatch(p.args[0], p.args[1]);
      }
      // A template invoked through MCP is already inside the bridge queue.
      // Do not enqueue another HTTP request behind the operation awaiting it.
      if (p.package === 'cocos-creator-mcp' && p.message === 'run-template' && p.mode !== 'send') {
        return runTemplate(p.args?.[0], p.args?.[1] ?? true, async (action, params) => ({ result: await dispatch(action, params) }));
      }
      if (p.package === 'cocos-creator-mcp' && p.message === 'open-preview' && p.mode !== 'send') return dispatch('preview.open', {});
      if (p.mode === 'send') {
        Editor.Message.send(p.package, p.message, ...(p.args || []));
        return { sent: true, completed: false };
      }
      return clean(await request(p.package, p.message, ...(p.args || [])));
    }
    case 'editor.script': {
      if (p.context === 'scene') return request('scene', 'execute-scene-script', { name: 'cocos-creator-mcp', method: 'execute', args: [p.code, p.args || {}] });
      return clean(await new AsyncFunction('Editor', 'require', 'args', p.code)(Editor, require, p.args || {}));
    }
    case 'scene.tree': {
      const tree=await request('scene','query-node-tree',...(p.uuid?[p.uuid]:[]));
      return p.fields||p.cursor||p.limit||p.since?scenePages.page(tree,p,Editor.Project.path):tree;
    }
    case 'scene.open': {
      if (await request('scene', 'query-dirty')) throw new Error('The current scene has unsaved edits. Save it explicitly before switching scenes.');
      const uuid = p.asset.startsWith('db://') ? await request('asset-db', 'query-uuid', p.asset) : p.asset;
      if (!uuid) throw new Error('Scene asset not found.');
      if (await request('scene', 'open-scene', uuid) === false || await request('scene', 'query-current-scene') !== uuid) throw new Error('Scene open failed or was not confirmed.');
      return { opened: uuid };
    }
    case 'scene.save': {
      const uuid = await request('scene', 'save-scene');
      const dirty = await request('scene', 'query-dirty');
      if (dirty || !uuid) throw new Error('Scene was not saved. Untitled scenes may require a Save As dialog; inspect the editor.');
      return { uuid, dirty };
    }
    case 'node.inspect': {
      const object = await request('scene', p.kind === 'component' ? 'query-component' : 'query-node', p.uuid);
      if (!object) throw new Error(`Object ${p.uuid} does not exist in the current scene.`);
      return object;
    }
    case 'node.create': {
      const parent = p.parent || (await request('scene', 'query-node-tree'))?.uuid;
      if (!parent) throw new Error('Open a scene before creating nodes.');
      const uuid = await request('scene', 'create-node', { ...p, parent, snapshot: true });
      if (!uuid) throw new Error('Creator did not create the node. Check the parent and asset UUID.');
      return uuid;
    }
    case 'node.remove': {
      const tree = await request('scene', 'query-node-tree');
      const { resolveNode, indexTree } = require('./development-model.cjs');
      for (const id of p.uuids) {
        if (id === tree?.uuid || resolveNode(tree, id).uuid !== id) throw new Error('Expected a project node UUID.');
      }
      const result = await request('scene', 'remove-node', { uuid: p.uuids });
      const after = await request('scene', 'query-node-tree');
      if (result === false || !after?.uuid || after.uuid !== tree.uuid || indexTree(after).some(n => p.uuids.includes(n.uuid))) throw new Error('Node deletion rejected or unverified. Inspect the hierarchy.');
      return { removed: p.uuids, verified: true };
    }
    case 'node.duplicate':
    case 'node.reparent': {
      const { indexTree } = require('./development-model.cjs');
      const tree = await request('scene', 'query-node-tree');
      const before = new Map(indexTree(tree).map(n => [n.uuid, n.parent]));
      const duplicate = action === 'node.duplicate';
      const ids = new Set(p.uuids);
      if (ids.size !== p.uuids.length || ids.has(tree.uuid) || p.uuids.some(id => !before.has(id))) {
        throw new Error('Expected distinct project node UUIDs.');
      }
      if (!duplicate) {
        if (!before.has(p.parent)) throw new Error('Parent not found.');
        for (let id = p.parent; id && id !== tree.uuid; id = before.get(id)) {
          if (ids.has(id)) throw new Error('Invalid parent cycle.');
        }
      }
      const result = duplicate ? await request('scene', 'duplicate-node', p.uuids)
        : await request('scene', 'set-parent', { parent: p.parent, uuids: p.uuids, keepWorldTransform: p.keepWorldTransform });
      const after = await request('scene', 'query-node-tree');
      const nodes = new Map(indexTree(after).map(n => [n.uuid, n.parent]));
      const verified = after.uuid === tree.uuid && Array.isArray(result) && result.length === ids.size &&
        new Set(result).size === ids.size && result.every((id, i) => nodes.has(id) && (duplicate
          ? !before.has(id) && nodes.has(p.uuids[i]) && nodes.get(id) === before.get(p.uuids[i])
          : ids.has(id) && nodes.get(id) === p.parent));
      if (!verified) throw new Error('Hierarchy change rejected or unverified. Inspect the tree before retrying.');
      return result;
    }
    case 'property.set': {
      let targetUuid = p.uuid;
      let targetPath = p.path;
      if (!await request('scene', 'query-node', p.uuid)) {
        const component = await request('scene', 'query-component', p.uuid);
        targetUuid = component?.value?.node?.value?.uuid;
        if (!targetUuid) throw new Error('Target node or component does not exist.');
        const node = await request('scene', 'query-node', targetUuid);
        const index = node?.__comps__?.findIndex(item => item.value?.uuid?.value === p.uuid);
        if (index === undefined || index < 0) throw new Error('Component owner could not be resolved. Re-query the scene.');
        targetPath = `__comps__.${index}.${p.path}`;
      }
      const recording = await request('scene', 'begin-recording', targetUuid);
      let verified = false;
      try {
        const result = await request('scene', 'set-property', { uuid: targetUuid, path: targetPath, dump: p.dump, record: false });
        if (result === false) throw new Error('Creator rejected the property edit. Re-query the object and use its property dump.');
        if (!p.path.includes('.') && Object.hasOwn(p.dump,'value')) {
          const {decode,equal} = require('./development-model.cjs');
          const state = targetUuid === p.uuid ? await request('scene','query-node',targetUuid) : (await request('scene','query-component',p.uuid))?.value;
          const observed=state?.[p.path];
          if (!observed || !equal(decode(observed),decode(p.dump))) throw new Error('Property readback mismatch. Inspect '+p.path+' before retrying.');
          verified = true;
        }
        await request('scene', 'end-recording', recording);
      } catch (error) {
        await request('scene', 'cancel-recording', recording);
        throw error;
      }
      return { applied: true, uuid: p.uuid, path: p.path, verified };
    }
    case 'component.add': {
      const before = await request('scene', 'query-node', p.uuid);
      if (!before) throw new Error('Target node does not exist.');
      const existing = new Set(before.__comps__?.map(c=>c.value?.uuid?.value));
      if (await request('scene', 'create-component', p) === false) throw new Error('Creator rejected component creation.');
      const node = await request('scene', 'query-node', p.uuid);
      if (!node?.__comps__?.some(component => (component.type === p.component || component.cid === p.component) && component.value?.uuid?.value && !existing.has(component.value.uuid.value))) {
        throw new Error('Component was not found after creation. Inspect editor_logs and the registered component class name.');
      }
      return node;
    }
    case 'component.remove': {
      const owner = (await request('scene', 'query-component', p.uuid))?.value?.node?.value?.uuid;
      if (!owner) throw new Error('Component owner not found.');
      const result = await request('scene', 'remove-component', p);
      const after = await request('scene', 'query-node', owner);
      if (result === false || !Array.isArray(after?.__comps__) || after.__comps__.some(c => c.value?.uuid?.value === p.uuid)) throw new Error('Component deletion rejected or unverified. Inspect the owner.');
      return { removed: p.uuid, verified: true };
    }
    case 'selection': {
      if (p.uuids) {
        Editor.Selection.clear(p.type || 'node');
        if (p.uuids.length) Editor.Selection.select(p.type || 'node', p.uuids);
      }
      return { type: p.type || 'node', uuids: Editor.Selection.getSelected(p.type || 'node') };
    }
    case 'asset.query': {
      const result = await request('asset-db', 'query-assets', { pattern: p.pattern, ...(p.type ? { ccType: p.type } : {}) });
      return { total: result.length, assets: result.slice(p.offset || 0, (p.offset || 0) + (p.limit || 100)) };
    }
    case 'asset.write': {
      if (!p.url.startsWith('db://assets/') || p.url.includes('..') || p.url.endsWith('.meta')) throw new Error('Use db://assets/... without traversal or .meta suffix.');
      const current = await request('asset-db', 'query-asset-info', p.url);
      if (p.mode === 'create' && current) throw new Error('Asset already exists. Use mode=save explicitly.');
      if (p.mode === 'save' && !current) throw new Error('Asset does not exist. Use mode=create.');
      return request('asset-db', p.mode === 'save' ? 'save-asset' : 'create-asset', p.url, p.content);
    }
    case 'project.read': {
      const filename = projectPath(p.path);
      if (fs.statSync(filename).size > 1024 * 1024) throw new Error('File exceeds 1 MiB; use a script for targeted reading.');
      return { path: p.path, content: fs.readFileSync(filename, 'utf8') };
    }
    case 'project.files': return fs.readdirSync(projectPath(p.path || '.'), { withFileTypes: true })
      .filter(e => !['temp', 'library', 'node_modules', '.git', '.svn'].includes(e.name))
      .map(e => ({ name: e.name, directory: e.isDirectory(), symlink: e.isSymbolicLink() }));
    case 'editor.panel': {
      const newlyOpened = await Editor.Panel.open(p.name);
      if (!await Editor.Panel.has(p.name)) throw new Error('Creator could not open that panel. Check its registered name.');
      return { opened: p.name, newlyOpened: !!newlyOpened };
    }
    case 'editor.windows': return electron().BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => ({
      id: w.id, title: w.getTitle(), visible: w.isVisible(), focused: w.isFocused(), minimized: w.isMinimized(), contentBounds: w.getContentBounds(),
      url: w.webContents.getURL(), zoomFactor: w.webContents.getZoomFactor(),
    }));
    case 'editor.window': {
      const win = getWindow(p.windowId);
      if (p.action === 'focus') { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
      else win[p.action]();
      return { windowId: win.id, visible: win.isVisible(), minimized: win.isMinimized(), contentBounds: win.getContentBounds() };
    }
    case 'editor.screenshot': {
      const win = getWindow(p.windowId);
      const bounds = win.getContentBounds();
      if (win.isMinimized() || !bounds.width || !bounds.height) throw new Error('Restore the window with editor_window before capturing. A minimized window can return a stale image.');
      let image = await win.webContents.capturePage();
      if (image.isEmpty()) throw new Error('Window capture is empty. Make the editor window visible and retry.');
      const originalSize = image.getSize();
      if (p.maxWidth && originalSize.width > p.maxWidth) image = image.resize({ width: p.maxWidth });
      return { mimeType: 'image/png', data: image.toPNG().toString('base64'), originalSize, imageSize: image.getSize(), contentBounds: win.getContentBounds() };
    }
    case 'editor.input': {
      const win = getWindow(p.windowId);
      if (win.isMinimized() || !win.isVisible()) throw new Error('Focus the window with editor_window before sending input.');
      win.focus();
      if (p.text !== undefined) await win.webContents.insertText(p.text);
      for (const e of p.events || []) {
        const mouseButton = e.type === 'mouseDown' || e.type === 'mouseUp';
        win.webContents.sendInputEvent(mouseButton ? { clickCount: 1, ...e } : e);
        // Give Chromium a frame to consume focus/down/up before the next event.
        await new Promise(resolve => setTimeout(resolve, mouseButton ? 16 : 1));
      }
      return { dispatched: true, events: p.events?.length || 0, textInserted: p.text !== undefined, verified: false };
    }
    case 'editor.menu': {
      const menu = electron().Menu.getApplicationMenu();
      if (!p.path) return menuItems(menu);
      let item;
      let current = menu;
      for (const index of p.path) { item = current?.items[index]; current = item?.submenu; }
      if (!item || !item.enabled || item.visible === false || item.submenu || typeof item.click !== 'function') throw new Error('Menu item is unavailable or is a submenu.');
      item.click(item, electron().BrowserWindow.getFocusedWindow(), {});
      return { dispatched: true, label: item.label, verified: false };
    }
    default: throw new Error(`Unknown action: ${action}`);
  }
}

exports.load = async function () {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { paused: saved.paused === true, allowScripts: saved.allowScripts !== false, sceneFirst: saved.sceneFirst !== false, allowBusinessScripts: saved.allowBusinessScripts === true };
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[Cocos MCP] Ignoring invalid settings:', error.message); }
  const project = () => Editor.Project.path;
  recovery = require('./scene-recovery.cjs').createRecovery({ project, request });
  tasks = require('./tasks.cjs').createTasks({ project, catalog, batch, check, recovery, buildReceipt:build.receipt });
  bridge = await startBridge({ project: project(), version: Editor.App.version, dispatch, enqueue:tasks.enqueue, record: callLog.record, controls: () => ({ ...settings }) });
  httpService = require('./service.cjs').service(Editor.Project.path, connection({ directory: __dirname, project: Editor.Project.path }));
  await httpService.load();
  console.log('[Cocos MCP] Local bridge ready for project:', Editor.Project.path);
};
exports.unload = async function () {
  tasks?.stop?.();
  projectTools.dispose();
  scenePages.invalidate();
  try {
    await Promise.all([httpService?.close(), bridge?.close()]);
  } finally {
    bridge = httpService = undefined;
    await build.dispose();
    for (const win of previewWindows.values()) if (!win.isDestroyed()) win.destroy();
    previewWindows.clear(); previewLogs.clear(); previewOrigins.clear();
    checkpoints.clear();
  }
};
function prefabPanelAction(action) {
  if (!['selection', 'prefab.inspect', 'prefab.validate', 'prefab.create', 'prefab.open', 'prefab.save', 'prefab.close'].includes(action)) throw new Error('Unsupported prefab panel action.');
}
function workflowPanelAction(action) {
  if (['ui.layout','ui.fixLayout'].includes(action)) return;
  if (!['selection', 'font.inspect', 'text.inspect', 'text.configure', 'ui.measure', 'ui.validate', 'scene.view', 'reference.image', 'asset.info', 'asset.graph', 'animation.inspect', 'animation.sample', 'spine.inspect', 'build.platforms', 'build.start', 'build.status', 'build.logs', 'build.artifacts', 'build.preview', 'build.stopServer'].includes(action)) throw new Error('Unsupported workflow panel action.');
}
async function runTemplate(id, dryRun, run) {
  if (!Object.hasOwn(require('./templates.cjs'), id)) throw new Error('Unknown template.');
  const output = await run('workflow.execute', { steps: [{ id: 'ui', op: 'ui.build', params: { template: id, dryRun } }] });
  const built = output.result?.steps?.[0]?.result;
  if (!dryRun && built?.root) {
    try { await exports.methods.locateUI(built.root); output.located = true; }
    catch (error) { output.locationWarning = `UI was generated, but locating it failed: ${error.message}`; }
  }
  return output;
}
let taskFocus;
exports.methods = {
  async taskPanel(action,taskId,review) {
    if(action==='open'){
      taskFocus=taskId||'latest';
      return Editor.Panel.open('cocos-creator-mcp.advanced');
    }
    if(action==='focus'){
      const focus=taskFocus;
      taskFocus=undefined;
      return focus||null;
    }
    if(action==='list') return tasks.history({limit:30}).tasks;
    if(action==='detail') return tasks.report({taskId,details:true,limit:100});
    if(action==='pause') return tasks.pause(taskId);
    if(action==='cancel') return tasks.cancel(taskId);
    if(action==='resume') return (await bridge.runLocal('workflow.resume',{taskId,review,dryRun:!review})).result;
    throw Error('Unknown task panel action.');
  },
  async openLog() {
    const name = 'cocos-creator-mcp.log';
    if (await Editor.Panel.has(name)) return Editor.Panel.focus(name);
    if (Editor.Panel.openBeside && await Editor.Panel.has('console')) {
      await Editor.Panel.openBeside('console', name);
      if (await Editor.Panel.has(name)) return true;
    }
    return Editor.Panel.open(name);
  },
  readLog(after, session) { return callLog.read(after, session); },
  clearLog() { callLog.clear(); },
  async workflowAction(action, params) {
    workflowPanelAction(action);
    return (await bridge.runLocal(action, params)).result;
  },
  async prefabAction(action, params) {
    prefabPanelAction(action);
    return (await bridge.runLocal(action, params)).result;
  },
  async openPreview() { return bridge.runLocal('preview.open', {}); },
  showStatus() { console.log('[Cocos MCP]', bridge?.getStatus() || 'Not started'); },
  openPanel() { return Editor.Panel.open('cocos-creator-mcp'); },
  async quickService(action, value) {
    const setup = connection({ directory: __dirname, project: Editor.Project.path });
    if (action === 'codex') {
      if (!setup.ready) throw new Error(setup.error);
      const dir = path.join(Editor.Project.path, '.codex');
      fs.mkdirSync(dir, {recursive:true});
      const target = path.join(dir, 'config.toml');
      try { fs.writeFileSync(target, setup.toml, {flag:'wx'}); }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        return fs.readFileSync(target,'utf8').trim() === setup.toml.trim() ? 'configured' : 'exists';
      }
      return 'configured';
    }
    if (action !== 'status') await httpService.control(action, value);
    const { project, editorVersion, history } = bridge.dashboard();
    return { project, editorVersion, editorPid:process.pid, stdioPids:bridge.stdioPids(), ...settings, http:httpService.status(), config:setup.config, toml:setup.toml, version:require('./package.json').version,
      currentTask: tasks.current(),
      recent:history.slice(0,8).map(({queuedAt,action,state})=>({queuedAt,action,state})) };
  },
  dashboard() {
    const setup = connection({ directory: __dirname, project: Editor.Project.path });
    return { ...bridge?.dashboard(), settings: { ...settings }, config: setup.config, toml: setup.toml, installationReady: setup.ready, installationMode: setup.mode, installationError: setup.error, mcpVersion: require('./package.json').version, catalog: catalog.map(({ inputSchema, ...op }) => op), templates: Object.entries(require('./templates.cjs')).map(([id, t]) => ({ id, title: t.title, description: t.description })) };
  },
  operationSchema(action) {
    const op = catalog.find(item => item.action === action);
    if (!op) throw new Error('Unknown operation.');
    return op;
  },
  async runTemplate(id, dryRun = true) {
    return runTemplate(id, dryRun, (action, params) => bridge.runLocal(action, params));
  },
  async locateUI(uuid) {
    const tree = await request('scene', 'query-node-tree');
    function contains(node) { return node.uuid === uuid || (node.children || []).some(contains); }
    if (!contains(tree)) throw new Error('UI node is not in the current editable scene. Generate it again or reopen the correct scene.');
    Editor.Selection.clear('node');
    Editor.Selection.select('node', [uuid]);
    await request('scene', 'change-is2D', true);
    await request('scene', 'focus-camera', [uuid]);
    return { selected: uuid, focused: true };
  },
  setSettings(next) {
    if (!next || Object.keys(next).some(key => !Object.hasOwn(settings, key)) || Object.values(next).some(value => typeof value !== 'boolean')) throw new Error('Invalid settings.');
    settings = { ...settings, ...next };
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
    bridge?.event('settings.changed', settings);
    return { ...settings };
  },
  templatePlan(id) {
    const template = require('./templates.cjs')[id];
    if (!template) throw new Error('Unknown template.');
    return { steps: [{ id: 'ui', op: 'ui.build', params: { template: id, dryRun: true } }] };
  },
  onSceneReady(...args) { scenePages.invalidate(); bridge?.event('scene.ready', args); },
  onSceneSave(...args) { bridge?.event('scene.saved', args); },
  onCompiled(...args) { scenePages.invalidate(); projectTools.invalidate(); bridge?.event('programming.compiled', args); },
  onBuildChanged(...args) { bridge?.event('builder.taskChanged', args); },
  onAssetChanged(...args) { scenePages.invalidate(); projectTools.invalidate(); resources.invalidate(); bridge?.event('asset.changed', args); },
};
