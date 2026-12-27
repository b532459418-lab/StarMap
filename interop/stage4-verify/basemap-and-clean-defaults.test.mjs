import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')

test('R10/R11: map-host contains zero unverified Esri arcgisonline default basemap URLs and supports Protomaps PMTiles + vector 3D + density presets', async () => {
  const uiJs = await readFile(path.join(REPO_ROOT, 'interop/map-host/starmap-ui.js'), 'utf8')
  const hostHtml = await readFile(path.join(REPO_ROOT, 'interop/map-host/starmap-map-host.html'), 'utf8')

  assert.equal(/arcgisonline\.com|World_Imagery|World_Dark_Gray_Base|World_Street_Map/i.test(uiJs), false,
    'starmap-ui.js must not hardcode unverified Esri raster tile URLs')
  assert.match(uiJs, /starmap-protomaps/)
  assert.match(uiJs, /ensurePmtilesProtocol/)
  assert.match(uiJs, /addProtocol\("pmtiles"/)
  assert.match(uiJs, /setBasemapConfig/)
  assert.match(uiJs, /fill-extrusion/)
  assert.match(uiJs, /BASEMAP_DENSITY_PRESETS/)
  assert.match(hostHtml, /vendor\/pmtiles\.js/)
  assert.doesNotMatch(hostHtml, /<span class="pro-mini-tag">Pro<\/span>/)
  assert.match(hostHtml, /id="btn-map-density"/)
  assert.match(hostHtml, /id="btn-vector-3d"/)
})

test('R1/R17: Windows, Android, and map-host do not auto-seed 3 demo buildings or hardcode global check-in branding on empty startup', async () => {
  const winMain = await readFile(path.join(REPO_ROOT, 'desktop/windows/StarMap.Windows.App/MainWindow.xaml.cs'), 'utf8')
  const androidMain = await readFile(path.join(REPO_ROOT, 'mobile/android/app/src/main/kotlin/app/starmap/android/MainActivity.kt'), 'utf8')
  const uiJs = await readFile(path.join(REPO_ROOT, 'interop/map-host/starmap-ui.js'), 'utf8')
  const hostHtml = await readFile(path.join(REPO_ROOT, 'interop/map-host/starmap-map-host.html'), 'utf8')

  assert.equal(winMain.includes('SeedArchitectureFixture()'), false,
    'Windows MainWindow must not auto-seed demo buildings on empty DB')
  assert.equal(/ensureStarterWorkspaceSeeded|河湾图书馆|木屋展亭|北岸旧仓/.test(androidMain), false,
    'Android MainActivity must not auto-seed demo buildings on empty DB')
  assert.equal(/STANDALONE_LAYERS|STANDALONE_RECORDS/.test(uiJs), false,
    'starmap-ui.js must not auto-seed demo buildings in standalone mode')
  assert.equal(/星图爱好打卡|我的爱好星图|打卡画廊|批量打卡|记录一个新的打卡点/.test(hostHtml), false,
    'starmap-map-host.html must use universal Personal World Graph wording instead of hardcoded check-in framing')

  const winVm = await readFile(path.join(REPO_ROOT, 'desktop/windows/StarMap.Windows.Core/WorkspaceViewModel.cs'), 'utf8')
  const androidMap = await readFile(path.join(REPO_ROOT, 'mobile/android/app/src/main/kotlin/app/starmap/android/ui/MapCanvasScreen.kt'), 'utf8')
  assert.match(winVm, /if\s*\(\s*LayerIds\.Count\s*==\s*0\s*\)\s*\{\s*return\s+null;\s*\}/s,
    'WorkspaceViewModel.EnsureDefaultMapDocument must guard against empty LayerIds on fresh DB startup')
  assert.match(androidMain, /val\s+existingLayers\s*=\s*captureController\.listLayers\(\)/,
    'Android MainActivity must check listLayers() before calling ensureDefaultMapDocument on fresh DB startup')
  assert.match(androidMap, /pauseTimers\(\)/,
    'Android MapCanvasScreen must pause WebView timers while fullscreen native table dialog is open')
})

test('AC_AND Track 3 responsive CSS: open rail offsets onboarding into canvas corridor and short landscape stays collision-free', async () => {
  const uiCss = await readFile(path.join(REPO_ROOT, 'interop/map-host/starmap-ui.css'), 'utf8')
  assert.match(uiCss, /body\.layout-hybrid:not\(\.rail-is-collapsed\)\s*\.empty-onboarding/,
    'Open hybrid/docked left rail must offset .empty-onboarding into the open map canvas corridor')
  assert.match(uiCss, /@media\s*\(max-height:\s*540px\)\s*\{[\s\S]*?\.empty-onboarding\s*\{[^}]*max-height:\s*calc\(100dvh - 116px\);/,
    'Short landscape viewports (<=540px height) must constrain .empty-onboarding height with internal scroll')
  assert.match(uiCss, /@media\s*\(max-height:\s*540px\)\s*\{[\s\S]*?\.map-readout\s*\{\s*display:\s*none\s*!important;/,
    'Short landscape viewports must hide .map-readout to avoid onboarding overlap')
})
