import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost } from './map-host-test-harness.mjs'

async function bootWithPendingMap({ deferStyle = false } = {}) {
  const loads = []
  const host = await bootMapHost({
    beforeScripts(doc) {
      if (deferStyle) {
        const link = doc.getElementById('map-engine-style') || doc.createElement('link')
        link.setAttribute('id', 'map-engine-style')
        link.setAttribute('data-href', 'vendor/maplibre-gl.css')
        if (!link.parentNode) doc.body.appendChild(link)
      }
      const template = doc.createElement('template')
      template.setAttribute('id', 'map-engine-scripts')
      template.content = doc.createElement('div')
      for (const src of ['vendor/maplibre-gl.js', 'vendor/pmtiles.js']) {
        const script = doc.createElement('script')
        script.setAttribute('src', src)
        template.content.appendChild(script)
      }
      doc.body.appendChild(template)
      doc.head = { appendChild(script) { loads.push(script) } }
    },
  })
  return { ...host, loads }
}

test('Slow map assets do not hold the workspace or reset the selected view on failure', async () => {
  const { app, document, loads } = await bootWithPendingMap()
  assert.deepEqual(loads.map(s => s.src), ['vendor/maplibre-gl.js', 'vendor/pmtiles.js'])
  assert.ok(loads.every(s => s.async === false))
  assert.equal(document.body.inert, false)
  assert.ok(app.getActiveLayer()?.layerId)
  const pending = document.getElementById('map-engine-pending')
  const failed = document.getElementById('map-unavailable')
  assert.equal(pending.hidden, true)
  document.getElementById('btn-dismiss-onboarding').click()
  assert.equal(pending.hidden, false)
  assert.equal(failed.hidden, true)
  app.setView('table')
  assert.equal(pending.hidden, true)
  loads[0].onerror()
  loads[1].onload()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(document.body.classList.contains('view-table'))
  assert.equal(failed.hidden, true)
  app.setView('map')
  assert.equal(pending.hidden, true)
  assert.equal(failed.hidden, false)
})

test('A deferred map stylesheet gates the canvas but not the workspace, even on failure', async () => {
  for (const event of ['onload', 'onerror']) {
    const { document, loads, app, window } = await bootWithPendingMap({ deferStyle: true })
    let attempts = 0
    window.maplibregl = {
      Map: class {
        constructor() {
          attempts++
          throw new Error('simulate missing WebGL after style load')
        }
      },
    }
    const link = document.getElementById('map-engine-style')
    assert.equal(link.href, 'vendor/maplibre-gl.css')
    assert.equal(document.body.inert, false)
    assert.ok(app.getActiveLayer()?.layerId)
    document.getElementById('btn-dismiss-onboarding').click()
    for (const script of loads) script.onload()
    await new Promise(resolve => setTimeout(resolve, 0))
    const pending = document.getElementById('map-engine-pending')
    assert.equal(pending.hidden, false)
    assert.equal(attempts, 0)
    app.setView('table')
    link[event]()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(attempts, event === 'onload' ? 1 : 0)
    assert.ok(document.body.classList.contains('view-table'))
    app.setView('map')
    assert.equal(pending.hidden, true)
    assert.equal(document.getElementById('map-unavailable').hidden, false)
  }
})

test('Map construction consumes early basemap settings once and still applies changes made while loading', async () => {
  for (const late of [false, true]) {
    const { app, window, loads } = await bootWithPendingMap()
    const styles = []
    let loaded
    window.maplibregl = {
      Map: class {
        constructor(options) { styles.push(options.style) }
        addControl() {}
        on(event, fn) { if (event === 'load') loaded = fn }
        once() {}
        getCenter() { return { lng: 0, lat: 0 } }
        getZoom() { return 2 }
        getPitch() { return 0 }
        getBearing() { return 0 }
        setStyle(style) { styles.push(style) }
      },
      AttributionControl: class {},
    }
    app.setView('table')
    const tiles = name => ({ vectorTiles: ['https://example.invalid/' + name + '/{z}/{x}/{y}.pbf'] })
    app.setBasemapConfig(tiles('early'))
    for (const asset of loads) asset.onload()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(typeof loaded, 'function')
    assert.match(JSON.stringify(styles[0]), /example\.invalid\/early/)
    if (late) app.setBasemapConfig(tiles('late'))
    loaded()
    assert.equal(styles.length, late ? 2 : 1)
    if (late) assert.match(JSON.stringify(styles[1]), /example\.invalid\/late/)
  }
})

test('A missing renderer offers the table after onboarding without covering a shared page', async () => {
  const { document, app } = await bootMapHost({ pathname: '/' })
  const fallback = document.getElementById('map-unavailable')
  assert.equal(fallback.hidden, true)
  document.getElementById('btn-dismiss-onboarding').click()
  assert.equal(fallback.hidden, false)
  document.getElementById('btn-fallback-table').click()
  assert.ok(document.body.classList.contains('view-table'))
  assert.equal(fallback.hidden, true)
  app.setView('map')
  assert.equal(fallback.hidden, false)
  const share = await bootMapHost({ pathname: '/s/demo' })
  assert.equal(share.document.getElementById('map-unavailable').hidden, true)
})

test('Empty library shows onboarding on normal root path and suppresses it on /s/<token> share landing routes', async () => {
  // Normal root route with empty workspace shows #empty-onboarding
  const normalHost = await bootMapHost({ pathname: '/' })
  const normalOnb = normalHost.document.getElementById('empty-onboarding')
  assert.ok(normalOnb, '#empty-onboarding element must exist')
  assert.equal(normalOnb.classList.contains('visible'), true, 'normal empty library must show onboarding')

  // Share landing route /s/<token> suppresses #empty-onboarding even with 0 entries
  const shareHost = await bootMapHost({ pathname: '/s/demo-share-token-01' })
  const shareOnb = shareHost.document.getElementById('empty-onboarding')
  assert.ok(shareOnb, '#empty-onboarding element must exist')
  assert.equal(shareOnb.classList.contains('visible'), false, '/s/<token> must suppress empty-library onboarding')

  // Trailing slash /s/<token>/ also suppresses onboarding
  const shareSlashHost = await bootMapHost({ pathname: '/s/demo-share-token-02/' })
  assert.equal(
    shareSlashHost.document.getElementById('empty-onboarding').classList.contains('visible'),
    false,
    '/s/<token>/ must suppress empty-library onboarding',
  )

  // Non-token paths like /s/ or /share/foo remain normal empty library routes
  const bareSlashHost = await bootMapHost({ pathname: '/s/' })
  assert.equal(
    bareSlashHost.document.getElementById('empty-onboarding').classList.contains('visible'),
    true,
    '/s/ without token must not suppress normal empty-library onboarding',
  )
})

test('Share modal dispatches starmap:share-modal-open with detail.layer and getLayerRecords(layerId) returns layer records', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { window, app, workspace } = host

  const layer = {
    layerId: 'custom:share-check',
    displayName: '分享联验图层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
    ],
  }
  const entries = [
    {
      entryId: 'sh-1',
      layerId: layer.layerId,
      values: {
        f_title: '分享点位一',
        f_status: 'visited',
        f_point: { lat: 31.2304, lon: 121.4737, precision: 'exact' },
      },
    },
    {
      entryId: 'sh-2',
      layerId: layer.layerId,
      values: {
        f_title: '分享点位二',
        f_status: 'queued',
        f_point: { lat: 39.9042, lon: 116.4074, precision: 'exact' },
      },
    },
  ]

  await workspace.save([layer], entries)
  app.applyWorkspace()

  let capturedEvent = null
  window.addEventListener('starmap:share-modal-open', ev => {
    capturedEvent = ev
  })

  assert.equal(app.openShareModal(layer.layerId), true)
  assert.ok(capturedEvent, 'starmap:share-modal-open event must be dispatched')
  assert.ok(capturedEvent.detail && capturedEvent.detail.layer, 'event.detail.layer must be provided')
  assert.equal(capturedEvent.detail.layer.layerId, layer.layerId)
  assert.equal(capturedEvent.detail.layer.displayName, '分享联验图层')

  const recs = Array.from(app.getLayerRecords(layer.layerId))
  assert.equal(recs.length, 2)
  assert.deepEqual(recs.map(r => r.entryId).sort(), ['sh-1', 'sh-2'])
})
