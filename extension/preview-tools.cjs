'use strict';
const { pointer } = require('./workflow.cjs');
const { randomUUID } = require('crypto');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function compare(a,b,tolerance,ignore=[],heat) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('Different image sizes.');
  const pixels = a.width*a.height;
  let total=0;
  const mask=ignore.length?new Uint8Array(pixels):null;
  for(const r of ignore) {
    if (![r.x,r.y,r.width,r.height].every(Number.isInteger) || r.x<0 || r.y<0 || r.width<=0 || r.height<=0 || r.x+r.width>a.width || r.y+r.height>a.height) throw new Error('Ignore rectangles must fit the image in integer pixels.');
    for(let y=r.y;y<r.y+r.height;y++)mask.fill(1,y*a.width+r.x,y*a.width+r.x+r.width);
  }
  let changed = 0, left=a.width, top=a.height, right=-1, bottom=-1;
  for (let i=0;i<pixels;i++) {
    if(mask?.[i])continue;
    total++;
    const offset=4*i;
    if (![0,1,2,3].some(k=>Math.abs(a.data[offset+k]-b.data[offset+k])>tolerance)) continue;
    const x=i%a.width, y=Math.floor(i/a.width);
    changed++;
    if(heat)heat.set([62,81,255,255],offset);
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if(!total)throw new Error('No comparable pixels remain.');
  return { changed, total, ratio:changed/total, bounds:changed?{left,top,right,bottom}:null };
}
function cropPixels(bounds, viewport, image) {
  const sx=image.width/viewport.width,sy=image.height/viewport.height;
  const x=Math.max(0,Math.floor(bounds.left*sx)),y=Math.max(0,Math.floor(bounds.top*sy));
  const width=Math.min(image.width,Math.ceil(bounds.right*sx))-x,height=Math.min(image.height,Math.ceil(bounds.bottom*sy))-y;
  if(!(width>0 && height>0))throw new Error('Node is outside the viewport.');
  return {x,y,width,height};
}
function createPreviewTools({ windows, dispatch, runtime, imagePath }) {
  const images = new Map();
  const heatmaps=new Map();
  const failures=new Map();
  const actions = new Set(['runtime.assert','runtime.waitFor','runtime.drag','runtime.clickNode','ui.adaptationTest','ui.compare','ui.capture','ui.image']);
  async function run(action,p) {
    const { windowId, node } = p;
    const win = windows.get(windowId);
    if (!win || win.isDestroyed()) throw new Error('Expected an owned game preview.');
    const read = (op,node) => runtime(op,{windowId,node});
    if (action==='runtime.assert' || action==='runtime.waitFor') {
      const started=Date.now(), timeout=action==='runtime.waitFor'?(p.timeoutMs??5000):0;
      const checks=(p.checks||[p]).map(c=>({node:c.node||node,component:c.component??p.component,path:c.path,
        operator:c.operator||'equals',expected:c.expected,from:c.from,tolerance:c.tolerance}));
      if(p.checks && (p.path!==undefined||p.expected!==undefined||p.from!==undefined||p.tolerance!==undefined||p.operator && p.operator!=='equals'))
        throw Error('Use checks or path + expected, not both.');
      for(const c of checks) {
        if(!c.path || c.expected===undefined)throw Error('Supply path + expected or checks.');
        if((c.from!==undefined || c.tolerance!==undefined || ['gte','lte'].includes(c.operator)) &&
          (typeof c.expected!=='number'||c.operator==='contains'))throw Error('Numeric comparison needs a numeric expected value.');
      }
      const needed=p.stableFrames||1, legacy=!p.checks && !p.component && needed===1;
      let stable=0,last,reason,evidence=[],target=node;
      do {
        let sample;
        try {
          sample=legacy?{values:[pointer(await read('runtime.inspect',node),p.path)]}:
            await runtime('runtime.sample',{windowId,checks});
        }catch(error){
          if(!/not ready|found 0\.|Cannot find module.*cc|System is not defined/i.test(error.message))throw error;
          sample={pending:error.message};
        }
        reason=sample.pending;
        if(reason)stable=0;
        else {
          evidence=checks.map((c,i)=>{
            const actual=sample.values[i], expected=c.expected, t=c.tolerance||0;
            const v=c.from===undefined?actual:typeof actual==='number'?actual-c.from:NaN;
            const numeric=typeof v==='number' && typeof expected==='number';
            const passed=c.operator==='equals'?(numeric?Math.abs(v-expected)<=t:v===expected):
              c.operator==='contains'?(typeof v==='string'||Array.isArray(v)) && v.includes(expected):
              numeric && (c.operator==='gte'?v>=expected-t:v<=expected+t);
            return {...c,actual,passed};
          });
          const failed=evidence.find(x=>!x.passed);
          target=failed?.node||node;
          if(failed)stable=0;
          else if(!last || last.scene!==sample.scene || sample.frame!==last.frame) {
            stable=last && last.scene===sample.scene && sample.frame===last.frame+1?stable+1:1;
          }
          last=sample;
          if(stable>=needed)return legacy?{passed:true,node,path:p.path,actual:evidence[0].actual}:
            {passed:true,node,stableFrames:stable,elapsedMs:Date.now()-started,frame:sample.frame,checks:evidence};
        }
        const left=started+timeout-Date.now();
        if(left<=0)break;
        await wait(Math.min(left,stable?3:75));
      }while(true);
      if(!evidence.length)evidence=checks.map(c=>({...c,passed:false,unavailable:true}));
      const detail={node:target,elapsedMs:Date.now()-started,stableFrames:stable,requiredFrames:needed,reason,checks:evidence};
      try {
        const status=await dispatch('preview.status',{windowId,limit:8});
        detail.logs=status.logs.filter(l=>l.level>=2 || ['warning','error'].includes(l.level)).slice(-3)
          .map(l=>({...l,message:l.message.slice(0,240)}));
        detail.droppedLogs=status.droppedLogs;
      }catch{}
      try {
        const hit=await read('ui.hitTest',target);
        const frame=await win.webContents.capturePage();
        const crop=cropPixels(hit.bounds,hit,frame.getSize());
        if(crop.width*crop.height<=4096000){
          const id=randomUUID();
          if(failures.size>=4)failures.delete(failures.keys().next().value);
          failures.set(id,{windowId,png:frame.crop(crop).toPNG()});
          detail.failureId=id;
        }
      }catch{}
      const failed=evidence.filter(c=>!c.passed);
      const error=Error('Assertion failed '+JSON.stringify({...detail,checks:(failed.length?failed:evidence).slice(0,3)}));
      error.code='ASSERTION_FAILED';
      error.evidence=detail;
      throw error;
    }
    if (action==='ui.adaptationTest') {
      const original=win.getBounds(), results=[];
      try {
        for (const size of p.sizes) {
          win.setContentSize(size.width,size.height);
          await wait(p.settleMs);
          const sample=await read('ui.hitTest',p.nodes[0].node||p.nodes[0]);
          if (sample.width!==size.width || sample.height!==size.height) {
            const [w,h]=win.getSize();
            win.setSize(w+size.width-sample.width,h+size.height-sample.height);
            await wait(p.settleMs);
          }
          const targets=[];
          for (const id of p.nodes) {
            const target=await read('ui.hitTest',id.node||id);
            const requirement=id.require||'clickable';
            const heightDIP=target.bounds.bottom-target.bounds.top;
            targets.push({...target,requirement,heightDIP,minHeight:id.minHeight,passed:heightDIP>=(id.minHeight||0) && !target.overflow && (requirement==='visible'?target.visible:target.clickable)});
          }
          const exactSize=targets.every(t=>t.width===size.width && t.height===size.height);
          const acceptableSize=targets.every(t=>Math.abs(t.width-size.width)<=p.sizeTolerance && Math.abs(t.height-size.height)<=p.sizeTolerance);
          results.push({ size,actualSize:{width:targets[0].width,height:targets[0].height},canvas:targets[0].canvas,targets,exactSize,acceptableSize,passed:acceptableSize && targets.every(t=>t.passed) });
        }
      } finally { if (!win.isDestroyed()) { win.setBounds(original); await wait(p.settleMs); } }
      return { passed:results.every(r=>r.passed), results, scope:'Browser viewport samples only' };
    }
    if (['ui.capture','ui.compare','ui.image'].includes(action)) {
      if(action==='ui.image' && (p.heatmapId||p.failureId)) {
        const saved=p.failureId?failures.get(p.failureId):heatmaps.get(p.heatmapId);
        if(!saved || saved.windowId!==windowId)throw new Error('Unknown/expired preview image.');
        return {mimeType:'image/png',data:saved.png.toString('base64')};
      }
      const target=node?await read('ui.hitTest',node):null;
      let image=await win.webContents.capturePage();
      const viewport=image.getSize();
      const crop=target?cropPixels(target.bounds,target,viewport):null;
      if(crop)image=image.crop(crop);
      const { width,height }=image.getSize();
      const dip=target || win.getContentBounds();
      const meta={width,height,viewport,crop,scale:{x:viewport.width/dip.width,y:viewport.height/dip.height},
        design:target?.design,boundsDIP:target?.bounds};
      if (!width || !height || width*height>4096000) throw new Error('Empty or oversized viewport.');
      if(action==='ui.image')return {...meta,mimeType:'image/png',data:image.toPNG({scaleFactor:1}).toString('base64')};
      const frame={width,height,data:image.toBitmap({scaleFactor:1})};
      if (frame.data.length!==width*height*4) throw new Error('Unsupported pixel scale.');
      if (action==='ui.capture') {
        const baselineId=randomUUID();
        if (images.size>=4) images.delete(images.keys().next().value);
        images.set(baselineId,frame);
        return { baselineId,...meta };
      }
      if(!!p.reference===!!p.baselineId)throw new Error('Supply one baselineId or reference.');
      let ref=images.get(p.baselineId);
      if(p.reference) {
        const source=require('electron').nativeImage.createFromPath(imagePath(p.reference));
        ref={...source.getSize(),data:source.toBitmap({scaleFactor:1})};
        if(!ref.width || ref.data.length!==ref.width*ref.height*4)throw new Error('Invalid PNG reference.');
      }
      if (!ref) throw new Error('Unknown/expired baseline.');
      const heat=p.heatmap?Buffer.alloc(frame.data.length):undefined;
      const diff=compare(ref,frame,p.tolerance,p.ignore,heat);
      let heatmapId;
      if(heat) {
        if(heatmaps.size>=4)heatmaps.delete(heatmaps.keys().next().value);
        heatmapId=randomUUID();
        heatmaps.set(heatmapId,{windowId,png:require('electron').nativeImage.createFromBitmap(heat,{width,height}).toPNG()});
      }
      return { ...meta,...diff,heatmapId, passed:diff.ratio<=p.maxRatio };
    }
    const start=await read('ui.hitTest',node);
    if (!start.clickable) throw new Error('Blocked click: '+JSON.stringify(start));
    if (p.verify) {
      const before=pointer(await read('runtime.inspect',p.verify.node),p.verify.path);
      if(before===p.verify.expected)throw new Error('Expected value already observed. Choose a change to verify before clicking.');
    }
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
    if (p.verify) {
      const proof=await run('runtime.waitFor',{windowId,...p.verify,operator:'equals'});
      return {sent:true,x,y,verified:true,proof};
    }
    return { sent:true, x,y, verified:false, next:'Check business outcome using runtime.waitFor.' };
  }
  return { actions,run };
}
module.exports={createPreviewTools,compare,cropPixels};
