import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bootMapHost, createFakeIndexedDbBacking } from './map-host-test-harness.mjs'
import '../map-host/starmap-beta-edit.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const UI_CSS_PATH = path.resolve(__dirname, '../map-host/starmap-ui.css')
const Edit = globalThis.StarMapBetaEdit

async function waitForUiIdle(workspace, ms = 30) {
  if (workspace && workspace.tail) await workspace.tail
  await new Promise(resolve => setTimeout(resolve, ms))
  if (workspace && workspace.tail) await workspace.tail
}

function buildOwnedFixture() {
  const archLayer = {
    layerId: 'custom:arch-owned',
    displayName: '建筑观察旧库',
    templateKey: 'blank',
    templateVersion: 1,
    definitionRevision: 1,
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point', required: false },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', required: false },
      { key: 'legacy_note', label: { 'zh-Hans': '旧版私记' }, type: 'text', required: false },
      { key: 'score_tag', label: { 'zh-Hans': '口碑备注' }, type: 'text', required: false },
    ],
    views: [
      { id: 'map', geometryField: 'f_point', default: true },
      { id: 'table', columns: ['f_title', 'legacy_note', 'score_tag', 'f_status', 'f_point', 'f_note'] },
    ],
    panels: [
      { id: 'place', titleField: 'f_title', fieldKeys: ['legacy_note', 'score_tag'] },
    ],
  }

  const peerLayer = {
    layerId: 'custom:travel-peer',
    displayName: '城市漫游对照片',
    templateKey: 'travel',
    templateVersion: 1,
    definitionRevision: 1,
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '地点' }, type: 'text', required: true },
      { key: 'route', label: { 'zh-Hans': '路线' }, type: 'text', required: false },
      { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false },
      { key: 'f_point', label: { 'zh-Hans': '坐标' }, type: 'point', required: false },
      { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', required: false },
    ],
    views: [
      { id: 'map', geometryField: 'f_point', default: true },
      { id: 'table', columns: ['f_title', 'route', 'f_status', 'f_point', 'f_note'] },
    ],
    panels: [
      { id: 'place', titleField: 'f_title', fieldKeys: ['route'] },
    ],
  }

  const entries = [
    {
      entryId: 'arch-e1',
      layerId: 'custom:arch-owned',
      values: {
        f_title: '北岸旧仓美术馆',
        f_status: 'visited',
        f_note: '原版建筑手记',
        legacy_note: '屋架钢桁架原貌',
        score_tag: '强烈推荐',
        _blocks: [
          { id: 'blk_src_callout', blockId: 'blk_src_callout', type: 'callout', text: '清晨七点侧光最佳' },
          { id: 'blk_src_check', blockId: 'blk_src_check', type: 'checklist', text: '核对西侧楼梯开放时间', checked: true },
          { id: 'blk_src_field', blockId: 'blk_src_field', type: 'field_block', fieldKey: 'legacy_note' },
        ],
        _repeatable: [
          { recordId: 'rrec_old_1', date: '2026-03-10', title: '初访记录', metric: '5分', note: '保留不丢失' },
        ],
      },
    },
    {
      entryId: 'arch-e2',
      layerId: 'custom:arch-owned',
      values: {
        f_title: '河湾混凝土图书馆',
        f_status: 'queued',
        f_note: '二号建筑记录',
        legacy_note: '清水混凝土立面',
        score_tag: '待二刷',
        _blocks: [
          { id: 'blk_e2_existing', blockId: 'blk_e2_existing', type: 'paragraph', text: '目标原有段落块' },
        ],
      },
    },
    {
      entryId: 'travel-t1',
      layerId: 'custom:travel-peer',
      values: {
        f_title: '街角烘豆馆',
        f_status: 'visited',
        f_note: '跨层对照记录',
        route: '老城步行线',
        _blocks: [
          { id: 'blk_t1_existing', blockId: 'blk_t1_existing', type: 'quote', text: '跨层原有引用块' },
        ],
      },
    },
  ]

  return { archLayer, peerLayer, entries }
}

test('Template management UI previews layer upgrade scope & count, cancels with zero writes, confirms preserving old fields/blocks without cross-layer cascade, and persists across reopen', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()

  const host1 = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host1
  const { archLayer, peerLayer, entries } = buildOwnedFixture()

  await workspace.save([archLayer, peerLayer], entries)
  app.applyWorkspace()
  app.setActiveLayer(archLayer.layerId)

  // Open existing Template Center modal on the Layer Templates tab
  document.getElementById('rail-btn-new-layer').click()
  const tcModal = document.getElementById('modal-template-center')
  assert.equal(tcModal.classList.contains('open'), true)
  assert.equal(document.getElementById('tc-upgrade-preview').hidden, true, 'upgrade preview must stay hidden on initial open')
  assert.equal(document.getElementById('tc-upgrade-error').hidden, true, 'upgrade error banner must stay hidden on initial open')

  const targetSelect = document.getElementById('tc-upgrade-target-layer')
  assert.equal(targetSelect.value, archLayer.layerId)

  // Trigger upgrade preview using built-in "architecture" template from template management card
  const upgradeArchBtn = document.querySelector('#tc-grid [data-tc-upgrade-layer="architecture"]')
  assert.ok(upgradeArchBtn, 'layer template card must render an upgrade-target-layer button')
  upgradeArchBtn.click()

  const previewBox = document.getElementById('tc-upgrade-preview')
  assert.equal(previewBox.hidden, false, 'upgrade impact preview must be visible before commit')
  const cancelUpgradeBtn = document.getElementById('btn-tc-upgrade-cancel')
  const confirmUpgradeBtn = document.getElementById('btn-tc-upgrade-confirm')
  assert.equal(document.activeElement, cancelUpgradeBtn, 'opening preview moves keyboard focus to safe cancel control')
  assert.equal(confirmUpgradeBtn.disabled, false, 'confirm button must be enabled and keyboard reachable')
  confirmUpgradeBtn.focus()
  assert.equal(document.activeElement, confirmUpgradeBtn, 'confirm button must accept keyboard focus')
  const scopeText = document.getElementById('tc-upgrade-scope').textContent
  const detailsText = document.getElementById('tc-upgrade-details').textContent
  const versionText = document.getElementById('tc-upgrade-version-pill').textContent

  assert.match(scopeText, /建筑观察旧库/, 'preview must name the exact target layer')
  assert.match(scopeText, /2\s*条记录/, 'preview must report exact affected record count (2)')
  assert.match(scopeText, /其他\s*2\s*个图层不联动|其他\s*1\s*个图层不联动/, 'preview must explicitly state unaffected other layers')
  assert.equal(versionText, 'v1 → v2')
  assert.match(detailsText, /建筑师/, 'preview must list newly added template fields')
  assert.match(detailsText, /旧版私记/, 'preview must list preserved old fields')
  assert.match(detailsText, /4\s*个现有内容块/, 'preview must report preserved content block count (3 on e1 + 1 on e2 = 4)')

  // Explicit Cancel: zero IndexedDB writes, zero memory mutation
  const layerPutsBeforeCancel = idbBacking.counts.putsByStore.get('layers') || 0
  const entryPutsBeforeCancel = idbBacking.counts.putsByStore.get('entries') || 0
  document.getElementById('btn-tc-upgrade-cancel').click()
  await waitForUiIdle(workspace)

  assert.equal(previewBox.hidden, true, 'cancel must dismiss preview panel')
  assert.equal(document.getElementById('tc-upgrade-scope').textContent, '', 'cancel must clear stale preview text')
  assert.equal(document.getElementById('tc-upgrade-error').hidden, true, 'cancel must keep error banner hidden')
  assert.equal(document.activeElement, targetSelect, 'cancel returns keyboard focus inside template center')
  assert.equal(idbBacking.counts.putsByStore.get('layers') || 0, layerPutsBeforeCancel, 'cancel must not write layers')
  assert.equal(idbBacking.counts.putsByStore.get('entries') || 0, entryPutsBeforeCancel, 'cancel must not write entries')
  assert.equal(app.getActiveLayer().templateVersion, 1)
  assert.equal(app.getActiveLayer().definitionRevision, 1)
  assert.equal(app.getActiveLayer().fields.some(f => f.key === 'designer'), false)

  // Verify after simulated restart that cancel wrote nothing to local storage
  const hostAfterCancel = await bootMapHost({ idbBacking, localStorageBacking })
  const reopenedArchAfterCancel = hostAfterCancel.app.getLayers().find(l => l.layerId === archLayer.layerId)
  assert.equal(reopenedArchAfterCancel.templateVersion, 1)
  assert.equal(reopenedArchAfterCancel.definitionRevision, 1)
  assert.equal(reopenedArchAfterCancel.fields.some(f => f.key === 'designer'), false)

  // Now preview a custom template upgrade with new fields AND a conflicting field type (score_tag: integer vs existing text)
  const doc2 = hostAfterCancel.document
  const app2 = hostAfterCancel.app
  const ws2 = hostAfterCancel.workspace
  app2.setActiveLayer(archLayer.layerId)
  app2.openTemplateCenter('layer')

  const customUpgradeSpec = {
    templateKey: 'architecture_v2',
    templateVersion: 2,
    name: '建筑观察增强模板',
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '建筑名' }, type: 'text', required: true },
      { key: 'architect_era', label: { 'zh-Hans': '建筑年代流派' }, type: 'text', required: false },
      { key: 'facade_material', label: { 'zh-Hans': '立面材料' }, type: 'text', required: false },
      { key: 'score_tag', label: { 'zh-Hans': '评分整数' }, type: 'integer', required: false },
    ],
  }
  const prevRes = app2.previewLayerTemplateUpgrade({
    layerId: archLayer.layerId,
    nextTemplate: customUpgradeSpec,
  })
  assert.equal(prevRes.ok, true)
  assert.equal(prevRes.affectedEntryCount, 2)
  assert.equal(prevRes.totalPreservedBlocks, 4)
  assert.deepEqual(prevRes.addedFields, ['architect_era', 'facade_material'])
  assert.deepEqual(prevRes.conflicts, [{ fieldKey: 'score_tag', currentType: 'text', incomingType: 'integer' }])
  assert.ok(prevRes.preservedInstanceFields.includes('legacy_note'))
  assert.equal(doc2.getElementById('tc-upgrade-preview').hidden, false)
  assert.match(doc2.getElementById('tc-upgrade-details').textContent, /类型冲突/)

  const layerCountBeforeConfirm = app2.getLayers().length
  const peerBefore = JSON.parse(JSON.stringify(app2.getLayers().find(l => l.layerId === peerLayer.layerId)))

  // Click Confirm button in Template Center UI
  doc2.getElementById('btn-tc-upgrade-confirm').click()
  await waitForUiIdle(ws2)

  assert.equal(doc2.getElementById('tc-upgrade-preview').hidden, true)
  assert.equal(app2.getLayers().length, layerCountBeforeConfirm, 'layer template upgrade must not add extra layers')

  const upgradedArch = app2.getLayers().find(l => l.layerId === archLayer.layerId)
  assert.equal(upgradedArch.templateVersion, 2)
  assert.equal(upgradedArch.definitionRevision, 2)
  assert.equal(upgradedArch.fields.some(f => f.key === 'architect_era'), true)
  assert.equal(upgradedArch.fields.some(f => f.key === 'facade_material'), true)
  assert.equal(upgradedArch.fields.some(f => f.key === 'legacy_note'), true, 'old custom field must be preserved')
  assert.equal(upgradedArch.fields.find(f => f.key === 'score_tag').type, 'text', 'conflicting field type must NOT be overwritten')
  assert.ok(upgradedArch.panels.find(p => p.id === 'place').fieldKeys.includes('architect_era'))
  assert.ok(upgradedArch.views.find(v => v.id === 'table').columns.includes('facade_material'))

  // Existing entries keep all old field values, content blocks, and repeatable records
  const archRecs = app2.getLayerRecords(archLayer.layerId)
  const e1 = archRecs.find(r => r.entryId === 'arch-e1')
  const e2 = archRecs.find(r => r.entryId === 'arch-e2')
  assert.equal(e1.values.legacy_note, '屋架钢桁架原貌')
  assert.equal(e1.values.score_tag, '强烈推荐')
  assert.equal(e1.values._blocks.length, 3)
  assert.equal(e1.values._repeatable.length, 1)
  assert.equal(e2.values.legacy_note, '清水混凝土立面')
  assert.equal(e2.values._blocks.length, 1)

  // Cross-layer isolation: peer layer is completely untouched
  const peerAfter = app2.getLayers().find(l => l.layerId === peerLayer.layerId)
  assert.deepEqual(peerAfter.fields, peerBefore.fields)
  assert.equal(peerAfter.templateVersion, peerBefore.templateVersion)
  assert.equal(peerAfter.definitionRevision, peerBefore.definitionRevision)
  const peerRec = app2.getLayerRecords(peerLayer.layerId).find(r => r.entryId === 'travel-t1')
  assert.equal(peerRec.values.route, '老城步行线')
  assert.equal(peerRec.values._blocks.length, 1)

  // Reopen from persisted IndexedDB and verify all upgraded schema + old data survive restart
  const hostReopen = await bootMapHost({ idbBacking, localStorageBacking })
  const persistedArch = hostReopen.app.getLayers().find(l => l.layerId === archLayer.layerId)
  const persistedPeer = hostReopen.app.getLayers().find(l => l.layerId === peerLayer.layerId)
  assert.equal(persistedArch.templateVersion, 2)
  assert.equal(persistedArch.definitionRevision, 2)
  assert.equal(persistedArch.fields.some(f => f.key === 'architect_era'), true)
  assert.equal(persistedArch.fields.some(f => f.key === 'facade_material'), true)
  assert.equal(persistedArch.fields.find(f => f.key === 'score_tag').type, 'text')
  assert.equal(persistedArch.fields.some(f => f.key === 'legacy_note'), true)

  const persistedE1 = hostReopen.app.getLayerRecords(archLayer.layerId).find(r => r.entryId === 'arch-e1')
  assert.equal(persistedE1.values.legacy_note, '屋架钢桁架原貌')
  assert.equal(persistedE1.values._blocks.length, 3)
  assert.equal(persistedE1.values._repeatable.length, 1)

  assert.equal(persistedPeer.templateVersion, 1)
  assert.equal(persistedPeer.definitionRevision, 1)
  assert.equal(persistedPeer.fields.some(f => f.key === 'architect_era'), false)

  // Save upgraded Layer A as a custom template via UI, then switch #tc-upgrade-target-layer to Layer B and upgrade via [data-tc-upgrade-custom]
  const doc3 = hostReopen.document
  const app3 = hostReopen.app
  const ws3 = hostReopen.workspace
  app3.setActiveLayer(archLayer.layerId)
  app3.openTemplateCenter('layer')
  doc3.getElementById('btn-tc-save-current-layer').click()
  const savedTpls = app3.listCustomLayerTemplates()
  assert.ok(savedTpls.length >= 1, 'custom layer template must be saved')
  const savedTplId = savedTpls[0].id

  const targetSel3 = doc3.getElementById('tc-upgrade-target-layer')
  targetSel3.value = peerLayer.layerId
  targetSel3.dispatchEvent({ type: 'change', bubbles: true })
  const customUpgradeBtn = doc3.querySelector(`#tc-grid [data-tc-upgrade-custom="${savedTplId}"]`)
  assert.ok(customUpgradeBtn, 'saved custom layer template card must expose an upgrade button')
  customUpgradeBtn.click()
  assert.equal(doc3.getElementById('tc-upgrade-preview').hidden, false)
  assert.match(doc3.getElementById('tc-upgrade-scope').textContent, /城市漫游对照片/)
  assert.match(doc3.getElementById('tc-upgrade-scope').textContent, /1\s*条记录/)

  doc3.getElementById('btn-tc-upgrade-confirm').click()
  await waitForUiIdle(ws3)

  const reopenedAfterCustom = await bootMapHost({ idbBacking, localStorageBacking })
  const rePeer2 = reopenedAfterCustom.app.getLayers().find(l => l.layerId === peerLayer.layerId)
  assert.equal(rePeer2.fields.some(f => f.key === 'architect_era'), true)
  assert.equal(rePeer2.fields.some(f => f.key === 'route'), true, 'peer layer original field preserved')
  const rePeerRecs = reopenedAfterCustom.app.getLayerRecords(peerLayer.layerId)
  assert.equal(rePeerRecs.length, 1, 'upgrading from saved custom template must not copy private entries')
  assert.equal(rePeerRecs[0].values._blocks[0].text, '跨层原有引用块')
})

test('Copy single content block UI supports same-layer and cross-layer owned targets, stays independent after copy, uses 0 extra layers, and persists across reopen', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()

  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host
  const { archLayer, peerLayer, entries } = buildOwnedFixture()

  await workspace.save([archLayer, peerLayer], entries)
  app.applyWorkspace()
  app.setActiveLayer(archLayer.layerId)
  const initialLayerCount = app.getLayers().length

  // Open Full Place Page -> Blocks tab for arch-e1
  assert.equal(app.openPlaceFullPage('arch-e1', 'blocks'), true)
  const copyCalloutBtn = document.querySelector('#place-blocks-list [data-copy-block="blk_src_callout"]')
  assert.ok(copyCalloutBtn, 'each content block must expose a copy-block button')

  // 1) Same-layer copy via modal UI: arch-e1 (blk_src_callout) -> arch-e2
  copyCalloutBtn.click()
  const copyModal = document.getElementById('modal-copy-block')
  assert.equal(copyModal.classList.contains('open'), true)
  assert.match(document.getElementById('copy-block-source-info').textContent, /清晨七点侧光最佳/)

  const targetLayerSel = document.getElementById('copy-block-target-layer')
  const targetEntrySel = document.getElementById('copy-block-target-entry')
  assert.equal(targetLayerSel.value, archLayer.layerId)
  assert.equal(targetEntrySel.value, 'arch-e2', 'target entry defaults to another owned record in the layer')

  document.getElementById('btn-copy-block-confirm').click()
  await waitForUiIdle(workspace)

  assert.equal(copyModal.classList.contains('open'), false)
  assert.equal(app.getLayers().length, initialLayerCount, 'copying a block must occupy 0 extra layers')

  const e2BlocksAfterCopy = app.getLayerRecords(archLayer.layerId).find(r => r.entryId === 'arch-e2').values._blocks
  assert.equal(e2BlocksAfterCopy.length, 2)
  assert.equal(e2BlocksAfterCopy[0].id, 'blk_e2_existing', 'target existing block must be preserved')
  assert.equal(e2BlocksAfterCopy[1].type, 'callout')
  assert.equal(e2BlocksAfterCopy[1].text, '清晨七点侧光最佳')
  assert.notEqual(e2BlocksAfterCopy[1].id, 'blk_src_callout', 'copied block must receive a distinct id')
  const copiedCalloutId = e2BlocksAfterCopy[1].id

  // 2) Cross-layer owned copy via modal UI: arch-e1 (blk_src_check) -> custom:travel-peer / travel-t1
  const copyCheckBtn = document.querySelector('#place-blocks-list [data-copy-block="blk_src_check"]')
  assert.ok(copyCheckBtn)
  copyCheckBtn.click()
  assert.equal(copyModal.classList.contains('open'), true)
  targetLayerSel.value = peerLayer.layerId
  targetLayerSel.dispatchEvent({ type: 'change', bubbles: true })
  assert.equal(targetEntrySel.value, 'travel-t1')

  document.getElementById('btn-copy-block-confirm').click()
  await waitForUiIdle(workspace)
  assert.equal(app.getLayers().length, initialLayerCount, 'cross-layer block copy must occupy 0 extra layers')

  // 3) Copy a field_block bound to arch-only field ("legacy_note") into peer layer -> binding preserved safely
  const fieldCopyRes = await app.copyContentBlockToEntry({
    fromLayerId: archLayer.layerId,
    fromEntryId: 'arch-e1',
    blockId: 'blk_src_field',
    toLayerId: peerLayer.layerId,
    toEntryId: 'travel-t1',
  })
  assert.equal(fieldCopyRes.ok, true)
  assert.equal(fieldCopyRes.consumesLayerSlot, false)
  assert.equal(app.getLayers().length, initialLayerCount)

  // Independence check: edit & delete source blocks on arch-e1, edit copied block on arch-e2
  const srcInput = document.querySelector('#place-blocks-list [data-doc-block-id="blk_src_callout"] textarea')
  assert.ok(srcInput)
  srcInput.value = '来源块已被修改'
  srcInput.dispatchEvent({ type: 'change', bubbles: true })
  await waitForUiIdle(workspace)

  const e2AfterSrcEdit = app.getLayerRecords(archLayer.layerId).find(r => r.entryId === 'arch-e2')
  assert.equal(e2AfterSrcEdit.values._blocks.find(b => b.id === copiedCalloutId).text, '清晨七点侧光最佳', 'editing source must NOT mutate copied block')

  // Delete source block on arch-e1 -> copied block on arch-e2 stays intact
  const srcDelBtn = document.querySelector('#place-blocks-list [data-doc-block-id="blk_src_callout"] .doc-mini-btn.danger')
  assert.ok(srcDelBtn)
  srcDelBtn.click()
  await waitForUiIdle(workspace)

  // Edit copied block on arch-e2 -> does not resurrect or mutate source
  app.openPlaceFullPage('arch-e2', 'blocks')
  const dstInput = document.querySelector(`#place-blocks-list [data-doc-block-id="${copiedCalloutId}"] textarea`)
  assert.ok(dstInput)
  dstInput.value = '目标副本独立修改'
  dstInput.dispatchEvent({ type: 'change', bubbles: true })
  await waitForUiIdle(workspace)

  // Open travel-t1 blocks page to verify unmapped field_block preserves fieldKey without hijacking f_note
  app.setActiveLayer(peerLayer.layerId)
  app.openPlaceFullPage('travel-t1', 'blocks')
  const unmappedNotice = document.querySelector('#place-blocks-list .field-missing-note')
  assert.ok(unmappedNotice, 'cross-layer copied field_block with unmapped fieldKey must show safe notice')
  assert.match(unmappedNotice.textContent, /legacy_note/)

  // Reopen from persisted IndexedDB and verify all independent copies + edits + unchanged layer count
  const reopened = await bootMapHost({ idbBacking, localStorageBacking })
  assert.equal(reopened.app.getLayers().length, initialLayerCount)

  const reE1 = reopened.app.getLayerRecords(archLayer.layerId).find(r => r.entryId === 'arch-e1')
  const reE2 = reopened.app.getLayerRecords(archLayer.layerId).find(r => r.entryId === 'arch-e2')
  const reT1 = reopened.app.getLayerRecords(peerLayer.layerId).find(r => r.entryId === 'travel-t1')

  assert.equal(reE1.values._blocks.some(b => b.id === 'blk_src_callout'), false, 'deleted source block stays deleted after reopen')
  assert.equal(reE1.values._blocks.find(b => b.id === 'blk_src_check').text, '核对西侧楼梯开放时间')
  assert.equal(reE2.values._blocks.length, 2)
  assert.equal(reE2.values._blocks[0].text, '目标原有段落块')
  assert.equal(reE2.values._blocks.find(b => b.id === copiedCalloutId).text, '目标副本独立修改')
  assert.equal(reT1.values._blocks.length, 3)
  assert.equal(reT1.values._blocks[0].text, '跨层原有引用块')
  assert.equal(reT1.values._blocks[1].type, 'checklist')
  assert.equal(reT1.values._blocks[1].text, '核对西侧楼梯开放时间')
  assert.notEqual(reT1.values._blocks[1].id, 'blk_src_check')
  assert.equal(reT1.values._blocks[2].type, 'field_block')
  assert.equal(reT1.values._blocks[2].fieldKey, 'legacy_note')
})

test('Rejects unauthorized, non-owned, explicit-invalid-owner, read-only, co-editor, restricted-field, account-switch, and failed-write attempts while preserving old data', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host

  const ownedLayer = {
    layerId: 'custom:mine',
    displayName: '我的图层',
    templateKey: 'blank',
    templateVersion: 1,
    fields: [
      { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
      { key: 'secret_note', label: { 'zh-Hans': '私密字段' }, type: 'text', required: false },
    ],
  }
  const foreignLayer = {
    layerId: 'custom:bob-layer',
    displayName: '他人的图层',
    ownerId: 'bob',
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const nullOwnerLayer = {
    layerId: 'custom:null-owner',
    displayName: '缺失所有者层',
    ownerId: null,
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const readOnlyLayer = {
    layerId: 'custom:readonly',
    displayName: '只读图层',
    readOnly: true,
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const coEditorLayer = {
    layerId: 'custom:coeditor',
    displayName: '共创图层',
    role: 'co_editor',
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const sharedNoOwnerLayer = {
    layerId: 'shared:community-pack',
    displayName: '外部共享层',
    shared: true,
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }

  const seededEntries = [
    {
      entryId: 'mine-1',
      layerId: 'custom:mine',
      values: {
        f_title: '我的记录一',
        secret_note: '受限值',
        _blocks: [
          { id: 'blk_mine_1', blockId: 'blk_mine_1', type: 'paragraph', text: '本人自有块' },
          { id: 'blk_mine_secret_fb', blockId: 'blk_mine_secret_fb', type: 'field_block', fieldKey: 'secret_note' },
        ],
      },
    },
    {
      entryId: 'mine-2',
      layerId: 'custom:mine',
      values: {
        f_title: '我的记录二',
        _blocks: [{ id: 'blk_mine_2_old', blockId: 'blk_mine_2_old', type: 'paragraph', text: '目标旧块不可被破坏' }],
      },
    },
    {
      entryId: 'mine-foreign-entry',
      layerId: 'custom:mine',
      values: {
        f_title: '混入的他人条目',
        _ownerId: 'bob',
        _blocks: [{ id: 'blk_foreign_in_mine', blockId: 'blk_foreign_in_mine', type: 'paragraph', text: '他人条目块' }],
      },
    },
    {
      entryId: 'mine-invalid-owner-entry',
      layerId: 'custom:mine',
      values: {
        f_title: '空所有者条目',
        _ownerId: '   ',
        _blocks: [{ id: 'blk_invalid_owner', blockId: 'blk_invalid_owner', type: 'paragraph', text: '无效所有者块' }],
      },
    },
    {
      entryId: 'bob-1',
      layerId: 'custom:bob-layer',
      values: {
        f_title: '他人的记录',
        _blocks: [{ id: 'blk_bob_1', blockId: 'blk_bob_1', type: 'paragraph', text: '他人块内容' }],
      },
    },
    {
      entryId: 'null-1',
      layerId: 'custom:null-owner',
      values: {
        f_title: '空所有者记录',
        _blocks: [{ id: 'blk_null_1', blockId: 'blk_null_1', type: 'paragraph', text: '空所有者块' }],
      },
    },
    {
      entryId: 'ro-1',
      layerId: 'custom:readonly',
      values: {
        f_title: '只读记录',
        _blocks: [{ id: 'blk_ro_1', blockId: 'blk_ro_1', type: 'paragraph', text: '只读块' }],
      },
    },
    {
      entryId: 'co-1',
      layerId: 'custom:coeditor',
      values: {
        f_title: '共创记录',
        _blocks: [{ id: 'blk_co_1', blockId: 'blk_co_1', type: 'paragraph', text: '共创块' }],
      },
    },
    {
      entryId: 'sh-1',
      layerId: 'shared:community-pack',
      values: {
        f_title: '共享记录',
        _blocks: [{ id: 'blk_sh_1', blockId: 'blk_sh_1', type: 'paragraph', text: '共享块' }],
      },
    },
  ]

  await workspace.save(
    [ownedLayer, foreignLayer, nullOwnerLayer, readOnlyLayer, coEditorLayer, sharedNoOwnerLayer],
    seededEntries,
  )
  app.applyWorkspace()
  app.setActiveLayer('custom:mine')

  const putsSnapshot = () => ({
    layers: idbBacking.counts.putsByStore.get('layers') || 0,
    entries: idbBacking.counts.putsByStore.get('entries') || 0,
  })
  const beforeRejects = putsSnapshot()

  // 1) Block copy rejections: foreign source, foreign target, explicit null/blank owner, readonly, co_editor, shared, foreign entry
  const rejectedCopyCases = [
    { name: 'foreign source -> owned target', req: { fromLayerId: 'custom:bob-layer', fromEntryId: 'bob-1', blockId: 'blk_bob_1', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'owned source -> foreign target', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:bob-layer', toEntryId: 'bob-1' } },
    { name: 'null owner layer source', req: { fromLayerId: 'custom:null-owner', fromEntryId: 'null-1', blockId: 'blk_null_1', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'null owner layer target', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:null-owner', toEntryId: 'null-1' } },
    { name: 'readonly layer source', req: { fromLayerId: 'custom:readonly', fromEntryId: 'ro-1', blockId: 'blk_ro_1', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'readonly layer target', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:readonly', toEntryId: 'ro-1' } },
    { name: 'co_editor layer source', req: { fromLayerId: 'custom:coeditor', fromEntryId: 'co-1', blockId: 'blk_co_1', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'co_editor layer target', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:coeditor', toEntryId: 'co-1' } },
    { name: 'shared external layer source', req: { fromLayerId: 'shared:community-pack', fromEntryId: 'sh-1', blockId: 'blk_sh_1', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'foreign entry inside owned layer', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-foreign-entry', blockId: 'blk_foreign_in_mine', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'owned source -> foreign entry inside owned layer', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:mine', toEntryId: 'mine-foreign-entry' } },
    { name: 'blank explicit owner entry (no fallback)', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-invalid-owner-entry', blockId: 'blk_invalid_owner', toLayerId: 'custom:mine', toEntryId: 'mine-2' } },
    { name: 'explicit actor mismatch', req: { fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1', toLayerId: 'custom:mine', toEntryId: 'mine-2', actorId: 'intruder' } },
    { name: 'impersonating foreign owner via actorId param', req: { fromLayerId: 'custom:bob-layer', fromEntryId: 'bob-1', blockId: 'blk_bob_1', toLayerId: 'custom:bob-layer', toEntryId: 'bob-1', actorId: 'bob' } },
  ]

  for (const tc of rejectedCopyCases) {
    const res = await app.copyContentBlockToEntry(tc.req)
    assert.equal(res.ok, false, `must reject: ${tc.name}`)
    assert.equal(res.errorCode, 'STARMAP_COPY_BLOCK_FORBIDDEN', `expected forbidden code for ${tc.name}`)
  }

  // Opening copy modal on non-owned source shows error and disables confirm
  app.openCopyBlockModal('custom:bob-layer', 'bob-1', 'blk_bob_1')
  assert.equal(document.getElementById('copy-block-error').hidden, false)
  assert.equal(document.getElementById('btn-copy-block-confirm').disabled, true)
  document.getElementById('btn-copy-block-cancel').click()

  // 2) Template upgrade rejections on non-owned, null-owner, readonly, co_editor, shared layers (including actorId spoofing)
  for (const badLayerId of ['custom:bob-layer', 'custom:null-owner', 'custom:readonly', 'custom:coeditor', 'shared:community-pack']) {
    const p = app.previewLayerTemplateUpgrade({ layerId: badLayerId, templateKey: 'architecture' })
    assert.equal(p.ok, false, `template upgrade preview must reject ${badLayerId}`)
    assert.equal(p.errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
    const a = await app.applyLayerTemplateUpgrade({ layerId: badLayerId, templateKey: 'architecture', confirmed: true })
    assert.equal(a.ok, false, `template upgrade apply must reject ${badLayerId}`)
  }
  const spoofPreview = app.previewLayerTemplateUpgrade({ layerId: 'custom:bob-layer', templateKey: 'architecture', actorId: 'bob' })
  assert.equal(spoofPreview.ok, false, 'actorId parameter must NEVER override activeProfileScope on preview')
  assert.equal(spoofPreview.errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
  const spoofApply = await app.applyLayerTemplateUpgrade({ layerId: 'custom:bob-layer', templateKey: 'architecture', confirmed: true, actorId: 'bob' })
  assert.equal(spoofApply.ok, false, 'actorId parameter must NEVER override activeProfileScope on apply')
  assert.equal(spoofApply.errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')

  // 3) Restricted readableFields on source layer blocks copying unreadable blocks / field_block
  app.setReadableFields('custom:mine', ['f_title'])
  const blockedTextCopy = await app.copyContentBlockToEntry({
    fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1',
    toLayerId: 'custom:mine', toEntryId: 'mine-2',
  })
  assert.equal(blockedTextCopy.ok, false)
  assert.equal(blockedTextCopy.errorCode, 'STARMAP_UNAUTHORIZED_BLOCK_ACCESS')

  app.setReadableFields('custom:mine', ['f_title', '_blocks'])
  const blockedFieldBlockCopy = await app.copyContentBlockToEntry({
    fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_secret_fb',
    toLayerId: 'custom:mine', toEntryId: 'mine-2',
  })
  assert.equal(blockedFieldBlockCopy.ok, false)
  assert.equal(blockedFieldBlockCopy.errorCode, 'STARMAP_UNAUTHORIZED_BLOCK_ACCESS')
  app.setReadableFields('custom:mine', null)

  // 4) Mid-preview revocation cleans up stale preview/copy DOM and blocks confirm safely with zero writes
  app.openTemplateCenter('layer')
  const armedPrev = app.previewLayerTemplateUpgrade({ layerId: 'custom:mine', templateKey: 'architecture' })
  assert.equal(armedPrev.ok, true)
  app.openCopyBlockModal('custom:mine', 'mine-1', 'blk_mine_1')
  assert.equal(document.getElementById('modal-copy-block').classList.contains('open'), true)
  app.revokeLayerAccess('custom:mine')
  assert.equal(document.getElementById('modal-template-center').classList.contains('open'), false, 'revocation must close template center')
  assert.equal(document.getElementById('tc-upgrade-preview').hidden, true, 'revocation must hide upgrade preview')
  assert.equal(document.getElementById('tc-upgrade-scope').textContent, '', 'revocation must clear preview text')
  assert.equal(document.getElementById('modal-copy-block').classList.contains('open'), false, 'revocation must close copy-block modal')
  assert.equal(document.getElementById('copy-block-source-info').textContent, '', 'revocation must clear copied block snippet')

  const revokedConfirm = await app.confirmLayerTemplateUpgrade()
  assert.equal(revokedConfirm.ok, false)
  assert.equal(revokedConfirm.errorCode, 'STARMAP_CONTEXT_CHANGED')

  const revokedCopy = await app.copyContentBlockToEntry({
    fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1',
    toLayerId: 'custom:mine', toEntryId: 'mine-2',
  })
  assert.equal(revokedCopy.ok, false)
  assert.equal(revokedCopy.errorCode, 'STARMAP_UNAUTHORIZED_LAYER_ACCESS')

  // Restore authorization for remaining checks
  app.setAuthorizedLayers(null)

  // 4b) Mid-modal canonical ownership/readOnly flip (between opening modal and clicking Confirm) must be rejected at save time
  app.openCopyBlockModal('custom:mine', 'mine-1', 'blk_mine_1')
  assert.equal(document.getElementById('btn-copy-block-confirm').disabled, false)
  const canonicalEntryMine2 = workspace.rows.entries.get('mine-2')
  canonicalEntryMine2.values._ownerId = 'bob'
  document.getElementById('btn-copy-block-confirm').click()
  await waitForUiIdle(workspace)
  assert.equal(document.getElementById('copy-block-error').hidden, false, 'mid-modal canonical owner flip must reject copy')
  delete canonicalEntryMine2.values._ownerId
  document.getElementById('btn-copy-block-cancel').click()

  app.openTemplateCenter('layer')
  assert.equal(app.previewLayerTemplateUpgrade({ layerId: 'custom:mine', templateKey: 'architecture' }).ok, true)
  const canonicalLayerMine = workspace.rows.layers.get('custom:mine')
  canonicalLayerMine.readOnly = true
  const flippedConfirm = await app.confirmLayerTemplateUpgrade()
  assert.equal(flippedConfirm.ok, false)
  assert.equal(flippedConfirm.errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
  delete canonicalLayerMine.readOnly
  app.cancelLayerTemplateUpgrade()

  // Verify zero writes happened across all rejection cases & all old data preserved
  assert.deepEqual(putsSnapshot(), beforeRejects, 'no rejection path may write to IndexedDB')
  assert.deepEqual(
    app.getLayerRecords('custom:mine').find(r => r.entryId === 'mine-2').values._blocks.map(b => b.id),
    ['blk_mine_2_old'],
  )
  assert.deepEqual(
    app.getLayerRecords('custom:bob-layer').find(r => r.entryId === 'bob-1').values._blocks.map(b => b.id),
    ['blk_bob_1'],
  )

  // 5) Write-fault injection: failed persistence must NOT corrupt in-memory state or persisted DB
  idbBacking.hooks.beforePut = ({ storeName }) => {
    if (storeName === 'layers' || storeName === 'entries') {
      throw new Error('SIMULATED_DISK_FULL')
    }
  }
  const failedUp = await app.applyLayerTemplateUpgrade({
    layerId: 'custom:mine',
    templateKey: 'architecture',
    confirmed: true,
  })
  assert.equal(failedUp.ok, false)
  assert.equal(failedUp.errorCode, 'STARMAP_PERSIST_FAILED')
  assert.equal(app.getLayers().find(l => l.layerId === 'custom:mine').templateVersion, 1, 'failed upgrade must not mutate memory')

  const failedCopy = await app.copyContentBlockToEntry({
    fromLayerId: 'custom:mine', fromEntryId: 'mine-1', blockId: 'blk_mine_1',
    toLayerId: 'custom:mine', toEntryId: 'mine-2',
  })
  assert.equal(failedCopy.ok, false)
  assert.equal(failedCopy.errorCode, 'STARMAP_PERSIST_FAILED')
  assert.equal(
    app.getLayerRecords('custom:mine').find(r => r.entryId === 'mine-2').values._blocks.length,
    1,
    'failed block copy must not mutate target blocks in memory',
  )
  idbBacking.hooks.beforePut = null

  // 6) Account switch mid-dialog cleans up DOM and cancels stale pending upgrade / copy modal without cross-account write
  app.openTemplateCenter('layer')
  assert.equal(app.previewLayerTemplateUpgrade({ layerId: 'custom:mine', templateKey: 'cinema' }).ok, true)
  app.openCopyBlockModal('custom:mine', 'mine-1', 'blk_mine_1')
  await app.switchAccount('account-b')

  assert.equal(document.getElementById('modal-template-center').classList.contains('open'), false)
  assert.equal(document.getElementById('tc-upgrade-preview').hidden, true)
  assert.equal(document.getElementById('modal-copy-block').classList.contains('open'), false)
  assert.equal(document.getElementById('copy-block-source-info').textContent, '')

  const staleUpgradeConfirm = await app.confirmLayerTemplateUpgrade()
  assert.equal(staleUpgradeConfirm.ok, false)
  assert.equal(staleUpgradeConfirm.errorCode, 'STARMAP_CONTEXT_CHANGED')

  const putsBeforeStaleCopyClick = idbBacking.counts.putsByStore.get('entries') || 0
  document.getElementById('btn-copy-block-confirm').click()
  await waitForUiIdle(await app.getWorkspace())
  assert.equal(idbBacking.counts.putsByStore.get('entries') || 0, putsBeforeStaleCopyClick, 'stale copy confirm after account switch must not write')

  // Verify CSS hides [hidden] preview & error banners even when author flex styles exist, and provides keyboard focus rings
  const cssText = readFileSync(UI_CSS_PATH, 'utf8')
  assert.match(cssText, /\.tc-upgrade-preview\[hidden\]\s*\{\s*display:\s*none;/, 'CSS must hide .tc-upgrade-preview[hidden]')
  assert.match(cssText, /\.checkin-error-banner\[hidden\]\s*\{\s*display:\s*none;/, 'CSS must hide .checkin-error-banner[hidden]')
  assert.match(cssText, /#modal-template-center\s*:focus-visible/, 'template center controls must define focus-visible outline')
  assert.match(cssText, /#modal-copy-block\s*:focus-visible/, 'copy-block modal controls must define focus-visible outline')

  // Reopen local profile and confirm old data survived every rejection & fault cleanly
  const reopenedLocal = await bootMapHost({ idbBacking, localStorageBacking })
  const reMineLayer = reopenedLocal.app.getLayers().find(l => l.layerId === 'custom:mine')
  assert.equal(reMineLayer.templateVersion, 1)
  assert.equal(reMineLayer.fields.some(f => f.key === 'designer'), false)
  const reMine2 = reopenedLocal.app.getLayerRecords('custom:mine').find(r => r.entryId === 'mine-2')
  assert.deepEqual(reMine2.values._blocks.map(b => b.id), ['blk_mine_2_old'])
})

test('Stale template preview drift refuses silent commit, and snapshot builders touch only required layers/entries', async () => {
  const idbBacking = createFakeIndexedDbBacking()
  const localStorageBacking = new Map()
  const host = await bootMapHost({ idbBacking, localStorageBacking })
  const { document, app, workspace } = host

  const targetLayer = {
    layerId: 'custom:target',
    displayName: '目标层',
    templateKey: 'blank',
    templateVersion: 1,
    definitionRevision: 1,
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const unrelatedLayer = {
    layerId: 'custom:unrelated-heavy',
    displayName: '无关大图层',
    templateKey: 'blank',
    templateVersion: 1,
    definitionRevision: 1,
    fields: [{ key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true }],
  }
  const seedEntries = [
    {
      entryId: 't-1',
      layerId: 'custom:target',
      values: { f_title: '目标一', _blocks: [{ id: 'blk_t1', blockId: 'blk_t1', type: 'paragraph', text: '源块' }] },
    },
    {
      entryId: 't-2',
      layerId: 'custom:target',
      values: { f_title: '目标二', _blocks: [] },
    },
  ]
  for (let i = 0; i < 25; i++) {
    seedEntries.push({
      entryId: `u-${i}`,
      layerId: 'custom:unrelated-heavy',
      values: { f_title: `无关记录 ${i}` },
    })
  }

  await workspace.save([targetLayer, unrelatedLayer], seedEntries)
  app.applyWorkspace()
  app.setActiveLayer('custom:target')

  // Instrument StarMapBetaEdit inside this VM to count upserted entries per operation
  const betaApi = app.getBetaEditApi()
  const origUpsert = betaApi.upsertEntry
  const origRegister = betaApi.registerLayer
  let upsertLog = []
  let registerLog = []
  betaApi.upsertEntry = (rt, raw) => {
    upsertLog.push(`${raw.layerId}::${raw.entryId}`)
    return origUpsert(rt, raw)
  }
  betaApi.registerLayer = (rt, raw) => {
    registerLog.push(raw.layerId)
    return origRegister(rt, raw)
  }

  // 1) Copy single block touches ONLY the 1 involved layer and 2 involved entries (0 unrelated entries)
  upsertLog = []
  registerLog = []
  const copyRes = await app.copyContentBlockToEntry({
    fromLayerId: 'custom:target', fromEntryId: 't-1', blockId: 'blk_t1',
    toLayerId: 'custom:target', toEntryId: 't-2',
  })
  assert.equal(copyRes.ok, true)
  assert.deepEqual(registerLog, ['custom:target'])
  assert.equal(upsertLog.length, 2, 'block copy must snapshot only source and target entries')
  assert.equal(upsertLog.some(k => k.startsWith('custom:unrelated-heavy::')), false)

  // 2) Preview upgrade touches ONLY entries in target layer (0 entries from unrelated heavy layer)
  app.openTemplateCenter('layer')
  upsertLog = []
  const prev = app.previewLayerTemplateUpgrade({ layerId: 'custom:target', templateKey: 'architecture' })
  assert.equal(prev.ok, true)
  assert.equal(prev.affectedEntryCount, 2)
  assert.equal(upsertLog.length, 2)
  assert.equal(upsertLog.some(k => k.startsWith('custom:unrelated-heavy::')), false)

  // 3) Cancel upgrade upserts 0 entries
  upsertLog = []
  const cancelRes = app.cancelLayerTemplateUpgrade()
  assert.equal(cancelRes.cancelled, true)
  assert.equal(upsertLog.length, 0, 'cancel must not upsert or deep-copy layer entries')

  // Restore original hooks
  betaApi.upsertEntry = origUpsert
  betaApi.registerLayer = origRegister

  // 4) Stale preview detection (record-count drift): add a real record via checkin modal while preview is open
  const prev2 = app.previewLayerTemplateUpgrade({ layerId: 'custom:target', templateKey: 'architecture' })
  assert.equal(prev2.ok, true)
  assert.equal(prev2.affectedEntryCount, 2)

  app.openCheckinModal()
  document.getElementById('new-rec-title').value = '预览后新增记录三'
  document.getElementById('form-checkin').dispatchEvent({ type: 'submit', bubbles: true })
  await waitForUiIdle(workspace)

  const layerPutsBeforeCountDrift = idbBacking.counts.putsByStore.get('layers') || 0
  const staleCountRes = await app.confirmLayerTemplateUpgrade()
  assert.equal(staleCountRes.ok, false)
  assert.equal(staleCountRes.stale, true)
  assert.equal(staleCountRes.errorCode, 'STARMAP_TEMPLATE_PREVIEW_STALE')
  assert.equal(staleCountRes.preview.affectedEntryCount, 3, 'refreshed preview must show updated count 3')
  assert.match(document.getElementById('tc-upgrade-scope').textContent, /3\s*条记录/)
  assert.equal(idbBacking.counts.putsByStore.get('layers') || 0, layerPutsBeforeCountDrift, 'stale count confirm must NOT write')

  // 5) Stale preview detection (definitionRevision drift): bump revision before confirm -> refuses silent push
  const layerPutsBeforeDrift = idbBacking.counts.putsByStore.get('layers') || 0
  app.getLayers().find(l => l.layerId === 'custom:target').definitionRevision += 1

  const staleRes = await app.confirmLayerTemplateUpgrade()
  assert.equal(staleRes.ok, false)
  assert.equal(staleRes.stale, true)
  assert.equal(staleRes.errorCode, 'STARMAP_TEMPLATE_PREVIEW_STALE')
  assert.equal(idbBacking.counts.putsByStore.get('layers') || 0, layerPutsBeforeDrift, 'stale revision confirm must NOT write')
  assert.equal(document.getElementById('tc-upgrade-error').hidden, false)
  assert.equal(document.getElementById('tc-upgrade-preview').hidden, false, 'refreshed preview remains open for re-confirmation')

  // Explicit confirm on refreshed preview succeeds cleanly
  const okAfterRefresh = await app.confirmLayerTemplateUpgrade()
  assert.equal(okAfterRefresh.ok, true)
  assert.equal(okAfterRefresh.applied, true)
  assert.equal(okAfterRefresh.affectedEntryCount, 3)
})

test('StarMapBetaEdit direct unit regressions: explicit null owner never forged, block IDs never collide, and upgrade/copy enforce ownership & authorization', () => {
  const rt = Edit.createEditRuntime()
  Edit.registerLayer(rt, { layerId: 'owned-a', ownerId: 'alice', displayName: '甲层', fields: [{ key: 'f_title', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'owned-b', ownerId: 'alice', displayName: '乙层', fields: [{ key: 'f_title', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'no-owner', ownerId: null, displayName: '无主层', fields: [{ key: 'f_title', type: 'text' }] })
  Edit.registerLayer(rt, { layerId: 'co-layer', ownerId: 'alice', role: 'co_editor', displayName: '共创层', fields: [{ key: 'f_title', type: 'text' }] })

  assert.equal(rt.layers.get('no-owner').ownerId, null, 'explicit null ownerId must NOT be coerced to local')

  Edit.upsertEntry(rt, {
    layerId: 'owned-a', entryId: 'a1', ownerId: 'alice',
    values: { f_title: '地点A' },
    blocks: [{ blockId: 'blk-1', id: 'blk-1', type: 'paragraph', text: '第一块' }],
  })
  Edit.upsertEntry(rt, {
    layerId: 'owned-b', entryId: 'b1', ownerId: 'alice',
    values: { f_title: '地点B' },
    blocks: [{ blockId: 'blk-1', id: 'blk-1', type: 'paragraph', text: '已有同名ID块' }],
  })
  Edit.upsertEntry(rt, {
    layerId: 'no-owner', entryId: 'n1', ownerId: null,
    values: { f_title: '无主点' },
    blocks: [{ blockId: 'blk-n1', type: 'paragraph', text: '无主块' }],
  })
  Edit.upsertEntry(rt, {
    layerId: 'co-layer', entryId: 'c1', ownerId: 'alice',
    values: { f_title: '共创点' },
    blocks: [{ blockId: 'blk-c1', type: 'paragraph', text: '共创块' }],
  })

  // Collision-free copy between same-owner layers
  const okCopy = Edit.copyBlockToEntry(rt, {
    fromLayerId: 'owned-a', fromEntryId: 'a1', blockId: 'blk-1',
    toLayerId: 'owned-b', toEntryId: 'b1',
    actorId: 'alice',
    authorizedLayerIds: ['owned-a', 'owned-b'],
  })
  assert.equal(okCopy.ok, true)
  assert.equal(okCopy.consumesLayerSlot, false)
  assert.equal(okCopy.layerCount, 4)
  assert.notEqual(okCopy.copiedBlock.blockId, 'blk-1', 'copied block ID must not collide with existing dst block ID')
  assert.equal(okCopy.copiedBlock.id, okCopy.copiedBlock.blockId)

  // Reject null-owner, co_editor, actor mismatch, and unauthorized layer
  assert.equal(Edit.copyBlockToEntry(rt, { fromLayerId: 'no-owner', fromEntryId: 'n1', blockId: 'blk-n1', toLayerId: 'owned-b', toEntryId: 'b1' }).errorCode, 'STARMAP_COPY_BLOCK_FORBIDDEN')
  assert.equal(Edit.copyBlockToEntry(rt, { fromLayerId: 'co-layer', fromEntryId: 'c1', blockId: 'blk-c1', toLayerId: 'owned-b', toEntryId: 'b1', actorId: 'alice' }).errorCode, 'STARMAP_COPY_BLOCK_FORBIDDEN')
  assert.equal(Edit.copyBlockToEntry(rt, { fromLayerId: 'owned-a', fromEntryId: 'a1', blockId: 'blk-1', toLayerId: 'owned-b', toEntryId: 'b1', actorId: 'bob' }).errorCode, 'STARMAP_COPY_BLOCK_FORBIDDEN')
  assert.equal(Edit.copyBlockToEntry(rt, { fromLayerId: 'owned-a', fromEntryId: 'a1', blockId: 'blk-1', toLayerId: 'owned-b', toEntryId: 'b1', actorId: 'alice', authorizedLayerIds: ['owned-a'] }).errorCode, 'STARMAP_UNAUTHORIZED_LAYER_ACCESS')

  // Reject template upgrade on null-owner, co_editor, actor mismatch, and unauthorized layer
  const tpl = { templateVersion: 2, fields: [{ key: 'f_title', type: 'text' }, { key: 'era', type: 'text' }] }
  assert.equal(Edit.previewTemplateUpgrade(rt, { layerId: 'no-owner', nextTemplate: tpl }).errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
  assert.equal(Edit.previewTemplateUpgrade(rt, { layerId: 'co-layer', nextTemplate: tpl, actorId: 'alice' }).errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
  assert.equal(Edit.previewTemplateUpgrade(rt, { layerId: 'owned-a', nextTemplate: tpl, actorId: 'bob' }).errorCode, 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN')
  assert.equal(Edit.previewTemplateUpgrade(rt, { layerId: 'owned-a', nextTemplate: tpl, actorId: 'alice', authorizedLayerIds: ['owned-b'] }).errorCode, 'STARMAP_UNAUTHORIZED_LAYER_ACCESS')

  // Authorized owner upgrade previews accurate scope/blocks and leaves owned-b untouched
  const prev = Edit.previewTemplateUpgrade(rt, { layerId: 'owned-a', nextTemplate: tpl, actorId: 'alice', authorizedLayerIds: ['owned-a', 'owned-b'] })
  assert.equal(prev.ok, true)
  assert.equal(prev.scope, 'single_layer')
  assert.equal(prev.affectedEntryCount, 1)
  assert.equal(prev.totalPreservedBlocks, 1)
  assert.equal(prev.unaffectedLayerCount, 3)

  const applied = Edit.applyTemplateUpgrade(rt, { layerId: 'owned-a', nextTemplate: tpl, confirmed: true, actorId: 'alice', authorizedLayerIds: ['owned-a', 'owned-b'] })
  assert.equal(applied.ok, true)
  assert.equal(rt.layers.get('owned-a').fields.some(f => f.key === 'era'), true)
  assert.equal(rt.layers.get('owned-b').fields.some(f => f.key === 'era'), false)
  assert.equal(Edit.getEntry(rt, 'owned-a', 'a1').blocks.length, 1)
})
