'use strict';
const { randomUUID } = require('crypto');
const { isDeepStrictEqual } = require('util');
const { createStore, assetUrl, sha } = require('./resource-store.cjs');

function serializeScene(raw, name, empty) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw);
  const scene = data?.[data?.[0]?.scene?.__id__];
  if (!Array.isArray(data) || data[0]?.__type__ !== 'cc.SceneAsset' || scene?.__type__ !== 'cc.Scene') throw new Error('Expected serialized scene, not prefab or animation.');
  scene._id = randomUUID();
  scene._name = data[0]._name = name;
  if (!empty) return JSON.stringify(data, null, 2);
  scene._children = [];
  scene._components = [];
  const mapping = new Map(), out = [];
  function copy(index) {
    if (!Number.isInteger(index) || !data[index]) throw new Error('Invalid scene link.');
    if (mapping.has(index)) return mapping.get(index);
    const next = out.length;
    mapping.set(index, next);
    out.push(null);
    out[next] = remap(data[index]);
    return next;
  }
  function remap(v) {
    if (Array.isArray(v)) return v.map(remap);
    if (!v || typeof v !== 'object') return v;
    if (Object.hasOwn(v, '__id__')) return { __id__: copy(v.__id__) };
    return Object.fromEntries(Object.entries(v).map(([k, value]) => [k, remap(value)]));
  }
  copy(0);
  return JSON.stringify(out, null, 2);
}

async function patchBatch(dispatch, p) {
  const plan = [], seen = new Set();
  for (const item of p.edits) {
    const names = Object.keys(item.properties);
    const before = await dispatch('component.properties', { node: item.node, component: item.component, names });
    if (seen.has(before.component)) throw new Error('Combine edits to the same component.');
    seen.add(before.component);
    const target = { node: before.node, component: before.component };
    const previous = Object.fromEntries(names.map(k => [k, before.properties[k]?.value]));
    const next = await dispatch('component.patch', { ...target, properties: item.properties, dryRun: true });
    plan.push({ ...target, names, previous, properties: next.properties });
  }
  if (p.dryRun) return { dryRun: true, plan };
  const applied = [];
  async function verify(item, desired) {
    const current = await dispatch('component.properties', { node: item.node, component: item.component, names: item.names });
    for (const key of item.names) {
      if (!require('./development-model.cjs').equal(current.properties[key]?.value, desired[key])) throw new Error('Concurrent change or readback mismatch: ' + item.component + '.' + key);
    }
  }
  try {
    for (const item of plan) {
      await verify(item, item.previous);
      const { node, component, properties } = item;
      await dispatch('component.patch', { node, component, properties });
      applied.push(item);
    }
    for (const item of applied) await verify(item, item.properties);
    return { applied: applied.length, verified: true, saved: false, atomic: false };
  } catch (error) {
    const failures = [];
    for (const item of applied.reverse()) {
      try {
        await verify(item, item.properties);
        await dispatch('component.patch', { node: item.node, component: item.component, properties: item.previous });
        await verify(item, item.previous);
      } catch (failure) { failures.push(failure.message); }
    }
    throw new Error(error.message + '. Earlier edits recovery: ' + (failures.join(', ') || 'verified'));
  }
}

function createStudio(context) {
  const { request, dispatch } = context;
  const { db, info, source } = createStore(context);
  const scene = (message, ...args) => request('scene', message, ...args);
  const actions = new Set(['scene.create','scene.saveAs','editor.undo','editor.redo','component.batch','ui.fixLayout','render.configure','physics.configure','audio.configure']);
  async function run(action, p, savedScene) {
    if (action === 'component.batch') return patchBatch(dispatch, p);
    if (action === 'ui.fixLayout') {
      const measure = async node => (await dispatch('ui.measure',{node}));
      const current = await measure(p.node);
      const item = current.nodes[0], canvas = current.canvases.find(c => c.uuid===item?.canvas);
      if (!item?.bounds || !canvas || item.nonPlanar) throw new Error('Expected planar UI inside a Canvas.');
      const uuid = item.uuid;
      const node = await dispatch('node.inspect',{uuid});
      const parent = await dispatch('node.inspect',{uuid:canvas.uuid});
      if (node.parent?.value?.uuid!==canvas.uuid || node.__comps__.some(c=>c.type==='cc.Widget') || parent.__comps__.some(c=>c.type==='cc.Layout')) throw new Error('Requires a direct Canvas child with no Widget or parent Layout.');
      const {x,y,width,height}=item.bounds, b=canvas.bounds;
      if (width+2*p.margin>b.width || height+2*p.margin>b.height) throw new Error('Node cannot fit by translation alone.');
      const dx=Math.max(b.x+p.margin-x,Math.min(0,b.x+b.width-p.margin-x-width));
      const dy=Math.max(b.y+p.margin-y,Math.min(0,b.y+b.height-p.margin-y-height));
      const old=node.position.value, next={...old,x:old.x+dx,y:old.y+dy};
      if (p.dryRun || (!dx && !dy)) return {dryRun:p.dryRun,uuid,old,next,changed:false};
      const write = value => dispatch('property.set',{uuid,path:'position',dump:{...node.position,value}});
      await write(next);
      const after=(await measure(uuid)).nodes[0]?.bounds;
      if (!after || Math.abs(after.x-x-dx)>.1 || Math.abs(after.y-y-dy)>.1) {
        const observed=(await dispatch('node.inspect',{uuid})).position.value;
        if (isDeepStrictEqual(observed,next)) await write(old);
        throw new Error('Layout readback mismatch. Inspect node before continuing.');
      }
      return {uuid,old,next,changed:true,after,saved:false};
    }
    if (action.endsWith('.configure')) {
      const node=(await dispatch('node.resolve',{target:p.node})).uuid;
      const component=p.component;
      const before=await dispatch('node.inspect',{uuid:node});
      const exists=before.__comps__.some(c=>c.type===component);
      if (!exists && p.dryRun) return {dryRun:true,wouldAdd:component,propertiesChecked:false};
      let added;
      if (!exists) {
        const after=await dispatch('component.add',{uuid:node,component});
        added=after.__comps__.find(c=>c.type===component)?.value?.uuid?.value;
        if (!added) throw new Error('Cannot confirm new component.');
      }
      try {
        const target={node,component:added||component};
        if (!Object.keys(p.properties).length) return { ...await dispatch('component.properties',target),added:!!added };
        const result=await dispatch('component.patch',{...target,properties:p.properties,dryRun:p.dryRun});
        return {...result,added:!!added};
      } catch(error) {
        if(added) await dispatch('component.remove',{uuid:added});
        throw error;
      }
    }
    if (action === 'editor.undo' || action === 'editor.redo') {
      const before = sha(await scene('query-scene-json'));
      if (await scene(action.slice(7)) === false) throw new Error('History action rejected.');
      const after = sha(await scene('query-scene-json'));
      return { before, after, changed: before !== after, saved: false };
    }
    assetUrl(p.url);
    if (!p.url.endsWith('.scene') || !p.url.split('/').at(-1).slice(0,-6)) throw new Error('Expected a named .scene destination.');
    if (await db('query-asset-info', p.url)) throw new Error('Destination exists.');
    if (await scene('query-scene-mode') !== 'general') throw new Error('Switch to the normal scene editor first.');
    const body = serializeScene(savedScene ?? await scene('query-scene-json'), p.url.split('/').at(-1).slice(0,-6), action === 'scene.create');
    if (p.dryRun) return { dryRun: true, url: p.url, bytes: Buffer.byteLength(body) };
    if (await db('create-asset', p.url, body, { overwrite: false, rename: false }) === false) throw new Error('Scene creation rejected.');
    const asset = await info(p.url, true);
    const { data, revision } = await source(asset);
    const expected = JSON.parse(body);
    expected[expected[0].scene.__id__]._id = asset.uuid;
    if (asset.type !== 'cc.SceneAsset' || asset.url !== p.url || !isDeepStrictEqual(expected, JSON.parse(data))) throw new Error('Scene readback mismatch. Inspect destination before retrying.');
    return { uuid: asset.uuid, url: asset.url, revision, opened: false, verified: true };
  }
  return { actions, run };
}
module.exports = { createStudio, serializeScene, patchBatch };
