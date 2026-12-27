import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bootMapHost } from './map-host-test-harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAP_HOST_DIR = path.resolve(__dirname, '../map-host')

function simulateViewport(window, width, height, { fireOrientation = false } = {}) {
  window.innerWidth = width
  window.innerHeight = height
  window.dispatchEvent({ type: 'resize' })
  if (fireOrientation) {
    window.dispatchEvent({ type: 'orientationchange' })
  }
}

function dispatchDocKey(document, key) {
  const ev = {
    type: 'keydown',
    key,
    bubbles: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this._stopped = true },
  }
  document.dispatchEvent(ev)
  return ev
}

async function seedTwoLayers(host) {
  const { window, app, workspace } = host
  const WS = window.StarMapWorkspace
  const layerA = WS.instantiate({ layerId: 'layer-nav-a', displayName: '海港观测点' }, 'blank')
  const layerB = WS.instantiate({ layerId: 'layer-nav-b', displayName: '城市书店志' }, 'blank')
  const entries = [
    {
      entryId: 'rec-nav-1',
      layerId: layerA.layerId,
      values: {
        f_title: '北岸灯塔',
        f_status: 'visited',
        f_note: '初始手记内容',
        f_point: { lat: 35.6812, lon: 139.7671, precision: 'exact' },
      },
    },
    {
      entryId: 'rec-nav-2',
      layerId: layerB.layerId,
      values: {
        f_title: '旧街书店',
        f_status: 'queued',
        f_note: '待跟进记录',
        f_point: { lat: 34.6937, lon: 135.5023, precision: 'exact' },
      },
    },
  ]
  await workspace.save([layerA, layerB], entries)
  app.applyWorkspace()
  app.setActiveLayer(layerA.layerId)
  return { layerA, layerB }
}

test('Viewport width & orientation switching (320/390/412/768, landscape/short height) keeps rail, mobile menu, and shifted layout synchronized', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { window, document, app } = host
  await seedTwoLayers(host)

  const rail = document.getElementById('left-rail')
  const scrim = document.getElementById('mobile-scrim')
  const toggleBtn = document.getElementById('btn-toggle-rail')
  const menuBtn = document.getElementById('btn-mobile-map-menu')
  const popover = document.getElementById('mobile-map-popover')
  const tools = document.getElementById('map-tools')
  const displayBar = document.getElementById('map-display-bar')

  // Desktop 768px stays in non-mobile layout with rail open
  simulateViewport(window, 768, 1024)
  assert.equal(rail.classList.contains('collapsed'), false, '768px should keep desktop rail expanded')
  assert.equal(scrim.classList.contains('open'), false)
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true')

  // Select a record on 768px -> tools and map-display-bar shift left of detail card
  app.selectEntry('rec-nav-1', true)
  assert.equal(tools.classList.contains('shifted'), true)
  assert.equal(displayBar.classList.contains('shifted'), true)

  // Rotate / resize across narrow widths (412, 390, 320) -> rail auto-collapses, detail stays open, shifted clears
  for (const [w, h] of [[412, 915], [390, 844], [320, 422]]) {
    simulateViewport(window, 768, 1024)
    simulateViewport(window, w, h, { fireOrientation: true })
    assert.equal(rail.classList.contains('collapsed'), true, `768->${w}x${h} must collapse rail`)
    assert.equal(scrim.classList.contains('open'), false)
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(tools.classList.contains('shifted'), false, `${w}x${h} mobile sheet must not shift desktop map tools`)
    assert.equal(displayBar.classList.contains('shifted'), false)
    assert.equal(app.getSelectedEntryId(), 'rec-nav-1', `${w}x${h} resize must keep selected entry`)
    assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
  }

  // Open mobile menu on 390x844, then rotate to 844x390 landscape (>720px) -> mobile menu closes and desktop shift restores
  simulateViewport(window, 390, 844)
  menuBtn.click()
  assert.equal(popover.classList.contains('open'), true)
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'true')

  simulateViewport(window, 844, 390, { fireOrientation: true })
  assert.equal(popover.classList.contains('open'), false, 'rotating narrow->wide must close #mobile-map-popover')
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'false')
  assert.equal(tools.classList.contains('shifted'), true, 'rotating narrow->wide with open detail must restore desktop shift')
  assert.equal(displayBar.classList.contains('shifted'), true)
  assert.equal(rail.classList.contains('collapsed'), false, 'auto-collapsed rail restores when returning to wide viewport')

  // Dynamic top-bar height sync when header wraps (e.g. 200% text scaling)
  const header = document.querySelector('.top-floating')
  const origRect = header.getBoundingClientRect.bind(header)
  header.getBoundingClientRect = () => ({ left: 8, top: 8, right: 312, bottom: 92, width: 304, height: 84 })
  simulateViewport(window, 320, 422)
  assert.equal(document.documentElement.style['--top-chrome-bottom'], '100px')
  header.getBoundingClientRect = origRect
  simulateViewport(window, 320, 422)
  assert.equal(document.documentElement.style['--top-chrome-bottom'], '')
})

test('Narrow-screen visible entries operate layers, honest local backup/sync status, theme, import, and back across views', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { window, document, app } = host
  const { layerA, layerB } = await seedTwoLayers(host)

  simulateViewport(window, 320, 422)

  const menuBtn = document.getElementById('btn-mobile-map-menu')
  const popover = document.getElementById('mobile-map-popover')
  const rail = document.getElementById('left-rail')
  const scrim = document.getElementById('mobile-scrim')
  const closeRailBtn = document.getElementById('btn-close-rail-mobile')
  const importModal = document.getElementById('modal-import')
  const backBtn = document.getElementById('btn-mobile-nav-back')
  const syncBtn = document.getElementById('btn-mobile-nav-sync')
  const syncHint = document.getElementById('mobile-sync-status-hint')
  const importEntryBtn = document.getElementById('btn-mobile-nav-import')
  const themeEntryBtn = document.getElementById('btn-mobile-nav-theme')
  const toastEl = document.getElementById('toast')

  // #btn-mobile-map-menu stays available outside Map view (not blocked by .map-only-ctrl)
  assert.equal(menuBtn.classList.contains('map-only-ctrl'), false)

  // Honest bilingual copy: import vs local-only backup & sync status (never fakes cloud sync)
  assert.equal(importEntryBtn.textContent.trim(), '导入资料')
  assert.match(syncBtn.textContent, /备份与同步状态/)
  assert.match(syncHint.textContent, /本机保存/)
  assert.match(syncHint.textContent, /未连接云同步/)

  app.setLocale('en')
  assert.equal(importEntryBtn.textContent.trim(), 'Import Data')
  assert.match(syncBtn.textContent, /Backup & Sync Status/)
  assert.match(syncHint.textContent, /Saved locally/i)
  assert.match(syncHint.textContent, /not connected/i)

  // Theme entry toggles theme with concise localized toast in both English and Chinese
  menuBtn.click()
  assert.equal(popover.classList.contains('open'), true)
  const initialLight = document.body.classList.contains('theme-light')
  themeEntryBtn.click()
  assert.equal(document.body.classList.contains('theme-light'), !initialLight)
  assert.match(toastEl.textContent, /Switched to (Light|Dark) Theme/)

  app.setLocale('zh-Hans')
  document.getElementById('btn-theme-toggle').click()
  assert.equal(document.body.classList.contains('theme-light'), initialLight)
  assert.match(toastEl.textContent, /^已切换至(浅色|深色)主题$/)

  // Import entry opens Import modal on Photos tab
  menuBtn.click()
  importEntryBtn.click()
  assert.equal(popover.classList.contains('open'), false)
  assert.equal(importModal.classList.contains('open'), true)
  assert.equal(document.getElementById('imp-tab-photos').getAttribute('aria-selected'), 'true')
  app.closeImportModal('close')
  assert.equal(importModal.classList.contains('open'), false)

  // Backup & sync status entry opens Backup tab (local offline backup/restore)
  menuBtn.click()
  syncBtn.click()
  assert.equal(popover.classList.contains('open'), false)
  assert.equal(importModal.classList.contains('open'), true)
  assert.equal(document.getElementById('imp-tab-backup').getAttribute('aria-selected'), 'true')
  app.closeImportModal('close')

  // Switch to Gallery overlay view -> Back entry becomes visible, and Layers drawer can still open and switch layers!
  app.setView('gallery')
  assert.equal(backBtn.hidden, false, 'non-map view must expose visible Back to Map entry in mobile menu')

  menuBtn.click()
  document.getElementById('btn-mobile-nav-layers').click()
  assert.equal(popover.classList.contains('open'), false)
  assert.equal(rail.classList.contains('collapsed'), false, 'layer drawer must open on narrow overlay view')
  assert.equal(rail.style.display, 'flex')
  assert.equal(scrim.classList.contains('open'), true)

  // Switch active layer from drawer while on Gallery view, then collapse drawer via mobile close button
  const layerBChip = document.querySelector(`#layer-pills .layer-chip[data-layer-id="${layerB.layerId}"]`)
  assert.ok(layerBChip, 'layer B must be rendered inside mobile drawer')
  layerBChip.click()
  assert.equal(app.getActiveLayer().layerId, layerB.layerId)

  closeRailBtn.click()
  assert.equal(rail.classList.contains('collapsed'), true)
  assert.equal(scrim.classList.contains('open'), false)

  // Return to Map via mobile menu Back button
  menuBtn.click()
  backBtn.click()
  assert.equal(document.body.classList.contains('view-overlay'), false)
  assert.equal(backBtn.hidden, true)

  // Open Full Place Page from Layer A record and verify both #btn-place-full-back and keyboard #btn-brand-home return cleanly
  app.setActiveLayer(layerA.layerId)
  app.openPlaceFullPage('rec-nav-1', 'overview')
  assert.equal(document.getElementById('page-place-full').classList.contains('active'), true)
  assert.equal(backBtn.hidden, false)

  document.getElementById('btn-place-full-back').click()
  assert.equal(document.getElementById('page-place-full').classList.contains('active'), false)
  assert.equal(document.body.classList.contains('view-overlay'), false)

  // Outside click closes mobile menu; Escape closes open mobile drawer
  menuBtn.click()
  assert.equal(popover.classList.contains('open'), true)
  document.dispatchEvent({ type: 'click', target: document.body, bubbles: true })
  assert.equal(popover.classList.contains('open'), false)
  assert.equal(menuBtn.getAttribute('aria-expanded'), 'false')

  document.getElementById('btn-toggle-rail').click()
  assert.equal(rail.classList.contains('collapsed'), false)
  dispatchDocKey(document, 'Escape')
  assert.equal(rail.classList.contains('collapsed'), true)
  assert.equal(scrim.classList.contains('open'), false)
})

test('Rotation, viewport resize/zoom, and collapsing drawers preserve unsaved drafts and selected entry across forms and views', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { window, document, app } = host
  await seedTwoLayers(host)

  const rail = document.getElementById('left-rail')
  const scrim = document.getElementById('mobile-scrim')
  const toggleBtn = document.getElementById('btn-toggle-rail')
  const closeRailBtn = document.getElementById('btn-close-rail-mobile')

  // 1. New Record modal (#modal-checkin) draft survives rotation, width/height resize, and drawer auto-collapse
  simulateViewport(window, 768, 1024)
  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '雾港观景台草稿'
  document.getElementById('new-rec-note').value = '未保存草稿在旋转与缩放后必须保留'
  document.getElementById('new-rec-coord').value = '35.6500, 139.7400'
  assert.equal(app.hasOpenDraft(), true)

  for (const [w, h] of [[320, 422], [667, 375], [390, 844], [412, 915], [768, 420], [320, 422]]) {
    simulateViewport(window, w, h, { fireOrientation: true })
    assert.equal(document.getElementById('modal-checkin').classList.contains('open'), true, `modal stays open at ${w}x${h}`)
    assert.equal(document.getElementById('new-rec-title').value, '雾港观景台草稿')
    assert.equal(document.getElementById('new-rec-note').value, '未保存草稿在旋转与缩放后必须保留')
    assert.equal(document.getElementById('new-rec-coord').value, '35.6500, 139.7400')
  }

  // Submitting after rotations writes the exact preserved draft
  const submitEv = { type: 'submit', preventDefault() {}, bubbles: true }
  document.getElementById('form-checkin').dispatchEvent(submitEv)
  for (let i = 0; i < 20 && document.getElementById('modal-checkin').classList.contains('open'); i++) {
    await new Promise(r => setTimeout(r, 10))
  }
  assert.equal(document.getElementById('modal-checkin').classList.contains('open'), false)
  assert.ok(app.getLayerRecords().some(r => r.title === '雾港观景台草稿'))

  // 2. Detail card selection + inline edit drawer (#detail-edit-form) survives rotation, rail collapse, AND edit-drawer collapse/reopen
  simulateViewport(window, 390, 844)
  app.selectEntry('rec-nav-1', true)
  document.getElementById('btn-detail-edit-toggle').click()
  assert.equal(document.getElementById('detail-edit-form').classList.contains('visible'), true)

  document.getElementById('edit-title').value = '北岸灯塔·草稿修订'
  document.getElementById('edit-note').value = '旋转和收起抽屉后草稿不丢失'
  document.getElementById('edit-coord').value = '35.7000, 139.8000'

  // Rotate portrait <-> landscape <-> 320px short height <-> 768px
  for (const [w, h] of [[844, 390], [320, 422], [768, 420], [412, 915], [390, 844]]) {
    simulateViewport(window, w, h, { fireOrientation: true })
    assert.equal(app.getSelectedEntryId(), 'rec-nav-1')
    assert.equal(document.getElementById('detail-card').classList.contains('open'), true)
    assert.equal(document.getElementById('detail-edit-form').classList.contains('visible'), true)
    assert.equal(document.getElementById('edit-title').value, '北岸灯塔·草稿修订')
    assert.equal(document.getElementById('edit-note').value, '旋转和收起抽屉后草稿不丢失')
    assert.equal(document.getElementById('edit-coord').value, '35.7000, 139.8000')
  }

  // Open & collapse left-rail drawer via toggle, scrim, and mobile close button -> selection & edit draft untouched
  toggleBtn.click()
  assert.equal(rail.classList.contains('collapsed'), false)
  scrim.click()
  assert.equal(rail.classList.contains('collapsed'), true)
  toggleBtn.click()
  closeRailBtn.click()
  assert.equal(rail.classList.contains('collapsed'), true)
  assert.equal(app.getSelectedEntryId(), 'rec-nav-1')
  assert.equal(document.getElementById('edit-title').value, '北岸灯塔·草稿修订')
  assert.equal(document.getElementById('edit-note').value, '旋转和收起抽屉后草稿不丢失')

  // Collapse inline edit drawer via "收起" (#btn-edit-cancel), then reopen on same record -> draft is STILL preserved!
  document.getElementById('btn-edit-cancel').click()
  assert.equal(document.getElementById('detail-edit-form').classList.contains('visible'), false)
  assert.equal(app.getSelectedEntryId(), 'rec-nav-1')
  assert.equal(document.getElementById('detail-card').classList.contains('open'), true)

  document.getElementById('btn-detail-edit-toggle').click()
  assert.equal(document.getElementById('detail-edit-form').classList.contains('visible'), true)
  assert.equal(document.getElementById('edit-title').value, '北岸灯塔·草稿修订')
  assert.equal(document.getElementById('edit-note').value, '旋转和收起抽屉后草稿不丢失')
  assert.equal(document.getElementById('edit-coord').value, '35.7000, 139.8000')

  // Closing detail card still purges hidden DOM form fields (preserves revocation/privacy purge contract)
  document.getElementById('btn-close-detail').click()
  assert.equal(document.getElementById('detail-card').classList.contains('open'), false)
  assert.equal(document.getElementById('edit-title').value, '')
  assert.equal(document.getElementById('edit-note').value, '')
  assert.equal(app.getSelectedEntryId(), 'rec-nav-1', 'closing detail sheet keeps selected record id')

  // 3. Full Place Page draft & selection survive rotation and mobile drawer open/collapse
  app.openPlaceFullPage('rec-nav-1', 'overview')
  document.getElementById('pf-note').value = '完整页未提交手记草稿'
  document.getElementById('rep-title').value = '复访草稿标题'

  simulateViewport(window, 667, 375, { fireOrientation: true })
  simulateViewport(window, 320, 422, { fireOrientation: true })
  toggleBtn.click()
  assert.equal(rail.classList.contains('collapsed'), false)
  closeRailBtn.click()
  assert.equal(rail.classList.contains('collapsed'), true)
  assert.equal(document.getElementById('page-place-full').classList.contains('active'), true)
  assert.equal(app.getSelectedEntryId(), 'rec-nav-1')
  assert.equal(document.getElementById('pf-note').value, '完整页未提交手记草稿')
  assert.equal(document.getElementById('rep-title').value, '复访草稿标题')

  // 4. Table inline cell edit (.cell-input) survives viewport resize
  app.setView('table')
  const firstCellEdit = document.querySelector('#pro-table-body .cell-edit')
  assert.ok(firstCellEdit, 'table must render editable cell button')
  firstCellEdit.click()
  const cellInput = document.querySelector('#pro-table-body .cell-input')
  assert.ok(cellInput, 'clicking table cell opens inline editor')
  cellInput.value = '表格内联草稿'
  simulateViewport(window, 768, 420)
  simulateViewport(window, 320, 568)
  assert.equal(document.querySelector('#pro-table-body .cell-input'), cellInput)
  assert.equal(cellInput.value, '表格内联草稿')
})

test('Compact layout, short-height, and 200% text CSS guards prevent narrow-screen clipping and single-char wrapping', () => {
  const css = readFileSync(path.join(MAP_HOST_DIR, 'starmap-ui.css'), 'utf8')
  const html = readFileSync(path.join(MAP_HOST_DIR, 'starmap-map-host.html'), 'utf8')

  // Check-in cover photo row wraps cleanly without single-character text column collapse
  assert.match(html, /class="photo-drop-copy"/, 'photo-drop-row text column must use wrapping .photo-drop-copy class')
  assert.match(css, /\.photo-drop-row\s*\{[^}]*flex-wrap:\s*wrap/, '.photo-drop-row must allow flex-wrap')
  assert.match(css, /\.photo-drop-copy\s*\{[^}]*flex:\s*1\s+1\s+150px/, '.photo-drop-copy must enforce readable wrap basis')
  assert.match(css, /\.modal-footer-row\s*\{[^}]*flex-wrap:\s*wrap/, 'modal action footers must wrap at 320px / 200% text')

  // Bottom dock and top view tabs never push items off-screen
  assert.match(css, /\.bottom-dock\s*\{[^}]*overflow-x:\s*auto/, '.bottom-dock must scroll instead of overflowing viewport')
  assert.match(css, /\.top-view-tabs\s*\{[^}]*overflow-x:\s*auto/, '.top-view-tabs must scroll instead of pushing right cluster off 768px')

  // Mobile overlay views allow non-collapsed layer drawer instead of unconditionally display:none!important
  assert.equal(/body\.view-overlay\s+#left-rail\s*\{\s*display:\s*none\s*!important;\s*\}/.test(css), false)
  assert.match(css, /body\.view-overlay\s+#left-rail\.collapsed\s*\{\s*display:\s*none\s*!important;\s*\}/)

  // Short-height / landscape guards exist for tool stack, global rail, detail cover, and modals
  assert.match(css, /@media\s*\(max-height:\s*540px\)/)
  assert.match(css, /\.map-tool-stack\s*\{[^}]*overflow-y:\s*auto/)
  assert.match(css, /\.mobile-map-popover\s*\{[^}]*overflow-y:\s*auto/)
  assert.match(css, /\.empty-onboarding\s*\{[^}]*overflow-y:\s*auto/)
})
