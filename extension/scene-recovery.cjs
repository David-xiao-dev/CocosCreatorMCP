'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { createRecords } = require('./task-store.cjs');
const { createStore, sha } = require('./resource-store.cjs');
const { createStudio } = require('./studio.cjs');

function summarize(data) {
  const scene = data?.[data[0]?.scene?.__id__];
  if (!Array.isArray(data) || data[0]?.__type__ !== 'cc.SceneAsset' || scene?.__type__ !== 'cc.Scene') throw new Error('Expected a serialized scene.');
  return data.map((o,i)=>({
    id:o._id || '#'+i, type:o.__type__, digest:sha(JSON.stringify(o)),
    fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,sha(JSON.stringify(v))]))
  }));
}
function differences(before, after) {
  const changes = [];
  for (const key of ['uuid','url','revision','digest']) {
    if (before[key] !== after[key]) changes.push({kind:key,expected:before[key],actual:after[key]});
  }
  const nodes = new Map(after.objects.map(o=>[o.id,o]));
  for (const obj of before.objects) {
    const next = nodes.get(obj.id);
    if (!next) changes.push({kind:'missing',id:obj.id,type:obj.type});
    else if (next.digest!==obj.digest) {
      const keys = new Set([...Object.keys(obj.fields),...Object.keys(next.fields)]);
      changes.push({kind:'property',id:obj.id,type:obj.type,fields:[...keys].filter(k=>obj.fields[k]!==next.fields[k])});
    }
    nodes.delete(obj.id);
  }
  for (const obj of nodes.values()) changes.push({kind:'added',id:obj.id,type:obj.type});
  for (const [uuid,prior] of Object.entries(before.assets)) {
    const now=after.assets[uuid];
    if (!now || now.url!==prior.url || now.revision!==prior.revision || now.missing) {
      changes.push({kind:'resource',uuid,expected:prior,actual:now});
    }
  }
  return changes;
}
function createRecovery(context) {
  const { project, request } = context;
  const store = createStore(context);
  const records = createRecords(project,'scene-checkpoints');
  const studio = createStudio(context);
  async function capture(previous, params = {}, result = {}, op = '') {
    const scene = (name)=>request('scene',name);
    const uuid = await scene('query-current-scene');
    if (!uuid || await scene('query-scene-mode') !== 'general') throw new Error('Open a saved project scene before starting a persistent task.');
    const source = await store.info(uuid,true);
    const raw = await scene('query-scene-json');
    const data = typeof raw==='string' ? JSON.parse(raw) : raw;
    const objects = summarize(data);
    if (op === 'node.create') {
      const tree = await scene('query-node-tree');
      const node = require('./development-model.cjs').indexTree(tree).find(n=>n.uuid===result);
      if (!node || node.parent!==(params.parent || tree.uuid)) throw new Error('Created node could not be verified in the hierarchy.');
    }
    const {revision} = await store.source(source);
    const refs = new Set(Object.keys(previous?.assets || {}));
    JSON.stringify(data,(key,value)=>{
      if (key==='__uuid__' && typeof value==='string') refs.add(value);
      return value;
    });
    if (/^(asset|prefab|script|animation)\./.test(op)) {
      for (const ref of [params.asset, result?.assetUuid, result?.url, result?.asset]) {
        if (typeof ref==='string') refs.add(ref);
      }
    }
    const assets = Object.create(null);
    for (const ref of refs) {
      const item = await store.db('query-asset-info',ref);
      if (!item || item.invalid) { assets[ref]={missing:true}; continue; }
      const dep = { url:item.url };
      if (item.url?.startsWith('db://assets/') && item.file) {
        const stat = fs.statSync(item.file);
        if (stat.isFile()) {
          const hash = require('crypto').createHash('sha256');
          for await (const chunk of fs.createReadStream(item.file)) hash.update(chunk);
          dep.revision=hash.digest('hex');
        }
      }
      assets[item.uuid || ref]=dep;
    }
    if (await scene('query-current-scene')!==uuid) throw new Error('Scene changed during recovery check.');
    const state = {uuid,url:source.url,revision,digest:sha(JSON.stringify(data)),objects,assets};
    return { state, data };
  }
  async function fingerprint(...args) { return (await capture(...args)).state; }
  async function compare(previous) {
    return differences(previous,await fingerprint(previous));
  }
  function inspectBackup(backupId) {
    const base = path.join(project(),'local','cocos-mcp','prefab-backups',backupId);
    const prefab = fs.existsSync(base+'.json');
    const action = prefab ? 'prefab.restore' : 'asset.restore';
    try {
      if (prefab) {
        const m = JSON.parse(fs.readFileSync(base+'.json','utf8'));
        if (sha(fs.readFileSync(base+'.prefab'))!==m.revision) throw new Error('Prefab backup changed.');
      } else {
        const {dir,manifest} = store.backupManifest(backupId);
        for (const [i,entry] of manifest.entries.entries()) {
          if (entry.file!==i+'.source' || sha(fs.readFileSync(path.join(dir,entry.file)))!==entry.revision) throw new Error('Resource backup changed.');
        }
      }
      return {backupId,action,state:'available',restored:false};
    } catch { return {backupId,action,state:'missing_or_changed',restored:false}; }
  }
  async function checkpoint({backupIds}) {
    const {state,data} = await capture();
    const checkpointId=randomUUID(), createdAt=Date.now();
    const backups=backupIds.map(inspectBackup);
    if (backups.some(b=>b.state!=='available')) throw new Error('Missing or modified linked backup.');
    records.save(checkpointId,{createdAt,state,data,backupIds},true);
    return {checkpointId,createdAt,uuid:state.uuid,url:state.url,revision:state.revision,digest:state.digest,dependencies:Object.keys(state.assets).length,backups};
  }
  async function restore(p) {
    const {state,data,backupIds} = records.read(p.checkpointId);
    if (state.digest!==sha(JSON.stringify(data))) throw new Error('Scene backup content changed.');
    const changes=await compare(state);
    const backups=backupIds.map(inspectBackup);
    const references=changes.filter(c=>c.kind==='resource');
    const preview=await studio.run('scene.saveAs',{url:p.url,dryRun:true},data);
    const report={checkpointId:p.checkpointId,source:state.url,changes,backups,references};
    if (p.dryRun) return {...report,...preview};
    if (backups.some(b=>b.state!=='available')) throw new Error('Linked backup changed. Preview restore before continuing.');
    const copy=await studio.run('scene.saveAs',p,data);
    return {...report,...copy};
  }
  return { fingerprint, compare, checkpoint, restore };
}
module.exports = { createRecovery, differences };
