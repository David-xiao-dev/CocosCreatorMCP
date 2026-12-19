'use strict';
const call = (method,...args) => Editor.Message.request('cocos-creator-mcp',method,...args);
exports.$ = { root:'#calls' };
exports.template = `<section id="calls">
<header><button id="clear" title="清空 MCP 调用日志">清空</button>
<label><input id="errors" type="checkbox">只看失败</label>
<label><input id="follow" type="checkbox" checked>自动跟随</label>
<span id="count"></span></header>
<div id="rows" role="log"></div></section>`;
exports.style = `
:host{display:block;height:100%;background:#242424;color:#ddd;font:12px/1.5 "Microsoft YaHei",sans-serif}
#calls{height:100%;display:flex;flex-direction:column}
header,label{display:flex;align-items:center;white-space:nowrap}
header{padding:4px 8px;background:#333;gap:10px;border-bottom:1px solid #151515}
button{font:inherit;color:inherit;border:1px solid #565656;background:#444;border-radius:3px;cursor:pointer}
button:hover{background:#555}
input{accent-color:#67b7ed}
#count{margin-left:auto;color:#bbb}
#rows{overflow:auto;flex:1;user-select:text}
article{display:flex;align-items:center;gap:10px;padding:0 9px;line-height:24px;border-bottom:1px solid #343434}
article:hover{background:#323232}
time{color:#aaa;font:12px Consolas,monospace}
article span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
strong{font-weight:normal;color:#81d6af;white-space:nowrap}
.failed strong,.failed span{color:#ff9289}
.warning strong,.warning span{color:#efbe6f}
#rows:empty:after{content:"暂无匹配记录";display:block;text-align:center;color:#aaa;padding:16px}
`;
exports.ready = function () {
  const get = id => this.$.root.querySelector('#'+id);
  const list=get('rows'), count=get('count'), errors=get('errors'), follow=get('follow');
  let closed=false,busy=false,session,last=0,rows=[];
  function render() {
    const shown=errors.checked ? rows.filter(r=>r.failed) : rows;
    const fragment=document.createDocumentFragment();
    for(const row of shown) {
      const item=document.createElement('article'), time=document.createElement('time');
      const message=document.createElement('span'), result=document.createElement('strong');
      time.textContent=new Date(row.time).toTimeString().slice(0,8);
      [message.textContent,result.textContent]=row.text.split('　');
      message.title=message.textContent;
      if(row.failed) item.className='failed';
      else if(row.warning) item.className='warning';
      item.append(time,message,result);
      if(row.taskId){
        const link=document.createElement('button');
        link.textContent='任务';
        link.title=row.taskId;
        link.onclick=()=>call('task-panel','open',row.taskId);
        item.append(link);
      }
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    count.textContent=shown.length+' 条';
    if(follow.checked) list.scrollTop=list.scrollHeight;
  }
  async function update(clear=false) {
    if (closed || (busy && !clear)) return;
    const ticket=busy={};
    try {
      if(clear) await call('clear-log');
      const data=await call('read-log',last,session);
      if(closed || busy!==ticket) return;
      if(clear || session!==data.session) rows=[];
      else if(!data.rows.length && count.textContent!=='连接中') return;
      rows=rows.concat(data.rows).slice(-300);
      session=data.session;
      last=data.last;
      render();
    } catch { if(!closed) count.textContent='连接中'; }
    finally { if(busy===ticket) busy=false; }
  }
  get('clear').onclick=()=>update(true);
  errors.onchange=follow.onchange=render;
  update();
  const timer=setInterval(()=>{ if(!this.$.root.ownerDocument.hidden) update(); },600);
  this.dispose=()=>{ closed=true; clearInterval(timer); };
};
exports.close=function(){ this.dispose?.(); };
