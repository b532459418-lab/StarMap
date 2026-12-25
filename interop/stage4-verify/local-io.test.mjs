import assert from 'node:assert/strict'
import test from 'node:test'
import '../map-host/starmap-local-io.js'

const IO = globalThis.StarMapLocalIO

function buildSyntheticExifJpeg({ littleEndian = true, latDms, latRef, lonDms, lonRef, dateStr, make, model }) {
  // Build a valid minimal JPEG SOI + APP1(Exif\0\0 + TIFF Header + IFD0 + ExifIFD + GPSIFD) + EOI
  const buf = new ArrayBuffer(1024)
  const u8 = new Uint8Array(buf)
  const dv = new DataView(buf)
  const le = littleEndian

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) u8[off + i] = str.charCodeAt(i)
    u8[off + str.length] = 0
  }
  const writeRational = (off, num, den) => {
    dv.setUint32(off, num, le)
    dv.setUint32(off + 4, den, le)
  }

  // SOI
  dv.setUint16(0, 0xFFD8, false)
  // APP1 marker
  dv.setUint16(2, 0xFFE1, false)
  const app1LenPos = 4
  writeStr(6, 'Exif')
  u8[11] = 0

  const tiff = 12
  dv.setUint16(tiff, le ? 0x4949 : 0x4D4D, false)
  dv.setUint16(tiff + 2, 0x002A, le)
  dv.setUint32(tiff + 4, 8, le) // IFD0 at offset 8

  // Layout inside TIFF:
  // 8: IFD0 (4 entries = 2 + 48 + 4 = 54 bytes -> ends at 62)
  // 70: ExifIFD (1 entry = 2 + 12 + 4 = 18 bytes -> ends at 88)
  // 96: GPSIFD (4 entries = 2 + 48 + 4 = 54 bytes -> ends at 150)
  // 160+: string & rational payloads
  let dataCursor = 160
  const allocAscii = str => {
    const start = dataCursor
    writeStr(tiff + start, str)
    dataCursor += str.length + 1
    return { offset: start, len: str.length + 1 }
  }
  const allocDms = dms => {
    const start = dataCursor
    for (let i = 0; i < 3; i++) {
      writeRational(tiff + start + i * 8, Math.round(dms[i] * 100), 100)
    }
    dataCursor += 24
    return start
  }

  const makeLoc = allocAscii(make)
  const modelInline = model.length + 1 <= 4 ? model : null
  const modelLoc = modelInline ? { len: model.length + 1, offset: 0 } : allocAscii(model)
  const dateLoc = allocAscii(dateStr)
  const latOff = allocDms(latDms)
  const lonOff = allocDms(lonDms)

  const writeIfdEntry = (off, tag, type, count, valOrOff, inlineAscii) => {
    dv.setUint16(off, tag, le)
    dv.setUint16(off + 2, type, le)
    dv.setUint32(off + 4, count, le)
    if (inlineAscii) {
      writeStr(off + 8, inlineAscii)
    } else {
      dv.setUint32(off + 8, valOrOff, le)
    }
  }

  // IFD0 at tiff + 8
  dv.setUint16(tiff + 8, 4, le)
  writeIfdEntry(tiff + 10, 0x010F, 2, makeLoc.len, makeLoc.offset)
  writeIfdEntry(tiff + 22, 0x0110, 2, modelLoc.len, modelLoc.offset, modelInline)
  writeIfdEntry(tiff + 34, 0x8769, 4, 1, 70) // ExifIFD
  writeIfdEntry(tiff + 46, 0x8825, 4, 1, 96) // GPSIFD
  dv.setUint32(tiff + 58, 0, le)

  // ExifIFD at tiff + 70
  dv.setUint16(tiff + 70, 1, le)
  writeIfdEntry(tiff + 72, 0x9003, 2, dateLoc.len, dateLoc.offset)
  dv.setUint32(tiff + 84, 0, le)

  // GPSIFD at tiff + 96
  dv.setUint16(tiff + 96, 4, le)
  writeIfdEntry(tiff + 98, 0x0001, 2, 2, 0, latRef)
  writeIfdEntry(tiff + 110, 0x0002, 5, 3, latOff)
  writeIfdEntry(tiff + 122, 0x0003, 2, 2, 0, lonRef)
  writeIfdEntry(tiff + 134, 0x0004, 5, 3, lonOff)
  dv.setUint32(tiff + 146, 0, le)

  const totalEnd = tiff + dataCursor
  dv.setUint16(app1LenPos, totalEnd - app1LenPos, false)
  dv.setUint16(totalEnd, 0xFFD9, false) // EOI
  return buf.slice(0, totalEnd + 2)
}

test('parseExifFromJpeg decodes Little-Endian N/E and Big-Endian S/W GPS + capture date + camera safely', () => {
  const tokyoJpg = buildSyntheticExifJpeg({
    littleEndian: true,
    latDms: [35, 40, 52.32],
    latRef: 'N',
    lonDms: [139, 46, 1.56],
    lonRef: 'E',
    dateStr: '2026:04:18 09:30:00',
    make: 'Leica',
    model: 'Q3',
  })
  const res1 = IO.parseExifFromJpeg(tokyoJpg)
  assert.equal(res1.hasExif, true)
  assert.equal(res1.hasGps, true)
  assert.ok(Math.abs(res1.lat - 35.6812) < 0.001)
  assert.ok(Math.abs(res1.lon - 139.7671) < 0.001)
  assert.equal(res1.capturedDate, '2026-04-18')
  assert.equal(res1.year, 2026)
  assert.equal(res1.camera, 'Leica Q3')

  const sydneyJpg = buildSyntheticExifJpeg({
    littleEndian: false,
    latDms: [33, 52, 7.68],
    latRef: 'S',
    lonDms: [70, 39, 0],
    lonRef: 'W',
    dateStr: '2025:11:02 17:15:00',
    make: 'Sony',
    model: 'A7CR',
  })
  const res2 = IO.parseExifFromJpeg(sydneyJpg)
  assert.equal(res2.hasGps, true)
  assert.ok(res2.lat < -33.8 && res2.lat > -33.9)
  assert.ok(res2.lon < -70.6 && res2.lon > -70.7)
  assert.equal(res2.capturedDate, '2025-11-02')

  // Non-JPEG / empty buffers must never throw
  const nonJpeg = IO.parseExifFromJpeg(new Uint8Array([0x89, 0x50, 0x4E, 0x47]).buffer)
  assert.equal(nonJpeg.ok, true)
  assert.equal(nonJpeg.hasGps, false)
})

test('CSV and GeoJSON import/export round-trip preserves UTF-8, quotes, unplaced entries, and custom fields', () => {
  const csvInput = '\uFEFF名称,纬度,经度,年份,状态,标签,备注,architect\r\n"光之教堂, 茨木",34.8188,135.5321,1989,visited,concrete,"十字架光影, 震撼",安藤忠雄\r\n待定站点,,,2026,queued,timber,"尚未实地落点",隈研吾'
  const parsedCsv = IO.parseCsvText(csvInput)
  assert.equal(parsedCsv.ok, true)
  assert.equal(parsedCsv.records.length, 2)
  assert.equal(parsedCsv.records[0].title, '光之教堂, 茨木')
  assert.equal(parsedCsv.records[0].lat, 34.8188)
  assert.equal(parsedCsv.records[0].extraValues.architect, '安藤忠雄')
  assert.equal(parsedCsv.records[1].lat, null)

  const layer = { layerId: 'custom:arch', displayName: '建筑观察', fields: [{ key: 'architect', type: 'text' }] }
  const recs = [
    {
      entryId: 'e1', layerId: 'custom:arch', title: '光之教堂', status: 'visited',
      lat: 34.8188, lon: 135.5321, year: 1989, material: 'concrete', city: '大阪', note: '清水混凝土',
      values: { architect: '安藤忠雄', _repeatable: [{ recordId: 'r1', title: '一刷' }, { recordId: 'r2', title: '二刷' }] },
    },
    {
      entryId: 'e2', layerId: 'custom:arch', title: '待定地点', status: 'queued',
      lat: null, lon: null, year: 2026, material: '', city: '', note: '',
      values: {},
    },
  ]

  const exportedCsv = IO.exportLayerToCsv(layer, recs)
  assert.ok(exportedCsv.startsWith('\uFEFF'))
  assert.ok(exportedCsv.includes('安藤忠雄'))
  assert.ok(exportedCsv.includes(',2,')) // repeatable_count = 2

  const exportedGeo = IO.exportLayerToGeoJson(layer, recs)
  const reParsedGeo = IO.parseGeoJsonText(exportedGeo)
  assert.equal(reParsedGeo.ok, true)
  assert.equal(reParsedGeo.records.length, 2)
  assert.equal(reParsedGeo.records[0].lat, 34.8188)
  assert.equal(reParsedGeo.records[1].lat, null)

  const backupJson = IO.exportWorkspaceBackupJson([layer], { 'custom:arch': recs })
  const parsedBackup = IO.parseGeoJsonText(backupJson)
  assert.equal(parsedBackup.ok, true)
  assert.equal(parsedBackup.format, 'starmap_backup')
  assert.equal(parsedBackup.records.length, 2)
})

test('Phase 3: comparePlaceCollections matches by title & 250m proximity and buildSanitizedSharePackage enforces coordinate precision & private stripping', () => {
  const listA = [
    { entryId: 'a1', title: '直岛地中美术馆', lat: 34.4519, lon: 133.9854 },
    { entryId: 'a2', title: '东京塔观察点', lat: 35.6586, lon: 139.7454 },
    { entryId: 'a3', title: '宁波历史博物馆', lat: 29.8184, lon: 121.5471 },
  ]
  const listB = [
    { entryId: 'b1', title: '直岛地中美术馆', lat: 34.4520, lon: 133.9855 }, // title match
    { entryId: 'b2', title: 'Tokyo Tower Plaza', lat: 35.6591, lon: 139.7456 }, // ~60m proximity match
    { entryId: 'b3', title: '轻井泽石之教堂', lat: 36.3612, lon: 138.5877 }, // onlyB
  ]
  const cmp = IO.comparePlaceCollections(listA, listB, { thresholdMeters: 250 })
  assert.equal(cmp.shared.length, 2)
  assert.equal(cmp.onlyA.length, 1)
  assert.equal(cmp.onlyA[0].title, '宁波历史博物馆')
  assert.equal(cmp.onlyB.length, 1)
  assert.equal(cmp.onlyB[0].title, '轻井泽石之教堂')
  assert.equal(cmp.overlapRatio, 0.5)

  const layer = { layerId: 'custom:arch', displayName: '建筑层', selfHostedMapConfig: { apiKey: 'SECRET' }, fields: [] }
  const recs = [{
    entryId: 'e1', layerId: 'custom:arch', title: '私藏点', lat: 34.451912, lon: 133.985411,
    note: '绝密个人手记', values: { publicPlaceId: 'P-123', _repeatable: [{ recordId: 'r1', title: '复访' }], _blocks: [{ id: 'b1', text: '私密段落' }] },
  }]

  const cityPkg = IO.buildSanitizedSharePackage(layer, recs, { precision: 'city', stripNotes: true, stripRepeatable: true, stripBlocks: true })
  assert.equal(cityPkg.layers[0].selfHostedMapConfig, undefined)
  assert.equal(cityPkg.entries[0].values.f_point.lat, 34.45)
  assert.equal(cityPkg.entries[0].values.f_point.lon, 134)
  assert.equal(cityPkg.entries[0].values.f_note, undefined)
  assert.equal(cityPkg.entries[0].values._repeatable, undefined)
  assert.equal(cityPkg.entries[0].values._blocks, undefined)
  assert.equal(cityPkg.entries[0].values.publicPlaceId, undefined)
  assert.equal(cityPkg.privacy.strippedPrivateItems, 3)

  const hiddenPkg = IO.buildSanitizedSharePackage(layer, recs, { precision: 'hidden' })
  assert.equal(hiddenPkg.entries[0].values.f_point, null)
})
