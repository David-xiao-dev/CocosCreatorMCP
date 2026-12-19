'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { sha } = require('./resource-store.cjs');

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function identity(root) {
  const file = path.join(root, 'package.json');
  const project = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).uuid : '';
  return sha(JSON.stringify([fs.realpathSync(root), project]));
}
function replace(file, content) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}
function createRecords(project, folder) {
  const root = fs.realpathSync(project());
  const key = identity(root);
  const dir = path.join(root, 'local', 'cocos-mcp', folder);
  function verify() {
    if (identity(project()) !== key) throw new Error('Task project identity changed.');
    for (const folder of [path.join(root,'local'),path.dirname(dir),dir]) {
      if (fs.existsSync(folder) && (!fs.statSync(folder).isDirectory() || path.relative(folder,fs.realpathSync(folder)))) throw new Error('Unexpected recovery directory link.');
    }
  }
  function filename(id) {
    verify();
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid recovery ID.');
    return path.join(dir, id + '.json');
  }
  function read(id) {
    const file = filename(id);
    if (!fs.existsSync(file)) throw new Error('Unknown recovery ID: ' + id);
    if (!fs.lstatSync(file).isFile()) throw new Error('Invalid recovery file.');
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error('Corrupt recovery record. Inspect previous copy before proceeding.'); }
    if (saved?.version !== 1) throw new Error('Unsupported recovery format version.');
    if (saved.project !== key) throw new Error('Recovery project mismatch.');
    if (saved.id !== id || !saved.data || saved.digest !== sha(JSON.stringify(saved.data))) throw new Error('Recovery record checksum mismatch.');
    return saved.data;
  }
  function save(id, data, create = false) {
    const file = filename(id);
    fs.mkdirSync(dir, { recursive:true });
    verify();
    if (create && (fs.existsSync(file) || fs.existsSync(file+'.prev'))) throw new Error('Duplicate recovery ID.');
    if (!create) {
      read(id); // Never replace the last known good copy with corrupt data.
      replace(file+'.prev', fs.readFileSync(file));
    }
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > 32 * 1024 * 1024) throw new Error('Recovery record exceeds 32 MiB.');
    replace(file, JSON.stringify({ version:1, project:key, id, digest:sha(json), data }));
  }
  function ids() {
    verify();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(s=>s.endsWith('.json') && uuid.test(s.slice(0,-5))).map(s=>s.slice(0,-5));
  }
  function remove(id) {
    read(id);
    const file = filename(id);
    if (fs.existsSync(file+'.prev')) fs.unlinkSync(file+'.prev');
    fs.unlinkSync(file);
  }
  return { read, save, ids, remove, verify };
}
module.exports = { createRecords };
