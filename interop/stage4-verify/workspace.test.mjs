import assert from 'node:assert/strict'
import test from 'node:test'
import '../map-host/starmap-workspace.js'
const {Workspace}=globalThis.StarMapWorkspace
const layer={layerId:'birds',name:{en:'Birds'},definitionRevision:1,
  spatialMapping:{mode:'direct_or_binding',primaryGeometryField:'f_point',allowUnplaced:true},
  fields:[{key:'species',label:{en:'Species'},type:'select',options:['owl','duck'],required:false}],
  views:[{id:'table'}],panels:[{id:'card'}]}
const entry={entryId:'bird1',layerId:'birds',values:{f_note:'old',species:'owl',seen:false,count:0,links:['b'],tag:null}}
const initial={version:1,layers:[layer],entries:[entry],state:{}}
function fixture(){
  let disk=structuredClone(initial),fail=false
  const store=async(scope,change)=>{
    if(!change)return structuredClone(disk)
    if(fail)throw Error('disk full')
    assert.equal(change.expected,disk.version)
    disk.state=structuredClone(change.state)
    for(const k of ['layers','entries'])for(const row of change[k]){
      const key=k==='layers'?'layerId':'entryId'
      disk[k]=disk[k].filter(a=>a[key]!==row[key])
      if(!row.deleted)disk[k].push(row)
    }
    return {version:++disk.version}
  }
  return { async open(){const ws=new Workspace('profile',store);await ws.open();return ws},
    fail(){fail=true}}
}
const delta=(n,entries=[],deletedEntryIds=[])=>({sinceRevision:n-1,libraryRevision:n,layers:[],entries,deletedEntryIds})
test('all fields survive restart including zero, false, null and cleared note. Tombstone persists until ack',async()=>{
  const f=fixture()
  let ws=await f.open()
  const record=ws.snapshot().entries[0]
  record.note=''
  await ws.save([], [record])
  ws=await f.open()
  assert.equal(ws.snapshot().entries[0].note,'')
  const sent=ws.pending()
  for (const key of ['species','seen','count','links','tag']) assert.deepEqual(sent.entries[0].values[key], entry.values[key])
  await ws.reconcile(delta(1,sent.entries))
  await ws.save([], [{entryId:'bird1',layerId:'birds',deleted:true}])
  ws=await f.open()
  assert.ok(ws.pending().entries[0].deleted)
  await ws.reconcile(delta(2,[],['bird1']))
  assert.equal(ws.pending().entries.length,0)
  assert.equal((await f.open()).snapshot().entries.length,0)
})
test('disjoint edits merge. overlapping edit and deletion retain both versions until resolved',async()=>{
  const f=fixture()
  let ws=await f.open()
  const patch=values=>({...entry,values:{...entry.values,...values}})
  await ws.save([], [patch({species:'duck'})])
  await ws.reconcile(delta(1,[patch({seen:true})]))
  assert.equal(ws.pending().entries[0].values.seen,true)
  await ws.reconcile(delta(2,[patch({species:'finch'})]))
  ws=await f.open()
  const pending=ws.pending()
  assert.equal(pending.entries.length,0)
  assert.equal(pending.conflicts[0].remote.values.species,'finch')
  assert.equal(pending.conflicts[0].local.values.species,'duck')
  await ws.reconcile(delta(3,[],['bird1']))
  await assert.rejects(ws.resolve('entries','bird1',true,pending.conflicts[0]))
  await ws.resolve('entries','bird1',true,ws.pending().conflicts[0])
  assert.deepEqual((await f.open()).snapshot().entries,[])
})
test('lost response and intervening local edit keep the newer pending version',async()=>{
  const f=fixture()
  let ws=await f.open()
  await ws.save([], [{...entry,note:'first'}])
  const sent=ws.pending()
  await ws.markSent(sent)
  await ws.save([], [{...entry,note:'second'}])
  ws=await f.open()
  await ws.reconcile(delta(1,sent.entries))
  assert.equal(ws.pending().entries[0].values.f_note,'second')
  f.fail()
  await assert.rejects(ws.reconcile(delta(2,ws.pending().entries)),/disk full/)
  assert.equal(ws.revision,1)
  assert.equal(ws.pending().entries.length,1)
})
test('an unmodified local starter does not override an existing custom definition on a new device',async()=>{
  const ws=await fixture().open()
  await ws.save([{layerId:'custom:private',displayName:'我的地图'}],[])
  await ws.reconcile({...delta(1),layers:[{...layer,layerId:'custom:private',definitionRevision:2}]})
  assert.equal(ws.pending().conflicts.length,0)
  assert.equal(ws.rows.layers.get('custom:private').fields[0].key,'species')
})
test('a note-only edit preserves coordinate metadata and absent fields',async()=>{
  const ws=await fixture().open()
  const point={lat:31.123456789,lon:121.012345678,precision:'exact',source:'manual'}
  await ws.reconcile(delta(1,[{...entry,values:{...entry.values,f_point:point}}]))
  const row=ws.snapshot().entries[0]
  row.note='  note  '
  await ws.save([], [row])
  assert.deepEqual(ws.pending().entries[0].values,{...entry.values,f_note:row.note,f_point:point})
})
test('exporting an original waits for permission and writes bounded, ordered chunks', async () => {
  const {writeDocument}=globalThis.StarMapWorkspace
  const raw=Uint8Array.from({length:512*1024+7},(_,i)=>i%251)
  const file={name:'photo.png',blob:new Blob([raw],{type:'image/png'})}
  const actions=[], parts=[]
  let position=0
  assert.equal(await writeDocument(file,async msg=>{
    actions.push(msg.action)
    if(msg.action==='open')return msg.size===raw.length&&msg.mime==='image/png'
    if(msg.action==='write'){
      assert.equal(msg.offset,position)
      assert(msg.bytes.length<=262144)
      const part=Buffer.from(msg.bytes,'base64')
      parts.push(part)
      position+=part.length
    }
    return true
  }),true)
  assert.deepEqual(actions,['open','write','write','write','finish'])
  assert.deepEqual(Buffer.concat(parts),Buffer.from(raw))
  const declined=[]
  assert.equal(await writeDocument(file,async msg=>{declined.push(msg.action);return false}),false)
  assert.deepEqual(declined,['open'])
  const failed=[]
  await assert.rejects(writeDocument(file,async msg=>{
    failed.push(msg.action)
    if(msg.action==='write')throw Error('disk full')
    return true
  }),/disk full/)
  assert.deepEqual(failed,['open','write','abort'])
})

const {instantiate, LayerIndex, batchTargets, windowRange, display, valueLabel} = globalThis.StarMapWorkspace

test('templates are isolated, versioned and survive pending sync and reopen', async () => {
  const f=fixture()
  const ws=await f.open()
  const defs=['blank','architecture','birding','cinema','travel'].map(templateKey=>
    instantiate({layerId:'layer_'+templateKey,displayName:templateKey},templateKey))
  assert.equal(new Set(defs.map(d=>JSON.stringify(d.fields))).size,5)
  assert(!defs[0].fields.some(c=>['f_year','f_material'].includes(c.key)))
  for(const def of defs){
    assert.equal(def.templateVersion,1)
    assert(def.spatialMapping.allowUnplaced)
    assert(def.fields.some(c=>c.key===def.spatialMapping.primaryGeometryField))
  }
  await ws.save(defs,[])
  const next=await f.open()
  assert.deepEqual(next.pending().layers,defs)
  const bird=instantiate({layerId:'another'},'birding')
  defs[2].fields.find(c=>c.key==='habitat').options[0].label='renamed'
  assert.equal(bird.fields.find(c=>c.key==='habitat').options[0].label,'湿地')
  assert.throws(()=>instantiate({layerId:'x'},'bogus'))
})

test('index uses display values, omits undeclared fields and refreshes after edits or removal',()=>{
  const def=instantiate({layerId:'bird'},'birding')
  def.fields.push({key:'checked',type:'boolean'}, {key:'private',type:'text',searchable:false})
  const a={entryId:'a', values:{habitat:'habitat_0',bird_count:0,checked:false,private:'hidden1',other:'hidden2'}}
  const b={entryId:'b', values:{habitat:'habitat_1',bird_count:4}}
  const idx=new LayerIndex(def,[a,b],r=>({state:r===b?'unplaced':'visited',text:'Ｐark'}))
  for(const q of ['湿地','0','否','FALSE'])assert.deepEqual(idx.query(q,'all'),[a])
  assert.deepEqual(idx.query('park','unplaced'),[b])
  assert.deepEqual(idx.query('hidden','all'),[])
  assert.deepEqual(idx.query('湿地','unplaced'),[])
  assert.equal(valueLabel({type:'select',options:['x']},'x'),'x')
  a.values.habitat='habitat_1'
  idx.update(a)
  assert.deepEqual(idx.query('湿地','all'),[])
  assert.deepEqual(idx.query('林地','all'),[a,b])
  idx.rows.splice(0,1);idx.update(a,true)
  assert.deepEqual(idx.query('林地','all'),[b])
  assert.equal(idx.counts.visited,0)
})

test('batch intersects explicit selection with current query and never writes hidden entries',async()=>{
  const f=fixture(),ws=await f.open()
  const source=['visible','hidden','skip'].map((entryId,i)=>({...entry,entryId,values:{...entry.values,f_status:i===2?'visited':'queued'}}))
  await ws.reconcile(delta(1,source))
  const [a,b,c]=source.map(display)
  assert.deepEqual(batchTargets([a,c],new Set()),[a])
  assert.deepEqual(batchTargets([],new Set(['hidden'])),[])
  assert.deepEqual(batchTargets([a],new Set(['hidden'])),[])
  const chosen=batchTargets([a,b,c],new Set(['visible','skip']))
  await ws.save([],chosen.map(r=>({...r,status:'visited'})))
  const next=await f.open()
  assert.deepEqual(next.pending().entries.map(r=>r.entryId),['visible'])
  assert.equal(next.rows.entries.get('hidden').values.f_status,'queued')
  await next.save([],[a])
  assert.deepEqual((await f.open()).pending().entries,[])
})

test('100k virtual rows keep first, middle and last records reachable with bounded windows',()=>{
  for(const stride of [60,68])for(const count of [0,1,10,10000,100000]){
    for(const pos of [0,1,Math.floor(count/2),Math.max(0,count-1),count+1]){
      const win=windowRange(count,pos*stride,820,stride)
      assert.equal(win.top+(win.end-win.start)*stride+win.bottom,count*stride)
      assert(win.end-win.start<=25)
      if(pos<count)assert(win.start<=pos && win.end>pos)
      if(pos>=count-1)assert.equal(win.end,count)
    }
  }
})

test('linked birding instances, panel choices and stable references survive schema sync',async()=>{
  const {instantiateLayers}=globalThis.StarMapWorkspace
  const [layer,catalog]=instantiateLayers({layerId:'sightings',displayName:'S'},'birding')
  const [other,second]=instantiateLayers({layerId:'other',displayName:'S'},'birding')
  assert.notEqual(catalog.layerId,second.layerId)
  assert.equal(layer.fields.find(f=>f.type==='relation').targetLayerId,catalog.layerId)
  assert.equal(catalog.reverseLink.sourceLayerId,layer.layerId)
  assert.equal(layer.views.find(v=>v.default).geometryField,layer.spatialMapping.primaryGeometryField)
  layer.panels[0].fieldKeys.splice(0,1)
  assert.equal(other.panels[0].fieldKeys[0],'species_ref')
  const a=await fixture().open(), b=await fixture().open()
  await a.save([layer,catalog],[
    {layerId:catalog.layerId,entryId:'sp1',values:{f_title:'朱鹮'}},
    {layerId:layer.layerId,entryId:'s1',values:{species_ref:'sp1'}},
    {layerId:layer.layerId,entryId:'s2',values:{species_ref:'sp1'}}
  ])
  await b.reconcile({...delta(1),...a.pending()})
  assert.deepEqual(b.rows.layers.get(layer.layerId).panels,layer.panels)
  assert.equal(b.rows.entries.get('s1').values.species_ref,'sp1')
  assert.equal(b.rows.entries.get('s2').values.species_ref,'sp1')
})

test('a filtered batch stays scoped across two workspaces and a concurrent edit',async()=>{
  const a=await fixture().open(), b=await fixture().open()
  const rows=['included','hidden','collision'].map(entryId=>({...entry,entryId,values:{...entry.values,f_status:'queued'}}))
  for (const ws of [a,b]) await ws.reconcile(delta(1,rows))
  const chosen=batchTargets(rows.map(display),new Set(['included','collision']))
  await a.save([],chosen.map(r=>({...r,status:'visited'})))
  await b.save([],[{...rows[1],values:{...rows[1].values,f_note:'separate'}},
    {...rows[2],values:{...rows[2].values,f_status:'wishlist'}}])
  const out=await b.reconcile(delta(2,a.pending().entries))
  assert.equal(b.rows.entries.get('included').values.f_status,'visited')
  assert.equal(b.rows.entries.get('hidden').values.f_status,'queued')
  assert.equal(b.rows.entries.get('hidden').values.f_note,'separate')
  assert.deepEqual(out.entries.map(r=>r.entryId),['hidden'])
  assert.deepEqual(out.conflicts.map(c=>c.key),['collision'])
  assert.equal(out.conflicts[0].local.values.f_status,'wishlist')
  assert.equal(out.conflicts[0].remote.values.f_status,'visited')
})

test('paged native workspace installs only complete snapshots, preserving old data on a broken read',async()=>{
  const first={version:8,state:{revision:7},layers:[layer],records:[['a','birds',null,1,{count:0}]],next:'a'}
  const second={version:8,records:[['b','birds','bird',3,{seen:false,note:'两行\n文字'}]],next:null}
  let response=second
  const session=new Workspace('profile',async(scope,change,cursor)=>{
    assert.equal(scope,'profile')
    assert.equal(change,undefined)
    if(!cursor.after)return first
    assert.deepEqual(cursor,{version:8,after:'a'})
    return response
  })
  await session.open(false)
  assert.equal(session.rows.entries.size,2)
  assert.equal(session.rows.entries.get('b').values.seen,false)
  assert.equal(session.rows.entries.get('b').entityId,'bird')
  assert.equal(session.revision,7)
  const saved=session.rows
  for(const invalid of [{version:9},{next:'x'},{records:first.records},{records:[] ,next:'a'},
      {records:[['c','absent',null,2,{}]]},{next:undefined}]){
    response={...second,...invalid}
    await assert.rejects(session.open(false))
    assert.equal(session.rows,saved)
    assert.equal(session.version,8)
  }
})

test('large search blocks stay accurate after edits, deletion, insertion and field filters',()=>{
  const def=instantiate({layerId:'l'},'architecture')
  const rows=Array.from({length:10000},(_,i)=>({entryId:'r'+i,values:{designer:i===9051?'Ginkgo':'House'}}))
  const describe=r=>({state:r.entryId==='r9051'?'unplaced':'visited',text:''})
  const idx=new LayerIndex(def,rows,describe)
  const item=rows[9051]
  assert.deepEqual(idx.query('ＧＩＮＫＧＯ','all'),[item])
  assert.deepEqual(idx.query('ginkgo','visited'),[])
  item.values.designer='North'
  idx.update(item)
  assert.deepEqual(idx.query('ginkgo','all'),[])
  assert.deepEqual(idx.query('NORTH','unplaced'),[item])
  rows.splice(9051,1);idx.update(item,true)
  assert.deepEqual(idx.query('north','all'),[])
  rows.unshift(item);idx.update(item)
  assert.deepEqual(idx.query('north','all'),[item])
  assert.equal(idx.query('house','all').length,9999)
})

test('prefix reuse rechecks membership, status and references after edit',()=>{
  const def=instantiate({layerId:'l'},'architecture')
  const rows=['北','北岸','南岸'].map((designer,i)=>({
    entryId:'r'+i,values:{designer},state:'visited'
  }))
  const idx=new LayerIndex(def,rows,r=>({state:r.state,text:''}))
  const ids=(s,filter='all')=>idx.query(s,filter).map(row=>row.entryId)
  assert.deepEqual(ids('北'),['r0','r1'])
  assert.deepEqual(ids('北岸'),['r1'])
  assert.deepEqual(ids('北岸','unplaced'),[])
  assert.deepEqual(ids('北岸公园'),[])
  rows[0].values.designer='北岸公园'
  rows[0].state='unplaced'
  idx.update(rows[0])
  assert.deepEqual(ids('北岸公园'),['r0'])
  assert.deepEqual(ids('北岸','unplaced'),['r0'])
  assert.deepEqual(ids('北岸'),['r0','r1'])
  rows[1]={...rows[1],values:{designer:'南岸'}}
  idx.update(rows[1])
  assert.deepEqual(ids('北'),['r0'])
  assert.deepEqual(ids('岸'),['r0','r1','r2'])
  assert.deepEqual(ids('北岸','visited'),[])
})

test('warming an unpublished layer in several pages matches a fresh index',()=>{
  const def=instantiate({layerId:'l'},'architecture')
  const describe=r=>({state:r.state,text:r.entryId})
  const rows=[]
  const warm=new LayerIndex(def,rows,describe)
  for(const size of [4096,1,932,2500]) {
    const start=rows.length
    for(let i=0;i<size;i++) rows.push({entryId:'item-'+rows.length,state:i%2?'visited':'unplaced',
      values:{designer:'设计师 '+i}})
    warm.appendRange(start)
  }
  warm.packSearchBlocks()
  const cold=new LayerIndex(def,rows,describe)
  assert.deepEqual(warm.counts,cold.counts)
  for(const [q,f] of [['设计师 ９３','all'],['item-4096','unplaced'],['设计师 0','visited'],['item-7528','all']]){
    assert.deepEqual(warm.query(q,f),cold.query(q,f))
  }
})

test('the same row can invalidate a packed search block on every edit',()=>{
  const def=instantiate({layerId:'l'},'architecture')
  const rows=Array.from({length:5000},(_,i)=>({entryId:'r'+i,values:{designer:'House'}}))
  const idx=new LayerIndex(def,rows,()=>({state:'visited',text:''}))
  const changed=rows[4200]
  for(const designer of ['东岸','西岸','南岸']){
    changed.values.designer=designer
    idx.update(changed)
    assert.deepEqual(idx.query(designer,'all'),[changed])
  }
  assert.deepEqual(idx.query('东岸','all'),[])
})

test('paged substring filtering agrees with exact Unicode search across short pages and edits',()=>{
  const rows=[], parts=['湿地🌾','ＡＢＣ','north edge','Voyage','π ⑽','Café','研究所']
  const idx=new LayerIndex({fields:[]},rows,r=>({state:r.state,text:r.name}))
  const fold=s=>s.normalize('NFKC').toLowerCase()
  const check=q=>{
    for (const filter of ['all','visited']) {
      const expected=rows.filter(r=>(filter==='all'||r.state===filter) && fold(r.name).includes(fold(q)))
      assert.deepEqual(idx.query(q,filter),expected)
    }
  }
  for(const size of [4095,2,129,1,121]) {
    const start=rows.length
    for(let i=start;i<start+size;i++) rows.push({entryId:'id'+i,state:i%3?'visited':'wishlist',
      name:parts[i%parts.length]+' '+i})
    idx.appendRange(start)
  }
  for(const q of ['边','Café','ＡＢＣ １','湿地🌾','地🌾 4','407','研究所 ４','(10)','123456789012345']) check(q)
  for(const i of [0,127,128,4095,4096,rows.length-1]) {
    const old=rows[i].name
    rows[i].name='🗺️ 图层 '+i
    rows[i].state='visited'
    idx.update(rows[i])
    check(old)
    check(rows[i].name)
  }
})

test('overlapping wide searches are refreshed after consecutive changes to one row',()=>{
  const def=instantiate({layerId:'l'},'architecture')
  const rows=Array.from({length:6000},(_,i)=>({entryId:'r'+i,values:{designer:'观鸟点 '+i}}))
  const idx=new LayerIndex(def,rows,()=>({state:'visited',text:''}))
  const all=idx.query('观','all')
  assert.equal(idx.query('观鸟','all').length,6000)
  assert.equal(idx.query('观','all'),all)
  rows[1].values.designer='观测点'
  idx.update(rows[1])
  assert.equal(idx.query('观鸟','all').length,5999)
  assert.equal(idx.query('观','all').length,6000)
  rows[1].values.designer='地点'
  idx.update(rows[1])
  assert.equal(idx.query('观','all').length,5999)
  assert.deepEqual(idx.query('地点','all'),[rows[1]])
})

test('Android pulls only the selected layer and labels from the already opened local revision', () => {
  const {nativeLayerPages}=globalThis.StarMapWorkspace
  const def={layerId:'a',fields:[{key:'f_title'},{key:'f_note'},{key:'hidden',hidden:true},
    {key:'ref',type:'relation',targetLayerId:'b'},{key:'flag',type:'boolean'},
    {key:'height',type:'integer'},{key:'color',type:'select',options:[{id:'r',label:'朱红'}]},
    {key:'style',type:'single_select',options:[{id:'s',label:{en:'Stone','zh-Hans':'石材'}}]}]}
  const values={f_title:'Ａ🗺:x\n',f_note:'鸟'.repeat(270000),ref:'b1',flag:false,height:0,color:'r',style:'s',hidden:'secret'}
  const rows=[{entryId:'a1',layerId:'a',revision:4,values},{entryId:'a2',layerId:'a',revision:1,values:{f_title:'木门'}}]
  const others=[{entryId:'b1',layerId:'b',values:{f_title:'雀鸟',private:'other'}},
    {entryId:'c1',layerId:'c',values:{f_title:'unrelated'}}]
  const source={scope:'local',version:8,dirty:{entries:{missing:{layerId:'a'}}},revision:3,
    rows:{layers:new Map([['a',def]]),entries:new Map([...rows,...others].map(r=>[r.entryId,r]))},
    storage(){assert.fail('a snapshot must not open SQLite again')}}
  const make=()=>nativeLayerPages(source,def,rows,{})
  const pages=make()
  assert.equal(pages.header.count,2)
  assert.deepEqual(pages.header.state,{dirty:source.dirty,revision:3})
  const first=pages.next(0)
  assert.equal(first.slice(0,2),'0r')
  let offset=2
  const read=()=>{
    const end=first.indexOf(':',offset),size=Number(first.slice(offset,end))
    offset=end+1+size
    return first.slice(end+1,offset)
  }
  assert.deepEqual(Array.from({length:5},read),['a1','','4',values.f_title,'unplaced'])
  const text=read()
  assert.match(text,/a🗺:x/)
  assert.match(text,/雀鸟\n否\nfalse\n0\n朱红\n石材/)
  assert(!text.includes('secret'))
  assert.deepEqual(JSON.parse(read()),values)
  assert.equal(first.length,offset)
  const last=pages.next(1)
  assert(last.startsWith('1r') && last.endsWith('l1:b2:b12:雀鸟'))
  assert(!last.includes('other') && !last.includes('unrelated'))
  assert.throws(()=>pages.next(2))
  assert.throws(()=>make().next(1))
  const stale=make()
  source.version++
  assert.throws(()=>stale.next(0))
  source.scope='account'
  assert.throws(make)
})

test('N1/N13: offline local workspace supports 200+ layers and enforces layer-isolated vs cross-layer authorized search', async () => {
  const { searchLayers } = globalThis.StarMapWorkspace
  const backing = { version: 1, layers: new Map(), entries: new Map(), state: {} }
  const native = async (_scope, change) => {
    if (!change) {
      return {
        version: backing.version,
        layers: [...backing.layers.values()],
        entries: [...backing.entries.values()],
        state: backing.state,
      }
    }
    assert.equal(change.expected, backing.version)
    backing.version++
    for (const l of change.layers) backing.layers.set(l.layerId, l)
    for (const e of change.entries) {
      if (e.deleted) backing.entries.delete(e.entryId)
      else backing.entries.set(e.entryId, e)
    }
    backing.state = change.state
    return { version: backing.version }
  }

  const ws = new Workspace('local', native)
  await ws.open()
  const localLayers = Array.from({ length: 200 }, (_, i) =>
    instantiate({ layerId: `local-${i + 1}`, displayName: `本地图层 ${i + 1}` }, i % 2 === 0 ? 'architecture' : 'blank')
  )
  await ws.save(localLayers, [{ entryId: 'e-200', layerId: 'local-200', title: '第两百层记录', status: 'visited' }])
  const reopened = new Workspace('local', native)
  const snap = await reopened.open()
  assert.equal(snap.layers.length, 200)
  assert.equal(snap.entries.length, 1)
  assert.equal(snap.entries[0].layerId, 'local-200')

  // N13: current-layer default search vs explicit cross-layer authorized search & searchable:false exclusion
  const archDef = instantiate({ layerId: 'arch', displayName: '电影建筑' }, 'architecture')
  archDef.fields.push(
    { key: 'secret_code', label: { 'zh-Hans': '内部编号' }, type: 'text', searchable: false },
    { key: 'hidden_tag', label: { 'zh-Hans': '隐藏标记' }, type: 'text', hidden: true }
  )
  const filmDef = instantiate({ layerId: 'film', displayName: '观影笔记' }, 'cinema')
  const privateDef = instantiate({ layerId: 'unauthorized', displayName: '无权图层' }, 'blank')

  const archRows = [{ entryId: 'a1', layerId: 'arch', values: { f_title: '河湾图书馆', designer: '安藤', secret_code: 'NO_SEARCH_XYZ', hidden_tag: 'HIDDEN_ABC' } }]
  const filmRows = [{ entryId: 'f1', layerId: 'film', values: { f_title: '河湾图书馆取景', production: '东京物语' } }]
  const privRows = [{ entryId: 'p1', layerId: 'unauthorized', values: { f_title: '河湾图书馆私密' } }]

  const describe = r => ({ state: 'visited', text: r.values.f_title || '' })
  const indexes = new Map([
    ['arch', new LayerIndex(archDef, archRows, describe)],
    ['film', new LayerIndex(filmDef, filmRows, describe)],
    ['unauthorized', new LayerIndex(privateDef, privRows, describe)],
  ])

  // Default current-layer search only sees 'arch'
  const currentHits = searchLayers(indexes, { currentLayerId: 'arch', query: '河湾图书馆' })
  assert.deepEqual(currentHits.map(h => h.layerId), ['arch'])
  assert.deepEqual(searchLayers(indexes, { currentLayerId: 'arch', query: '东京物语' }), [])

  // Non-searchable & hidden fields cannot be matched or inferred
  assert.deepEqual(searchLayers(indexes, { currentLayerId: 'arch', query: 'NO_SEARCH_XYZ' }), [])
  assert.deepEqual(searchLayers(indexes, { currentLayerId: 'arch', query: 'HIDDEN_ABC' }), [])

  // Explicit cross-layer search ("我的资料") returns authorized layers with attribution and excludes unauthorized layer
  const crossHits = searchLayers(indexes, {
    scope: 'my_library',
    query: '河湾图书馆',
    authorizedLayerIds: ['arch', 'film'],
  })
  assert.deepEqual(crossHits.map(h => `${h.layerId}:${h.row.entryId}`), ['arch:a1', 'film:f1'])
})
