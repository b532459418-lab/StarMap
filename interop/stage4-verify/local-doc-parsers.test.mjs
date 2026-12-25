import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import '../map-host/starmap-local-doc-parsers.js'

const Parsers = globalThis.StarMapLocalDocParsers

function buildSyntheticPdf(pageStreams, { compress = false } = {}) {
  const parts = ['%PDF-1.4\n']
  pageStreams.forEach((streamBody, idx) => {
    const rawBytes = Buffer.from(streamBody, 'latin1')
    const payload = compress ? deflateSync(rawBytes) : rawBytes
    const dict = compress
      ? `<< /Type /Page /Length ${payload.length} /Filter /FlateDecode >>`
      : `<< /Type /Page /Length ${payload.length} >>`
    parts.push(`${idx + 1} 0 obj\n${dict}\nstream\n`)
    parts.push(payload.toString('latin1'))
    parts.push('\nendstream\nendobj\n')
  })
  parts.push('%%EOF\n')
  return Buffer.from(parts.join(''), 'latin1')
}

test('parseGpxText extracts waypoints and track centroids cleanly offline', () => {
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1">
    <wpt lat="35.0116" lon="135.7681">
      <ele>52.5</ele>
      <time>2026-04-05T08:30:00Z</time>
      <name>Kyoto Philosophy Path</name>
      <desc>Spring cherry blossoms along canal</desc>
    </wpt>
    <trk>
      <name>Arashiyama Loop</name>
      <trkseg>
        <trkpt lat="35.0100" lon="135.6700"></trkpt>
        <trkpt lat="35.0150" lon="135.6750"></trkpt>
        <trkpt lat="35.0200" lon="135.6800"></trkpt>
      </trkseg>
    </trk>
  </gpx>`
  const res = Parsers.parseGpxText(gpx)
  assert.equal(res.ok, true)
  assert.equal(res.format, 'gpx')
  assert.equal(res.records.length, 2)
  assert.equal(res.records[0].title, 'Kyoto Philosophy Path')
  assert.equal(res.records[0].lat, 35.0116)
  assert.equal(res.records[0].lon, 135.7681)
  assert.equal(res.records[0].elevation, 52.5)
  assert.equal(res.records[0].date, '2026-04-05')
  assert.equal(res.tracks.length, 1)
  assert.equal(res.tracks[0].pointCount, 3)
})

test('parseKmlText extracts Point placemarks and Polygon/LineString centroids', () => {
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
  <kml xmlns="http://www.opengis.net/kml/2.2">
    <Document>
      <Placemark>
        <name>National Art Center Tokyo</name>
        <description><![CDATA[Kisho Kurokawa wave glass facade]]></description>
        <Point><coordinates>139.7264,35.6653,24</coordinates></Point>
      </Placemark>
      <Placemark>
        <name>Historic Quarter</name>
        <Polygon><outerBoundaryIs><LinearRing><coordinates>135.76,35.00,0 135.78,35.00,0 135.78,35.02,0 135.76,35.02,0</coordinates></LinearRing></outerBoundaryIs></Polygon>
      </Placemark>
    </Document>
  </kml>`
  const res = Parsers.parseKmlText(kml)
  assert.equal(res.ok, true)
  assert.equal(res.records.length, 2)
  assert.equal(res.records[0].title, 'National Art Center Tokyo')
  assert.equal(res.records[0].lat, 35.6653)
  assert.equal(res.records[0].lon, 139.7264)
  assert.equal(res.records[0].elevation, 24)
  assert.equal(res.records[1].lat, 35.01)
  assert.equal(res.records[1].lon, 135.77)
})

test('extractPdfTextLayer extracts text PDFs (plain & FlateDecode) and classifies image-only PDFs as scanned_pdf', async () => {
  const textPdf = buildSyntheticPdf([
    'BT /F1 12 Tf (Tokyo Architecture Field Guide: National Art Center 35.6653, 139.7264) Tj ET',
    'BT /F1 12 Tf [(Page Two: ) -10 (SunnyHills Aoyama by Kengo Kuma 35.6641, 139.7138)] TJ ET',
  ], { compress: true })

  const parsedText = await Parsers.extractPdfTextLayer(textPdf)
  assert.equal(parsedText.ok, true)
  assert.equal(parsedText.classification, 'text_pdf')
  assert.equal(parsedText.needsMultimodalOcr, false)
  assert.equal(parsedText.totalPages, 2)
  assert.ok(parsedText.text.includes('National Art Center'))
  assert.ok(parsedText.text.includes('SunnyHills Aoyama'))

  const scannedPdf = buildSyntheticPdf([
    'q 500 0 0 700 0 0 cm /Im0 Do Q',
    'q 500 0 0 700 0 0 cm /Im1 Do Q',
  ])
  const parsedScanned = await Parsers.extractPdfTextLayer(scannedPdf)
  assert.equal(parsedScanned.ok, true)
  assert.equal(parsedScanned.classification, 'scanned_pdf')
  assert.equal(parsedScanned.needsMultimodalOcr, true)
  assert.equal(parsedScanned.charsPerPage, 0)

  const geoPlaces = Parsers.extractGeoLinesFromPdfText(parsedText.text)
  assert.equal(geoPlaces.length, 2)
  assert.equal(geoPlaces[0].title, 'National Art Center')
  assert.equal(geoPlaces[0].lat, 35.6653)
  assert.equal(geoPlaces[0].lon, 139.7264)
  assert.equal(geoPlaces[1].title, 'SunnyHills Aoyama by Kengo Kuma')
  assert.equal(geoPlaces[1].lat, 35.6641)
  assert.equal(geoPlaces[1].lon, 139.7138)
})

test('inspectLocalImportFile routes structured GPX/KML/CSV to 0-AI local mode and PDFs to text/scanned classification', async () => {
  const gpxOut = await Parsers.inspectLocalImportFile({
    filename: 'trail.gpx',
    text: '<gpx version="1.1"><wpt lat="35.0116" lon="135.7681"><name>Kyoto</name></wpt></gpx>',
  })
  assert.equal(gpxOut.ok, true)
  assert.equal(gpxOut.classification, 'structured_local')
  assert.equal(gpxOut.needsAi, false)
  assert.equal(gpxOut.records.length, 1)

  // Delegates seamlessly when StarMapLocalIO is present in host runtime
  const prevIO = globalThis.StarMapLocalIO
  try {
    globalThis.StarMapLocalIO = {
      parseCsvText: () => ({ ok: true, format: 'csv', records: [{ title: 'Blue Bottle', lat: 35.6778, lon: 139.8007 }] }),
    }
    const csvOut = await Parsers.inspectLocalImportFile({
      filename: 'cafes.csv',
      text: 'title,lat,lon,note\nBlue Bottle,35.6778,139.8007,Pour over\n',
    })
    assert.equal(csvOut.ok, true)
    assert.equal(csvOut.classification, 'structured_local')
    assert.equal(csvOut.needsAi, false)
    assert.equal(csvOut.records.length, 1)
  } finally {
    if (prevIO === undefined) delete globalThis.StarMapLocalIO
    else globalThis.StarMapLocalIO = prevIO
  }
})
