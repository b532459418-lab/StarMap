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
