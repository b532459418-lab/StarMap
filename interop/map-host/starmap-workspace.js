/* Durable, profile-scoped editing for both native hosts and standalone browsers.
 * The host persists changed rows and their merge bases in a single transaction.
 * An absent row is never a deletion. A pending delete has its own stable ID. */
(function (root) {
  "use strict";

  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const copy = x => JSON.parse(JSON.stringify(x));
  const reservedIds=new Set(['prototype',...Object.getOwnPropertyNames(Object.prototype)]);
  function id(value) {
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        reservedIds.has(value)) throw Error('无效标识符');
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

  // Instantiate a fresh, editable schema. Template revisions are provenance,
  // never a pointer to a mutable definition shared by several workspaces.
  const templates = {
    blank: { title: '名称', fields: [] },
    architecture: { title: '建筑', fields: [
      ['f_material','材料'], ['f_year','建成年份','number'], ['designer','建筑师'],
      ['building_type','建筑用途','select',['公共建筑','住宅','商业','工业遗产','其他']]
    ] },
    birding: { title: '物种名称', fields: [
      ['observed_on','观测日期','date'], ['bird_count','数量','integer'],
      ['habitat','生境','select',['湿地','林地','草地','海岸','城市','其他']],
      ['season','迁徙季','select',['春迁','夏繁','秋迁','越冬','留鸟']]
    ] },
    cinema: { title: '取景地', fields: [
      ['production','影片名称'], ['camera','机位'], ['tone','胶片色调'],
      ['watchlist','片单'], ['reference','参考链接','url']
    ] },
    travel: { title:'地点', fields: [
      ['route','路线'], ['category','类别','select',['咖啡馆','书店','餐厅','展馆','其他']],
      ['visit_on','到访日期','date'], ['budget','预算','number']
    ] }
  };
  function instantiate(raw, templateKey) {
    if (!own(templates,templateKey)) throw Error('未知图层模板');
    const spec=templates[templateKey];
    const field=(key,label,type='text',options)=>({
      key, label:{'zh-Hans':label}, type, required:key==='f_title',
      ...(options ? {options:options.map((label,i)=>({id:key+'_'+i,label}))} : {})
    });
    const fields=[field('f_title',spec.title), ...spec.fields.map(args=>field(...args)),
      field('f_status','状态'), field('f_point','坐标','point'), field('f_note','笔记')];
    const panelKeys=fields.filter(f=>!builtin.has(f.key)).map(f=>f.key);
    return layer({...raw,templateKey,templateVersion:1,fields,
      views:[{id:'map',geometryField:'f_point',default:true},{id:'table',columns:fields.map(f=>f.key)}],
      panels:[{id:'place',titleField:'f_title',fieldKeys:panelKeys}]
    });
  }

  // Keep linked templates in one schema transaction. A species has a stable
  // identity, so two observations can point to it even after a rename.
  function instantiateLayers(raw, templateKey) {
    const main=instantiate(raw,templateKey);
    if (templateKey!=='birding') return [main];
    const species=instantiate({layerId:main.layerId+':species',displayName:main.displayName+' · 物种'},'blank');
    species.templateKey='birding_species';
    species.fields[0].label['zh-Hans']='物种名';
    species.reverseLink={sourceLayerId:main.layerId,fieldKey:'species_ref'};
    main.fields[0].label['zh-Hans']='观测名称';
    main.fields.splice(1,0,{key:'species_ref',type:'relation',label:{'zh-Hans':'关联物种'},
      required:false,targetLayerId:species.layerId});
    main.panels[0].fieldKeys.unshift('species_ref');
    main.views[1].columns.splice(1,0,'species_ref');
    return [main,species];
  }

  const optionId=o=>typeof o==='object' ? o.id : o;
  const optionLabel=o=>typeof o!=='object' ? String(o) :
    typeof o.label==='string' ? o.label : name(o.label) || String(o.id);
  function valueLabel(field,value) {
    if (value == null) return '';
    if (typeof value==='boolean') return value ? '是' : '否';
    if (field.type==='select' && Array.isArray(field.options)) {
      const item=field.options.find(o=>String(optionId(o))===String(value));
      if (item!=null) return optionLabel(item);
    }
    return typeof value==='object' ? JSON.stringify(value) : String(value);
  }

  const fold=value=>String(value).normalize('NFKC').toLowerCase();
  function isFieldVisible(field, readableFields=null) {
    if (!field || !field.key || field.hidden === true) return false;
    if (readableFields) {
      const set = readableFields instanceof Set ? readableFields : new Set(readableFields);
      if (!set.has(field.key)) return false;
    }
    return true;
  }
  function isFieldSearchable(field, readableFields=null) {
    return isFieldVisible(field, readableFields) && field.searchable !== false;
  }
  function isBuiltinKeySearchable(def, key, readableFields=null) {
    if (readableFields) {
      const set = readableFields instanceof Set ? readableFields : new Set(readableFields);
      if (!set.has(key)) return false;
    }
    const decl = (def?.fields || []).find(f => f && f.key === key);
    if (!decl) return true; // Legacy compatibility: undeclared builtin remains searchable unless restricted
    return !decl.hidden && decl.searchable !== false;
  }
  function searchPolicySignature(def, readableFields=null) {
    const fieldSig = (def?.fields || []).map(f =>
      `${f?.key || ''}:${f?.type || ''}:${f?.searchable === false ? 0 : 1}:${f?.hidden ? 1 : 0}:${f?.targetLayerId || ''}`
    ).join('|');
    const readSig = readableFields
      ? Array.from(readableFields instanceof Set ? readableFields : readableFields).sort().join(',')
      : '*';
    return `${def?.layerId || ''}#${def?.definitionRevision || 0}#${fieldSig}#${readSig}`;
  }
  // One layer per index. Only declared, visible, searchable columns contribute text.
  // Missing values, zero and false have distinct display and query semantics.
  const blockSize=128;
  // 1 KiB per 128 rows. A missing trigram safely rules out the whole
  // block. Hash collisions, separators and Unicode boundaries are always
  // resolved by the same exact string check as a small layer.
  function trigram(text,i) {
    return (text.charCodeAt(i)*12769 + text.charCodeAt(i+1)*113 + text.charCodeAt(i+2)) & 8191;
  }
  function refreshBlock(block) {
    const text=block.text=block.group.map(item=>item.hay).join("\0");
    const bits=block.bits;
    bits.fill(0);
    for (let i=0;i<text.length-2;i++) {
      const hash=trigram(text,i);
      bits[hash>>>5] |= 1<<(hash&31);
    }
  }
  class LayerIndex {
    constructor(def,rows,describe,label=valueLabel,options=null) {
      this.def=def || {fields:[]};
      this.label=label;
      this.rows=rows;
      this.byId=new Map();
      this.recent=[];
      this.readableFields=options?.readableFields ? new Set(options.readableFields) : null;
      this.signature=searchPolicySignature(this.def, this.readableFields);
      this.columns=fields(this.def).filter(f=>isFieldSearchable(f, this.readableFields));
      this.nonSearchableKeys=new Set((this.def.fields || []).filter(f=>!isFieldSearchable(f, this.readableFields)).map(f=>f.key));
      this.describe=describe;
      this.counts={visited:0,wishlist:0,unplaced:0};
      // Keep search strings in display order. Lookups by ID are for edits;
      // a keystroke should not perform 100,000 Map lookups.
      this.ordered=[];
      this.blocks=[];
      this.appendRange(0);
    }
    clear() {
      this.rows=[];
      this.byId.clear();
      this.recent.length=0;
      this.ordered=[];
      this.blocks.length=0;
      this.counts={visited:0,wishlist:0,unplaced:0};
      this.columns=[];
      this.nonSearchableKeys.clear();
    }
    // During a cold read the next page is already in flight. Only use
    // this on the unpublished index, before its first query or edit.
    appendRange(start) {
      for (let i=start;i<this.rows.length;i++) {
        const row=this.rows[i], item=this.describeItem(row);
        this.byId.set(row.entryId,item);
        this.counts[item.state]++;
        this.ordered.push(item);
      }
      this.packSearchBlocks();
    }
    // Skip entire groups using a native substring scan. Still check matching
    // rows individually: adjacent values can never make a cross-row match.
    packSearchBlocks() {
      if (this.ordered.length<4096) {
        // A deletion can also move a previously packed layer below the threshold.
        for (const item of this.ordered) item.block=null;
        return;
      }
      // Extend alongside page reads. Only the final partial group can grow.
      const tail=this.blocks.at(-1);
      if (tail && tail.group.length<blockSize) this.blocks.pop();
      for (let start=this.blocks.length*blockSize;start<this.ordered.length;start+=blockSize) {
        const group=this.ordered.slice(start,start+blockSize);
        const block={group,text:null,bits:new Uint32Array(256)};
        refreshBlock(block);
        for (const item of group) item.block=block;
        this.blocks.push(block);
      }
    }
    describeItem(row) {
      const {state,text}=this.describe(row, this.def, this.readableFields);
      let hay=text || '';
      for (const f of this.columns) {
        const value=row.values?.[f.key];
        if (value==null) continue;
        hay+="\n"+this.label(f,value);
        if (typeof value==='boolean') hay+="\n"+String(value);
      }
      const preserved=row.values?._preservedRaw;
      if (preserved && typeof preserved==='object' && !Array.isArray(preserved) &&
          (!this.readableFields || this.readableFields.has('_preservedRaw'))) {
        for (const [k,v] of Object.entries(preserved)) {
          if (v==null || v==='') continue;
          if (this.nonSearchableKeys?.has(k)) continue;
          hay+="\n"+String(v);
        }
      }
      return {row,state,hay:fold(hay),block:null};
    }
    update(row,remove=false) {
      const prev=this.byId.get(row.entryId);
      if (prev) this.counts[prev.state]--;
      if (remove || !prev) {
        this.recent.length=0;
        this.ordered=null;
        this.blocks=[];
      }
      if (remove) {
        this.byId.delete(row.entryId);
        return;
      }
      const item=this.describeItem(row);
      this.counts[item.state]++;
      if (!prev) {
        this.byId.set(row.entryId,item);
        return;
      }
      // Preserve results through unrelated edits, but invalidate every search
      // whose membership or row reference changes, including an older prefix.
      for (let i=this.recent.length-1;i>=0;i--) {
        const {term,filter}=this.recent[i];
        const matches=x=>(filter==='all'||x.state===filter) && x.hay.includes(term);
        if (prev.row!==row || matches(prev)!==matches(item)) this.recent.splice(i,1);
      }
      if (prev.block && item.hay!==prev.hay) prev.block.text=null;
      // The packed group owns prev. Keep its link across every edit.
      item.block=prev.block;
      Object.assign(prev,item);
    }
    query(search,filter) {
      const term=fold(search.trim());
      if (!term && filter==='all') return this.rows;
      let narrow=null;
      for (const hit of this.recent) {
        if (hit.filter!==filter) continue;
        if (hit.term===term) return hit.rows;
        if (hit.rows.length<=16384 && term.includes(hit.term) &&
            (!narrow || hit.rows.length<narrow.length)) narrow=hit.rows;
      }
      if (!this.ordered) {
        this.ordered=this.rows.map(row=>this.byId.get(row.entryId));
        this.packSearchBlocks();
      }
      const rows=[];
      const collect=items=>{
        for (const item of items) {
          if (filter!=='all' && item.state!==filter) continue;
          if (!term || item.hay.includes(term)) rows.push(item.row);
        }
      };
      if (narrow) {
        for (const row of narrow) {
          if (this.byId.get(row.entryId).hay.includes(term)) rows.push(row);
        }
      } else if (term && this.blocks.length) {
        // Probe the suffix first. Cap work even for a pasted paragraph.
        const probes=[];
        for (let i=term.length-3;i>=0 && probes.length<8;i--) probes.push(trigram(term,i));
        blocks: for (const block of this.blocks) {
          if (block.text===null) refreshBlock(block);
          for (const hash of probes) {
            if (!(block.bits[hash>>>5] & (1<<(hash&31)))) continue blocks;
          }
          if (block.text.includes(term)) collect(block.group);
        }
      } else collect(this.ordered);
      // Keep common prefixes for backspace and retyping. Bound both the
      // number of keys and total retained row references, except for the
      // current result which the view itself needs.
      this.recent.unshift({term,filter,rows});
      let retained=rows.length;
      for (let i=1;i<this.recent.length;i++) {
        retained+=this.recent[i].rows.length;
        if (i===16 || retained>400000) {
          this.recent.length=i;
          break;
        }
      }
      return rows;
    }
  }

  // The same collection backs rendering, selection and confirmation. Never
  // resolve a filtered operation against the full layer at commit time.
  function batchTargets(visible,selection) {
    return visible.filter(row=>(!selection.size || selection.has(row.entryId)) && row.status!=='visited');
  }
  function windowRange(count,scroll,height,stride,ahead=6) {
    const first=Math.min(Math.max(0,count-1),Math.floor(Math.max(0,scroll)/stride));
    const start=Math.max(0,first-5);
    const end=Math.min(count,first+Math.ceil(height/stride)+ahead);
    return {start,end,top:start*stride,bottom:(count-end)*stride};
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
    return {entryId:e.entryId,layerId:e.layerId,entityId:e.entityId,revision:e.revision,values:v, title:v.f_title ?? '', material:v.f_material ?? '', year:v.f_year ?? null,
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

  // Android already supplied this workspace through the trusted page port.
  // Return only the open layer, in bounded, pull-driven messages. UTF-16
  // lengths work on both sides, including newlines and supplementary text.
  function nativeLayerPages(source, def, rows, tags, policy = {}) {
    if (source.scope!=='local' || !source.rows.layers.has(def.layerId)) throw Error('非本地图层');
    const version=source.version, count=rows.length, snapshot=source.rows;
    const columns=def.fields.filter(f=>isFieldVisible(f));
    const searchable=columns.filter(f=>isFieldSearchable(f)).map(field=>{
      const labels=new Map((field.options || []).map(o=>[String(optionId(o)),optionLabel(o)]));
      if (field.key==='f_status' && !labels.size) {
        labels.set('visited','已打卡').set('queued','想去收藏').set('revisit','值得二刷');
      }
      return {key:field.key,type:field.type,targetLayerId:field.targetLayerId,labels};
    });
    const nonSearchableKeys=new Set((def.fields || []).filter(f=>!isFieldSearchable(f)).map(f=>f.key));
    const statusSearchable=isBuiltinKeySearchable(def,'f_status');
    const isLink = f => f.type==='relation' || f.type==='bidirectional_relation';
    const targets = new Set(), indexedTargets = new Set();
    for (const f of columns.filter(isLink)) {
      const target = snapshot.layers.get(f.targetLayerId);
      // Legacy, local-only callers may supply just the current schema.
      // An access-controlled view requires the target schema as well.
      if (!f.targetLayerId || (!target && policy.canUseTitle)) continue;
      const title = (target?.fields || []).find(c => c.key === 'f_title') || {key:'f_title'};
      if (!isFieldVisible(title) || policy.canUseTitle?.(f,false) === false) continue;
      targets.add(f.targetLayerId);
      if (isFieldSearchable(title) && policy.canUseTitle?.(f,true) !== false) indexedTargets.add(f.targetLayerId);
    }
    function related(field,key) {
      if (!indexedTargets.has(field.targetLayerId)) return '';
      if (Array.isArray(key)) return key.map(id=>related(field,id)).join(', ');
      const item=snapshot.entries.get(key);
      return item?.layerId===field.targetLayerId ? item.values.f_title || '' : '';
    }
    function describe(values, state, raw) {
      let text=statusSearchable
        ? (raw+'\n'+(state==='unplaced'?'待定位':state==='wishlist'?'想去收藏':raw==='revisit'?'值得二刷':'已打卡'))
        : '';
      for (const f of searchable) {
        const v=values[f.key];
        if (v==null) continue;
        let part;
        if (isLink(f)) part=related(f,v);
        else if (f.key==='f_point') part=v.lat+', '+v.lon;
        else if (f.labels.size) part=f.labels.get(String(v)) ?? valueLabel(f,v);
        else part=valueLabel(f,v);
        text+='\n'+part;
        if (f.type==='boolean') text+='\n'+v;
        if (f.key==='f_material') text+='\n'+(Object.hasOwn(tags,v)?tags[v]:'');
      }
      const preserved=values?._preservedRaw;
      if (preserved && typeof preserved==='object' && !Array.isArray(preserved)) {
        for (const [k,v] of Object.entries(preserved)) {
          if (v==null || v==='' || nonSearchableKeys.has(k)) continue;
          text+='\n'+String(v);
        }
      }
      return fold(text);
    }
    function* project() {
      for (const view of rows) {
        const entry=snapshot.entries.get(view.entryId);
        if (entry?.layerId!==def.layerId) throw Error('图层记录已变化');
        const v=entry.values, point=v.f_point;
        const status=String(v.f_status??'').toLowerCase();
        const raw=status.trim()?status:'visited';
        const state=typeof point?.lat!=='number'||typeof point?.lon!=='number' ? 'unplaced' :
          ['visited','reviewed','revisit'].includes(raw)?'visited':'wishlist';
        yield ['r',entry.entryId,entry.entityId??'',entry.revision,v.f_title??'',state,describe(v,state,raw),JSON.stringify(v)];
      }
      if (targets.size) for (const item of snapshot.entries.values()) {
        if (targets.has(item.layerId)) yield ['l',item.layerId,item.entryId,item.values.f_title||'未命名记录'];
      }
    }
    const it=project();
    let sequence=0, done=false;
    const valid=()=>source.scope==='local' && source.version===version && source.rows===snapshot && rows.length===count && policy.valid?.() !== false;
    return {
      header:{definition:def,count,version,state:{dirty:source.dirty,revision:source.revision}},
      next(page) {
        if (done || page!==sequence || !valid()) throw Error('图层快照已失效');
        sequence++;
        const parts=[];
        let size=0;
        const limit=page===0?64:2048;
        for (let i=0;i<limit && size<512*1024;i++) {
          const item=it.next();
          if (item.done) {done=true;break;}
          parts.push(item.value[0]);
          for (let j=1;j<item.value.length;j++) {
            const s=String(item.value[j]);
            parts.push(s.length,':',s);
            size+=s.length+8;
          }
        }
        return (done?'1':'0')+parts.join('');
      }
    };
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
    async storage(change, page) {
      return this.native ? this.native(this.scope, change, page) : browser(await this.db, change);
    }
    run(fn) {
      const next = this.tail.then(()=>fn());
      this.tail = next.catch(()=>{});
      return next;
    }
    async open(snapshot=true,preparePage=null) {
      // Work off to the side until the last cursor arrives. A revision change,
      // truncated reply or duplicate ID must never expose a partial library.
      let page=await this.storage(undefined, {});
      const {version,state}=page, layers=new Map(), entries=new Map();
      for (const row of page.layers) layers.set(id(row.layerId),layer(row));
      if (Array.isArray(page.entries)) {
        // IndexedDB and older hosts still provide the original snapshot.
        for (const row of page.entries) entries.set(id(row.entryId),entry(row));
      } else {
        for (;;) {
          if (page.version!==version || !Array.isArray(page.records)) throw Error("资料库版本已变化，请重新打开");
          if (page.next!==null && (!page.next || page.records.at(-1)?.[0]!==page.next)) {
            throw Error("记录分页位置不正确");
          }
          // Let the native disk thread prepare one more page while JS indexes
          // this one. Nothing becomes visible until the entire read succeeds.
          const following=page.next===null ? null : this.storage(undefined,{version,after:page.next});
          following?.catch(()=>{}); // This page may fail validation before the await.
          const batch=preparePage ? [] : null;
          for (const [entryId,layerId,entityId,revision,values] of page.records) {
            if (!layers.has(layerId) || entries.has(entryId) || !values ||
                typeof values!=="object" || Array.isArray(values)) throw Error("记录分页数据不完整");
            id(entryId);
            const record={entryId,layerId,entityId,revision,values};
            entries.set(entryId,record);
            if (batch) batch.push(record);
          }
          if (preparePage) preparePage(batch,layers,entries.size);
          if (!following) break;
          page=await following;
        }
      }
      this.version=version;
      this.revision=state.revision || 0;
      this.dirty=state.dirty || {layers:{},entries:{}};
      this.rows={layers,entries};
      if (snapshot) return this.snapshot();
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
  Workspace.prototype.loadMediaRecovery = async function () {
    if (!this.db) return [];
    return transaction(await this.db,['metadata'],false,store=>{
      const q=store('metadata').get('photo_media_recovery_v1');
      return ()=>Array.isArray(q.result?.items) ? copy(q.result.items) : [];
    });
  };
  Workspace.prototype.saveMediaRecovery = async function (items) {
    if (!this.db) return false;
    const list=Array.isArray(items) ? copy(items) : [];
    return transaction(await this.db,['metadata'],true,store=>{
      if (list.length) store('metadata').put({key:'photo_media_recovery_v1',items:list,updatedAt:Date.now()});
      else store('metadata').delete('photo_media_recovery_v1');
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

  // Default search only scans the current layer. Scopes:
  // - 'current_view': active layer narrowed by current view filter (+ optional viewPredicate)
  // - 'current' / 'current_layer': active layer (full layer when using default filter)
  // - 'my_library': explicit cross-layer search filtered by authorized layers
  function searchLayers(indexesByLayerId, options = {}) {
    const {
      currentLayerId = null,
      scope = 'current',
      query = '',
      filter = 'all',
      viewPredicate = null,
      authorizedLayerIds = null,
    } = options;
    const allowed = authorizedLayerIds ? new Set(authorizedLayerIds) : null;
    const isAllowed = layerId => !allowed || allowed.has(layerId);
    const hits = [];
    if (scope === 'current_view') {
      if (!currentLayerId || !isAllowed(currentLayerId)) return hits;
      const idx = indexesByLayerId.get(currentLayerId);
      if (!idx) return hits;
      for (const row of idx.query(query, filter)) {
        if (typeof viewPredicate === 'function' && !viewPredicate(row)) continue;
        hits.push({ layerId: currentLayerId, row });
      }
      return hits;
    }
    if (scope === 'current' || scope === 'current_layer') {
      if (!currentLayerId || !isAllowed(currentLayerId)) return hits;
      const idx = indexesByLayerId.get(currentLayerId);
      if (!idx) return hits;
      const effectiveFilter = scope === 'current_layer' ? 'all' : filter;
      for (const row of idx.query(query, effectiveFilter)) hits.push({ layerId: currentLayerId, row });
      return hits;
    }
    if (scope !== 'my_library') throw Error('未知搜索范围');
    for (const [layerId, idx] of indexesByLayerId.entries()) {
      if (!isAllowed(layerId)) continue;
      for (const row of idx.query(query, filter)) hits.push({ layerId, row });
    }
    return hits;
  }

  root.StarMapWorkspace = {nativeLayerPages, instantiate, instantiateLayers, optionId, optionLabel, valueLabel, isFieldVisible, isFieldSearchable, isBuiltinKeySearchable, searchPolicySignature, LayerIndex, searchLayers, batchTargets, windowRange, Workspace, fields, layer, entry, display, name, builtin, writeDocument};
})(typeof window === 'object' ? window : globalThis);
