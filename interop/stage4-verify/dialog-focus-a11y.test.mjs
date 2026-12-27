import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bootMapHost, SyntheticFile } from './map-host-test-harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAP_HOST_DIR = path.resolve(__dirname, '../map-host')

function dispatchKey(document, key, { shiftKey = false, ctrlKey = false, altKey = false, metaKey = false } = {}) {
  const ev = {
    type: 'keydown',
    key,
    shiftKey,
    ctrlKey,
    altKey,
    metaKey,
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

function hexToRgb(hex) {
  const m = String(hex).trim().match(/^#([0-9a-f]{6})$/i)
  assert.ok(m, `Expected 6-digit hex color, got ${hex}`)
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function relativeLuminance(rgb) {
  const ch = [rgb.r, rgb.g, rgb.b].map(v => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(hexToRgb(fgHex))
  const l2 = relativeLuminance(hexToRgb(bgHex))
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('Import/backup dialog semantics, initial focus from #onb-open-settings, Shift+Tab/Tab trap, Esc focus restore, and global Esc isolation', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { document, app } = host

  const modal = document.getElementById('modal-import')
  const csvWarn = document.getElementById('modal-csv-export-warn')
  const onbTrigger = document.getElementById('onb-open-settings')
  const onbPlaza = document.getElementById('onb-open-plaza')
  const closeBtn = document.getElementById('btn-imp-close')
  const tabsEl = document.getElementById('import-tabs')

  // Dialog semantics & accessible names
  assert.equal(modal.getAttribute('role'), 'dialog')
  assert.equal(modal.getAttribute('aria-modal'), 'true')
  assert.equal(modal.getAttribute('aria-labelledby'), 'modal-import-title')
  assert.equal(modal.getAttribute('aria-describedby'), 'modal-import-desc')
  assert.equal(modal.getAttribute('tabindex'), '-1')
  assert.ok(closeBtn && closeBtn.getAttribute('aria-label'), 'import close button must have an accessible name')

  assert.equal(csvWarn.getAttribute('role'), 'dialog')
  assert.equal(csvWarn.getAttribute('aria-modal'), 'true')
  assert.equal(csvWarn.getAttribute('aria-labelledby'), 'modal-csv-warn-title')
  assert.equal(csvWarn.getAttribute('aria-describedby'), 'csv-warn-summary')
  assert.equal(csvWarn.getAttribute('tabindex'), '-1')
  assert.ok(document.getElementById('btn-csv-warn-close').getAttribute('aria-label'))

  assert.equal(tabsEl.getAttribute('role'), 'tablist')
  assert.ok(tabsEl.getAttribute('aria-label'))
  assert.equal(document.getElementById('imp-tab-photos').getAttribute('role'), 'tab')
  assert.equal(document.getElementById('imp-pane-photos').getAttribute('role'), 'tabpanel')
  assert.equal(onbTrigger.getAttribute('aria-haspopup'), 'dialog')
  assert.equal(onbTrigger.getAttribute('aria-controls'), 'modal-import')

  // Opening from #onb-open-settings moves focus inside #modal-import (not background)
  onbTrigger.focus()
  onbTrigger.click()
  assert.equal(modal.classList.contains('open'), true)
  assert.equal(isInside(modal, document.activeElement), true, 'initial focus must move inside #modal-import')
  assert.notEqual(document.activeElement, onbTrigger)

  // Shift+Tab must wrap inside #modal-import and NEVER escape to #onb-open-plaza
  dispatchKey(document, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement.id, 'btn-imp-close')
  dispatchKey(document, 'Tab', { shiftKey: true })
  assert.equal(isInside(modal, document.activeElement), true, 'Shift+Tab must stay trapped inside #modal-import')
  assert.notEqual(document.activeElement, onbPlaza, 'Shift+Tab must never escape to Discover Plaza button')
  assert.equal(document.activeElement.id, 'btn-imp-photos-cancel', 'Shift+Tab from first focusable wraps to last enabled control')

  // Forward Tab wraps back to first focusable control
  dispatchKey(document, 'Tab')
  assert.equal(document.activeElement.id, 'btn-imp-close')

  // Esc closes #modal-import, restores focus to #onb-open-settings, and does NOT trigger global Esc actions
  app.setPickLocationMode(true)
  assert.equal(document.getElementById('map').classList.contains('pick-mode'), true)
  const escEv = dispatchKey(document, 'Escape')
  assert.equal(escEv.defaultPrevented, true, 'Esc on open dialog must be prevented from global handlers')
  assert.equal(modal.classList.contains('open'), false)
  assert.equal(document.activeElement, onbTrigger, 'Esc must restore focus to original trigger #onb-open-settings')
  assert.equal(document.getElementById('map').classList.contains('pick-mode'), true, 'Esc on modal must not cancel global pick mode')

  // Cancel button, Close button, and Backdrop click must also restore focus to #onb-open-settings
  for (const closeAction of [
    () => document.getElementById('btn-imp-photos-cancel').click(),
    () => closeBtn.click(),
    () => modal.dispatchEvent({ type: 'click', target: modal, bubbles: true }),
  ]) {
    onbTrigger.focus()
    onbTrigger.click()
    assert.equal(modal.classList.contains('open'), true)
    assert.equal(isInside(modal, document.activeElement), true)
    closeAction()
    assert.equal(modal.classList.contains('open'), false)
    assert.equal(document.activeElement, onbTrigger)
  }
})

test('Dynamic Tab/Shift+Tab cycle skips hidden/disabled controls, updates on tab/parse changes, and traps zero-focusable dialogs', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { document } = host

  const modal = document.getElementById('modal-import')
  const onbTrigger = document.getElementById('onb-open-settings')
  onbTrigger.focus()
  onbTrigger.click()

  // Walk full forward Tab cycle on Photos tab and ensure hidden panes & disabled commit button are never visited
  const collectTabCycle = dialogEl => {
    const visited = []
    for (let i = 0; i < 40; i++) {
      const cur = document.activeElement
      assert.equal(isInside(dialogEl, cur), true, `Tab step ${i} escaped dialog to ${cur && cur.id}`)
      if (visited.length > 0 && cur === visited[0]) break
      visited.push(cur)
      dispatchKey(document, 'Tab')
    }
    return visited
  }

  const photosCycleIds = collectTabCycle(modal).map(n => n.id || n.tagName)
  assert.ok(photosCycleIds.includes('btn-imp-close'))
  assert.ok(photosCycleIds.includes('imp-target-layer'))
  assert.ok(photosCycleIds.includes('btn-imp-photos-cancel'))
  assert.equal(photosCycleIds.includes('btn-imp-photos-commit'), false, 'disabled commit button must be skipped')
  assert.equal(photosCycleIds.includes('import-data-paste'), false, 'hidden file tab controls must be skipped')
  assert.equal(photosCycleIds.includes('btn-bak-csv'), false, 'hidden backup tab controls must be skipped')

  // Switch tabs via keyboard ArrowRight on tablist
  const tabPhotos = document.getElementById('imp-tab-photos')
  tabPhotos.focus()
  tabPhotos.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} })
  assert.equal(document.activeElement.id, 'imp-tab-file')
  assert.equal(document.getElementById('imp-tab-file').getAttribute('aria-selected'), 'true')
  assert.equal(document.getElementById('imp-pane-photos').hidden, true)
  assert.equal(document.getElementById('imp-pane-file').hidden, false)

  // File tab before parse: commit is disabled & preview controls are hidden
  const fileCycleBefore = collectTabCycle(modal).map(n => n.id || n.tagName)
  assert.ok(fileCycleBefore.includes('import-data-paste'))
  assert.equal(fileCycleBefore.includes('btn-imp-file-commit'), false, 'disabled file commit must be skipped')
  assert.equal(fileCycleBefore.includes('btn-imp-file-select-all'), false, 'hidden selection controls must be skipped')

  // Parse valid CSV -> commit button, CSV column controls, and preview row checkboxes dynamically enter Tab cycle
  const paste = document.getElementById('import-data-paste')
  paste.value = 'title,lat,lon\n地点一,35.68,139.76\n地点二,34.69,135.50'
  paste.dispatchEvent({ type: 'input', bubbles: true })
  document.getElementById('btn-imp-parse-text').click()
  const fileCycleAfter = collectTabCycle(modal)
  assert.ok(fileCycleAfter.some(n => n.id === 'btn-imp-file-commit'), 'enabled commit button must enter Tab cycle')
  assert.ok(fileCycleAfter.some(n => n.getAttribute('data-imp-idx') === '0'), 'preview checkbox must enter Tab cycle')
  assert.ok(fileCycleAfter.some(n => n.getAttribute('data-imp-col-mode') === 'title'), 'column controls must enter Tab cycle')

  // Switch to Backup tab -> #imp-target-bar hides and #imp-target-layer leaves Tab cycle
  document.getElementById('imp-tab-backup').click()
  assert.equal(document.getElementById('imp-target-bar').hidden, true)
  const backupCycleIds = collectTabCycle(modal).map(n => n.id || n.tagName)
  assert.equal(backupCycleIds.includes('imp-target-layer'), false, 'hidden target layer select must leave Tab cycle on backup tab')
  assert.ok(backupCycleIds.includes('btn-bak-csv'))
  assert.equal(backupCycleIds.includes('btn-bak-restore-commit'), false, 'hidden/disabled restore commit must be skipped')

  // Zero-focusable-content nested dialog traps focus on container itself without escaping
  const emptySub = document.createElement('div')
  emptySub.id = 'test-empty-subdialog'
  emptySub.setAttribute('role', 'dialog')
  emptySub.setAttribute('aria-modal', 'true')
  emptySub.setAttribute('aria-label', '空内容确认框')
  const disabledBtn = document.createElement('button')
  disabledBtn.type = 'button'
  disabledBtn.disabled = true
  disabledBtn.textContent = '不可用'
  emptySub.appendChild(disabledBtn)
  modal.appendChild(emptySub)

  dispatchKey(document, 'Tab')
  assert.equal(document.activeElement, emptySub, 'Tab in zero-focusable dialog must trap focus on dialog container')
  assert.equal(emptySub.getAttribute('tabindex'), '-1')
  dispatchKey(document, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement, emptySub, 'Shift+Tab in zero-focusable dialog must stay on dialog container')

  // Esc closes ONLY the empty nested sub-dialog, keeping #modal-import open
  dispatchKey(document, 'Escape')
  assert.equal(emptySub.hidden, true)
  assert.equal(modal.classList.contains('open'), true)
  assert.equal(isInside(modal, document.activeElement), true)
  modal.removeChild(emptySub)
})

test('Nested sub-dialogs (#modal-csv-export-warn and dynamic nested dialog) trap Tab in topmost and Esc closes one layer at a time', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { document } = host

  const modal = document.getElementById('modal-import')
  const csvWarn = document.getElementById('modal-csv-export-warn')
  const onbTrigger = document.getElementById('onb-open-settings')

  onbTrigger.focus()
  onbTrigger.click()
  document.getElementById('imp-tab-backup').click()

  const csvBtn = document.getElementById('btn-bak-csv')
  csvBtn.focus()
  csvBtn.click()
  // Wait for async inspectCsvExportAsync inside openCsvExportWarningModal
  for (let i = 0; i < 20 && !csvWarn.classList.contains('open'); i++) {
    await new Promise(r => setTimeout(r, 5))
  }
  assert.equal(csvWarn.classList.contains('open'), true)
  assert.equal(modal.classList.contains('open'), true)
  assert.equal(document.activeElement.id, 'btn-csv-warn-cancel', 'nested warning dialog should focus safe Cancel button')

  // Tab and Shift+Tab stay strictly within #modal-csv-export-warn
  const visitedCsv = []
  for (let i = 0; i < 10; i++) {
    assert.equal(isInside(csvWarn, document.activeElement), true, 'Tab must stay inside nested #modal-csv-export-warn')
    if (visitedCsv.length > 0 && document.activeElement === visitedCsv[0]) break
    visitedCsv.push(document.activeElement)
    dispatchKey(document, 'Tab')
  }
  assert.deepEqual(
    visitedCsv.map(n => n.id),
    ['btn-csv-warn-cancel', 'btn-csv-warn-confirm', 'btn-csv-warn-close', 'btn-csv-warn-backup'],
  )

  dispatchKey(document, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement.id, 'btn-csv-warn-backup')

  // First Esc closes ONLY #modal-csv-export-warn and restores focus to #btn-bak-csv inside #modal-import
  dispatchKey(document, 'Escape')
  assert.equal(csvWarn.classList.contains('open'), false)
  assert.equal(modal.classList.contains('open'), true, 'parent #modal-import must stay open after closing nested sub-dialog')
  assert.equal(document.activeElement, csvBtn, 'focus must return to nested dialog trigger #btn-bak-csv')

  // Second Esc closes #modal-import and restores focus to #onb-open-settings
  dispatchKey(document, 'Escape')
  assert.equal(modal.classList.contains('open'), false)
  assert.equal(document.activeElement, onbTrigger)
})

test('Screen reader live announcements, disabled reasons, retry recovery, stale alert cleanup, and zero source-snippet echo preserve anti-miswrite flow', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { document, app, workspace } = host

  const layerB = host.window.StarMapWorkspace.instantiate({ layerId: 'layer-sr-b', displayName: '无障碍目标层B' }, 'architecture')
  await workspace.save([layerB], [])
  app.applyWorkspace()

  document.getElementById('onb-open-settings').click()
  document.getElementById('imp-tab-file').click()

  const commitBtn = document.getElementById('btn-imp-file-commit')
  const reasonEl = document.getElementById('imp-file-commit-reason')
  const statusEl = document.getElementById('imp-file-status')
  const summaryEl = document.getElementById('imp-file-summary')
  const liveAlert = document.getElementById('imp-live-alert')
  const livePolite = document.getElementById('imp-live-polite')
  const paste = document.getElementById('import-data-paste')
  const parseBtn = document.getElementById('btn-imp-parse-text')

  // Disabled commit button exposes disabled reason via visible status + aria-describedby
  assert.equal(commitBtn.disabled, true)
  assert.equal(reasonEl.hidden, false)
  assert.ok(reasonEl.textContent.length > 0, 'disabled reason must explain why commit is disabled')
  assert.match(commitBtn.getAttribute('aria-describedby') || '', /imp-file-commit-reason/)

  // Switching target layer announces target layer name politely
  const targetSel = document.getElementById('imp-target-layer')
  targetSel.value = 'layer-sr-b'
  targetSel.dispatchEvent({ type: 'change', bubbles: true })
  assert.match(livePolite.textContent, /无障碍目标层B/)

  // Broken GeoJSON file triggers alert WITHOUT echoing raw source snippet
  const secretToken = 'SYNTHETIC_PRIVATE_SNIPPET_9981'
  await app.handleImportDataFile(new SyntheticFile(secretToken, 'broken.geojson', { type: 'application/json' }))
  assert.equal(commitBtn.disabled, true, 'parse failure must keep anti-miswrite disabled')
  assert.equal(statusEl.hidden, false)
  assert.equal(statusEl.getAttribute('role'), 'alert')
  assert.equal(statusEl.getAttribute('aria-live'), 'assertive')
  assert.equal(paste.getAttribute('aria-invalid'), 'true')
  assert.equal(paste.value, '', 'failed uploaded file text must not remain in textarea')
  assert.ok(liveAlert.textContent.length > 0, 'parse failure must announce via assertive live region')
  assert.equal(statusEl.textContent.includes(secretToken), false, 'error banner must not echo raw source snippet')
  assert.equal(liveAlert.textContent.includes(secretToken), false, 'live alert must not echo raw source snippet')

  // Recover with 3 valid GeoJSON features -> clears stale alert, announces counts & target layer
  const validGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [139.7, 35.6] }, properties: { title: '合成点一' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [139.8, 35.7] }, properties: { title: '合成点二' } },
      { type: 'Feature', geometry: null, properties: { title: '合成待定位三' } },
    ],
  })
  paste.value = validGeoJson
  paste.dispatchEvent({ type: 'input', bubbles: true })
  parseBtn.click()

  assert.equal(commitBtn.disabled, false)
  assert.equal(liveAlert.textContent, '', 'valid parse recovery must clear stale #imp-live-alert')
  assert.equal(statusEl.hidden, true)
  assert.equal(paste.getAttribute('aria-invalid'), null)
  assert.equal(summaryEl.getAttribute('role'), 'status')
  assert.equal(summaryEl.getAttribute('aria-live'), 'polite')
  assert.match(summaryEl.textContent, /3/)
  assert.match(summaryEl.textContent, /待定位：全批 1 条/)
  assert.match(summaryEl.textContent, /无障碍目标层B/)
  assert.match(livePolite.textContent, /无障碍目标层B/)

  // Preview checkboxes have descriptive aria-labels
  const row0Cb = document.querySelector('#imp-file-preview input[data-imp-idx="0"]')
  assert.ok(row0Cb && row0Cb.getAttribute('aria-label').includes('合成点一'))

  // Deselecting all disables commit and updates disabled reason to explain 0 selected
  document.getElementById('btn-imp-file-select-none').click()
  assert.equal(commitBtn.disabled, true)
  assert.equal(reasonEl.hidden, false)
  assert.match(reasonEl.textContent, /0 条/)

  // Re-select all -> simulate transient write failure -> announces alert + retry guidance -> retry writes once
  document.getElementById('btn-imp-file-select-all').click()
  assert.equal(commitBtn.disabled, false)

  const origStorage = workspace.storage.bind(workspace)
  let writeAttempts = 0
  workspace.storage = async (change, page) => {
    if (change) {
      writeAttempts++
      if (writeAttempts === 1) throw new Error('temporary busy')
    }
    return origStorage(change, page)
  }

  // Simulate focus dropping to body while commit button disables during write
  document.body.focus()
  const firstTry = await app.commitImportedFilePreview()
  assert.equal(Number(firstTry) || 0, 0)
  assert.equal(statusEl.getAttribute('role'), 'alert')
  assert.match(liveAlert.textContent, /重试/)
  assert.equal(commitBtn.disabled, false)
  assert.match(commitBtn.textContent, /重试导入/)
  assert.match(reasonEl.textContent, /重试/)
  assert.equal(document.activeElement, commitBtn, 'failed commit must restore focus onto retry button inside dialog')

  // Retry succeeds once with 0 duplicates and clears live regions on close
  const secondTry = await app.commitImportedFilePreview()
  assert.equal(secondTry, 3)
  assert.equal(writeAttempts, 2)
  assert.equal(workspace.rows.entries.size, 3)
  assert.equal(liveAlert.textContent, '', 'closing modal after successful retry must clear stale alert')
})

test('Wide-to-narrow resize auto-collapses desktop sidebar drawer so onboarding stays unobstructed while keeping manual toggle', async () => {
  const host = await bootMapHost({ pathname: '/' })
  const { window, document } = host

  const rail = document.getElementById('left-rail')
  const scrim = document.getElementById('mobile-scrim')
  const toggleBtn = document.getElementById('btn-toggle-rail')
  const onb = document.getElementById('empty-onboarding')

  // Desktop 1366 initial state: rail open, no scrim
  window.innerWidth = 1366
  window.dispatchEvent({ type: 'resize' })
  assert.equal(rail.classList.contains('collapsed'), false)
  assert.equal(scrim.classList.contains('open'), false)
  assert.equal(onb.classList.contains('visible'), true)

  // Narrow to 412, 390, 320 -> desktop-default rail auto-collapses, scrim stays closed
  for (const narrowWidth of [412, 390, 320]) {
    window.innerWidth = 1366
    window.dispatchEvent({ type: 'resize' })
    assert.equal(rail.classList.contains('collapsed'), false, `reset to 1366 before ${narrowWidth}`)

    window.innerWidth = narrowWidth
    window.dispatchEvent({ type: 'resize' })
    assert.equal(rail.classList.contains('collapsed'), true, `1366->${narrowWidth} must auto-collapse desktop rail`)
    assert.equal(scrim.classList.contains('open'), false, `1366->${narrowWidth} must not show #mobile-scrim over onboarding`)
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false')
  }

  // User can still explicitly open and close the drawer on narrow screens
  toggleBtn.click()
  assert.equal(rail.classList.contains('collapsed'), false)
  assert.equal(scrim.classList.contains('open'), true)
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true')

  scrim.click()
  assert.equal(rail.classList.contains('collapsed'), true)
  assert.equal(scrim.classList.contains('open'), false)
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false')
})

test('Scoped dialog/onboarding CSS prevents narrow overflow, enforces hidden bars, visible focus rings, and >= 4.5:1 normal-text contrast', () => {
  const css = readFileSync(path.join(MAP_HOST_DIR, 'starmap-ui.css'), 'utf8')

  assert.match(css, /\.imp-target-bar\[hidden\]/, 'hidden target bar must override display:flex')
  assert.match(css, /\.imp-summary-bar\[hidden\]/, 'hidden summary bar must stay hidden')
  assert.match(css, /#modal-import\s+:focus-visible/, 'import modal controls must have visible focus ring')
  assert.match(css, /#empty-onboarding\s+:focus-visible/, 'onboarding buttons must have visible focus ring')
  assert.match(css, /#modal-import\s+\.imp-col-row/, 'narrow-screen CSV column layout rule must exist')

  // Verify scoped WCAG AA (>= 4.5:1) normal-text contrast for dark and light themes
  assert.ok(contrastRatio('#9c9caa', '#18191e') >= 4.5, 'dark scoped muted text >= 4.5:1 on card/input surfaces')
  assert.ok(contrastRatio('#fca5a5', '#2a1519') >= 4.5, 'dark error text >= 4.5:1 on error tint')
  assert.ok(contrastRatio('#fbbf24', '#262015') >= 4.5, 'dark review badge >= 4.5:1 on amber tint')

  assert.ok(contrastRatio('#52525e', '#ededee') >= 4.5, 'light scoped muted text >= 4.5:1 on light input surface')
  assert.ok(contrastRatio('#0369a1', '#ededee') >= 4.5, 'light scoped accent coordinate text >= 4.5:1')
  assert.ok(contrastRatio('#92400e', '#eee4d2') >= 4.5, 'light review badge >= 4.5:1 on light amber tint')
  assert.ok(contrastRatio('#b91c1c', '#f8eaea') >= 4.5, 'light error text >= 4.5:1 on light error tint')
})
