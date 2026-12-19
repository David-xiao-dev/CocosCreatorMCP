'use strict';
// Executed in the owned game window. Keep captured engine objects out of IPC.
module.exports=async function avBrowser(p){
  const cc=window.System?.import?await window.System.import('cc'):window.cc;
  const scene=cc?.director?.getScene();
  if(!scene)throw Error('Game engine/scene is not ready.');
  const list=[];
  function walk(n,path){
    if(list.length>=10000)throw Error('Runtime hierarchy too large.');
    list.push({n,path});
    for(const child of n.children)walk(child,path?path+'/'+child.name:child.name);
  }
  walk(scene,'');
  function find(key){
    const matches=list.filter(x=>x.n.uuid===key||x.path===key||x.n.name===key);
    if(matches.length!==1)throw Error('Expected one node for '+key+', found '+matches.length);
    return matches[0].n;
  }
  const vec=v=>v?[v.x,v.y,...(v.z==null?[]:[v.z])].map(x=>+x.toFixed(4)):null;
  if(p.op==='render.inspect'){
    const root=find(p.node),camera=find(p.camera).getComponent(cc.Camera);
    if(!camera)throw Error('Expected cc.Camera.');
    const lights=list.flatMap(({n,path})=>{
      const light=[cc.DirectionalLight,cc.SphereLight,cc.SpotLight].filter(Boolean).map(c=>n.getComponent(c)).find(Boolean);
      return light?[{path,enabled:light.enabledInHierarchy,intensity:light.illuminance??light.luminance,color:light.color?.toHEX()}]:[];
    });
    const meshes=root.getComponentsInChildren(cc.MeshRenderer).map(m=>{
      const errors=[];
      if(!camera.enabledInHierarchy)errors.push('camera-disabled');
      if(!(camera.visibility&m.node.layer))errors.push('hidden-layer');
      if(!m.enabledInHierarchy)errors.push('renderer-disabled');
      if(!m.mesh)errors.push('missing-mesh');
      const slots=m.sharedMaterials.map(mat=>mat?{id:mat._uuid,name:mat.name,effect:mat.effectAsset?.name}:null);
      if(!slots.length||slots.some(s=>!s))errors.push('missing-material');
      const box=m.model?.worldBounds;
      const center=box?camera.worldToScreen(box.center):null;
      if(!box || !camera.camera?.frustum)errors.push('bounds-unknown');
      else if(!cc.geometry.intersect.aabbFrustum(box,camera.camera.frustum))errors.push('outside-frustum');
      return {node:m.node.name,uuid:m.node.uuid,mesh:m.mesh?.name,center:vec(center),slots,errors};
    });
    return {camera:{enabled:camera.enabledInHierarchy,near:camera.near,far:camera.far,fov:camera.fov,visibility:camera.visibility},lights,meshes,
      passed:meshes.length>0&&meshes.every(x=>!x.errors.length),scope:'Frustum and bindings only. Check pixels separately.'};
  }
  const key='__cocosMcpAvRecording_v1';
  const last=window[key];
  if(p.op==='runtime.recording'){
    if(!last || last.id!==p.id || last.scene!==scene.uuid)throw Error('Unknown or expired recording.');
    const {samples,...summary}=last;
    return {...summary,count:samples.length,first:samples[0],latest:samples.at(-1),...(p.samples?{samples}:{})};
  }
  if(last&&!last.done)throw Error('Recording already active.');
  const n=find(p.node),two=p.dimension==='2d';
  const Body=two?cc.RigidBody2D:cc.RigidBody,Collider=two?cc.Collider2D:cc.Collider;
  const body=Body&&n.getComponent(Body);
  const colliders=Collider?n.getComponents(Collider):[];
  if(!body || !colliders.length)throw Error('Expected rigid body and collider for '+p.dimension);
  const source=p.audio?find(p.audio).getComponent(cc.AudioSource):null;
  if(p.audio&&!source)throw Error('Expected AudioSource.');
  const controller=p.controller?find(p.controller).getComponent(cc.animation.AnimationController):null;
  if(p.controller&&!controller)throw Error('Expected AnimationController.');
  const record={id:p.id,scene:scene.uuid,node:n.uuid,dimension:p.dimension,done:false,physicsUpdates:0,events:[],dropped:0,samples:[],
    colliders:colliders.map(c=>({trigger:two?c.sensor:c.isTrigger,group:c.getGroup?.()??c.group,mask:c.getMask?.()})),
    audio:source?{name:source.clip?.name,uuid:source.clip?._uuid,duration:source.duration,peakTime:0,observedPlaying:false}:null};
  const start=performance.now(),ms=()=>Math.round(performance.now()-start);
  const remove=[];
  function listen(target,name,handler){
    if(!name)return;
    target.on(name,handler);
    remove.push(()=>target.off(name,handler));
  }
  function event(type,other){
    if(record.events.length>=128){record.dropped++;return}
    record.events.push({ms:ms(),type,other:other?.node?.name,uuid:other?.node?.uuid});
  }
  let timer,end;
  function stop(reason){
    if(record.done)return;
    clearInterval(timer);clearTimeout(end);
    for(const off of remove)try{off()}catch{}
    record.done=true;
    record.elapsedMs=ms();
    record.reason=reason;
  }
  const clips=states=>Array.from(states,t=>({name:t.clip?.name,weight:+t.weight.toFixed(3)}));
  function sample(){
    try{
      if(!cc.isValid(n)||cc.director.getScene()!==scene)return stop('scene-changed');
      const speed=two?body.linearVelocity:new cc.Vec3();
      if(!two)body.getLinearVelocity(speed);
      const point={ms:ms(),position:vec(n.worldPosition),velocity:vec(speed),awake:body.isAwake};
      if(source){
        point.playing=source.playing;
        point.time=source.currentTime;
        record.audio.peakTime=Math.max(record.audio.peakTime,point.time||0);
        record.audio.observedPlaying||=point.playing;
      }
      if(controller){
        point.current=clips(controller.getCurrentClipStatuses(0));
        point.next=clips(controller.getNextClipStatuses(0));
        point.transition=!!controller.getCurrentTransition(0);
      }
      record.samples.push(point);
    }catch(e){stop(e.message)}
  }
  try{
    for(const collider of colliders){
      if(two)listen(collider,cc.Contact2DType.BEGIN_CONTACT,(_,other)=>event('contact',other));
      else for(const type of ['onCollisionEnter','onTriggerEnter'])listen(collider,type,e=>event(type,e.otherCollider));
    }
    listen(cc.director,cc.Director.EVENT_AFTER_PHYSICS,()=>record.physicsUpdates++);
    if(source)for(const [k,type] of [['STARTED','audio-start'],['ENDED','audio-end']])listen(source.node,cc.AudioSource.EventType?.[k],()=>event(type));
    window[key]=record;
    timer=setInterval(sample,p.intervalMs);
    end=setTimeout(()=>{sample();stop('complete')},p.durationMs);
    sample();
    if(record.done)throw Error(record.reason);
    return {id:p.id,durationMs:p.durationMs};
  }catch(error){stop('error');throw error}
};
