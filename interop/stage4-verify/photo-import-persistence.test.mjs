import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking, SyntheticFile } from './map-host-test-harness.mjs'

function sha256Hex(u8) {
  return createHash('sha256').update(u8).digest('hex')
}

// Build a valid minimal synthetic JPEG with EXIF GPS + capture date + unique payload bytes.
// Every photo index gets distinct coordinates, distinct bytes, and a verifiable SHA-256 digest.
function buildSyntheticPhotoJpeg(index, { payloadSalt = 'real', withGps = true } = {}) {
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

  // SOI + APP1 Exif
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
  const modelLoc = allocAscii(`Synth-${String(index).padStart(2, '0')}`)
  const dateLoc = allocAscii(`2026:05:${String(((index - 1) % 28) + 1).padStart(2, '0')} 10:00:00`)
  const latOff = allocDms([35, 30 + (index % 25), (index * 1.1) % 59])
  const lonOff = allocDms([139, 30 + (index % 25), (index * 1.3) % 59])

  const writeIfdEntry = (off, tag, type, count, valOrOff, inlineAscii) => {
    dv.setUint16(off, tag, le)
    dv.setUint16(off + 2, type, le)
    dv.setUint32(off + 4, count, le)
    if (inlineAscii) writeStr(off + 8, inlineAscii)
    else dv.setUint32(off + 8, valOrOff, le)
  }

  // IFD0
  const ifd0Count = withGps ? 4 : 3
  dv.setUint16(tiff + 8, ifd0Count, le)
  writeIfdEntry(tiff + 10, 0x010F, 2, makeLoc.len, makeLoc.offset)
  writeIfdEntry(tiff + 22, 0x0110, 2, modelLoc.len, modelLoc.offset)
  writeIfdEntry(tiff + 34, 0x8769, 4, 1, 70)
  if (withGps) {
    writeIfdEntry(tiff + 46, 0x8825, 4, 1, 96)
    dv.setUint32(tiff + 58, 0, le)
  } else {
    dv.setUint32(tiff + 46, 0, le)
  }

  // ExifIFD
  dv.setUint16(tiff + 70, 1, le)
  writeIfdEntry(tiff + 72, 0x9003, 2, dateLoc.len, dateLoc.offset)
  dv.setUint32(tiff + 84, 0, le)

  // GPSIFD
  if (withGps) {
    dv.setUint16(tiff + 96, 4, le)
    writeIfdEntry(tiff + 98, 0x0001, 2, 2, 0, 'N')
    writeIfdEntry(tiff + 110, 0x0002, 5, 3, latOff)
    writeIfdEntry(tiff + 122, 0x0003, 2, 2, 0, 'E')
    writeIfdEntry(tiff + 134, 0x0004, 5, 3, lonOff)
    dv.setUint32(tiff + 146, 0, le)
  }

  const app1End = tiff + dataCursor
  dv.setUint16(app1LenPos, app1End - app1LenPos, false)

  // Append fixed-length COM segment with deterministic unique content so decoys can match exact length
  const tag = `${payloadSalt.padEnd(8, '_')}:${String(index).padStart(4, '0')}:` + 'X'.repeat(48)
  const comBytes = Buffer.from(tag, 'ascii')
  dv.setUint16(app1End, 0xFFFE, false)
  dv.setUint16(app1End + 2, comBytes.length + 2, false)
  u8.set(comBytes, app1End + 4)
  const eoiPos = app1End + 4 + comBytes.length
  dv.setUint16(eoiPos, 0xFFD9, false)
  return new Uint8Array(buf.slice(0, eoiPos + 2))
}

function makeSyntheticPhotoFiles(count, opts = {}) {
  const list = []
  for (let i = 1; i <= count; i++) {
    const bytes = buildSyntheticPhotoJpeg(i, opts)
    const name = `photo-${String(i).padStart(2, '0')}.jpg`
    const file = new SyntheticFile(bytes, name, {
      type: 'image/jpeg',
      lastModified: 1700000000000 + i * 1000,
    })
    list.push({ index: i, name, bytes, sha256: sha256Hex(bytes), file })
  }
  return list
}

test('Q3-1: 29, 30, 31, and 50 synthetic photos persist ALL records, thumbnails, originals, digests, and post-original starmap:photo-saved events', async () => {
  for (const count of [29, 30, 31, 50]) {
    const idbBacking = createFakeIndexedDbBacking()
    const localStorageBacking = new Map()
    const host = await bootMapHost({ idbBacking, localStorageBacking })
    const { app, workspace, activeObjectUrls, dispatchedEvents } = host

    const synthetic = makeSyntheticPhotoFiles(count)
    const expectedByTitle = new Map(synthetic.map(s => [s.name.replace(/\.jpg$/, ''), s]))

    // Track exact timing of starmap:photo-saved events: original MUST already exist in IDB when event fires!
    const photoSavedChecks = []
    host.window.addEventListener('starmap:photo-saved', ev => {
      const d = ev.detail || {}
      const dbState = idbBacking.databases.get('starmap_photos_db_v1')
      const origStore = dbState?.stores.get('originals')
      const persisted = origStore ? origStore.rows.get(d.mediaId) : null
      photoSavedChecks.push({
        entryId: d.entryId,
        scope: d.scope,
        mediaId: d.mediaId,
        originalAlreadyPersisted: Boolean(persisted && persisted.entryId === d.entryId && persisted.blob?.size > 0),
      })
    })

    app.openImportModal('photos')
    await app.handleImportPhotoFiles(synthetic.map(s => s.file))
    const result = await app.commitImportedPhotoPreview(true)

    assert.equal(workspace.rows.entries.size, count, `count=${count}: all records must persist`)
    const photos = await workspace.photos()
    const originals = await workspace.originals()
    assert.equal(photos.length, count, `count=${count}: all thumbnails must persist (no 30-photo cap)`)
    assert.equal(originals.length, count, `count=${count}: all originals must persist (no 30-photo cap)`)
    assert.equal(activeObjectUrls.size, 0, `count=${count}: no leaked ObjectURLs`)

    // Verify tri-state report numbers when returned/exposed
    const report = app.getLastPhotoImportReport ? app.getLastPhotoImportReport() : null
    assert.ok(report, `count=${count}: photo import must publish accurate tri-state report`)
    assert.deepEqual(report.records, { saved: count, pending: 0, failed: 0 })
    assert.deepEqual(report.thumbnails, { saved: count, pending: 0, failed: 0, skipped: 0 })
    assert.deepEqual(report.originals, { saved: count, pending: 0, failed: 0, skipped: 0 })
    assert.ok(report.batchSize > 0 && report.batchSize <= 10, 'must execute in bounded batches')
    assert.equal(typeof result === 'object' ? result.recordsSaved : result, count)

    // Verify starmap:photo-saved fired for every original AFTER original was persisted,
    // AND starmap:local-commit did NOT fire before the last starmap:photo-saved event!
    assert.equal(photoSavedChecks.length, count, `count=${count}: starmap:photo-saved must fire once per persisted original`)
    assert.ok(photoSavedChecks.every(c => c.entryId && c.scope === 'local' && c.mediaId && c.originalAlreadyPersisted),
      `count=${count}: every starmap:photo-saved must carry entryId/scope/mediaId and fire AFTER original write`)
    const lastPhotoSavedIdx = dispatchedEvents.map(e => e.type).lastIndexOf('starmap:photo-saved')
    const firstLocalCommitIdx = dispatchedEvents.map(e => e.type).indexOf('starmap:local-commit')
    assert.ok(firstLocalCommitIdx > lastPhotoSavedIdx,
      `count=${count}: starmap:local-commit (${firstLocalCommitIdx}) must fire AFTER all starmap:photo-saved (${lastPhotoSavedIdx})`)

    // Verify byte-for-byte content & SHA-256 digest of every persisted original
    const origByEntry = new Map(originals.map(o => [o.entryId, o]))
    for (const [entryId, entry] of workspace.rows.entries.entries()) {
      const spec = expectedByTitle.get(entry.values.f_title)
      assert.ok(spec, `unexpected title ${entry.values.f_title}`)
      const storedOrig = origByEntry.get(entryId)
      assert.ok(storedOrig, `missing original for ${entry.values.f_title}`)
      const storedBytes = new Uint8Array(await storedOrig.blob.arrayBuffer())
      assert.equal(storedBytes.byteLength, spec.bytes.byteLength)
      assert.equal(sha256Hex(storedBytes), spec.sha256, `SHA-256 mismatch for ${spec.name}`)
      assert.equal(storedOrig.sha256, spec.sha256, `stored metadata sha256 must match content digest`)
    }

    assert.equal(app.getPendingPhotoRecovery().length, 0)

    // Restart and confirm all records, thumbnails, and originals survive cleanly
    const restarted = await bootMapHost({ idbBacking, localStorageBacking })
    assert.equal(restarted.workspace.rows.entries.size, count)
    assert.equal((await restarted.workspace.photos()).length, count)
    assert.equal((await restarted.workspace.originals()).length, count)
    assert.equal(restarted.app.getPendingPhotoRecovery().length, 0)
  }
})

test('Q3-2: failure on photo #31 reports exact tri-state counts, keeps #31 in recovery list, and same-session retry fills only #31 without duplicating records', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const synthetic = makeSyntheticPhotoFiles(50)
  const photo31Sha = synthetic[30].sha256

  // Inject failure specifically for photo #31 during initial import
  let failPhoto31 = true
  let photo31EntryId = null
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (!failPhoto31) return
    if (storeName === 'originals' && value && value.name === 'photo-31.jpg') {
      photo31EntryId = value.entryId
      throw new Error('Simulated I/O failure on photo #31')
    }
    if (storeName === 'photos' && value && value.sha256 && photo31EntryId && value.entryId === photo31EntryId) {
      throw new Error('Simulated I/O failure on photo #31')
    }
  }

  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { app, workspace } = host

  // Also fail thumbnail put for photo #31 by matching its planned entry title via hook
  const failByEntryId = new Set()
  idbBacking.hooks.beforePut = ({ storeName, value }) => {
    if (!failPhoto31) return
    if (storeName === 'photos' || storeName === 'originals') {
      const entry = workspace.rows.entries.get(value.entryId)
      if (entry && entry.values.f_title === 'photo-31') {
        failByEntryId.add(value.entryId)
        throw new Error('Simulated write error on 31st photo')
      }
    }
  }

  const savedEvents = []
  host.window.addEventListener('starmap:photo-saved', ev => savedEvents.push(ev.detail))

  app.openImportModal('photos')
  await app.handleImportPhotoFiles(synthetic.map(s => s.file))
  await app.commitImportedPhotoPreview(true)

  // #1..#30 and #32..#50 succeed; #31 fails (not ignored, not misreported!)
  assert.equal(workspace.rows.entries.size, 50)
  assert.equal((await workspace.photos()).length, 49)
  assert.equal((await workspace.originals()).length, 49)
  assert.equal(savedEvents.length, 49, 'starmap:photo-saved must fire only for the 49 persisted originals')

  const report = app.getLastPhotoImportReport()
  assert.deepEqual(report.records, { saved: 50, pending: 0, failed: 0 })
  assert.deepEqual(report.thumbnails, { saved: 49, pending: 0, failed: 1, skipped: 0 })
  assert.deepEqual(report.originals, { saved: 49, pending: 0, failed: 1, skipped: 0 })

  const pending = app.getPendingPhotoRecovery()
  assert.equal(pending.length, 1)
  assert.equal(pending[0].fileName, 'photo-31.jpg')
  assert.equal(pending[0].expectedSha256, photo31Sha)
  assert.equal(pending[0].thumbnailStatus, 'failed')
  assert.equal(pending[0].originalStatus, 'failed')

  // Clear fault and retry in same session -> fills ONLY #31, 0 duplicate records
  failPhoto31 = false
  const retryReport = await app.retryPendingPhotoMedia()
  assert.equal(workspace.rows.entries.size, 50, 'retry must NEVER duplicate records')
  assert.equal((await workspace.photos()).length, 50)
  assert.equal((await workspace.originals()).length, 50)
  assert.equal(savedEvents.length, 50, 'starmap:photo-saved must fire once for retried #31')
  assert.equal(app.getPendingPhotoRecovery().length, 0)
  assert.equal(retryReport.originals.saved, 1)
})

test('Q3-3: disk full at #31 retains 20 missing items across restart, refuses handle-less retry, rejects same-name/same-size decoy, and reselect fills only 20 missing with 0 duplicate records', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const synthetic = makeSyntheticPhotoFiles(50)

  let diskFull = false
  let persistedOriginalsSoFar = 0
  idbBacking.hooks.beforePut = ({ storeName }) => {
    if ((storeName === 'photos' || storeName === 'originals') && diskFull) {
      const err = new Error('QuotaExceededError: disk full')
      err.name = 'QuotaExceededError'
      throw err
    }
    if (storeName === 'photos' && persistedOriginalsSoFar >= 30) {
      diskFull = true
      const err = new Error('QuotaExceededError: disk full')
      err.name = 'QuotaExceededError'
      throw err
    }
    if (storeName === 'originals') {
      persistedOriginalsSoFar++
    }
  }

  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { app, workspace } = host
  const savedEvents = []
  host.window.addEventListener('starmap:photo-saved', ev => savedEvents.push(ev.detail))

  app.openImportModal('photos')
  await app.handleImportPhotoFiles(synthetic.map(s => s.file))
  await app.commitImportedPhotoPreview(true)

  // First 30 saved, #31 failed (disk full), #32..#50 pending (paused, not dropped!)
  assert.equal(workspace.rows.entries.size, 50)
  assert.equal((await workspace.photos()).length, 30)
  assert.equal((await workspace.originals()).length, 30)
  assert.equal(savedEvents.length, 30)

  const report = app.getLastPhotoImportReport()
  assert.deepEqual(report.records, { saved: 50, pending: 0, failed: 0 })
  assert.deepEqual(report.thumbnails, { saved: 30, pending: 19, failed: 1, skipped: 0 })
  assert.deepEqual(report.originals, { saved: 30, pending: 19, failed: 1, skipped: 0 })
  assert.equal(app.getPendingPhotoRecovery().length, 20)

  // Free disk space & SIMULATE FULL RESTART (all JS in-memory file handles lost!)
  diskFull = false
  idbBacking.hooks.beforePut = null
  const restarted = await bootMapHost({ idbBacking, localStorageBacking })
  const restartSavedEvents = []
  restarted.window.addEventListener('starmap:photo-saved', ev => restartSavedEvents.push(ev.detail))

  const pendingAfterRestart = restarted.app.getPendingPhotoRecovery()
  assert.equal(pendingAfterRestart.length, 20, 'all 20 missing photos (#31..#50) must survive restart')
  assert.ok(pendingAfterRestart.every(item => item.needsReselect === true),
    'after restart without file handles, items must require user reselection')

  // Retry without reselecting files MUST refuse to fabricate persistence and prompt user to reselect
  const noHandleRetry = await restarted.app.retryPendingPhotoMedia()
  assert.equal(noHandleRetry.needsReselect, true)
  assert.equal(noHandleRetry.missingHandleCount, 20)
  assert.equal((await restarted.workspace.originals()).length, 30)
  assert.equal(restarted.workspace.rows.entries.size, 50)
  assert.equal(restartSavedEvents.length, 0)

  // Decoy check: SAME filename ("photo-31.jpg") AND SAME byte length, DIFFERENT content -> MUST be rejected!
  const decoyBytes = buildSyntheticPhotoJpeg(31, { payloadSalt: 'DECOY999' })
  assert.equal(decoyBytes.byteLength, synthetic[30].bytes.byteLength, 'decoy must have identical byte size')
  assert.notEqual(sha256Hex(decoyBytes), synthetic[30].sha256, 'decoy must have different content hash')
  const decoyFile = new SyntheticFile(decoyBytes, 'photo-31.jpg', {
    type: 'image/jpeg',
    lastModified: synthetic[30].file.lastModified,
  })
  const decoyResult = await restarted.app.reselectPendingPhotoMedia([decoyFile])
  assert.equal(decoyResult.matchedCount, 0, 'same-name same-size different-content file must NOT match')
  assert.equal(decoyResult.mismatchedCount, 1, 'content mismatch must be explicitly reported')
  assert.equal((await restarted.workspace.originals()).length, 30)
  assert.equal(restarted.app.getPendingPhotoRecovery().length, 20)

  // Partial reselect: user first picks 10 of the 20 missing files (#31..#40) -> fills 10, keeps 10 pending, 0 duplicate records
  const origRecordWritesBefore = idbBacking.counts.putsByStore.get('entries') || 0
  const partialRes = await restarted.app.reselectPendingPhotoMedia(synthetic.slice(30, 40).map(s => s.file))
  assert.equal(partialRes.matchedCount, 10)
  assert.equal(partialRes.remainingCount, 10)
  assert.equal(restarted.workspace.rows.entries.size, 50)
  assert.equal((await restarted.workspace.originals()).length, 40)

  // User then reselects ALL 50 files -> system fills ONLY the remaining 10 missing items (#41..#50), ignores 40 already saved, 0 duplicate records!
  const reselectResult = await restarted.app.reselectPendingPhotoMedia(synthetic.map(s => s.file))
  const origRecordWritesAfter = idbBacking.counts.putsByStore.get('entries') || 0

  assert.equal(origRecordWritesAfter, origRecordWritesBefore, 'reselect must NOT write any new/duplicate records')
  assert.equal(reselectResult.matchedCount, 10)
  assert.equal(reselectResult.ignoredAlreadySavedCount, 40)
  assert.equal(restarted.workspace.rows.entries.size, 50)
  assert.equal((await restarted.workspace.photos()).length, 50)
  assert.equal((await restarted.workspace.originals()).length, 50)
  assert.equal(restartSavedEvents.length, 20, 'starmap:photo-saved must fire for each of the 20 newly persisted originals')
  assert.equal(restarted.app.getPendingPhotoRecovery().length, 0)

  // Verify every single one of the 50 originals matches its expected SHA-256 digest after a second restart
  const finalBoot = await bootMapHost({ idbBacking, localStorageBacking })
  const finalOriginals = await finalBoot.workspace.originals()
  assert.equal(finalOriginals.length, 50)
  const shaSet = new Set()
  for (const o of finalOriginals) {
    const actualSha = sha256Hex(new Uint8Array(await o.blob.arrayBuffer()))
    assert.equal(actualSha, o.sha256)
    shaSet.add(actualSha)
  }
  assert.equal(shaSet.size, 50)
  for (const s of synthetic) assert.ok(shaSet.has(s.sha256), `missing digest for ${s.name}`)
})

test('Q3-4: distinguishes thumbnail-only failure vs original-only failure vs attachCovers=false without false reporting', async () => {
  // Part A: Thumbnail decode fails (corrupt image bytes) -> record saved, thumbnail failed, original still saved!
  const idbA = createFakeIndexedDbBacking()
  const hostA = await bootMapHost({ idbBacking: idbA })
  const badBytes = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77])
  const badFile = new SyntheticFile(badBytes, 'unreadable-codec.heic', { type: 'image/heic' })
  const eventsA = []
  hostA.window.addEventListener('starmap:photo-saved', ev => eventsA.push(ev.detail))

  hostA.app.openImportModal('photos')
  await hostA.app.handleImportPhotoFiles([badFile])
  await hostA.app.commitImportedPhotoPreview(true)

  const repA = hostA.app.getLastPhotoImportReport()
  assert.deepEqual(repA.records, { saved: 1, pending: 0, failed: 0 })
  assert.deepEqual(repA.thumbnails, { saved: 0, pending: 0, failed: 1, skipped: 0 })
  assert.deepEqual(repA.originals, { saved: 1, pending: 0, failed: 0, skipped: 0 })
  assert.equal((await hostA.workspace.photos()).length, 0)
  assert.equal((await hostA.workspace.originals()).length, 1)
  assert.equal(eventsA.length, 1, 'original persisted so starmap:photo-saved fires with mediaId')

  // Part B: Thumbnail succeeds, original write fails -> thumbnail saved, original failed, starmap:photo-saved NOT fired until retry saves original!
  const idbB = createFakeIndexedDbBacking()
  let failOriginalOnce = true
  idbB.hooks.beforePut = ({ storeName }) => {
    if (storeName === 'originals' && failOriginalOnce) {
      throw new Error('Simulated original write failure')
    }
  }
  const hostB = await bootMapHost({ idbBacking: idbB })
  const eventsB = []
  hostB.window.addEventListener('starmap:photo-saved', ev => eventsB.push(ev.detail))
  const [goodPhoto] = makeSyntheticPhotoFiles(1)

  hostB.app.openImportModal('photos')
  await hostB.app.handleImportPhotoFiles([goodPhoto.file])
  await hostB.app.commitImportedPhotoPreview(true)

  const repB = hostB.app.getLastPhotoImportReport()
  assert.deepEqual(repB.records, { saved: 1, pending: 0, failed: 0 })
  assert.deepEqual(repB.thumbnails, { saved: 1, pending: 0, failed: 0, skipped: 0 })
  assert.deepEqual(repB.originals, { saved: 0, pending: 0, failed: 1, skipped: 0 })
  assert.equal((await hostB.workspace.photos()).length, 1)
  assert.equal((await hostB.workspace.originals()).length, 0)
  assert.equal(eventsB.length, 0, 'starmap:photo-saved must NOT fire while original is unsaved')
  assert.equal(hostB.app.getPendingPhotoRecovery().length, 1)
  assert.equal(hostB.app.getPendingPhotoRecovery()[0].thumbnailStatus, 'saved')
  assert.equal(hostB.app.getPendingPhotoRecovery()[0].originalStatus, 'failed')

  failOriginalOnce = false
  await hostB.app.retryPendingPhotoMedia()
  assert.equal((await hostB.workspace.originals()).length, 1)
  assert.equal(eventsB.length, 1, 'starmap:photo-saved fires once original persists on retry')
  assert.equal(hostB.app.getPendingPhotoRecovery().length, 0)

  // Part C: attachCovers=false -> records saved, thumbnails & originals explicitly skipped (0 saved)
  const idbC = createFakeIndexedDbBacking()
  const hostC = await bootMapHost({ idbBacking: idbC })
  const eventsC = []
  hostC.window.addEventListener('starmap:photo-saved', ev => eventsC.push(ev.detail))
  const threePhotos = makeSyntheticPhotoFiles(3)
  hostC.app.openImportModal('photos')
  await hostC.app.handleImportPhotoFiles(threePhotos.map(s => s.file))
  await hostC.app.commitImportedPhotoPreview(false)
  const repC = hostC.app.getLastPhotoImportReport()
  assert.deepEqual(repC.records, { saved: 3, pending: 0, failed: 0 })
  assert.deepEqual(repC.thumbnails, { saved: 0, pending: 0, failed: 0, skipped: 3 })
  assert.deepEqual(repC.originals, { saved: 0, pending: 0, failed: 0, skipped: 3 })
  assert.equal((await hostC.workspace.photos()).length, 0)
  assert.equal((await hostC.workspace.originals()).length, 0)
  assert.equal(eventsC.length, 0)
})

test('Q3-5: crash/restart after records land on disk but BEFORE workspace.save receipt returns preserves all 50 missing photos and prior pending items', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()

  // First seed 1 earlier pending photo item (record persisted, media missing) so we prove prior items are never lost
  const priorPhoto = makeSyntheticPhotoFiles(1, { payloadSalt: 'prior001' })[0]
  idbBacking.hooks.beforePut = ({ storeName }) => {
    if (storeName === 'photos' || storeName === 'originals') {
      throw new Error('Prior batch media write failed')
    }
  }
  const host0 = await bootMapHost({ idbBacking, localStorageBacking })
  host0.app.openImportModal('photos')
  await host0.app.handleImportPhotoFiles([priorPhoto.file])
  await host0.app.commitImportedPhotoPreview(true)
  assert.equal(host0.workspace.rows.entries.size, 1)
  assert.equal(host0.app.getPendingPhotoRecovery().length, 1)

  // Clear fault & simulate fresh session importing 50 new photos where workspace.save writes to disk
  // and then HANGS before returning its receipt (app killed/restarted before receipt arrives!)
  idbBacking.hooks.beforePut = null
  const host1 = await bootMapHost({ idbBacking, localStorageBacking })
  assert.equal(host1.app.getPendingPhotoRecovery().length, 1, 'prior pending item must survive restart')

  const synthetic50 = makeSyntheticPhotoFiles(50, { payloadSalt: 'wal50new' })
  const origStorage = host1.workspace.storage.bind(host1.workspace)
  let diskCommitted = false
  let releaseHungReceipt = null
  host1.workspace.storage = async (change, page) => {
    const res = await origStorage(change, page)
    if (change && change.entries && change.entries.length === 50) {
      diskCommitted = true
      await new Promise(resolve => { releaseHungReceipt = resolve })
    }
    return res
  }

  host1.app.openImportModal('photos')
  await host1.app.handleImportPhotoFiles(synthetic50.map(s => s.file))
  const hungCommit = host1.app.commitImportedPhotoPreview(true)

  // Wait deterministically until records have landed on disk and receipt is hung
  const deadline = Date.now() + 2000
  while (!diskCommitted && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 5))
  }
  assert.equal(diskCommitted, true, '50 records must have landed on disk before simulated crash')

  // Simulate abrupt restart BEFORE hungCommit ever receives its receipt!
  try {
    const restarted = await bootMapHost({ idbBacking, localStorageBacking })
    assert.equal(restarted.workspace.rows.entries.size, 51, '1 prior + 50 newly landed records must exist on disk')
    assert.equal((await restarted.workspace.originals()).length, 0)
    const pending = restarted.app.getPendingPhotoRecovery()
    assert.equal(pending.length, 51, 'recovery list MUST preserve prior 1 + all 50 newly landed missing photos')
    assert.ok(pending.every(it => it.needsReselect === true && it.expectedSha256 && it.mediaId))

    // Reselecting prior + 50 files fills all 51 missing originals & thumbnails with 0 duplicate records
    const res = await restarted.app.reselectPendingPhotoMedia([priorPhoto.file, ...synthetic50.map(s => s.file)])
    assert.equal(res.matchedCount, 51)
    assert.equal(restarted.workspace.rows.entries.size, 51)
    assert.equal((await restarted.workspace.photos()).length, 51)
    assert.equal((await restarted.workspace.originals()).length, 51)
    assert.equal(restarted.app.getPendingPhotoRecovery().length, 0)
  } finally {
    if (releaseHungReceipt) releaseHungReceipt()
    await hungCommit.catch(() => {})
  }
})

test('Q3-6: when BOTH workspace.saveMediaRecovery and localStorage fail with QuotaExceededError, record write is blocked and prior pending items are preserved', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()

  // Seed 1 prior pending item first
  const priorPhoto = makeSyntheticPhotoFiles(1, { payloadSalt: 'keepPrev' })[0]
  idbBacking.hooks.beforePut = ({ storeName }) => {
    if (storeName === 'photos' || storeName === 'originals') throw new Error('prior media fail')
  }
  const host0 = await bootMapHost({ idbBacking, localStorageBacking })
  host0.app.openImportModal('photos')
  await host0.app.handleImportPhotoFiles([priorPhoto.file])
  await host0.app.commitImportedPhotoPreview(true)
  assert.equal(host0.workspace.rows.entries.size, 1)
  assert.equal(host0.app.getPendingPhotoRecovery().length, 1)

  // Now fail BOTH workspace.saveMediaRecovery AND localStorage.setItem with QuotaExceededError
  idbBacking.hooks.beforePut = null
  const host1 = await bootMapHost({ idbBacking, localStorageBacking })
  const quotaErr = () => {
    const e = new Error('QuotaExceededError: storage completely full')
    e.name = 'QuotaExceededError'
    return e
  }
  host1.workspace.saveMediaRecovery = async () => { throw quotaErr() }
  host1.window.localStorage.setItem = () => { throw quotaErr() }

  const batch50 = makeSyntheticPhotoFiles(50, { payloadSalt: 'blocked5' })
  host1.app.openImportModal('photos')
  await host1.app.handleImportPhotoFiles(batch50.map(s => s.file))
  const written = await host1.app.commitImportedPhotoPreview(true)

  assert.equal(written, 0, 'must block record write when BOTH recovery stores fail')
  assert.equal(host1.workspace.rows.entries.size, 1, 'no new records may be written when recovery intent cannot persist')
  assert.equal((await host1.workspace.originals()).length, 0)
  assert.equal(host1.app.getPendingPhotoRecovery().length, 1, 'prior pending item must remain intact')
  const rep = host1.app.getLastPhotoImportReport()
  assert.equal(rep.records.saved, 0)
  assert.equal(rep.records.failed, 50)
  assert.equal(rep.diskFull, true)
  assert.match(host1.document.getElementById('imp-photo-status').textContent, /阻止|空间不足/)

  // Restart and confirm still exactly 1 prior record & 1 prior pending item (0 leaked uncommitted intents!)
  const restarted = await bootMapHost({ idbBacking, localStorageBacking })
  assert.equal(restarted.workspace.rows.entries.size, 1)
  assert.equal(restarted.app.getPendingPhotoRecovery().length, 1)
  assert.equal(restarted.app.getPendingPhotoRecovery()[0].expectedSha256, priorPhoto.sha256)
})
