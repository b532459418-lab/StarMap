// Exercise the same bundled workspace used by both native shells. The origin,
// stored records and all responses are isolated from the personal application.
import { test, expect } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const assets = new URL('../../../interop/map-host/', import.meta.url)
const url = 'https://layers.invalid/starmap-map-host.html'

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const request = new URL(route.request().url())
    if (request.origin !== 'https://layers.invalid' || !/^\/(vendor\/)?[\w.-]+$/.test(request.pathname)) {
      return route.abort()
    }
    return route.fulfill({ path: fileURLToPath(new URL(request.pathname.slice(1), assets)) })
  })
  await page.goto(url)
  await page.waitForFunction(() => window.StarMapApp && !document.body.inert)
})

const settled = page => page.evaluate(async () => { await window.StarMapApp.getWorkspace() })

test('editable templates, custom search, filtered status and undo survive restart', async ({page}) => {
  const definitions = await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const results = []
    for (const key of ['blank','architecture','cinema','travel','birding']) {
      app.openNewLayerModal()
      document.querySelector('[data-tpl="' + key + '"]').click()
      document.querySelector('#new-layer-name').value = key
      document.querySelector('#form-layer').requestSubmit()
      await app.getWorkspace()
      const def = [...ws.rows.layers.values()].find(layer => layer.displayName === key)
      results.push([def.templateKey, def.fields.map(field => field.key)])
    }
    app.setView('table')
    return results
  })
  expect(new Set(definitions.map(([,keys]) => keys.join(','))).size).toBe(5)
  expect(definitions.map(([key]) => key)).toEqual(['blank','architecture','cinema','travel','birding'])
  for (const [title, habitat] of [['Alpha','湿地'],['Bravo','林地'],['Charlie','林地']]) {
    await page.locator('#btn-table-new').click()
    await page.locator('#new-rec-title').fill(title)
    await page.locator('#new-rec-status').selectOption('queued')
    await page.locator('#new-rec-coord').fill('31, 121')
    await page.locator('#new-fields [data-field-key=habitat]').selectOption({ label:habitat })
    await page.locator('#form-checkin [type=submit]').click()
    await settled(page)
  }

  const statuses = () => page.evaluate(async () => {
    const ws = await window.StarMapApp.getWorkspace()
    const layer = [...ws.rows.layers.values()].find(l => l.displayName === 'birding')
    return Object.fromEntries([...ws.rows.entries.values()].filter(e => e.layerId === layer.layerId)
      .map(e => [e.values.f_title, e.values.f_status]))
  })
  const rows = page.locator('#pro-table-body tr[data-entry-id]')
  const search = page.locator('#search-input')
  const action = page.locator('#btn-table-batch')
  const initial = { Alpha:'queued', Bravo:'queued', Charlie:'queued' }
  await rows.first().locator('input').check()
  await search.fill('absent')
  await expect(action).toBeDisabled()
  await search.fill('林地')
  await expect(rows).toHaveCount(2)
  await expect(page.locator('.select-row:checked')).toHaveCount(0)
  await rows.filter({hasText:'Bravo'}).locator('.select-row').check()
  await action.click()
  await expect(page.locator('#batch-apply')).toContainText('1')
  await page.locator('#batch-cancel').click()
  expect(await statuses()).toEqual(initial)
  await action.click()
  await page.locator('#batch-apply').click()
  expect(await statuses()).toEqual({...initial, Bravo:'visited'})
  await page.locator('#btn-table-undo').click()
  expect(await statuses()).toEqual(initial)
  await search.fill('湿地')
  await expect(rows).toHaveCount(1)
  await rows.locator('[data-edit=bird_count]').click()
  await page.locator('.cell-input').fill('81')
  await page.locator('.cell-input').press('Enter')
  await search.fill('81')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Alpha')
  await action.click()
  await page.locator('#batch-apply').click()
  await settled(page)
  await page.reload()
  await page.waitForFunction(() => window.StarMapApp && !document.body.inert)
  expect(await statuses()).toEqual({...initial, Alpha:'visited'})
})

test('large layer keeps the map rail and table bounded while scrolling and filtering', async ({page}) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const layer = window.StarMapWorkspace.instantiate({layerId:'bench',displayName:'Bench'},'architecture')
    ws.rows.layers.clear()
    ws.rows.entries.clear()
    ws.rows.layers.set(layer.layerId, layer)
    for (let i=0; i<10000; i++) {
      ws.rows.entries.set('item'+i, {entryId:'item'+i,layerId:'bench',values:{f_title:'Item '+i,designer:'D'+i}})
    }
    app.applyWorkspace()
  })
  const rail = page.locator('#place-list .place-mini')
  await expect(rail.first()).toHaveAttribute('data-entry-id','item0')
  await page.locator('#place-list').evaluate(list => { list.scrollTop = list.scrollHeight })
  await expect(rail.last()).toHaveAttribute('data-entry-id','item9999')
  expect(await rail.count()).toBeLessThan(80)
  await page.evaluate(() => window.StarMapApp.setView('table'))
  const rows = page.locator('#pro-table-body tr[data-entry-id]')
  await expect(rows.first()).toHaveAttribute('data-entry-id','item0')
  const shared=page.locator('#pro-table-body tr[data-entry-id=item8]')
  await shared.evaluate(el => { el.dataset.stillVisible = 'yes' })
  await page.locator('#table-scroll').evaluate(list => { list.scrollTop = 420 })
  await expect(rows.first()).toHaveAttribute('data-entry-id','item2')
  await expect(shared).toHaveAttribute('data-still-visible','yes')
  await page.locator('#table-scroll').evaluate(list => { list.scrollTop = list.scrollHeight })
  await expect(rows.last()).toHaveAttribute('data-entry-id','item9999')
  expect(await rows.count()).toBeLessThan(80)
  await page.locator('#search-input').fill('d5000')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute('data-entry-id','item5000')
  await page.setViewportSize({width:390,height:844})
  await expect(rows.locator('.place-thumb')).toHaveCount(0)
  await rows.locator('[data-edit=f_title]').click()
  await page.locator('.cell-input').fill('Draft')
  await page.setViewportSize({width:390,height:500})
  await expect(page.locator('.cell-input')).toHaveValue('Draft')
  await page.locator('.cell-input').press('Escape')
  await expect(rows).toContainText('Item 5000')

  // Returning to the cached first screen must not revive selection, old
  // cell contents or an editor detached while the filter was active.
  const search=page.locator('#search-input')
  const first=rows.first()
  await search.fill('Item')
  const second=rows.nth(1)
  await expect(second).toHaveAttribute('aria-rowindex','3')
  await second.evaluate(el=>{ el.dataset.windowCheck='retained' })
  await search.fill('Item 1')
  await expect(first).toHaveAttribute('data-entry-id','item1')
  await expect(first).toHaveAttribute('aria-rowindex','2')
  await expect(first).toHaveAttribute('data-window-check','retained')
  await expect(page.locator('#pro-table-body').locator('..')).toHaveAttribute('aria-rowcount','1112')
  await search.clear()
  await expect(second).toHaveAttribute('aria-rowindex','3')
  await expect(second).toHaveAttribute('data-window-check','retained')
  const back=async()=>{
    await search.fill('d5000')
    await expect(rows).toHaveCount(1)
    await search.clear()
    await expect(first).toHaveAttribute('data-entry-id','item0')
  }
  await search.clear()
  await first.locator('.select-row').check()
  await back()
  await expect(first.locator('.select-row')).not.toBeChecked()
  await first.locator('[data-edit=f_title]').click()
  await page.locator('.cell-input').fill('Changed')
  await page.locator('.cell-input').press('Enter')
  await settled(page)
  await back()
  await expect(first.locator('[data-edit=f_title]')).toContainText('Changed')
  await page.locator('#btn-table-undo').click()
  await settled(page)
  await back()
  await expect(first.locator('[data-edit=f_title]')).toContainText('Item 0')
  await expect(page.locator('.cell-input')).toHaveCount(0)

  // Returning from a search must not resurrect the rail's old scroll
  // position. The viewport can also change while the keyboard is open.
  await page.setViewportSize({width:390,height:844})
  await page.locator('#table-scroll').evaluate(list => { list.scrollTop=list.scrollHeight })
  await expect(rows.last()).toHaveAttribute('data-entry-id','item9999')
  await search.fill('D3')
  await expect(first).toHaveAttribute('data-entry-id','item3')
  await expect.poll(() => page.locator('#table-scroll').evaluate(list => list.scrollTop)).toBe(0)
  await search.fill('D3999')
  await expect(rows).toHaveCount(1)
  await search.clear()
  await expect.poll(() => rows.count()).toBeGreaterThan(8)
  const scroll=page.locator('#table-scroll')
  await scroll.evaluate(list => { list.scrollLeft=280; list.scrollTop=360 })
  // The label and its header must travel together, even while the virtual
  // window is moving. Compare the actual boxes, independent of CSS classes.
  await expect.poll(() => scroll.evaluate(list => {
    const box=list.getBoundingClientRect()
    const header=list.querySelector('thead th:nth-child(2)').getBoundingClientRect()
    const label=list.querySelector('tr[data-entry-id] td:nth-child(2)').getBoundingClientRect()
    return list.scrollLeft>100 && Math.abs(header.left-box.left)<3 &&
      Math.abs(header.top-box.top)<3 && Math.abs(label.left-header.left)<2
  })).toBe(true)
  await scroll.evaluate(list => { list.scrollLeft=0; list.scrollTop=0 })
  await expect(first).toHaveAttribute('data-entry-id','item0')
  await page.evaluate(() => window.StarMapApp.setView('map'))
  await expect(rail.first()).toHaveAttribute('data-entry-id','item0')
})

test('observations reference a species by ID and field preferences survive a reload',async({page})=>{
  const ids=await page.evaluate(async()=>{
    const A=window.StarMapApp, w=await A.getWorkspace()
    A.openNewLayerModal()
    document.querySelector('[data-tpl=birding]').click()
    document.querySelector('#new-layer-name').value='Fen'
    document.querySelector('#form-layer').requestSubmit()
    await A.getWorkspace()
    const primary=[...w.rows.layers.values()].find(l=>l.displayName==='Fen')
    const target=primary.fields.find(f=>f.key==='species_ref').targetLayerId
    await w.save([],[{entryId:'birdA',layerId:target,values:{f_title:'Crested ibis'}}])
    A.applyWorkspace()
    A.setView('table')
    return [primary.layerId,target]
  })
  await page.locator('#btn-table-new').click()
  await page.locator('#new-rec-title').fill('Spring observation')
  await page.locator('#new-fields [data-field-key=species_ref]').selectOption({label:'Crested ibis'})
  await page.locator('#form-checkin [type=submit]').click()
  await settled(page)
  const search=page.locator('#search-input'), rows=page.locator('#pro-table-body tr[data-entry-id]')
  await search.fill('ibis')
  await expect(rows).toHaveCount(1)
  await page.locator('[data-column=species_ref]').click()
  await page.locator('#form-field [name=searchable]').uncheck()
  await page.locator('#form-field [name=onCard]').uncheck()
  await page.locator('#form-field [type=submit]').click()
  await settled(page)
  await expect(rows).toHaveCount(0)
  await search.fill('')
  await expect(rows).toContainText('Crested ibis')
  await page.reload()
  await page.waitForFunction(()=>window.StarMapApp && !document.body.inert)
  const saved=await page.evaluate(async([primary,target])=>{
    const w=await window.StarMapApp.getWorkspace(), layer=w.rows.layers.get(primary)
    const [obs]=[...w.rows.entries.values()].filter(r=>r.layerId===primary)
    return [obs.values.species_ref,w.rows.layers.get(target).reverseLink.sourceLayerId,
      layer.panels[0].fieldKeys.includes('species_ref'),layer.fields.find(f=>f.key==='species_ref').searchable]
  },ids)
  expect(saved).toEqual(['birdA',ids[0],false,false])
})

test('an Android save reply cannot close a newer draft or steal focus', async ({page}) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const layer = window.StarMapWorkspace.instantiate({layerId:'draft',displayName:'Draft'},'architecture')
    await ws.save([layer],[{entryId:'a',layerId:'draft',values:{f_title:'Initial'}}])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="draft"]').click()
    app.setView('table')
    // Keep IndexedDB, but hold its first successful acknowledgement so the
    // next input can be delivered deterministically during an Android save.
    window.StarMapAndroidBridge = {postMessage() {}}
    const store = ws.storage.bind(ws)
    const held = new Promise(resolve => { window.releaseCommit = resolve })
    ws.storage = async (...args) => {
      ws.storage = store
      const result = await store(...args)
      await held
      return result
    }
  })
  const cell = page.locator('#pro-table-body [data-entry-id=a] [data-edit=f_title]')
  const editor = page.locator('.cell-input')
  await cell.click()
  await editor.fill('Committed')
  await editor.press('Enter')
  await expect(editor).toBeFocused()
  await editor.fill('New draft')
  await page.evaluate(() => window.releaseCommit())
  await settled(page)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue('New draft')
  await editor.press('Enter')
  await settled(page)
  await expect(cell).toContainText('New draft')
  await expect(editor).toHaveCount(0)
  const saved = await page.evaluate(async () =>
    (await window.StarMapApp.getWorkspace()).rows.entries.get('a').values.f_title)
  expect(saved).toBe('New draft')
})

test('Beta P1: detail field blocks sync with table, remove keeps values, block templates use 0 layers, and label styles reject unsafe input', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const arch = window.StarMapWorkspace.instantiate({ layerId: 'beta-arch', displayName: '建筑实测' }, 'architecture')
    const blank = window.StarMapWorkspace.instantiate({ layerId: 'beta-blank', displayName: '空白图层' }, 'blank')
    await ws.save([arch, blank], [
      { entryId: 'rec-1', layerId: 'beta-arch', values: { f_title: '光之教堂', designer: '安藤忠雄', f_point: { lat: 34.81, lon: 135.53 } } },
    ])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="beta-arch"]').click()
    app.selectEntry('rec-1', true)
  })

  // N10: Field block inside detail card edits single source of truth synced to table view
  const designerInput = page.locator('#detail-field-blocks [data-panel-field-key="designer"]')
  await expect(designerInput).toHaveValue('安藤忠雄')
  await designerInput.fill('Tadao Ando')
  await designerInput.dispatchEvent('change')
  await settled(page)

  // N11: Save composite block group template -> consumes 0 layers & strips private values
  const layerCountBefore = await page.evaluate(async () => (await window.StarMapApp.getWorkspace()).rows.layers.size)
  await page.locator('#btn-save-block-template').click()
  const templates = await page.evaluate(() => window.StarMapApp.listBlockGroupTemplates())
  expect(templates.length).toBe(1)
  expect(templates[0].consumesLayerSlot).toBe(false)
  expect(JSON.stringify(templates[0])).not.toContain('PRIVATE_STRIPPED')

  // N10: Removing field block from panel hides it on card while preserving value in table/workspace
  await page.locator('#detail-field-blocks [data-remove-panel-field="designer"]').click()
  await settled(page)
  await expect(page.locator('#detail-field-blocks [data-panel-field-key="designer"]')).toHaveCount(0)
  const storedValue = await page.evaluate(async () =>
    (await window.StarMapApp.getWorkspace()).rows.entries.get('rec-1').values.designer)
  expect(storedValue).toBe('Tadao Ando')

  // N11: Insert saved composite block group into another layer -> 0 new layers & missing-field warning
  const insertRes = await page.evaluate(async () => {
    document.querySelector('#layer-pills [data-layer-id="beta-blank"]').click()
    const res = window.StarMapApp.insertBlockGroupTemplate()
    await window.StarMapApp.getWorkspace()
    return {
      res,
      layerCountAfter: (await window.StarMapApp.getWorkspace()).rows.layers.size,
    }
  })
  expect(insertRes.res.ok).toBe(true)
  expect(insertRes.res.consumesLayerSlot).toBe(false)
  expect(insertRes.res.missingFields).toContain('designer')
  expect(insertRes.layerCountAfter).toBe(layerCountBefore)

  // N12: Unsafe label style rejected; valid label style preserved across viewer theme switch
  const styleCheck = await page.evaluate(async () => {
    const app = window.StarMapApp
    const rejected = app.updateLabelStyle({ color: 'javascript:alert(1)' }, 'co_editor')
    const accepted = app.updateLabelStyle({ color: '#0284c7', size: 'lg' }, 'co_editor')
    await app.getWorkspace()
    app.setTheme('light')
    const ws = await app.getWorkspace()
    const layer = ws.rows.layers.get('beta-blank')
    return { rejected, accepted, labelStyle: layer.labelStyle }
  })
  expect(styleCheck.rejected.ok).toBe(false)
  expect(styleCheck.rejected.errorCode).toBe('STARMAP_UNSAFE_STYLE_REJECTED')
  expect(styleCheck.accepted.ok).toBe(true)
  expect(styleCheck.labelStyle.color).toBe('#0284c7')
})

test('R1/R10/R11/R17: empty startup has 0 demo buildings, supports Protomaps PMTiles + vector 3D + viewer density, and blocks unentitled satellite without Esri', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const initialEntryCount = ws.rows.entries.size
    const initialLayerNames = [...ws.rows.layers.values()].map(l => l.displayName)

    // Without authorized imagery config, satellite falls back to standard vector/L0 cleanly
    const fallbackStyle = app.buildMapStyle('satellite', 'globe3d', true)

    // Configure self-hosted Protomaps PMTiles + glyphs and verify vector 3D & density presets
    window.STARMAP_BASEMAP_CONFIG = {
      pmtilesUrl: 'pmtiles://https://tiles.example.invalid/world.pmtiles',
      glyphsUrl: 'https://tiles.example.invalid/fonts/{fontstack}/{range}.pbf',
    }
    const balanced = app.buildMapStyle('light', 'globe3d', true, { density: 'balanced', vector3dBuildings: true })
    const minimal = app.buildMapStyle('light', 'globe3d', true, { density: 'minimal', vector3dBuildings: false })
    const detailed = app.buildMapStyle('dark', 'planar2d', false, { density: 'detailed', vector3dBuildings: true })

    return {
      initialEntryCount,
      initialLayerNames,
      fallbackMeta: fallbackStyle.metadata,
      balancedHasPmtiles: Boolean(balanced.sources['starmap-protomaps']?.url?.startsWith('pmtiles://')),
      balancedHas3d: balanced.layers.some(l => l.id === 'starmap-pm-buildings-3d' && l.type === 'fill-extrusion'),
      balancedHasRoads: balanced.layers.some(l => l.id === 'starmap-pm-roads-major'),
      balancedHasPois: balanced.layers.some(l => l.id === 'starmap-pm-pois'),
      minimalHasRoads: minimal.layers.some(l => l.id === 'starmap-pm-roads-major'),
      minimalHas3d: minimal.layers.some(l => l.id === 'starmap-pm-buildings-3d'),
      detailedHasPois: detailed.layers.some(l => l.id === 'starmap-pm-pois'),
      detailedHasMinorRoads: detailed.layers.some(l => l.id === 'starmap-pm-roads-minor'),
    }
  })

  expect(result.initialEntryCount).toBe(0)
  expect(result.initialLayerNames).toEqual(['我的地图'])
  expect(result.fallbackMeta.standardFallback).toBe(true)
  expect(result.fallbackMeta.effectiveBasemap).toBe('light')
  expect(result.balancedHasPmtiles).toBe(true)
  expect(result.balancedHas3d).toBe(true)
  expect(result.balancedHasRoads).toBe(true)
  expect(result.balancedHasPois).toBe(false)
  expect(result.minimalHasRoads).toBe(false)
  expect(result.minimalHas3d).toBe(false)
  expect(result.detailedHasPois).toBe(true)
  expect(result.detailedHasMinorRoads).toBe(true)
})

test('N37/S1: Kanban & Calendar views share canonical records without duplicating rows, and cross-layer search scope finds across layers', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const arch = window.StarMapWorkspace.instantiate({ layerId: 'k-arch', displayName: '建筑层' }, 'architecture')
    const cafe = window.StarMapWorkspace.instantiate({ layerId: 'k-cafe', displayName: '咖啡层' }, 'travel')
    await ws.save([arch, cafe], [
      { entryId: 'e-arch', layerId: 'k-arch', values: { f_title: '京都清水寺', f_status: 'queued', f_year: 2025 } },
      { entryId: 'e-cafe', layerId: 'k-cafe', values: { f_title: '京都手冲馆', f_status: 'visited', f_year: 2026 } },
    ])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="k-arch"]').click()
    app.setView('kanban')
  })

  await expect(page.locator('#kanban-board [data-kanban-col="queued"] [data-kanban-entry-id="e-arch"]')).toHaveCount(1)
  await page.locator('[data-kanban-move="e-arch"]').click()
  await settled(page)
  await expect(page.locator('#kanban-board [data-kanban-col="visited"] [data-kanban-entry-id="e-arch"]')).toHaveCount(1)

  // Moving status in Kanban updates single record without creating duplicates, and reflects in Calendar + cross-layer search
  const after = await page.evaluate(async () => {
    const app = window.StarMapApp
    app.setView('calendar')
    const ws = await app.getWorkspace()
    const layerScoped = app.searchScopedRecords('京都', 'current_layer')
    const allScoped = app.searchScopedRecords('京都', 'my_library')
    return {
      totalEntriesInArch: [...ws.rows.entries.values()].filter(e => e.layerId === 'k-arch').length,
      statusInStore: ws.rows.entries.get('e-arch').values.f_status,
      calendarBuckets: document.querySelectorAll('#calendar-grid .calendar-bucket').length,
      layerHits: layerScoped.hits.length,
      allHits: allScoped.hits.length,
    }
  })

  expect(after.totalEntriesInArch).toBe(1)
  expect(after.statusInStore).toBe('visited')
  expect(after.calendarBuckets).toBe(1)
  expect(after.layerHits).toBe(1)
  expect(after.allHits).toBe(2)
})

test('Phase 2: Tier 3 Full Place Page (blocks + N35 repeatable records), Table sort, Kanban group-by, Calendar month grid, Layer Style & Local GeoJSON import survive reload', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const arch = window.StarMapWorkspace.instantiate({ layerId: 'p2-arch', displayName: '东亚建筑' }, 'architecture')
    await ws.save([arch], [
      { entryId: 'p2-a', layerId: 'p2-arch', values: { f_title: '直岛地中美术馆', f_status: 'visited', f_year: 2004, f_date: '2026-12-10', building_type: 'building_type_0', f_point: { lat: 34.4519, lon: 133.9854 } } },
      { entryId: 'p2-b', layerId: 'p2-arch', values: { f_title: '轻井泽石之教堂', f_status: 'queued', f_year: 1988, f_date: '2026-12-18', building_type: 'building_type_1', f_point: { lat: 36.3612, lon: 138.5877 } } },
    ])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="p2-arch"]').click()
    app.selectEntry('p2-a', true)
  })

  // Open Tier 3 Full Place Page from Detail Card
  await page.locator('#btn-detail-fullpage').click()
  await expect(page.locator('#page-place-full')).toHaveClass(/active/)
  await expect(page.locator('#place-full-title-input')).toHaveValue('直岛地中美术馆')

  // Add Notion Content Blocks
  await page.locator('#place-full-tabs [data-place-tab="blocks"]').click()
  await page.locator('[data-add-block="heading"]').click()
  await page.locator('[data-add-block="checklist"]').click()
  await settled(page)
  await expect(page.locator('#place-blocks-list .doc-block-row')).toHaveCount(2)

  // Add Independent Repeatable Sub-Record (N35: 0 extra layers)
  const layersBefore = await page.evaluate(async () => (await window.StarMapApp.getWorkspace()).rows.layers.size)
  await page.locator('#place-full-tabs [data-place-tab="repeatable"]').click()
  await page.locator('#rep-date').fill('2026-12-20')
  await page.locator('#rep-title').fill('冬日清晨复访')
  await page.locator('#rep-metric').fill('4.9 分')
  await page.locator('#form-rep-add [type=submit]').click()
  await settled(page)
  await expect(page.locator('#rep-records-list .rep-item-card')).toHaveCount(1)

  // Verify Calendar Month Grid + Archive Buckets both render
  await page.evaluate(() => window.StarMapApp.setView('calendar'))
  await expect(page.locator('#calendar-month-panel .cal-day-cell').first()).toBeVisible()
  await expect(page.locator('#calendar-grid .calendar-bucket').first()).toBeVisible()

  // Verify Kanban Group-By custom select field
  await page.evaluate(() => window.StarMapApp.setView('kanban'))
  await page.locator('#kanban-group-by').selectOption('building_type')
  await expect(page.locator('#kanban-board [data-kanban-col="building_type_0"] [data-kanban-entry-id="p2-a"]')).toHaveCount(1)

  // Verify Table Sort
  await page.evaluate(() => window.StarMapApp.setView('table'))
  await page.locator('[data-sort-col="f_year"]').click()
  await expect(page.locator('#pro-table-body tr[data-entry-id]').first()).toHaveAttribute('data-entry-id', 'p2-b')

  // Verify Layer Settings & Map Label Style Modal
  await page.locator('#btn-table-layer-settings').click()
  await page.locator('#ls-form-grid [data-ls-form="pill"]').click()
  await page.locator('#btn-ls-save').click()
  await settled(page)

  // Verify Local GeoJSON Import Wizard (0 bytes uploaded)
  await page.locator('#btn-table-import').click()
  await page.locator('#import-data-paste').fill(JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [121.5471, 29.8184] }, properties: { title: '宁波历史博物馆', year: 2008 } }],
  }))
  await page.locator('#btn-imp-parse-text').click()
  await expect(page.locator('#imp-file-preview .imp-preview-row')).toHaveCount(1)
  await page.locator('#btn-imp-file-commit').click()
  await settled(page)

  // Reload and confirm blocks, repeatable records (0 extra layers), label style, and imported record persisted
  await page.reload()
  await page.waitForFunction(() => window.StarMapApp && !document.body.inert)
  const persisted = await page.evaluate(async () => {
    const ws = await window.StarMapApp.getWorkspace()
    const layer = ws.rows.layers.get('p2-arch')
    const recA = ws.rows.entries.get('p2-a')
    const entries = [...ws.rows.entries.values()].filter(e => e.layerId === 'p2-arch')
    return {
      layerCount: ws.rows.layers.size,
      blockCount: (recA.values._blocks || []).length,
      repCount: (recA.values._repeatable || []).length,
      repTitle: recA.values._repeatable?.[0]?.title,
      labelForm: layer.labelStyle?.form,
      entryTitles: entries.map(e => e.values.f_title),
    }
  })

  expect(persisted.layerCount).toBe(layersBefore)
  expect(persisted.blockCount).toBe(2)
  expect(persisted.repCount).toBe(1)
  expect(persisted.repTitle).toBe('冬日清晨复访')
  expect(persisted.labelForm).toBe('pill')
  expect(persisted.entryTitles).toContain('宁波历史博物馆')
})

test('Phase 3: 4-Tier Template Center, Plaza Pack Detail + Overlay Clone, Dual-Layer Spatial Compare merge & Privacy-Clamped Share work offline', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const layerA = window.StarMapWorkspace.instantiate({ layerId: 'p3-a', displayName: '我的建筑' }, 'architecture')
    await ws.save([layerA], [
      { entryId: 'p3-e1', layerId: 'p3-a', values: { f_title: '直岛地中美术馆', f_status: 'visited', f_note: '绝密私记', f_point: { lat: 34.4519, lon: 133.9854 }, _repeatable: [{ recordId: 'r1', title: '二刷' }] } },
    ])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="p3-a"]').click()
    app.selectEntry('p3-e1', false)
  })

  // 1. 4-Tier Template Center: Apply Place Panel Blueprint (0 extra layers) & Label Style Preset
  const layersBefore = await page.evaluate(async () => (await window.StarMapApp.getWorkspace()).rows.layers.size)
  await page.locator('#rail-btn-new-layer').click()
  await expect(page.locator('#modal-template-center')).toHaveClass(/open/)
  await page.locator('#tc-tabs [data-tc-tab="place_panel"]').click()
  await page.locator('[data-tc-apply-pp="pp-arch-field"]').click()
  await settled(page)
  await expect(page.locator('#page-place-full')).toHaveClass(/active/)
  await expect(page.locator('#place-blocks-list .doc-block-row')).toHaveCount(4)

  // Apply Label Style Preset (Tier 4)
  await page.evaluate(() => window.StarMapApp.openTemplateCenter('label_style'))
  await page.locator('[data-tc-apply-ls="lsp-night-dot"]').click()
  await settled(page)

  // 2. Dual-Layer Spatial Compare: Compare my layer against East Asia Arch Plaza Pack & merge missing places
  await page.evaluate(() => window.StarMapApp.openCompareModal('p3-a', 'pack:pack-east-asia-arch'))
  await expect(page.locator('#cmp-stats-bar')).toContainText('共同足迹 1 处')
  await page.locator('#btn-cmp-merge-missing').click()
  await settled(page)
  await expect(page.locator('#cmp-stats-bar')).toContainText('共同足迹 4 处')

  // 3. Privacy-Clamped Local Share Preview & Package Verification
  const shareCheck = await page.evaluate(() => {
    window.StarMapApp.openShareModal('p3-a')
    document.querySelector('#share-precision-grid [data-share-prec="city"]').click()
    const raw = window.StarMapApp.exportSanitizedShare('json')
    return JSON.parse(raw)
  })
  expect(shareCheck.privacy.precision).toBe('city')
  expect(shareCheck.entries[0].values.f_note).toBeUndefined()
  expect(shareCheck.entries[0].values._repeatable).toBeUndefined()

  // 4. Discovery Plaza Pack Detail Inspector -> Clone as Personal Overlay Layer
  await page.evaluate(() => {
    document.getElementById('modal-share-local').classList.remove('open')
    document.getElementById('modal-compare').classList.remove('open')
    window.StarMapApp.setView('plaza')
    window.StarMapApp.openPlazaDetailModal('pack-wetland-birds')
  })
  await page.locator('input[name="pd-copy-mode"][value="overlay"]').check()
  await page.locator('#btn-pd-clone').click()
  await settled(page)

  const finalState = await page.evaluate(async () => {
    const ws = await window.StarMapApp.getWorkspace()
    const layerA = ws.rows.layers.get('p3-a')
    const entriesA = [...ws.rows.entries.values()].filter(e => e.layerId === 'p3-a')
    const hasOverlay = [...ws.rows.layers.values()].some(l => l.layerId.startsWith('overlay:'))
    return {
      layerCount: ws.rows.layers.size,
      labelForm: layerA.labelStyle?.form,
      entriesACount: entriesA.length,
      hasOverlay,
    }
  })

  expect(finalState.layerCount).toBe(layersBefore + 1)
  expect(finalState.labelForm).toBe('dot')
  expect(finalState.entriesACount).toBe(4)
  expect(finalState.hasOverlay).toBe(true)
})

test('Offline GPX, KML, text-layer PDF & scanned-PDF local pre-parser integrates end-to-end in Import Wizard', async ({ page }) => {
  // Ensure an active local layer exists
  await page.evaluate(async () => {
    const app = window.StarMapApp
    const ws = await app.getWorkspace()
    const layer = window.StarMapWorkspace.instantiate({ layerId: 'doc-imp-layer', displayName: '离线导入测试层' }, 'travel')
    await ws.save([layer], [])
    app.applyWorkspace()
    document.querySelector('#layer-pills [data-layer-id="doc-imp-layer"]').click()
  })

  // 1. GPX import via sample / text paste + commit
  await page.evaluate(() => window.StarMapApp.openImportModal('file'))
  await page.locator('[data-imp-sample="gpx"]').click()
  await expect(page.locator('#imp-file-summary')).toContainText('GPX')
  await expect(page.locator('#imp-file-preview .imp-preview-row')).toHaveCount(2)
  await page.locator('#btn-imp-file-commit').click()
  await settled(page)

  // 2. KML import (Point + Polygon centroid) + commit
  await page.evaluate(() => window.StarMapApp.openImportModal('file'))
  await page.locator('[data-imp-sample="kml"]').click()
  await expect(page.locator('#imp-file-summary')).toContainText('KML')
  await expect(page.locator('#imp-file-preview .imp-preview-row')).toHaveCount(2)
  await page.locator('#btn-imp-file-commit').click()
  await settled(page)

  // 3. Text-layer PDF import -> extracts 2 coordinate-bearing places offline & commits
  await page.evaluate(async () => {
    window.StarMapApp.openImportModal('file')
    const s1 = 'BT /F1 12 Tf (Tokyo Field Guide: National Art Center 35.6653, 139.7264) Tj ET'
    const s2 = 'BT /F1 12 Tf [(Page Two: ) -10 (SunnyHills Aoyama 35.6641, 139.7138)] TJ ET'
    const pdfStr =
      '%PDF-1.4\n' +
      `1 0 obj\n<< /Type /Page /Length ${s1.length} >>\nstream\n${s1}\nendstream\nendobj\n` +
      `2 0 obj\n<< /Type /Page /Length ${s2.length} >>\nstream\n${s2}\nendstream\nendobj\n%%EOF\n`
    const bytes = new Uint8Array(pdfStr.length)
    for (let i = 0; i < pdfStr.length; i += 1) bytes[i] = pdfStr.charCodeAt(i)
    await window.StarMapApp.handleImportPdfBuffer(bytes, 'tokyo-arch-guide.pdf')
  })
  await expect(page.locator('#imp-pdf-panel')).toBeVisible()
  await expect(page.locator('#imp-pdf-panel .imp-pdf-badge.text-pdf')).toBeVisible()
  await expect(page.locator('#imp-file-preview .imp-preview-row')).toHaveCount(2)
  await page.locator('#btn-imp-file-commit').click()
  await settled(page)

  // 4. Scanned / image-only PDF -> detects scanned_pdf & saves unplaced draft note offline
  await page.evaluate(async () => {
    window.StarMapApp.openImportModal('file')
    const imgStream = 'q 500 0 0 700 0 0 cm /Im0 Do Q'
    const pdfStr =
      '%PDF-1.4\n' +
      `1 0 obj\n<< /Type /Page /Length ${imgStream.length} >>\nstream\n${imgStream}\nendstream\nendobj\n%%EOF\n`
    const bytes = new Uint8Array(pdfStr.length)
    for (let i = 0; i < pdfStr.length; i += 1) bytes[i] = pdfStr.charCodeAt(i)
    await window.StarMapApp.handleImportPdfBuffer(bytes, 'scanned-brochure.pdf')
  })
  await expect(page.locator('#imp-pdf-panel .imp-pdf-badge.scanned-pdf')).toBeVisible()
  await expect(page.locator('#btn-imp-file-commit')).toBeDisabled()
  await page.locator('#btn-imp-pdf-save-note').click()
  await settled(page)

  // Verify all 7 imported records (2 GPX + 2 KML + 2 Text-PDF + 1 Scanned-PDF draft) survive reload
  await page.reload()
  await page.waitForFunction(() => window.StarMapApp && !document.body.inert)
  const persisted = await page.evaluate(async () => {
    const ws = await window.StarMapApp.getWorkspace()
    const entries = [...ws.rows.entries.values()].filter(e => e.layerId === 'doc-imp-layer')
    return {
      count: entries.length,
      titles: entries.map(e => e.values.f_title),
    }
  })
  expect(persisted.count).toBe(7)
  expect(persisted.titles).toContain('哲学之道北口')
  expect(persisted.titles).toContain('国立新美术馆')
  expect(persisted.titles).toContain('National Art Center')
  expect(persisted.titles).toContain('scanned-brochure')
})
