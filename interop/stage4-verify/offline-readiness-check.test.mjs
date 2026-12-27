import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking, SyntheticFile } from './map-host-test-harness.mjs'

function sha256Hex(u8) {
  return createHash('sha256').update(u8).digest('hex')
}

function buildSyntheticPhotoJpeg(index, { payloadSalt = 'offline' } = {}) {
  const buf = new ArrayBuffer(1280)
  const u8 = new Uint8Array(buf)
  const dv = new DataView(buf)
  const le = true

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) u8[off + i] = str.charCodeAt(i)
    u8[off + str.length] = 0
  }
  const writeRational = (off, num, den) => {
    dv.setUint32(off, num, le)
    dv.setUint32(off + 4, den, le)
  }

  dv.setUint16(0, 0xFFD8, false)
  dv.setUint16(2, 0xFFE1, false)
  const app1LenPos = 4
  writeStr(6, 'Exif')
  u8[11] = 0

  const tiff = 12
  dv.setUint16(tiff, 0x4949, false)
  dv.setUint16(tiff + 2, 0x002A, le)
  dv.setUint32(tiff + 4, 8, le)

  let dataCursor = 160
  const allocAscii = str => {
    const start = dataCursor
    writeStr(tiff + start, str)
    dataCursor += str.length + 1
    return { offset: start, len: str.length + 1 }
  }
  const allocDms = dms => {
    const start = dataCursor
    for (let i = 0; i < 3; i++) writeRational(tiff + start + i * 8, Math.round(dms[i] * 100), 100)
    dataCursor += 24
    return start
  }

  const makeLoc = allocAscii('StarMapCam')
  const modelLoc = allocAscii(`Field-${String(index).padStart(2, '0')}`)
  const dateLoc = allocAscii(`2026:06:${String(((index - 1) % 28) + 1).padStart(2, '0')} 09:30:00`)
  const latOff = allocDms([31, 10 + (index % 25), (index * 1.2) % 59])
  const lonOff = allocDms([121, 20 + (index % 25), (index * 1.4) % 59])

  const writeIfdEntry = (off, tag, type, count, valOrOff, inlineAscii) => {
    dv.setUint16(off, tag, le)
    dv.setUint16(off + 2, type, le)
    dv.setUint32(off + 4, count, le)
    if (inlineAscii) writeStr(off + 8, inlineAscii)
    else dv.setUint32(off + 8, valOrOff, le)
  }

  dv.setUint16(tiff + 8, 4, le)
  writeIfdEntry(tiff + 10, 0x010F, 2, makeLoc.len, makeLoc.offset)
  writeIfdEntry(tiff + 22, 0x0110, 2, modelLoc.len, modelLoc.offset)
  writeIfdEntry(tiff + 34, 0x8769, 4, 1, 70)
  writeIfdEntry(tiff + 46, 0x8825, 4, 1, 96)
  dv.setUint32(tiff + 58, 0, le)

  dv.setUint16(tiff + 70, 1, le)
  writeIfdEntry(tiff + 72, 0x9003, 2, dateLoc.len, dateLoc.offset)
  dv.setUint32(tiff + 84, 0, le)

  dv.setUint16(tiff + 96, 4, le)
  writeIfdEntry(tiff + 98, 0x0001, 2, 2, 0, 'N')
  writeIfdEntry(tiff + 110, 0x0002, 5, 3, latOff)
  writeIfdEntry(tiff + 122, 0x0003, 2, 2, 0, 'E')
  writeIfdEntry(tiff + 134, 0x0004, 5, 3, lonOff)
  dv.setUint32(tiff + 146, 0, le)

  const app1End = tiff + dataCursor
  dv.setUint16(app1LenPos, app1End - app1LenPos, false)

  const tag = `${payloadSalt.padEnd(8, '_')}:${String(index).padStart(4, '0')}:` + 'Z'.repeat(48)
  const comBytes = Buffer.from(tag, 'ascii')
  dv.setUint16(app1End, 0xFFFE, false)
  dv.setUint16(app1End + 2, comBytes.length + 2, false)
  u8.set(comBytes, app1End + 4)
  const eoiPos = app1End + 4 + comBytes.length
  dv.setUint16(eoiPos, 0xFFD9, false)
  return new Uint8Array(buf.slice(0, eoiPos + 2))
}

function makeSyntheticPhotoFiles(count, { prefix = 'photo', payloadSalt = 'offline' } = {}) {
  const list = []
  for (let i = 1; i <= count; i++) {
    const bytes = buildSyntheticPhotoJpeg(i, { payloadSalt })
    const name = `${prefix}-${String(i).padStart(2, '0')}.jpg`
    const file = new SyntheticFile(bytes, name, {
      type: 'image/jpeg',
      lastModified: 1710000000000 + i * 1000,
    })
    list.push({ index: i, name, bytes, sha256: sha256Hex(bytes), file })
  }
  return list
}

function dispatchKey(document, key, { shiftKey = false } = {}) {
  const ev = {
    type: 'keydown',
    key,
    shiftKey,
    bubbles: true,
    defaultPrevented: false,
    _stopped: false,
    _immediateStopped: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this._stopped = true },
    stopImmediatePropagation() { this._stopped = true; this._immediateStopped = true },
  }
  document.dispatchEvent(ev)
  return ev
}

function isInside(container, node) {
  let cur = node
  while (cur) {
    if (cur === container) return true
    cur = cur.parentElement
  }
  return false
}

async function waitForCondition(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise(r => setTimeout(r, 5))
  }
  return predicate()
}

test('Offline pre-departure check catches 21/22 originals even when 22 records & 22 thumbnails exist, and same-session retry reaches 22/22 without duplicating records', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host

  const fieldLayer = host.window.StarMapWorkspace.instantiate(
    { layerId: 'layer-coastal', displayName: '沿海建筑考察' },
    'architecture',
  )
  await workspace.save([fieldLayer], [])
  app.applyWorkspace()
  app.setActiveLayer('layer-coastal')

  const photos22 = makeSyntheticPhotoFiles(22, { prefix: 'site', payloadSalt: 'coast22' })
  // Fail ONLY original write for site-22.jpg (all 22 records and all 22 thumbnails succeed!)
  let failPhoto22Original = true
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (failPhoto22Original && storeName === 'originals' && value && value.name === 'site-22.jpg') {
      throw new Error('Simulated original write failure on #22')
    }
  }

  const photoSavedEvents = []
  host.window.addEventListener('starmap:photo-saved', ev => photoSavedEvents.push(ev.detail))

  app.openImportModal('photos')
  await app.handleImportPhotoFiles(photos22.map(p => p.file))
  await app.commitImportedPhotoPreview(true)

  assert.equal(workspace.rows.entries.size, 22, 'all 22 records persisted')
  assert.equal((await workspace.photos()).length, 22, 'all 22 thumbnails persisted')
  assert.equal((await workspace.originals()).length, 21, 'only 21 originals persisted')
  assert.equal(photoSavedEvents.length, 21, 'starmap:photo-saved must only fire for the 21 persisted originals')

  // Open Backup tab and inspect offline pre-departure readiness
  app.openImportModal('backup')
  const beforeRetry = await app.inspectOfflineReadiness()

  assert.equal(beforeRetry.scope.accessible, true)
  assert.equal(beforeRetry.scope.layerId, 'layer-coastal')
  assert.equal(beforeRetry.scope.layerName, '沿海建筑考察')
  assert.equal(beforeRetry.scope.excludesOtherLayers, true)
  assert.equal(beforeRetry.scope.excludesInaccessibleLayers, true)

  // Three separate statuses: records available, originals INCOMPLETE (21/22), basemap unverified
  assert.equal(beforeRetry.records.status, 'available')
  assert.equal(beforeRetry.records.savedCount, 22)

  assert.equal(beforeRetry.originals.status, 'incomplete', '22 thumbnails & 22 records must NEVER fake originals ready')
  assert.equal(beforeRetry.originals.hasExpectedManifest, true)
  assert.equal(beforeRetry.originals.expectedCount, 22)
  assert.equal(beforeRetry.originals.savedCount, 21)
  assert.equal(beforeRetry.originals.missingCount, 1)
  assert.equal(beforeRetry.originals.thumbnailsCount, 22)
  assert.equal(beforeRetry.originals.thumbnailsWithoutOriginalCount, 1)
  assert.equal(beforeRetry.originals.retryableHandleCount, 1)
  assert.equal(beforeRetry.originals.needsReselectCount, 0)
  assert.equal(beforeRetry.originals.missingItems.length, 1)
  assert.equal(beforeRetry.originals.missingItems[0].fileName, 'site-22.jpg')
  assert.equal(beforeRetry.originals.missingItems[0].hasThumbnail, true)

  assert.equal(beforeRetry.basemap.offlineDetailReady, false)
  assert.equal(beforeRetry.basemap.cloudReady, false)
  assert.equal(beforeRetry.actions.canRetryOriginals, true)
  assert.equal(beforeRetry.actions.canReselectOriginals, true)

  // DOM renders check scope, missing count, thumbnail warning, and actionable Retry + Reselect buttons
  assert.match(document.getElementById('offline-check-scope').textContent, /沿海建筑考察/)
  const origRow = document.getElementById('offline-check-originals')
  assert.equal(origRow.getAttribute('data-offline-status'), 'incomplete')
  assert.equal(origRow.getAttribute('data-offline-missing'), '1')
  assert.match(origRow.textContent, /21\/22/)
  assert.match(origRow.textContent, /缺 1 份/)
  assert.match(origRow.textContent, /缩略图/)
  assert.match(origRow.textContent, /site-22\.jpg/)
  const fullCardZh = document.getElementById('imp-offline-readiness').textContent
  assert.equal(/文件句柄|SHA-256|\bL0\b|110m|PMTiles/i.test(fullCardZh), false, 'foreground card copy should stay plain-language without technical jargon')
  const retryBtn = document.getElementById('btn-offline-retry-originals')
  assert.ok(retryBtn, 'same-session missing original with handle must offer actionable Retry button')

  // Clear fault and trigger Retry directly via the offline readiness UI button
  failPhoto22Original = false
  const entryPutsBefore = idbBacking.counts.putsByStore.get('entries') || 0
  retryBtn.click()
  await waitForCondition(() => document.getElementById('offline-check-originals')?.getAttribute('data-offline-status') === 'ready')

  assert.equal(idbBacking.counts.putsByStore.get('entries') || 0, entryPutsBefore, 'retry must write 0 duplicate records')
  assert.equal(workspace.rows.entries.size, 22)
  assert.equal((await workspace.originals()).length, 22)
  assert.equal(photoSavedEvents.length, 22, 'starmap:photo-saved fires once for retried #22')

  const afterRetry = await app.inspectOfflineReadiness()
  assert.equal(afterRetry.originals.status, 'ready')
  assert.equal(afterRetry.originals.expectedCount, 22)
  assert.equal(afterRetry.originals.savedCount, 22)
  assert.equal(afterRetry.originals.missingCount, 0)
  assert.equal(afterRetry.originals.thumbnailsWithoutOriginalCount, 0)
  assert.equal(afterRetry.actions.canRetryOriginals, false)
  assert.equal(afterRetry.actions.canReselectOriginals, false)
  assert.match(document.getElementById('offline-check-originals').textContent, /22\/22|22 \/ 22/)
  assert.equal(document.getElementById('btn-offline-retry-originals'), null)
})

test('21/22 missing original survives reopen, rejects same-name/same-size decoy, recovers to 22/22 via reselect with 0 duplicate records, and persists across second reopen', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const photos22 = makeSyntheticPhotoFiles(22, { prefix: 'trip', payloadSalt: 'reopen22' })

  let fail22 = true
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (fail22 && storeName === 'originals' && value && value.name === 'trip-22.jpg') {
      throw new Error('Disk transient failure on #22 original')
    }
  }

  const host1 = await bootMapHost({ idbBacking, localStorageBacking })
  host1.app.openImportModal('photos')
  await host1.app.handleImportPhotoFiles(photos22.map(p => p.file))
  await host1.app.commitImportedPhotoPreview(true)
  assert.equal(host1.workspace.rows.entries.size, 22)
  assert.equal((await host1.workspace.photos()).length, 22)
  assert.equal((await host1.workspace.originals()).length, 21)

  // Clear fault and simulate full app restart (all in-memory File handles lost)
  fail22 = false
  idbBacking.hooks.beforePut = null
  const host2 = await bootMapHost({ idbBacking, localStorageBacking })
  const savedAfterReopen = []
  host2.window.addEventListener('starmap:photo-saved', ev => savedAfterReopen.push(ev.detail))

  host2.app.openImportModal('backup')
  const reopenedReport = await host2.app.inspectOfflineReadiness()
  assert.equal(reopenedReport.records.savedCount, 22)
  assert.equal(reopenedReport.originals.status, 'incomplete')
  assert.equal(reopenedReport.originals.expectedCount, 22)
  assert.equal(reopenedReport.originals.savedCount, 21)
  assert.equal(reopenedReport.originals.missingCount, 1)
  assert.equal(reopenedReport.originals.thumbnailsCount, 22)
  assert.equal(reopenedReport.originals.retryableHandleCount, 0)
  assert.equal(reopenedReport.originals.needsReselectCount, 1)
  assert.equal(reopenedReport.actions.canRetryOriginals, false)
  assert.equal(reopenedReport.actions.canReselectOriginals, true)
  assert.equal(host2.document.getElementById('btn-offline-retry-originals'), null)
  assert.ok(host2.document.getElementById('btn-offline-reselect-originals'))

  // Handle-less retry refuses to fabricate persistence
  const noHandleRetry = await host2.app.retryPendingPhotoMedia({ layerId: 'custom:private' })
  assert.equal(noHandleRetry.ok, false)
  assert.equal(noHandleRetry.needsReselect, true)
  assert.equal(noHandleRetry.missingHandleCount, 1)
  assert.equal((await host2.workspace.originals()).length, 21)

  // Same-name, same-byte-length decoy MUST be rejected
  const decoyBytes = buildSyntheticPhotoJpeg(22, { payloadSalt: 'DECOY022' })
  assert.equal(decoyBytes.byteLength, photos22[21].bytes.byteLength)
  assert.notEqual(sha256Hex(decoyBytes), photos22[21].sha256)
  const decoyFile = new SyntheticFile(decoyBytes, 'trip-22.jpg', {
    type: 'image/jpeg',
    lastModified: photos22[21].file.lastModified,
  })
  const decoyRes = await host2.app.reselectPendingPhotoMedia([decoyFile], {
    layerId: 'custom:private',
    fromOfflineCheck: true,
  })
  assert.equal(decoyRes.matchedCount, 0)
  assert.equal(decoyRes.mismatchedCount, 1)
  assert.equal(decoyRes.remainingCount, 1)
  assert.equal((await host2.app.inspectOfflineReadiness()).originals.savedCount, 21)

  // Reselecting all 22 photos fills ONLY #22, ignores 21 already saved, writes 0 duplicate records
  const entryPutsBefore = idbBacking.counts.putsByStore.get('entries') || 0
  const reselectRes = await host2.app.reselectPendingPhotoMedia(photos22.map(p => p.file), {
    layerId: 'custom:private',
    fromOfflineCheck: true,
  })
  assert.equal(idbBacking.counts.putsByStore.get('entries') || 0, entryPutsBefore, 'reselect must write 0 duplicate records')
  assert.equal(reselectRes.ok, true)
  assert.equal(reselectRes.matchedCount, 1)
  assert.equal(reselectRes.ignoredAlreadySavedCount, 21)
  assert.equal(reselectRes.remainingCount, 0)
  assert.equal(savedAfterReopen.length, 1)
  assert.equal(host2.workspace.rows.entries.size, 22)
  assert.equal((await host2.workspace.originals()).length, 22)

  const readyReport = await host2.app.inspectOfflineReadiness()
  assert.equal(readyReport.originals.status, 'ready')
  assert.equal(readyReport.originals.expectedCount, 22)
  assert.equal(readyReport.originals.savedCount, 22)
  assert.equal(readyReport.originals.missingCount, 0)

  // Second restart still confirms 22/22 durably with verified SHA-256 digests
  const host3 = await bootMapHost({ idbBacking, localStorageBacking })
  const persistedReport = await host3.app.inspectOfflineReadiness()
  assert.equal(persistedReport.records.savedCount, 22)
  assert.equal(persistedReport.originals.status, 'ready')
  assert.equal(persistedReport.originals.expectedCount, 22)
  assert.equal(persistedReport.originals.savedCount, 22)
  assert.equal(persistedReport.originals.missingCount, 0)

  // Full backup restore into an empty library preserves 22/22 expected & verified originals
  const backupJson = await host3.app.exportFullBackup()
  const freshHost = await bootMapHost({ idbBacking: createFakeIndexedDbBacking(), localStorageBacking: new Map() })
  const restoreRes = await freshHost.app.restoreFullBackupJson(backupJson, 'trip-backup.starmap.json')
  assert.equal(restoreRes.ok, true)
  assert.equal(restoreRes.originalsRestored, 22)
  const restoredReadiness = await freshHost.app.inspectOfflineReadiness()
  assert.equal(restoredReadiness.originals.status, 'ready')
  assert.equal(restoredReadiness.originals.expectedCount, 22)
  assert.equal(restoredReadiness.originals.savedCount, 22)
  assert.equal(restoredReadiness.originals.missingCount, 0)
})

test('Offline check strictly isolates current layer from other layers and revoked/inaccessible layers during inspect and recovery', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host

  const layerA = host.window.StarMapWorkspace.instantiate({ layerId: 'layer-a', displayName: '图层甲' }, 'travel')
  const layerB = host.window.StarMapWorkspace.instantiate({ layerId: 'layer-b', displayName: '图层乙' }, 'travel')
  const layerC = host.window.StarMapWorkspace.instantiate({ layerId: 'layer-c', displayName: '受限图层丙' }, 'travel')
  await workspace.save([layerA, layerB, layerC], [])
  app.applyWorkspace()

  const photosA = makeSyntheticPhotoFiles(22, { prefix: 'alpha', payloadSalt: 'layerAAA' })
  const photosB = makeSyntheticPhotoFiles(4, { prefix: 'beta', payloadSalt: 'layerBBB' })
  const photosC = makeSyntheticPhotoFiles(3, { prefix: 'gamma', payloadSalt: 'layerCCC' })

  const failNames = new Set(['alpha-22.jpg', 'beta-03.jpg', 'beta-04.jpg', 'gamma-03.jpg'])
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (storeName === 'originals' && value && failNames.has(value.name)) {
      throw new Error('Simulated per-layer original failure: ' + value.name)
    }
  }

  // Import into Layer A (21/22), Layer B (2/4), Layer C (2/3)
  app.setActiveLayer('layer-a')
  app.openImportModal('photos')
  await app.handleImportPhotoFiles(photosA.map(p => p.file))
  await app.commitImportedPhotoPreview(true)

  app.setActiveLayer('layer-b')
  app.openImportModal('photos')
  await app.handleImportPhotoFiles(photosB.map(p => p.file))
  await app.commitImportedPhotoPreview(true)

  app.setActiveLayer('layer-c')
  app.openImportModal('photos')
  await app.handleImportPhotoFiles(photosC.map(p => p.file))
  await app.commitImportedPhotoPreview(true)

  // Clear write faults and reopen so handles are cleared, then revoke Layer C
  idbBacking.hooks.beforePut = null
  const reopened = await bootMapHost({ idbBacking, localStorageBacking })
  reopened.app.setActiveLayer('layer-a')
  reopened.app.revokeLayerAccess('layer-c')

  // Revoked layer MUST NOT appear in pending recovery or expected originals APIs
  assert.equal(reopened.app.getPendingPhotoRecovery().some(it => it.layerId === 'layer-c'), false)
  assert.equal(reopened.app.getExpectedPhotoOriginals('layer-c').length, 0)
  assert.equal(reopened.app.getExpectedPhotoOriginals().some(it => it.layerId === 'layer-c'), false)

  // Checking Layer A counts ONLY Layer A (22 records, 21/22 originals, 1 missing)
  reopened.app.openImportModal('backup')
  const reportA = await reopened.app.inspectOfflineReadiness()
  assert.equal(reportA.scope.layerId, 'layer-a')
  assert.equal(reportA.scope.otherAccessibleLayerCount, 2, 'only accessible other layers (default + layer-b), NOT revoked layer-c')
  assert.equal(reportA.records.savedCount, 22)
  assert.equal(reportA.originals.expectedCount, 22)
  assert.equal(reportA.originals.savedCount, 21)
  assert.equal(reportA.originals.missingCount, 1)
  assert.deepEqual(Array.from(reportA.originals.missingItems, it => it.fileName), ['alpha-22.jpg'])

  const cardText = reopened.document.getElementById('imp-offline-readiness').textContent
  assert.equal(cardText.includes('beta-03.jpg'), false, 'must not include other layer files')
  assert.equal(cardText.includes('gamma-03.jpg'), false, 'must not leak revoked layer files')
  assert.equal(cardText.includes('受限图层丙'), false, 'must not leak revoked layer name')

  // Explicitly checking revoked Layer C returns denied/inaccessible with zero leaked counts
  const reportC = await reopened.app.inspectOfflineReadiness({ layerId: 'layer-c', render: false })
  assert.equal(reportC.scope.accessible, false)
  assert.equal(reportC.records.status, 'inaccessible')
  assert.equal(reportC.records.savedCount, 0)
  assert.equal(reportC.originals.status, 'inaccessible')
  assert.equal(reportC.originals.expectedCount, null)
  assert.equal(reportC.originals.savedCount, 0)
  assert.equal(reportC.originals.missingCount, 0)
  assert.equal(reportC.originals.missingItems.length, 0)

  // Scoped reselect on Layer A passing files from A, B, and revoked C ONLY fills A's missing #22!
  const resA = await reopened.app.reselectPendingPhotoMedia(
    [photosA[21].file, photosB[2].file, photosC[2].file],
    { layerId: 'layer-a', fromOfflineCheck: true },
  )
  assert.equal(resA.ok, true)
  assert.equal(resA.matchedCount, 1)
  assert.equal(resA.unmatchedCount, 2, 'files from layer-b and revoked layer-c must not match into layer-a')
  assert.equal(resA.remainingCount, 0)

  const reportAAfter = await reopened.app.inspectOfflineReadiness({ layerId: 'layer-a' })
  assert.equal(reportAAfter.originals.status, 'ready')
  assert.equal(reportAAfter.originals.expectedCount, 22)
  assert.equal(reportAAfter.originals.savedCount, 22)
  assert.equal(reportAAfter.originals.missingCount, 0)

  // Layer B remained completely untouched (still 2/4, 2 missing)
  const reportB = await reopened.app.inspectOfflineReadiness({ layerId: 'layer-b', render: false })
  assert.equal(reportB.records.savedCount, 4)
  assert.equal(reportB.originals.expectedCount, 4)
  assert.equal(reportB.originals.savedCount, 2)
  assert.equal(reportB.originals.missingCount, 2)

  // Re-authorizing Layer C confirms its persisted manifest was preserved intact while revoked (still 2/3, 1 missing)
  reopened.app.setAuthorizedLayers(null)
  const reportCRestored = await reopened.app.inspectOfflineReadiness({ layerId: 'layer-c', render: false })
  assert.equal(reportCRestored.scope.accessible, true)
  assert.equal(reportCRestored.records.savedCount, 3)
  assert.equal(reportCRestored.originals.expectedCount, 3)
  assert.equal(reportCRestored.originals.savedCount, 2)
  assert.equal(reportCRestored.originals.missingCount, 1)
})

test('Without an expected manifest, originals check reports unverifiable without fabricating a denominator; basemap never fabricates cloud or detailed offline readiness', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { window, document, app, workspace } = host

  // 1) Empty layer without manifest -> unverifiable, expectedCount === null
  const emptyReport = await app.inspectOfflineReadiness()
  assert.equal(emptyReport.records.status, 'empty')
  assert.equal(emptyReport.records.savedCount, 0)
  assert.equal(emptyReport.originals.status, 'unverifiable')
  assert.equal(emptyReport.originals.hasExpectedManifest, false)
  assert.equal(emptyReport.originals.expectedCount, null)

  // 2) Seed 22 records + 22 thumbnails + 21 originals directly WITHOUT any expected manifest
  const manualLayer = window.StarMapWorkspace.instantiate({ layerId: 'layer-no-manifest', displayName: '无预期清单层' }, 'blank')
  const entries = []
  for (let i = 1; i <= 22; i++) {
    entries.push({
      entryId: `manual-${i}`,
      layerId: 'layer-no-manifest',
      values: {
        f_title: `手工地点-${i}`,
        f_status: 'visited',
        f_point: { lat: 35 + i * 0.01, lon: 139 + i * 0.01, precision: 'exact' },
      },
    })
  }
  await workspace.save([manualLayer], entries)
  for (let i = 1; i <= 22; i++) {
    const thumb = { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }
    const orig = i <= 21
      ? {
          mediaId: `manual-media-${i}`,
          name: `manual-${i}.jpg`,
          type: 'image/jpeg',
          size: 16,
          blob: new Blob([new Uint8Array(16).fill(i)], { type: 'image/jpeg' }),
        }
      : null
    await workspace.saveMedia(`manual-${i}`, thumb, orig)
  }
  await app.loadPhotos(false)
  app.applyWorkspace()
  app.setActiveLayer('layer-no-manifest')

  app.openImportModal('backup')
  const noManifestReport = await app.inspectOfflineReadiness()
  assert.equal(noManifestReport.records.status, 'available')
  assert.equal(noManifestReport.records.savedCount, 22)
  assert.equal(noManifestReport.originals.status, 'unverifiable', 'must report unverifiable when expected manifest is absent')
  assert.equal(noManifestReport.originals.hasExpectedManifest, false)
  assert.equal(noManifestReport.originals.expectedCount, null, 'must NOT fabricate a denominator from record count or stored count')
  assert.equal(noManifestReport.originals.savedCount, 21)
  assert.equal(noManifestReport.originals.thumbnailsCount, 22)
  assert.equal(noManifestReport.originals.thumbnailsWithoutOriginalCount, 1)

  const origCardText = document.getElementById('offline-check-originals').textContent
  assert.match(origCardText, /无法确认/)
  assert.match(origCardText, /没有预期照片清单/)
  assert.equal(/21\/22|21\/21|22\/22/.test(origCardText), false, 'DOM must not fabricate a fraction denominator')

  // 3) Photos imported with attachCovers=false also leave no expected manifest (never report 0/0 ready or fabricate N)
  const skippedLayer = window.StarMapWorkspace.instantiate({ layerId: 'layer-skip-orig', displayName: '跳过原件层' }, 'blank')
  await workspace.save([skippedLayer], [])
  app.applyWorkspace()
  app.setActiveLayer('layer-skip-orig')
  app.openImportModal('photos')
  await app.handleImportPhotoFiles(makeSyntheticPhotoFiles(3, { prefix: 'skip', payloadSalt: 'skipOrig' }).map(p => p.file))
  await app.commitImportedPhotoPreview(false)
  const skipReport = await app.inspectOfflineReadiness()
  assert.equal(skipReport.records.savedCount, 3)
  assert.equal(skipReport.originals.hasExpectedManifest, false)
  assert.equal(skipReport.originals.expectedCount, null)
  assert.equal(skipReport.originals.status, 'unverifiable')

  // 4) Basemap honesty across unconfigured, remote online, unverified local PMTiles, and L0 offline modes
  app.openImportModal('backup')
  const baseDefault = await app.inspectOfflineReadiness()
  assert.equal(baseDefault.basemap.status, 'unverified')
  assert.equal(baseDefault.basemap.offlineDetailReady, false)
  assert.equal(baseDefault.basemap.cloudReady, false)
  assert.equal(baseDefault.basemap.canSwitchToOffline, true)

  app.setBasemapConfig({ vectorTiles: ['https://tiles.example.invalid/{z}/{x}/{y}.pbf'], pmtilesUrl: '' })
  const baseOnline = await app.inspectOfflineReadiness()
  assert.equal(baseOnline.basemap.status, 'online_only_unverified')
  assert.equal(baseOnline.basemap.hasConfiguredOnlineSource, true)
  assert.equal(baseOnline.basemap.offlineDetailReady, false, 'must never fabricate offline readiness for online tiles')
  assert.equal(baseOnline.basemap.cloudReady, false, 'must never fabricate cloud basemap readiness')

  app.setBasemapConfig({ vectorTiles: [], pmtilesUrl: '/local/custom-region.pmtiles' })
  const baseLocalPath = await app.inspectOfflineReadiness()
  assert.equal(baseLocalPath.basemap.status, 'unverified')
  assert.equal(baseLocalPath.basemap.hasConfiguredLocalPmtiles, true)
  assert.equal(baseLocalPath.basemap.offlineDetailReady, false, 'unverified local PMTiles path must not claim detailed offline ready')
  assert.equal(baseLocalPath.basemap.cloudReady, false)

  // Provide synthetic built-in L0 world countries outline and switch to L0 offline via button
  window.STARMAP_WORLD_COUNTRIES = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { name: 'Synthetic' } }],
  }
  const switchBtn = document.getElementById('btn-offline-switch-basemap')
  assert.ok(switchBtn)
  switchBtn.click()
  await waitForCondition(() => document.getElementById('offline-check-basemap')?.getAttribute('data-offline-status') === 'l0_only')

  const baseOfflineL0 = await app.inspectOfflineReadiness()
  assert.equal(app.getBasemapState().basemap, 'offline')
  assert.equal(baseOfflineL0.basemap.status, 'l0_only')
  assert.equal(baseOfflineL0.basemap.l0OutlineAvailable, true)
  assert.equal(baseOfflineL0.basemap.offlineDetailReady, false, 'L0 coarse outlines must not claim street-level offline pack ready')
  assert.equal(baseOfflineL0.basemap.cloudReady, false)
  assert.equal(baseOfflineL0.basemap.canSwitchToOffline, false)
})

test('Bilingual zh/en switching, keyboard Tab/focus preservation, screen-reader announcements, and dismissed-recovery resilience', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const photos22 = makeSyntheticPhotoFiles(22, { prefix: 'kby', payloadSalt: 'i18na11y' })

  let fail22 = true
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (fail22 && storeName === 'originals' && value && value.name === 'kby-22.jpg') {
      throw new Error('Simulated original failure')
    }
  }

  const host1 = await bootMapHost({ idbBacking, localStorageBacking })
  host1.app.openImportModal('photos')
  await host1.app.handleImportPhotoFiles(photos22.map(p => p.file))
  await host1.app.commitImportedPhotoPreview(true)

  // Clear fault & reopen
  fail22 = false
  idbBacking.hooks.beforePut = null
  const host2 = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app } = host2

  // Open on Photos tab and dismiss the recovery banner; expected manifest must STILL detect 21/22!
  app.openImportModal('photos')
  const dismissBtn = document.getElementById('btn-imp-recovery-clear')
  assert.ok(dismissBtn)
  dismissBtn.click()
  assert.equal(app.getPendingPhotoRecovery().length, 0)

  // Switch to Backup tab
  document.getElementById('imp-tab-backup').click()
  const zhReport = await app.inspectOfflineReadiness()
  assert.equal(zhReport.originals.status, 'incomplete')
  assert.equal(zhReport.originals.expectedCount, 22)
  assert.equal(zhReport.originals.savedCount, 21)
  assert.equal(zhReport.originals.missingCount, 1)
  assert.match(document.getElementById('imp-offline-title').textContent, /离线出发前资料核对/)
  assert.match(document.getElementById('offline-check-scope').textContent, /当前图层 · 我的地图/)
  assert.equal(document.getElementById('offline-check-scope').textContent.includes('0 个图层'), false, 'must not show redundant 0 other layers text')
  assert.match(document.getElementById('btn-offline-reselect-originals').textContent, /重新选择原图/)

  // Switch live to English while modal is open
  app.setLocale('en')
  await waitForCondition(() => /Current layer ·/.test(document.getElementById('offline-check-scope').textContent))
  assert.match(document.getElementById('imp-offline-title').textContent, /Offline Pre-Departure Check/)
  assert.match(document.getElementById('btn-offline-recheck').textContent, /Re-check/)
  assert.match(document.getElementById('offline-check-scope').textContent, /Current layer ·/)
  assert.equal(document.getElementById('offline-check-scope').textContent.includes('0 other'), false, 'must not show redundant 0 other layers text in English')
  assert.match(document.getElementById('offline-check-originals').textContent, /21\/22/)
  assert.match(document.getElementById('btn-offline-reselect-originals').textContent, /Reselect Photos \(1\)/)
  assert.match(document.getElementById('offline-check-basemap').textContent, /Basemap|internet|offline/i)
  const fullCardEn = document.getElementById('imp-offline-readiness').textContent
  assert.equal(/file handle|SHA-256|\bL0\b|110m|PMTiles/i.test(fullCardEn), false, 'English foreground card copy should avoid technical jargon')

  // Keyboard Tab cycle inside Backup tab includes offline readiness buttons and stays trapped inside #modal-import
  const modal = document.getElementById('modal-import')
  const recheckBtn = document.getElementById('btn-offline-recheck')
  recheckBtn.focus()
  const visited = []
  for (let i = 0; i < 30; i++) {
    assert.equal(isInside(modal, document.activeElement), true, `Tab escaped modal on step ${i}`)
    if (visited.length > 0 && document.activeElement === visited[0]) break
    visited.push(document.activeElement.id || document.activeElement.tagName)
    dispatchKey(document, 'Tab')
  }
  assert.ok(visited.includes('btn-offline-recheck'))
  assert.ok(visited.includes('btn-offline-reselect-originals'))
  assert.ok(visited.includes('btn-offline-switch-basemap'))
  assert.ok(visited.includes('btn-bak-csv'))

  // Activating #btn-offline-switch-basemap removes that button on re-render -> focus safely moves to #btn-offline-recheck (not body!)
  const switchBtn = document.getElementById('btn-offline-switch-basemap')
  switchBtn.focus()
  switchBtn.click()
  await waitForCondition(() => !document.getElementById('btn-offline-switch-basemap'))
  assert.equal(isInside(modal, document.activeElement), true, 'focus must stay inside modal when action button disappears')
  assert.equal(document.activeElement.id, 'btn-offline-recheck')

  // Clicking #btn-offline-recheck announces assertive alert while 1 original is missing
  recheckBtn.click()
  await waitForCondition(() => document.getElementById('imp-live-alert').textContent.includes('Missing 1'))
  assert.match(document.getElementById('imp-live-alert').textContent, /Missing 1/)

  // Even though recovery banner was dismissed earlier, reselect hydrates missing #22 from expected manifest -> 22/22!
  const recoverAfterDismiss = await app.reselectPendingPhotoMedia([photos22[21].file], {
    layerId: 'custom:private',
    fromOfflineCheck: true,
  })
  assert.equal(recoverAfterDismiss.ok, true)
  assert.equal(recoverAfterDismiss.matchedCount, 1)
  assert.equal(host2.workspace.rows.entries.size, 22)
  assert.equal((await host2.workspace.originals()).length, 22)

  // Re-check now announces polite ready status (and clears assertive alert)
  recheckBtn.click()
  await waitForCondition(() => document.getElementById('imp-live-polite').textContent.includes('22/22'))
  assert.equal(document.getElementById('imp-live-alert').textContent, '')
  assert.match(document.getElementById('imp-live-polite').textContent, /22\/22/)

  // Switch back to zh-Hans and verify Chinese restored cleanly
  app.setLocale('zh-Hans')
  await waitForCondition(() => /已齐备（22\/22）/.test(document.getElementById('offline-check-originals').textContent))
  assert.match(document.getElementById('offline-check-originals').textContent, /已齐备（22\/22）/)
})

test('Detects post-save deleted original, 4-byte truncated blob with stale metadata, and mixed legacy thumbnail-only records without false ready', async () => {
  // Part A: Deleted original on disk after 2/2 -> detected as 1/2 incomplete after reopen -> reselect restores 2/2
  {
    const idbBacking = createFakeIndexedDbBacking()
    const localStorageBacking = new Map()
    const photos2 = makeSyntheticPhotoFiles(2, { prefix: 'gone', payloadSalt: 'goneOrig' })

    const host1 = await bootMapHost({ idbBacking, localStorageBacking })
    host1.app.openImportModal('photos')
    await host1.app.handleImportPhotoFiles(photos2.map(p => p.file))
    await host1.app.commitImportedPhotoPreview(true)
    assert.equal((await host1.workspace.originals()).length, 2)

    const origStore = idbBacking.databases.get('starmap_photos_db_v1').stores.get('originals')
    const targetOrig = [...origStore.rows.values()].find(o => o.name === 'gone-02.jpg')
    assert.ok(targetOrig)
    origStore.rows.delete(targetOrig.mediaId)

    const host2 = await bootMapHost({ idbBacking, localStorageBacking })
    host2.app.openImportModal('backup')
    const goneReport = await host2.app.inspectOfflineReadiness()
    assert.equal(goneReport.originals.status, 'incomplete')
    assert.equal(goneReport.originals.savedCount, 1)
    assert.equal(goneReport.originals.expectedCount, 2)
    assert.equal(goneReport.originals.missingCount, 1)
    assert.match(host2.document.getElementById('imp-offline-readiness').textContent, /1\/2/)

    const res = await host2.app.reselectPendingPhotoMedia([photos2[1].file], {
      layerId: 'custom:private',
      fromOfflineCheck: true,
    })
    assert.equal(res.ok, true)
    assert.equal(res.matchedCount, 1)
    assert.equal(host2.workspace.rows.entries.size, 2)

    const fixed = await host2.app.inspectOfflineReadiness()
    assert.equal(fixed.originals.status, 'ready')
    assert.equal(fixed.originals.savedCount, 2)
    assert.equal(fixed.originals.expectedCount, 2)
  }

  // Part B: Original blob truncated to 4 bytes while metadata keeps old size & sha256 -> MUST NOT report ready or skip on reselect!
  {
    const idbBacking = createFakeIndexedDbBacking()
    const localStorageBacking = new Map()
    const photos2 = makeSyntheticPhotoFiles(2, { prefix: 'short', payloadSalt: 'trunc004' })

    const host1 = await bootMapHost({ idbBacking, localStorageBacking })
    host1.app.openImportModal('photos')
    await host1.app.handleImportPhotoFiles(photos2.map(p => p.file))
    await host1.app.commitImportedPhotoPreview(true)
    assert.equal((await host1.workspace.originals()).length, 2)

    const origStore = idbBacking.databases.get('starmap_photos_db_v1').stores.get('originals')
    const targetOrig = [...origStore.rows.values()].find(o => o.name === 'short-02.jpg')
    assert.ok(targetOrig && targetOrig.size > 100)
    // Truncate ONLY the blob to 4 bytes, preserving stale metadata `size` and `sha256`!
    origStore.rows.set(targetOrig.mediaId, { ...targetOrig, blob: targetOrig.blob.slice(0, 4) })

    const host2 = await bootMapHost({ idbBacking, localStorageBacking })
    host2.app.openImportModal('backup')
    const shortReport = await host2.app.inspectOfflineReadiness()
    assert.notEqual(shortReport.originals.status, 'ready', 'truncated 4-byte blob must NEVER report ready')
    assert.equal(shortReport.originals.status, 'incomplete')
    assert.equal(shortReport.originals.savedCount, 1)
    assert.equal(shortReport.originals.expectedCount, 2)
    assert.equal(shortReport.originals.missingCount, 1)
    assert.equal(shortReport.originals.damagedCount, 1)
    assert.equal(shortReport.originals.missingItems[0].damagedOnDisk, true)
    assert.match(host2.document.getElementById('imp-offline-readiness').textContent, /1\/2/)

    // Reselecting the intact #2 file MUST NOT skip it via stale sha256; it must overwrite and restore full bytes!
    const res = await host2.app.reselectPendingPhotoMedia([photos2[1].file], {
      layerId: 'custom:private',
      fromOfflineCheck: true,
    })
    assert.equal(res.ok, true)
    assert.equal(res.matchedCount, 1, 'truncated file must be recovered, not skipped as already saved')
    assert.equal(res.ignoredAlreadySavedCount, 0)
    assert.equal(host2.workspace.rows.entries.size, 2, '0 duplicate records')

    const fixedReport = await host2.app.inspectOfflineReadiness()
    assert.equal(fixedReport.originals.status, 'ready')
    assert.equal(fixedReport.originals.savedCount, 2)
    assert.equal(fixedReport.originals.missingCount, 0)

    // Reopen and verify byte-for-byte intact SHA-256 of both originals
    const host3 = await bootMapHost({ idbBacking, localStorageBacking })
    const finalOriginals = await host3.workspace.originals()
    assert.equal(finalOriginals.length, 2)
    const hashes = []
    for (const og of finalOriginals) {
      const bytes = new Uint8Array(await og.blob.arrayBuffer())
      assert.equal(bytes.byteLength, og.size)
      hashes.push(sha256Hex(bytes))
    }
    assert.deepEqual(hashes.sort(), photos2.map(p => p.sha256).sort())
  }

  // Part C: Mixed layer with 2/2 manifested originals intact PLUS 1 legacy record with thumbnail only (no manifest, no original)
  // MUST NOT falsely report whole-layer ready AND must NOT fabricate 2/3 from the thumbnail!
  {
    const idbBacking = createFakeIndexedDbBacking()
    const localStorageBacking = new Map()
    const photos2 = makeSyntheticPhotoFiles(2, { prefix: 'mix', payloadSalt: 'legacy02' })

    const host1 = await bootMapHost({ idbBacking, localStorageBacking })
    host1.app.openImportModal('photos')
    await host1.app.handleImportPhotoFiles(photos2.map(p => p.file))
    await host1.app.commitImportedPhotoPreview(true)

    const active = host1.app.getActiveLayer()
    await host1.workspace.save([], [{
      layerId: active.layerId,
      entryId: 'legacy-thumb-only',
      title: '旧版缩略图记录',
      values: { f_title: '旧版缩略图记录', f_status: 'visited' },
    }])
    const sampleThumb = (await host1.workspace.photos())[0]
    await host1.workspace.saveMedia('legacy-thumb-only', { dataUrl: sampleThumb.dataUrl }, null)

    const host2 = await bootMapHost({ idbBacking, localStorageBacking })
    host2.app.openImportModal('backup')
    const legacyReport = await host2.app.inspectOfflineReadiness()
    assert.equal(legacyReport.records.savedCount, 3)
    assert.notEqual(legacyReport.originals.status, 'ready', 'legacy thumbnail-only record must prevent false whole-layer ready')
    assert.equal(legacyReport.originals.status, 'unverifiable')
    assert.equal(legacyReport.originals.expectedCount, null, 'must NOT claim 2 is whole-layer total or fabricate 3 from thumbnail')
    assert.equal(legacyReport.originals.listedExpectedCount, 2)
    assert.equal(legacyReport.originals.savedCount, 2)
    assert.equal(legacyReport.originals.unlistedThumbOnlyCount, 1)
    assert.equal(host2.document.getElementById('offline-check-originals').getAttribute('data-offline-status'), 'unverifiable')
    const legacyText = host2.document.getElementById('offline-check-originals').textContent
    assert.match(legacyText, /无法确认/)
    assert.match(legacyText, /缩略图/)
    assert.equal(/2\/3|3\/3/.test(legacyText), false, 'must never fabricate denominator from thumbnail count')
  }
})
