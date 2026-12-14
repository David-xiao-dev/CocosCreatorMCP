'use strict';
const { pointer } = require('./workflow.cjs');
const { randomUUID } = require('crypto');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function compare(a,b,tolerance) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('Different image sizes.');
  const total = a.width*a.height;
  let changed = 0, left=a.width, top=a.height, right=-1, bottom=-1;
  for (let i=0;i<total;i++) {
    const offset=4*i;
    if (![0,1,2,3].some(k=>Math.abs(a.data[offset+k]-b.data[offset+k])>tolerance)) continue;
    const x=i%a.width, y=Math.floor(i/a.width);
    changed++;
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  return { changed, total, ratio:changed/total, bounds:changed?{left,top,right,bottom}:null };
}
function createPreviewTools({ windows, dispatch, runtime }) {
  const images = new Map();
  const actions = new Set(['runtime.assert','runtime.waitFor','runtime.drag','runtime.clickNode','ui.adaptationTest','ui.compare','ui.capture']);
  async function run(action,p) {
    const { windowId, node } = p;
    const win = windows.get(windowId);
    if (!win || win.isDestroyed()) throw new Error('Expected an owned game preview.');
    const read = (op,node) => runtime(op,{windowId,node});
    if (action==='runtime.assert' || action==='runtime.waitFor') {
      const deadline=Date.now()+(action==='runtime.waitFor'?p.timeoutMs:0);
      let reason;
      do {
        try {
          const actual=pointer(await read('runtime.inspect',node),p.path);
          const ok = p.operator==='equals' ? actual===p.expected :
            p.operator==='contains' ? (typeof actual==='string' || Array.isArray(actual)) && actual.includes(p.expected) :
            typeof actual==='number' && typeof p.expected==='number' && (p.operator==='gte'?actual>=p.expected:actual<=p.expected);
          if (ok) return { passed:true,node,path:p.path,actual };
          reason='actual='+JSON.stringify(actual)?.slice(0,300);
        } catch (error) { reason=error.message; }
        if (Date.now()>=deadline) break;
        await wait(100);
      } while (true);
      throw new Error('Assertion failed '+node+p.path+' '+reason);
    }
    if (action==='ui.adaptationTest') {
      const original=win.getBounds(), results=[];
      try {
        for (const size of p.sizes) {
          win.setContentSize(size.width,size.height);
          await wait(p.settleMs);
          const sample=await read('ui.hitTest',p.nodes[0]);
          if (sample.width!==size.width || sample.height!==size.height) {
            const [w,h]=win.getSize();
            win.setSize(w+size.width-sample.width,h+size.height-sample.height);
            await wait(p.settleMs);
          }
          const targets=[];
          for (const id of p.nodes) targets.push(await read('ui.hitTest',id));
          const exactSize=targets.every(t=>t.width===size.width && t.height===size.height);
          results.push({ size, targets, exactSize, passed:targets.every(t=>Math.abs(t.width-size.width)<=p.sizeTolerance && Math.abs(t.height-size.height)<=p.sizeTolerance && !t.overflow && t.clickable) });
        }
      } finally { if (!win.isDestroyed()) win.setBounds(original); }
      return { passed:results.every(r=>r.passed), results, scope:'Browser viewport samples only' };
    }
    if (action==='ui.capture'||action==='ui.compare') {
      const image=await win.webContents.capturePage();
      const { width,height }=image.getSize();
      if (!width || !height || width*height>4096000) throw new Error('Empty or oversized viewport.');
      const frame={width,height,data:image.toBitmap({scaleFactor:1})};
      if (frame.data.length!==width*height*4) throw new Error('Unsupported pixel scale.');
      if (action==='ui.capture') {
        const baselineId=randomUUID();
        if (images.size>=4) images.delete(images.keys().next().value);
        images.set(baselineId,frame);
        return { baselineId,width,height };
      }
      const ref=images.get(p.baselineId);
      if (!ref) throw new Error('Unknown/expired baseline.');
      const diff=compare(ref,frame,p.tolerance);
      return { ...diff, passed:diff.ratio<=p.maxRatio };
    }
    const start=await read('ui.hitTest',node);
    if (!start.clickable) throw new Error('Blocked click: '+JSON.stringify(start));
    const end=action==='runtime.drag'?await read('ui.hitTest',p.to):start;
    if (!end.hit) throw new Error('Drag destination is not visible.');
    const send=(type,x,y)=>dispatch('editor.input',{windowId,events:[{type,x,y,button:'left',clickCount:1,...(type==='mouseMove'?{modifiers:['leftButtonDown']}:{})}]});
    let x=start.x,y=start.y;
    await send('mouseDown',x,y);
    try {
      if (action==='runtime.drag') for (let i=1;i<=p.steps;i++) {
        await wait(p.durationMs/p.steps);
        x=Math.round(start.x+(end.x-start.x)*i/p.steps);
        y=Math.round(start.y+(end.y-start.y)*i/p.steps);
        await send('mouseMove',x,y);
      }
    } finally { await send('mouseUp',x,y); }
    return { sent:true, x,y, verified:false, next:'Check business outcome using runtime.waitFor.' };
  }
  return { actions,run };
}
module.exports={createPreviewTools,compare};
