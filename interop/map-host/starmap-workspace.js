/* Durable, profile-scoped editing for both native hosts and standalone browsers.
 * The host persists changed rows and their merge bases in a single transaction.
 * An absent row is never a deletion. A pending delete has its own stable ID. */
(function (root) {
  "use strict";

  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const copy = x => JSON.parse(JSON.stringify(x));
  function id(value) {
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        value === 'prototype' || value in Object.prototype) throw Error('无效标识符');
    return value;
  }
  const keys = { layers: 'layerId', entries: 'entryId' };
  const labels = {title:'名称', material:'标签', year:'年份', status:'状态', note:'笔记', city:'城市', art_key:'插画'};
  const builtin = new Set([...Object.keys(labels).map(k => 'f_' + k), 'f_point']);
  const name = l => l?.['zh-Hans'] || l?.en || Object.values(l || {})[0];
  const fields = layer => (layer.fields || []).filter(f => !builtin.has(f.key));
  const defaults = () => [
    ...Object.keys(labels).map(k => ({key:'f_'+k, label:{'zh-Hans':labels[k]}, type:k==='year'?'number':'text', required:k==='title'})),
    {key:'f_point', label:{'zh-Hans':'坐标'}, type:'point', required:false}
  ];
  function layer(raw) {
    const displayName = raw.displayName || name(raw.name) || raw.layerId;
    const def = {
      ...raw, layerId:id(raw.layerId), displayName,
      name:{...raw.name, 'zh-Hans':displayName},
      fields:(raw.fields?.length ? raw.fields : defaults()).map(f => ({
        ...f, key:id(f.key), type:f.type || 'text', required:!!f.required,
        label:typeof f.label === 'string' ? {'zh-Hans':f.label} : (f.label || {en:f.key})
      })),
      definitionRevision:raw.definitionRevision || 1,
      spatialMapping:raw.spatialMapping || {mode:'direct_or_binding',primaryGeometryField:'f_point',allowUnplaced:true}
    };
    if (!/^#[0-9a-f]{6}$/i.test(def.color)) delete def.color;
    if (new Set(def.fields.map(f=>f.key)).size !== def.fields.length) throw Error('字段键重复');
    delete def.updatedAt;
    return def;
  }

  function entry(row) {
    const values = {...row.values};
    const prior = row.values ? display({values}) : null;
    for (const k of Object.keys(labels)) {
      const prop = k === 'art_key' ? 'artKey' : k;
      if (own(row, prop) && (!prior || row[prop] !== prior[prop]))
        values['f_'+k] = row[prop];
    }
    if ((own(row,'lat') || own(row,'lon')) && (!prior || row.lat !== prior.lat || row.lon !== prior.lon ||
        (row.precision && row.precision !== prior.precision))) {
      values.f_point = row.lat == null || row.lon == null ? null :
        {lat:row.lat,lon:row.lon,precision:row.precision || values.f_point?.precision || 'exact'};
    }
    return {entryId:id(row.entryId),layerId:id(row.layerId),entityId:row.entityId ?? null,revision:row.revision || 1,values};
  }

  function display(e) {
    const v = e.values, p = v.f_point;
    return {...e, title:v.f_title ?? '', material:v.f_material ?? '', year:v.f_year ?? null,
      status:v.f_status || 'visited', note:v.f_note ?? '', city:v.f_city ?? '', artKey:v.f_art_key ?? null,
      lat:p?.lat ?? null, lon:p?.lon ?? null, precision:p?.precision || 'exact'};
  }

  function equal(a,b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a)!==Array.isArray(b)) return false;
    const list = Object.keys(a);
    return list.length === Object.keys(b).length && list.every(k=>own(b,k) && equal(a[k],b[k]));
  }
  function same(a,b) {
    return a?.entryId && b?.entryId ? equal({...a,revision:0},{...b,revision:0}) : equal(a,b);
  }
  // Merge independent property edits. Never guess at overlapping edits or delete-vs-edit.
  function merge(base, here, there) {
    if (!base || !here || !there || !here.entryId || base.layerId !== there.layerId ||
        base.layerId !== here.layerId || here.entityId !== there.entityId) return null;
    const out = copy(there);
    for (const key of new Set([...Object.keys(base.values),...Object.keys(here.values)])) {
      const a = base.values[key], b = here.values[key], c = there.values[key];
      if (equal(a,b)) continue;
      if (!equal(a,c) && !equal(b,c)) return null;
      if (b === undefined) delete out.values[key];
      else out.values[id(key)] = b;
    }
    return out;
  }

  function openDb(dbName) {
    return new Promise((resolve,reject) => {
      const q = root.indexedDB.open(dbName, 2);
      q.onupgradeneeded = () => {
        for (const k of ['photos','originals','layers','entries','metadata']) {
          if (!q.result.objectStoreNames.contains(k))
            q.result.createObjectStore(k,{keyPath:k==='metadata'?'key':k==='layers'?'layerId':k==='originals'?'mediaId':'entryId'});
        }
      };
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
      q.onblocked = () => reject(Error('请关闭使用旧版本的窗口后重新打开'));
    });
  }
  function transaction(db, stores, write, run) {
    return new Promise((resolve,reject)=>{
      const tx = db.transaction(stores,write?'readwrite':'readonly');
      tx.onabort = () => reject(tx.error || Error('版本变化，请重新打开'));
      let result;
      tx.oncomplete = () => resolve(result());
      try { result = run(k=>tx.objectStore(k), tx); }
      catch (e) { tx.abort(); reject(e); }
    });
  }
  function browser(db, change) {
    return transaction(db,['layers','entries','metadata'],!!change,(store,tx)=>{
      const q = store('metadata').get('main');
      if (!change) {
        const layers = store('layers').getAll(), entries = store('entries').getAll();
        return () => ({version:1,state:{},...q.result,layers:layers.result,entries:entries.result});
      }
      q.onsuccess = () => {
        if ((q.result?.version || 1)!==change.expected) return tx.abort();
        for (const k of Object.keys(keys)) for (const row of change[k]) {
          if (row.deleted) store(k).delete(row[keys[k]]);
          else store(k).put(row);
        }
        store('metadata').put({key:'main',version:change.expected+1,state:change.state});
      };
      return () => ({version:change.expected+1});
    });
  }

  class Workspace {
    constructor(scope, native) {
      this.scope = scope;
      this.native = native;
      this.db = native && !root.indexedDB ? null : openDb(scope === 'local' ? 'starmap_photos_db_v1' : 'starmap.profile.'+scope);
      this.tail = Promise.resolve();
      this.dirty = {layers:{},entries:{}};
      this.rows = {layers:new Map(),entries:new Map()};
      this.revision = 0;
    }
    async storage(change) {
      return this.native ? this.native(this.scope, change) : browser(await this.db, change);
    }
    run(fn) {
      const next = this.tail.then(()=>fn());
      this.tail = next.catch(()=>{});
      return next;
    }
    async open() {
      const data = await this.storage();
      this.version = data.version;
      this.revision = data.state.revision || 0;
      this.dirty = data.state.dirty || this.dirty;
      for (const row of data.layers) this.rows.layers.set(id(row.layerId), layer(row));
      for (const row of data.entries) this.rows.entries.set(id(row.entryId), entry(row));
      return this.snapshot();
    }
    snapshot() {
      return {layers:[...this.rows.layers.values()].map(copy), entries:[...this.rows.entries.values()].map(e=>display(copy(e)))};
    }
    // Only changed IDs cross the bridge. Revision and outbox advance after COMMIT.
    async write(changes, dirty, revision) {
      const result = await this.storage({...changes,expected:this.version,state:{dirty,revision}});
      this.version = result.version;
      this.dirty = dirty;
      this.revision = revision;
      for (const k of Object.keys(keys)) for (const row of changes[k]) {
        const key = row[keys[k]];
        if (row.deleted) this.rows[k].delete(key);
        else this.rows[k].set(key,row);
      }
    }
    save(layers, entries) {
      const changed = copy({layers, entries});
      return this.run(async()=>{
        const dirty = copy(this.dirty), changes = {layers:[],entries:[]};
        for (const k of Object.keys(keys)) for (const raw of changed[k]) {
          const key = id(raw[keys[k]]);
          const old = this.rows[k].get(key) || null;
          const next = raw.deleted ? null : k==='layers' ? layer(raw) : entry(raw);
          if (same(old,next)) continue;
          if (next?.entryId) next.revision = (old?.revision || 0)+1;
          if (this.scope !== 'local') {
            const item = dirty[k][key] ||= {base:old,layerId:raw.layerId};
            if (next && same(item.base,next) && !own(item,'conflict') && !own(item,'sent')) delete dirty[k][key];
          } else if (k==='entries') {
            if (!next) dirty.entries[key] = {layerId:raw.layerId};
            else delete dirty.entries[key];
          }
          changes[k].push(next || {entryId:key,layerId:raw.layerId,deleted:true});
        }
        if (changes.layers.length || changes.entries.length) await this.write(changes,dirty,this.revision);
      });
    }
    pending() {
      const result = {baseRevision:this.revision,layers:[],entries:[],conflicts:[]};
      for (const k of Object.keys(keys)) for (const [key,d] of Object.entries(this.dirty[k])) {
        const row = this.rows[k].get(key);
        if (own(d,'conflict')) {
          result.conflicts.push({kind:k,key,local:row||null,remote:d.conflict});
        } else if (k==='layers' || !own(this.dirty.layers[d.layerId]||{},'conflict')) {
          result[k].push(row || {entryId:key,layerId:d.layerId,deleted:true});
        }
      }
      return copy(result);
    }
    markSent(batch) {
      return this.run(async()=>{
        const dirty = copy(this.dirty);
        for (const k of Object.keys(keys)) for (const row of batch[k]) {
          const d = dirty[k][row[keys[k]]];
          if (!d) throw Error('内容已变更，请重试');
          d.sent = row.deleted ? null : row;
        }
        await this.write({layers:[],entries:[]},dirty,this.revision);
      });
    }
    reconcile(snapshot) {
      return this.run(async()=>{
        if (snapshot.sinceRevision !== this.revision || !Number.isSafeInteger(snapshot.libraryRevision) ||
            snapshot.libraryRevision < this.revision) throw Error('同步版本变化，请重试');
        const changes = {layers:[],entries:[]}, dirty = copy(this.dirty);
        const incoming = {layers:snapshot.layers.map(layer),entries:snapshot.entries.map(entry)};
        for (const key of snapshot.deletedEntryIds || []) incoming.entries.push({entryId:id(key),deleted:true});
        for (const k of Object.keys(keys)) for (const row of incoming[k]) {
          const key = row[keys[k]], d = dirty[k][key];
          const local = this.rows[k].get(key) || null;
          const remote = row.deleted ? null : row;
          let next = remote;
          // A new device seeds the same empty layer for offline entry. It has
          // no user-authored schema to conflict with the first incoming version.
          const seed = k==='layers' && key==='custom:private' && !d?.base &&
            equal(local,layer({layerId:key, displayName:'我的地图'}));
          if (d && !seed && !same(remote,local)) {
            if (same(remote,d.base) && !row.deleted) continue;
            if (own(d,"sent") && same(remote,d.sent)) { d.base=remote; delete d.sent; continue; }
            next = merge(d.base,local,remote);
            if (!next) { d.conflict = remote; continue; }
            d.base = remote;
            delete d.conflict;
          }
          if (same(next,remote)) delete dirty[k][key];
          if (!equal(next,local)) changes[k].push(next || row);
        }
        await this.write(changes,dirty,snapshot.libraryRevision);
        return this.pending();
      });
    }
    resolve(kind,key,useRemote,expected) {
      return this.run(async()=>{
        const dirty = copy(this.dirty), d = dirty[kind][id(key)];
        if (!d || !own(d,'conflict') || (expected && (!equal(expected.local,this.rows[kind].get(key)||null) || !equal(expected.remote,d.conflict)))) throw Error('冲突已更新');
        const changes = {layers:[],entries:[]};
        if (useRemote) {
          changes[kind].push(d.conflict || {entryId:key,layerId:d.layerId,deleted:true});
          delete dirty[kind][key];
        } else {
          if (kind==='layers') {
            const local=this.rows.layers.get(key);
            changes.layers.push({...local,definitionRevision:Math.max(local.definitionRevision,d.conflict.definitionRevision)+1});
          }
          d.base=d.conflict;
          delete d.conflict;
          delete d.sent;
        }
        await this.write(changes,dirty,this.revision);
      });
    }
  }

  // Blobs stay out of workspace JSON and out of the native message channel.
  // A cover may change without discarding earlier originals.
  Workspace.prototype.photos = async function () {
    return transaction(await this.db,['photos'],false,store=>{
      const q=store('photos').getAll();
      return ()=>q.result.filter(p=>this.rows.entries.has(p.entryId));
    });
  };
  Workspace.prototype.originals = async function () {
    return transaction(await this.db,['originals'],false,store=>{
      const q=store('originals').getAll();
      return ()=>q.result.filter(p=>this.rows.entries.has(p.entryId));
    });
  };
  Workspace.prototype.saveMedia = async function (entryId, photo, original) {
    id(entryId);
    const db = await this.db;
    if (!this.rows.entries.has(entryId)) throw Error('记录尚未保存');
    return transaction(db,['photos','originals'],true,store=>{
      if (photo) {
        if (!/^data:image\/(?:jpeg|png|webp|avif);base64,/i.test(photo.dataUrl)) throw Error('无效预览图');
        store('photos').put({...photo, entryId});
      }
      if (original) {
        if (!original.blob?.size) throw Error('缺少原始文件');
        store('originals').put({...original,mediaId:id(original.mediaId),entryId});
      }
      return ()=>true;
    });
  };

  // Acknowledge each chunk before reading the next. Never materialize an entire video in JS.
  async function writeDocument(file, send, check = () => {}) {
    const blob = file.blob;
    if (!blob?.size) throw Error('缺少原件');
    check();
    if (!await send({action:'open', name:file.name, mime:file.type || blob.type, size:blob.size})) return false;
    try {
      for (let offset = 0; offset < blob.size; offset += 192 * 1024) {
        const part = new Uint8Array(await blob.slice(offset, offset + 192 * 1024).arrayBuffer());
        let binary = '';
        for (let i=0; i<part.length; i+=8192) binary += String.fromCharCode(...part.subarray(i,i+8192));
        check();
        await send({action:'write', offset, bytes:btoa(binary)});
      }
      check();
      await send({action:'finish'});
      return true;
    } catch (error) {
      await send({action:'abort'}).catch(()=>{});
      throw error;
    }
  }

  root.StarMapWorkspace = {Workspace, fields, layer, entry, display, name, builtin, writeDocument};
})(typeof window === 'object' ? window : globalThis);
