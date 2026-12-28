import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { bootMapHost, createFakeIndexedDbBacking } from './map-host-test-harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAP_HOST_DIR = path.resolve(__dirname, '../map-host')

async function flushFrames(ms = 60) {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function createFakeMapLibre(initialCamera = {}) {
  const createdMaps = []

  class FakeMarker {
    constructor(opts = {}) {
      this._el = opts.element || null
      this._lngLat = [0, 0]
      this._map = null
    }
    setLngLat(ll) {
      this._lngLat = ll
      return this
    }
    addTo(m) {
      this._map = m
      m.lastMarker = this._el
      return this
    }
    remove() {
      this._map = null
    }
  }

  class FakeAttributionControl {}

  class FakeMap {
    constructor(opts = {}) {
      this._listeners = new Map()
      this._onceListeners = new Map()
      this._sources = new Map()
      this._layers = new Map()
      const initCenter = Array.isArray(initialCamera.center)
        ? initialCamera.center
        : (Array.isArray(opts.center) ? opts.center : [122, 31])
      this._center = { lng: Number(initCenter[0]), lat: Number(initCenter[1]) }
      this._zoom = Number(initialCamera.zoom ?? opts.zoom ?? 2.55)
      this._bearing = Number(initialCamera.bearing ?? opts.bearing ?? 0)
      this._pitch = Number(initialCamera.pitch ?? opts.pitch ?? 14)
      this.calls = { jumpTo: [], easeTo: [], flyTo: [], fitBounds: [], stop: 0 }
      createdMaps.push(this)
      if (!initialCamera.deferLoad) queueMicrotask(() => this._emit('load', {}))
    }

    on(type, layerOrFn, maybeFn) {
      const fn = typeof layerOrFn === 'function' ? layerOrFn : maybeFn
      const key = typeof layerOrFn === 'function' ? type : `${type}:${layerOrFn}`
      if (!fn) return
      let list = this._listeners.get(key)
      if (!list) {
        list = []
        this._listeners.set(key, list)
      }
      list.push(fn)
    }

    once(type, fn) {
      if (typeof fn !== 'function') return
      let list = this._onceListeners.get(type)
      if (!list) {
        list = []
        this._onceListeners.set(type, list)
      }
      list.push(fn)
    }

    _emit(type, ev = {}) {
      const list = (this._listeners.get(type) || []).slice()
      for (const fn of list) fn(ev)
      const onceList = (this._onceListeners.get(type) || []).slice()
      this._onceListeners.delete(type)
      for (const fn of onceList) fn(ev)
    }

    _applyCamera(opts = {}) {
      if (opts.center) {
        if (Array.isArray(opts.center)) {
          this._center = { lng: Number(opts.center[0]), lat: Number(opts.center[1]) }
        } else {
          this._center = {
            lng: Number(opts.center.lng ?? opts.center.lon ?? this._center.lng),
            lat: Number(opts.center.lat ?? this._center.lat),
          }
        }
      }
      if (typeof opts.zoom === 'number' && Number.isFinite(opts.zoom)) this._zoom = opts.zoom
      if (typeof opts.bearing === 'number' && Number.isFinite(opts.bearing)) this._bearing = opts.bearing
      if (typeof opts.pitch === 'number' && Number.isFinite(opts.pitch)) this._pitch = opts.pitch
    }

    addControl() {}
    resize() {}
    setPadding(padding) { this.lastPadding = padding }
    getPadding() { return this.lastPadding || {} }
    setProjection() {}
    setStyle() { queueMicrotask(() => this._emit('style.load', {})) }
    getCanvas() { return { style: {} } }
    hasImage() { return false }
    addImage() {}

    getSource(id) { return this._sources.get(id) || null }
    addSource(id, def) {
      const src = { ...def, setData(d) { this.data = d } }
      this._sources.set(id, src)
      return src
    }
    getLayer(id) { return this._layers.get(id) || null }
    addLayer(def) { this._layers.set(def.id, def) }

    project([lng, lat]) {
      return { x: (Number(lng) + 180) * 2, y: (90 - Number(lat)) * 2 }
    }

    getCenter() { return { lng: this._center.lng, lat: this._center.lat } }
    getZoom() { return this._zoom }
    getBearing() { return this._bearing }
    getPitch() { return this._pitch }
    getBounds() {
      return {
        getSouth: () => Math.max(-85, this._center.lat - 10),
        getNorth: () => Math.min(85, this._center.lat + 10),
        getWest: () => Math.max(-180, this._center.lng - 10),
        getEast: () => Math.min(180, this._center.lng + 10),
      }
    }

    stop() { this.calls.stop++ }

    jumpTo(opts = {}) {
      this.lastJump = opts
      this._applyCamera(opts)
      this.calls.jumpTo.push({
        center: [this._center.lng, this._center.lat],
        zoom: this._zoom,
        bearing: this._bearing,
        pitch: this._pitch,
      })
      this._emit('moveend', {})
    }

    easeTo(opts = {}) {
      this._applyCamera(opts)
      this.calls.easeTo.push({
        center: [this._center.lng, this._center.lat],
        zoom: this._zoom,
        bearing: this._bearing,
        pitch: this._pitch,
      })
      this._emit('moveend', {})
    }

    flyTo(opts = {}) {
      this.lastFlight = opts
      this._applyCamera(opts)
      this.calls.flyTo.push({
        center: [this._center.lng, this._center.lat],
        zoom: this._zoom,
        bearing: this._bearing,
        pitch: this._pitch,
      })
      this._emit('moveend', {})
    }

    fitBounds(bounds, opts = {}) {
      const [[west, south], [east, north]] = bounds
      this._center = { lng: (west + east) / 2, lat: (south + north) / 2 }
      this._zoom = Math.min(opts.maxZoom ?? 10.5, 8)
      this._bearing = 0
      this._pitch = 0
      this.calls.fitBounds.push({
        bounds,
        center: [this._center.lng, this._center.lat],
        zoom: this._zoom,
      })
      this._emit('moveend', {})
    }

    userMoveCamera({ center, zoom, bearing, pitch }) {
      this._applyCamera({ center, zoom, bearing, pitch })
      this._emit('moveend', {})
    }

    resetCallLog() {
      this.calls.jumpTo = []
      this.calls.easeTo = []
      this.calls.flyTo = []
      this.calls.fitBounds = []
      this.calls.stop = 0
    }
  }

  return {
    maplibregl: {
      Map: FakeMap,
      Marker: FakeMarker,
      AttributionControl: FakeAttributionControl,
      addProtocol() {},
    },
    getMap: () => createdMaps[createdMaps.length - 1] || null,
  }
}

// Re-boots starmap-ui.js inside a fresh VM bootstrapped by bootMapHost's faithful DOM/IDB
// with a synthetic maplibregl injected prior to UI execution, leaving harness files untouched.
async function bootMapHostWithFakeMap(opts = {}) {
  const fakeMap = createFakeMapLibre(opts.initialCamera || {})
  const idbBacking = opts.idbBacking || createFakeIndexedDbBacking()
  const storageBacking = opts.localStorageBacking || new Map()
  const freshBase = await bootMapHost({ ...opts, idbBacking, localStorageBacking: storageBacking })
  const freshDoc = freshBase.document
  const origCreateElement = freshDoc.createElement.bind(freshDoc)
  const attachStyleApi = el => {
    if (el && el.style && typeof el.style.setProperty !== 'function') {
      el.style.setProperty = function (k, v) { this[k] = String(v) }
      el.style.getPropertyValue = function (k) { return this[k] ?? '' }
      el.style.removeProperty = function (k) { delete this[k] }
    }
    return el
  }
  freshDoc.createElement = tag => attachStyleApi(origCreateElement(tag))

  // Re-parse body cleanly so event listeners aren't duplicated from freshBase's initial run
  const html = readFileSync(path.join(MAP_HOST_DIR, 'starmap-map-host.html'), 'utf8')
  const bodyMatch = html.match(/<body([^>]*)>([\s\S]*?)<\/body>/i)
  freshDoc.body.innerHTML = bodyMatch ? bodyMatch[2] : ''
  freshDoc._listeners = new Map()
  attachStyleApi(freshDoc.body)
  for (const node of freshDoc.body.querySelectorAll('*')) attachStyleApi(node)

  const winListeners = new Map()
  const dispatchedEvents = []
  const activeTimers = new Set()
  const trackedSetTimeout = (fn, delay, ...args) => {
    const id = setTimeout(() => {
      activeTimers.delete(id)
      fn(...args)
    }, delay)
    activeTimers.add(id)
    return id
  }
  const trackedClearTimeout = id => {
    activeTimers.delete(id)
    clearTimeout(id)
  }
  const sandbox = {
    ...freshBase.window,
    document: freshDoc,
    innerWidth: opts.viewportWidth ?? freshBase.window.innerWidth,
    maplibregl: fakeMap.maplibregl,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    requestAnimationFrame: fn => trackedSetTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => trackedClearTimeout(id),
    addEventListener(type, fn) {
      let list = winListeners.get(type)
      if (!list) {
        list = []
        winListeners.set(type, list)
      }
      list.push(fn)
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev)
      const list = (winListeners.get(ev.type) || []).slice()
      for (const fn of list) fn(ev)
      return true
    },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.globalThis = sandbox

  const ctx = vm.createContext(sandbox)
  for (const name of [
    'starmap-workspace.js',
    'starmap-beta-edit.js',
    'starmap-local-io.js',
    'starmap-local-doc-parsers.js',
    'starmap-ui.js',
  ]) {
    const code = readFileSync(path.join(MAP_HOST_DIR, name), 'utf8')
    vm.runInContext(code, ctx, { filename: name })
  }

  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 5))
    if (!freshDoc.body.inert) break
  }
  const ws = await sandbox.StarMapApp.getWorkspace()
  await flushFrames(30)

  return {
    window: sandbox,
    document: freshDoc,
    app: sandbox.StarMapApp,
    workspace: ws,
    map: fakeMap.getMap(),
    idbBacking,
    localStorageBacking: storageBacking,
    dispatchedEvents,
    dispose() {
      for (const id of activeTimers) clearTimeout(id)
      activeTimers.clear()
    },
  }
}

test('the opaque Android search sheet defers map resizing until close or a wide rotation', async t => {
  const host = await bootMapHostWithFakeMap({ viewportWidth: 412 })
  t.after(() => host.dispose())
  const { window, document, app, map, workspace } = host
  const layerId = 'test:revisit'
  const fields = [{ key: 'f_title', type: 'text' }, { key: 'f_point', type: 'point' }]
  await workspace.save([{ layerId, displayName: 'Film', fields }], [{
    layerId, entryId: 'theatre',
    values: { f_title: '剧院', f_point: { lat: 31, lon: 110, precision: 'exact' } },
  }])
  app.applyWorkspace()
  await app.setActiveLayer(layerId)
  await flushFrames(75)
  window.StarMapAndroidBridge = {}
  const sheet = document.getElementById('modal-cmd')
  const surface = document.getElementById('map')
  const rail = document.getElementById('left-rail')
  rail.inert = true
  const observers = new Set()
  window.MutationObserver = class {
    constructor(cb) { this.notify = cb }
    observe(target) { if (target === sheet) observers.add(this) }
    disconnect() { observers.delete(this) }
  }
  let count = 0
  map.resize = () => { count++ }
  const resize = () => window.dispatchEvent({ type: 'resize' })
  const width = window.innerWidth
  let layoutReads = 0
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    get() { layoutReads++; return width },
  })
  app.openCommandPalette('map')
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  assert.equal(layoutReads, 0, 'do not force a viewport read on open')
  assert.equal(surface.inert, true)
  assert.ok(surface.classList.contains('cmd-covered'))
  assert.equal(sheet.inert, false)
  assert.ok(!rail.classList.contains('cmd-covered'))
  resize()
  resize()
  assert.equal(count, 0)
  assert.equal(observers.size, 1)
  for (const obs of observers) obs.notify()
  assert.equal(count, 0)
  document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} })
  for (const obs of observers) obs.notify()
  assert.equal(count, 1)
  assert.equal(observers.size, 0)
  assert.equal(surface.inert, false)
  assert.ok(!surface.classList.contains('cmd-covered'))
  assert.equal(rail.inert, true, 'preserve an existing input restriction')
  const flights = map.calls.flyTo.length
  app.openCommandPalette('剧院')
  resize()
  document.querySelector('[data-cmd-jump-entry="theatre"]').click()
  for (const obs of observers) obs.notify()
  assert.equal(app.getSelectedEntryId(), 'theatre')
  assert.equal(map.calls.flyTo.length, flights)
  assert.deepEqual(map.calls.jumpTo.at(-1).center, [110, 31])
  assert.deepEqual([map.getCenter().lng, map.getCenter().lat], [110, 31])
  assert.equal(count, 2)
  assert.equal(observers.size, 0)
  assert.equal(surface.inert, false)
  app.openCommandPalette('map')
  resize()
  assert.equal(observers.size, 1)
  window.innerWidth = 900
  resize()
  assert.equal(count, 3)
  assert.equal(observers.size, 0)
  assert.equal(surface.inert, false)
  assert.equal(rail.inert, true)
  app.openCommandPalette('剧院')
  document.querySelector('[data-cmd-jump-entry="theatre"]').click()
  assert.equal(map.calls.flyTo.length, flights + 1)
})

test('an empty browser map starts at the fitted camera without moving twice', async t => {
  for (const [viewportWidth, zoom] of [[1366, 2.45], [390, 1.8]]) {
    const host = await bootMapHostWithFakeMap({ viewportWidth })
    t.after(() => host.dispose())
    const { map, app } = host
    assert.equal(map.getCenter().lng, 118)
    assert.equal(map.getCenter().lat, 31)
    assert.equal(map.getZoom(), zoom)
    assert.equal(map.calls.easeTo.length, 0)
    map._applyCamera({ center: [114, 32], zoom: 4 })
    app.fitAll()
    assert.equal(map.calls.easeTo.length, 1)
    assert.equal(map.getCenter().lng, 118)
    assert.equal(map.getZoom(), zoom)
  }
})

test('a drag during first load is preserved until the user explicitly refits', async t => {
  const host = await bootMapHostWithFakeMap({ initialCamera: { deferLoad: true } })
  t.after(() => host.dispose())
  const { map, app } = host
  map._emit('dragstart')
  map._applyCamera({ center: [110, 28] })
  map._emit('load')
  assert.equal(map.getCenter().lng, 110)
  assert.equal(map.calls.easeTo.length, 0)
  map._emit('moveend')
  app.fitAll()
  assert.equal(map.getCenter().lng, 118)
})

test('Cold-start onboarding highlights primary entry actions in zh-Hans/en and saves name + note without account or location', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { document, app, workspace } = host

  const onb = document.getElementById('empty-onboarding')
  assert.equal(onb.classList.contains('visible'), true, 'cold start must show onboarding')

  const primaryIds = Array.from(document.querySelectorAll('#empty-onboarding [data-onb-priority="primary"]'), el => el.id)
  const secondaryIds = Array.from(document.querySelectorAll('#empty-onboarding [data-onb-priority="secondary"]'), el => el.id)
  assert.deepEqual(primaryIds, ['onb-new-record', 'onb-open-settings'])
  assert.deepEqual(secondaryIds, ['onb-new-layer', 'onb-open-plaza'])

  // Chinese labels
  assert.match(document.getElementById('onb-new-record').textContent, /记一个地点/)
  assert.match(document.getElementById('onb-open-settings').textContent, /整理已有资料/)
  assert.match(document.getElementById('onb-new-layer').textContent, /从模板新建图层/)
  assert.match(document.getElementById('onb-open-plaza').textContent, /逛逛发现广场/)

  // Unified coordinate placeholders in zh-Hans
  assert.equal(document.getElementById('new-rec-coord').getAttribute('placeholder'), '可稍后定位')
  assert.equal(document.getElementById('edit-coord').getAttribute('placeholder'), '可稍后定位')
  assert.equal(document.getElementById('pf-coord').getAttribute('placeholder'), '可稍后定位')

  // English labels are equally clear
  app.setLocale('en')
  assert.match(document.getElementById('onb-new-record').textContent, /Record a Place/)
  assert.match(document.getElementById('onb-open-settings').textContent, /Organize Existing Material/)
  assert.match(document.getElementById('onb-new-layer').textContent, /New Layer from Template/)
  assert.match(document.getElementById('onb-open-plaza').textContent, /Explore Discover Plaza/)
  assert.equal(document.getElementById('new-rec-coord').getAttribute('placeholder'), 'Locate later (optional)')
  assert.equal(document.getElementById('edit-coord').getAttribute('placeholder'), 'Locate later (optional)')
  assert.equal(document.getElementById('pf-coord').getAttribute('placeholder'), 'Locate later (optional)')

  // Switch back to zh-Hans and click primary "记一个地点" with no account and no geolocation
  app.setLocale('zh-Hans')
  document.getElementById('onb-new-record').click()
  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), true)

  // Entry modal explicitly displays target layer, storage location, and unplaced status
  assert.equal(document.getElementById('checkin-target-layer-val').textContent, '我的地图')
  assert.match(document.getElementById('checkin-storage-loc-val').textContent, /本机离线资料库/)
  assert.equal(document.getElementById('checkin-location-status-val').dataset.locState, 'unplaced')
  assert.match(document.getElementById('checkin-location-status-val').textContent, /待定位/)
  assert.equal(document.getElementById('new-rec-coord').value, '')

  // Save with only name and one-line note
  document.getElementById('new-rec-title').value = '青石书屋'
  document.getElementById('new-rec-note').value = '午后窗边光线安静'
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(20)

  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), false)
  assert.equal(onb.classList.contains('visible'), false, 'onboarding hides once first record is saved')

  const recs = app.getLayerRecords()
  assert.equal(recs.length, 1)
  assert.equal(recs[0].title, '青石书屋')
  assert.equal(recs[0].note, '午后窗边光线安静')
  assert.equal(recs[0].lat, null)
  assert.equal(recs[0].lon, null)

  // Verify persistence across reopen
  const reopened = await bootMapHost({ idbBacking })
  const reopenedRecs = reopened.app.getLayerRecords()
  assert.equal(reopenedRecs.length, 1)
  assert.equal(reopenedRecs[0].title, '青石书屋')
  assert.equal(reopenedRecs[0].note, '午后窗边光线安静')
  assert.equal(reopenedRecs[0].lat, null)
  assert.equal(reopenedRecs[0].lon, null)
})

test('Empty coordinates never auto-use map center; explicit Use Map Center fills coords; saved unplaced record can backfill center', async t => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHostWithFakeMap({
    idbBacking,
    initialCamera: { center: [139.7671, 35.6812], zoom: 12.5, bearing: 28, pitch: 20 },
  })
  t.after(() => host.dispose())
  const { document, app, workspace, map } = host
  assert.ok(map, 'fake map instance must initialize')

  // 1. Open entry modal -> blank coord must save unplaced, NOT auto-fill map center [139.7671, 35.6812]
  app.openCheckinModal()
  assert.equal(document.getElementById('new-rec-coord').value, '')
  assert.equal(document.getElementById('new-rec-coord').getAttribute('placeholder'), '可稍后定位')
  document.getElementById('new-rec-title').value = '河岸咖啡馆'
  document.getElementById('new-rec-note').value = '先记名字，稍后落点'
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(20)

  const afterFirst = app.getLayerRecords()
  assert.equal(afterFirst.length, 1)
  assert.equal(afterFirst[0].lat, null, 'blank coordinates must stay null rather than using map center')
  assert.equal(afterFirst[0].lon, null, 'blank coordinates must stay null rather than using map center')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
  assert.equal(document.getElementById('btn-detail-use-center').style.display, 'inline-flex')
  assert.equal(document.getElementById('btn-detail-fly').style.display, 'none')

  // 2. Move map center and backfill the already-saved unplaced record via #btn-detail-use-center
  map.userMoveCamera({ center: [121.4737, 31.2304], zoom: 14, bearing: 15, pitch: 10 })
  document.getElementById('btn-detail-use-center').click()
  await workspace.tail
  await flushFrames(20)

  const backfilled = app.getLayerRecords().find(r => r.title === '河岸咖啡馆')
  assert.equal(backfilled.lat, 31.2304)
  assert.equal(backfilled.lon, 121.4737)
  assert.equal(document.getElementById('btn-detail-use-center').style.display, 'none')
  assert.equal(document.getElementById('btn-detail-fly').style.display, 'inline-flex')

  // Confirm persisted in IndexedDB across reload
  const reopened = await bootMapHost({ idbBacking })
  const persisted = reopened.app.getLayerRecords().find(r => r.title === '河岸咖啡馆')
  assert.equal(persisted.lat, 31.2304)
  assert.equal(persisted.lon, 121.4737)

  // 3. Explicit click on "填入当前中心" inside entry modal populates coordinates & status
  map.userMoveCamera({ center: [114.1694, 22.3193], zoom: 13, bearing: 0, pitch: 0 })
  app.openCheckinModal()
  assert.equal(document.getElementById('checkin-location-status-val').dataset.locState, 'unplaced')
  document.getElementById('btn-use-map-center').click()
  assert.equal(document.getElementById('new-rec-coord').value, '22.31930, 114.16940')
  assert.equal(document.getElementById('checkin-location-status-val').dataset.locState, 'placed')
  assert.match(document.getElementById('checkin-location-status-val').textContent, /已填入当前地图中心/)

  document.getElementById('new-rec-title').value = '海港观景台'
  document.getElementById('new-rec-note').value = '显式点填入中心'
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(20)

  const placedRec = app.getLayerRecords().find(r => r.title === '海港观景台')
  assert.equal(placedRec.lat, 22.3193)
  assert.equal(placedRec.lon, 114.1694)
})

test('Real save failure never reports fake success or drops draft, and retry succeeds cleanly without duplicates', async t => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHostWithFakeMap({
    idbBacking,
    initialCamera: { center: [120.1551, 30.2741], zoom: 12, bearing: 0, pitch: 0 },
  })
  t.after(() => host.dispose())
  const { document, app, workspace, dispatchedEvents } = host

  let commitEvents = 0
  host.window.addEventListener('starmap:local-commit', () => { commitEvents++ })

  // Inject real IndexedDB write failure on entries store
  let failEntriesWrite = true
  idbBacking.hooks.beforePut = ({ storeName }) => {
    if (failEntriesWrite && storeName === 'entries') {
      throw new Error('QuotaExceededError: simulated disk full')
    }
  }

  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '雾晨灯塔'
  document.getElementById('new-rec-note').value = '磁盘满时不得丢草稿'
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(30)

  // Modal remains open with draft intact, error shown, 0 records written, no fake success
  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), true, 'modal must stay open on failure')
  assert.equal(document.getElementById('new-rec-title').value, '雾晨灯塔', 'title draft must be preserved')
  assert.equal(document.getElementById('new-rec-note').value, '磁盘满时不得丢草稿', 'note draft must be preserved')
  assert.equal(document.getElementById('checkin-error-banner').hidden, false, 'error banner must be shown')
  assert.match(document.getElementById('checkin-error-banner').textContent, /保存失败/)
  assert.equal(document.getElementById('toast').textContent.includes('记录已保存'), false, 'must not show fake success toast')
  assert.equal(commitEvents, 0, 'starmap:local-commit must not fire on failed save')
  assert.equal(app.getLayerRecords().length, 0, 'memory must not contain ghost record after failed save')
  assert.equal(workspace.rows.entries.size, 0, 'workspace store must remain clean after failed save')

  // Clear failure and retry with the preserved draft -> saves cleanly once
  failEntriesWrite = false
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(30)

  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), false)
  assert.equal(commitEvents, 1)
  assert.equal(app.getLayerRecords().length, 1)
  assert.equal(app.getLayerRecords()[0].title, '雾晨灯塔')

  // Also verify real save failure on backfill keeps record unplaced and never reports fake success
  failEntriesWrite = true
  document.getElementById('btn-detail-use-center').click()
  await workspace.tail
  await flushFrames(30)

  assert.equal(app.getLayerRecords()[0].lat, null, 'failed backfill must keep record unplaced')
  assert.equal(app.getLayerRecords()[0].lon, null)
  assert.equal(commitEvents, 1)
  assert.match(document.getElementById('toast').textContent, /失败/)

  // Also verify real save failure on inline edit drawer keeps drawer & edited draft intact
  document.getElementById('btn-detail-edit-toggle').click()
  document.getElementById('edit-title').value = '雾晨灯塔修订稿'
  document.getElementById('edit-note').value = '编辑失败保留草稿'
  document.getElementById('detail-edit-form').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(30)

  assert.equal(document.getElementById('detail-edit-form').classList.contains('visible'), true, 'edit drawer must stay open')
  assert.equal(document.getElementById('edit-title').value, '雾晨灯塔修订稿')
  assert.equal(document.getElementById('edit-note').value, '编辑失败保留草稿')
  assert.equal(document.getElementById('edit-error-banner').hidden, false)
  assert.equal(app.getLayerRecords()[0].title, '雾晨灯塔', 'in-memory record must not mutate on failed edit save')
  assert.ok(Array.isArray(dispatchedEvents))
})

test('Double submit is blocked while saving, and layer or account switches never miswrite to wrong destination', async t => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHostWithFakeMap({ idbBacking, profileScope: 'acct-alpha' })
  t.after(() => host.dispose())
  const { document, app, workspace } = host

  const layerA = {
    layerId: 'custom:layer-a',
    displayName: '图层甲',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text' },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '手记' }, type: 'text' },
    ],
  }
  const layerB = {
    layerId: 'custom:layer-b',
    displayName: '图层乙',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text' },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '手记' }, type: 'text' },
    ],
  }
  await workspace.save([layerA, layerB], [
    {
      entryId: 'b-existing',
      layerId: 'custom:layer-b',
      values: { f_title: '乙层原有地点', f_status: 'visited', f_point: { lat: 48.8566, lon: 2.3522, precision: 'exact' } },
    },
  ])
  app.applyWorkspace()
  app.setActiveLayer('custom:layer-a')

  // 1. Double-submit prevention while save is in flight
  const origSave = workspace.save.bind(workspace)
  let saveCalls = 0
  let releaseGate = null
  let gatePromise = null
  workspace.save = function (layers, entries) {
    saveCalls++
    const p = origSave(layers, entries)
    if (!gatePromise) return p
    return gatePromise.then(() => p)
  }

  gatePromise = new Promise(resolve => { releaseGate = resolve })
  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '防双交测试点'
  document.getElementById('new-rec-note').value = '只应保存一次'
  const form = document.getElementById('form-checkin')
  const submitBtn = document.getElementById('btn-checkin-submit')

  form.dispatchEvent({ type: 'submit', bubbles: true })
  assert.equal(submitBtn.disabled, true, 'submit button must disable while save is in flight')
  form.dispatchEvent({ type: 'submit', bubbles: true })
  assert.equal(saveCalls, 1, 'second submit while in flight must be ignored')

  releaseGate()
  gatePromise = null
  await flushFrames(30)
  assert.equal(app.getLayerRecords('custom:layer-a').length, 1)
  assert.equal(app.getLayerRecords('custom:layer-b').length, 1)

  // 2. Layer switch BEFORE submit blocks miswrite and keeps draft
  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '切层防误写草稿'
  document.getElementById('new-rec-note').value = '不应落入图层乙'
  app.setActiveLayer('custom:layer-b')
  assert.equal(document.getElementById('checkin-error-banner').hidden, false)

  const beforeMismatchCalls = saveCalls
  form.dispatchEvent({ type: 'submit', bubbles: true })
  await flushFrames(20)
  assert.equal(saveCalls, beforeMismatchCalls, 'submit after layer switch must be blocked')
  assert.equal(app.getLayerRecords('custom:layer-a').length, 1)
  assert.equal(app.getLayerRecords('custom:layer-b').length, 1)
  assert.equal(document.getElementById('new-rec-title').value, '切层防误写草稿')

  // Close modal and test 3. Layer switch DURING in-flight save writes ONLY to original layer A
  document.querySelector('#modal-checkin [data-close-modal="modal-checkin"]').click()
  app.setActiveLayer('custom:layer-a')
  gatePromise = new Promise(resolve => { releaseGate = resolve })
  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '保存中切层记录'
  document.getElementById('new-rec-note').value = '仍应归属图层甲'
  form.dispatchEvent({ type: 'submit', bubbles: true })

  // Switch to Layer B and select Layer B's record while Layer A's save is still pending
  app.setActiveLayer('custom:layer-b')
  app.selectEntry('b-existing', true)

  releaseGate()
  gatePromise = null
  await flushFrames(40)

  assert.equal(app.getLayerRecords('custom:layer-a').some(r => r.title === '保存中切层记录'), true)
  assert.equal(app.getLayerRecords('custom:layer-b').some(r => r.title === '保存中切层记录'), false, 'must never write into layer B')
  assert.equal(app.getActiveLayer().layerId, 'custom:layer-b')
  assert.equal(app.getSelectedEntryId(), 'b-existing', 'in-flight Layer A completion must not hijack Layer B selection')

  // 4. Account switch BEFORE submit closes & clears draft; DURING in-flight save never pollutes target account
  app.setActiveLayer('custom:layer-a')
  gatePromise = new Promise(resolve => { releaseGate = resolve })
  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '甲账号在途记录'
  document.getElementById('new-rec-note').value = '绝不能串到乙账号'
  form.dispatchEvent({ type: 'submit', bubbles: true })

  // Switch account to acct-beta while acct-alpha save is still pending
  await app.switchAccount('acct-beta')
  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), false)
  assert.equal(document.getElementById('new-rec-title').value, '')

  releaseGate()
  gatePromise = null
  await flushFrames(40)

  assert.equal(app.getAccountScope(), 'acct-beta')
  assert.equal(app.getLayerRecords().some(r => r.title === '甲账号在途记录'), false, 'acct-alpha in-flight save must never leak into acct-beta')
  assert.equal(document.getElementById('toast').textContent.includes('记录已保存'), false)
})

test('DOM and WebGL pins open details immediately without changing other camera flights', async t => {
  const host = await bootMapHostWithFakeMap({ idbBacking: createFakeIndexedDbBacking() })
  t.after(() => host.dispose())
  const { document, app, workspace, map } = host
  const layer = app.getActiveLayer()
  await workspace.save([layer], [{
    entryId: 'pin', layerId: layer.layerId,
    values: { f_title: '河湾图书馆', f_point: { lat: 35, lon: 139, precision: 'exact' } },
  }])
  app.applyWorkspace()
  await flushFrames()

  function checkPin() {
    assert.equal(document.getElementById('detail-title').textContent, '河湾图书馆')
    assert.ok(document.getElementById('detail-card').classList.contains('open'))
    assert.ok(document.body.classList.contains('pin-selected'))
    assert.ok(map.lastFlight.duration > 0 && map.lastFlight.duration <= 250)
    assert.ok(map.lastFlight.zoom >= 6.8)
    assert.deepEqual(Array.from(map.lastFlight.center), [139, 35])
    assert.ok(map.lastFlight.padding.right > 0)
    document.getElementById('btn-close-detail').click()
    assert.ok(!document.body.classList.contains('pin-selected'))
    assert.equal(document.getElementById('detail-title').textContent, '')
  }

  map.lastMarker.dispatchEvent({ type: 'click', stopPropagation() {} })
  checkPin()
  const originalEvent = {}
  map._emit('click:starmap-webgl-unclustered-point', {
    features: [{ properties: { entryId: 'pin' } }], originalEvent,
  })
  assert.equal(originalEvent._starmapHandled, true)
  checkPin()
  app.selectEntry('pin', true)
  assert.equal(map.lastFlight.duration, undefined)
  assert.ok(!document.body.classList.contains('pin-selected'))
  assert.ok(document.getElementById('detail-card').classList.contains('open'))

  const railButton = document.getElementById('btn-toggle-rail')
  const resize = width => {
    host.window.innerWidth = width
    host.window.dispatchEvent({ type: 'resize' })
  }
  resize(768)
  assert.equal(railButton.getAttribute('aria-expanded'), 'false')
  assert.equal(map.lastPadding.left, 24)
  resize(390)
  assert.equal(map.lastPadding.bottom, 360)
  const sheet = document.getElementById('detail-card')
  Object.defineProperty(sheet, 'offsetTop', { configurable: true, value: 239 })
  host.window.innerHeight = 842
  resize(412)
  assert.equal(map.lastPadding.bottom, 603)
  host.window.innerHeight = 530
  resize(412)
  assert.equal(map.lastPadding.bottom, 291)
  Object.defineProperty(sheet, 'offsetTop', { value: 70 })
  resize(412)
  assert.equal(map.lastPadding.bottom, 422)
  host.window.innerHeight = 842
  resize(1366)
  assert.equal(railButton.getAttribute('aria-expanded'), 'true')
  assert.equal(map.lastPadding.left, 296)
  resize(768)
  document.getElementById('btn-close-detail').click()
  assert.equal(railButton.getAttribute('aria-expanded'), 'true')
  assert.equal(map.lastPadding.right, 24)
  map.lastMarker.dispatchEvent({ type: 'click', stopPropagation() {} })
  assert.equal(map.lastFlight.padding.left, 24)
  assert.equal(railButton.getAttribute('aria-expanded'), 'false')
  railButton.click()
  assert.equal(railButton.getAttribute('aria-expanded'), 'true')
  railButton.click()
  document.getElementById('btn-close-detail').click()
  resize(1366)
  assert.equal(railButton.getAttribute('aria-expanded'), 'false')

  resize(768)
  const flights = map.calls.flyTo.length
  host.window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' })
  map.lastMarker.dispatchEvent({ type: 'click', stopPropagation() {} })
  assert.equal(map.calls.flyTo.length, flights)
  assert.equal(map.lastJump.padding.left, 24)
  assert.equal(map.lastJump.padding.right, 378)
  assert.deepEqual(Array.from(map.lastJump.center), [139, 35])
})

test('Per-layer revisit restores filter, selected record, and camera (zoom + bearing + pitch) across A->B->A and Table->Map without auto-fit override', async t => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHostWithFakeMap({ idbBacking })
  t.after(() => host.dispose())
  const { document, app, workspace, map } = host

  const layerA = {
    layerId: 'custom:tokyo',
    displayName: '东京层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '手记' }, type: 'text', searchable: true },
    ],
  }
  const layerB = {
    layerId: 'custom:paris',
    displayName: '巴黎层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
      { key: 'f_note', label: { 'zh-Hans': '手记' }, type: 'text', searchable: true },
    ],
  }
  await workspace.save([layerA, layerB], [
    { entryId: 'a1', layerId: 'custom:tokyo', values: { f_title: '东京塔北侧', f_status: 'visited', f_point: { lat: 35.6586, lon: 139.7454, precision: 'exact' } } },
    { entryId: 'a2', layerId: 'custom:tokyo', values: { f_title: '代官山书店', f_status: 'queued', f_point: { lat: 35.6487, lon: 139.7001, precision: 'exact' } } },
    { entryId: 'a3', layerId: 'custom:tokyo', values: { f_title: '东京待定笔记', f_status: 'queued' } },
    { entryId: 'b1', layerId: 'custom:paris', values: { f_title: '塞纳河书摊', f_status: 'visited', f_point: { lat: 48.853, lon: 2.3499, precision: 'exact' } } },
    { entryId: 'b2', layerId: 'custom:paris', values: { f_title: '玛黑区画廊', f_status: 'queued', f_point: { lat: 48.8575, lon: 2.3622, precision: 'exact' } } },
  ])
  app.applyWorkspace()

  // Layer A: filter = visited, selected = a1, custom camera with zoom + bearing + pitch
  app.setActiveLayer('custom:tokyo')
  await flushFrames(30)
  document.querySelector('.filter-pill[data-filter="visited"]').click()
  app.selectEntry('a1', true)
  map.userMoveCamera({ center: [139.7454, 35.6586], zoom: 14.2, bearing: 68, pitch: 35 })

  // Switch to Layer B (first visit -> auto-fit runs, filter defaults to all, selection empty)
  app.setActiveLayer('custom:paris')
  await flushFrames(30)
  assert.equal(app.getFilter(), 'all')
  assert.equal(app.getSelectedEntryId(), null)
  assert.equal(document.getElementById('detail-card').classList.contains('open'), false)

  // Set Layer B independent state: filter = wishlist, selected = b2, custom Paris camera
  document.querySelector('.filter-pill[data-filter="wishlist"]').click()
  app.selectEntry('b2', true)
  map.userMoveCamera({ center: [2.3622, 48.8575], zoom: 15.5, bearing: -120, pitch: 42 })

  // Switch B -> A: verify exact restoration and ZERO auto-fit overwrite
  map.resetCallLog()
  app.setActiveLayer('custom:tokyo')
  await flushFrames(60)

  assert.equal(app.getFilter(), 'visited')
  assert.equal(document.querySelector('.filter-pill[data-filter="visited"]').classList.contains('active'), true)
  assert.equal(document.getElementById('table-filter').value, 'visited')
  assert.equal(app.getSelectedEntryId(), 'a1')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
  assert.equal(document.getElementById('detail-title').textContent, '东京塔北侧')

  assert.equal(map.calls.fitBounds.length, 0, 'restored layer camera must not be overwritten by fitBounds')
  assert.equal(map.calls.easeTo.length, 0, 'restored layer camera must not be overwritten by easeTo')
  assert.equal(map.getCenter().lng, 139.7454)
  assert.equal(map.getCenter().lat, 35.6586)
  assert.equal(map.getZoom(), 14.2)
  assert.equal(map.getBearing(), 68)
  assert.equal(map.getPitch(), 35)

  // Switch A -> B: verify Layer B independent state & Paris camera restored without auto-fit overwrite
  map.resetCallLog()
  app.setActiveLayer('custom:paris')
  await flushFrames(60)

  assert.equal(app.getFilter(), 'wishlist')
  assert.equal(app.getSelectedEntryId(), 'b2')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
  assert.equal(document.getElementById('detail-title').textContent, '玛黑区画廊')
  assert.equal(map.calls.fitBounds.length, 0)
  assert.equal(map.calls.easeTo.length, 0)
  assert.equal(map.getCenter().lng, 2.3622)
  assert.equal(map.getCenter().lat, 48.8575)
  assert.equal(map.getZoom(), 15.5)
  assert.equal(map.getBearing(), -120)
  assert.equal(map.getPitch(), 42)

  // Switch via Table view: B (map) -> Table -> A (table) -> Map must restore Layer A's Tokyo camera
  app.setView('table')
  app.setActiveLayer('custom:tokyo')
  map.resetCallLog()
  app.setView('map')
  await flushFrames(80)

  assert.equal(map.calls.fitBounds.length, 0)
  assert.equal(map.calls.easeTo.length, 0)
  assert.equal(map.getCenter().lng, 139.7454)
  assert.equal(map.getCenter().lat, 35.6586)
  assert.equal(map.getZoom(), 14.2)
  assert.equal(map.getBearing(), 68)
})

test('Invalidates stale selection/camera on filter change, deletion, revocation, and account switch while preserving cross-layer jump & visibility rules', async t => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHostWithFakeMap({ idbBacking, profileScope: 'acct-alpha' })
  t.after(() => host.dispose())
  const { document, app, workspace, map } = host

  const layerA = {
    layerId: 'custom:alpha-a',
    displayName: '甲层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
    ],
  }
  const layerB = {
    layerId: 'custom:alpha-b',
    displayName: '乙层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
    ],
  }
  const secretLayer = {
    layerId: 'shared:secret-s',
    displayName: '受限共享层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true, searchable: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', searchable: true },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point' },
    ],
  }

  await workspace.save([layerA, layerB, secretLayer], [
    { entryId: 'a1', layerId: 'custom:alpha-a', values: { f_title: '甲层已访地标', f_status: 'visited', f_point: { lat: 35.68, lon: 139.76, precision: 'exact' } } },
    { entryId: 'a2', layerId: 'custom:alpha-a', values: { f_title: '甲层待跟进点', f_status: 'queued', f_point: { lat: 35.69, lon: 139.77, precision: 'exact' } } },
    { entryId: 'b1', layerId: 'custom:alpha-b', values: { f_title: '乙层可删地点', f_status: 'visited', f_point: { lat: 48.85, lon: 2.35, precision: 'exact' } } },
    { entryId: 's1', layerId: 'shared:secret-s', values: { f_title: '绝密私房点', f_status: 'visited', f_point: { lat: 22.2827, lon: 114.1549, precision: 'exact' } } },
  ])
  app.applyWorkspace()

  // 1. Filter change invalidates selected record that no longer passes filter
  app.setActiveLayer('custom:alpha-a')
  app.setFilter('visited')
  app.selectEntry('a1', true)
  assert.equal(app.getSelectedEntryId(), 'a1')

  app.setFilter('wishlist')
  assert.equal(app.getSelectedEntryId(), null, 'filtered-out selection must be cleared immediately')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), false)

  // A -> B -> A must not resurrect filtered-out a1
  app.setActiveLayer('custom:alpha-b')
  app.setActiveLayer('custom:alpha-a')
  assert.equal(app.getFilter(), 'wishlist')
  assert.equal(app.getSelectedEntryId(), null)

  // 2. Explicit cross-layer jump from Command Palette overrides layer filter/camera cleanly
  app.setActiveLayer('custom:alpha-b')
  app.openCommandPalette('甲层已访地标')
  const jumpBtn = document.querySelector('#cmd-results [data-cmd-jump-entry="a1"]')
  assert.ok(jumpBtn, 'cross-layer command palette hit must exist')
  jumpBtn.click()
  await flushFrames(30)
  assert.equal(app.getActiveLayer().layerId, 'custom:alpha-a')
  assert.equal(app.getSelectedEntryId(), 'a1')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
  assert.equal(app.getFilter(), 'all', 'explicit cross-layer jump relaxes incompatible filter so target is visible')
  assert.equal(map.getCenter().lat, 35.68)
  assert.equal(map.getCenter().lng, 139.76)

  // 3. Deletion clears saved selection on layer B
  app.setActiveLayer('custom:alpha-b')
  app.selectEntry('b1', true)
  document.getElementById('btn-detail-edit-toggle').click()
  document.getElementById('btn-edit-delete').click()
  await workspace.tail
  app.setActiveLayer('custom:alpha-a')
  app.setActiveLayer('custom:alpha-b')
  assert.equal(app.getSelectedEntryId(), null)
  assert.equal(document.getElementById('detail-card').classList.contains('open'), false)

  // 4. Revocation purges layer view state and moves camera off revoked private coordinates
  app.setActiveLayer('shared:secret-s')
  app.selectEntry('s1', true)
  map.userMoveCamera({ center: [114.1549, 22.2827], zoom: 17.2, bearing: 95, pitch: 48 })
  assert.ok(app.getLayerViewState('shared:secret-s'))

  app.revokeLayerAccess('shared:secret-s')
  assert.equal(app.getLayerViewState('shared:secret-s'), null, 'revoked layer state must be purged')
  assert.notEqual(app.getActiveLayer().layerId, 'shared:secret-s')
  assert.notEqual(map.getBearing(), 95, 'live camera must move off revoked layer private bearing')
  assert.equal(Math.abs(map.getCenter().lat - 22.2827) > 0.5 || Math.abs(map.getCenter().lng - 114.1549) > 0.5, true,
    'live camera must leave revoked private coordinates')
  // Visibility rule preserved: attempting to switch back to revoked layer stays blocked
  app.setActiveLayer('shared:secret-s')
  assert.notEqual(app.getActiveLayer().layerId, 'shared:secret-s')

  // 5. Account switch purges all per-layer states and resets live private camera so nothing carries to Account B
  app.setActiveLayer('custom:alpha-a')
  app.setFilter('visited')
  app.selectEntry('a1', true)
  map.userMoveCamera({ center: [139.76, 35.68], zoom: 16.8, bearing: 144, pitch: 50 })

  await app.switchAccount('acct-beta')
  await flushFrames(30)
  assert.equal(app.getAccountScope(), 'acct-beta')
  assert.equal(app.getFilter(), 'all')
  assert.equal(app.getSelectedEntryId(), null)
  assert.equal(document.getElementById('detail-card').classList.contains('open'), false)
  assert.equal(app.getLayerViewState('custom:alpha-a'), null)
  assert.equal(map.getBearing(), 0, 'account switch must reset private bearing to 0')
  assert.notEqual(map.getZoom(), 16.8, 'account switch must not carry previous account private zoom')
  assert.equal(Math.abs(map.getCenter().lng - 139.76) > 1, true, 'account switch must not carry previous account private coordinates')
})

test('renderFields and fieldInput show bilingual read-only preserved hints only for unsupported legacy fields while normal fields stay editable', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const host = await bootMapHost({ idbBacking })
  const { document, app, workspace } = host

  const legacyLayer = {
    layerId: 'custom:legacy-compat',
    displayName: '旧字段兼容层',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称', en: 'Name' }, type: 'text', required: true },
      { key: 'f_status', label: { 'zh-Hans': '状态', en: 'Status' }, type: 'text' },
      { key: 'f_point', label: { 'zh-Hans': '坐标', en: 'Point' }, type: 'point' },
      { key: 'architect', label: { 'zh-Hans': '建筑师', en: 'Architect' }, type: 'text' },
      { key: 'style', label: { 'zh-Hans': '风格', en: 'Style' }, type: 'select', options: ['modern', 'timber'] },
      { key: 'legacy_formula', label: { 'zh-Hans': '旧公式字段', en: 'Legacy Formula' }, type: 'formula' },
      { key: 'legacy_payload', label: { 'zh-Hans': '旧结构对象', en: 'Legacy Object' }, type: 'text' },
      { key: 'legacy_select_no_opts', label: { 'zh-Hans': '旧无选项单选', en: 'Legacy Select' }, type: 'select' },
    ],
  }
  await workspace.save([legacyLayer], [
    {
      entryId: 'leg-1',
      layerId: 'custom:legacy-compat',
      values: {
        f_title: '旧档建筑',
        f_status: 'visited',
        architect: '旧建筑师',
        style: 'modern',
        legacy_formula: 'SUM(a,b)',
        legacy_payload: { schema: 1, tag: 'kept' },
        legacy_select_no_opts: 'legacy_opt',
      },
    },
  ])
  app.applyWorkspace()
  app.setActiveLayer('custom:legacy-compat')
  app.selectEntry('leg-1', true)
  document.getElementById('btn-detail-edit-toggle').click()

  // Unsupported legacy fields are read-only with visible zh-Hans explanation + accessible name
  for (const key of ['legacy_formula', 'legacy_payload', 'legacy_select_no_opts']) {
    const inp = document.querySelector(`#edit-fields [data-field-key="${key}"]`)
    assert.ok(inp, `${key} input must render`)
    assert.equal(inp.readOnly, true, `${key} must be readOnly`)
    assert.equal(inp.getAttribute('aria-readonly'), 'true')
    assert.match(inp.getAttribute('aria-label') || '', /只读保留/)
    const descId = inp.getAttribute('aria-describedby')
    assert.ok(descId, `${key} must link aria-describedby`)
    const hint = document.getElementById(descId)
    assert.ok(hint, `${key} visible hint node must exist`)
    assert.match(hint.textContent, /只读保留/)
  }

  // Supported normal fields remain editable with no read-only hint
  const archInp = document.querySelector('#edit-fields [data-field-key="architect"]')
  const styleSel = document.querySelector('#edit-fields [data-field-key="style"]')
  assert.equal(Boolean(archInp.readOnly), false, 'normal text field must remain editable')
  assert.equal(archInp.getAttribute('aria-readonly'), null)
  assert.equal(archInp.getAttribute('aria-describedby'), null)
  assert.equal(Boolean(styleSel.readOnly), false, 'normal select field must remain editable')

  // Edit normal fields and save -> normal fields update, legacy fields stay intact
  archInp.value = '新建筑师'
  styleSel.value = 'timber'
  document.getElementById('detail-edit-form').dispatchEvent({ type: 'submit', bubbles: true })
  await workspace.tail
  await flushFrames(20)

  const savedEntry = workspace.rows.entries.get('leg-1')
  assert.equal(savedEntry.values.architect, '新建筑师')
  assert.equal(savedEntry.values.style, 'timber')
  assert.equal(savedEntry.values.legacy_formula, 'SUM(a,b)')
  assert.deepEqual(savedEntry.values.legacy_payload, { schema: 1, tag: 'kept' })
  assert.equal(savedEntry.values.legacy_select_no_opts, 'legacy_opt')

  // English locale renders concise English read-only preserved explanation and accessible name
  app.setLocale('en')
  document.getElementById('btn-detail-edit-toggle').click()
  const enFormulaInp = document.querySelector('#edit-fields [data-field-key="legacy_formula"]')
  assert.equal(enFormulaInp.readOnly, true)
  assert.match(enFormulaInp.getAttribute('aria-label') || '', /Read-only preserved/)
  const enHint = document.getElementById(enFormulaInp.getAttribute('aria-describedby'))
  assert.match(enHint.textContent, /Read-only preserved/)
})
