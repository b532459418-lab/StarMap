import assert from 'node:assert/strict'
import test from 'node:test'
import '../map-host/starmap-beta-edit.js'

const Edit = globalThis.StarMapBetaEdit

test('N9: Same public place across two layers stays isolated; copied block is independent; owned shared link propagates while cross-account sharing is blocked', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, { layerId: 'arch', ownerId: 'alice', displayName: '建筑观察', fields: [{ key: 'f_title', type: 'text' }, { key: 'f_note', type: 'text' }, { key: 'material', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'reading', ownerId: 'alice', displayName: '阅读空间', fields: [{ key: 'f_title', type: 'text' }, { key: 'f_note', type: 'text' }, { key: 'material', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'bob-layer', ownerId: 'bob', displayName: '乙的图层', fields: [{ key: 'f_title', type: 'text' }, { key: 'material', type: 'text' }] })

  Edit.upsertEntry(rt, {
    layerId: 'arch', entryId: 'a1', publicPlaceId: 'P-LIB', ownerId: 'alice',
    values: { f_title: '河湾图书馆', f_note: '建筑层感受', material: '清水混凝土' },
    blocks: [{ blockId: 'b1', type: 'paragraph', text: '桥下回望侧门' }],
  })
  Edit.upsertEntry(rt, {
    layerId: 'reading', entryId: 'r1', publicPlaceId: 'P-LIB', ownerId: 'alice',
    values: { f_title: '河湾图书馆', f_note: '阅读层感受', material: '待填' },
    blocks: [],
  })
  Edit.upsertEntry(rt, {
    layerId: 'bob-layer', entryId: 'b-e1', publicPlaceId: 'P-LIB', ownerId: 'bob',
    values: { f_title: '河湾图书馆', material: '未知' },
  })

  // Unlinked edits stay isolated
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'a1', fieldKey: 'f_note', value: '建筑层二刷感受' })
  assert.equal(Edit.getEntry(rt, 'reading', 'r1').values.f_note, '阅读层感受')

  // Copying a block snapshots its text; editing source block does not overwrite copy
  const copied = Edit.copyBlockToEntry(rt, { fromLayerId: 'arch', fromEntryId: 'a1', blockId: 'b1', toLayerId: 'reading', toEntryId: 'r1' })
  assert.equal(copied.ok, true)
  Edit.getEntry(rt, 'arch', 'a1').blocks[0].text = '原块已改'
  assert.equal(Edit.getEntry(rt, 'reading', 'r1').blocks[0].text, '桥下回望侧门')

  // Cross-account continuous shared link is strictly rejected
  const crossFail = Edit.createOwnedSharedLink(rt, {
    actorId: 'alice', sourceLayerId: 'arch', sourceEntryId: 'a1',
    targetLayerId: 'bob-layer', targetEntryId: 'b-e1', fieldKey: 'material',
  })
  assert.equal(crossFail.ok, false)
  assert.equal(crossFail.errorCode, 'STARMAP_CROSS_ACCOUNT_SHARED_LINK_FORBIDDEN')

  // Same-owner explicit shared link propagates and supports preview before unlink
  const link = Edit.createOwnedSharedLink(rt, {
    actorId: 'alice', sourceLayerId: 'arch', sourceEntryId: 'a1',
    targetLayerId: 'reading', targetEntryId: 'r1', fieldKey: 'material',
  })
  assert.equal(link.ok, true)
  const w = Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'a1', fieldKey: 'material', value: '红砖与混凝土' })
  assert.deepEqual(w.propagatedTo, ['reading::r1'])
  assert.equal(Edit.getEntry(rt, 'reading', 'r1').values.material, '红砖与混凝土')

  const unlinkPrev = Edit.previewUnlinkSharedLink(rt, { actorId: 'alice', linkId: link.linkId })
  assert.equal(unlinkPrev.affectedEndpoints.length, 2)
  assert.equal(Edit.unlinkSharedLink(rt, { actorId: 'alice', linkId: link.linkId }).unlinked, true)
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'a1', fieldKey: 'material', value: '仅建筑层改动' })
  assert.equal(Edit.getEntry(rt, 'reading', 'r1').values.material, '红砖与混凝土')
})

test('N10: Summary, table, and field_block share one canonical value; removing block keeps value; rename preserves key; incompatible type change cancels cleanly', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, {
    layerId: 'arch',
    fields: [
      { key: 'f_title', type: 'text', label: { 'zh-Hans': '建筑名' } },
      { key: 'f_year', type: 'text', label: { 'zh-Hans': '年份' } },
    ],
    panels: [{ id: 'default', blocks: [{ blockId: 'fb-year', type: 'field_block', fieldKey: 'f_year' }] }],
    labelStyle: { titleField: 'f_title', summaryField: 'f_year', colorRules: [{ id: 'r-old', fieldKey: 'f_year', equals: '1998', color: 'amber' }] },
  })
  Edit.upsertEntry(rt, { layerId: 'arch', entryId: 'e1', values: { f_title: '河湾图书馆', f_year: '1995' } })

  // Edit across all 3 surfaces -> single value
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'e1', fieldKey: 'f_year', value: '1996', surface: 'summary' })
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'e1', fieldKey: 'f_year', value: '1997', surface: 'table' })
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'e1', fieldKey: 'f_year', value: '1998', surface: 'field_block' })
  const proj = Edit.readSurfaceProjection(rt, { layerId: 'arch', entryId: 'e1' })
  assert.equal(proj.summaryValues.f_year, '1998')
  assert.equal(proj.tableValues.f_year, '1998')
  assert.equal(proj.panelFieldBlocks[0].value, '1998')

  // Removing field_block only changes panel layout, NEVER deletes value
  const rm = Edit.removeFieldBlockFromPanel(rt, { layerId: 'arch', panelId: 'default', blockId: 'fb-year' })
  assert.equal(rm.removed, true)
  assert.equal(Edit.getEntry(rt, 'arch', 'e1').values.f_year, '1998')

  // Renaming field label keeps stable key & conditional color rules working
  const renamed = Edit.renameFieldLabel(rt, { layerId: 'arch', fieldKey: 'f_year', newLabel: '落成年份' })
  assert.equal(renamed.stableKey, 'f_year')
  const styled = Edit.resolveLabelPresentation(rt, { layerId: 'arch', entryId: 'e1' })
  assert.equal(styled.color, 'amber')

  // Delete field impact preview reports affected entries & style references
  const delImpact = Edit.previewDeleteField(rt, { layerId: 'arch', fieldKey: 'f_year' })
  assert.equal(delImpact.entriesWithValues, 1)
  assert.ok(delImpact.styleRefs.includes('labelStyle.summaryField'))

  // Incompatible type change previews bad rows and leaves raw value untouched on cancel
  Edit.writeFieldValue(rt, { layerId: 'arch', entryId: 'e1', fieldKey: 'f_year', value: '约1998年' })
  const revBefore = rt.layers.get('arch').definitionRevision
  const typePrev = Edit.previewFieldTypeChange(rt, { layerId: 'arch', fieldKey: 'f_year', nextType: 'integer' })
  assert.equal(typePrev.ok, false)
  assert.equal(typePrev.invalidEntries.length, 1)
  const cancelled = Edit.applyFieldTypeChange(rt, { layerId: 'arch', fieldKey: 'f_year', nextType: 'integer', confirmed: false })
  assert.equal(cancelled.cancelled, true)
  assert.equal(Edit.getEntry(rt, 'arch', 'e1').values.f_year, '约1998年')
  assert.equal(rt.layers.get('arch').definitionRevision, revBefore)
})

test('N11: Composite block group templates consume 0 layers, insert independently without private samples, and template upgrades preview/cancel/preserve instance fields', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, {
    layerId: 'arch',
    templateKey: 'architecture',
    templateVersion: 1,
    fields: [
      { key: 'f_title', type: 'text' },
      { key: 'my_custom_field', type: 'text' },
    ],
  })
  Edit.upsertEntry(rt, { layerId: 'arch', entryId: 'e1', values: { f_title: '北岸旧仓', my_custom_field: '个人备注' } })

  // Save composite block group (heading + gallery + checklist) -> 0 layers added, private values stripped
  const saved = Edit.saveBlockGroupTemplate(rt, {
    templateId: 'revisit-kit',
    name: '复访组合',
    blocks: [
      { type: 'heading', heading: '现场观察', privateNote: 'SHOULD_NOT_SAVE' },
      { type: 'gallery', placeholder: '添加现场照片', attachments: ['private-photo.jpg'] },
      { type: 'checklist', items: [{ label: '核对光线', checked: true }] },
      { type: 'field_block', fieldKey: 'missing_field_x' },
    ],
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.consumesLayerSlot, false)
  assert.equal(saved.layerCount, 1)

  // Insert twice -> independent block instances, checklist reset to unchecked, missing field warned
  const ins1 = Edit.insertBlockGroupTemplate(rt, { templateId: 'revisit-kit', layerId: 'arch', entryId: 'e1' })
  const ins2 = Edit.insertBlockGroupTemplate(rt, { templateId: 'revisit-kit', layerId: 'arch', entryId: 'e1' })
  assert.deepEqual(ins1.missingFieldWarnings, ['missing_field_x'])
  assert.equal(ins1.insertedBlocks[2].items[0].checked, false)
  assert.equal('attachments' in ins1.insertedBlocks[1], false)
  assert.notEqual(ins1.insertedBlocks[0].blockId, ins2.insertedBlocks[0].blockId)
  // Mutating first inserted block does not mutate second
  Edit.getEntry(rt, 'arch', 'e1').blocks[0].heading = '第一次复访'
  assert.equal(Edit.getEntry(rt, 'arch', 'e1').blocks[4].heading, '现场观察')

  // Layer template upgrade: preview -> cancel leaves unchanged -> confirm adds new fields while preserving instance field & values
  const nextTpl = {
    templateVersion: 2,
    fields: [
      { key: 'f_title', type: 'text' },
      { key: 'architect_era', type: 'text' },
    ],
  }
  const upPrev = Edit.previewTemplateUpgrade(rt, { layerId: 'arch', nextTemplate: nextTpl })
  assert.deepEqual(upPrev.addedFields, ['architect_era'])
  assert.deepEqual(upPrev.preservedInstanceFields, ['my_custom_field'])

  const cancelUp = Edit.applyTemplateUpgrade(rt, { layerId: 'arch', nextTemplate: nextTpl, confirmed: false })
  assert.equal(cancelUp.cancelled, true)
  assert.equal(rt.layers.get('arch').templateVersion, 1)

  const okUp = Edit.applyTemplateUpgrade(rt, { layerId: 'arch', nextTemplate: nextTpl, confirmed: true })
  assert.equal(okUp.applied, true)
  assert.equal(rt.layers.get('arch').templateVersion, 2)
  assert.ok(rt.layers.get('arch').fields.some(f => f.key === 'my_custom_field'))
  assert.ok(rt.layers.get('arch').fields.some(f => f.key === 'architect_era'))
  assert.equal(Edit.getEntry(rt, 'arch', 'e1').values.my_custom_field, '个人备注')
})

test('N12: Co-editor updates shared label styles; viewer dark/font/basemap prefs never mutate template; permission-first filtering hides restricted values', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, {
    layerId: 'shared-arch',
    fields: [{ key: 'f_title', type: 'text' }, { key: 'public_tag', type: 'text' }, { key: 'secret_rating', type: 'text' }],
  })
  Edit.upsertEntry(rt, {
    layerId: 'shared-arch', entryId: 'e1',
    values: { f_title: '木屋展亭', public_tag: '木构', secret_rating: 'VIP_SECRET' },
  })

  // Viewer cannot edit template style; unsafe script/CSS rejected even for owner
  assert.equal(Edit.updateLabelStyle(rt, { layerId: 'shared-arch', actorRole: 'viewer', patch: { shape: 'star' } }).errorCode, 'STARMAP_STYLE_EDIT_FORBIDDEN')
  assert.equal(Edit.updateLabelStyle(rt, { layerId: 'shared-arch', actorRole: 'owner', patch: { palette: '<script>alert(1)</script>' } }).errorCode, 'STARMAP_UNSAFE_STYLE_REJECTED')

  // Authorized co_editor updates shared label style including a rule referencing secret_rating
  const coRes = Edit.updateLabelStyle(rt, {
    layerId: 'shared-arch',
    actorRole: 'co_editor',
    patch: {
      shape: 'diamond',
      summaryField: 'secret_rating',
      colorRules: [{ id: 'secret-rule', fieldKey: 'secret_rating', equals: 'VIP_SECRET', color: 'crimson' }],
    },
  })
  assert.equal(coRes.ok, true)

  // Free guest opens shared map with dark mode, large font, requesting HD satellite ->
  // 1. secret_rating filtered out BEFORE styling (no crimson leak, empty summary)
  // 2. free viewer falls back to standard_vector (no paid session)
  // 3. shared layer template stays completely unmutated
  const revBefore = rt.layers.get('shared-arch').definitionRevision
  const guestView = Edit.resolveLabelPresentation(rt, {
    layerId: 'shared-arch',
    entryId: 'e1',
    viewerPrefs: { theme: 'dark', fontScale: 1.5, basemapMode: 'hd_satellite' },
    viewerContext: { readableFields: ['f_title', 'public_tag'], entitledPaidBasemap: false },
  })
  assert.equal(guestView.ok, true)
  assert.equal(guestView.shape, 'diamond')
  assert.equal(guestView.color, 'forest') // did NOT leak 'crimson' from unauthorized secret_rating!
  assert.equal(guestView.summary, '')
  assert.equal(guestView.viewerDisplay.theme, 'dark')
  assert.equal(guestView.viewerDisplay.fontScale, 1.5)
  assert.equal(guestView.viewerDisplay.effectiveBasemap, 'standard_vector')
  assert.equal(guestView.viewerDisplay.paidBasemapActive, false)
  assert.equal(guestView.viewerDisplay.mutatedMapTemplate, false)
  assert.equal(guestView.attributionVisible, true)
  assert.equal(rt.layers.get('shared-arch').definitionRevision, revBefore)
})

test('N34: 37 field types, /field inline creation, text<->field bidirectional conversion, declarative action chains, Rollup 0 vs unknown, and cycle-safe formula', () => {
  const catalog = Edit.listFieldTypes()
  assert.equal(catalog.total, 37)
  assert.equal(catalog.catalog.basic.length, 20)
  assert.equal(catalog.catalog.spatial.length, 8)
  assert.equal(catalog.catalog.relation_computed.length, 9)
  assert.equal(Object.keys(Edit.BLOCK_FAMILIES).length, 6)

  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, {
    layerId: 'places',
    displayName: '地点',
    fields: [
      { key: 'f_title', type: 'text' },
      { key: 'visits', type: 'bidirectional_relation' },
      { key: 'ticket_price', type: 'number' },
      { key: 'visit_count', type: 'integer' },
      { key: 'total_spend', type: 'formula', formula: { op: 'multiply', args: [{ fieldKey: 'ticket_price' }, { fieldKey: 'visit_count' }] } },
      { key: 'cycle_a', type: 'formula', formula: { op: 'add', args: [{ fieldKey: 'cycle_b' }, 1] } },
      { key: 'cycle_b', type: 'formula', formula: { op: 'add', args: [{ fieldKey: 'cycle_a' }, 1] } },
    ],
    panels: [{ id: 'default', blocks: [] }],
  })
  Edit.registerLayer(rt, {
    layerId: 'shows',
    displayName: '观演记录对象',
    fields: [{ key: 'f_title', type: 'text' }, { key: 'cost', type: 'number' }, { key: 'venue', type: 'bidirectional_relation' }],
  })

  Edit.upsertEntry(rt, {
    layerId: 'places', entryId: 'theater-1',
    values: { f_title: '国立大剧院', ticket_price: 120, visit_count: 2 },
    blocks: [{ blockId: 'p1', type: 'paragraph', text: '绝佳声场' }],
  })
  Edit.upsertEntry(rt, { layerId: 'shows', entryId: 'show-zero', values: { f_title: '公益音乐会', cost: 0 } })
  Edit.upsertEntry(rt, { layerId: 'shows', entryId: 'show-unknown', values: { f_title: '未记票价场' } })

  // /field inline creation & bidirectional text <-> field conversion
  const inline = Edit.createInlineFieldFromSlash(rt, { layerId: 'places', entryId: 'theater-1', key: 'seat_row', label: '推荐排位', type: 'text', initialValue: '8排中' })
  assert.equal(inline.ok, true)
  assert.equal(Edit.getEntry(rt, 'places', 'theater-1').values.seat_row, '8排中')

  const toField = Edit.convertTextBlockToField(rt, { layerId: 'places', entryId: 'theater-1', blockId: 'p1', fieldKey: 'acoustics', fieldLabel: '声学评价' })
  assert.equal(toField.ok, true)
  assert.equal(Edit.getEntry(rt, 'places', 'theater-1').values.acoustics, '绝佳声场')
  const toText = Edit.convertFieldToTextBlock(rt, { layerId: 'places', entryId: 'theater-1', fieldKey: 'acoustics' })
  assert.equal(toText.ok, true)
  assert.equal(toText.block.text, '绝佳声场')
  assert.equal(toText.preservedFieldValue, '绝佳声场')

  // Action button chain: rejects JS, executes declarative steps cleanly
  assert.equal(Edit.executeActionButtonChain(rt, {
    layerId: 'places', entryId: 'theater-1',
    steps: [{ action: 'set_field', fieldKey: 'f_title', value: 'x', script: 'alert(1)' }],
  }).errorCode, 'STARMAP_UNSAFE_OR_UNSUPPORTED_ACTION_STEP')
  const chainRes = Edit.executeActionButtonChain(rt, {
    layerId: 'places', entryId: 'theater-1',
    steps: [
      { action: 'increment_number', fieldKey: 'visit_count', delta: 1 },
      { action: 'stamp_now', fieldKey: 'last_visit', },
      { action: 'append_repeatable_record', templateKey: 'show', values: { rating: 5 } },
    ],
    nowIso: '2026-12-24T12:00:00Z',
  })
  assert.equal(chainRes.ok, true)
  assert.equal(Edit.getEntry(rt, 'places', 'theater-1').values.visit_count, 3)

  // Formula evaluation & cycle protection
  assert.equal(Edit.evaluateFormula(rt, { layerId: 'places', entryId: 'theater-1', fieldKey: 'total_spend' }).value, 360)
  assert.equal(Edit.evaluateFormula(rt, { layerId: 'places', entryId: 'theater-1', fieldKey: 'cycle_a' }).errorCode, 'STARMAP_FORMULA_CYCLE_DETECTED')

  // Rollup strictly distinguishes known 0 from unknown/null
  Edit.linkBidirectionalRelation(rt, { sourceLayerId: 'places', sourceEntryId: 'theater-1', fieldKey: 'visits', targetLayerId: 'shows', targetEntryId: 'show-unknown', reverseFieldKey: 'venue' })
  const unknownRollup = Edit.evaluateRollup(rt, { layerId: 'places', entryId: 'theater-1', relationFieldKey: 'visits', targetLayerId: 'shows', targetFieldKey: 'cost', agg: 'sum' })
  assert.equal(unknownRollup.value, null)
  assert.equal(unknownRollup.status, 'unknown')

  Edit.linkBidirectionalRelation(rt, { sourceLayerId: 'places', sourceEntryId: 'theater-1', fieldKey: 'visits', targetLayerId: 'shows', targetEntryId: 'show-zero', reverseFieldKey: 'venue' })
  const zeroRollup = Edit.evaluateRollup(rt, { layerId: 'places', entryId: 'theater-1', relationFieldKey: 'visits', targetLayerId: 'shows', targetFieldKey: 'cost', agg: 'sum' })
  assert.equal(zeroRollup.value, 0)
  assert.equal(zeroRollup.status, 'known')

  // Relation object's own info panel with backlinks (N35)
  const relPanel = Edit.getRelationObjectPanel(rt, { layerId: 'shows', entryId: 'show-zero' })
  assert.equal(relPanel.ok, true)
  assert.equal(relPanel.backlinks.length, 1)
  assert.equal(relPanel.backlinks[0].entryId, 'theater-1')
})

test('N35/N36/N37: Repeatable record IDs prevent cross-visit false matches; 4-tier template center, 10 label forms, merged author+overlay pins, and saved dynamic views', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, { layerId: 'theaters', displayName: '剧院', fields: [{ key: 'f_title', type: 'text' }, { key: 'city', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'cafes', displayName: '咖啡', fields: [{ key: 'f_title', type: 'text' }, { key: 'city', type: 'text' }] })
  Edit.upsertEntry(rt, { layerId: 'theaters', entryId: 't1', values: { f_title: '大剧院', city: '东京' } })
  Edit.upsertEntry(rt, { layerId: 'cafes', entryId: 'c1', values: { f_title: '表参道烘豆', city: '东京' } })

  // N35: Two independent show visits on the same theater consume 0 layers and never cross-match
  const rA = Edit.addRepeatableRecord(rt, { layerId: 'theaters', entryId: 't1', templateKey: 'show', values: { date: '2026-05-01', rating: 5 } })
  const rB = Edit.addRepeatableRecord(rt, { layerId: 'theaters', entryId: 't1', templateKey: 'show', values: { date: '2026-06-10', rating: 2 } })
  assert.equal(rA.consumesLayerSlot, false)
  assert.notEqual(rA.record.recordId, rB.record.recordId)
  assert.equal(Edit.queryRepeatableRecords(rt, { layerId: 'theaters', predicates: { date: '2026-05-01', rating: 2 } }).matches.length, 0)
  assert.equal(Edit.queryRepeatableRecords(rt, { layerId: 'theaters', predicates: { date: '2026-05-01', rating: 5 } }).matches.length, 1)

  // N36: 4-tier template center, 10 bounded label forms, custom icon safety, merged pin
  assert.equal(Edit.LABEL_STYLE_FORMS.length, 10)
  for (const tier of ['layer', 'place_panel', 'content_block', 'label_style']) {
    const s = Edit.saveToTemplateCenter(rt, { tier, name: `tpl-${tier}`, definition: { ok: true } })
    assert.equal(s.ok, true)
    assert.equal(s.layerCount, 2)
  }
  assert.equal(Edit.updateLabelStyle(rt, { layerId: 'theaters', actorRole: 'owner', patch: { form: 'invalid_3d_hack' } }).errorCode, 'STARMAP_INVALID_LABEL_STYLE_FORM')
  assert.equal(Edit.updateLabelStyle(rt, { layerId: 'theaters', actorRole: 'owner', patch: { customIconUrl: 'javascript:evil()' } }).errorCode, 'STARMAP_UNSAFE_STYLE_REJECTED')
  assert.equal(Edit.updateLabelStyle(rt, { layerId: 'theaters', actorRole: 'owner', patch: { form: 'photo_pin', customIconUrl: 'https://cdn.example.invalid/pin.png' } }).ok, true)

  const merged = Edit.resolveMergedPinPresentation({
    authorPin: { publicPlaceId: 'P-1', title: '大剧院', layerName: '东京建筑图', color: 'amber' },
    personalOverlayPin: { publicPlaceId: 'P-1', noteCount: 2 },
  })
  assert.equal(merged.merged, true)
  assert.equal(merged.pin.hasPersonalOverlay, true)
  assert.equal(merged.pin.personalNoteCount, 2)

  // N37: Saved dynamic view across current_layer vs my_library (zero viewport clipping)
  const dvLayer = Edit.saveDynamicView(rt, { name: '东京剧院', scope: 'current_layer', layerId: 'theaters', query: '东京' })
  const dvAll = Edit.saveDynamicView(rt, { name: '东京全部资料', scope: 'my_library', query: '东京' })
  assert.equal(Edit.runDynamicView(rt, { viewId: dvLayer.view.viewId }).hits.length, 1)
  const allRes = Edit.runDynamicView(rt, { viewId: dvAll.view.viewId })
  assert.equal(allRes.viewportClipped, false)
  assert.equal(allRes.hits.length, 2)
})
