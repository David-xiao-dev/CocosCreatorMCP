'use strict';
const request = (...args) => Editor.Message.request('cocos-creator-mcp','quick-service',...args);
exports.$ = { root:'#quick' };
exports.template = `<section id="quick">
<header><strong>Cocos Creator MCP</strong><small id="version"></small></header>
<article>
<div class="line"><b id="state">正在检查服务…</b><span id="port"></span></div>
<div id="project"></div>
<div id="processes"></div>
<div id="last"></div>
</article>
<div class="actions"><button id="copy" disabled>复制 HTTP 地址</button><button id="json" disabled>复制 STDIO 配置</button></div>
<p id="note" role="status"></p>
<label title="优先保存可编辑节点，限制 MCP 直接写入代码资产及执行通用脚本"><input id="sceneFirst" type="checkbox" checked> 直接编辑场景（所见即所得）</label>
<label title="脚本会在项目中执行。通用消息和编辑器脚本仍受限。"><input id="business" type="checkbox"> 所见即所得模式下允许业务脚本写入</label>
<details><summary>连接设置</summary>
<label><input id="auto" type="checkbox"> 随项目启动 HTTP 服务</label>
<div class="line"><span>端口</span><input type="number" min="1024" max="65535" id="number"><button id="restart">应用并重启</button><button id="stop">停止</button></div>
<p>仅限本机。端口被占用时自动更换，请重新复制地址。</p>
<button id="tasks">任务</button> <button id="more">高级工具</button> <button id="codex" title="创建当前项目的 .codex/config.toml，已有文件会保留">配置 Codex</button> <button id="toml">复制 TOML</button>
</details>
<details><summary>最近操作</summary><button id="openLog">打开 MCP 调用日志</button><pre id="log"></pre></details>
</section>`;
exports.style = `
:host{display:block;height:100%;overflow:auto;background:#181c24;color:#e8eef6}
#quick{padding:24px;max-width:550px;margin:auto;font:14px/1.55 "Microsoft YaHei",sans-serif}
header,.line,.actions{display:flex;align-items:center;gap:10px}
header{margin-bottom:18px;font-size:21px}
small,p,#last,#version{color:#a3b0c2;font-size:12px}
article{border-radius:12px;padding:18px;background:#222b37;border:1px solid #364352}
#state{font-size:17px;color:#ffbe79}
#state.live{color:#75e0bc}
#state:before{content:"●";margin-right:9px}
#port{margin-left:auto;color:#c2cfe0;font:13px monospace}
#project{margin:9px 0 4px;overflow-wrap:anywhere}
.actions{margin-top:18px}
button,input{color:#e9eff7;border:1px solid #455163;border-radius:7px;background:#2a3442;padding:8px;cursor:pointer}
button:hover{filter:brightness(1.18)}
button:disabled{opacity:.5}
.actions button{flex:1;height:42px;font-weight:600}
#copy{background:#7ce3c7;color:#103b35;border:none}
#number{width:70px}
summary{cursor:pointer;padding:12px 0}
details{border-top:1px solid #353d49}
label{display:block;margin-bottom:12px}
#note{min-height:36px;margin:10px 0;overflow-wrap:anywhere}
pre{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
`;
exports.ready=function(){
 const root=this.$.root, $=id=>root.querySelector('#'+id);
 let data,busy=false,closed=false;
 const note=t=>$("note").textContent=t;
 function draw(d){
   if(closed)return;
   const h=d.http;
   if(!data || data.http.port!==h.port)$('number').value=h.port;
   data=d;
   $('auto').checked=h.auto;
   $('sceneFirst').checked=d.sceneFirst!==false;
   $('business').checked=d.allowBusinessScripts===true;
   $('business').disabled=!d.sceneFirst;
   $('version').textContent=d.version;
   $('state').textContent=h.running?'HTTP 服务运行中':h.error?'HTTP 启动失败':'HTTP 已停止';
   $('state').classList.toggle('live',h.running);
   $('port').textContent=h.running?'127.0.0.1:'+h.port:'配置端口 '+h.port;
   $('processes').textContent='编辑器 PID '+d.editorPid+' · HTTP PID '+(h.pid || '无')+' · STDIO PID '+(d.stdioPids.join(', ') || '未连接');
   $('project').textContent=d.project;
   $('last').textContent='Creator '+d.editorVersion+(d.paused?' · 编辑已暂停':'')+(h.activity?' · 最近请求 '+new Date(h.activity).toLocaleTimeString():'');
   const task=d.currentTask;
   $('tasks').textContent=task?'任务 '+task.completed+'/'+task.total:'任务';
   $('tasks').title=task?.name||'查看任务记录';
   $('tasks').onclick=()=>run(()=>Editor.Message.request('cocos-creator-mcp','task-panel','open',task?.taskId));
   $('stop').disabled=$('copy').disabled=!h.running;
   $('json').disabled=!d.config;
   $('log').textContent=d.recent.map(r=>new Date(r.queuedAt).toLocaleTimeString()+'  '+r.action+'  '+(r.outcome || r.state)).join('\n')||'暂无操作';
   if(h.error)note(h.error);
 }
 async function run(fn){
   if(busy||closed)return;
   busy=true;
   try{await fn()}catch(e){note(e.message)}finally{busy=false}
 }
 function copy(text){if(text){require('electron').clipboard.writeText(text);note('已复制，请粘贴到可信的 AI 客户端。')}}
 $('sceneFirst').onchange=()=>run(async()=>{
   const sceneFirst=$('sceneFirst').checked;
   await Editor.Message.request('cocos-creator-mcp','set-settings',{sceneFirst});
   draw(await request('status'));
   note(sceneFirst?'已启用场景编辑，限制通用脚本和消息。':'已关闭所见即所得限制。');
 });
 $('business').onchange=()=>run(async()=>{
   await Editor.Message.request('cocos-creator-mcp','set-settings',{allowBusinessScripts:$('business').checked});
   draw(await request('status'));
 });
 $('copy').onclick=()=>copy(data?.http.url);
 $('json').onclick=()=>copy(JSON.stringify(data.config,null,2));
 $('toml').onclick=()=>copy(data?.toml);
 $('codex').onclick=()=>run(async()=>{
   const result=await request('codex');
   if(result==='exists'){
     copy(data?.toml);
     note('已有配置，已复制 STDIO 配置。请手动合并到 .codex/config.toml。');
   }else note('项目配置已就绪。在 Codex 中信任并重新打开此项目，调用 cocos_status 验证。');
 });
 $('more').onclick=()=>run(()=>Editor.Panel.open('cocos-creator-mcp.advanced'));
 $('openLog').onclick=()=>run(()=>Editor.Message.request('cocos-creator-mcp','open-log'));
 $('auto').onchange=()=>run(async()=>draw(await request('auto',$('auto').checked)));
 $('stop').onclick=()=>run(async()=>{draw(await request('stop'));note('HTTP 已停止，STDIO 仍可用。')});
 $('restart').onclick=()=>run(async()=>{
   const port=Number($('number').value);
   draw(await request('restart',port));
   if(data.http.running)note(data.http.port===port?'服务已重启。':'端口被占用，已切换端口，请重新复制地址。');
 });
 const refresh=()=>run(async()=>draw(await request('status')));
 refresh();
 const timer=setInterval(refresh,3000);
 this.dispose=()=>{closed=true;clearInterval(timer)};
};
exports.close=function(){this.dispose?.()};
