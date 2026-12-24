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
  assert.match(uiJs, /fill-extrusion/)
  assert.match(uiJs, /BASEMAP_DENSITY_PRESETS/)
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
})
