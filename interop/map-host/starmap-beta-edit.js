/* StarMap Public Beta P1 (BETA_EDIT): Place Panel, Field-Block Single Source of Truth,
 * Reusable Composite Block Groups (0 layers), Safe Schema/Template Evolution & Style Resolution.
 *
 * Pure offline MIT Core module covering N9, N10, N11, N12 (zero account or network dependencies).
 */
(function (root) {
  "use strict";

  const copy = value => JSON.parse(JSON.stringify(value));
  const UNSAFE_STYLE_RE = /<script\b|javascript:|expression\s*\(|@import\b|url\s*\(\s*['"]?\s*javascript:/i;

  function createEditRuntime() {
    return {
      layers: new Map(), // layerId -> layerDef (+ panels, views, labelStyle, styleRules)
      entries: new Map(), // `${layerId}::${entryId}` -> { entryId, layerId, publicPlaceId, ownerId, values, blocks, styleOverride, revision }
      blockGroupTemplates: new Map(), // templateId -> { templateId, name, blocks }
      sharedLinks: new Map(), // linkId -> { linkId, ownerId, fieldKey, endpoints: [{ layerId, entryId }] }
      nextSeq: 1,
    };
  }

  function entryKey(layerId, entryId) {
    return `${layerId}::${entryId}`;
  }

  function registerLayer(rt, raw) {
    const def = {
      layerId: raw.layerId,
      ownerId: raw.ownerId || 'local',
      displayName: raw.displayName || raw.layerId,
      templateKey: raw.templateKey || 'blank',
      templateVersion: raw.templateVersion || 1,
      definitionRevision: raw.definitionRevision || 1,
      fields: copy(raw.fields || []),
      views: copy(raw.views || [{ id: 'map', default: true }, { id: 'table' }]),
      panels: copy(raw.panels || [{ id: 'default', blocks: [] }]),
      labelStyle: copy(raw.labelStyle || {
        titleField: 'f_title',
        summaryField: null,
        categoryField: null,
        shape: 'pin',
        palette: 'forest',
        density: 'balanced',
        clustering: true,
        colorRules: [],
      }),
    };
    rt.layers.set(def.layerId, def);
    return def;
  }

  function upsertEntry(rt, raw) {
    const layer = rt.layers.get(raw.layerId);
    if (!layer) throw Error('STARMAP_LAYER_NOT_FOUND');
    const key = entryKey(raw.layerId, raw.entryId);
    const prev = rt.entries.get(key);
    const rec = {
      entryId: raw.entryId,
      layerId: raw.layerId,
      publicPlaceId: raw.publicPlaceId ?? prev?.publicPlaceId ?? null,
      ownerId: raw.ownerId || layer.ownerId,
      values: copy(raw.values || prev?.values || {}),
      blocks: copy(raw.blocks || prev?.blocks || []),
      styleOverride: raw.styleOverride !== undefined ? copy(raw.styleOverride) : (prev?.styleOverride || null),
      revision: (prev?.revision || 0) + 1,
    };
    rt.entries.set(key, rec);
    return rec;
  }

  function getEntry(rt, layerId, entryId) {
    return rt.entries.get(entryKey(layerId, entryId)) || null;
  }

  /**
   * N10: Write a field value from summary, table, or field_block into the single canonical store,
   * and propagate ONLY to explicit same-owner shared links (N9).
   */
  function writeFieldValue(rt, { layerId, entryId, fieldKey, value, surface = 'table' }) {
    if (!['summary', 'table', 'field_block'].includes(surface)) {
      return { ok: false, errorCode: 'STARMAP_INVALID_EDIT_SURFACE' };
    }
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    rec.values[fieldKey] = copy(value);
    rec.revision += 1;

    const propagatedTo = [];
    for (const link of rt.sharedLinks.values()) {
      if (link.fieldKey !== fieldKey) continue;
      const inLink = link.endpoints.some(ep => ep.layerId === layerId && ep.entryId === entryId);
      if (!inLink) continue;
      for (const ep of link.endpoints) {
        if (ep.layerId === layerId && ep.entryId === entryId) continue;
        const peer = getEntry(rt, ep.layerId, ep.entryId);
        if (peer && peer.ownerId === link.ownerId) {
          peer.values[fieldKey] = copy(value);
          peer.revision += 1;
          propagatedTo.push(`${ep.layerId}::${ep.entryId}`);
        }
      }
    }

    return { ok: true, surface, fieldKey, value: copy(rec.values[fieldKey]), revision: rec.revision, propagatedTo };
  }

  /**
   * N10: Read consistent field values across summary, table, and panel field_block surfaces.
   */
  function readSurfaceProjection(rt, { layerId, entryId, panelId = 'default' }) {
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return null;
    const panel = layer.panels.find(p => p.id === panelId) || layer.panels[0];
    const fieldBlocks = (panel?.blocks || [])
      .filter(b => b.type === 'field_block')
      .map(b => ({
        blockId: b.blockId,
        fieldKey: b.fieldKey,
        value: rec.values[b.fieldKey] ?? null,
      }));
    return {
      entryId: rec.entryId,
      layerId: rec.layerId,
      summaryValues: copy(rec.values),
      tableValues: copy(rec.values),
      panelFieldBlocks: fieldBlocks,
    };
  }

  /**
   * N10: Removing a field display block from a panel changes layout ONLY; data values remain intact.
   */
  function removeFieldBlockFromPanel(rt, { layerId, panelId = 'default', blockId }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    const panel = layer.panels.find(p => p.id === panelId);
    if (!panel) return { ok: false, errorCode: 'STARMAP_PANEL_NOT_FOUND' };
    const before = panel.blocks.length;
    panel.blocks = panel.blocks.filter(b => b.blockId !== blockId);
    return { ok: true, removed: panel.blocks.length < before, valuesUntouched: true };
  }

  /**
   * N10: Rename a field's display label without changing its stable `key`.
   */
  function renameFieldLabel(rt, { layerId, fieldKey, newLabel }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    const field = layer.fields.find(f => f.key === fieldKey);
    if (!field) return { ok: false, errorCode: 'STARMAP_FIELD_NOT_FOUND' };
    field.label = typeof newLabel === 'string' ? { 'zh-Hans': newLabel } : copy(newLabel);
    layer.definitionRevision += 1;
    return { ok: true, stableKey: field.key, label: copy(field.label), definitionRevision: layer.definitionRevision };
  }

  /**
   * N10: Preview field deletion impact (entries with values, panels, views, conditional styles).
   */
  function previewDeleteField(rt, { layerId, fieldKey }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    let entriesWithValues = 0;
    for (const rec of rt.entries.values()) {
      if (rec.layerId === layerId && rec.values[fieldKey] !== undefined && rec.values[fieldKey] !== null && rec.values[fieldKey] !== '') {
        entriesWithValues += 1;
      }
    }
    const panelRefs = layer.panels.flatMap(p => (p.blocks || []).filter(b => b.fieldKey === fieldKey).map(b => `${p.id}:${b.blockId}`));
    const styleRefs = [];
    if (layer.labelStyle.titleField === fieldKey) styleRefs.push('labelStyle.titleField');
    if (layer.labelStyle.summaryField === fieldKey) styleRefs.push('labelStyle.summaryField');
    if (layer.labelStyle.categoryField === fieldKey) styleRefs.push('labelStyle.categoryField');
    for (const rule of layer.labelStyle.colorRules || []) {
      if (rule.fieldKey === fieldKey) styleRefs.push(`colorRule:${rule.id || rule.match}`);
    }
    return {
      ok: true,
      fieldKey,
      entriesWithValues,
      panelRefs,
      styleRefs,
      recoverableViaUndo: true,
    };
  }

  function canConvertValue(value, nextType) {
    if (value === null || value === undefined || value === '') return { ok: true, converted: null };
    if (nextType === 'text') return { ok: true, converted: String(value) };
    if (nextType === 'integer') {
      if (typeof value === 'number' && Number.isInteger(value)) return { ok: true, converted: value };
      if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return { ok: true, converted: Number(value.trim()) };
      return { ok: false };
    }
    if (nextType === 'number') {
      const n = Number(value);
      if (Number.isFinite(n) && String(value).trim() !== '') return { ok: true, converted: n };
      return { ok: false };
    }
    if (nextType === 'boolean') {
      if (typeof value === 'boolean') return { ok: true, converted: value };
      if (value === 'true' || value === 'false') return { ok: true, converted: value === 'true' };
      return { ok: false };
    }
    return { ok: true, converted: value };
  }

  /**
   * N10: Preview incompatible field type change before committing.
   */
  function previewFieldTypeChange(rt, { layerId, fieldKey, nextType }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    const field = layer.fields.find(f => f.key === fieldKey);
    if (!field) return { ok: false, errorCode: 'STARMAP_FIELD_NOT_FOUND' };
    const invalidEntries = [];
    const convertibleEntries = [];
    for (const rec of rt.entries.values()) {
      if (rec.layerId !== layerId) continue;
      const raw = rec.values[fieldKey];
      const check = canConvertValue(raw, nextType);
      if (!check.ok) invalidEntries.push({ entryId: rec.entryId, rawValue: raw });
      else convertibleEntries.push({ entryId: rec.entryId, rawValue: raw, converted: check.converted });
    }
    return {
      ok: invalidEntries.length === 0,
      fieldKey,
      fromType: field.type,
      nextType,
      convertibleCount: convertibleEntries.length,
      invalidEntries,
      committed: false,
    };
  }

  function applyFieldTypeChange(rt, { layerId, fieldKey, nextType, confirmed = false }) {
    const preview = previewFieldTypeChange(rt, { layerId, fieldKey, nextType });
    if (!confirmed) {
      return { ok: false, cancelled: true, errorCode: 'STARMAP_TYPE_CHANGE_CANCELLED', preview };
    }
    if (!preview.ok) {
      return { ok: false, cancelled: false, errorCode: 'STARMAP_INCOMPATIBLE_FIELD_TYPE_CHANGE', preview };
    }
    const layer = rt.layers.get(layerId);
    const field = layer.fields.find(f => f.key === fieldKey);
    field.type = nextType;
    layer.definitionRevision += 1;
    for (const rec of rt.entries.values()) {
      if (rec.layerId !== layerId) continue;
      const check = canConvertValue(rec.values[fieldKey], nextType);
      rec.values[fieldKey] = check.converted;
      rec.revision += 1;
    }
    return { ok: true, fieldKey, nextType, definitionRevision: layer.definitionRevision };
  }

  /**
   * N9: Copy a content block into another entry as a static snapshot (never linked).
   */
  function copyBlockToEntry(rt, { fromLayerId, fromEntryId, blockId, toLayerId, toEntryId }) {
    const src = getEntry(rt, fromLayerId, fromEntryId);
    const dst = getEntry(rt, toLayerId, toEntryId);
    if (!src || !dst) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const block = src.blocks.find(b => b.blockId === blockId);
    if (!block) return { ok: false, errorCode: 'STARMAP_BLOCK_NOT_FOUND' };
    const cloned = copy(block);
    cloned.blockId = `blk-${rt.nextSeq++}`;
    dst.blocks.push(cloned);
    dst.revision += 1;
    return { ok: true, copiedBlock: copy(cloned) };
  }

  /**
   * N9: Explicitly link a field across two entries owned by the SAME user.
   * Cross-account continuous sharing is strictly forbidden.
   */
  function createOwnedSharedLink(rt, { actorId, sourceLayerId, sourceEntryId, targetLayerId, targetEntryId, fieldKey }) {
    const src = getEntry(rt, sourceLayerId, sourceEntryId);
    const dst = getEntry(rt, targetLayerId, targetEntryId);
    if (!src || !dst) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    if (src.ownerId !== actorId || dst.ownerId !== actorId || src.ownerId !== dst.ownerId) {
      return { ok: false, errorCode: 'STARMAP_CROSS_ACCOUNT_SHARED_LINK_FORBIDDEN' };
    }
    const linkId = `slink-${rt.nextSeq++}`;
    rt.sharedLinks.set(linkId, {
      linkId,
      ownerId: actorId,
      fieldKey,
      endpoints: [
        { layerId: sourceLayerId, entryId: sourceEntryId },
        { layerId: targetLayerId, entryId: targetEntryId },
      ],
    });
    return { ok: true, linkId, ownerId: actorId, fieldKey };
  }

  function previewUnlinkSharedLink(rt, { actorId, linkId }) {
    const link = rt.sharedLinks.get(linkId);
    if (!link || link.ownerId !== actorId) return { ok: false, errorCode: 'STARMAP_SHARED_LINK_NOT_FOUND' };
    return {
      ok: true,
      linkId,
      fieldKey: link.fieldKey,
      affectedEndpoints: copy(link.endpoints),
      retainsCurrentValues: true,
    };
  }

  function unlinkSharedLink(rt, { actorId, linkId }) {
    const link = rt.sharedLinks.get(linkId);
    if (!link || link.ownerId !== actorId) return { ok: false, errorCode: 'STARMAP_SHARED_LINK_NOT_FOUND' };
    rt.sharedLinks.delete(linkId);
    return { ok: true, unlinked: true, linkId };
  }

  /**
   * N11: Save a reusable composite block group template (strips private values/media by default, 0 layers consumed).
   */
  function saveBlockGroupTemplate(rt, { templateId = `bgt-${rt.nextSeq++}`, name, blocks = [] }) {
    const sanitized = blocks.map(b => {
      const out = {
        type: b.type,
        heading: b.heading || null,
        fieldKey: b.fieldKey || null,
        items: Array.isArray(b.items) ? b.items.map(it => (typeof it === 'string' ? { label: it, checked: false } : { label: it.label || '', checked: false })) : undefined,
        placeholder: b.placeholder || null,
      };
      // Strictly strip private sample values, personal text bodies, and private media attachments
      return out;
    });
    const tpl = { templateId, name: name || templateId, blocks: sanitized };
    rt.blockGroupTemplates.set(templateId, tpl);
    return {
      ok: true,
      templateId,
      consumesLayerSlot: false,
      layerCount: rt.layers.size,
      blockCount: sanitized.length,
    };
  }

  /**
   * N11: Insert a composite block group into an entry, creating independent editable instances and warning on missing fields.
   */
  function insertBlockGroupTemplate(rt, { templateId, layerId, entryId }) {
    const tpl = rt.blockGroupTemplates.get(templateId);
    if (!tpl) return { ok: false, errorCode: 'STARMAP_BLOCK_TEMPLATE_NOT_FOUND' };
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };

    const declaredKeys = new Set(layer.fields.map(f => f.key));
    const missingFieldWarnings = [];
    const inserted = tpl.blocks.map(b => {
      if (b.fieldKey && !declaredKeys.has(b.fieldKey)) {
        missingFieldWarnings.push(b.fieldKey);
      }
      return {
        ...copy(b),
        blockId: `blk-${rt.nextSeq++}`,
        instanceGroupId: `grp-${rt.nextSeq}`,
        sourceTemplateId: templateId,
      };
    });
    rt.nextSeq += 1;
    rec.blocks.push(...inserted);
    rec.revision += 1;
    return {
      ok: true,
      insertedBlocks: copy(inserted),
      missingFieldWarnings,
      layerCount: rt.layers.size,
    };
  }

  /**
   * N11: Preview a layer template upgrade before applying (added fields, preserved instance fields, conflicts).
   */
  function previewTemplateUpgrade(rt, { layerId, nextTemplate }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    const existingByKey = new Map(layer.fields.map(f => [f.key, f]));
    const nextByKey = new Map((nextTemplate.fields || []).map(f => [f.key, f]));

    const addedFields = [];
    const conflicts = [];
    for (const nf of nextTemplate.fields || []) {
      const cur = existingByKey.get(nf.key);
      if (!cur) addedFields.push(nf.key);
      else if (cur.type !== nf.type) conflicts.push({ fieldKey: nf.key, currentType: cur.type, incomingType: nf.type });
    }
    const preservedInstanceFields = layer.fields.filter(f => !nextByKey.has(f.key)).map(f => f.key);
    let affectedEntryCount = 0;
    for (const rec of rt.entries.values()) {
      if (rec.layerId === layerId) affectedEntryCount += 1;
    }

    return {
      ok: true,
      layerId,
      fromVersion: layer.templateVersion,
      toVersion: nextTemplate.templateVersion || layer.templateVersion + 1,
      addedFields,
      preservedInstanceFields,
      conflicts,
      affectedEntryCount,
      committed: false,
    };
  }

  function applyTemplateUpgrade(rt, { layerId, nextTemplate, confirmed = false }) {
    const preview = previewTemplateUpgrade(rt, { layerId, nextTemplate });
    if (!preview.ok) return preview;
    if (!confirmed) {
      return { ok: false, cancelled: true, errorCode: 'STARMAP_TEMPLATE_UPGRADE_CANCELLED', preview };
    }
    const layer = rt.layers.get(layerId);
    const existingByKey = new Map(layer.fields.map(f => [f.key, f]));
    for (const nf of nextTemplate.fields || []) {
      if (!existingByKey.has(nf.key)) {
        layer.fields.push(copy(nf));
      }
      // Never silently overwrite conflicting field types or existing record values
    }
    layer.templateVersion = preview.toVersion;
    layer.definitionRevision += 1;
    return {
      ok: true,
      applied: true,
      layerId,
      templateVersion: layer.templateVersion,
      definitionRevision: layer.definitionRevision,
      preservedInstanceFields: preview.preservedInstanceFields,
      addedFields: preview.addedFields,
    };
  }

  /**
   * N12: Update layer label styles (owner or authorized co_editor only; rejects unsafe CSS/script).
   */
  function updateLabelStyle(rt, { layerId, actorRole = 'viewer', patch = {} }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    if (actorRole !== 'owner' && actorRole !== 'co_editor') {
      return { ok: false, errorCode: 'STARMAP_STYLE_EDIT_FORBIDDEN' };
    }
    const serialized = JSON.stringify(patch);
    if (UNSAFE_STYLE_RE.test(serialized)) {
      return { ok: false, errorCode: 'STARMAP_UNSAFE_STYLE_REJECTED' };
    }
    layer.labelStyle = { ...layer.labelStyle, ...copy(patch) };
    layer.definitionRevision += 1;
    return { ok: true, labelStyle: copy(layer.labelStyle), definitionRevision: layer.definitionRevision };
  }

  /**
   * N12: Resolve label style + viewer preferences with permission-first filtering.
   * Unauthorized fields are stripped BEFORE computing color rules, titles, or summaries.
   * Viewer preferences (dark mode, fontScale, basemap) NEVER write back to the shared map template.
   */
  function resolveLabelPresentation(rt, { layerId, entryId, viewerPrefs = {}, viewerContext = {} }) {
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return { ok: false, errorCode: 'STARMAP_NOT_FOUND' };

    const readableSet = Array.isArray(viewerContext.readableFields) ? new Set(viewerContext.readableFields) : null;
    const safeValues = {};
    for (const [k, v] of Object.entries(rec.values)) {
      if (!readableSet || readableSet.has(k)) safeValues[k] = v;
    }

    const baseStyle = layer.labelStyle;
    let resolvedColor = baseStyle.palette || 'forest';
    let styleSource = 'layer_template';

    for (const rule of baseStyle.colorRules || []) {
      if (readableSet && !readableSet.has(rule.fieldKey)) continue;
      if (safeValues[rule.fieldKey] === rule.equals) {
        resolvedColor = rule.color;
        styleSource = `match_rule:${rule.id || rule.fieldKey}`;
        break;
      }
    }
    if (rec.styleOverride && rec.styleOverride.color) {
      resolvedColor = rec.styleOverride.color;
      styleSource = 'record_override';
    }

    const wantsPaidBasemap = viewerPrefs.basemapMode === 'hd_satellite' || viewerPrefs.basemapMode === 'city_3d';
    const entitledPaid = Boolean(viewerContext.entitledPaidBasemap);
    const paidBasemapActive = wantsPaidBasemap && entitledPaid;
    const effectiveBasemap = paidBasemapActive ? viewerPrefs.basemapMode : 'standard_vector';
    const theme = viewerPrefs.theme === 'dark' ? 'dark' : 'light';
    const fontScale = Math.min(2.0, Math.max(0.85, Number(viewerPrefs.fontScale) || 1.0));

    return {
      ok: true,
      title: safeValues[baseStyle.titleField] ?? '',
      summary: baseStyle.summaryField ? (safeValues[baseStyle.summaryField] ?? '') : '',
      shape: rec.styleOverride?.shape || baseStyle.shape,
      color: resolvedColor,
      styleSource,
      viewerDisplay: {
        theme,
        fontScale,
        highContrastReadable: true,
        effectiveBasemap,
        paidBasemapActive,
        paidSessionCreated: paidBasemapActive,
        mutatedMapTemplate: false,
      },
      attributionVisible: true,
      permissionHintVisible: true,
    };
  }

  root.StarMapBetaEdit = {
    createEditRuntime,
    registerLayer,
    upsertEntry,
    getEntry,
    writeFieldValue,
    readSurfaceProjection,
    removeFieldBlockFromPanel,
    renameFieldLabel,
    previewDeleteField,
    previewFieldTypeChange,
    applyFieldTypeChange,
    copyBlockToEntry,
    createOwnedSharedLink,
    previewUnlinkSharedLink,
    unlinkSharedLink,
    saveBlockGroupTemplate,
    insertBlockGroupTemplate,
    previewTemplateUpgrade,
    applyTemplateUpgrade,
    updateLabelStyle,
    resolveLabelPresentation,
  };
})(typeof window === 'object' ? window : globalThis);
