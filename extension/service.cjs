'use strict';
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function service(project, setup) {
  const file = path.join(project,'local','cocos-mcp','http.json');
  let options = { port:8765, auto:true, route:'/mcp/' + randomBytes(24).toString('hex') };
  const valid = p => Number.isInteger(p) && p >= 1024 && p <= 65535;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (valid(saved.port) && /^\/mcp\/[a-f0-9]{48}$/.test(saved.route))
      options = {port:saved.port, auto:saved.auto !== false, route:saved.route};
  } catch {}
  let child, port, activity, error, timer, retries = 0;
  let closed = false;
  function save() {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, JSON.stringify(options), {mode:0o600});
  }
  function status() {
    const url = port ? 'http://127.0.0.1:' + port + options.route : '';
    return {port:port || options.port, auto:options.auto, running:!!port, pid:child?.pid, activity, error, url};
  }
  async function stop() {
    clearTimeout(timer);
    const old = child;
    child = port = activity = undefined;
    if (old && old.exitCode === null && !old.signalCode) {
      await new Promise(resolve => {
        const force = setTimeout(() => old.kill('SIGKILL'), 1200);
        const limit = setTimeout(resolve, 2500);
        old.once('exit', () => { clearTimeout(force); clearTimeout(limit); resolve(); });
        if (old.connected) old.disconnect();
        else old.kill();
      });
    }
  }
  async function start() {
    if (closed || child) return;
    error = '';
    if (!setup.ready) { error = setup.error; return; }
    const entry = setup.config.mcpServers.cocos_creator;
    try {
      save();
      const proc = child = fork(entry.args[0], [...entry.args.slice(1),'--local-http',String(options.port)], {
        execPath:entry.command, execArgv:[], windowsHide:true,
        env:{...process.env,...entry.env}, stdio:['ignore','ignore','ignore','ipc'],
      });
      await new Promise(resolve => {
        const timeout = setTimeout(() => { error='启动超时'; proc.kill(); resolve(); },15000);
        const done = () => { clearTimeout(timeout); resolve(); };
        proc.once('error', err => { if (child===proc) { error=err.message; child=undefined; } done(); });
        proc.once('exit', () => {
          done();
          if (child!==proc) return;
          child=port=undefined;
          error='HTTP 服务已退出';
          if (!closed && retries++ < 3) timer=setTimeout(start,1500);
        });
        proc.on('message', info => {
          if (closed || child!==proc) return;
          if (info.ready && proc.connected) proc.send(options.route);
          if (info.activity) activity=info.activity;
          if (valid(info.port)) {
            port=options.port=info.port;
            try { save(); } catch (e) { error=e.message; }
            done();
          }
        });

      });
    } catch (e) { error=e.message; }
  }
  let pending=Promise.resolve();
  function control(action, value) {
    const task=pending.then(async () => {
      if (closed && action!=='stop') throw new Error('HTTP 服务正在关闭');
      if (action==='auto' && typeof value==='boolean') { options.auto=value; save(); }
      else if (action==='stop') await stop();
      else if (action==='restart' && valid(value)) {
        await stop(); retries=0; options.port=value; await start();
      } else throw new Error('端口须为 1024 到 65535 的整数');
      return status();
    });
    pending=task.catch(()=>{});
    return task;
  }
  let closing;
  return {status, control, load:()=>options.auto && start(), close() {
    closed=true;
    return closing ??= Promise.all([pending,stop()]).then(()=>undefined);
  }};
}
module.exports={service};
