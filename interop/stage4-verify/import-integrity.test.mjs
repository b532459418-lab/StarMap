import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost, SyntheticFile } from './map-host-test-harness.mjs'

function makeCsv(count, prefix = '地点') {
  const lines = ['title,lat,lon,city,architect']
  for (let i = 1; i <= count; i++) {
    lines.push(`${prefix}-${i},${(35 + i * 0.001).toFixed(4)},${(139 + i * 0.001).toFixed(4)},City-${i},Arch-${i}`)
  }
  return lines.join('\n')
}

test('Q1-1: editing 1 of 4 rows, invalid input, or clearing text immediately invalidates batch and blocks stale commit', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host
  app.openImportModal('file')

  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  // Parse 4 valid rows
  paste.value = makeCsv(4, '四行原稿')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 4)

  // Edit 1 row without re-parsing -> must invalidate immediately
  paste.value = makeCsv(4, '四行原稿').replace('四行原稿-2', '四行已改-2')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  assert.equal(commitBtn.disabled, true, 'editing input must disable commit immediately')
  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 0, 'stale preview rows must clear immediately')
  const staleRes = await app.commitImportedFilePreview()
  assert.equal(Number(staleRes) || 0, 0, 'programmatic commit of invalidated batch must write 0 rows')
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse edited 4 rows -> valid again
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 4)

  // Mutate textarea value WITHOUT input event -> pre-commit re-validation must still catch it
  paste.value = paste.value.replace('四行原稿-3', '未触发事件改动-3')
  const silentMutationRes = await app.commitImportedFilePreview()
  assert.equal(Number(silentMutationRes) || 0, 0, 'pre-commit re-validation must catch silent textarea mutation')
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse valid 4 rows, then replace with invalid JSON and click parse -> must invalidate immediately
  paste.value = makeCsv(4, '有效四行')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  paste.value = '{broken json'
  parseBtn.click()
  assert.equal(commitBtn.disabled, true, 'parse failure must immediately disable commit')
  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 0)
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse valid 4 rows, then clear textarea -> must invalidate immediately
  paste.value = makeCsv(4, '清空前四行')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  paste.value = '   '
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, true, 'empty input must invalidate batch')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse final valid 4 rows -> commit saves ONCE with updated titles
  paste.value = makeCsv(4, '四行原稿').replace('四行原稿-2', '四行已改-2')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  const written = await app.commitImportedFilePreview()
  assert.equal(written, 4)
  const titles = [...workspace.rows.entries.values()].map(e => e.values.f_title)
  assert.equal(titles.length, 4)
  assert.ok(titles.includes('四行已改-2'))
  assert.ok(!titles.includes('四行原稿-2'))
})

test('Q1-2: switching target layer, changing CSV column selection, or switching source immediately invalidates batch', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host
  const layerB = host.window.StarMapWorkspace.instantiate({ layerId: 'layer-b', displayName: '目标层B' }, 'architecture')
  await workspace.save([layerB], [])
  app.applyWorkspace()

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  // Parse on default layer ("custom:private"), then switch active layer to "layer-b"
  paste.value = makeCsv(4, '换层测试')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)

  app.setActiveLayer('layer-b')
  assert.equal(commitBtn.disabled, true, 'switching layer must invalidate previously parsed batch')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse on layer-b, verify CSV column selection binding
  paste.value = makeCsv(4, '列选择测试')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)

  const archColCheckbox = document.querySelector('#imp-file-columns input[data-imp-col="architect"]')
  assert.ok(archColCheckbox, 'CSV column selector must render checkboxes for detected headers')
  archColCheckbox.checked = false
  archColCheckbox.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(commitBtn.disabled, true, 'changing column selection must immediately invalidate batch')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 0)

  // Re-parse with updated column selection -> commit writes to layer-b without excluded column
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  const committed = await app.commitImportedFilePreview()
  assert.equal(committed, 4)
  const savedEntries = [...workspace.rows.entries.values()]
  assert.equal(savedEntries.length, 4)
  assert.ok(savedEntries.every(e => e.layerId === 'layer-b'))
  assert.ok(savedEntries.every(e => e.values.architect === undefined), 'excluded CSV column must not be written')

  // Switch source: parse valid CSV, then switch to invalid file -> old CSV batch must be invalidated
  app.openImportModal('file')
  paste.value = makeCsv(3, '切源前')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  assert.equal(commitBtn.disabled, false)
  await app.handleImportDataFile(new SyntheticFile('{not valid geojson', 'bad.geojson', { type: 'application/json' }))
  assert.equal(commitBtn.disabled, true, 'switching to a failing source must invalidate old batch')
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 4)
})

test('Q1-3: out-of-order async file reads and modal close/reopen discard stale responses', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host
  app.openImportModal('file')

  const slowFileA = new SyntheticFile(makeCsv(4, '慢文件A'), 'slow-a.csv', { type: 'text/csv', readDelayMs: 60 })
  const fastFileB = new SyntheticFile(makeCsv(2, '快文件B'), 'fast-b.csv', { type: 'text/csv', readDelayMs: 5 })

  const pA = app.handleImportDataFile(slowFileA)
  const pB = app.handleImportDataFile(fastFileB)
  await Promise.all([pA, pB])

  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 2, 'later fast file must win over earlier slow file')
  const committed = await app.commitImportedFilePreview()
  assert.equal(committed, 2)
  const titles = [...workspace.rows.entries.values()].map(e => e.values.f_title)
  assert.deepEqual(titles.sort(), ['快文件B-1', '快文件B-2'])

  // Close & reopen while an async read is in flight -> slow read must be discarded
  app.openImportModal('file')
  const slowFileC = new SyntheticFile(makeCsv(3, '退出前C'), 'slow-c.csv', { type: 'text/csv', readDelayMs: 50 })
  const pC = app.handleImportDataFile(slowFileC)
  document.querySelector('[data-close-modal="modal-import"]').click()
  app.openImportModal('file')
  await pC

  assert.equal(document.getElementById('btn-imp-file-commit').disabled, true, 'read from before close/reopen must be discarded')
  assert.equal(document.querySelectorAll('#imp-file-preview .imp-preview-row').length, 0)
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)
  assert.equal(workspace.rows.entries.size, 2)
})

test('Q1-4: double-click, re-entry, ambiguous receipt, and retry never duplicate records and save valid batch once', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host

  let writeCount = 0
  let releaseFirstWrite = null
  const origStorage = workspace.storage.bind(workspace)

  // Case A: double-click & re-entry while first save is in flight (bounded wait + finally release)
  const pendingResolvers = []
  workspace.storage = async (change, page) => {
    if (change) {
      writeCount++
      await new Promise(resolve => { pendingResolvers.push(resolve) })
    }
    return origStorage(change, page)
  }

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  paste.value = makeCsv(4, '防双击')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  document.getElementById('btn-imp-parse-text').click()

  const firstAttempt = app.commitImportedFilePreview()
  const secondAttempt = app.commitImportedFilePreview()
  document.getElementById('btn-imp-file-commit').click()
  try {
    const deadline = Date.now() + 2000
    while (pendingResolvers.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 5))
    }
    assert.ok(pendingResolvers.length >= 1, 'first write should be in flight')
  } finally {
    while (pendingResolvers.length > 0) pendingResolvers.shift()()
  }
  const [r1, r2] = await Promise.all([firstAttempt, secondAttempt])
  assert.equal(r1, 4)
  assert.equal(Number(r2) || 0, 0, 'concurrent second commit must be ignored')
  assert.equal(writeCount, 1, 'storage write must happen exactly once')
  assert.equal(workspace.rows.entries.size, 4)

  // Re-entry after commit already succeeded
  const r3 = await app.commitImportedFilePreview()
  assert.equal(Number(r3) || 0, 0)
  assert.equal(writeCount, 1)

  // Case B: ambiguous receipt (disk actually committed, but receipt timed out / dropped)
  let ambiguousWriteCount = 0
  let droppedOnce = false
  workspace.storage = async (change, page) => {
    if (change) {
      ambiguousWriteCount++
      const res = await origStorage(change, page)
      if (!droppedOnce) {
        droppedOnce = true
        throw new Error('未收到本机存储确认，请重新打开核对')
      }
      return res
    }
    return origStorage(change, page)
  }

  app.openImportModal('file')
  paste.value = makeCsv(4, '回执不明')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  document.getElementById('btn-imp-parse-text').click()

  const firstUnknown = await app.commitImportedFilePreview()
  assert.equal(Number(firstUnknown) || 0, 0, 'ambiguous receipt must not falsely report success before verification')
  assert.equal(ambiguousWriteCount, 1)

  // Retry after ambiguous receipt must verify persisted rows instead of writing duplicates
  const verifiedRetry = await app.commitImportedFilePreview()
  assert.equal(verifiedRetry, 4, 'retrying after ambiguous receipt should reconcile the already-committed 4 rows')
  assert.equal(ambiguousWriteCount, 1, 'must NOT issue a second write when disk already persisted the planned entryIds')
  assert.equal(workspace.rows.entries.size, 8, 'total entries must be 4 + 4 = 8 with zero duplicates')

  // Case C: genuine pre-commit failure -> retry writes ONCE with same planned IDs
  let transientWriteCount = 0
  let failedOnce = false
  workspace.storage = async (change, page) => {
    if (change) {
      transientWriteCount++
      if (!failedOnce) {
        failedOnce = true
        throw new Error('temporary storage busy')
      }
    }
    return origStorage(change, page)
  }

  app.openImportModal('file')
  paste.value = makeCsv(3, '失败重试')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  document.getElementById('btn-imp-parse-text').click()

  const failedAttempt = await app.commitImportedFilePreview()
  assert.equal(Number(failedAttempt) || 0, 0)
  const retrySuccess = await app.commitImportedFilePreview()
  assert.equal(retrySuccess, 3)
  assert.equal(transientWriteCount, 2)
  assert.equal(workspace.rows.entries.size, 11)
})

test('Q2: 61 rows full pagination, cross-page selection, invert, exact 58 write after unchecking 1/60/61, cancel writes 0, no source retention', async () => {
  const host = await bootMapHost()
  const { document, app, workspace, localStorageBacking } = host

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')
  const commitBtn = document.getElementById('btn-imp-file-commit')

  paste.value = makeCsv(61, '分页点')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()

  // Must paginate all 61 rows (not silently truncate to 60!)
  const pageInfo = document.getElementById('imp-file-page-info')
  assert.ok(pageInfo, 'pagination status control must exist')
  const nextBtn = document.getElementById('btn-imp-file-next')
  const prevBtn = document.getElementById('btn-imp-file-prev')
  const invertBtn = document.getElementById('btn-imp-file-invert')
  assert.ok(nextBtn && prevBtn && invertBtn, 'pagination and invert controls must exist')

  // Walk through all pages and verify all 61 indices (0..60) are reachable
  const seenIndices = new Set()
  while (true) {
    for (const cb of document.querySelectorAll('#imp-file-preview input[data-imp-idx]')) {
      seenIndices.add(Number(cb.getAttribute('data-imp-idx')))
    }
    if (nextBtn.disabled) break
    nextBtn.click()
  }
  assert.equal(seenIndices.size, 61, 'every single row 0..60 must be viewable across pages')
  assert.ok(seenIndices.has(0) && seenIndices.has(59) && seenIndices.has(60))

  // Helper to navigate to the page containing global index `targetIdx`
  const gotoIndex = targetIdx => {
    while (!prevBtn.disabled) prevBtn.click()
    while (true) {
      const cb = document.querySelector(`#imp-file-preview input[data-imp-idx="${targetIdx}"]`)
      if (cb) return cb
      assert.equal(nextBtn.disabled, false, `index ${targetIdx} must be reachable`)
      nextBtn.click()
    }
  }

  // Uncheck row 1 (idx 0), row 60 (idx 59), row 61 (idx 60) across pages
  const cb1 = gotoIndex(0)
  cb1.click()
  assert.equal(cb1.checked, false)

  const cb60 = gotoIndex(59)
  cb60.click()
  assert.equal(cb60.checked, false)

  const cb61 = gotoIndex(60)
  cb61.click()
  assert.equal(cb61.checked, false)

  // Return to page 1 and confirm cross-page selection stayed preserved
  const cb1Again = gotoIndex(0)
  assert.equal(cb1Again.checked, false, 'row 1 must stay unchecked after paging away and back')
  assert.match(document.getElementById('imp-file-summary').textContent, /58/)

  // Invert selection: 58 -> 3 selected (rows 1, 60, 61); invert again -> back to 58
  invertBtn.click()
  assert.match(document.getElementById('imp-file-summary').textContent, /3/)
  assert.equal(gotoIndex(0).checked, true)
  assert.equal(gotoIndex(59).checked, true)
  assert.equal(gotoIndex(60).checked, true)
  invertBtn.click()
  assert.match(document.getElementById('imp-file-summary').textContent, /58/)

  // Cancel must write 0 rows and NOT retain import source
  document.querySelector('[data-close-modal="modal-import"]').click()
  assert.equal(workspace.rows.entries.size, 0, 'canceling import must write 0 records')
  assert.equal(paste.value, '', 'canceling import must clear raw source text')
  assert.equal(commitBtn.disabled, true)
  assert.equal(Number(await app.commitImportedFilePreview()) || 0, 0)

  // Reopen, parse 61 rows again, uncheck 1, 60, 61, commit -> exact 58 written
  app.openImportModal('file')
  paste.value = makeCsv(61, '实写点')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()
  gotoIndex(0).click()
  gotoIndex(59).click()
  gotoIndex(60).click()

  const written = await app.commitImportedFilePreview()
  assert.equal(written, 58, 'must write exactly 58 records after unchecking rows 1, 60, and 61')
  const savedTitles = new Set([...workspace.rows.entries.values()].map(e => e.values.f_title))
  assert.equal(savedTitles.size, 58)
  assert.equal(savedTitles.has('实写点-1'), false)
  assert.equal(savedTitles.has('实写点-60'), false)
  assert.equal(savedTitles.has('实写点-61'), false)
  assert.equal(savedTitles.has('实写点-2'), true)
  assert.equal(savedTitles.has('实写点-59'), true)

  // Source must NOT be retained after commit (in DOM or localStorage)
  assert.equal(paste.value, '', 'raw import text must be cleared after commit')
  for (const val of localStorageBacking.values()) {
    assert.equal(String(val).includes('实写点-1'), false, 'raw import source must not be persisted in localStorage')
  }
})

test('Q2-2: cross-page unplaced and conflict/review stats include last-page items without auto-merging same-address distinct records', async () => {
  const host = await bootMapHost()
  const { document, app, workspace } = host

  // Seed 1 existing record in active layer so target-layer overlap is also exercised
  await workspace.save([], [{
    entryId: 'existing-1',
    layerId: 'custom:private',
    values: { f_title: '既有地标', f_point: { lat: 35.5000, lon: 139.5000, precision: 'exact' }, f_status: 'visited' },
  }])
  app.applyWorkspace()

  // Build 61 rows where:
  // - Row 1 (page 1): placed at 35.1000, 139.1000 (same address as Row 61 on last page, different title!)
  // - Row 2 (page 1): unplaced (empty lat/lon)
  // - Row 60 (page 3): same coordinates as existing-1 (35.5000, 139.5000) with distinct title
  // - Row 61 (LAST page, page 4): different record at SAME coordinates as Row 1 (35.1000, 139.1000)
  // - Plus Row 61 is on the last page; also make Row 59 unplaced on page 3!
  const lines = ['title,lat,lon,note']
  for (let i = 1; i <= 61; i++) {
    if (i === 1) lines.push('同址一楼书店,35.1000,139.1000,首层书店')
    else if (i === 2) lines.push('待补坐标站点A,,,首页待定位')
    else if (i === 59) lines.push('待补坐标站点B,,,末段待定位')
    else if (i === 60) lines.push('既有地标旁咖啡馆,35.5000,139.5000,同址不同店')
    else if (i === 61) lines.push('同址三楼展厅,35.1000,139.1000,末页同址不同记录')
    else lines.push(`独立地点-${i},${(36 + i * 0.01).toFixed(4)},${(140 + i * 0.01).toFixed(4)},正常`)
  }

  app.openImportModal('file')
  const paste = document.getElementById('import-data-paste')
  paste.value = lines.join('\n')
  paste.dispatchEvent({ type: 'input', bubbles: true })
  document.getElementById('btn-imp-parse-text').click()

  // On page 1 (before ever paging to page 4), full-batch AND selected stats MUST already report:
  // - unplaced: 2 total / 2 selected (row 2 + row 59)
  // - conflicts/needs review: 3 total / 3 selected (row 1, row 60, row 61)
  const stInitial = app.getImportState('file')
  assert.equal(stInitial.total, 61)
  assert.equal(stInitial.selected, 61)
  assert.equal(stInitial.unplaced, 2)
  assert.equal(stInitial.selectedUnplaced, 2)
  assert.equal(stInitial.reviewCount, 3)
  assert.equal(stInitial.selectedReviewCount, 3)

  const summaryText = document.getElementById('imp-file-summary').textContent
  assert.match(summaryText, /待定位：全批 2 条 \/ 已选 2 条/)
  assert.match(summaryText, /冲突\/需检查：全批 3 条 \/ 已选 3 条/)
  assert.match(summaryText, /依据：.*坐标重合/)
  assert.match(summaryText, /不自动合并或剔除/)

  // Navigate to LAST page (page 4) and verify row 61 has review badge and unchecking updates selectedReviewCount
  const nextBtn = document.getElementById('btn-imp-file-next')
  while (!nextBtn.disabled) nextBtn.click()
  const row61El = document.querySelector('#imp-file-preview [data-imp-row="60"]')
  assert.ok(row61El, 'row 61 must render on the last page')
  assert.equal(row61El.getAttribute('data-imp-review'), '1', 'row 61 must be marked needsReview')
  assert.ok(row61El.querySelector('.imp-review-badge'), 'row 61 must show review badge with judgment basis')

  const cb61 = row61El.querySelector('input[data-imp-idx="60"]')
  cb61.click()
  assert.equal(app.getImportState('file').reviewCount, 3, 'full-batch review count stays 3')
  assert.equal(app.getImportState('file').selectedReviewCount, 2, 'selected review count drops to 2')

  // Re-check row 61 -> BOTH same-address distinct records (row 1 & row 61) MUST persist without auto-merge
  cb61.click()
  assert.equal(app.getImportState('file').selectedReviewCount, 3)
  const written = await app.commitImportedFilePreview()
  assert.equal(written, 61, 'all 61 distinct records (including same-address records) must be saved without auto-merge/drop')
  const savedTitles = [...workspace.rows.entries.values()].map(e => e.values.f_title)
  assert.ok(savedTitles.includes('同址一楼书店'))
  assert.ok(savedTitles.includes('同址三楼展厅'))
  assert.ok(savedTitles.includes('既有地标旁咖啡馆'))
  assert.equal(workspace.rows.entries.size, 62)
})
