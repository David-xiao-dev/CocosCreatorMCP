'use strict';
const { channels, validateSpec } = require('./animation-model.cjs');
const load = (cc, uuid) => new Promise((resolve, reject) => cc.assetManager.loadAny(uuid, (err, a) => err ? reject(err) : resolve(a)));
async function deserialize(cc, text) {
  const details = new cc.deserialize.Details();
  const asset = cc.deserialize(JSON.parse(text), details);
  const assets = new Map();
  for (const uuid of new Set(details.uuidList || [])) assets.set(uuid, await load(cc, uuid));
  details.assignAssetsBy(uuid => assets.get(uuid));
  if (!(asset instanceof cc.AnimationClip)) throw new Error('Expected a serialized AnimationClip.');
  return asset;
}
function describeTrack(cc, t, includeKeys, time) {
  const path = [];
  for (let i = 0; i < t.path.length; i++) {
    if (t.path.isHierarchyAt(i)) path.push({ node: t.path.parseHierarchyAt(i) });
    else if (t.path.isComponentAt(i)) path.push({ component: t.path.parseComponentAt(i) });
    else if (t.path.isPropertyAt(i)) path.push({ property: t.path.parsePropertyAt(i) });
    else if (t.path.isElementAt(i)) path.push({ element: t.path.parseElementAt(i) });
    else path.push({ unsupported: true });
  }
  const value = v => v instanceof cc.Asset ? { uuid: v._uuid } : v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
  const type = cc.js.getClassName(t), names = type.endsWith('VectorTrack') ? ['x','y','z','w'].slice(0,t.componentsCount)
    : type.endsWith('ColorTrack') ? channels.color : type.endsWith('SizeTrack') ? channels.size : ['value'];
  return { type, path, ...(type.endsWith('VectorTrack') ? { componentsCount: t.componentsCount } : {}), channels: [...t.channels()].slice(0,names.length).map((c,i) => ({ name: names[i], keyframes: c.curve.keyFramesCount,
    ...(includeKeys ? { keys: [...c.curve].map(([time, v]) => ({ time, value: value(v) })) } : {}), ...(time !== undefined ? { sampled: value(c.curve.evaluate(time)) } : {}) })) };
}
async function animationSerialize(cc, serializer, spec, original) {
  const clip = original ? await deserialize(cc, original) : new cc.AnimationClip(spec.name);
  const duration = spec.duration ?? clip.duration;
  validateSpec({ ...spec, duration });
  if (spec.name !== undefined) clip.name = spec.name;
  if (spec.duration !== undefined) clip.duration = spec.duration;
  if (spec.sample !== undefined) clip.sample = spec.sample;
  if (spec.speed !== undefined) clip.speed = spec.speed;
  if (spec.wrap !== undefined) clip.wrapMode = cc.AnimationClip.WrapMode[spec.wrap];
  if (spec.tracks !== undefined) {
    clip.clearTracks();
    for (const s of spec.tracks) {
      if (s.component && !cc.js.getClassByName(s.component)) throw new Error(`Unregistered component: ${s.component}`);
      const types = { real: 'RealTrack', vector2: 'VectorTrack', vector3: 'VectorTrack', vector4: 'VectorTrack', color: 'ColorTrack', size: 'SizeTrack', quat: 'QuatTrack', object: 'ObjectTrack' };
      const t = new cc.animation[types[s.type]]();
      t.path = new cc.animation.TrackPath();
      if (s.nodePath) t.path.toHierarchy(s.nodePath);
      if (s.component) t.path.toComponent(s.component);
      for (const prop of s.property.split('.')) t.path.toProperty(prop);
      if (s.type.startsWith('vector')) t.componentsCount = Number(s.type.slice(-1));
      const list = [...t.channels()];
      for (const [name, keys] of Object.entries(s.channels)) {
        const c = list[channels[s.type].indexOf(name)];
        const pairs = [];
        for (const key of keys) {
          let value;
          if (s.type === 'object') value = key.value?.$asset ? await load(cc, key.value.$asset) : key.value;
          else if (s.type === 'quat') value = { value: new cc.Quat(key.value.x, key.value.y, key.value.z, key.value.w), interpolationMode: key.interpolation === 'CONSTANT' ? cc.QuatInterpolationMode.CONSTANT : cc.QuatInterpolationMode.SLERP };
          else value = { value: key.value, interpolationMode: cc.RealInterpolationMode[key.interpolation || 'LINEAR'], leftTangent: key.leftTangent || 0, rightTangent: key.rightTangent || 0 };
          pairs.push([key.time, value]);
        }
        c.curve.assignSorted(pairs);
      }
      clip.addTrack(t);
    }
  }
  if (spec.events !== undefined) clip.events = spec.events.map(e => ({ frame: e.time, func: e.method, params: e.args || [] }));
  // Shrinking a clip must also validate unchanged tracks and events.
  for (const t of clip.tracks) for (const ch of t.channels()) for (const [time] of ch.curve) if (time < 0 || time > duration) throw new Error('An existing keyframe lies outside the requested duration.');
  if (clip.events.some(e => e.frame > duration || e.frame < 0)) throw new Error('An existing event lies outside duration.');
  return { content: serializer(clip), name: clip.name, duration: clip.duration, tracks: clip.tracksCount, events: clip.events.length };
}
async function animationRead(cc, text, includeKeys, time) {
  const clip = await deserialize(cc, text);
  return { name: clip.name, duration: clip.duration, sample: clip.sample, speed: clip.speed, wrapMode: clip.wrapMode, events: clip.events,
    tracks: [...clip.tracks].map(t => describeTrack(cc, t, includeKeys, time)), ...(time !== undefined ? { time, scope: 'Curve values only, not bound target state or runtime playback.' } : {}) };
}
async function spineRead(cc, uuid) {
  const asset = await load(cc, uuid);
  if (!(asset instanceof cc.sp.SkeletonData)) throw new Error('Expected imported sp.SkeletonData.');
  const json = asset.skeletonJson;
  const version = json?.skeleton?.spine || null;
  const compatible = version ? cc.sp.isJsonCompatible(json) : null;
  if (compatible === false) return { uuid, runtimeVersion: cc.sp.SPINE_VERSION, sourceVersion: version, compatible: false, loaded: false, animations: [], skins: [], bones: [], slots: [], textures: [] };
  const runtime = asset.getRuntimeData(true);
  const sourceVersion = version || runtime?.version || null;
  const versionPair = v => typeof v === 'string' && v.match(/^\d+\.\d+/)?.[0];
  const engineVersion = versionPair(cc.sp.SPINE_VERSION);
  const binaryMatch = engineVersion && versionPair(sourceVersion) ? engineVersion === versionPair(sourceVersion) : null;
  const texturesValid=!!asset.textures.length && asset.textures.every(t=>t?._uuid && t.width && t.height);
  const versionVerified=(compatible ?? binaryMatch)===true && !!versionPair(sourceVersion);
  return { uuid, runtimeVersion: cc.sp.SPINE_VERSION, sourceVersion, compatible: compatible ?? binaryMatch, loaded: !!runtime, binary: !version,
    parsed:!!runtime,versionVerified,texturesValid,displayVerified:false,ready:!!runtime && versionVerified && texturesValid,
    cacheModes:Object.keys(cc.sp.Skeleton.AnimationCacheMode||{}).filter(k=>isNaN(Number(k))),
    animations: runtime?.animations?.map(a => ({ name: a.name, duration: a.duration })) || [], skins: runtime?.skins?.map(s => s.name) || [],
    bones: runtime?.bones?.map(b => b.name) || [], slots: runtime?.slots?.map(s => s.name) || [], events: runtime?.events?.map(e => e.name) || [],
    setupAttachments:runtime?.slots?.map(s=>({slot:s.name,attachment:s.attachmentName||null}))||[],
    textures: asset.textures.map((t, i) => ({ name: asset.textureNames[i], uuid: t?._uuid || null, width: t?.width, height: t?.height })),
    note: 'Runtime parse and direct textures are checked. Binary version requires a compatible binary resource; null compatibility is not a successful version check.' };
}
async function graphSerialize(cc,serialize,p){
  const [Graph,Motion,Condition]=['AnimationGraph','ClipMotion','UnaryCondition'].map(k=>cc.js.getClassByName('cc.animation.'+k));
  if(!Graph||!Motion||!Condition||!cc.animation?.VariableType)throw Error('Missing native animation graph classes.');
  const graph=new Graph();
  graph.addVariable(p.variable,cc.animation.VariableType.BOOLEAN,false);
  const layer=graph.addLayer();
  layer.name='Base';
  const machine=layer.stateMachine;
  const states=[];
  for(const [name,id] of [['Idle',p.idle],['Use',p.use]]){
    const clip=await load(cc,id);
    if(!(clip instanceof cc.AnimationClip))throw Error('Expected AnimationClip for '+name);
    const state=machine.addMotion();
    state.name=name;
    const motion=new Motion();
    motion.clip=clip;
    state.motion=motion;
    states.push(state);
  }
  machine.connect(machine.entryState,states[0]);
  for(let i=0;i<2;i++){
    const t=machine.connect(states[i],states[1-i]);
    t.duration=p.duration;
    t.exitConditionEnabled=false;
    const condition=new Condition();
    condition.operand.variable=p.variable;
    condition.operator=i?Condition.Operator.FALSY:Condition.Operator.TRUTHY;
    t.conditions.push(condition);
  }
  return serialize(graph);
}
module.exports = { animationSerialize, animationRead, spineRead, graphSerialize };
