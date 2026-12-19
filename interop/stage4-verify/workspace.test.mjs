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
