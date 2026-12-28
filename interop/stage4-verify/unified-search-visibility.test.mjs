import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking } from './map-host-test-harness.mjs'
import { createLocalAgentHost } from '../agent-mcp/starmap-local-mcp.mjs'

function buildFilmLayerAndEntries(layerId = 'custom:arch-cinema') {
  const layer = {
    layerId,
    displayName: '电影与建筑',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '建筑名' }, type: 'text', required: true, searchable: true },
      { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', required: false, searchable: true },
      { key: 'architect', label: { 'zh-Hans': '建筑师' }, type: 'text', required: false, searchable: true },
      { key: 'f_city', label: { 'zh-Hans': '城市' }, type: 'text', required: false, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false, searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point', required: false },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', required: false, searchable: true },
    ],
  }
  const entries = [
    {
      entryId: 'r1',
      layerId,
      values: {
        f_title: '中环半山扶梯',
        film: '片名一',
        architect: '建筑师甲',
        f_city: '香港',
        f_status: 'visited',
        f_point: { lat: 22.2827, lon: 114.1549, precision: 'exact' },
        f_note: '雨夜扶梯取景',
      },
    },
    {
      entryId: 'r2',
      layerId,
      values: {
        f_title: '重庆大厦',
        film: '片名一',
        architect: '建筑师乙',
        f_city: '香港',
        f_status: 'queued',
        f_point: { lat: 22.2966, lon: 114.1726, precision: 'exact' },
        f_note: '待复访霓虹走廊',
      },
    },
    {
      entryId: 'r3',
      layerId,
      values: {
        f_title: '中环半山扶梯',
        film: '片名二',
        architect: '建筑师丙',
        f_city: '香港',
        f_status: 'visited',
        f_point: { lat: 22.2827, lon: 114.1549, precision: 'exact' },
        f_note: '清晨同址不同片',
      },
    },
    {
      entryId: 'r4',
      layerId,
      values: {
        f_title: '九龙城旧街',
        film: '片名二',
        architect: '建筑师丁',
        f_city: '香港',
        f_status: 'queued',
        f_point: { lat: 22.3282, lon: 114.1912, precision: 'exact' },
        f_note: '旧城天际线',
      },
    },
  ]
  return { layer, entries }
}

function collectDomLeakText(document) {
  const ids = [
    'place-list', 'cmd-results', 'detail-card', 'page-place-full',
    'pro-table-body', 'table-sub', 'gallery-grid', 'gallery-sub',
    'timeline-list', 'timeline-sub', 'kanban-board', 'kanban-sub',
    'calendar-grid', 'calendar-sub', 'layer-pills', 'active-layer-label',
    'active-layer-popover', 'modal-layer-settings', 'modal-compare',
    'modal-share-local', 'toast', 'map-readout',
  ]
  return ids.map(id => {
    const node = document.getElementById(id)
    if (!node) return ''
    const inputVals = Array.from(node.querySelectorAll('input, textarea'), el => el.value || '').join('\n')
    return (node.textContent || '') + '\n' + inputVals
  }).join('\n')
}

test('a closed Android drawer rebuilds current data on open and on return to a wide viewport', async () => {
  const { window, app, workspace, document } = await bootMapHost()
  const { layer, entries } = buildFilmLayerAndEntries('shared:drawer')
  const resize = width => {
    window.innerWidth = width
    window.dispatchEvent({ type: 'resize' })
  }
  const labels = document.getElementById('layer-pills')
  const places = document.getElementById('place-list')
  const toggle = document.getElementById('btn-toggle-rail')
  window.StarMapAndroidBridge = {}
  resize(412)
  await workspace.save([layer], entries)
  app.applyWorkspace()
  app.setActiveLayer(layer.layerId)
  assert.equal(labels.textContent, '')
  assert.equal(places.textContent, '')
  resize(960)
  assert.match(labels.textContent, /电影与建筑/)
  assert.match(places.textContent, /重庆大厦/)
  resize(412)
  app.applyWorkspace()
  assert.equal(labels.textContent, '')
  toggle.click()
  assert.match(labels.textContent, /电影与建筑/)
  assert.match(places.textContent, /重庆大厦/)
  toggle.click()
  app.revokeLayerAccess(layer.layerId)
  toggle.click()
  assert.doesNotMatch(labels.textContent + places.textContent, /电影与建筑|重庆大厦/)
})

test('the first blank Android menu paints in one frame and never overwrites a paste or a closed sheet', async () => {
  const { window, app, workspace, document } = await bootMapHost()
  const { layer, entries } = buildFilmLayerAndEntries()
  await workspace.save([layer], entries)
  app.applyWorkspace()
  window.StarMapAndroidBridge = {}
  const frames = []
  window.requestAnimationFrame = cb => frames.push(cb)
  // Deliver even cancelled frames to exercise the generation guard.
  window.cancelAnimationFrame = () => {}
  const panel = document.getElementById('cmd-results')
  const input = document.getElementById('cmd-input')
  const open = () => {
    app.openCommandPalette('')
    assert.ok(!panel.querySelector('[data-cmd-act]'))
    return frames.at(-1)
  }
  const closed = open()
  document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} })
  closed()
  assert.ok(!panel.querySelector('[data-cmd-act]'))
  const pending = open()
  input.value = '片名一'
  input.dispatchEvent({ type: 'input', target: input })
  const hit = panel.querySelector('[data-cmd-jump-entry]')
  assert.ok(hit)
  pending()
  assert.ok(panel.querySelector('[data-cmd-jump-entry]') === hit)
  assert.ok(!panel.querySelector('[data-cmd-empty-query]'))
  app.openCommandPalette('')
  assert.ok(!panel.querySelector('[data-cmd-jump-entry]'))
  document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} })
  app.applyWorkspace()
  const blank = open()
  blank()
  assert.ok(panel.querySelector('[data-cmd-empty-query]'))
  assert.ok(panel.querySelector('[data-cmd-act="new_record"]'))
})

test('Android composition scans the latest spelling per frame, flushes commits and respects revocation', async () => {
  const { window, document, app, workspace } = await bootMapHost()
  const { layer, entries } = buildFilmLayerAndEntries()
  await workspace.save([layer], entries)
  app.applyWorkspace()
  window.StarMapAndroidBridge = {}
  const frames = []
  window.requestAnimationFrame = fn => frames.push(fn)
  window.cancelAnimationFrame = () => {}
  const panel = document.getElementById('cmd-results')
  const input = document.getElementById('cmd-input')
  function type(value, isComposing = true) {
    input.value = value
    input.dispatchEvent({ type: 'input', target: input, isComposing })
  }
  app.openCommandPalette('片名一')
  assert.ok(panel.querySelector('[data-cmd-jump-entry]'))
  type('p')
  const waited = app.whenCommandSearchIdle()
  type('pian')
  type('片名')
  assert.equal(frames.length, 1)
  assert.ok(!panel.querySelector('[data-cmd-jump-entry]'))
  assert.ok(app.getCommandPaletteState().scanning)
  frames.shift()()
  assert.equal((await waited).query, '片名')
  type('片名一')
  input.dispatchEvent({ type: 'compositionend', target: input })
  assert.equal(app.getCommandPaletteState().totalHits, 2)
  type('不存在', false)
  frames.shift()()
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 0)
  type('片名一')
  const pending = app.whenCommandSearchIdle()
  app.revokeLayerAccess(layer.layerId)
  frames.shift()()
  assert.equal((await pending).totalHits, 0)
  assert.ok(!panel.querySelector('[data-cmd-jump-entry]'))
  type('继续')
  const closed = app.whenCommandSearchIdle()
  document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} })
  frames.at(-1)()
  assert.ok(!(await closed).open)
})

test('Android keeps shortcut nodes across terms and refreshes all live badges', async () => {
  const { window, app, document } = await bootMapHost()
  window.StarMapAndroidBridge = {}
  const shortcuts = () => document.querySelector('#cmd-results .cmd-shortcuts')
  const badge = id => shortcuts().querySelector('[data-cmd-act="' + id + '"] .cmd-badge').textContent
  app.openCommandPalette('first')
  const original = shortcuts()
  app.openCommandPalette('second')
  assert.equal(shortcuts(), original)
  app.setTheme('light')
  app.setLayoutMode('docked')
  app.setLocale('en')
  app.getActiveLayer().displayName = 'Places & <cinemas>'
  app.openCommandPalette('third')
  assert.equal(badge('toggle_theme'), 'light')
  assert.equal(badge('settings'), 'docked')
  assert.equal(badge('layer_settings'), 'Places & <cinemas>')
  assert.equal(shortcuts().querySelector('cinemas'), null)
  assert.match(shortcuts().textContent, /Quick Actions/)
  assert.equal(shortcuts().querySelectorAll('[data-cmd-act]').length, 8)
})

test('Android can replace a cold preview or revoke its layer before the next scan', async () => {
  const { window, app, workspace, document } = await bootMapHost()
  const { layer, entries } = buildFilmLayerAndEntries('shared:preview')
  const rows = Array.from({ length: 3072 }, (_, i) => ({
    ...entries[0], entryId: 'preview-' + i,
    values: { ...entries[0].values, film: i === 3 ? '新词' : '旧词' },
  }))
  await workspace.save([layer], rows)
  app.applyWorkspace()
  window.StarMapAndroidBridge = {}
  // Control the frame boundary, independent of machine speed.
  const frames = new Map()
  let frameId = 0, clock = 0
  window.requestAnimationFrame = fn => { frames.set(++frameId, fn); return frameId }
  window.cancelAnimationFrame = id => frames.delete(id)
  window.performance.now = () => (clock += 6)
  const nextFrame = () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(clock)
    }
  }
  const panel = document.getElementById('cmd-results')
  app.openCommandPalette('旧词')
  const first = app.getCommandPaletteState()
  assert.ok(first.scanning && first.totalHits > 0 && first.scannedRows < first.totalRows)
  const actions = panel.querySelector('.cmd-shortcuts')
  assert.ok(actions?.querySelector('[data-cmd-act="new_record"]'))
  const pending = app.whenCommandSearchIdle()
  nextFrame()
  assert.equal(app.getCommandPaletteState().scannedRows, first.scannedRows)
  app.openCommandPalette('新词')
  await pending
  assert.equal(panel.querySelector('.cmd-shortcuts'), actions)
  assert.equal(panel.querySelector('[data-cmd-jump-entry]').dataset.cmdJumpEntry, 'preview-3')
  const replacement = app.whenCommandSearchIdle()
  nextFrame()
  app.revokeLayerAccess(layer.layerId)
  await replacement
  nextFrame()
  assert.equal(app.getCommandPaletteState().totalHits, 0)
  assert.equal(panel.querySelector('[data-cmd-jump-entry]'), null)
  assert.doesNotMatch(panel.textContent, /旧词|新词|中环半山扶梯/)
})

test('O2-G2-1: filtered view returns 1/2/2 for 片名一; disabling film search returns 0/0/0 while other searchable fields and read/write/export stay intact', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { document, app, workspace } = host
  const { layer, entries } = buildFilmLayerAndEntries()

  await workspace.save([layer], entries)
  app.applyWorkspace()
  app.setActiveLayer(layer.layerId)

  // Filter current view to "visited" -> only 1 of 2 "片名一" records (r1) is in current filtered view
  app.setFilter('visited')
  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 1, 'current_view must return 1')
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 2, 'current_layer must return 2')
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 2, 'my_library must return 2')

  // Verify UI search input + scope selector + command palette all agree on 1 / 2 / 2
  const searchInput = document.getElementById('search-input')
  const scopeSelect = document.getElementById('search-scope')
  scopeSelect.value = 'current_view'
  scopeSelect.dispatchEvent({ type: 'change', bubbles: true })
  searchInput.value = '片名一'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 1)

  scopeSelect.value = 'current_layer'
  scopeSelect.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 2)

  app.openCommandPalette('片名一')
  assert.equal(document.querySelectorAll('#cmd-results [data-cmd-jump-entry]').length, 2)
  document.getElementById('modal-cmd').classList.remove('open')

  // Real UI modal path: open field editor from Table header, uncheck searchable, submit #form-field -> 0/0/0
  app.setView('table')
  const colEditBtn = document.querySelector('#table-scroll button[data-column="film"]')
  assert.ok(colEditBtn, 'table header edit button for film field must render')
  colEditBtn.click()
  assert.equal(document.getElementById('modal-field').classList.contains('open'), true)
  const formField = document.getElementById('form-field')
  assert.equal(formField.elements.searchable.checked, true)
  formField.elements.searchable.checked = false
  formField.dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  app.setView('map')

  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 0, 'UI toggle searchable:false must return 0 in current_view')
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 0, 'UI toggle searchable:false must return 0 in current_layer')
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 0, 'UI toggle searchable:false must return 0 in my_library')
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 0, 'UI search list must return 0 when film is non-searchable')

  // Re-enable via setFieldSearchable -> returns 1/2/2 again, then disable again -> 0/0/0
  assert.equal(await app.setFieldSearchable(layer.layerId, 'film', true), true)
  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 1)
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 2)
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 2)

  // Turn OFF film search eligibility -> ALL THREE scopes MUST immediately return 0
  const toggled = await app.setFieldSearchable(layer.layerId, 'film', false)
  assert.equal(toggled, true)

  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 0, 'searchable:false must return 0 in current_view')
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 0, 'searchable:false must return 0 in current_layer')
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 0, 'searchable:false must return 0 in my_library')
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 0, 'UI search list must return 0 when film is non-searchable')

  app.openCommandPalette('片名一')
  assert.equal(document.querySelectorAll('#cmd-results [data-cmd-jump-entry]').length, 0, 'command palette must return 0')
  document.getElementById('modal-cmd').classList.remove('open')

  // Other searchable fields MUST continue working normally
  assert.equal(app.searchScopedRecords('建筑师甲', 'current_view').hits.length, 1)
  assert.equal(app.searchScopedRecords('建筑师乙', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('建筑师乙', 'current_layer').hits.length, 1)
  assert.equal(app.searchScopedRecords('建筑师乙', 'my_library').hits.length, 1)
  assert.equal(app.searchScopedRecords('中环半山扶梯', 'current_view').hits.length, 2)

  // Clear search so r1 is selectable -> verify READ, WRITE, and EXPORT are completely unaffected by searchable:false
  searchInput.value = ''
  searchInput.dispatchEvent({ type: 'input', bubbles: true })

  // READ: detail card + field block still show film value
  app.selectEntry('r1', true)
  assert.match(document.getElementById('detail-story').textContent, /片名一/)
  const filmBlockInput = document.querySelector('#detail-field-blocks input[data-panel-field-key="film"]')
  assert.ok(filmBlockInput, 'non-searchable readable field must still render in panel field blocks')
  assert.equal(filmBlockInput.value, '片名一')

  // WRITE: user can still edit the film field value and save
  filmBlockInput.value = '片名一修订版'
  filmBlockInput.dispatchEvent({ type: 'change', bubbles: true })
  await workspace.tail
  assert.equal(workspace.rows.entries.get('r1').values.film, '片名一修订版')
  // Updated value STILL excluded from search because film.searchable === false
  assert.equal(app.searchScopedRecords('片名一修订版', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('片名一修订版', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('片名一修订版', 'my_library').hits.length, 0)

  // EXPORT: CSV, GeoJSON, and Full Backup all still export readable film values!
  const csvOut = app.exportActiveLayer('csv')
  assert.ok(csvOut.includes('film'), 'CSV export must still include readable non-searchable field header')
  assert.ok(csvOut.includes('片名一修订版'), 'CSV export must still include updated film value')
  assert.ok(csvOut.includes('片名二'))

  const geoOut = app.exportActiveLayer('geojson')
  assert.ok(geoOut.includes('片名一修订版'))

  const backupOut = await app.exportFullBackup()
  assert.ok(backupOut.includes('片名一修订版'))

  // Reopen from IndexedDB -> searchable:false persists -> still 0/0/0, other fields still searchable
  const reopened = await bootMapHost({ idbBacking })
  reopened.app.setActiveLayer(layer.layerId)
  reopened.app.setFilter('visited')
  assert.equal(reopened.app.searchScopedRecords('片名一', 'current_view').hits.length, 0)
  assert.equal(reopened.app.searchScopedRecords('片名一', 'current_layer').hits.length, 0)
  assert.equal(reopened.app.searchScopedRecords('片名一', 'my_library').hits.length, 0)
  assert.equal(reopened.app.searchScopedRecords('片名一修订版', 'my_library').hits.length, 0)
  assert.equal(reopened.app.searchScopedRecords('建筑师甲', 'current_view').hits.length, 1)
})

test('O2-G2-2: film hidden:true also returns 0/0/0 even on direct schema mutation, hides from UI, and preserves legacy field compatibility', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host
  const { layer, entries } = buildFilmLayerAndEntries()

  // Also add a legacy layer with minimal fields, omitted searchable flag, and string-array select options
  const legacyLayer = {
    layerId: 'custom:legacy',
    displayName: '旧版兼容层',
    fields: [
      { key: 'f_title', label: '名称', type: 'text', required: true },
      { key: 'species', label: '物种', type: 'select', options: ['owl', 'duck'] },
    ],
  }
  const legacyEntry = {
    entryId: 'leg-1',
    layerId: 'custom:legacy',
    values: { f_title: '旧版观察点', f_city: '京都', f_note: '旧手记关键词', species: 'owl', f_status: 'visited' },
  }

  await workspace.save([layer, legacyLayer], [...entries, legacyEntry])
  app.applyWorkspace()
  app.setActiveLayer(layer.layerId)
  app.setFilter('visited')

  // Baseline 1 / 2 / 2
  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 1)
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 2)
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 2)

  // Direct in-memory schema flip: film.hidden = true (without manual cache clear -> live signature must detect!)
  const liveLayer = app.getActiveLayer()
  liveLayer.fields.find(f => f.key === 'film').hidden = true

  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 0, 'hidden:true must return 0 in current_view')
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 0, 'hidden:true must return 0 in current_layer')
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 0, 'hidden:true must return 0 in my_library')

  // Hidden field is also omitted from detail card & field blocks
  app.selectEntry('r1', true)
  assert.equal(document.querySelector('#detail-field-blocks input[data-panel-field-key="film"]'), null)
  assert.equal(document.getElementById('detail-story').textContent.includes('片名一'), false)

  // Direct in-memory flip back to hidden:false + searchable:false -> STILL 0/0/0
  const filmDef = liveLayer.fields.find(f => f.key === 'film')
  filmDef.hidden = false
  filmDef.searchable = false
  assert.equal(app.searchScopedRecords('片名一', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('片名一', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('片名一', 'my_library').hits.length, 0)

  // Other searchable fields & legacy layer fields continue working
  assert.equal(app.searchScopedRecords('建筑师甲', 'current_view').hits.length, 1)
  assert.equal(app.searchScopedRecords('旧手记关键词', 'my_library').hits.length, 1)
  assert.equal(app.searchScopedRecords('owl', 'my_library').hits.length, 1)
  assert.equal(app.searchScopedRecords('京都', 'my_library').hits.length, 1)
})

test('O2-G2-3: unified search parity across LayerIndex/searchLayers, nativeLayerPages, BetaEdit.runDynamicView, and Local MCP searchRecords', async () => {
  const host = await bootMapHost()
  const { StarMapWorkspace: WS, StarMapBetaEdit: Edit } = host.window
  const { layer, entries } = buildFilmLayerAndEntries()
  const displayRows = entries.map(WS.display)
  const describe = (r, def, readable) => ({
    state: r.status === 'visited' ? 'visited' : 'wishlist',
    text: [
      WS.isBuiltinKeySearchable(def, 'f_title', readable) ? r.title : '',
      WS.isBuiltinKeySearchable(def, 'f_note', readable) ? r.note : '',
    ].join('\n'),
  })

  // 1. StarMapWorkspace.searchLayers + LayerIndex: 1 / 2 / 2 -> 0 / 0 / 0 on searchable:false and hidden:true
  const idxMap1 = new Map([[layer.layerId, new WS.LayerIndex(layer, displayRows, describe)]])
  assert.equal(WS.searchLayers(idxMap1, { currentLayerId: layer.layerId, scope: 'current_view', query: '片名一', filter: 'visited' }).length, 1)
  assert.equal(WS.searchLayers(idxMap1, { currentLayerId: layer.layerId, scope: 'current_layer', query: '片名一', filter: 'visited' }).length, 2)
  assert.equal(WS.searchLayers(idxMap1, { currentLayerId: layer.layerId, scope: 'my_library', query: '片名一' }).length, 2)

  const layerNoSearch = structuredClone(layer)
  layerNoSearch.fields.find(f => f.key === 'film').searchable = false
  const idxMap2 = new Map([[layer.layerId, new WS.LayerIndex(layerNoSearch, displayRows, describe)]])
  assert.equal(WS.searchLayers(idxMap2, { currentLayerId: layer.layerId, scope: 'current_view', query: '片名一', filter: 'visited' }).length, 0)
  assert.equal(WS.searchLayers(idxMap2, { currentLayerId: layer.layerId, scope: 'current_layer', query: '片名一', filter: 'visited' }).length, 0)
  assert.equal(WS.searchLayers(idxMap2, { currentLayerId: layer.layerId, scope: 'my_library', query: '片名一' }).length, 0)
  assert.equal(WS.searchLayers(idxMap2, { currentLayerId: layer.layerId, scope: 'current_layer', query: '建筑师乙' }).length, 1)

  // nativeLayerPages projection omits searchable:false field from projected hay
  const fakeSource = {
    scope: 'local',
    version: 1,
    dirty: { layers: {}, entries: {} },
    revision: 1,
    rows: {
      layers: new Map([[layer.layerId, layerNoSearch]]),
      entries: new Map(entries.map(e => [e.entryId, e])),
    },
  }
  const nativePages = WS.nativeLayerPages(fakeSource, layerNoSearch, displayRows, {})
  const frame = nativePages.next(0)
  // Hay field must not include 片名一 even though JSON payload still carries readable film value
  const haySegments = frame.match(/\d+:[^\n]*\n[^\n]*/g) || []
  assert.equal(haySegments.some(s => s.includes('片名一') && !s.includes('"film"')), false)

  // 2. StarMapBetaEdit.runDynamicView parity
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, layer)
  for (const e of entries) Edit.upsertEntry(rt, e)
  const vView = Edit.saveDynamicView(rt, { name: 'v1', scope: 'current_view', layerId: layer.layerId, query: '片名一' }).view.viewId
  const vLayer = Edit.saveDynamicView(rt, { name: 'v2', scope: 'current_layer', layerId: layer.layerId, query: '片名一' }).view.viewId
  const vLib = Edit.saveDynamicView(rt, { name: 'v3', scope: 'my_library', layerId: layer.layerId, query: '片名一' }).view.viewId

  assert.equal(Edit.runDynamicView(rt, { viewId: vView, viewFilters: { f_status: 'visited' } }).hits.length, 1)
  assert.equal(Edit.runDynamicView(rt, { viewId: vLayer, viewFilters: { f_status: 'visited' } }).hits.length, 2)
  assert.equal(Edit.runDynamicView(rt, { viewId: vLib, viewFilters: { f_status: 'visited' } }).hits.length, 2)

  rt.layers.get(layer.layerId).fields.find(f => f.key === 'film').searchable = false
  assert.equal(Edit.runDynamicView(rt, { viewId: vView, viewFilters: { f_status: 'visited' } }).hits.length, 0)
  assert.equal(Edit.runDynamicView(rt, { viewId: vLayer, viewFilters: { f_status: 'visited' } }).hits.length, 0)
  assert.equal(Edit.runDynamicView(rt, { viewId: vLib, viewFilters: { f_status: 'visited' } }).hits.length, 0)
  // Revoking layer via authorizedLayerIds also returns 0
  const vOther = Edit.saveDynamicView(rt, { name: 'v4', scope: 'my_library', query: '建筑师甲' }).view.viewId
  assert.equal(Edit.runDynamicView(rt, { viewId: vOther, authorizedLayerIds: [layer.layerId] }).hits.length, 1)
  assert.equal(Edit.runDynamicView(rt, { viewId: vOther, authorizedLayerIds: [] }).hits.length, 0)

  // 3. Local MCP host parity (starmap-local-mcp.mjs)
  const mcpWs = { layers: [structuredClone(layer)], entries: structuredClone(entries) }
  const mcp = createLocalAgentHost({
    workspace: mcpWs,
    grant: { grantId: 'g1', allowedLayers: [layer.layerId], allowedOps: ['read', 'write_field'] },
  })
  assert.equal(mcp.searchRecords({ scope: 'current_view', layerId: layer.layerId, query: '片名一', filter: 'visited' }).hits.length, 1)
  assert.equal(mcp.searchRecords({ scope: 'current_layer', layerId: layer.layerId, query: '片名一', filter: 'visited' }).hits.length, 2)
  assert.equal(mcp.searchRecords({ scope: 'my_library', query: '片名一' }).hits.length, 2)

  mcpWs.layers[0].fields.find(f => f.key === 'film').searchable = false
  assert.equal(mcp.searchRecords({ scope: 'current_view', layerId: layer.layerId, query: '片名一', filter: 'visited' }).hits.length, 0)
  assert.equal(mcp.searchRecords({ scope: 'current_layer', layerId: layer.layerId, query: '片名一', filter: 'visited' }).hits.length, 0)
  assert.equal(mcp.searchRecords({ scope: 'my_library', query: '片名一' }).hits.length, 0)
  // Other searchable fields still return hits AND readable film value stays present in hit.values!
  const archHits = mcp.searchRecords({ scope: 'current_layer', layerId: layer.layerId, query: '建筑师甲' }).hits
  assert.equal(archHits.length, 1)
  assert.equal(archHits[0].values.film, '片名一', 'searchable:false must not strip readable values')

  // Revoking layer access in MCP immediately drops hits to 0
  mcp.revokeLayer(layer.layerId)
  assert.equal(mcp.searchRecords({ scope: 'my_library', query: '建筑师甲' }).hits.length, 0)
  assert.equal(mcp.listLayers().layers.length, 0)
})

test('O2-G2-4: revoking map access and switching accounts purge caches, summaries, counts, and every search entrypoint with zero invisible residue', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking, profileScope: 'acct-alpha' })
  const { document, app, workspace } = host

  const ownLayer = {
    layerId: 'custom:own-alpha',
    displayName: '甲的自有图',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', searchable: true },
    ],
  }
  const secretLayer = {
    layerId: 'shared:revokable-secret',
    displayName: '即将撤销的共享绝密图',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', searchable: true },
    ],
  }

  await workspace.save([ownLayer, secretLayer], [
    {
      entryId: 'own-1',
      layerId: 'custom:own-alpha',
      values: { f_title: '甲账号自有地标', f_note: '甲账号专属手记', f_status: 'visited', f_point: { lat: 31.2, lon: 121.4, precision: 'exact' } },
    },
    {
      entryId: 'sec-1',
      layerId: 'shared:revokable-secret',
      values: { f_title: '绝密取景建筑一', film: '绝密片名X', f_note: '绝密手记内容', f_status: 'visited', f_point: { lat: 22.28, lon: 114.15, precision: 'exact' } },
    },
    {
      entryId: 'sec-2',
      layerId: 'shared:revokable-secret',
      values: { f_title: '绝密取景建筑二', film: '绝密片名X', f_note: '绝密二号线索', f_status: 'queued', f_point: { lat: 22.29, lon: 114.17, precision: 'exact' } },
    },
  ])
  await workspace.saveMedia('sec-1', { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }, null)
  await app.loadPhotos(false)
  app.applyWorkspace()

  // Warm EVERY cache, view, summary, count, and search entrypoint on the revokable layer
  app.setActiveLayer('shared:revokable-secret')
  const searchInput = document.getElementById('search-input')
  searchInput.value = '绝密片名X'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(document.querySelectorAll('#place-list .place-mini').length, 2)

  app.openCommandPalette('绝密片名X')
  assert.match(document.getElementById('cmd-results').textContent, /绝密取景建筑一/)

  app.selectEntry('sec-1', true)
  assert.match(document.getElementById('detail-title').textContent, /绝密取景建筑一/)
  assert.match(document.getElementById('detail-story').textContent, /绝密手记内容/)

  app.openPlaceFullPage('sec-1', 'overview')
  assert.equal(document.getElementById('place-full-title-input').value, '绝密取景建筑一')

  app.setView('table')
  assert.match(document.getElementById('pro-table-body').textContent, /绝密取景建筑一/)
  app.setView('gallery')
  assert.match(document.getElementById('gallery-grid').textContent, /绝密取景建筑一/)
  app.setView('timeline')
  assert.match(document.getElementById('timeline-list').textContent, /绝密取景建筑一/)
  app.setView('kanban')
  assert.match(document.getElementById('kanban-board').textContent, /绝密取景建筑一/)
  app.setView('map')
  assert.equal(document.getElementById('stat-layers').textContent, '3') // custom:private + own + secret

  // === PART A: Revoke map access to `shared:revokable-secret` ===
  app.revokeLayerAccess('shared:revokable-secret')

  // All 3 search scopes return 0 for revoked layer values
  assert.equal(app.searchScopedRecords('绝密片名X', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('绝密片名X', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('绝密片名X', 'my_library').hits.length, 0)
  assert.equal(app.searchScopedRecords('绝密取景建筑一', 'my_library').hits.length, 0)

  // Layer list, counts, photo cache, active layer, and EVERY DOM surface must contain ZERO revoked values
  assert.equal(app.getLayers().some(l => l.layerId === 'shared:revokable-secret'), false)
  assert.equal(app.getLayerRecords('shared:revokable-secret').length, 0)
  assert.equal(app.getLocalPhoto('sec-1'), null)
  assert.equal(document.getElementById('stat-layers').textContent, '2')
  app.setActiveLayer('shared:revokable-secret')
  assert.notEqual(app.getActiveLayer().layerId, 'shared:revokable-secret')

  const domAfterRevoke = collectDomLeakText(document)
  for (const forbidden of ['绝密取景建筑一', '绝密取景建筑二', '绝密片名X', '绝密手记内容', '即将撤销的共享绝密图']) {
    assert.equal(domAfterRevoke.includes(forbidden), false, `revoked secret "${forbidden}" leaked into DOM`)
  }
  // Own layer remains accessible and searchable
  assert.equal(app.searchScopedRecords('甲账号自有地标', 'my_library').hits.length, 1)

  // === PART B: Switch account from acct-alpha -> acct-beta ===
  app.setActiveLayer('custom:own-alpha')
  app.selectEntry('own-1', true)
  app.openCommandPalette('甲账号自有地标')
  assert.match(document.getElementById('cmd-results').textContent, /甲账号自有地标/)

  await app.switchAccount('acct-beta')
  assert.equal(app.getAccountScope(), 'acct-beta')

  // Zero residue from Account Alpha in search, counts, summaries, photos, or DOM
  assert.equal(app.searchScopedRecords('甲账号自有地标', 'current_view').hits.length, 0)
  assert.equal(app.searchScopedRecords('甲账号自有地标', 'current_layer').hits.length, 0)
  assert.equal(app.searchScopedRecords('甲账号自有地标', 'my_library').hits.length, 0)
  assert.equal(app.searchScopedRecords('绝密片名X', 'my_library').hits.length, 0)
  assert.equal(document.getElementById('search-input').value, '')
  assert.equal(document.getElementById('cmd-input').value, '')
  assert.equal(document.getElementById('cmd-results').innerHTML, '')
  assert.equal(document.getElementById('stat-visited').textContent, '0')
  assert.equal(document.getElementById('stat-wishlist').textContent, '0')
  assert.equal(document.getElementById('stat-layers').textContent, '1')

  const domAfterSwitch = collectDomLeakText(document)
  for (const forbidden of ['甲账号自有地标', '甲账号专属手记', '甲的自有图', '绝密取景建筑一', '绝密片名X']) {
    assert.equal(domAfterSwitch.includes(forbidden), false, `previous account value "${forbidden}" leaked into DOM after switchAccount`)
  }

  // Write a record in Account B, then switch back to Account A -> Account B data must not leak into Account A
  const wsBeta = await app.getWorkspace()
  const betaLayerId = app.getActiveLayer().layerId
  await wsBeta.save([], [{
    entryId: 'beta-1',
    layerId: betaLayerId,
    values: { f_title: '乙账号专属坐标', f_note: '乙账号机密', f_status: 'visited', f_point: { lat: 35.6, lon: 139.7, precision: 'exact' } },
  }])
  app.applyWorkspace()
  assert.equal(app.searchScopedRecords('乙账号专属坐标', 'my_library').hits.length, 1)

  await app.switchAccount('acct-alpha')
  assert.equal(app.getAccountScope(), 'acct-alpha')
  assert.equal(app.searchScopedRecords('乙账号专属坐标', 'my_library').hits.length, 0)
  assert.equal(collectDomLeakText(document).includes('乙账号专属坐标'), false)
  assert.equal(collectDomLeakText(document).includes('乙账号机密'), false)
})
