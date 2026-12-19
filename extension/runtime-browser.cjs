'use strict';
// Fixed browser-side adapter. Serialized arguments are data, never script text.
module.exports = async function runtimeBrowser(p, context) {
  const cc = context?.cc || (window.System?.import ? await window.System.import('cc') : window.cc);
  if (!cc?.director?.getScene()) throw new Error('Game engine/scene is not ready.');
  const root = context?.root || cc.director.getScene(), nodes = context?.nodes || [];
  function visit(n, path, depth) {
    if (nodes.length >= 5000 || depth > 100) throw new Error('Runtime hierarchy exceeds supported bounds.');
    nodes.push({ node: n, path });
    for (const child of n.children) visit(child, path ? `${path}/${child.name}` : child.name, depth + 1);
  }
  if (!context) visit(root, '', 0);
  if (p.op === 'runtime.tree') {
    return { scene: root.uuid, total: nodes.length, nodes: nodes.slice(p.offset, p.offset + p.limit).map(({ node, path }) => ({
      uuid: node.uuid, path, name: node.name, active: node.activeInHierarchy,
      components: node.getComponents(cc.Component).map(c => cc.js.getClassName(c))
    })) };
  }
  if (p.op === 'runtime.performance') {
    if(p.warmupMs)await new Promise(resolve=>setTimeout(resolve,p.warmupMs));
    const start=performance.now(), frames=cc.director.getTotalFrames(), times=[], samples=[];
    let prev;
    const frame=()=>{const t=performance.now();if(prev!=null)times.push(t-prev);prev=t};
    const sample=()=>samples.push({ms:Math.round(performance.now()-start),frames:cc.director.getTotalFrames()-frames,
      heapBytes:performance.memory?.usedJSHeapSize??null,drawCalls:cc.director.root?.device?.numDrawCalls??null});
    const event=cc.Director?.EVENT_AFTER_DRAW;
    if(event)cc.director.on(event,frame);
    const timer=setInterval(sample,p.intervalMs||250);
    try{sample();await new Promise(resolve=>setTimeout(resolve,p.durationMs));sample()}
    finally{clearInterval(timer);if(event)cc.director.off(event,frame)}
    if(cc.director.getScene()!==root)throw Error('Scene changed during sampling.');
    const elapsedMs=performance.now()-start, last=samples.at(-1);
    const startNodes=nodes.length;
    nodes.length=0;
    visit(root,'',0);
    times.sort((a,b)=>a-b);
    const percentile=q=>times[Math.ceil(q*times.length)-1]??null;
    return {elapsedMs,warmupMs:p.warmupMs||0,viewport:{width:innerWidth,height:innerHeight},fps:last.frames*1000/elapsedMs,
      frameMs:{p50:percentile(.5),p95:percentile(.95),p99:percentile(.99)},heapBytes:last.heapBytes,drawCalls:last.drawCalls,
      startNodes,nodes:nodes.length,available:{frameMs:!!times.length,heapBytes:last.heapBytes!==null,drawCalls:last.drawCalls!==null},
      sampleCount:samples.length,...(p.samples?{samples}:{})};
  }
  let matches = nodes.filter(n => n.node.uuid === p.node);
  if (!matches.length) matches = nodes.filter(n => n.path === p.node?.replace(/^\//, '') || n.node.name === p.node);
  if (matches.length !== 1) throw new Error(`Expected one runtime node; found ${matches.length}. Use exact path/UUID.`);
  const { node, path } = matches[0];
  if (p.op === 'ui.hitTest') {
    const canvas = document.getElementById('GameCanvas') || document.querySelector('canvas');
    const ui = node.getComponent(cc.UITransform);
    let parent = node, camera;
    while (parent && !camera) {
      camera = parent.getComponent(cc.Canvas)?.cameraComponent;
      parent = parent.parent;
    }
    if (!ui || !camera || !canvas?.width || !canvas.height) throw new Error('Expected a Canvas UI node with camera.');
    const rect = canvas.getBoundingClientRect();
    function project(x,y) {
      const screen = camera.worldToScreen(ui.convertToWorldSpaceAR(new cc.Vec3((x-ui.anchorX)*ui.width,(y-ui.anchorY)*ui.height,0)));
      return { x: rect.x + screen.x / canvas.width * rect.width, y: rect.y + (1-screen.y/canvas.height)*rect.height, screen };
    }
    const center = project(.5,.5);
    const point = new cc.Vec2(center.screen.x,center.screen.y);
    const corners = [[0,0],[1,0],[1,1],[0,1]].map(([x,y]) => project(x,y));
    const xs = corners.map(c=>c.x), ys = corners.map(c=>c.y);
    const bounds = { left:Math.min(...xs), top:Math.min(...ys), right:Math.max(...xs), bottom:Math.max(...ys) };
    const x = Math.round(center.x), y = Math.round(center.y);
    let opacity=1;
    const masks=[];
    for(let n=node;n;n=n.parent) {
      const group=n.getComponent(cc.UIOpacity);
      if(group?.enabled)opacity*=group.opacity/255;
      if(n!==node && n.getComponent(cc.Mask)?.enabled)masks.push(n.getComponent(cc.UITransform));
    }
    const render=node.getComponent(cc.UIRenderer);
    if(render?.color)opacity*=render.color.a/255;
    const candidates=nodes.slice(nodes.indexOf(matches[0])+1).filter(({node:n})=>n.activeInHierarchy && !n.isChildOf(node)
      && (n.getComponent(cc.BlockInputEvents)?.enabled || n.getComponent(cc.Button)?.enabled));
    const samples=[[.5,.5],[.05,.5],[.95,.5],[.5,.05],[.5,.95]].map(([u,v])=>{
      const q=project(u,v),screen=new cc.Vec2(q.screen.x,q.screen.y);
      const visible=!!(node.activeInHierarchy && camera.enabledInHierarchy && (camera.visibility & node.layer) && opacity>0 &&
        q.x>=0 && q.y>=0 && q.x<innerWidth && q.y<innerHeight && document.elementFromPoint(q.x,q.y)===canvas &&
        masks.every(m=>m?.hitTest(screen)) && (!render || render.enabled));
      const blockers=candidates.filter(({node:n})=>n.getComponent(cc.UITransform)?.hitTest(screen)).map(n=>n.path);
      return {x:Math.round(q.x),y:Math.round(q.y),visible,blockers};
    });
    const {visible,blockers}=samples[0],button=node.getComponent(cc.Button);
    const hit=!!(visible && ui.hitTest(point) && (!button || button.enabled && button.interactable));
    return { uuid:node.uuid,path,x,y,bounds,width:innerWidth,height:innerHeight,
      canvas:{width:rect.width,height:rect.height,pixelWidth:canvas.width,pixelHeight:canvas.height},
      overflow:bounds.left<0 || bounds.top<0 || bounds.right>innerWidth || bounds.bottom>innerHeight,
      design:{width:ui.width,height:ui.height,position:{x:node.position.x,y:node.position.y}},
      samples,opacity,visible,hit,blockers,clickable:hit && !blockers.length,
      assessment:!visible?'not-visible':blockers.length?'possible-blocker':hit?'candidate':'unknown',
      scope:'Camera projection and center/edge candidates. Confirm actual input effects using runtime.assert.' };
  }
  if (p.op === 'animation.graph') {
    const controller = cc.animation?.AnimationController && node.getComponent(cc.animation.AnimationController);
    if (!controller) throw new Error('No runtime AnimationController.');
    if (p.variable !== undefined) {
      if (typeof controller.getValue(p.variable) !== typeof p.value) throw new Error('Unknown variable or type mismatch.');
      controller.setValue(p.variable,p.value);
    }
    const state = controller.getCurrentStateStatus(p.layer);
    const transition = controller.getCurrentTransition(p.layer);
    const clips = iterable => Array.from(iterable, entry => ({name:entry.clip?.name, weight:entry.weight}));
    return { path, progress:state?.progress, transition:transition && {duration:transition.duration,time:transition.time},
      current:clips(controller.getCurrentClipStatuses(p.layer)), next:clips(controller.getNextClipStatuses(p.layer)),
      value:p.variable!==undefined ? controller.getValue(p.variable) : undefined };
  }
  const stateKey = '__cocosMcpRuntimeEvents_v1';
  let session = window[stateKey];
  if (!session || session.scene !== root.uuid) session = window[stateKey] = { scene: root.uuid, events: [], subscriptions: new Set(), sequence: 0 };
  const emit = (kind, data) => { session.events.push({ seq: ++session.sequence, time: Date.now(), node: node.uuid, kind, ...data }); if (session.events.length > 200) session.events.shift(); };
  const vec = v => ({ x: v.x, y: v.y, z: v.z });
  if (p.domain === 'runtime') {
    const anim = cc.Animation && node.getComponent(cc.Animation), skeleton = cc.sp?.Skeleton && node.getComponent(cc.sp.Skeleton);
    const audio = cc.AudioSource && node.getComponent(cc.AudioSource);
    const physics = (cc.RigidBody && node.getComponent(cc.RigidBody)) || (cc.RigidBody2D && node.getComponent(cc.RigidBody2D));
    const mesh = cc.MeshRenderer && node.getComponent(cc.MeshRenderer);
    const ui=node.getComponent(cc.UITransform),label=node.getComponent(cc.Label),rich=node.getComponent(cc.RichText);
    const text=label||rich;
    return { scene: root.uuid, uuid: node.uuid, path, name: node.name, active: node.activeInHierarchy, position: vec(node.position), scale: vec(node.scale), eulerAngles: vec(node.eulerAngles),
      components: node.getComponents(cc.Component).map(c => cc.js.getClassName(c)), label: label?.string,
      audio: audio ? { playing:audio.playing, volume:audio.volume, loop:audio.loop, time:audio.currentTime } : null,
      physics: physics ? { enabled:physics.enabled, type:physics.type, group:physics.group, awake:physics.isAwake } : null,
      mesh: mesh ? { enabled:mesh.enabled, mesh:mesh.mesh?.name, materials:mesh.sharedMaterials.map(m=>m?.name) } : null,
      ui:ui?{size:{width:ui.width,height:ui.height},anchor:{x:ui.anchorX,y:ui.anchorY}}:null,
      text:text?{type:label?'cc.Label':'cc.RichText',preview:text.string.slice(0,160),fontSize:text.fontSize,actualFontSize:label?.actualFontSize,font:text.font?._uuid||null,useSystemFont:text.useSystemFont,fontFamily:text.fontFamily,...(rich?{maxWidth:rich.maxWidth}:{}),scope:'Observed runtime renderer state, not glyph-ink bounds or fallback coverage proof.'}:null,
      animation: anim ? anim.clips.filter(Boolean).map(c => { const s = anim.getState(c.name); return { name: c.name, uuid: c._uuid, time: s?.time, duration: s?.duration, playing: s?.isPlaying, paused: s?.isPaused }; }) : null,
      spine: skeleton ? { animation: skeleton.animation, paused: skeleton.paused, timeScale: skeleton.timeScale,
        cached:skeleton.isAnimationCached(),cacheMode:skeleton.animationCacheMode,
        attachments:skeleton.isAnimationCached()?null:skeleton.skeletonData?.getRuntimeData(true)?.slots?.slice(0,64).map(s=>({slot:s.name,attachment:skeleton.findSlot(s.name)?.getAttachment()?.name||null})),
        tracks: skeleton.isAnimationCached()?[]:Array.from({ length: 8 }, (_, i) => { const t = skeleton.getCurrent(i); return t ? { track: i, animation: t.animation?.name, time: t.trackTime, duration: t.animationEnd, loop: t.loop } : null; }).filter(Boolean),
        bones: (p.bones || []).map(name => { const b = skeleton.findBone(name); return b ? { name, x: b.x, y: b.y, rotation: b.rotation, worldX: b.worldX, worldY: b.worldY } : { name, missing: true }; }) } : null,
      events: session.events.filter(e => e.seq > (p.after || 0) && e.node === node.uuid).slice(-(p.limit || 30)), latest: session.sequence };
  }
  if (p.domain === 'animation') {
    const a = node.getComponent(cc.Animation);
    if (!a) throw new Error('Runtime node has no cc.Animation.');
    if (p.clip && !a.clips.some(c => c?.name === p.clip)) throw new Error(`Animation clip not bound: ${p.clip}`);
    if (!session.subscriptions.has(`animation:${node.uuid}`)) {
      for (const event of ['play', 'stop', 'pause', 'resume', 'finished', 'lastframe']) a.on(event, (_type, state) => emit(`animation.${event}`, { clip: state?.name }));
      session.subscriptions.add(`animation:${node.uuid}`);
    }
    if (p.action === 'play') a.play(p.clip);
    else if (p.action === 'crossFade') { if (!p.clip) throw new Error('crossFade requires clip.'); a.crossFade(p.clip, p.fade); }
    else if (p.action === 'sample') {
      const s = a.getState(p.clip || a.defaultClip?.name); if (!s) throw new Error('Animation state not found.');
      s.pause(); s.time = p.time; s.sample();
    } else if (['pause', 'resume', 'stop'].includes(p.action)) a[p.action]();
    else throw new Error('Unsupported runtime animation action.');
    return { uuid: node.uuid, path, action: p.action, runtimeOnly: true, editorSaved: false };
  }
  if (p.domain === 'spine') {
    const s = cc.sp?.Skeleton && node.getComponent(cc.sp.Skeleton);
    if (!s?.skeletonData) throw new Error('Runtime node has no configured sp.Skeleton.');
    const data = s.skeletonData.getRuntimeData(true);
    if (!data) throw new Error('Spine runtime skeleton failed to load.');
    if (s.isAnimationCached() && ['attachment','mix','queue','play'].includes(p.action)) throw new Error('Use realtime Spine for track listeners, mixing and attachments.');
    if (p.animation && !data.animations.some(a => a.name === p.animation)) throw new Error('Spine animation not found.');
    if (p.skin && !data.skins.some(a => a.name === p.skin)) throw new Error('Spine skin not found.');
    const track = p.track || 0;
    if (p.action === 'play' || p.action === 'queue') {
      if (!p.animation) throw new Error('Spine play/queue requires animation.');
      const entry = p.action === 'play' ? s.setAnimation(track, p.animation, p.loop) : s.addAnimation(track, p.animation, p.loop, p.delay);
      if (!entry) throw new Error('Spine did not return a track entry.');
      // Per-track listeners avoid replacing listeners owned by gameplay scripts.
      s.setTrackCompleteListener(entry, e => emit('spine.complete', { track: e.trackIndex, animation: e.animation?.name }));
      s.setTrackEventListener(entry, (_entry, e) => emit('spine.event', { track, event: e.data?.name, int: e.intValue, float: e.floatValue, string: e.stringValue }));
    } else if (p.action === 'attachment') {
      if (!p.slot || !s.findSlot(p.slot) || p.attachment === undefined) throw new Error('A valid slot and attachment or null are required.');
      if (p.attachment && !s.getAttachment(p.slot,p.attachment)) throw new Error('Unknown attachment.');
      if(p.attachment===null)s.findSlot(p.slot).setAttachment(null);
      else s.setAttachment(p.slot,p.attachment);
      if ((s.findSlot(p.slot).getAttachment()?.name ?? null) !== p.attachment) throw new Error('Attachment readback mismatch.');
    } else if (p.action === 'skin') { if (!p.skin) throw new Error('Spine skin is required.'); s.setSkin(p.skin); s.setSlotsToSetupPose(); }
    else if (p.action === 'mix') {
      if (!p.from || !p.to || !data.animations.some(a => a.name === p.from) || !data.animations.some(a => a.name === p.to)) throw new Error('Valid from/to animations are required for mix.');
      s.setMix(p.from, p.to, p.duration);
    } else if (p.action === 'clear') s.clearTrack(track);
    else if (p.action === 'pause' || p.action === 'resume') s.paused = p.action === 'pause';
    else throw new Error('Unsupported runtime Spine action.');
    return { uuid: node.uuid, path, action: p.action, track, runtimeOnly: true, editorSaved: false };
  }
  throw new Error('Unsupported runtime domain.');
};
