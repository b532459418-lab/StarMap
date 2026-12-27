import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking, SyntheticFile } from './map-host-test-harness.mjs'

function sha256Hex(u8) {
  return createHash('sha256').update(u8).digest('hex')
}

// 4 rows: 2 film titles (2 rows each) across 2 duplicated locations
const FOUR_ROW_FILM_CSV = [
  'title,lat,lon,city,film',
  '中环半山扶梯,22.2827,114.1549,香港,片名一',
  '重庆大厦,22.2966,114.1726,香港,片名一',
  '中环半山扶梯,22.2827,114.1549,香港,片名二',
  '重庆大厦,22.2966,114.1726,香港,片名二',
].join('\n')

test('O2-G1-1: create-field column destination persists schema + 4 distinct rows, survives reopen (2/2 hits), CSV round-trip into empty layer keeps 4/4 titles, no merge, no source retention', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  paste.value = FOUR_ROW_FILM_CSV
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)

  // Every column has an explicit pre-import destination explanation in DOM
  const plan = app.getImportColumnPlan()
  assert.equal(plan.length, 5)
  for (const col of ['title', 'lat', 'lon', 'city', 'film']) {
    const descEl = document.querySelector(`#imp-file-columns [data-imp-col-desc="${col}"]`)
    assert.ok(descEl && descEl.textContent.trim().length > 0, `column ${col} must show pre-import destination`)
  }
  const filmPlan = plan.find(p => p.column === 'film')
  assert.equal(filmPlan.mode, 'create')
  assert.equal(filmPlan.newFieldKey, 'film')
  assert.equal(filmPlan.newFieldType, 'text')

  // Changing column choice must immediately invalidate old confirmation
  const filmModeSel = document.querySelector('#imp-file-columns select[data-imp-col-mode="film"]')
  assert.ok(filmModeSel, 'film column mode selector must exist')
  filmModeSel.value = 'preserve_raw'
  filmModeSel.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(commitBtn.disabled, true, 'changing column disposition must invalidate previous confirmation')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0, 'invalidated batch must not commit')
  assert.equal(workspace.rows.entries.size, 0)

  // Switch back to create -> still invalidated until re-parsed
  const filmModeSel2 = document.querySelector('#imp-file-columns select[data-imp-col-mode="film"]')
  filmModeSel2.value = 'create'
  filmModeSel2.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(commitBtn.disabled, true)

  // Re-parse and commit: 4 distinct records (2 duplicate locations NOT merged) + new field saved together
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  const st = app.getImportState('file')
  assert.equal(st.total, 4)
  assert.equal(st.reviewCount, 4, 'all 4 rows share duplicated locations and are flagged without merging')

  const written = await app.commitImportedFilePreview()
  assert.equal(written, 4)
  assert.equal(workspace.rows.entries.size, 4, 'same-location records must not be merged')
  assert.equal(paste.value, '', 'source CSV must not be retained in DOM after commit')
  for (const val of localStorageBacking.values()) {
    assert.equal(String(val).includes('中环半山扶梯'), false, 'source CSV must not be retained in localStorage')
  }
  for (const row of workspace.rows.entries.values()) {
    assert.equal('_sourceFile' in row.values, false)
    assert.equal('_rawCsv' in row.values, false)
  }

  // Reopen from persisted IndexedDB -> verify schema + 2 hits per film title
  const reopened = await bootMapHost({ idbBacking, localStorageBacking })
  const activeLayer = reopened.app.getActiveLayer()
  const persistedFilmField = activeLayer.fields.find(f => f.key === 'film')
  assert.ok(persistedFilmField, 'newly created film field must persist across reopen')
  assert.equal(persistedFilmField.type, 'text')
  assert.equal(reopened.workspace.rows.entries.size, 4)

  const hit1 = reopened.app.searchScopedRecords('片名一', 'current_layer')
  const hit2 = reopened.app.searchScopedRecords('片名二', 'current_layer')
  assert.equal(hit1.hits.length, 2, '片名一 must hit 2 rows after reopen')
  assert.equal(hit2.hits.length, 2, '片名二 must hit 2 rows after reopen')

  // Also verify via LayerIndex UI search input
  const searchInput = reopened.document.getElementById('search-input')
  searchInput.value = '片名一'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(reopened.document.querySelectorAll('#place-list .place-mini').length, 2)
  searchInput.value = '片名二'
  searchInput.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(reopened.document.querySelectorAll('#place-list .place-mini').length, 2)
  searchInput.value = ''
  searchInput.dispatchEvent({ type: 'input', bubbles: true })

  // Export CSV -> create an empty layer -> re-import CSV -> verify 4/4 film titles preserved
  const exportedCsv = reopened.app.exportActiveLayer('csv')
  assert.ok(exportedCsv.includes('film'))
  assert.ok(exportedCsv.includes('片名一'))
  assert.ok(exportedCsv.includes('片名二'))

  const emptyLayer = reopened.window.StarMapWorkspace.instantiate({ layerId: 'custom:empty-roundtrip', displayName: '空层回导测试' }, 'blank')
  await reopened.workspace.save([emptyLayer], [])
  reopened.app.applyWorkspace()
  reopened.app.setActiveLayer('custom:empty-roundtrip')
  assert.equal(reopened.app.getLayerRecords('custom:empty-roundtrip').length, 0)

  reopened.app.openImportModal('file')
  const paste2 = reopened.document.getElementById('import-data-paste')
  paste2.value = exportedCsv
  paste2.dispatchEvent({ type: 'input', bubbles: true })
  reopened.document.getElementById('btn-imp-parse-text').click()
  const reimportedCount = await reopened.app.commitImportedFilePreview()
  assert.equal(reimportedCount, 4, 'CSV re-import into empty layer must keep all 4 rows without merging same locations')

  const roundtripRecs = reopened.app.getLayerRecords('custom:empty-roundtrip')
  assert.equal(roundtripRecs.length, 4)
  const filmsInEmpty = Array.from(roundtripRecs, r => r.values.film).sort()
  assert.deepEqual(filmsInEmpty, ['片名一', '片名一', '片名二', '片名二'], '4/4 film titles must survive CSV round-trip into empty layer')
})

test('O2-G1-2: map-to-existing same-type field rejects incompatible types, invalidates on change, survives reopen (2/2), and CSV round-trip keeps 4/4', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { document, app, workspace } = host

  // Create cinema layer which already has text field `production` (影片名称) + integer/number field `release_year`
  const cinemaLayer = host.window.StarMapWorkspace.instantiate({ layerId: 'custom:cinema-map', displayName: '影视建筑映射层' }, 'cinema')
  cinemaLayer.fields.push({ key: 'release_year', label: { 'zh-Hans': '上映年份' }, type: 'integer', required: false, searchable: true })
  await workspace.save([cinemaLayer], [])
  app.applyWorkspace()
  app.setActiveLayer('custom:cinema-map')

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  paste.value = FOUR_ROW_FILM_CSV
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)

  // Check compatible targets for `film` (text): includes `production` (text), excludes `release_year` (integer)
  const filmColPlan = app.getImportColumnPlan().find(p => p.column === 'film')
  assert.ok(filmColPlan.compatibleTargets.some(t => t.key === 'production'), 'same-type text field production must be offered')
  assert.equal(filmColPlan.compatibleTargets.some(t => t.key === 'release_year'), false, 'incompatible integer field must NOT be offered for text column')

  // Forcing an incompatible type mapping must fail validation and block commit
  app.setImportColumnDisposition('film', { mode: 'map', targetFieldKey: 'release_year' })
  assert.equal(commitBtn.disabled, true)
  const badRes = parseBtn.click()
  void badRes
  assert.equal(commitBtn.disabled, true, 'incompatible mapping must keep commit disabled')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 0)

  // Map `film` -> existing same-type field `production`
  app.setImportColumnDisposition('film', { mode: 'map', targetFieldKey: 'production' })
  assert.equal(commitBtn.disabled, true, 'switching mapping target must invalidate old batch')
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)

  const written = await app.commitImportedFilePreview()
  assert.equal(written, 4)
  assert.equal(workspace.rows.layers.get('custom:cinema-map').fields.some(f => f.key === 'film'), false, 'mapping to existing field must not create duplicate film field')

  // Reopen -> 2 hits each for 片名一 and 片名二
  const reopened = await bootMapHost({ idbBacking })
  reopened.app.setActiveLayer('custom:cinema-map')
  assert.equal(reopened.app.searchScopedRecords('片名一', 'current_layer').hits.length, 2)
  assert.equal(reopened.app.searchScopedRecords('片名二', 'current_layer').hits.length, 2)

  // Export CSV -> re-import into empty layer -> 4/4 preserved
  const exportedCsv = reopened.app.exportActiveLayer('csv')
  assert.ok(exportedCsv.includes('production'))
  const emptyLayer = reopened.window.StarMapWorkspace.instantiate({ layerId: 'custom:empty-map-rt', displayName: '映射回导空层' }, 'blank')
  await reopened.workspace.save([emptyLayer], [])
  reopened.app.applyWorkspace()
  reopened.app.setActiveLayer('custom:empty-map-rt')

  reopened.app.openImportModal('file')
  const paste2 = reopened.document.getElementById('import-data-paste')
  paste2.value = exportedCsv
  paste2.dispatchEvent({ type: 'input', bubbles: true })
  reopened.document.getElementById('btn-imp-parse-text').click()
  assert.equal(await reopened.app.commitImportedFilePreview(), 4)
  const filmsBack = Array.from(reopened.app.getLayerRecords('custom:empty-map-rt'), r => r.values.production).sort()
  assert.deepEqual(filmsBack, ['片名一', '片名一', '片名二', '片名二'])
})

test('O2-G1-3: preserve_raw remains retrievable after reopen, ignore discards, unhandled/empty-header/extra-column never silently drop', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { document, app, workspace } = host

  const ignoreLayer = host.window.StarMapWorkspace.instantiate({ layerId: 'custom:ignore-layer', displayName: '忽略测试层' }, 'blank')
  await workspace.save([ignoreLayer], [])
  app.applyWorkspace()

  // A. preserve_raw on default layer
  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  paste.value = FOUR_ROW_FILM_CSV
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  app.setImportColumnDisposition('film', { mode: 'preserve_raw' })
  assert.equal(commitBtn.disabled, true)
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  assert.equal(await app.commitImportedFilePreview(), 4)

  // Reopen: film is NOT a schema field, yet 片名一 and 片名二 are still retrievable (2 hits each)
  const reopened = await bootMapHost({ idbBacking })
  const layerAfter = reopened.app.getActiveLayer()
  assert.equal(layerAfter.fields.some(f => f.key === 'film'), false, 'preserve_raw must not add schema field')
  assert.equal(reopened.app.searchScopedRecords('片名一', 'current_layer').hits.length, 2, 'preserve_raw must stay searchable/retrievable')
  assert.equal(reopened.app.searchScopedRecords('片名二', 'current_layer').hits.length, 2)
  const firstRec = reopened.app.getLayerRecords()[0]
  assert.ok(firstRec.values._preservedRaw && firstRec.values._preservedRaw.film)
  reopened.app.selectEntry(firstRec.entryId, true)
  assert.match(reopened.document.getElementById('detail-story').textContent, /保留原文.*film/)

  // B. ignore on ignoreLayer -> values discarded
  reopened.app.setActiveLayer('custom:ignore-layer')
  reopened.app.openImportModal('file')
  const paste2 = reopened.document.getElementById('import-data-paste')
  const parseBtn2 = reopened.document.getElementById('btn-imp-parse-text')
  const commitBtn2 = reopened.document.getElementById('btn-imp-file-commit')
  paste2.value = FOUR_ROW_FILM_CSV
  paste2.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn2.click()
  reopened.app.setImportColumnDisposition('film', { mode: 'ignore' })
  assert.equal(commitBtn2.disabled, true)
  parseBtn2.click()
  assert.equal(commitBtn2.disabled, false)
  assert.equal(await reopened.app.commitImportedFilePreview(), 4)
  assert.equal(reopened.app.searchScopedRecords('片名一', 'current_layer').hits.length, 0, 'ignored column must be discarded')
  assert.equal(reopened.app.searchScopedRecords('片名二', 'current_layer').hits.length, 0)
  for (const r of reopened.app.getLayerRecords('custom:ignore-layer')) {
    assert.equal(r.values.film, undefined)
    assert.equal(r.values._preservedRaw, undefined)
  }

  // C. unhandled column (`unassigned`) must block commit, never silently drop
  reopened.app.openImportModal('file')
  paste2.value = FOUR_ROW_FILM_CSV
  paste2.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn2.click()
  reopened.app.setImportColumnDisposition('film', { mode: 'unassigned' })
  parseBtn2.click()
  assert.equal(commitBtn2.disabled, true, 'unhandled column must block commit')
  assert.equal(Number(await reopened.app.commitImportedFilePreview()) || 0, 0)
  assert.equal(reopened.app.getLayerRecords('custom:ignore-layer').length, 4)

  // D. Malformed silent-drop traps: empty header with data & extra trailing column with data & duplicate headers
  const silentDropTraps = [
    'title,,cost\n样片,FilmA,FilmB',
    'title,film\n样片,FilmA,FilmB',
    'title,film,film\n样片,FilmA,FilmB',
  ]
  for (const trapCsv of silentDropTraps) {
    paste2.value = trapCsv
    paste2.dispatchEvent({ type: 'input', bubbles: true })
    parseBtn2.click()
    assert.equal(commitBtn2.disabled, true, `silent-drop CSV must block commit: ${trapCsv}`)
    assert.equal(Number(await reopened.app.commitImportedFilePreview()) || 0, 0)
    const statusText = reopened.document.getElementById('imp-file-status').textContent
    assert.ok(statusText.length > 0, 'error banner must explain blocked silent-drop condition')
  }

  // E. Legal empty cells still parse cleanly
  paste2.value = 'title,lat,lon,film\n无坐标建筑,,,片名一'
  paste2.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn2.click()
  assert.equal(commitBtn2.disabled, false, 'legal empty cells must remain valid')
})

test('O2-G1-4: CSV pre-export warns about relations & attachments; full backup losslessly restores relations & attachments into empty library', async () => {
  const sourceIdb = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking: sourceIdb })
  const { document, app, workspace } = host

  const filmsLayer = {
    layerId: 'custom:films',
    displayName: '影片目录',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '片名' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false, searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point', required: false },
    ],
    reverseLink: { sourceLayerId: 'custom:arch-films', fieldKey: 'film_ref' },
  }
  const archLayer = {
    layerId: 'custom:arch-films',
    displayName: '电影建筑关系层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '建筑名' }, type: 'text', required: true, searchable: true },
      { key: 'film_ref', label: { 'zh-Hans': '关联影片' }, type: 'relation', targetLayerId: 'custom:films', required: false, searchable: true },
      { key: 'docs', label: { 'zh-Hans': '附件资料' }, type: 'attachment', required: false, searchable: false },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false, searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point', required: false },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', required: false, searchable: true },
    ],
  }

  const origBytesA = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4, 5, 6, 7, 8, 0xFF, 0xD9])
  const origBytesB = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 9, 8, 7, 6])
  const origShaA = sha256Hex(origBytesA)
  const origShaB = sha256Hex(origBytesB)
  const coverUrlA = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

  await workspace.save([filmsLayer, archLayer], [
    { entryId: 'film-1', layerId: 'custom:films', values: { f_title: '片名一', f_status: 'visited' } },
    { entryId: 'film-2', layerId: 'custom:films', values: { f_title: '片名二', f_status: 'visited' } },
    {
      entryId: 'arch-1',
      layerId: 'custom:arch-films',
      values: {
        f_title: '中环半山扶梯',
        film_ref: 'film-1',
        docs: [{ mediaId: 'att-a', name: 'escalator-plan.jpg', size: origBytesA.byteLength }],
        f_status: 'visited',
        f_point: { lat: 22.2827, lon: 114.1549, precision: 'exact' },
        _blocks: [{ id: 'blk-1', type: 'paragraph', text: '雨夜镜头机位笔记' }],
        _repeatable: [{ recordId: 'rep-1', date: '2026-05-01', title: '首次踩点', metric: '5分', note: '光线极佳' }],
      },
    },
    {
      entryId: 'arch-2',
      layerId: 'custom:arch-films',
      values: {
        f_title: '重庆大厦',
        film_ref: 'film-2',
        docs: [{ mediaId: 'att-b', name: 'facade-sketch.png', size: origBytesB.byteLength }],
        f_status: 'queued',
        f_point: { lat: 22.2966, lon: 114.1726, precision: 'exact' },
      },
    },
  ])
  await workspace.saveMedia('arch-1', { dataUrl: coverUrlA }, {
    mediaId: 'att-a',
    name: 'escalator-plan.jpg',
    type: 'image/jpeg',
    size: origBytesA.byteLength,
    sha256: origShaA,
    blob: new Blob([origBytesA], { type: 'image/jpeg' }),
  })
  await workspace.saveMedia('arch-2', null, {
    mediaId: 'att-b',
    name: 'facade-sketch.png',
    type: 'image/png',
    size: origBytesB.byteLength,
    sha256: origShaB,
    blob: new Blob([origBytesB], { type: 'image/png' }),
  })
  await app.loadPhotos(false)
  app.applyWorkspace()
  app.setActiveLayer('custom:arch-films')

  // 1. Pre-export CSV warning modal and backup-tab loss notice must explain relation & attachment limits
  app.openImportModal('backup')
  const tabNotice = document.getElementById('imp-csv-loss-notice').textContent
  assert.match(tabNotice, /关联关系/)
  assert.match(tabNotice, /附件/)

  const report = await app.openCsvExportWarningModal('custom:arch-films')
  assert.equal(report.canRepresentRelations, false)
  assert.equal(report.canRepresentAttachments, false)
  assert.equal(report.relationLinkCount, 2)
  assert.equal(report.photoCount, 1)
  assert.equal(report.originalCount, 2)
  assert.equal(report.attachmentFieldItemCount, 2)
  assert.equal(document.getElementById('modal-csv-export-warn').classList.contains('open'), true)
  assert.match(document.getElementById('csv-warn-summary').textContent, /关联关系（2 条）/)
  assert.match(document.getElementById('csv-warn-list').textContent, /原始附件 2 个/)
  document.getElementById('btn-csv-warn-cancel').click()
  assert.equal(document.getElementById('modal-csv-export-warn').classList.contains('open'), false)

  // 2. Export Full Backup (.starmap.json v2)
  const backupJson = await app.exportFullBackup()
  const parsedRaw = JSON.parse(backupJson)
  assert.equal(parsedRaw.format, 'starmap-local-backup-v2')
  assert.equal(parsedRaw.relations.length, 2)
  assert.equal(parsedRaw.attachments.photos.length, 1)
  assert.equal(parsedRaw.attachments.originals.length, 2)

  // 3. Boot a BRAND-NEW empty StarMap workspace & restore via real Backup file restore flow
  const freshIdb = createFakeIndexedDbBacking()
  const freshStorage = new Map()
  const freshHost = await bootMapHost({ idbBacking: freshIdb, localStorageBacking: freshStorage })
  freshHost.app.openImportModal('backup')

  const staged = await freshHost.app.handleBackupRestoreFile(
    new SyntheticFile(backupJson, 'StarMap-Backup-test.starmap.json', { type: 'application/json' }),
  )
  assert.equal(staged.ok, true)
  assert.equal(freshHost.document.getElementById('imp-backup-restore-panel').hidden, false)
  assert.equal(freshHost.document.getElementById('btn-bak-restore-commit').disabled, false)
  assert.match(freshHost.document.getElementById('imp-backup-restore-summary').textContent, /关联关系 2 条/)
  assert.match(freshHost.document.getElementById('imp-backup-restore-summary').textContent, /原始附件 2 个/)

  const restoreRes = await freshHost.app.commitBackupRestore()
  assert.equal(restoreRes.ok, true)
  assert.equal(restoreRes.relationsRestored, 2)
  assert.equal(restoreRes.photosRestored, 1)
  assert.equal(restoreRes.originalsRestored, 2)

  // 4. Reopen the restored workspace from disk and verify relations + attachments byte-for-byte
  const reopenedRestored = await bootMapHost({ idbBacking: freshIdb, localStorageBacking: freshStorage })
  const restoredFilms = reopenedRestored.workspace.rows.layers.get('custom:films')
  const restoredArch = reopenedRestored.workspace.rows.layers.get('custom:arch-films')
  assert.ok(restoredFilms && restoredArch, 'both related layers must survive backup restore + reopen')
  assert.equal(restoredFilms.reverseLink.sourceLayerId, 'custom:arch-films')
  assert.equal(restoredArch.fields.find(f => f.key === 'film_ref').targetLayerId, 'custom:films')

  const rec1 = reopenedRestored.workspace.rows.entries.get('arch-1')
  const rec2 = reopenedRestored.workspace.rows.entries.get('arch-2')
  assert.equal(rec1.values.film_ref, 'film-1')
  assert.equal(rec2.values.film_ref, 'film-2')
  assert.equal(rec1.values._blocks[0].text, '雨夜镜头机位笔记')
  assert.equal(rec1.values._repeatable[0].title, '首次踩点')
  assert.equal(rec1.values.docs[0].name, 'escalator-plan.jpg')

  // Relation display & unified search resolve linked film title in restored workspace!
  reopenedRestored.app.setActiveLayer('custom:arch-films')
  reopenedRestored.app.selectEntry('arch-1', true)
  assert.match(reopenedRestored.document.getElementById('detail-story').textContent, /片名一/)
  assert.equal(reopenedRestored.app.searchScopedRecords('片名一', 'current_layer').hits.length, 1)
  assert.equal(reopenedRestored.app.searchScopedRecords('片名二', 'current_layer').hits.length, 1)
  const searchBox = reopenedRestored.document.getElementById('search-input')
  searchBox.value = '片名一'
  searchBox.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(reopenedRestored.document.querySelectorAll('#place-list .place-mini').length, 1)
  searchBox.value = '片名二'
  searchBox.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(reopenedRestored.document.querySelectorAll('#place-list .place-mini').length, 1)
  searchBox.value = ''
  searchBox.dispatchEvent({ type: 'input', bubbles: true })

  // Cover photo & original attachment binaries restored identically
  assert.equal(reopenedRestored.app.getLocalPhoto('arch-1'), coverUrlA)
  const restoredOriginals = await reopenedRestored.workspace.originals()
  assert.equal(restoredOriginals.length, 2)
  const restA = restoredOriginals.find(o => o.mediaId === 'att-a')
  const restB = restoredOriginals.find(o => o.mediaId === 'att-b')
  assert.ok(restA && restB)
  const restBytesA = new Uint8Array(await restA.blob.arrayBuffer())
  const restBytesB = new Uint8Array(await restB.blob.arrayBuffer())
  assert.deepEqual(Array.from(restBytesA), Array.from(origBytesA))
  assert.deepEqual(Array.from(restBytesB), Array.from(origBytesB))
  assert.equal(sha256Hex(restBytesA), origShaA)
  assert.equal(sha256Hex(restBytesB), origShaB)

  // Backup source file not retained in localStorage
  for (const val of freshStorage.values()) {
    assert.equal(String(val).includes('StarMap-Backup-test.starmap.json'), false)
  }
})
