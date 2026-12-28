import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost } from './map-host-test-harness.mjs'

test('createColdScanner matches LayerIndex across NFKC, types, filters, relations, status, coordinates, and preserved fields', async () => {
  const host = await bootMapHost()
  const WS = host.window.StarMapWorkspace

  const tagMap = { concrete: '清水混凝土', wetland: '湿地生境' }
  const storiesByTitle = new Map([['旧桥亭', { city: '京都' }]])
  const statusLabels = { unplaced: '待定位', visited: '已记录', revisit: '重点关注', wishlist: '待跟进' }
  const targetTitles = new Map([['t1', '黑脸琵鹭'], ['t2', '东方白鹳']])

  const def = {
    layerId: 'custom:parity',
    displayName: '校验图层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', searchable: true },
      { key: 'f_material', label: { 'zh-Hans': '标签' }, type: 'text', searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_city', label: { 'zh-Hans': '城市' }, type: 'text', searchable: true },
      { key: 'f_note', label: { 'zh-Hans': '手记' }, type: 'text', searchable: true },
      { key: 'f_year', label: { 'zh-Hans': '年份' }, type: 'integer', searchable: true },
      { key: 'f_date', label: { 'zh-Hans': '日期' }, type: 'date', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'alias', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      { key: 'score', label: { 'zh-Hans': '评分' }, type: 'number', searchable: true },
      { key: 'open_public', label: { 'zh-Hans': '开放' }, type: 'boolean', searchable: true },
      { key: 'kind', label: { 'zh-Hans': '分类' }, type: 'select', searchable: true, options: [{ id: 'k_hall', label: '音乐厅' }, { id: 'k_wet', label: '湿地公园' }] },
      { key: 'species', label: { 'zh-Hans': '关联物种' }, type: 'relation', targetLayerId: 'custom:species', searchable: true },
      { key: 'secret_col', label: { 'zh-Hans': '隐藏列' }, type: 'text', hidden: true, searchable: true },
      { key: 'nosearch_col', label: { 'zh-Hans': '不搜列' }, type: 'text', searchable: false },
    ],
  }

  const rawRows = [
    {
      entryId: 'p1',
      layerId: def.layerId,
      values: {
        f_title: 'ＡＢＣ Ｐark Café',
        f_material: 'concrete',
        f_status: 'visited',
        f_city: '上海',
        f_note: '第十号 ⑽ 湿地🌾 e\u0301',
        f_year: 0,
        f_date: '2026-05-01',
        f_point: { lat: 31.2, lon: 121.45, precision: 'exact' },
        alias: ['SilentWood', '清溪旧称'],
        score: 0,
        open_public: false,
        kind: 'k_hall',
        species: 't1',
        secret_col: 'SecretTokenOnly',
        nosearch_col: 'NoSearchTokenOnly',
        _preservedRaw: { legacy_note: '旧版保留字样', nosearch_col: 'SuppressedLegacy' },
      },
    },
    {
      entryId: 'p2',
      layerId: def.layerId,
      values: {
        f_title: '旧桥亭',
        f_material: 'wetland',
        f_status: 'revisit',
        f_note: '二刷观察点',
        f_year: 1998,
        f_point: { lat: 35.01, lon: 135.76, precision: 'exact' },
        alias: 'OldBridge',
        score: 4.5,
        open_public: true,
        kind: 'k_wet',
        species: ['t1', 't2'],
      },
    },
    {
      entryId: 'p3',
      layerId: def.layerId,
      values: {
        f_title: '未落点清单',
        f_status: 'queued',
        f_note: '待补坐标',
        alias: '待定别称',
        open_public: true,
        kind: 'unmapped_custom_val',
      },
    },
    {
      entryId: 'p4',
      layerId: def.layerId,
      values: {
        f_title: '坐标回退点',
        f_status: 'queued',
        f_point: { lat: 22.54, lon: 114.05, precision: 'exact' },
      },
    },
  ]
  const dispRows = rawRows.map(WS.display)

  const describeDisplay = (row) => {
    const placed = typeof row.lat === 'number' && typeof row.lon === 'number' && !isNaN(row.lat) && !isNaN(row.lon)
    const state = !placed ? 'unplaced' : (row.status === 'visited' || row.status === 'reviewed' || row.status === 'revisit' ? 'visited' : 'wishlist')
    const stLabel = !placed ? statusLabels.unplaced : (row.status === 'revisit' ? statusLabels.revisit : (state === 'visited' ? statusLabels.visited : statusLabels.wishlist))
    const parts = []
    if (row.title) parts.push(row.title)
    if (row.material) {
      parts.push(row.material)
      if (tagMap[row.material]) parts.push(tagMap[row.material])
    }
    parts.push(row.status || '', stLabel)
    let city = row.city || storiesByTitle.get(row.title)?.city || ''
    if (!city) city = placed ? `${row.lat.toFixed(2)}°N, ${row.lon.toFixed(2)}°E` : '尚未定位'
    if (city) parts.push(city)
    if (row.note != null && row.note !== '') parts.push(String(row.note))
    if (row.year != null && row.year !== '') parts.push(String(row.year))
    if (row.values?.f_date) parts.push(String(row.values.f_date))
    return { state, text: parts.join('\n') }
  }
  const resolveRel = (field, val) => {
    if (field.type === 'relation' || field.type === 'bidirectional_relation') {
      if (Array.isArray(val)) return val.map(id => targetTitles.get(id) || '').filter(Boolean).join(', ')
      return targetTitles.get(val) || ''
    }
    return WS.valueLabel(field, val)
  }

  const idx = new WS.LayerIndex(def, dispRows, describeDisplay, resolveRel)
  const queries = [
    '', 'abc', 'park', 'café', 'cafe', '(10)', '湿地🌾', 'é', 'silentwood', '清溪旧称',
    '清水混凝土', '湿地生境', '0', 'false', '否', 'true', '是', '音乐厅', 'unmapped_custom_val',
    '黑脸琵鹭', '东方白鹳', '京都', '尚未定位', '22.54°N', '待定位', '已记录', '重点关注', '待跟进',
    'visited', 'queued', '旧版保留字样', 'SecretTokenOnly', 'NoSearchTokenOnly', 'SuppressedLegacy',
    '上海\n第十号', 'bad\0null', '不存在的词',
  ]
  const filters = ['all', 'visited', 'wishlist', 'unplaced']

  for (const filter of filters) {
    for (const q of queries) {
      const expected = Array.from(idx.query(q, filter), r => r.entryId)
      for (const [rows, isRaw] of [[rawRows, true], [dispRows, false]]) {
        const scanner = WS.createColdScanner(def, rows, q, {
          isRaw,
          filter,
          statusLabels,
          tagMap,
          storiesByTitle,
          resolveRelation: resolveRel,
        })
        const out = []
        while (!scanner.done) scanner.scanChunk(2, out)
        assert.deepEqual(
          Array.from(out, r => r.entryId),
          expected,
          `parity mismatch for isRaw=${isRaw} filter=${filter} query=${JSON.stringify(q)}`
        )
      }
    }
  }
})

test('cold and indexed search agree for pasted lists and very long literal terms', async () => {
  const { window: { StarMapWorkspace: WS } } = await bootMapHost()
  const def = {
    layerId: 'local:labels',
    fields: [
      { key: 'alias', type: 'text' },
      { key: 'tags', type: 'multi_select', options: [{ id: 'id_a', label: '文艺' }, { id: 'id_b', label: '探店' }] },
      { key: 'hiddenTags', type: 'multi_select', hidden: true },
      { key: 'description', type: 'text' },
    ],
  }
  const literal = 'a[.*]?'.repeat(7000)
  const values = { alias: ['SilentWood', '', null, '清溪旧称'], tags: ['id_a', 'id_b'],
    hiddenTags: ['private', 'hidden'], description: literal }
  const row = { entryId: 'first', layerId: def.layerId, values }
  const rows = [row, { ...row, entryId: 'other', values: { alias: ['探店', '文艺'] } }]
  const index = new WS.LayerIndex(def, rows, () => ({ text: '', state: 'unplaced' }))
  for (const [query, expected] of [
    ['SilentWood, 清溪旧称', ['first']], ['文艺, 探店', ['first']], ['探店, 文艺', ['other']],
    ['清溪旧称\n文艺, 探店', ['first']], ['id_a', []], ['private, hidden', []],
    [literal, ['first']], [literal + 'z', []],
  ]) {
    assert.deepEqual(Array.from(index.query(query), r => r.entryId), expected)
    for (const isRaw of [true, false]) {
      const source = isRaw ? rows : rows.map(WS.display)
      const scanner = WS.createColdScanner(def, source, query, { isRaw })
      const out = []
      while (!scanner.done) scanner.scanChunk(1, out)
      assert.deepEqual(out.map(r => r.entryId), expected)
    }
  }
})

test('cold unopened multi-layer search avoids whole-library display allocation, completes post-paint raw hydration without errors, serves repeated queries, and rebinds on layer open', async () => {
  const host = await bootMapHost()
  const { app, workspace, document, window: win } = host
  const WS = win.StarMapWorkspace

  // Simulate real browser requestAnimationFrame / cancelAnimationFrame so the
  // two-frame post-paint hydration path is exercised end-to-end.
  let rafSeq = 1
  const rafTimers = new Map()
  win.requestAnimationFrame = (cb) => {
    const id = rafSeq++
    const handle = setTimeout(() => {
      rafTimers.delete(id)
      cb(performance.now())
    }, 0)
    rafTimers.set(id, handle)
    return id
  }
  win.cancelAnimationFrame = (id) => {
    const handle = rafTimers.get(id)
    if (handle !== undefined) {
      clearTimeout(handle)
      rafTimers.delete(id)
    }
  }

  const backgroundErrors = []
  const onUncaught = (err) => backgroundErrors.push(err)
  process.on('uncaughtException', onUncaught)

  const LAYER_COUNT = 5
  const TOTAL = 15000 // > COLD_SYNC_THRESHOLD (12,000) so cold progressive scan + post-paint raw hydration both run
  const layers = []
  const entries = []
  for (let l = 0; l < LAYER_COUNT; l++) {
    layers.push({
      layerId: `film-${l}`,
      displayName: `建筑${l}`,
      fields: [
        { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', searchable: true },
        { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', searchable: true },
        { key: 'alias', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      ],
    })
  }
  for (let i = 0; i < TOTAL; i++) {
    const layerId = `film-${i % LAYER_COUNT}`
    const title = i % 3137 === 600 ? '河湾图书馆' : i % 3141 === 177 ? '北岸剧院' : `地点 ${i}`
    const alias = i === TOTAL - 2 ? '清溪旧称' : `别称${i}`
    const film = i === TOTAL - 3 ? 'SilentWood' : i % 137 === 0 ? '群像' : `Scene ${i}`
    entries.push({ entryId: `r-${i}`, layerId, values: { f_title: title, film, alias } })
  }

  const origDisplay = WS.display
  let displayCalls = 0
  WS.display = function trackedDisplay(row) {
    displayCalls++
    return origDisplay.call(this, row)
  }

  try {
    await workspace.save(layers, entries)
    displayCalls = 0
    app.applyWorkspace()
    assert.equal(displayCalls, 0, 'applyWorkspace must keep unopened film-* layers lazy without calling display()')

    app.openCommandPalette('')
    assert.equal(displayCalls, 0, 'empty Ctrl+K must not allocate display objects for unopened layers')

    // 1. Cold tail unique alias search -> exact hit, wait for full post-paint hydration -> zero background errors
    app.openCommandPalette('清溪旧称')
    const afterAliasIdle = await app.whenCommandSearchIdle()
    assert.equal(afterAliasIdle.totalHits, 1)
    assert.equal(afterAliasIdle.scanning, false)
    assert.equal(backgroundErrors.length, 0, `unexpected background errors: ${backgroundErrors.map(String).join('; ')}`)
    const aliasDom = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
    assert.equal(aliasDom.length, 1)
    assert.equal(aliasDom[0].getAttribute('data-cmd-jump-entry'), `r-${TOTAL - 2}`)
    assert.equal(aliasDom[0].getAttribute('data-matched-field-key'), 'alias')
    assert.ok(displayCalls <= 10, `unopened raw hydration must not materialize all 15,000 display rows, saw ${displayCalls}`)

    // 2. Repeated queries after post-paint raw hydration run synchronously with exact results and bounded display() calls
    const beforeRepeatDisplay = displayCalls
    const repeatChecks = [
      ['silentwood', 1, 'film', `r-${TOTAL - 3}`],
      ['从未出现的备忘', 0, null, null],
      ['群像', Math.floor((TOTAL - 1) / 137) + 1, 'film', 'r-0'],
      ['河湾图书馆', 5, 'f_title', 'r-600'],
      ['北岸剧院', 5, 'f_title', 'r-9600'],
      ['清溪旧称', 1, 'alias', `r-${TOTAL - 2}`],
    ]
    for (const [term, expectedCount, expectedField, expectedFirstId] of repeatChecks) {
      app.openCommandPalette(term)
      const st = app.getCommandPaletteState()
      assert.equal(st.scanning, false, `warm repeat query "${term}" must finish synchronously`)
      assert.equal(st.totalHits, expectedCount, `warm repeat query "${term}" exact hit count`)
      const rows = document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]')
      assert.equal(rows.length, Math.min(10, expectedCount))
      if (expectedFirstId) {
        assert.equal(rows[0].getAttribute('data-cmd-jump-entry'), expectedFirstId)
        assert.equal(rows[0].getAttribute('data-matched-field-key'), expectedField)
      }
    }
    assert.ok(
      displayCalls - beforeRepeatDisplay <= 40,
      `repeated warm queries on unopened layers must only convert visible hits, saw ${displayCalls - beforeRepeatDisplay}`
    )
    assert.equal(backgroundErrors.length, 0, 'zero background errors after repeated queries')

    // 3. Opening an unopened layer rebinds its hydrated raw LayerIndex cleanly and supports live edits
    const beforeOpenDisplay = displayCalls
    app.setActiveLayer('film-2')
    assert.equal(displayCalls - beforeOpenDisplay, TOTAL / LAYER_COUNT, 'opening film-2 materializes only that layer')
    app.selectEntry(`r-${TOTAL - 3}`, true)
    const filmInput = document.querySelector('#detail-field-blocks input[data-panel-field-key="film"]')
    assert.ok(filmInput, 'film field input must exist on opened layer detail panel')
    filmInput.value = 'RenamedAfterRebind'
    filmInput.dispatchEvent({ type: 'change', bubbles: true })
    await workspace.tail

    assert.equal(app.searchScopedRecords('silentwood', 'my_library').hits.length, 0)
    assert.equal(app.searchScopedRecords('RenamedAfterRebind', 'my_library').hits.length, 1)
    assert.equal(app.searchScopedRecords('清溪旧称', 'my_library').hits.length, 1)
  } finally {
    process.off('uncaughtException', onUncaught)
    WS.display = origDisplay
    for (const handle of rafTimers.values()) clearTimeout(handle)
    rafTimers.clear()
  }
})

test('cold raw scanner and hydrated raw index enforce field visibility, searchable:false, revocation, and account switch cleanly', async () => {
  const host = await bootMapHost()
  const { app, workspace, document } = host

  const layers = [
    {
      layerId: 'perm-a',
      displayName: '权限图层 A',
      fields: [
        { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', searchable: true },
        { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', searchable: true },
        { key: 'alias', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      ],
    },
    {
      layerId: 'perm-b',
      displayName: '权限图层 B',
      fields: [
        { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', searchable: true },
        { key: 'film', label: { 'zh-Hans': '片名' }, type: 'text', searchable: true },
        { key: 'alias', label: { 'zh-Hans': '别名' }, type: 'text', searchable: true },
      ],
    },
  ]
  const entries = []
  for (let i = 0; i < 6500; i++) {
    entries.push({ entryId: `pa-${i}`, layerId: 'perm-a', values: { f_title: `A-${i}`, film: i === 6499 ? '片名冷检Token' : `F-${i}`, alias: `Al-${i}` } })
    entries.push({ entryId: `pb-${i}`, layerId: 'perm-b', values: { f_title: `B-${i}`, film: i === 6499 ? '片名冷检Token' : `F-${i}`, alias: i === 6498 ? '密语别名Token' : `Bl-${i}` } })
  }
  await workspace.save(layers, entries)
  app.applyWorkspace()

  // Cold query on unopened perm-a / perm-b + wait for raw hydration
  app.openCommandPalette('片名冷检Token')
  const st0 = await app.whenCommandSearchIdle()
  assert.equal(st0.totalHits, 2)

  // Disabling searchable on perm-b.film drops perm-b hit to 0 while keeping perm-a hit and normal display intact
  assert.equal(await app.setFieldSearchable('perm-b', 'film', false), true)
  app.openCommandPalette('片名冷检Token')
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 1)
  assert.equal(app.searchScopedRecords('片名冷检Token', 'my_library').hits.length, 1)

  // Readable field restriction hides alias immediately on both cold and warm paths
  app.setReadableFields('perm-b', ['f_title', 'film'])
  assert.equal(app.searchScopedRecords('密语别名Token', 'my_library').hits.length, 0)
  app.openCommandPalette('密语别名Token')
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 0)
  app.setReadableFields('perm-b', null)
  assert.equal(app.searchScopedRecords('密语别名Token', 'my_library').hits.length, 1)

  // Revoking perm-b purges caches and leaves zero hits for perm-b
  app.revokeLayerAccess('perm-b')
  assert.equal(app.searchScopedRecords('密语别名Token', 'my_library').hits.length, 0)
  app.openCommandPalette('密语别名Token')
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 0)
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
})

test('unopened text batches can only rule out misses, including during partial preparation', async () => {
  const { window: { StarMapWorkspace: WS } } = await bootMapHost()
  const def = { layerId: 'library', fields: [
    { key: 'f_title', type: 'text' }, { key: 'alias', type: 'text' },
    { key: 'private', type: 'text', hidden: true },
  ] }
  const rows = Array.from({ length: 4161 }, (_, i) => ({
    entryId: String(i), layerId: 'library', values: { f_title: '公园', alias: 'A', private: 'secret' },
  }))
  const set = (i, patch) => Object.assign(rows[i].values, patch)
  set(63, { alias: 'MapRoom' })
  set(64, { alias: 'MapRoom' })
  set(129, { alias: 'ＭａｐＲｏｏｍ' })
  set(213, { alias: 'cafe\u0301' })
  set(278, { alias: ['西门', '南门'] })
  set(334, { f_note: 'n'.repeat(280) + '手记' })
  set(410, { _preservedRaw: { legacy: '旧字段' } })
  set(531, { f_material: 'clay' })
  set(666, { f_city: '海岛', f_year: 1992 })
  set(769, { f_status: 'reading' })
  set(891, { f_date: '2028-01-01' })
  set(965, { f_title: '游记' })
  set(2047, { alias: '边界' })
  set(2048, { alias: '边界' })
  set(4160, { alias: '边界' })

  const hint = WS.createTextSummary(def, rows)
  const options = {
    isRaw: true,
    storiesByTitle: new Map([['游记', { city: '福州' }]]),
    tagMap: { clay: '黏土' },
  }
  const result = (term, summary) => {
    const scanner = WS.createColdScanner(def, rows, term, { ...options, summary })
    const hits = []
    while (!scanner.done) scanner.scanChunk(77, hits)
    return hits.map(row => row.entryId)
  }
  const queries = ['maproom', 'Café', '西门, 南门', '手记', '旧字段', 'clay', '黏土', '海岛',
    '1992', 'reading', '2028', '福州', '边界', 'secret', 'visited', '未出现', 'A', 'A公园']
  const expected = queries.map(term => result(term))
  assert.deepEqual(expected[0], ['63', '64', '129'])
  assert.deepEqual(result('边界'), ['2047', '2048', '4160'])
  assert.deepEqual(result('secret'), [])
  const check = () => queries.forEach((term, i) => assert.deepEqual(result(term, hint.bits), expected[i], term))
  check()
  assert.equal(hint.append(), false)
  check()
  assert.equal(hint.append(), false)
  assert.equal(hint.append(), true)
  check()
  assert.equal(WS.createTextSummary(def, rows, new Set(['f_title'])), null)
  assert.equal(WS.createTextSummary({ ...def, fields: [{ key: 'alias', type: 'select' }] }, rows), null)
  assert.equal(WS.createTextSummary({ ...def, fields: [{ key: 'f_note', searchable: false }] }, rows), null)
})

test('Android yields a cold miss to pending input and ignores a superseded priority task', async () => {
  const { window: win, app, workspace, document } = await bootMapHost()
  const layerId = 'cold-input'
  workspace.rows.layers.set(layerId, { layerId, displayName: 'Places', fields: [{ key: 'f_title', type: 'text' }] })
  for (let i = 0; i < 12000; i++) {
    const entryId = 'place-' + i
    workspace.rows.entries.set(entryId, { entryId, layerId, values: { f_title: i === 11999 ? 'Last' : 'Place' } })
  }
  app.applyWorkspace()
  let now = 0, waiting = true
  const tasks = []
  win.StarMapAndroidBridge = {}
  win.performance.now = () => (now += 5)
  win.navigator.scheduling = { isInputPending: () => waiting }
  win.scheduler = { postTask(fn, opts) {
    assert.equal(opts.priority, 'user-blocking')
    tasks.push(fn)
    return Promise.resolve()
  } }
  app.openCommandPalette('No match')
  const interrupted = app.getCommandPaletteState()
  assert.equal(interrupted.scanning, true)
  assert.equal(tasks.length, 0)
  waiting = false
  app.openCommandPalette('No match either')
  assert.ok(app.getCommandPaletteState().scannedRows > interrupted.scannedRows)
  const oldSearch = app.whenCommandSearchIdle()
  app.openCommandPalette('Last')
  assert.equal(tasks.length, 2)
  const before = app.getCommandPaletteState().scannedRows
  // At five milliseconds per tick, allow up to four chunks on a miss.
  // Layer transitions also consume time in this clock.
  assert.ok(before > 0 && before <= 4 * 1024)
  tasks.shift()()
  await oldSearch
  assert.equal(app.getCommandPaletteState().scannedRows, before)
  tasks.shift()()
  const advanced = app.getCommandPaletteState().scannedRows - before
  assert.ok(advanced > 0 && advanced <= 4 * 1024)
  const state = await app.whenCommandSearchIdle()
  assert.equal(tasks.length, 0)
  assert.equal(state.totalHits, 1)
  assert.equal(document.querySelector('[data-cmd-jump-entry]').dataset.cmdJumpEntry, 'place-11999')
})

test('Android bounds priority continuations for a large miss and still yields to input', async () => {
  const { window: win, app, workspace } = await bootMapHost()
  const layerId = 'long-scan'
  workspace.rows.layers.set(layerId, { layerId, displayName: 'Places', fields: [{ key: 'f_title', type: 'text' }] })
  for (let i = 0; i < 16000; i++) {
    const entryId = 'long-' + i
    workspace.rows.entries.set(entryId, { entryId, layerId, values: { f_title: 'Place' } })
  }
  app.applyWorkspace()
  let now = 0, waiting = false
  const tasks = []
  win.StarMapAndroidBridge = {}
  win.performance.now = () => (now += 5)
  win.navigator.scheduling = { isInputPending: () => waiting }
  win.scheduler = { postTask(fn) { tasks.push(fn); return Promise.resolve() } }
  app.openCommandPalette('missing')
  for (let i = 0; i < 2; i++) {
    assert.equal(tasks.length, 1)
    const before = app.getCommandPaletteState().scannedRows
    tasks.shift()()
    const advanced = app.getCommandPaletteState().scannedRows - before
    assert.ok(advanced > 0 && advanced <= 4096)
  }
  assert.ok(app.getCommandPaletteState().scanning)
  assert.equal(tasks.length, 0)
  app.openCommandPalette('another miss')
  assert.equal(tasks.length, 1)
  waiting = true
  tasks.shift()()
  assert.equal(tasks.length, 0)
  app.openCommandPalette('')
  assert.equal(app.getCommandPaletteState().totalHits, 0)
})

test('Android cold search can paint a sparse hit, cancel a query and finish an empty result', async () => {
  const { window: win, app, workspace, document } = await bootMapHost()
  const layerId = 'films'
  workspace.rows.layers.set(layerId, { layerId, displayName: 'Films',
    fields: [{ key: 'f_title', type: 'text' }, { key: 'alias', type: 'text' }] })
  for (let i = 0; i < 10000; ++i) {
    const entryId = 'film-' + i
    workspace.rows.entries.set(entryId, { entryId, layerId, values: {
      f_title: i === 9999 ? 'Last cinema' : 'Cinema', alias: i % 9999 === 0 ? 'Old port' : ''
    } })
  }
  app.applyWorkspace()
  win.StarMapAndroidBridge = {}
  let elapsed = 0
  win.performance.now = () => (elapsed += 6)
  app.openCommandPalette('Old port')
  const preview = app.getCommandPaletteState()
  assert.equal(preview.scanning, true)
  assert.equal(preview.totalHits, 1)
  assert.ok(preview.scannedRows < 10000)
  const cancelled = app.whenCommandSearchIdle()
  app.openCommandPalette('Unavailable cinema')
  const pendingMiss = app.getCommandPaletteState()
  assert.equal(pendingMiss.scanning, true)
  assert.equal(pendingMiss.totalHits, 0)
  assert.equal(document.querySelectorAll('#cmd-results button[data-cmd-jump-entry]').length, 0)
  const superseded = app.whenCommandSearchIdle()
  app.openCommandPalette('Last cinema')
  await cancelled
  await superseded
  const last = await app.whenCommandSearchIdle()
  assert.equal(last.totalHits, 1)
  assert.equal(last.scanning, false)
  assert.equal(last.query, 'Last cinema')
  // This query is unrelated to the previous prefix and needs the whole
  // layer. Once idle, a 10k library should not pay for another cold scan.
  app.openCommandPalette('Old port')
  const repeat = app.getCommandPaletteState()
  assert.equal(repeat.scanning, false)
  assert.equal(repeat.totalHits, 2)
  const input = document.getElementById('cmd-input')
  let selected = 0
  input.select = () => { selected++ }
  app.openCommandPalette('')
  input.value = 'Not present'
  input.dispatchEvent({ type: 'input', target: input })
  const empty = await app.whenCommandSearchIdle()
  assert.equal(empty.totalHits, 0)
  assert.equal(empty.query, 'Not present')
  assert.equal(empty.scannedRows, empty.totalRows)
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(selected, 0)
  app.openCommandPalette('Old port')
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 2)
  app.setReadableFields(layerId, ['f_title'])
  app.openCommandPalette('Old port')
  const revoked = await app.whenCommandSearchIdle()
  assert.equal(revoked.totalHits, 0)
  assert.equal(revoked.scanning, false)
  assert.equal(revoked.scannedRows, revoked.totalRows)
  assert.equal(document.getElementById('cmd-results').dataset.cmdScanning, '0')
})

test('a stale idle callback cannot restore a prior field grant or hide a reloaded edit', async () => {
  const { window: win, app, workspace } = await bootMapHost()
  const callbacks = new Map()
  let next = 0
  win.requestIdleCallback = fn => { callbacks.set(++next, fn); return next }
  win.cancelIdleCallback = id => callbacks.delete(id)
  const layerId = 'idle-check'
  workspace.rows.layers.set(layerId, { layerId, displayName: 'Archive',
    fields: [{ key: 'f_title', type: 'text' }, { key: 'alias', type: 'text' }] })
  for (let i = 0; i < 6000; i++) {
    const entryId = 'row-' + i
    workspace.rows.entries.set(entryId, { entryId, layerId, values: { f_title: 'Archive', alias: 'old name' } })
  }
  app.applyWorkspace()
  const stale = Array.from(callbacks.values()).at(-1)
  assert.equal(typeof stale, 'function')
  const idle = { timeRemaining: () => 30 }
  app.setReadableFields(layerId, ['f_title'])
  assert.equal(callbacks.size, 0)
  stale(idle)
  assert.equal(app.searchScopedRecords('old name', 'my_library').hits.length, 0)
  app.setReadableFields(layerId, null)
  app.applyWorkspace()
  for (let i = 0; callbacks.size && i < 10; i++) {
    const [id, fn] = callbacks.entries().next().value
    callbacks.delete(id)
    fn(idle)
  }
  assert.equal(callbacks.size, 0)
  const row = workspace.rows.entries.get('row-0')
  workspace.rows.entries.set(row.entryId, { ...row, values: { ...row.values, alias: 'edited title' } })
  app.applyWorkspace()
  app.openCommandPalette('edited title')
  assert.equal((await app.whenCommandSearchIdle()).totalHits, 1)
  app.revokeLayerAccess(layerId)
  assert.equal(app.searchScopedRecords('edited title', 'my_library').hits.length, 0)
})
