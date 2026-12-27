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

  const NEEDS_NFKC_RE=/[^\x00-\x7F\u4E00-\u9FFF\u00B0\u00B7\u3001\u3002\u2013\u2014\u2018\u2019\u201C\u201D\u300A-\u3011]/;
  const NON_SIMPLE_RE=/[^\x00-\x7F\u4E00-\u9FFF]/;
  const SIMPLE_CHARS_CLASS='\\x00-\\x7F\\u4E00-\\u9FFF';
  const HAS_UPPER_RE=/[A-Z]/;
  const HAS_ASCII_ALPHA_RE=/[a-z]/;
  const ESCAPE_RE_CHARS=/[.*+?^${}()|[\]\\]/g;
  const COORD_QUERY_RE=/^[0-9.\-°ne,\s]+$/;
  const NUMERIC_QUERY_RE=/^[0-9.\-+e]+$/;
  const STANDARD_STATUSES=['visited','queued','revisit','reviewed'];
  function fold(value) {
    const s=typeof value==='string' ? value : String(value);
    if (NEEDS_NFKC_RE.test(s)) return s.normalize('NFKC').toLowerCase();
    return s.length<=256 && !HAS_UPPER_RE.test(s) ? s : s.toLowerCase();
  }
  let lastMatcherTerm='';
  let lastMatcherFn=null;
  function createTermMatcher(foldedTerm) {
    if (!foldedTerm || foldedTerm.indexOf('\0')!==-1) return null;
    if (foldedTerm===lastMatcherTerm && lastMatcherFn) return lastMatcherFn;
    // Large pasted literals can exceed the engine's compiled regexp limit.
    if (foldedTerm.length > 256) return s => s != null && fold(s).includes(foldedTerm);
    const asciiCase=HAS_ASCII_ALPHA_RE.test(foldedTerm);
    const escaped=foldedTerm.replace(ESCAPE_RE_CHARS,'\\$&');
    const combinedRe=new RegExp(escaped+'|[^'+SIMPLE_CHARS_CLASS+']',asciiCase ? 'i' : '');
    const verify=function verifyMatch(s) {
      if (!NON_SIMPLE_RE.test(s)) return true;
      return fold(s).indexOf(foldedTerm)!==-1;
    };
    const matchStr=function matchStr(s) {
      if (!s || !combinedRe.test(s)) return false;
      return verify(s);
    };
    matchStr.combinedRe=combinedRe;
    matchStr.verify=verify;
    lastMatcherTerm=foldedTerm;
    lastMatcherFn=matchStr;
    return matchStr;
  }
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
  function isBuiltinKeyVisible(def, key, readableFields=null) {
    if (readableFields) {
      const set = readableFields instanceof Set ? readableFields : new Set(readableFields);
      if (!set.has(key)) return false;
    }
    const decl = (def?.fields || []).find(f => f && f.key === key);
    if (!decl) return true;
    return decl.hidden !== true;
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
  const STATE_NAMES=['unplaced','visited','wishlist'];
  function stateToCode(state) {
    return state==='visited' ? 1 : (state==='wishlist' ? 2 : 0);
  }
  function filterToCode(filter) {
    return filter==='visited' ? 1 : (filter==='wishlist' ? 2 : (filter==='unplaced' ? 0 : -1));
  }
  function sanitizeRowText(raw) {
    if (!raw) return '';
    return raw.indexOf('\0')!==-1 ? raw.replace(/\0/g,' ') : raw;
  }
  function buildColumnSpecs(columns) {
    return columns.map(f=>{
      let optionLabels=null;
      if ((f.type==='select' || f.type==='single_select' || f.type==='multi_select') && Array.isArray(f.options)) {
        optionLabels=new Map();
        for (let i=0;i<f.options.length;i++) {
          const o=f.options[i];
          optionLabels.set(String(optionId(o)),optionLabel(o));
        }
      }
      const isRelation=f.type==='relation' || f.type==='bidirectional_relation';
      return {field:f,key:f.key,isBoolean:f.type==='boolean',isRelation,optionLabels};
    });
  }
  // Cold queries and the retained index must agree on separators and display
  // labels, including when a user pastes the entire value of a multi-select.
  function formatIndexedArray(value, labels) {
    let out = '';
    for (const v of value) {
      if (v == null) continue;
      const s = labels ? (labels.get(String(v)) ?? String(v)) :
        (typeof v === 'object' ? JSON.stringify(v) : String(v));
      if (s) out = out ? out + ', ' + s : s;
    }
    return out;
  }
  class LayerIndex {
    constructor(def,rows,describe,label=valueLabel,options=null) {
      this.def=def || {fields:[]};
      this.label=label;
      this._useDefaultLabel=label===valueLabel;
      this._fastNonRelation=this._useDefaultLabel || Boolean(options?.fastNonRelation);
      this.rows=rows;
      this._byId=null;
      this.recent=[];
      this.readableFields=options?.readableFields ? new Set(options.readableFields) : null;
      this.signature=searchPolicySignature(this.def, this.readableFields);
      this.columns=fields(this.def).filter(f=>isFieldSearchable(f, this.readableFields));
      this._colSpecs=buildColumnSpecs(this.columns);
      this.nonSearchableKeys=new Set((this.def.fields || []).filter(f=>!isFieldSearchable(f, this.readableFields)).map(f=>f.key));
      this._canSearchPreserved=!this.readableFields || this.readableFields.has('_preservedRaw');
      this.describe=describe;
      this._counts={visited:0,wishlist:0,unplaced:0};
      this._blocks=[];
      this._indexedCount=0;
      this._rowCount=0;
      this._structureDirty=false;
      this._pendingInsertCount=0;
      this._lazyPending=Boolean(options?.lazy);
      this._tmpTexts=new Array(blockSize);
      this._lastStateCode=0;
      if (!this._lazyPending) this.appendRange(0);
    }
    get counts() {
      if (this._lazyPending) this.ensureBuilt();
      return this._counts;
    }
    get byId() {
      if (this._lazyPending) this.ensureBuilt();
      if (this._structureDirty) this._syncStructure();
      this._ensureById();
      return this._byId;
    }
    get indexedCount() {
      return this._indexedCount;
    }
    isFullyIndexed() {
      return !this._lazyPending && !this._structureDirty && this._indexedCount>=this.rows.length;
    }
    hasEntry(entryId) {
      if (!entryId) return false;
      if (this._lazyPending) this.ensureBuilt();
      if (this._structureDirty) this._syncStructure();
      this._ensureById();
      return this._byId.has(entryId);
    }
    rebindRows(nextRows, nextDescribe) {
      if (!Array.isArray(nextRows) || nextRows.length!==this._rowCount || this._lazyPending || this._structureDirty) {
        return false;
      }
      this.rows=nextRows;
      if (typeof nextDescribe==='function') this.describe=nextDescribe;
      let cursor=0;
      for (let b=0;b<this._blocks.length;b++) {
        const blk=this._blocks[b], len=blk.rows.length;
        for (let i=0;i<len;i++) blk.rows[i]=nextRows[cursor++];
      }
      if (this._byId) {
        this._byId.clear();
        this._byId=null;
      }
      this.recent.length=0;
      return true;
    }
    clear() {
      this.rows=[];
      if (this._byId) this._byId.clear();
      this._byId=null;
      this.recent.length=0;
      this._blocks.length=0;
      this._counts={visited:0,wishlist:0,unplaced:0};
      this.columns=[];
      this._colSpecs=[];
      this.nonSearchableKeys.clear();
      this._indexedCount=0;
      this._rowCount=0;
      this._structureDirty=false;
      this._pendingInsertCount=0;
      this._lazyPending=false;
    }
    _resetPartial() {
      this._blocks.length=0;
      this._counts={visited:0,wishlist:0,unplaced:0};
      if (this._byId) this._byId.clear();
      this._byId=null;
      this.recent.length=0;
      this._indexedCount=0;
      this._rowCount=0;
      this._structureDirty=false;
      this._pendingInsertCount=0;
    }
    _ensureById() {
      if (this._byId) return;
      const map=new Map();
      for (let b=0;b<this._blocks.length;b++) {
        const block=this._blocks[b], bRows=block.rows, bStates=block.states;
        for (let i=0;i<bRows.length;i++) {
          const row=bRows[i];
          map.set(row.entryId,{row,block,stateCode:bStates[i]});
        }
      }
      this._byId=map;
    }
    _formatColValue(spec,value) {
      if (this._fastNonRelation && !spec.isRelation) {
        const t=typeof value;
        if (t==='string') {
          const optMap=spec.optionLabels;
          if (optMap) {
            const mapped=optMap.get(value);
            if (mapped!==undefined) return mapped;
          }
          return value;
        }
        if (t==='number') {
          const s=String(value);
          const optMap=spec.optionLabels;
          if (optMap) {
            const mapped=optMap.get(s);
            if (mapped!==undefined) return mapped;
          }
          return s;
        }
        if (t==='boolean') return value ? '是' : '否';
        if (Array.isArray(value)) return formatIndexedArray(value, spec.optionLabels);
        return JSON.stringify(value);
      }
      return this.label(spec.field,value,spec.optionLabels);
    }
    _describeRowRaw(row) {
      const desc=this.describe(row,this.def,this.readableFields);
      this._lastStateCode=stateToCode(desc.state);
      let raw=desc.text || '';
      const values=row.values;
      if (values) {
        const specs=this._colSpecs;
        for (let c=0;c<specs.length;c++) {
          const spec=specs[c];
          const value=values[spec.key];
          if (value==null) continue;
          const formatted=this._formatColValue(spec,value);
          if (formatted) raw+='\n'+formatted;
          if (typeof value==='boolean') raw+='\n'+String(value);
        }
        if (this._canSearchPreserved) {
          const preserved=values._preservedRaw;
          if (preserved && typeof preserved==='object' && !Array.isArray(preserved)) {
            for (const k in preserved) {
              if (!own(preserved,k)) continue;
              const v=preserved[k];
              if (v==null || v==='') continue;
              if (this.nonSearchableKeys.has(k)) continue;
              raw+='\n'+String(v);
            }
          }
        }
      }
      return sanitizeRowText(raw);
    }
    _buildBlockText(block) {
      const bRows=block.rows, bStates=block.states, len=bRows.length;
      const tmp=len<=blockSize ? this._tmpTexts : new Array(len);
      for (let i=0;i<len;i++) {
        tmp[i]=this._describeRowRaw(bRows[i]);
        bStates[i]=this._lastStateCode;
      }
      const joined=len===blockSize ? tmp.join('\0') : tmp.slice(0,len).join('\0');
      block.text=fold(joined);
      block.dirty=false;
    }
    // During a cold read or incremental chunk build, append rows into folded
    // 128-row blocks in exact display order without per-row hay duplication.
    appendRange(start,limit=Infinity) {
      const total=this.rows.length;
      const begin=Math.max(start || 0, this._indexedCount);
      if (begin>=total || limit<=0) {
        if (this._indexedCount>=total) this._lazyPending=false;
        return {processed:0,indexed:this._indexedCount,total,done:!this._lazyPending};
      }
      const end=limit===Infinity ? total : Math.min(total, begin+limit);
      let cursor=begin;
      // Top up a partial tail block first so short streaming pages stay dense.
      if (this._blocks.length) {
        const tail=this._blocks[this._blocks.length-1];
        if (tail.rows.length<blockSize) {
          const take=Math.min(blockSize-tail.rows.length, end-cursor);
          for (let j=0;j<take;j++) {
            const row=this.rows[cursor++];
            this._describeRowRaw(row);
            const st=this._lastStateCode;
            tail.rows.push(row);
            tail.states.push(st);
            this._counts[STATE_NAMES[st]]++;
            if (this._byId) this._byId.set(row.entryId,{row,block:tail,stateCode:st});
          }
          this._buildBlockText(tail);
        }
      }
      const tmp=this._tmpTexts;
      while (cursor<end) {
        const count=Math.min(blockSize, end-cursor);
        const bRows=new Array(count);
        const bStates=new Array(count);
        for (let j=0;j<count;j++) {
          const row=this.rows[cursor++];
          tmp[j]=this._describeRowRaw(row);
          const st=this._lastStateCode;
          bRows[j]=row;
          bStates[j]=st;
          this._counts[STATE_NAMES[st]]++;
        }
        const joined=count===blockSize ? tmp.join('\0') : tmp.slice(0,count).join('\0');
        const block={rows:bRows,states:bStates,text:fold(joined),dirty:false};
        this._blocks.push(block);
        if (this._byId) {
          for (let j=0;j<count;j++) {
            const row=bRows[j];
            this._byId.set(row.entryId,{row,block,stateCode:bStates[j]});
          }
        }
      }
      this._indexedCount=end;
      this._rowCount=end;
      if (this._indexedCount>=total) this._lazyPending=false;
      return {processed:end-begin,indexed:this._indexedCount,total,done:!this._lazyPending};
    }
    packSearchBlocks() {
      for (let b=0;b<this._blocks.length;b++) {
        const block=this._blocks[b];
        if (block.dirty || block.text===null) this._buildBlockText(block);
      }
    }
    ensureBuilt() {
      if (this._lazyPending || this._indexedCount<this.rows.length) {
        if (this._structureDirty) this._syncStructure();
        else this.appendRange(this._indexedCount);
      } else if (this._structureDirty || this._rowCount!==this.rows.length) {
        this._syncStructure();
      }
    }
    _syncStructure() {
      const total=this.rows.length;
      const delta=total-this._rowCount;
      // Fast O(delta) path for batch prepends (e.g. imports unshifted to front).
      if (delta>0 && this._pendingInsertCount===delta && this._blocks.length>0 && this._byId &&
          this.rows[delta]===this._blocks[0].rows[0]) {
        const lastBlock=this._blocks[this._blocks.length-1];
        if (this.rows[total-1]===lastBlock.rows[lastBlock.rows.length-1]) {
          let allPrefixNew=true;
          for (let i=0;i<delta;i++) {
            const meta=this._byId.get(this.rows[i].entryId);
            if (!meta || meta.block!==null) { allPrefixNew=false; break; }
          }
          if (allPrefixNew) {
            const addedBlocks=[];
            const tmp=this._tmpTexts;
            let cursor=0;
            while (cursor<delta) {
              const count=Math.min(blockSize, delta-cursor);
              const bRows=new Array(count);
              const bStates=new Array(count);
              for (let j=0;j<count;j++) {
                const row=this.rows[cursor++];
                tmp[j]=this._describeRowRaw(row);
                bRows[j]=row;
                bStates[j]=this._lastStateCode;
              }
              const joined=count===blockSize ? tmp.join('\0') : tmp.slice(0,count).join('\0');
              const block={rows:bRows,states:bStates,text:fold(joined),dirty:false};
              for (let j=0;j<count;j++) {
                const meta=this._byId.get(bRows[j].entryId);
                if (meta) { meta.row=bRows[j]; meta.block=block; meta.stateCode=bStates[j]; }
              }
              addedBlocks.push(block);
            }
            this._blocks=addedBlocks.concat(this._blocks);
            this._rowCount=total;
            this._indexedCount=total;
            this._structureDirty=false;
            this._pendingInsertCount=0;
            this._lazyPending=false;
            return;
          }
        }
      }
      // General fallback: cleanly rebuild all blocks from canonical this.rows.
      this._resetPartial();
      this._lazyPending=false;
      this.appendRange(0);
    }
    update(row,remove=false) {
      if (this._lazyPending) {
        this._resetPartial();
        return;
      }
      this.recent.length=0;
      this._ensureById();
      const prev=this._byId.get(row.entryId);
      if (remove) {
        if (!prev) return;
        this._counts[STATE_NAMES[prev.stateCode]]--;
        this._byId.delete(row.entryId);
        this._pendingInsertCount=-1;
        if (prev.block && !this._structureDirty) {
          const blk=prev.block;
          let pos=blk.rows.indexOf(prev.row);
          if (pos<0) pos=blk.rows.findIndex(r=>r.entryId===row.entryId);
          if (pos>=0) {
            blk.rows.splice(pos,1);
            blk.states.splice(pos,1);
            blk.dirty=true;
            blk.text=null;
            if (!blk.rows.length) {
              const bIdx=this._blocks.indexOf(blk);
              if (bIdx>=0) this._blocks.splice(bIdx,1);
            }
            this._rowCount--;
            this._indexedCount=this._rowCount;
            return;
          }
        }
        this._structureDirty=true;
        return;
      }
      const nextState=stateToCode(this.describe(row,this.def,this.readableFields).state);
      if (prev) {
        this._counts[STATE_NAMES[prev.stateCode]]--;
        this._counts[STATE_NAMES[nextState]]++;
        if (prev.block && !this._structureDirty) {
          const blk=prev.block;
          let pos=blk.rows.indexOf(prev.row);
          if (pos<0) pos=blk.rows.findIndex(r=>r.entryId===row.entryId);
          if (pos>=0) {
            blk.rows[pos]=row;
            blk.states[pos]=nextState;
            blk.dirty=true;
            blk.text=null;
            prev.row=row;
            prev.stateCode=nextState;
            return;
          }
        }
        prev.row=row;
        prev.stateCode=nextState;
        this._structureDirty=true;
        this._pendingInsertCount=-1;
        return;
      }
      // Brand new insert
      this._counts[STATE_NAMES[nextState]]++;
      if (!this._structureDirty && this.rows.length===this._rowCount+1) {
        if (this.rows[0]===row) {
          let blk;
          if (this._blocks.length && this._blocks[0].rows.length<blockSize) {
            blk=this._blocks[0];
            blk.rows.unshift(row);
            blk.states.unshift(nextState);
            blk.dirty=true;
            blk.text=null;
          } else {
            blk={rows:[row],states:[nextState],text:null,dirty:true};
            this._blocks.unshift(blk);
          }
          this._rowCount++;
          this._indexedCount=this._rowCount;
          this._byId.set(row.entryId,{row,block:blk,stateCode:nextState});
          return;
        }
        if (this.rows[this.rows.length-1]===row) {
          let blk;
          if (this._blocks.length && this._blocks[this._blocks.length-1].rows.length<blockSize) {
            blk=this._blocks[this._blocks.length-1];
            blk.rows.push(row);
            blk.states.push(nextState);
            blk.dirty=true;
            blk.text=null;
          } else {
            blk={rows:[row],states:[nextState],text:null,dirty:true};
            this._blocks.push(blk);
          }
          this._rowCount++;
          this._indexedCount=this._rowCount;
          this._byId.set(row.entryId,{row,block:blk,stateCode:nextState});
          return;
        }
      }
      this._byId.set(row.entryId,{row,block:null,stateCode:nextState});
      if (this._pendingInsertCount>=0) this._pendingInsertCount++;
      this._structureDirty=true;
    }
    _queryBlock(block,term,filterCode,outRows,minRowIdx=0) {
      if (block.dirty || block.text===null) this._buildBlockText(block);
      const bRows=block.rows, bStates=block.states;
      if (!term) {
        let hit=false;
        for (let i=minRowIdx;i<bRows.length;i++) {
          if (filterCode===-1 || bStates[i]===filterCode) {
            outRows.push(bRows[i]);
            hit=true;
          }
        }
        return hit;
      }
      const bt=block.text;
      let pos=bt.indexOf(term);
      if (pos===-1) return false;
      let rowIdx=0, sepPos=0, hit=false;
      while (pos!==-1) {
        while (true) {
          const nextSep=bt.indexOf('\0',sepPos);
          if (nextSep===-1 || nextSep>pos) break;
          rowIdx++;
          sepPos=nextSep+1;
        }
        if (rowIdx>=minRowIdx && (filterCode===-1 || bStates[rowIdx]===filterCode)) {
          outRows.push(bRows[rowIdx]);
          hit=true;
        }
        const endOfRow=bt.indexOf('\0',pos);
        if (endOfRow===-1) break;
        rowIdx++;
        sepPos=endOfRow+1;
        pos=bt.indexOf(term,sepPos);
      }
      return hit;
    }
    // Query only already-indexed blocks without triggering a full synchronous build.
    queryBuiltBlocks(search,filter='all') {
      if (!this._lazyPending && this._structureDirty) this._syncStructure();
      const term=fold(String(search || '').trim());
      const filterCode=filterToCode(filter);
      const out=[];
      if (term.indexOf('\0')!==-1) return {rows:out,scanned:this._indexedCount};
      for (let b=0;b<this._blocks.length;b++) {
        this._queryBlock(this._blocks[b],term,filterCode,out,0);
      }
      return {rows:out,scanned:this._indexedCount};
    }
    // Progressively index up to maxRows unindexed rows and return matches from only
    // the newly indexed slice in exact display order.
    indexAndQueryChunk(search,filter='all',maxRows=2048) {
      const term=fold(String(search || '').trim());
      const filterCode=filterToCode(filter);
      const prevBlockCount=this._blocks.length;
      const prevTailLen=prevBlockCount ? this._blocks[prevBlockCount-1].rows.length : 0;
      const tailWasPartial=prevBlockCount>0 && prevTailLen<blockSize;
      const progress=this.appendRange(this._indexedCount,maxRows);
      const out=[];
      if (progress.processed>0 && term.indexOf('\0')===-1) {
        let startBlock=prevBlockCount;
        if (tailWasPartial) {
          this._queryBlock(this._blocks[prevBlockCount-1],term,filterCode,out,prevTailLen);
        }
        for (let b=startBlock;b<this._blocks.length;b++) {
          this._queryBlock(this._blocks[b],term,filterCode,out,0);
        }
      }
      return {rows:out,processed:progress.processed,indexed:progress.indexed,total:progress.total,done:progress.done};
    }
    query(search,filter='all') {
      const term=fold(String(search || '').trim());
      const filterCode=filterToCode(filter);
      if (!term && filterCode===-1) return this.rows;
      if (this._lazyPending || this._indexedCount<this.rows.length || this._structureDirty || this._rowCount!==this.rows.length) {
        this.ensureBuilt();
      }
      if (term.indexOf('\0')!==-1) return [];
      let narrow=null;
      for (let i=0;i<this.recent.length;i++) {
        const hit=this.recent[i];
        if (hit.filter!==filter) continue;
        if (hit.term===term) return hit.rows;
        if (hit.term && term.includes(hit.term) && hit.blocks &&
            hit.blocks.length<this._blocks.length &&
            (!narrow || hit.blocks.length<narrow.blocks.length)) {
          narrow=hit;
        }
      }
      const rows=[];
      const candidates=narrow ? narrow.blocks : this._blocks;
      const trackBlocks=Boolean(term);
      const matchedBlocks=trackBlocks ? [] : null;
      for (let b=0;b<candidates.length;b++) {
        const blk=candidates[b];
        if (this._queryBlock(blk,term,filterCode,rows,0) && trackBlocks) {
          matchedBlocks.push(blk);
        }
      }
      // Keep common prefixes for backspace and retyping. Bound both the
      // number of keys and total retained row references, except for the
      // current result which the view itself needs.
      this.recent.unshift({term,filter,rows,blocks:matchedBlocks});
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
        if (part) text+='\n'+part;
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
        if (!targets.has(item.layerId)) continue;
        yield ['l',item.layerId,item.entryId,item.values.f_title||'未命名记录'];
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

  // The low five bits are identical for ASCII upper/lower case. A missing bit
  // can exclude a batch, but collisions still go through the exact matcher.
  const SUMMARY_ROWS = 64;
  const UNKNOWN_BATCH = -1;
  function includeText(mask, text) {
    if (text == null) return mask;
    if (typeof text !== 'string' || text.length > 256) return UNKNOWN_BATCH;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      // Compatibility forms, combining marks and other scripts need full folding.
      if (code > 127 && (code < 0x4e00 || code > 0x9fff)) return UNKNOWN_BATCH;
      mask |= 1 << (code & 31);
    }
    return mask;
  }

  function createTextSummary(def, rows, readableFields) {
    if (rows.length < 4096 || readableFields) return null;
    const cols = fields(def).filter(f => isFieldSearchable(f));
    if (cols.length > 12 || cols.some(f => f.type !== 'text')) return null;
    const builtins = ['f_title', 'f_status', 'f_material', 'f_note', 'f_city', 'f_year', 'f_date'];
    if (builtins.some(k => !isBuiltinKeySearchable(def, k))) return null;
    // Built-ins are read explicitly below, even if the template also lists
    // them. Spend the bounded preparation time on the remaining text.
    const keys = cols.map(f => f.key).filter(k => !builtins.includes(k));

    const bits = new Int32Array(Math.ceil(rows.length / SUMMARY_ROWS)).fill(UNKNOWN_BATCH);
    let cursor = 0;
    return {
      bits,
      append() {
        const stop = Math.min(rows.length, cursor + 2048);
        for (; cursor < stop; cursor += SUMMARY_ROWS) {
          const end = Math.min(rows.length, cursor + SUMMARY_ROWS);
          let mask = 0;
          for (let i = cursor; i < end && mask !== UNKNOWN_BATCH; i++) {
            const v = rows[i].values;
            if (!v || v._preservedRaw) { mask = UNKNOWN_BATCH; break; }
            mask = includeText(mask, v.f_title);
            if (v.f_status != null) mask = includeText(mask, v.f_status);
            if (v.f_note != null) mask = includeText(mask, v.f_note);
            if (v.f_material != null) mask = includeText(mask, v.f_material);
            if (v.f_city != null) mask = includeText(mask, v.f_city);
            if (v.f_year != null) mask = includeText(mask, v.f_year);
            if (v.f_date != null) mask = includeText(mask, v.f_date);
            for (let k = 0; k < keys.length; k++) mask = includeText(mask, v[keys[k]]);
          }
          bits[cursor / SUMMARY_ROWS] = mask;
        }
        return cursor >= rows.length;
      }
    };
  }

  // Zero-allocation, permission-filtered direct cold scanner.
  // Evaluates cold layers directly over raw or display entries without allocating
  // display objects, concatenated per-row haystacks, or full block strings.
  function createColdScanner(def, rows, query, options = {}) {
    const layerDef = def || { fields: [] };
    const list = Array.isArray(rows) ? rows : [];
    const total = list.length;
    const isRaw = Boolean(options.isRaw);
    const filterCode = filterToCode(options.filter || 'all');
    const readable = options.readableFields
      ? (options.readableFields instanceof Set ? options.readableFields : new Set(options.readableFields))
      : null;
    const trimmed = String(query == null ? '' : query).trim();
    const foldedTerm = trimmed ? fold(trimmed) : '';
    const invalidTerm = foldedTerm.indexOf('\0') !== -1;
    const multiLine = foldedTerm.indexOf('\n') !== -1;
    const matchStr = (!invalidTerm && !multiLine && foldedTerm) ? createTermMatcher(foldedTerm) : null;

    const sTitle = isBuiltinKeySearchable(layerDef, 'f_title', readable);
    const sMaterial = isBuiltinKeySearchable(layerDef, 'f_material', readable);
    const sStatus = isBuiltinKeySearchable(layerDef, 'f_status', readable);
    const sCity = isBuiltinKeySearchable(layerDef, 'f_city', readable);
    const sNote = isBuiltinKeySearchable(layerDef, 'f_note', readable);
    const sYear = isBuiltinKeySearchable(layerDef, 'f_year', readable);
    const sDate = isBuiltinKeySearchable(layerDef, 'f_date', readable);

    const statusLabels = options.statusLabels || { unplaced: '待定位', visited: '已记录', revisit: '重点关注', wishlist: '待跟进' };
    const tagMap = options.tagMap || null;
    const storiesByTitle = options.storiesByTitle && options.storiesByTitle.size > 0 ? options.storiesByTitle : null;
    const coordFn = typeof options.coordinateText === 'function' ? options.coordinateText : (n => n.toFixed(2));
    const resolveRelation = typeof options.resolveRelation === 'function' ? options.resolveRelation : null;
    const canSearchRelation = typeof options.canSearchRelation === 'function' ? options.canSearchRelation : null;

    const matchDefStatus = Boolean(sStatus && matchStr && matchStr('visited'));
    const matchLblUnplaced = Boolean(sStatus && matchStr && matchStr(statusLabels.unplaced));
    const matchLblVisited = Boolean(sStatus && matchStr && matchStr(statusLabels.visited));
    const matchLblRevisit = Boolean(sStatus && matchStr && matchStr(statusLabels.revisit));
    const matchLblWishlist = Boolean(sStatus && matchStr && matchStr(statusLabels.wishlist));
    const anyStatusConstMatch = matchDefStatus || matchLblUnplaced || matchLblVisited || matchLblRevisit || matchLblWishlist;
    let nonMatchStdStatuses = null;
    if (sStatus && matchStr && !anyStatusConstMatch) {
      nonMatchStdStatuses = new Set();
      for (let i = 0; i < STANDARD_STATUSES.length; i++) {
        if (!matchStr(STANDARD_STATUSES[i])) nonMatchStdStatuses.add(STANDARD_STATUSES[i]);
      }
      if (!nonMatchStdStatuses.size) nonMatchStdStatuses = null;
    }

    const matchUnplacedCity = Boolean(sCity && matchStr && matchStr('尚未定位'));
    const mayMatchCoord = Boolean(sCity && foldedTerm && COORD_QUERY_RE.test(foldedTerm));
    const mayMatchNumeric = Boolean(foldedTerm && NUMERIC_QUERY_RE.test(foldedTerm));

    let matchingStoryTitles = null;
    if (sCity && storiesByTitle && matchStr) {
      storiesByTitle.forEach((info, tKey) => {
        if (info && info.city && matchStr(String(info.city))) {
          if (!matchingStoryTitles) matchingStoryTitles = new Set();
          matchingStoryTitles.add(tKey);
        }
      });
    }

    let matchingTagKeys = null;
    let nonMatchKnownTagKeys = null;
    if (sMaterial && matchStr && tagMap) {
      nonMatchKnownTagKeys = new Set();
      for (const k in tagMap) {
        if (!own(tagMap, k)) continue;
        if (matchStr(tagMap[k]) || matchStr(k)) {
          if (!matchingTagKeys) matchingTagKeys = new Set();
          matchingTagKeys.add(k);
        } else {
          nonMatchKnownTagKeys.add(k);
        }
      }
      if (!nonMatchKnownTagKeys.size) nonMatchKnownTagKeys = null;
    }

    const matchBoolTrue = Boolean(matchStr && (matchStr('是') || matchStr('true')));
    const matchBoolFalse = Boolean(matchStr && (matchStr('否') || matchStr('false')));

    const searchableCols = fields(layerDef).filter(f => isFieldSearchable(f, readable));
    const plainKeys = [];
    const selectCols = [];
    const boolKeys = [];
    const relCols = [];
    for (let i = 0; i < searchableCols.length; i++) {
      const f = searchableCols[i];
      if (f.type === 'relation' || f.type === 'bidirectional_relation') {
        if (!canSearchRelation || canSearchRelation(f)) relCols.push(f);
      } else if (f.type === 'boolean') {
        if (matchBoolTrue || matchBoolFalse || multiLine) boolKeys.push(f.key);
      } else if ((f.type === 'select' || f.type === 'single_select' || f.type === 'multi_select') && Array.isArray(f.options)) {
        const allIds = new Set();
        let matchIds = null;
        const optMap = new Map();
        for (let j = 0; j < f.options.length; j++) {
          const oid = String(optionId(f.options[j]));
          const olbl = optionLabel(f.options[j]);
          allIds.add(oid);
          optMap.set(oid, olbl);
          if (matchStr && matchStr(olbl)) {
            if (!matchIds) matchIds = new Set();
            matchIds.add(oid);
          }
        }
        selectCols.push({ field: f, key: f.key, allIds, matchIds, optMap });
      } else {
        plainKeys.push(f.key);
      }
    }

    const canSearchPreserved = !readable || readable.has('_preservedRaw');
    const nonSearchableKeys = new Set((layerDef.fields || []).filter(f => !isFieldSearchable(f, readable)).map(f => f.key));

    function matchDynamicVal(val) {
      const t = typeof val;
      if (t === 'string') return matchStr(val);
      if (t === 'number') return (mayMatchNumeric || !Number.isFinite(val)) && matchStr(String(val));
      if (t === 'boolean') return val ? matchBoolTrue : matchBoolFalse;
      if (Array.isArray(val)) return matchStr(formatIndexedArray(val));
      return matchStr(JSON.stringify(val));
    }

    function matchSelectVal(sc, val) {
      if (typeof val === 'string') {
        if (sc.matchIds && sc.matchIds.has(val)) return true;
        return !sc.allIds.has(val) && matchStr(val);
      }
      if (typeof val === 'number') {
        const s = String(val);
        if (sc.matchIds && sc.matchIds.has(s)) return true;
        return !sc.allIds.has(s) && matchStr(s);
      }
      if (Array.isArray(val)) return matchStr(formatIndexedArray(val, sc.optMap));
      return matchDynamicVal(val);
    }

    function matchPreserved(preserved) {
      if (!preserved || typeof preserved !== 'object' || Array.isArray(preserved)) return false;
      for (const k in preserved) {
        if (!own(preserved, k) || nonSearchableKeys.has(k)) continue;
        const v = preserved[k];
        if (v == null || v === '') continue;
        if (matchStr(typeof v === 'string' ? v : String(v))) return true;
      }
      return false;
    }

    function rowStateInfo(row, v) {
      let lat, lon, rawSt;
      if (isRaw) {
        const p = v && v.f_point;
        lat = p ? p.lat : null;
        lon = p ? p.lon : null;
        rawSt = (v && v.f_status) || 'visited';
      } else {
        lat = row.lat;
        lon = row.lon;
        rawSt = row.status || 'visited';
      }
      const placed = typeof lat === 'number' && typeof lon === 'number' && !isNaN(lat) && !isNaN(lon);
      if (!placed) return { placed: false, stateCode: 0, isRevisit: false, rawSt, lat, lon };
      if (rawSt === 'visited' || rawSt === 'reviewed') return { placed: true, stateCode: 1, isRevisit: false, rawSt, lat, lon };
      if (rawSt === 'revisit') return { placed: true, stateCode: 1, isRevisit: true, rawSt, lat, lon };
      if (typeof rawSt === 'string') {
        const low = rawSt.toLowerCase();
        if (low === 'visited' || low === 'reviewed') return { placed: true, stateCode: 1, isRevisit: false, rawSt, lat, lon };
        if (low === 'revisit') return { placed: true, stateCode: 1, isRevisit: true, rawSt, lat, lon };
      }
      return { placed: true, stateCode: 2, isRevisit: false, rawSt, lat, lon };
    }

    function matchMultilineRow(row) {
      const v = row.values || {};
      const st = rowStateInfo(row, v);
      if (filterCode !== -1 && st.stateCode !== filterCode) return false;
      const parts = [];
      if (sTitle) {
        const title = isRaw ? (v.f_title ?? row.title ?? '') : (row.title || '');
        if (title) parts.push(title);
      }
      if (sMaterial) {
        const mat = isRaw ? (v.f_material ?? '') : (row.material || '');
        if (mat) {
          parts.push(mat);
          const tag = tagMap && (tagMap[mat] || tagMap[String(mat).trim().toLowerCase()]);
          if (tag && tag !== mat) parts.push(tag);
        }
      }
      if (sStatus) {
        const lbl = st.stateCode === 0 ? statusLabels.unplaced : (st.stateCode === 1 ? (st.isRevisit ? statusLabels.revisit : statusLabels.visited) : statusLabels.wishlist);
        parts.push(st.rawSt || '', lbl);
      }
      if (sCity) {
        let city = isRaw ? (v.f_city ?? '') : (row.city || '');
        if (!city && storiesByTitle) city = storiesByTitle.get(isRaw ? (v.f_title ?? '') : row.title)?.city || '';
        if (!city) city = st.placed ? (coordFn(st.lat) + '°N, ' + coordFn(st.lon) + '°E') : '尚未定位';
        if (city) parts.push(city);
      }
      if (sNote) {
        const note = isRaw ? v.f_note : row.note;
        if (note != null && note !== '') parts.push(String(note));
      }
      if (sYear) {
        const year = isRaw ? v.f_year : row.year;
        if (year != null && year !== '') parts.push(String(year));
      }
      if (sDate && v.f_date) parts.push(String(v.f_date));
      for (let i = 0; i < searchableCols.length; i++) {
        const f = searchableCols[i], val = v[f.key];
        if (val == null) continue;
        if (f.type === 'relation' || f.type === 'bidirectional_relation') {
          if (resolveRelation && (!canSearchRelation || canSearchRelation(f))) {
            const rel = resolveRelation(f, val);
            if (rel) parts.push(rel);
          }
        } else {
          const labels = selectCols.find(sc => sc.key === f.key)?.optMap;
          const formatted = Array.isArray(val) ? formatIndexedArray(val, labels) :
            (labels?.get(String(val)) ?? valueLabel(f, val));
          if (formatted) parts.push(formatted);
          if (typeof val === 'boolean') parts.push(String(val));
        }
      }
      if (canSearchPreserved && v._preservedRaw && typeof v._preservedRaw === 'object' && !Array.isArray(v._preservedRaw)) {
        for (const k in v._preservedRaw) {
          if (!own(v._preservedRaw, k) || nonSearchableKeys.has(k)) continue;
          const pv = v._preservedRaw[k];
          if (pv != null && pv !== '') parts.push(String(pv));
        }
      }
      return fold(parts.join('\n')).indexOf(foldedTerm) !== -1;
    }

    const plainLen = plainKeys.length;
    const selectLen = selectCols.length;
    const boolLen = boolKeys.length;
    const relLen = relCols.length;
    const useFastRawPath = Boolean(
      isRaw && matchStr && matchStr.combinedRe && filterCode === -1 && !anyStatusConstMatch &&
      !matchUnplacedCity && !mayMatchCoord && !matchingStoryTitles &&
      boolLen === 0 && relLen === 0
    );

    // Derived labels (including translated material tags) may not occur in raw text.
    const hints = useFastRawPath && !matchingTagKeys && options.summary;
    const queryMask = hints ? includeText(0, foldedTerm) : UNKNOWN_BATCH;

    // Keep the raw scanner independent of display formatting and filtering.
    // Resolve field keys once for the entire query, including later slices.
    const scanRaw = useFastRawPath ? prepareRawScan() : null;
    function prepareRawScan() {
      const combinedRe = matchStr.combinedRe;
      const verifyMatch = matchStr.verify;
      const k0 = plainLen > 0 ? plainKeys[0] : null;
      const k1 = plainLen > 1 ? plainKeys[1] : null;
      const k2 = plainLen > 2 ? plainKeys[2] : null;
      const sc0 = selectLen === 1 ? selectCols[0] : null;
      const sc0Key = sc0 ? sc0.key : null;
      const sc0MatchIds = sc0 ? sc0.matchIds : null;
      const sc0AllIds = sc0 ? sc0.allIds : null;
      return function scanRange(begin, end, outRows) {
        for (let i = begin; i < end; i++) {
          if (queryMask !== UNKNOWN_BATCH && (i === begin || i % SUMMARY_ROWS === 0) &&
              (hints[Math.floor(i / SUMMARY_ROWS)] & queryMask) !== queryMask) {
            i += SUMMARY_ROWS - 1 - (i % SUMMARY_ROWS);
            continue;
          }
          const row = list[i];
          const v = row.values;
          if (!v) continue;
          if (sTitle) {
            const t = v.f_title;
            if (t != null) {
              if (typeof t === 'string') {
                if (t && combinedRe.test(t) && verifyMatch(t)) { outRows.push(row); continue; }
              } else if (matchStr(String(t))) { outRows.push(row); continue; }
            }
          }
          if (k0 !== null) {
            const v0 = v[k0];
            if (v0 != null) {
              if (typeof v0 === 'string') {
                if (v0 && combinedRe.test(v0) && verifyMatch(v0)) { outRows.push(row); continue; }
              } else if (matchDynamicVal(v0)) { outRows.push(row); continue; }
            }
          }
          if (k1 !== null) {
            const v1 = v[k1];
            if (v1 != null) {
              if (typeof v1 === 'string') {
                if (v1 && combinedRe.test(v1) && verifyMatch(v1)) { outRows.push(row); continue; }
              } else if (matchDynamicVal(v1)) { outRows.push(row); continue; }
            }
          }
          if (k2 !== null) {
            const v2 = v[k2];
            if (v2 != null) {
              if (typeof v2 === 'string') {
                if (v2 && combinedRe.test(v2) && verifyMatch(v2)) { outRows.push(row); continue; }
              } else if (matchDynamicVal(v2)) { outRows.push(row); continue; }
            }
          }
          if (plainLen > 3) {
            let hitExtra = false;
            for (let k = 3; k < plainLen; k++) {
              const vx = v[plainKeys[k]];
              if (vx != null) {
                if (typeof vx === 'string') {
                  if (vx && combinedRe.test(vx) && verifyMatch(vx)) { hitExtra = true; break; }
                } else if (matchDynamicVal(vx)) { hitExtra = true; break; }
              }
            }
            if (hitExtra) { outRows.push(row); continue; }
          }
          if (sc0 !== null) {
            const sv = v[sc0Key];
            if (sv != null) {
              if (typeof sv === 'string') {
                if (sc0MatchIds && sc0MatchIds.has(sv)) { outRows.push(row); continue; }
                if (!sc0AllIds.has(sv) && sv && combinedRe.test(sv) && verifyMatch(sv)) { outRows.push(row); continue; }
              } else if (matchSelectVal(sc0, sv)) { outRows.push(row); continue; }
            }
          } else if (selectLen > 1) {
            let hitSel = false;
            for (let k = 0; k < selectLen; k++) {
              const sc = selectCols[k], sv = v[sc.key];
              if (sv != null && matchSelectVal(sc, sv)) { hitSel = true; break; }
            }
            if (hitSel) { outRows.push(row); continue; }
          }
          if (sNote) {
            const n = v.f_note;
            if (n != null && n !== '') {
              if (typeof n === 'string') {
                if (combinedRe.test(n) && verifyMatch(n)) { outRows.push(row); continue; }
              } else if (matchDynamicVal(n)) { outRows.push(row); continue; }
            }
          }
          if (sCity) {
            const c = v.f_city;
            if (c != null && c !== '') {
              if (typeof c === 'string') {
                if (combinedRe.test(c) && verifyMatch(c)) { outRows.push(row); continue; }
              } else if (matchDynamicVal(c)) { outRows.push(row); continue; }
            }
          }
          if (sMaterial) {
            const m = v.f_material;
            if (m != null && m !== '') {
              if (typeof m === 'string') {
                if (matchingTagKeys && matchingTagKeys.has(m)) { outRows.push(row); continue; }
                if (!(nonMatchKnownTagKeys && nonMatchKnownTagKeys.has(m))) {
                  if ((combinedRe.test(m) && verifyMatch(m)) || (matchingTagKeys && matchingTagKeys.has(m.trim().toLowerCase()))) { outRows.push(row); continue; }
                }
              } else if (matchDynamicVal(m)) { outRows.push(row); continue; }
            }
          }
          if (sStatus) {
            const st = v.f_status;
            if (st != null && st !== 'visited' && !(nonMatchStdStatuses && nonMatchStdStatuses.has(st)) && matchDynamicVal(st)) {
              outRows.push(row); continue;
            }
          }
          if (sYear) {
            const y = v.f_year;
            if (y != null && y !== '') {
              if (typeof y === 'number') {
                if (mayMatchNumeric || !Number.isFinite(y)) {
                  const ys = String(y);
                  if (combinedRe.test(ys) && verifyMatch(ys)) { outRows.push(row); continue; }
                }
              } else if (matchDynamicVal(y)) { outRows.push(row); continue; }
            }
          }
          if (sDate && v.f_date != null && v.f_date !== '' && matchDynamicVal(v.f_date)) { outRows.push(row); continue; }
          if (canSearchPreserved && v._preservedRaw && matchPreserved(v._preservedRaw)) { outRows.push(row); continue; }
        }
      };
    }

    let cursor = 0;
    return {
      total,
      get scanned() { return cursor; },
      get done() { return cursor >= total; },
      scanChunk(maxRows, outRows) {
        const begin = cursor;
        if (begin >= total) return { processed: 0, scanned: cursor, total, done: true };
        const end = maxRows === Infinity ? total : Math.min(total, begin + maxRows);
        cursor = end;
        if (invalidTerm) return { processed: end - begin, scanned: cursor, total, done: cursor >= total };

        if (!foldedTerm) {
          if (filterCode === -1) {
            for (let i = begin; i < end; i++) outRows.push(list[i]);
          } else {
            for (let i = begin; i < end; i++) {
              const row = list[i];
              if (rowStateInfo(row, row.values).stateCode === filterCode) outRows.push(row);
            }
          }
          return { processed: end - begin, scanned: cursor, total, done: cursor >= total };
        }

        if (multiLine) {
          for (let i = begin; i < end; i++) {
            if (matchMultilineRow(list[i])) outRows.push(list[i]);
          }
          return { processed: end - begin, scanned: cursor, total, done: cursor >= total };
        }

        if (scanRaw) {
          scanRaw(begin, end, outRows);
          return { processed: end - begin, scanned: cursor, total, done: cursor >= total };
        }

        // General zero-allocation path covering display rows, filters, select, boolean, relation, and constant-status/city queries
        for (let i = begin; i < end; i++) {
          const row = list[i];
          const v = row.values;
          let stInfo = null;
          if (filterCode !== -1) {
            stInfo = rowStateInfo(row, v);
            if (stInfo.stateCode !== filterCode) continue;
          }
          if (sTitle) {
            const title = isRaw ? (v && v.f_title != null ? v.f_title : row.title) : row.title;
            if (title != null && title !== '' && (typeof title === 'string' ? matchStr(title) : matchStr(String(title)))) {
              outRows.push(row); continue;
            }
          }
          let matched = false;
          if (v) {
            for (let k = 0; k < plainLen; k++) {
              const val = v[plainKeys[k]];
              if (val != null && (typeof val === 'string' ? matchStr(val) : matchDynamicVal(val))) { matched = true; break; }
            }
            if (matched) { outRows.push(row); continue; }
            for (let k = 0; k < selectLen; k++) {
              const sc = selectCols[k], val = v[sc.key];
              if (val != null && matchSelectVal(sc, val)) { matched = true; break; }
            }
            if (matched) { outRows.push(row); continue; }
            for (let k = 0; k < boolLen; k++) {
              const val = v[boolKeys[k]];
              if (val === true ? matchBoolTrue : (val === false ? matchBoolFalse : false)) { matched = true; break; }
            }
            if (matched) { outRows.push(row); continue; }
            if (relLen && resolveRelation) {
              for (let k = 0; k < relLen; k++) {
                const f = relCols[k], val = v[f.key];
                if (val == null) continue;
                const relStr = resolveRelation(f, val);
                if (relStr && matchStr(relStr)) { matched = true; break; }
              }
              if (matched) { outRows.push(row); continue; }
            }
          }
          if (sNote) {
            const note = isRaw ? (v && v.f_note) : row.note;
            if (note != null && note !== '' && (typeof note === 'string' ? matchStr(note) : matchStr(String(note)))) {
              outRows.push(row); continue;
            }
          }
          if (sMaterial) {
            const mat = isRaw ? (v && v.f_material) : row.material;
            if (mat != null && mat !== '') {
              const matStr = typeof mat === 'string' ? mat : String(mat);
              if (matchStr(matStr) || (matchingTagKeys && (matchingTagKeys.has(matStr) || matchingTagKeys.has(matStr.trim().toLowerCase())))) {
                outRows.push(row); continue;
              }
            }
          }
          if (sYear) {
            const year = isRaw ? (v && v.f_year) : row.year;
            if (year != null && year !== '' && matchStr(String(year))) { outRows.push(row); continue; }
          }
          if (sDate && v && v.f_date != null && v.f_date !== '' && matchDynamicVal(v.f_date)) {
            outRows.push(row); continue;
          }
          if (sCity) {
            const city = isRaw ? (v && v.f_city) : row.city;
            if (city) {
              if (matchStr(typeof city === 'string' ? city : String(city))) { outRows.push(row); continue; }
            } else {
              const tKey = (matchingStoryTitles || (storiesByTitle && (matchUnplacedCity || mayMatchCoord)))
                ? (isRaw ? (v && v.f_title) : row.title)
                : null;
              if (matchingStoryTitles && tKey && matchingStoryTitles.has(tKey)) { outRows.push(row); continue; }
              if ((matchUnplacedCity || mayMatchCoord) && !(storiesByTitle && tKey && storiesByTitle.get(tKey)?.city)) {
                if (!stInfo) stInfo = rowStateInfo(row, v);
                if (!stInfo.placed) {
                  if (matchUnplacedCity) { outRows.push(row); continue; }
                } else if (mayMatchCoord) {
                  if (matchStr(coordFn(stInfo.lat) + '°N, ' + coordFn(stInfo.lon) + '°E')) { outRows.push(row); continue; }
                }
              }
            }
          }
          if (sStatus) {
            if (anyStatusConstMatch) {
              if (!stInfo) stInfo = rowStateInfo(row, v);
              const hitConst =
                (stInfo.stateCode === 0 && matchLblUnplaced) ||
                (stInfo.stateCode === 1 && (stInfo.isRevisit ? matchLblRevisit : matchLblVisited)) ||
                (stInfo.stateCode === 2 && matchLblWishlist) ||
                (stInfo.rawSt === 'visited' && matchDefStatus) ||
                (stInfo.rawSt && stInfo.rawSt !== 'visited' && matchStr(stInfo.rawSt));
              if (hitConst) { outRows.push(row); continue; }
            } else {
              const rawSt = isRaw ? (v && v.f_status) : row.status;
              if (rawSt && rawSt !== 'visited' && matchStr(String(rawSt))) { outRows.push(row); continue; }
            }
          }
          if (canSearchPreserved && v && v._preservedRaw && matchPreserved(v._preservedRaw)) {
            outRows.push(row); continue;
          }
        }
        return { processed: end - begin, scanned: cursor, total, done: cursor >= total };
      }
    };
  }

  root.StarMapWorkspace = {nativeLayerPages, instantiate, instantiateLayers, optionId, optionLabel, valueLabel, foldSearchText: fold, createTermMatcher, createColdScanner, createTextSummary, isFieldVisible, isFieldSearchable, isBuiltinKeyVisible, isBuiltinKeySearchable, searchPolicySignature, LayerIndex, searchLayers, batchTargets, windowRange, Workspace, fields, layer, entry, display, name, builtin, writeDocument};
})(typeof window === 'object' ? window : globalThis);
