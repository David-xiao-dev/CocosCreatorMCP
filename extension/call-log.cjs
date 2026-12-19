'use strict';
const { randomUUID } = require('crypto');
const { outcome } = require('./workflow.cjs');
const labels = {
  'ui.design':'导入设计稿','ui.theme':'解析主题','ui.list':'创建列表','ui.image':'预览截图','ui.fixLayout':'修正布局',
  'workflow.submit':'提交计划','workflow.pause':'请求暂停','workflow.report':'读取任务报告',
  'workflow.history':'查询任务','workflow.cancel':'请求取消','workflow.cleanup':'清理任务','scene.checkpoint':'备份场景','scene.restore':'恢复场景副本',
  'workflow.assert':'检查结果','operation.result':'取回结果','ui.compare':'画面对比','ui.adaptationTest':'分辨率适配',
  'node.create':'创建节点','node.remove':'删除节点','node.inspect':'查看节点','node.resolve':'查找节点',
  'node.duplicate':'复制节点','node.reparent':'调整父节点','component.add':'添加组件','component.remove':'移除组件',
  'component.patch':'修改组件','component.properties':'读取组件','property.set':'设置属性','component.batch':'批量修改组件',
  'scene.open':'打开场景','scene.create':'创建场景','scene.save':'保存场景','scene.saveAs':'另存场景','scene.tree':'读取场景',
  'scene.snapshot':'场景快照','scene.validate':'检查场景','ui.build':'生成界面','ui.layout':'界面布局','ui.measure':'测量界面',
  'asset.write':'写入资源','asset.query':'查询资源','asset.import':'导入资源','asset.move':'移动资源','asset.copy':'复制资源',
  'prefab.create':'创建预制体','prefab.instantiate':'实例化预制体','script.attach':'挂载脚本','button.events':'绑定按钮事件',
  'preview.open':'打开预览','preview.close':'关闭预览','runtime.clickNode':'点击节点','runtime.waitFor':'等待状态',
  'runtime.assert':'检查状态','editor.input':'发送输入','editor.screenshot':'截取画面','editor.script':'执行脚本',
  'editor.request':'编辑器消息','build.start':'提交构建','build.status':'查询构建','workflow.execute':'批量操作',
  'workflow.resume':'继续任务','editor.undo':'撤销','editor.redo':'重做','status':'检查连接','events':'读取事件','operation.status':'查询操作'
};
function short(value, max=28) {
  if (typeof value !== 'string') return '';
  const s=value.trim().replace(/[\s\x00-\x1f\u202a-\u202e\u2066-\u2069]+/g,' ');
  return s.length>max ? s.slice(0,max-1)+'…' : s;
}
function reason(error) {
  if (error?.code === 'ASSERTION_FAILED') return '验收未通过';
  const message=error?.message || '';
  for (const [pattern,text] of [
    [/paused/i,'编辑已暂停'],[/所见即所得|disabled/i,'权限受限'],[/ambiguous|multiple match/i,'目标不唯一'],
    [/not found|does not exist|found 0/i,'未找到目标'],[/already exists|destination exists/i,'目标已存在'],
    [/dirty|unsaved/i,'场景未保存'],[/timeout|timed out/i,'等待超时'],[/mismatch|unverified/i,'回读不符'],
    [/invalid|expected|unsupported|missing|unknown field/i,'参数不匹配'],[/rejected/i,'编辑器拒绝操作']
  ]) if (pattern.test(message)) return text;
  return '请查看调用结果';
}
function summary(op,p={},r,error) {
  const dry=p.dryRun===true || r?.dryRun===true;
  const status=outcome(op,r);
  const failed=!!error || status==='failed';
  const warning=!failed && status==='warning';
  let target=p.node || p.target || p.url || p.asset || p.name || p.uuid;
  if (op==='ui.build') target=p.tree?.name || p.template;
  if (op==='component.add' || op==='component.patch' || op==='ui.layout') target=[p.node,p.component].filter(Boolean).join(' · ');
  if (op==='property.set') target=p.path;
  if (op==='script.attach') target=p.className;
  if (op.startsWith('build.')) target=p.platform || r?.platform;
  if (op.startsWith('editor.') || op.startsWith('workflow.')) target='';
  if (op==='node.remove') target=p.uuids?.length+' 个';
  if (op==='scene.tree') target=r?.name;
  if (typeof target==='string' && target.startsWith('db://')) target=target.split('/').at(-1);
  let detail='';
  if (error) detail=reason(error);
  else if (op==='ui.build' && r?.nodes) detail=(Array.isArray(r.nodes)?r.nodes.length:r.nodes)+' 个节点';
  else if (op==='asset.query') detail=r?.total+' 项';
  else if (op==='workflow.execute') detail=p.steps?.length+' 步';
  else if (op==='build.status' || op==='build.start') detail=short(r?.state);
  else if (op==='ui.layout') detail=({remove:'移除',ensure:'补齐',configure:'配置',inspect:'查看'})[p.action];
  const state=failed?'失败':warning?'警告':status==='pending'?'未完成':dry?'预检通过':r?.sent || r?.verified===false?'已发送':'成功';
  const message=[labels[op] || short(op), short(target), short(detail,16)].filter(Boolean).join(' · ');
  return {failed,warning,text:short(message,56)+'　'+(failed && dry?'预检失败':state)};
}
function createLog() {
  const session=randomUUID(), rows=[];
  let last=0;
  function record(op,p,result,error,taskId) {
    try {
      const line=summary(op,p,result,error);
      if(op.startsWith('workflow.'))taskId=taskId||result?.taskId||p?.taskId;
      rows.push({id:++last,time:Date.now(),...line,...(taskId?{taskId}:{})});
      if(rows.length>300) rows.shift();
    } catch { /* Logging must not affect a command's result. */ }
  }
  return {
    record,
    read(after=0,previous) {
      return {session,last,rows:rows.filter(row=>previous!==session || row.id>after)};
    },
    clear() { rows.length=0; }
  };
}
module.exports={createLog};
