import assert from 'node:assert/strict'
import test from 'node:test'
import { bootMapHost, createFakeIndexedDbBacking } from './map-host-test-harness.mjs'

for (const type of ['relation', 'bidirectional_relation']) {
  test(type + ' respects the title policy of the linked layer, including warm searches', async () => {
    const { app, workspace, document, window } = await bootMapHost({ idbBacking: createFakeIndexedDbBacking() })
    const title = { key: 'f_title', type: 'text', label: { en: 'Title' } }
    const ref = { key: 'work', type, targetLayerId: 'works', label: { en: 'Work' } }
    const places = { layerId: 'venues', displayName: 'Venues', fields: [title, ref] }
    const works = { layerId: 'works', displayName: 'Works', fields: [title] }
    const name = 'Glass Viaduct'
    await workspace.save([places, works], [
      { layerId: 'venues', entryId: 'venue', title: 'Cinema', values: { f_title: 'Cinema', work: type === 'relation' ? 'film' : ['film'] } },
      { layerId: 'works', entryId: 'film', title: name, values: { f_title: name } }
    ])
    app.applyWorkspace()
    app.setActiveLayer('venues')
    app.setView('table')
    const native = (field, policy = {}) => {
      const layers = new Map([['venues', places], ['works', { ...works, fields: [field] }]])
      if (!field) layers.delete('works')
      const source = { scope: 'local', version: 1, rows: { layers, entries: workspace.rows.entries } }
      return window.StarMapWorkspace.nativeLayerPages(source, places, [{ entryId: 'venue' }], {}, policy)
    }
    const open = native(title).next(0)
    assert.match(open, /glass viaduct/)
    assert.match(open, /Glass Viaduct/)
    const readableOnly = native({ ...title, searchable: false }).next(0)
    assert.match(readableOnly, /Glass Viaduct/)
    assert.doesNotMatch(readableOnly, /glass viaduct/)
    assert.doesNotMatch(native({ ...title, hidden: true }).next(0), /glass viaduct/i)
    assert.doesNotMatch(native(title, { canUseTitle: () => false }).next(0), /glass viaduct/i)
    assert.doesNotMatch(native(null, { canUseTitle: () => true }).next(0), /glass viaduct/i)
    let allowed = true
    const pages = native(title, { valid: () => allowed })
    allowed = false
    assert.throws(() => pages.next(0), /快照已失效/)
    function check(allowed) {
      for (const scope of ['current_view', 'current_layer', 'my_library']) {
        const results = app.searchScopedRecords(name, scope)
        const ids = Array.from(results.hits, h => h.entryId).sort()
        assert.deepEqual(ids, !allowed ? [] : scope === 'my_library' ? ['film', 'venue'] : ['venue'], scope)
      }
      assert.equal(app.searchScopedRecords('Cinema', 'current_layer').hits.length, 1)
    }
    check(true)
    const linkedTitle = app.getLayers().find(l => l.layerId === 'works').fields.find(f => f.key === 'f_title')
    linkedTitle.hidden = true
    check(false)
    linkedTitle.hidden = false
    check(true)
    app.openCommandPalette(name)
    const results = document.getElementById('cmd-results')
    assert.match(results.textContent, /Cinema/)
    await app.setFieldSearchable('works', 'f_title', false)
    check(false)
    assert.doesNotMatch(results.textContent, /Cinema|Glass Viaduct/)
    assert.equal(workspace.rows.entries.get('film').values.f_title, name)
    await app.setFieldSearchable('works', 'f_title', true)
    check(true)
    app.setReadableFields('works', ['f_date'])
    check(false)
    assert.doesNotMatch(document.getElementById('pro-table-body').innerHTML, /Glass Viaduct/)
    app.setReadableFields('works', null)
    check(true)
    app.revokeLayerAccess('works')
    check(false)
  })
}
