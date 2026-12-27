import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking } from './map-host-test-harness.mjs'

function percentile(values, p) {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

test('empty Ctrl+K avoids full-library index build and scan while keeping empty-query API contract', async () => {
  const host = await bootMapHost()
  const { app, workspace, document, window: win } = host
  const WS = win.StarMapWorkspace

  const layers = []
  const entries = []
  for (let l = 0; l < 4; l++) {
    const def = WS.instantiate({ layerId: `layer_${l}`, displayName: `图层 ${l}` }, 'architecture')
    layers.push(def)
    for (let i = 0; i < 40; i++) {
      entries.push({
        entryId: `e_${l}_${i}`,
        layerId: `layer_${l}`,
        values: {
          f_title: `地标 ${l}-${i}`,
          f_city: i % 2 === 0 ? '上海' : '京都',
          f_status: 'visited',
          f_point: { lat: 31.2 + l * 0.1, lon: 121.4 + i * 0.01, precision: 'exact' },
          designer: `设计师 ${i}`,
        },
      })
    }
  }
  await workspace.save(layers, entries)
  app.applyWorkspace()
  app.setActiveLayer('layer_0')

  const origLayerIndex = WS.LayerIndex
  let constructedLayers = []
  WS.LayerIndex = class TrackedLayerIndex extends origLayerIndex {
    constructor(def, rows, describe, label, options) {
      constructedLayers.push(def?.layerId || '')
      super(def, rows, describe, label, options)
    }
  }
  try {
    app.openCommandPalette('')
    assert.equal(constructedLayers.length, 0, 'opening Ctrl+K with empty query must not build any LayerIndex')
    assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
    assert.ok(document.querySelector('#cmd-results [data-cmd-empty-query="1"]'), 'empty query hint must render')
    assert.ok(document.querySelectorAll('#cmd-results button[data-cmd-act]').length >= 4, 'quick actions must render')

    // Empty-query programmatic API still returns all authorized rows without building indexes
    const emptyApi = app.searchScopedRecords('', 'my_library')
    assert.equal(emptyApi.hits.length, 160)
    assert.equal(constructedLayers.length, 0, 'empty-query searchScopedRecords must avoid building cold indexes')
  } finally {
    WS.LayerIndex = origLayerIndex
  }
})

test('24 and 137 matches: matched fields, View All entry, real DOM click pagination, quick actions, and exact jump', async () => {
  const host = await bootMapHost()
  const { app, workspace, document } = host

  const layerA = {
    layerId: 'custom:cinema-a',
    displayName: '华语片场',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '地点名' }, type: 'text', required: true, searchable: true },
      { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', searchable: true },
      { key: 'aliases', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      { key: 'f_city', label: { 'zh-Hans': '城市' }, type: 'text', searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', searchable: true },
    ],
  }
  const layerB = {
    layerId: 'custom:cinema-b',
    displayName: '海外取景',
    fields: structuredClone(layerA.fields),
  }

  const entries = []
  // 24 records sharing film "星河影记" across both layers (12 + 12)
  for (let i = 0; i < 24; i++) {
    const lid = i < 12 ? layerA.layerId : layerB.layerId
    entries.push({
      entryId: `film24_${i}`,
      layerId: lid,
      values: {
        f_title: `取景地 ${String(i + 1).padStart(2, '0')}`,
        film: '星河影记',
        f_city: i < 12 ? '香港' : '东京',
        f_status: i % 2 === 0 ? 'visited' : 'queued',
        f_point: { lat: 22.28 + i * 0.01, lon: 114.15 + i * 0.01, precision: 'exact' },
        f_note: `镜头备注 ${i + 1}`,
      },
    })
  }
  // 137 records sharing film "漫长海岸线" across both layers (70 + 67)
  for (let i = 0; i < 137; i++) {
    const lid = i < 70 ? layerA.layerId : layerB.layerId
    entries.push({
      entryId: `film137_${i}`,
      layerId: lid,
      values: {
        f_title: `海岸取景 ${String(i + 1).padStart(3, '0')}`,
        film: '漫长海岸线',
        f_city: i < 70 ? '青岛' : '镰仓',
        f_status: 'visited',
        f_point: { lat: 36.06 + (i % 50) * 0.002, lon: 120.38 + (i % 50) * 0.002, precision: 'exact' },
        f_note: `场记 ${i + 1}`,
      },
    })
  }

  await workspace.save([layerA, layerB], entries)
  app.applyWorkspace()
  app.setActiveLayer(layerA.layerId)

  // --- Case 1: 24 matches ---
  app.openCommandPalette('')
  const shortcut = document.querySelector('#cmd-results button[data-cmd-act="new_record"]')
  assert.ok(shortcut)
  app.openCommandPalette('星河影记')
  assert.equal(document.querySelector('#cmd-results button[data-cmd-act="new_record"]'), shortcut)
  assert.equal(document.querySelector('#cmd-results [data-cmd-empty-query]'), null)
  app.setActiveLayer(layerB.layerId)
  app.openCommandPalette('星河影记')
  const layerBadge = () => document.querySelector('#cmd-results [data-cmd-act="layer_settings"] .cmd-badge').textContent
  assert.equal(layerBadge(), layerB.displayName)
  app.setActiveLayer(layerA.layerId)
  app.setLocale('en')
  app.openCommandPalette('')
  assert.match(document.querySelector('#cmd-results [data-cmd-act="new_record"]').textContent, /New Place Record/)
  app.setLocale('zh-Hans')
  app.openCommandPalette('星河影记')
  assert.equal(layerBadge(), layerA.displayName)
  const previewRows = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
  assert.equal(previewRows.length, 10, 'preview must display first 10 hits')
  assert.equal(document.getElementById('cmd-results').dataset.cmdTotal, '24')
  assert.equal(document.getElementById('cmd-results').dataset.cmdExpanded, '0')

  // Verify layer badge, title, location, and matched field appear on each rendered row
  assert.equal(previewRows[0].getAttribute('data-matched-field-key'), 'film')
  assert.equal(previewRows[0].getAttribute('data-matched-field-label'), '片名')
  assert.match(previewRows[0].textContent, /取景地 01/)
  assert.match(previewRows[0].textContent, /华语片场/)
  assert.match(previewRows[0].textContent, /片名/)
  assert.match(previewRows[0].textContent, /星河影记/)

  // Verify View All entry exists and opens page 1/2 via real DOM click
  const viewAllBtn = document.querySelector('#cmd-results button[data-cmd-view-all]')
  assert.ok(viewAllBtn, 'View All button must be visible when hits > 10')
  viewAllBtn.click()
  assert.equal(document.querySelector('#cmd-results [data-cmd-act]'), null)
  assert.equal(document.getElementById('cmd-results').dataset.cmdExpanded, '1')
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '1')
  assert.equal(document.getElementById('cmd-results').dataset.cmdTotalPages, '2')
  const page1Ids = Array.from(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]'), b => b.getAttribute('data-cmd-jump-entry'))
  assert.equal(page1Ids.length, 20)

  // Click Next Page via real DOM click -> must advance to Page 2 (4 remaining records)
  const nextBtn24 = document.querySelector('#cmd-results button[data-cmd-page-next]')
  assert.ok(nextBtn24 && !nextBtn24.disabled)
  nextBtn24.click()
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '2')
  const page2Btns = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
  assert.equal(page2Btns.length, 4)
  assert.equal(document.querySelector('#cmd-results button[data-cmd-page-next]').disabled, true)

  const all24Ids = [...page1Ids, ...Array.from(page2Btns, b => b.getAttribute('data-cmd-jump-entry'))]
  assert.equal(new Set(all24Ids).size, 24)
  assert.equal(all24Ids[23], 'film24_23')

  // Jump to the 24th hit (on layerB) via real DOM click
  page2Btns[3].click()
  assert.equal(document.getElementById('modal-cmd').classList.contains('open'), false)
  assert.equal(app.getActiveLayer().layerId, layerB.layerId)
  assert.equal(app.getSelectedEntryId(), 'film24_23')
  assert.match(document.getElementById('detail-title').textContent, /取景地 24/)

  // --- Case 2: 137 matches (7 pages) — click Next repeatedly without snapping back to Page 1 ---
  app.openCommandPalette('漫长海岸线')
  assert.equal(document.getElementById('cmd-results').dataset.cmdTotal, '137')
  document.querySelector('#cmd-results button[data-cmd-view-all]').click()

  const collected137 = []
  for (let expectedPage = 1; expectedPage <= 7; expectedPage++) {
    const hostEl = document.getElementById('cmd-results')
    assert.equal(hostEl.dataset.cmdPage, String(expectedPage), `must stay on page ${expectedPage}`)
    assert.equal(hostEl.dataset.cmdTotalPages, '7')
    const btns = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
    const expectedCount = expectedPage < 7 ? 20 : 17
    assert.equal(btns.length, expectedCount)
    for (const b of btns) collected137.push(b.getAttribute('data-cmd-jump-entry'))
    const nextBtn = document.querySelector('#cmd-results button[data-cmd-page-next]')
    if (expectedPage < 7) {
      assert.equal(nextBtn.disabled, false)
      nextBtn.click()
    } else {
      assert.equal(nextBtn.disabled, true)
    }
  }
  assert.equal(collected137.length, 137)
  assert.equal(new Set(collected137).size, 137, 'all 137 records must be uniquely reachable across pages')
  assert.equal(collected137[0], 'film137_0')
  assert.equal(collected137[136], 'film137_136')

  // Prev, First, Last, and Collapse buttons all work via real DOM clicks
  document.querySelector('#cmd-results button[data-cmd-page-prev]').click()
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '6')
  document.querySelector('#cmd-results button[data-cmd-page-first]').click()
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '1')
  document.querySelector('#cmd-results button[data-cmd-page-last]').click()
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '7')
  document.querySelector('#cmd-results button[data-cmd-collapse-all]').click()
  assert.equal(document.getElementById('cmd-results').dataset.cmdExpanded, '0')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 10)

  // Quick action button inside preview must still trigger cleanly
  const themeBefore = document.body.classList.contains('theme-light') ? 'light' : 'dark'
  document.querySelector('#cmd-results button[data-cmd-act="toggle_theme"]').click()
  const themeAfter = document.body.classList.contains('theme-light') ? 'light' : 'dark'
  assert.notEqual(themeAfter, themeBefore, 'quick action button must work without being intercepted')
})

test('preserves Chinese, English, NFKC, aliases, and same-name different-place disambiguation across all 3 scopes', async () => {
  const host = await bootMapHost()
  const { app, workspace, document } = host

  const layer = {
    layerId: 'custom:places',
    displayName: '城市探索',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'aliases', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      { key: 'designer', label: { 'zh-Hans': '建筑师' }, type: 'text', searchable: true },
      { key: 'f_material', label: { 'zh-Hans': '标签' }, type: 'text', searchable: true },
      { key: 'f_city', label: { 'zh-Hans': '城市' }, type: 'text', searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', searchable: true },
    ],
  }
  const otherLayer = {
    layerId: 'custom:roasteries',
    displayName: '咖啡图谱',
    fields: structuredClone(layer.fields),
  }

  await workspace.save([layer, otherLayer], [
    {
      entryId: 'same_sh',
      layerId: layer.layerId,
      values: {
        f_title: '星巴克甄选工坊',
        aliases: ['Reserve Roastery Shanghai', '南京西路烘焙工坊'],
        designer: 'Kengo Kuma',
        f_material: 'concrete',
        f_city: '上海',
        f_status: 'visited',
        f_point: { lat: 31.2304, lon: 121.4601, precision: 'exact' },
        f_note: '铜制烘焙桶与清水混凝土墙面',
      },
    },
    {
      entryId: 'same_tyo',
      layerId: otherLayer.layerId,
      values: {
        f_title: '星巴克甄选工坊',
        aliases: ['Reserve Roastery Tokyo', '中目黑工坊'],
        designer: '隈研吾',
        f_material: 'timber',
        f_city: '东京',
        f_status: 'queued',
        f_point: { lat: 35.6493, lon: 139.6927, precision: 'exact' },
        f_note: '目黑川樱花露台',
      },
    },
    {
      entryId: 'same_coord_only',
      layerId: layer.layerId,
      values: {
        f_title: '人民公园',
        aliases: 'Central People Park',
        designer: 'Civic Studio',
        f_city: '',
        f_status: 'queued',
        f_point: { lat: 30.6586, lon: 104.0647, precision: 'exact' },
        f_note: '鹤鸣茶社喝茶',
      },
    },
    {
      entryId: 'same_coord_only_2',
      layerId: layer.layerId,
      values: {
        f_title: '人民公园',
        aliases: 'Harbor Park',
        designer: 'North Studio',
        f_city: '',
        f_status: 'visited',
        f_point: { lat: 31.2323, lon: 121.4712, precision: 'exact' },
        f_note: '清晨散步',
      },
    },
  ])
  app.applyWorkspace()
  app.setActiveLayer(layer.layerId)

  // Same-name different-place across layers: both preserved with distinct cities & layers
  const sameHits = app.searchScopedRecords('星巴克甄选工坊', 'my_library').hits
  assert.equal(sameHits.length, 2)
  assert.deepEqual(Array.from(sameHits, h => `${h.layerId}:${h.entryId}:${h.locationLabel}`), [
    'custom:places:same_sh:上海',
    'custom:roasteries:same_tyo:东京',
  ])
  assert.equal(sameHits[0].matchedField, 'f_title')

  // Same-name different-place without city: disambiguated by coordinates
  const parkHits = app.searchScopedRecords('人民公园', 'current_layer').hits
  assert.equal(parkHits.length, 2)
  assert.notEqual(parkHits[0].locationLabel, parkHits[1].locationLabel)

  // English + NFKC fullwidth + array alias attribution
  const aliasHits = app.searchScopedRecords('ＲＯＡＳＴＥＲＹ ＴＯＫＹＯ', 'my_library').hits
  assert.equal(aliasHits.length, 1)
  assert.equal(aliasHits[0].entryId, 'same_tyo')
  assert.equal(aliasHits[0].matchedField, 'aliases')
  assert.equal(aliasHits[0].matchedFieldLabel, '别名')

  // Single-char CJK query ("茶") attributes note field
  const cjk1Hits = app.searchScopedRecords('茶', 'current_layer').hits
  assert.equal(cjk1Hits.length, 1)
  assert.equal(cjk1Hits[0].entryId, 'same_coord_only')
  assert.equal(cjk1Hits[0].matchedField, 'f_note')

  // Material tag alias (English code -> localized tag label)
  const matHits = app.searchScopedRecords('concrete', 'current_layer').hits
  assert.equal(matHits.length, 1)
  assert.equal(matHits[0].matchedField, 'f_material')

  // Left rail #place-list displays layer + matched field across all 3 scopes
  app.setFilter('visited')
  const searchInput = document.getElementById('search-input')
  const scopeSelect = document.getElementById('search-scope')

  scopeSelect.value = 'current_view'
  scopeSelect.dispatchEvent({ type: 'change', bubbles: true })
  searchInput.value = '人民公园'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 1, 'current_view filters out queued')

  scopeSelect.value = 'current_layer'
  scopeSelect.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 2, 'current_layer ignores view filter')

  scopeSelect.value = 'my_library'
  scopeSelect.dispatchEvent({ type: 'change', bubbles: true })
  searchInput.value = 'Reserve Roastery'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  const railRows = document.querySelectorAll('#place-list .place-mini')
  assert.equal(railRows.length, 2, 'my_library rail shows cross-layer hits')
  assert.equal(railRows[0].getAttribute('data-matched-field-key'), 'aliases')
  assert.equal(railRows[1].getAttribute('data-layer-id'), otherLayer.layerId)
})

test('incremental writes, relation updates, sync reconcile, live field hide, revocation, and stale async request cancellation leave zero old or unauthorized results', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking, profileScope: 'acct-search-1' })
  const { app, workspace, document, window: win } = host
  const WS = win.StarMapWorkspace

  const [obsLayer, spLayer] = WS.instantiateLayers({ layerId: 'custom:obs', displayName: '观鸟观测' }, 'birding')
  obsLayer.fields.push({ key: 'secret_note', label: { 'zh-Hans': '内部备注' }, type: 'text', searchable: true })
  const revokableLayer = WS.instantiate({ layerId: 'shared:revokable', displayName: '待撤权共享图' }, 'architecture')

  await workspace.save([obsLayer, spLayer, revokableLayer], [
    { entryId: 'sp1', layerId: spLayer.layerId, values: { f_title: '黑脸琵鹭', f_status: 'visited' } },
    { entryId: 'o1', layerId: obsLayer.layerId, values: { f_title: '米埔观测一', species_ref: 'sp1', secret_note: '线索甲', f_status: 'visited', f_point: { lat: 22.49, lon: 114.03, precision: 'exact' } } },
    { entryId: 'rev1', layerId: revokableLayer.layerId, values: { f_title: '共享机密建筑', designer: '机密建筑师Z', f_status: 'visited', f_point: { lat: 22.28, lon: 114.15, precision: 'exact' } } },
  ])
  app.applyWorkspace()
  app.setActiveLayer(obsLayer.layerId)

  // Warm all layers
  assert.equal(app.searchScopedRecords('黑脸琵鹭', 'current_layer').hits.length, 1)
  assert.equal(app.searchScopedRecords('黑脸琵鹭', 'current_layer').hits[0].matchedField, 'species_ref')
  assert.equal(app.searchScopedRecords('机密建筑师Z', 'my_library').hits.length, 1)

  // Incremental edit on relation target updates dependent layer search after workspace save + apply
  const wsSp = workspace.rows.entries.get('sp1')
  wsSp.values.f_title = '黑脸琵鹭修订名'
  await workspace.save([], [wsSp])
  app.applyWorkspace()
  assert.equal(app.searchScopedRecords('黑脸琵鹭修订名', 'current_layer').hits.length, 1)
  assert.equal(app.searchScopedRecords('黑脸琵鹭修订名', 'current_layer').hits[0].matchedField, 'species_ref')

  // Acknowledge initial local writes with sync server, then apply remote sync update & insert
  const pendingInitial = workspace.pending()
  await workspace.markSent(pendingInitial)
  await workspace.reconcile({
    sinceRevision: workspace.revision,
    libraryRevision: workspace.revision + 1,
    layers: pendingInitial.layers,
    entries: pendingInitial.entries,
    deletedEntryIds: [],
  })

  // Sync reconcile: add remote entry, update o1 -> applyWorkspace rebuilds cleanly
  const baseRev = workspace.revision
  await workspace.reconcile({
    sinceRevision: baseRev,
    libraryRevision: baseRev + 1,
    layers: [],
    entries: [
      { entryId: 'o1', layerId: obsLayer.layerId, values: { f_title: '米埔观测一', species_ref: 'sp1', secret_note: '同步后线索乙', f_status: 'visited', f_point: { lat: 22.49, lon: 114.03, precision: 'exact' } } },
      { entryId: 'o2', layerId: obsLayer.layerId, values: { f_title: '同步新增观测点', species_ref: 'sp1', secret_note: '远端新增关键词', f_status: 'visited', f_point: { lat: 22.50, lon: 114.04, precision: 'exact' } } },
    ],
    deletedEntryIds: [],
  })
  app.applyWorkspace()
  assert.equal(app.searchScopedRecords('线索甲', 'my_library').hits.length, 0, 'old pre-sync value must disappear')
  assert.equal(app.searchScopedRecords('同步后线索乙', 'my_library').hits.length, 1)
  assert.equal(app.searchScopedRecords('远端新增关键词', 'my_library').hits.length, 1)

  // Remote delete via reconcile removes entry completely
  await workspace.reconcile({
    sinceRevision: workspace.revision,
    libraryRevision: workspace.revision + 1,
    layers: [],
    entries: [],
    deletedEntryIds: ['o2'],
  })
  app.applyWorkspace()
  assert.equal(app.searchScopedRecords('远端新增关键词', 'my_library').hits.length, 0)

  // Direct in-memory field hide while Command Palette is open immediately drops hits on interaction
  app.openCommandPalette('同步后线索乙')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 1)
  app.getActiveLayer().fields.find(f => f.key === 'secret_note').hidden = true
  app.setCommandPaletteViewAll(false)
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0, 'hidden field must immediately vanish from open Command Palette')
  assert.equal(app.searchScopedRecords('同步后线索乙', 'my_library').hits.length, 0)

  // Stale async cold-search cancellation + revocation + account switch
  const bigLayers = [revokableLayer]
  const bigEntries = []
  for (let l = 0; l < 6; l++) {
    const d = WS.instantiate({ layerId: `cold_${l}`, displayName: `冷图层 ${l}` }, 'architecture')
    bigLayers.push(d)
    for (let i = 0; i < 4000; i++) {
      bigEntries.push({
        entryId: `c_${l}_${i}`,
        layerId: `cold_${l}`,
        values: {
          f_title: i === 3999 ? `远端目标B_${l}` : `冷记录 ${l}-${i}`,
          designer: i % 500 === 0 ? '旧查询关键词A' : '普通设计师',
          f_status: 'visited',
          f_point: { lat: 31.2, lon: 121.4, precision: 'exact' },
        },
      })
    }
  }
  await workspace.save(bigLayers, bigEntries)
  app.applyWorkspace()
  app.setActiveLayer('cold_0')

  // Fire cold query A, then immediately supersede with query B before A finishes
  app.openCommandPalette('旧查询关键词A')
  app.openCommandPalette('远端目标B_5')
  const settledB = await app.whenCommandSearchIdle()
  assert.equal(settledB.query, '远端目标B_5')
  assert.equal(settledB.totalHits, 1)
  const domTextB = document.getElementById('cmd-results').textContent
  assert.equal(domTextB.includes('旧查询关键词A'), false, 'cancelled older request must never paint into DOM')
  assert.match(domTextB, /远端目标B_5/)

  // Force cold state via direct field flip, start search targeting revokable layer, then immediately revoke
  app.applyWorkspace()
  app.openCommandPalette('机密建筑师Z')
  app.revokeLayerAccess('shared:revokable')
  await app.whenCommandSearchIdle()
  assert.equal(app.searchScopedRecords('机密建筑师Z', 'my_library').hits.length, 0)
  assert.equal(document.getElementById('cmd-results').textContent.includes('共享机密建筑'), false, 'revoked layer must never appear after revocation')

  // Switch account during an open search -> zero cross-account residue
  app.openCommandPalette('远端目标B_5')
  await app.switchAccount('acct-search-2')
  await app.whenCommandSearchIdle()
  assert.equal(app.searchScopedRecords('远端目标B_5', 'my_library').hits.length, 0)
  assert.equal(document.getElementById('cmd-results').innerHTML, '')
})

test('100,000-record scale: cold first-batch, warm P95 <= 100ms, full results, View All pagination, and incremental edits', async (t) => {
  const host = await bootMapHost()
  const { app, workspace, document, window: win } = host
  const WS = win.StarMapWorkspace

  const layers = []
  const entries = []
  const LAYER_COUNT = 10
  const PER_LAYER = 10000 // 100,000 total records
  for (let l = 0; l < LAYER_COUNT; l++) {
    const def = WS.instantiate({ layerId: `scale_${l}`, displayName: `大图层 ${l}` }, 'architecture')
    def.fields.push({ key: 'aliases', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true })
    layers.push(def)
    for (let i = 0; i < PER_LAYER; i++) {
      const g = l * PER_LAYER + i
      entries.push({
        entryId: `s_${g}`,
        layerId: `scale_${l}`,
        values: {
          f_title: g % 4000 === 0 ? '中环半山扶梯' : `星图建筑地标 ${g}`,
          f_city: g % 2 === 0 ? '上海' : '东京',
          f_material: g % 3 === 0 ? 'concrete' : 'timber',
          f_year: 1950 + (g % 75),
          f_status: g % 5 === 0 ? 'queued' : 'visited',
          f_note: g === 99999 ? '末位唯一标记 NeonHallTail' : `记录手记 ${g}`,
          f_point: { lat: 31.2 + (g % 1000) * 0.001, lon: 121.4 + (g % 1000) * 0.001, precision: 'exact' },
          designer: g % 4000 === 0 ? '安藤忠雄' : `Architect ${g % 500}`,
          building_type: `building_type_${g % 5}`,
          aliases: g % 4000 === 0 ? `Mid-Levels Escalator ${g}` : `Alias-${g % 2000}`,
        },
      })
    }
  }
  await workspace.save(layers, entries)
  app.applyWorkspace()
  app.setActiveLayer('scale_0')

  // 1. Empty Ctrl+K on 100k library must not block on full-library build
  let t0 = performance.now()
  app.openCommandPalette('')
  const tEmpty = performance.now() - t0
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
  assert.ok(tEmpty < 100, `empty Ctrl+K expected < 100ms, got ${tEmpty.toFixed(2)}ms`)

  // 2. Cold Ctrl+K non-empty query: first batch visible <= 100ms, full 25 hits complete in canonical order
  t0 = performance.now()
  app.openCommandPalette('安藤忠雄')
  const tColdFirst = performance.now() - t0
  const coldFirstDom = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
  assert.ok(coldFirstDom.length >= 1 && coldFirstDom.length <= 10, 'first batch of correct results must be visible immediately')
  assert.equal(coldFirstDom[0].getAttribute('data-cmd-jump-entry'), 's_0', 'first batch must follow canonical order')
  assert.equal(coldFirstDom[0].getAttribute('data-matched-field-key'), 'designer')
  assert.ok(tColdFirst <= 100, `cold 100k first-batch visible expected <= 100ms, got ${tColdFirst.toFixed(2)}ms`)

  const coldDone = await app.whenCommandSearchIdle()
  const tColdFull = performance.now() - t0
  assert.equal(coldDone.totalHits, 25)
  assert.equal(coldDone.scanning, false)
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 10)
  assert.ok(document.querySelector('#cmd-results button[data-cmd-view-all]'))

  // 3. Warm 100k Command Palette latency across 20 diverse queries (P95 <= 100ms)
  const warmQueries = [
    ['安藤忠雄', 25, 'designer'],
    ['NeonHallTail', 1, 'f_note'],
    ['中环', 25, 'f_title'],
    ['Escalator', 25, 'aliases'],
    ['上海', 50000, 'f_city'],
    ['建筑', 100000, 'building_type'],
    ['99999', 1, 'f_title'],
    ['茶', 0, null],
    ['湿地', 0, null],
    ['Architect 42', 2200, 'designer'],
    ['Alias-199', 550, 'aliases'],
    ['清水混凝土', 33334, 'f_material'],
    ['住宅', 20000, 'building_type'],
    ['东京', 50000, 'f_city'],
    ['中环半山', 25, 'f_title'],
    ['Mid-Levels', 25, 'aliases'],
    ['工业遗产', 20000, 'building_type'],
    ['1999', 1375, 'f_year'],
    ['星图建筑地标 54321', 1, 'f_title'],
    ['不存在的查询词', 0, null],
  ]
  const warmTimes = []
  for (const [q, expectedTotal, expectedField] of warmQueries) {
    const s = performance.now()
    app.openCommandPalette(q)
    const dt = performance.now() - s
    warmTimes.push(dt)
    const st = app.getCommandPaletteState()
    assert.equal(st.totalHits, expectedTotal, `query "${q}" must keep exact full hit count`)
    const domRows = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
    assert.equal(domRows.length, Math.min(10, expectedTotal), `preview DOM must stay bounded for "${q}"`)
    if (expectedField && domRows.length) {
      assert.equal(domRows[0].getAttribute('data-matched-field-key'), expectedField, `query "${q}" matched field`)
    }
  }
  const warmP50 = percentile(warmTimes, 50)
  const warmP95 = percentile(warmTimes, 95)
  const warmMax = percentile(warmTimes, 100)
  assert.ok(warmP95 <= 100, `warm 100k P95 expected <= 100ms, got ${warmP95.toFixed(2)}ms`)

  // 4. View All pagination on 50,000 hits: open View All + jump to last page (2500)
  app.openCommandPalette('上海')
  t0 = performance.now()
  document.querySelector('#cmd-results button[data-cmd-view-all]').click()
  const tViewAll = performance.now() - t0
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 20)
  t0 = performance.now()
  document.querySelector('#cmd-results button[data-cmd-page-last]').click()
  const tLastPage = performance.now() - t0
  assert.equal(document.getElementById('cmd-results').dataset.cmdPage, '2500')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 20)
  assert.ok(tViewAll <= 100 && tLastPage <= 100)

  // 5. Full API contract across all 3 scopes on 100k dataset
  app.setFilter('visited')
  const viewHits = app.searchScopedRecords('上海', 'current_view').hits
  const layerHits = app.searchScopedRecords('上海', 'current_layer').hits
  const libHits = app.searchScopedRecords('上海', 'my_library').hits
  assert.equal(viewHits.length, 4000, 'current_view: 5000 Shanghai in scale_0 * 4/5 visited')
  assert.equal(layerHits.length, 5000, 'current_layer: all 5000 Shanghai in scale_0')
  assert.equal(libHits.length, 50000, 'my_library: all 50000 Shanghai across 10 layers')
  assert.equal(libHits[0].entryId, 's_0')
  assert.equal(libHits[49999].entryId, 's_99998')
  assert.equal(libHits[0].matchedField, 'f_city')

  // 6. Incremental edit via real UI panel field block & incremental insert via #form-checkin on warm 100k library
  app.selectEntry('s_0', true)
  const designerInput = document.querySelector('#detail-field-blocks input[data-panel-field-key="designer"]')
  assert.ok(designerInput, 'designer field input must exist on detail panel')
  t0 = performance.now()
  designerInput.value = '增量修订建筑师K2026'
  designerInput.dispatchEvent({ type: 'change', bubbles: true })
  const tIncEdit = performance.now() - t0
  await workspace.tail
  assert.equal(app.searchScopedRecords('增量修订建筑师K2026', 'my_library').hits.length, 1)
  assert.equal(app.searchScopedRecords('安藤忠雄', 'my_library').hits.length, 24, 'old value on edited record must no longer match')

  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '增量新增地标'
  document.getElementById('new-rec-note').value = '增量唯一词 IncrementalNeedle2026'
  document.getElementById('new-rec-coord').value = '22.54, 114.05'
  // The workspace queue can settle before the form publishes its saved row.
  const inserted = new Promise(resolve => {
    function committed() {
      if (document.getElementById('modal-checkin').classList.contains('open')) return
      host.window.removeEventListener('starmap:local-commit', committed)
      resolve()
    }
    host.window.addEventListener('starmap:local-commit', committed)
  })
  t0 = performance.now()
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await inserted
  const tIncInsert = performance.now() - t0
  const idx0 = app.searchScopedRecords('IncrementalNeedle2026', 'current_layer')
  assert.equal(idx0.hits.length, 1)
  assert.equal(idx0.hits[0].title, '增量新增地标')
  assert.equal(idx0.hits[0].matchedField, 'f_note')

  t.diagnostic(
    `100k telemetry: emptyCtrlK=${tEmpty.toFixed(2)}ms coldFirstBatch=${tColdFirst.toFixed(2)}ms coldFullIdle=${tColdFull.toFixed(2)}ms ` +
    `warmP50=${warmP50.toFixed(2)}ms warmP95=${warmP95.toFixed(2)}ms warmMax=${warmMax.toFixed(2)}ms ` +
    `viewAll50k=${tViewAll.toFixed(2)}ms lastPage2500=${tLastPage.toFixed(2)}ms incEdit=${tIncEdit.toFixed(2)}ms incInsert=${tIncInsert.toFixed(2)}ms`
  )
})

test('relation and bidirectional_relation enforce target-layer title readability, hidden, and searchable policies without breaking normal read', async () => {
  const host = await bootMapHost()
  const { app, workspace, document, window: win } = host
  const WS = win.StarMapWorkspace

  const layerB = {
    layerId: 'custom:rel-target-b',
    displayName: '目标层 B',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '目标名' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '备注' }, type: 'text', searchable: true },
    ],
  }
  const layerA = {
    layerId: 'custom:rel-source-a',
    displayName: '源层 A',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '观测点' }, type: 'text', required: true, searchable: true },
      { key: 'single_rel', label: { 'zh-Hans': '单向关联' }, type: 'relation', targetLayerId: layerB.layerId, searchable: true },
      { key: 'bi_rel', label: { 'zh-Hans': '双向关联' }, type: 'bidirectional_relation', targetLayerId: layerB.layerId, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', searchable: true },
    ],
  }

  await workspace.save([layerA, layerB], [
    {
      entryId: 'b_secret',
      layerId: layerB.layerId,
      values: { f_title: '白鹤受限标题Token', f_note: '普通备注', f_status: 'visited', f_point: { lat: 29.1, lon: 116.2, precision: 'exact' } },
    },
    {
      entryId: 'a_single',
      layerId: layerA.layerId,
      values: { f_title: '源点单向', single_rel: 'b_secret', f_status: 'visited', f_point: { lat: 29.2, lon: 116.3, precision: 'exact' } },
    },
    {
      entryId: 'a_bi',
      layerId: layerA.layerId,
      values: { f_title: '源点双向', bi_rel: ['b_secret'], f_status: 'visited', f_point: { lat: 29.3, lon: 116.4, precision: 'exact' } },
    },
  ])
  app.applyWorkspace()
  app.setActiveLayer(layerA.layerId)

  // Baseline: searching target title hits BOTH A (single + bi) and B (3 total in my_library, 2 in A)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_layer').hits.length, 2)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 3)
  app.openCommandPalette('白鹤受限标题Token')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 3)
  assert.match(document.getElementById('cmd-results').textContent, /白鹤受限标题Token/)
  app.selectEntry('a_single', true)
  assert.match(document.getElementById('detail-story').textContent, /白鹤受限标题Token/)

  // 1. setReadableFields on B excluding f_title -> 0 hits in A & B, zero leak in snippets & normal detail read
  app.setReadableFields(layerB.layerId, ['f_note', 'f_status', 'f_point'])
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 0)
  app.openCommandPalette('白鹤受限标题Token')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
  assert.equal(document.getElementById('cmd-results').textContent.includes('白鹤受限标题Token'), false)
  app.selectEntry('a_single', true)
  assert.equal(document.getElementById('detail-story').textContent.includes('白鹤受限标题Token'), false, 'unreadable target title must not render on A detail card')

  // Restore readability -> hits A + B again
  app.setReadableFields(layerB.layerId, null)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 3)

  // 2. Direct in-memory B.f_title.hidden = true (no manual cache clear) -> live signature invalidates A + B -> 0 hits & no display leak
  const liveB = app.getLayers().find(l => l.layerId === layerB.layerId)
  // Mutate the live layer object held by appState via setActiveLayer -> getActiveLayer
  app.setActiveLayer(layerB.layerId)
  const liveBRef = app.getActiveLayer()
  app.setActiveLayer(layerA.layerId)
  liveBRef.fields.find(f => f.key === 'f_title').hidden = true

  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 0)
  app.openCommandPalette('白鹤受限标题Token')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
  app.selectEntry('a_single', true)
  assert.equal(document.getElementById('detail-story').textContent.includes('白鹤受限标题Token'), false, 'hidden target title must not render on A detail card')

  // 3. Unhide B.f_title and disable search (searchable:false) -> 0 search hits in A & B, BUT normal reading on A & B stays intact!
  liveBRef.fields.find(f => f.key === 'f_title').hidden = false
  assert.equal(await app.setFieldSearchable(layerB.layerId, 'f_title', false), true)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 0)
  app.openCommandPalette('白鹤受限标题Token')
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
  assert.equal(document.getElementById('cmd-results').textContent.includes('白鹤受限标题Token'), false)
  // Normal reading MUST still display target title on A detail card and table!
  app.selectEntry('a_single', true)
  assert.match(document.getElementById('detail-story').textContent, /白鹤受限标题Token/, 'searchable:false must NOT break normal relation reading')
  app.setView('table')
  assert.match(document.getElementById('pro-table-body').textContent, /白鹤受限标题Token/, 'searchable:false must NOT break table relation display')
  app.setView('map')

  // Verify nativeLayerPages also excludes non-searchable target title from search hay while keeping readable label
  const rawA = workspace.rows.layers.get(layerA.layerId)
  const rawB = workspace.rows.layers.get(layerB.layerId)
  const nativePages = WS.nativeLayerPages(workspace, rawA, app.getLayerRecords(layerA.layerId), {})
  const frame = nativePages.next(0)
  // Each 'r' record's hay must not contain the non-searchable target title, while 'l' lookup still has readable label
  const rPart = frame.split('l' + layerB.layerId.length + ':')[0]
  assert.equal(rPart.includes('白鹤受限标题Token'), false, 'nativeLayerPages search hay must exclude target non-searchable title')
  assert.ok(frame.includes('白鹤受限标题Token'), 'nativeLayerPages lookup labels still keep readable target title when only searchable:false')

  // Re-enable searchable on B.f_title -> immediately hits A + B again
  assert.equal(await app.setFieldSearchable(layerB.layerId, 'f_title', true), true)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'current_layer').hits.length, 2)
  assert.equal(app.searchScopedRecords('白鹤受限标题Token', 'my_library').hits.length, 3)
  assert.ok(liveB)
})
