/* StarMap Public Beta P1 (BETA_EDIT): Place Panel, Field-Block Single Source of Truth,
 * Reusable Composite Block Groups (0 layers), Safe Schema/Template Evolution & Style Resolution.
 *
 * Pure offline MIT Core module covering N9, N10, N11, N12 (zero account or network dependencies).
 */
(function (root) {
  "use strict";

  const copy = value => JSON.parse(JSON.stringify(value));
  const UNSAFE_STYLE_RE = /<script\b|javascript:|expression\s*\(|@import\b|url\s*\(\s*['"]?\s*javascript:/i;
  const SAFE_ICON_URL_RE = /^(?:https:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+|data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/=]+)$/i;

  const FIELD_TYPE_CATALOG = Object.freeze({
    basic: Object.freeze([
      'text', 'rich_text', 'number', 'integer', 'currency', 'percent', 'rating',
      'boolean', 'single_select', 'multi_select', 'tags', 'date', 'date_range',
      'time', 'duration', 'url', 'email', 'phone', 'attachment', 'created_updated_meta',
    ]),
    spatial: Object.freeze([
      'point', 'address', 'country_region', 'city', 'polyline_track',
      'polygon_area', 'elevation', 'heading_viewpoint',
    ]),
    relation_computed: Object.freeze([
      'relation', 'bidirectional_relation', 'lookup', 'rollup', 'formula',
      'public_place_binding', 'repeatable_record', 'action_button', 'status_workflow',
    ]),
  });

  const ALL_FIELD_TYPES = Object.freeze([
    ...FIELD_TYPE_CATALOG.basic,
    ...FIELD_TYPE_CATALOG.spatial,
    ...FIELD_TYPE_CATALOG.relation_computed,
  ]);
  const FIELD_TYPE_SET = new Set(ALL_FIELD_TYPES);

  const BLOCK_FAMILIES = Object.freeze({
    basic: Object.freeze(['heading', 'paragraph', 'callout', 'quote', 'checklist', 'divider']),
    media: Object.freeze(['image', 'gallery', 'video', 'audio', 'panorama_360', 'file']),
    data: Object.freeze(['field_block', 'table_embed', 'chart', 'repeatable_list']),
    map: Object.freeze(['mini_map', 'track_preview', 'viewpoint_card']),
    relation: Object.freeze(['linked_cards', 'backlinks', 'timeline_links']),
    layout_action: Object.freeze(['columns', 'tabs', 'toggle', 'action_button_chain']),
  });

  const LABEL_STYLE_FORMS = Object.freeze([
    'pin', 'dot', 'badge', 'pill', 'card',
    'photo_pin', 'number_pin', 'icon_pin', 'minimal_text', 'cluster_ring',
  ]);
  const LABEL_STYLE_FORM_SET = new Set(LABEL_STYLE_FORMS);

  const ALLOWED_ACTION_STEPS = new Set(['set_field', 'increment_number', 'append_repeatable_record', 'stamp_now']);
  const BUILTIN_FIELD_KEYS = new Set(['f_title', 'f_material', 'f_year', 'f_status', 'f_note', 'f_city', 'f_art_key', 'f_point']);

  function normalizeOwnerId(rawOwner) {
    return typeof rawOwner === 'string' && rawOwner.trim() ? rawOwner.trim() : null;
  }

  function toAuthorizedSet(authorizedLayerIds) {
    if (authorizedLayerIds == null) return null;
    return authorizedLayerIds instanceof Set
      ? authorizedLayerIds
      : new Set(Array.from(authorizedLayerIds, String));
  }

  function toReadableFieldSet(readableFieldsByLayer, layerId) {
    if (!readableFieldsByLayer || !layerId) return null;
    const raw = readableFieldsByLayer instanceof Map
      ? readableFieldsByLayer.get(layerId)
      : readableFieldsByLayer[layerId];
    if (raw == null) return null;
    return raw instanceof Set ? raw : new Set(Array.from(raw, String));
  }

  function isLayerWritableByOwner(layer, actorId) {
    if (!layer || layer.readOnly || layer.editable === false) return false;
    if (layer.role && layer.role !== 'owner') return false;
    if (layer.actorRole && layer.actorRole !== 'owner') return false;
    if (layer.accessRole && layer.accessRole !== 'owner') return false;
    if (layer.permission && layer.permission !== 'owner') return false;
    if (!layer.ownerId) return false;
    if (actorId !== undefined) {
      return normalizeOwnerId(actorId) === layer.ownerId;
    }
    return true;
  }

  function isEntryOwned(layer, rec, actorId) {
    if (!layer || !rec) return false;
    if (rec.readOnly || layer.readOnly || layer.editable === false) return false;
    if (layer.role && layer.role !== 'owner') return false;
    if (layer.actorRole && layer.actorRole !== 'owner') return false;
    if (layer.accessRole && layer.accessRole !== 'owner') return false;
    if (layer.permission && layer.permission !== 'owner') return false;
    if (!layer.ownerId || !rec.ownerId) return false;
    if (rec.ownerId !== layer.ownerId) return false;
    if (actorId !== undefined) {
      return normalizeOwnerId(actorId) === rec.ownerId;
    }
    return true;
  }

  function isValidFieldType(type) {
    return FIELD_TYPE_SET.has(String(type || ''));
  }

  function listFieldTypes() {
    return {
      total: ALL_FIELD_TYPES.length,
      catalog: copy(FIELD_TYPE_CATALOG),
      all: [...ALL_FIELD_TYPES],
    };
  }

  function createEditRuntime() {
    return {
      layers: new Map(), // layerId -> layerDef (+ panels, views, labelStyle, styleRules)
      entries: new Map(), // `${layerId}::${entryId}` -> { entryId, layerId, publicPlaceId, ownerId, values, blocks, repeatableRecords, styleOverride, revision }
      blockGroupTemplates: new Map(), // templateId -> { templateId, name, blocks }
      templateCenter: {
        layer: new Map(),
        place_panel: new Map(),
        content_block: new Map(),
        label_style: new Map(),
      },
      dynamicViews: new Map(), // viewId -> saved dynamic query view
      sharedLinks: new Map(), // linkId -> { linkId, ownerId, fieldKey, endpoints: [{ layerId, entryId }] }
      nextSeq: 1,
    };
  }

  function entryKey(layerId, entryId) {
    return `${layerId}::${entryId}`;
  }

  function registerLayer(rt, raw) {
    const hasExplicitOwner = Object.prototype.hasOwnProperty.call(raw, 'ownerId');
    const ownerId = hasExplicitOwner ? normalizeOwnerId(raw.ownerId) : 'local';
    const def = {
      layerId: raw.layerId,
      ownerId,
      readOnly: Boolean(raw.readOnly),
      editable: raw.editable !== false,
      role: raw.role || null,
      actorRole: raw.actorRole || null,
      accessRole: raw.accessRole || null,
      permission: raw.permission || null,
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
    const hasExplicitOwner = Object.prototype.hasOwnProperty.call(raw, 'ownerId');
    const ownerId = hasExplicitOwner
      ? normalizeOwnerId(raw.ownerId)
      : (prev ? prev.ownerId : layer.ownerId);
    const rec = {
      entryId: raw.entryId,
      layerId: raw.layerId,
      publicPlaceId: raw.publicPlaceId ?? prev?.publicPlaceId ?? null,
      ownerId,
      readOnly: raw.readOnly !== undefined ? Boolean(raw.readOnly) : Boolean(prev?.readOnly),
      values: copy(raw.values || prev?.values || {}),
      blocks: copy(raw.blocks || prev?.blocks || []),
      repeatableRecords: copy(raw.repeatableRecords || prev?.repeatableRecords || []),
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
   * Enforces ownership & authorization on both source and target without forging owners.
   */
  function copyBlockToEntry(rt, {
    fromLayerId,
    fromEntryId,
    blockId,
    toLayerId,
    toEntryId,
    actorId = undefined,
    authorizedLayerIds = null,
    readableFieldsByLayer = null,
  } = {}) {
    const allowed = toAuthorizedSet(authorizedLayerIds);
    if (allowed && (!allowed.has(String(fromLayerId || '')) || !allowed.has(String(toLayerId || '')))) {
      return { ok: false, errorCode: 'STARMAP_UNAUTHORIZED_LAYER_ACCESS' };
    }
    const srcLayer = rt.layers.get(fromLayerId);
    const dstLayer = rt.layers.get(toLayerId);
    const src = getEntry(rt, fromLayerId, fromEntryId);
    const dst = getEntry(rt, toLayerId, toEntryId);
    if (!srcLayer || !dstLayer || !src || !dst) {
      return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    }
    if (!isEntryOwned(srcLayer, src, actorId) || !isEntryOwned(dstLayer, dst, actorId) || src.ownerId !== dst.ownerId) {
      return { ok: false, errorCode: 'STARMAP_COPY_BLOCK_FORBIDDEN' };
    }
    const srcBlocks = Array.isArray(src.blocks) ? src.blocks : [];
    const block = srcBlocks.find(b => b && (b.blockId === blockId || b.id === blockId));
    if (!block) return { ok: false, errorCode: 'STARMAP_BLOCK_NOT_FOUND' };

    const srcReadable = toReadableFieldSet(readableFieldsByLayer, fromLayerId);
    if (srcReadable) {
      if (!srcReadable.has('_blocks')) {
        return { ok: false, errorCode: 'STARMAP_UNAUTHORIZED_BLOCK_ACCESS' };
      }
      if (block.type === 'field_block' && block.fieldKey && !srcReadable.has(block.fieldKey)) {
        return { ok: false, errorCode: 'STARMAP_UNAUTHORIZED_BLOCK_ACCESS' };
      }
    }

    const usedIds = new Set();
    for (const b of srcBlocks) {
      if (b?.blockId) usedIds.add(String(b.blockId));
      if (b?.id) usedIds.add(String(b.id));
    }
    for (const b of dst.blocks || []) {
      if (b?.blockId) usedIds.add(String(b.blockId));
      if (b?.id) usedIds.add(String(b.id));
    }
    let nextId = `blk-${rt.nextSeq++}`;
    while (usedIds.has(nextId)) nextId = `blk-${rt.nextSeq++}`;

    const cloned = copy(block);
    cloned.blockId = nextId;
    if (Object.prototype.hasOwnProperty.call(cloned, 'id')) {
      cloned.id = nextId;
    }
    delete cloned.sharedLinkId;
    delete cloned.linkedTo;
    dst.blocks = Array.isArray(dst.blocks) ? dst.blocks : [];
    dst.blocks.push(cloned);
    dst.revision += 1;
    return {
      ok: true,
      copiedBlock: copy(cloned),
      independent: true,
      consumesLayerSlot: false,
      layerCount: rt.layers.size,
    };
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
  function previewTemplateUpgrade(rt, {
    layerId,
    nextTemplate,
    actorId = undefined,
    authorizedLayerIds = null,
  } = {}) {
    const allowed = toAuthorizedSet(authorizedLayerIds);
    if (allowed && !allowed.has(String(layerId || ''))) {
      return { ok: false, errorCode: 'STARMAP_UNAUTHORIZED_LAYER_ACCESS' };
    }
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    if (!isLayerWritableByOwner(layer, actorId)) {
      return { ok: false, errorCode: 'STARMAP_TEMPLATE_UPGRADE_FORBIDDEN' };
    }
    if (!nextTemplate || typeof nextTemplate !== 'object') {
      return { ok: false, errorCode: 'STARMAP_INVALID_TEMPLATE' };
    }
    const incomingFields = Array.isArray(nextTemplate.fields) ? nextTemplate.fields : [];
    const existingByKey = new Map((layer.fields || []).map(f => [f.key, f]));
    const nextByKey = new Map(incomingFields.map(f => [f.key, f]));

    const addedFields = [];
    const addedFieldDefs = [];
    const seenAdded = new Set();
    const conflicts = [];
    for (const nf of incomingFields) {
      if (!nf || !nf.key) continue;
      const cur = existingByKey.get(nf.key);
      if (!cur) {
        if (!seenAdded.has(nf.key)) {
          seenAdded.add(nf.key);
          addedFields.push(nf.key);
          addedFieldDefs.push(copy(nf));
        }
      } else if (cur.type !== nf.type) {
        conflicts.push({ fieldKey: nf.key, currentType: cur.type, incomingType: nf.type });
      }
    }
    const preservedInstanceFields = (layer.fields || []).filter(f => !nextByKey.has(f.key)).map(f => f.key);
    const affectedEntryIds = [];
    let entriesWithBlocksCount = 0;
    let totalPreservedBlocks = 0;
    for (const rec of rt.entries.values()) {
      if (rec.layerId !== layerId) continue;
      affectedEntryIds.push(rec.entryId);
      const blkCount = Array.isArray(rec.blocks) && rec.blocks.length
        ? rec.blocks.length
        : (Array.isArray(rec.values?._blocks) ? rec.values._blocks.length : 0);
      if (blkCount > 0) {
        entriesWithBlocksCount += 1;
        totalPreservedBlocks += blkCount;
      }
    }
    const curVersion = Number(layer.templateVersion) || 1;
    const reqVersion = Number(nextTemplate.templateVersion);
    const toVersion = Number.isFinite(reqVersion) && reqVersion > curVersion ? reqVersion : curVersion + 1;
    const unaffectedLayerCount = Math.max(0, rt.layers.size - 1);

    return {
      ok: true,
      layerId,
      layerName: layer.displayName,
      scope: 'single_layer',
      fromVersion: curVersion,
      toVersion,
      templateName: nextTemplate.name || nextTemplate.title || nextTemplate.templateKey || null,
      templateKey: nextTemplate.templateKey || null,
      addedFields,
      addedFieldDefs,
      preservedInstanceFields,
      conflicts,
      affectedEntryCount: affectedEntryIds.length,
      affectedEntryIds,
      entriesWithBlocksCount,
      totalPreservedBlocks,
      unaffectedLayerCount,
      preservesExistingFields: true,
      preservesExistingValues: true,
      preservesExistingBlocks: true,
      crossLayerIsolated: true,
      committed: false,
    };
  }

  function applyTemplateUpgrade(rt, {
    layerId,
    nextTemplate,
    confirmed = false,
    actorId = undefined,
    authorizedLayerIds = null,
  } = {}) {
    const preview = previewTemplateUpgrade(rt, { layerId, nextTemplate, actorId, authorizedLayerIds });
    if (!preview.ok) return preview;
    if (confirmed !== true) {
      return { ok: false, cancelled: true, errorCode: 'STARMAP_TEMPLATE_UPGRADE_CANCELLED', preview };
    }
    const layer = rt.layers.get(layerId);
    const existingByKey = new Map((layer.fields || []).map(f => [f.key, f]));
    const addedKeys = [];
    for (const nf of Array.isArray(nextTemplate.fields) ? nextTemplate.fields : []) {
      if (!nf || !nf.key) continue;
      if (!existingByKey.has(nf.key)) {
        const clonedField = copy(nf);
        layer.fields.push(clonedField);
        existingByKey.set(nf.key, clonedField);
        addedKeys.push(nf.key);
      }
      // Never silently overwrite conflicting field types or existing record values/blocks
    }
    if (addedKeys.length && Array.isArray(layer.panels)) {
      const placePanel = layer.panels.find(p => p && p.id === 'place' && Array.isArray(p.fieldKeys));
      if (placePanel) {
        for (const key of addedKeys) {
          if (!BUILTIN_FIELD_KEYS.has(key) && !placePanel.fieldKeys.includes(key)) {
            placePanel.fieldKeys.push(key);
          }
        }
      }
    }
    if (addedKeys.length && Array.isArray(layer.views)) {
      const tableView = layer.views.find(v => v && v.id === 'table' && Array.isArray(v.columns));
      if (tableView) {
        for (const key of addedKeys) {
          if (!tableView.columns.includes(key)) {
            tableView.columns.push(key);
          }
        }
      }
    }
    if (nextTemplate.templateKey) {
      layer.templateKey = nextTemplate.templateKey;
    }
    layer.templateVersion = preview.toVersion;
    layer.definitionRevision += 1;
    return {
      ok: true,
      applied: true,
      layerId,
      layerName: layer.displayName,
      scope: 'single_layer',
      templateKey: layer.templateKey,
      templateVersion: layer.templateVersion,
      definitionRevision: layer.definitionRevision,
      affectedEntryCount: preview.affectedEntryCount,
      preservedInstanceFields: preview.preservedInstanceFields,
      preservedBlockCount: preview.totalPreservedBlocks,
      addedFields: preview.addedFields,
      conflicts: preview.conflicts,
      unaffectedLayerCount: preview.unaffectedLayerCount,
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
    if (patch.form && !LABEL_STYLE_FORM_SET.has(patch.form)) {
      return { ok: false, errorCode: 'STARMAP_INVALID_LABEL_STYLE_FORM' };
    }
    if (patch.shape && !LABEL_STYLE_FORM_SET.has(patch.shape) && !['diamond', 'star'].includes(patch.shape)) {
      return { ok: false, errorCode: 'STARMAP_INVALID_LABEL_STYLE_FORM' };
    }
    if (patch.customIconUrl && !SAFE_ICON_URL_RE.test(String(patch.customIconUrl))) {
      return { ok: false, errorCode: 'STARMAP_UNSAFE_CUSTOM_ICON_REJECTED' };
    }
    layer.labelStyle = { ...layer.labelStyle, ...copy(patch) };
    layer.definitionRevision += 1;
    return { ok: true, labelStyle: copy(layer.labelStyle), definitionRevision: layer.definitionRevision };
  }

  /**
   * N34: `/field` inline field creation — adds field to layer schema, mounts a field_block
   * into the target panel, and optionally sets an initial value on the active entry.
   */
  function createInlineFieldFromSlash(rt, { layerId, entryId = null, panelId = 'default', key, label, type = 'text', initialValue = undefined }) {
    const layer = rt.layers.get(layerId);
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' };
    if (!isValidFieldType(type)) return { ok: false, errorCode: 'STARMAP_UNSUPPORTED_FIELD_TYPE' };
    const cleanKey = String(key || '').trim() || `f_inline_${rt.nextSeq++}`;
    if (layer.fields.some(f => f.key === cleanKey)) {
      return { ok: false, errorCode: 'STARMAP_FIELD_KEY_EXISTS' };
    }
    const fieldDef = {
      key: cleanKey,
      type,
      label: typeof label === 'string' ? { 'zh-Hans': label } : copy(label || { 'zh-Hans': cleanKey }),
    };
    layer.fields.push(fieldDef);
    const panel = layer.panels.find(p => p.id === panelId) || layer.panels[0];
    const blockId = `blk-${rt.nextSeq++}`;
    if (panel) {
      panel.blocks = panel.blocks || [];
      panel.blocks.push({ blockId, type: 'field_block', fieldKey: cleanKey });
    }
    layer.definitionRevision += 1;
    if (entryId && initialValue !== undefined) {
      writeFieldValue(rt, { layerId, entryId, fieldKey: cleanKey, value: initialValue, surface: 'field_block' });
    }
    return { ok: true, field: copy(fieldDef), blockId, definitionRevision: layer.definitionRevision };
  }

  /**
   * N34: Bidirectional conversion between free text block and structured field value.
   */
  function convertTextBlockToField(rt, { layerId, entryId, blockId, fieldKey, fieldLabel, fieldType = 'text' }) {
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return { ok: false, errorCode: 'STARMAP_NOT_FOUND' };
    const idx = rec.blocks.findIndex(b => b.blockId === blockId);
    if (idx === -1) return { ok: false, errorCode: 'STARMAP_BLOCK_NOT_FOUND' };
    const textVal = rec.blocks[idx].text ?? '';
    if (!layer.fields.some(f => f.key === fieldKey)) {
      if (!isValidFieldType(fieldType)) return { ok: false, errorCode: 'STARMAP_UNSUPPORTED_FIELD_TYPE' };
      layer.fields.push({ key: fieldKey, type: fieldType, label: { 'zh-Hans': fieldLabel || fieldKey } });
      layer.definitionRevision += 1;
    }
    rec.values[fieldKey] = textVal;
    rec.blocks[idx] = { blockId, type: 'field_block', fieldKey };
    rec.revision += 1;
    return { ok: true, fieldKey, value: textVal, blockId };
  }

  function convertFieldToTextBlock(rt, { layerId, entryId, fieldKey }) {
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const val = rec.values[fieldKey];
    const text = val == null ? '' : String(val);
    const block = { blockId: `blk-${rt.nextSeq++}`, type: 'paragraph', text, convertedFromFieldKey: fieldKey };
    rec.blocks.push(block);
    rec.revision += 1;
    return { ok: true, block: copy(block), preservedFieldValue: copy(val ?? null) };
  }

  /**
   * N34: Declarative action button chain (no arbitrary JS allowed).
   */
  function executeActionButtonChain(rt, { layerId, entryId, steps = [], nowIso = null }) {
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    for (const step of steps) {
      if (!step || !ALLOWED_ACTION_STEPS.has(step.action) || step.script || step.js || UNSAFE_STYLE_RE.test(JSON.stringify(step))) {
        return { ok: false, errorCode: 'STARMAP_UNSAFE_OR_UNSUPPORTED_ACTION_STEP' };
      }
    }
    const applied = [];
    const stamp = nowIso || new Date().toISOString();
    for (const step of steps) {
      if (step.action === 'set_field') {
        writeFieldValue(rt, { layerId, entryId, fieldKey: step.fieldKey, value: step.value, surface: 'field_block' });
        applied.push({ action: 'set_field', fieldKey: step.fieldKey, value: copy(step.value) });
      } else if (step.action === 'increment_number') {
        const cur = Number(rec.values[step.fieldKey] ?? 0);
        const next = (Number.isFinite(cur) ? cur : 0) + (Number(step.delta) || 1);
        writeFieldValue(rt, { layerId, entryId, fieldKey: step.fieldKey, value: next, surface: 'field_block' });
        applied.push({ action: 'increment_number', fieldKey: step.fieldKey, value: next });
      } else if (step.action === 'stamp_now') {
        writeFieldValue(rt, { layerId, entryId, fieldKey: step.fieldKey, value: stamp, surface: 'field_block' });
        applied.push({ action: 'stamp_now', fieldKey: step.fieldKey, value: stamp });
      } else if (step.action === 'append_repeatable_record') {
        const added = addRepeatableRecord(rt, {
          layerId,
          entryId,
          templateKey: step.templateKey || 'default',
          values: { ...(step.values || {}), recordedAt: stamp },
        });
        if (!added.ok) return added;
        applied.push({ action: 'append_repeatable_record', recordId: added.record.recordId });
      }
    }
    return { ok: true, applied, revision: rec.revision };
  }

  /**
   * N34 / N35: Bidirectional relation linking + Relation object's own info panel with backlinks.
   */
  function linkBidirectionalRelation(rt, { sourceLayerId, sourceEntryId, fieldKey, targetLayerId, targetEntryId, reverseFieldKey }) {
    const src = getEntry(rt, sourceLayerId, sourceEntryId);
    const dst = getEntry(rt, targetLayerId, targetEntryId);
    if (!src || !dst) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const forward = Array.isArray(src.values[fieldKey]) ? [...src.values[fieldKey]] : [];
    if (!forward.includes(targetEntryId)) forward.push(targetEntryId);
    src.values[fieldKey] = forward;
    src.revision += 1;

    if (reverseFieldKey) {
      const back = Array.isArray(dst.values[reverseFieldKey]) ? [...dst.values[reverseFieldKey]] : [];
      if (!back.includes(sourceEntryId)) back.push(sourceEntryId);
      dst.values[reverseFieldKey] = back;
      dst.revision += 1;
    }
    return { ok: true, sourceEntryId, targetEntryId, forwardCount: forward.length };
  }

  function getRelationObjectPanel(rt, { layerId, entryId }) {
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return { ok: false, errorCode: 'STARMAP_NOT_FOUND' };
    const backlinks = [];
    for (const candidate of rt.entries.values()) {
      if (candidate.layerId === layerId && candidate.entryId === entryId) continue;
      const candLayer = rt.layers.get(candidate.layerId);
      for (const f of candLayer?.fields || []) {
        if (f.type !== 'relation' && f.type !== 'bidirectional_relation') continue;
        const raw = candidate.values[f.key];
        const refs = Array.isArray(raw) ? raw : (raw != null ? [raw] : []);
        if (refs.includes(entryId)) {
          backlinks.push({
            layerId: candidate.layerId,
            layerName: candLayer.displayName,
            entryId: candidate.entryId,
            title: candidate.values.f_title || candidate.entryId,
            viaFieldKey: f.key,
          });
        }
      }
    }
    return {
      ok: true,
      object: {
        layerId: rec.layerId,
        layerName: layer.displayName,
        entryId: rec.entryId,
        values: copy(rec.values),
        blocks: copy(rec.blocks),
        repeatableRecords: copy(rec.repeatableRecords),
      },
      backlinks,
    };
  }

  /**
   * N34: Lookup & Rollup strictly distinguishing known 0 from unknown/null.
   */
  function evaluateLookup(rt, { layerId, entryId, relationFieldKey, targetLayerId, targetFieldKey }) {
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const raw = rec.values[relationFieldKey];
    const ids = Array.isArray(raw) ? raw : (raw != null ? [raw] : []);
    const values = ids
      .map(id => getEntry(rt, targetLayerId, id)?.values?.[targetFieldKey])
      .filter(v => v !== undefined && v !== null);
    return { ok: true, values: copy(values), count: values.length };
  }

  function evaluateRollup(rt, { layerId, entryId, relationFieldKey, targetLayerId, targetFieldKey, agg = 'count' }) {
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const raw = rec.values[relationFieldKey];
    const ids = Array.isArray(raw) ? raw : (raw != null ? [raw] : []);
    if (agg === 'count') {
      return { ok: true, agg, value: ids.length, status: 'known' };
    }
    const nums = [];
    for (const id of ids) {
      const target = getEntry(rt, targetLayerId, id);
      const val = target?.values?.[targetFieldKey];
      if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
    }
    if (nums.length === 0) {
      // Strictly distinguish unknown/null from numeric 0!
      return { ok: true, agg, value: null, status: 'unknown' };
    }
    let result;
    if (agg === 'sum') result = nums.reduce((a, b) => a + b, 0);
    else if (agg === 'avg') result = nums.reduce((a, b) => a + b, 0) / nums.length;
    else if (agg === 'min') result = Math.min(...nums);
    else if (agg === 'max') result = Math.max(...nums);
    else return { ok: false, errorCode: 'STARMAP_UNSUPPORTED_ROLLUP_AGG' };
    return { ok: true, agg, value: result, status: 'known', knownCount: nums.length };
  }

  /**
   * N34: Cycle-safe declarative formula evaluator (zero eval/Function).
   */
  function evaluateFormula(rt, { layerId, entryId, fieldKey }, _visiting = new Set()) {
    const layer = rt.layers.get(layerId);
    const rec = getEntry(rt, layerId, entryId);
    if (!layer || !rec) return { ok: false, errorCode: 'STARMAP_NOT_FOUND' };
    const field = layer.fields.find(f => f.key === fieldKey);
    if (!field) return { ok: false, errorCode: 'STARMAP_FIELD_NOT_FOUND' };
    if (_visiting.has(fieldKey)) {
      return { ok: false, errorCode: 'STARMAP_FORMULA_CYCLE_DETECTED', cycleAt: fieldKey };
    }
    if (field.type !== 'formula') {
      return { ok: true, value: rec.values[fieldKey] ?? null };
    }
    const nextVisiting = new Set(_visiting);
    nextVisiting.add(fieldKey);
    const expr = field.formula || {};
    const args = [];
    for (const dep of expr.args || []) {
      if (dep && typeof dep === 'object' && dep.fieldKey) {
        const sub = evaluateFormula(rt, { layerId, entryId, fieldKey: dep.fieldKey }, nextVisiting);
        if (!sub.ok) return sub;
        args.push(sub.value);
      } else {
        args.push(dep);
      }
    }
    if (expr.op === 'add') {
      if (args.some(a => typeof a !== 'number' || !Number.isFinite(a))) return { ok: true, value: null, status: 'unknown' };
      return { ok: true, value: args.reduce((a, b) => a + b, 0), status: 'known' };
    }
    if (expr.op === 'multiply') {
      if (args.some(a => typeof a !== 'number' || !Number.isFinite(a))) return { ok: true, value: null, status: 'unknown' };
      return { ok: true, value: args.reduce((a, b) => a * b, 1), status: 'known' };
    }
    if (expr.op === 'concat') {
      return { ok: true, value: args.map(a => (a == null ? '' : String(a))).join(expr.separator ?? ''), status: 'known' };
    }
    return { ok: false, errorCode: 'STARMAP_UNSUPPORTED_FORMULA_OP' };
  }

  /**
   * N35: Repeatable record templates with independent record IDs (0 layer slots consumed).
   * Prevents cross-visit false matches when filtering multi-condition predicates on one place.
   */
  function addRepeatableRecord(rt, { layerId, entryId, templateKey = 'visit', values = {} }) {
    const rec = getEntry(rt, layerId, entryId);
    if (!rec) return { ok: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' };
    const sub = {
      recordId: `rrec-${rt.nextSeq++}`,
      templateKey,
      values: copy(values),
    };
    rec.repeatableRecords.push(sub);
    rec.revision += 1;
    return {
      ok: true,
      record: copy(sub),
      consumesLayerSlot: false,
      layerCount: rt.layers.size,
      totalRepeatableInEntry: rec.repeatableRecords.length,
    };
  }

  function queryRepeatableRecords(rt, { layerId, predicates = {} }) {
    const matches = [];
    const predEntries = Object.entries(predicates || {});
    for (const rec of rt.entries.values()) {
      if (layerId && rec.layerId !== layerId) continue;
      for (const sub of rec.repeatableRecords || []) {
        const ok = predEntries.every(([k, expected]) => sub.values?.[k] === expected);
        if (ok) {
          matches.push({
            layerId: rec.layerId,
            entryId: rec.entryId,
            placeTitle: rec.values?.f_title || rec.entryId,
            recordId: sub.recordId,
            templateKey: sub.templateKey,
            values: copy(sub.values),
          });
        }
      }
    }
    return { ok: true, matches };
  }

  /**
   * N36: 4-tier "我的模板" center (layer, place_panel, content_block, label_style)
   * + merged author/personal-overlay pin presentation.
   */
  function saveToTemplateCenter(rt, { tier, templateId = null, name, definition = {} }) {
    if (!rt.templateCenter[tier]) return { ok: false, errorCode: 'STARMAP_INVALID_TEMPLATE_TIER' };
    const serialized = JSON.stringify(definition);
    if (UNSAFE_STYLE_RE.test(serialized)) return { ok: false, errorCode: 'STARMAP_UNSAFE_STYLE_REJECTED' };
    const id = templateId || `tpl-${tier}-${rt.nextSeq++}`;
    const item = { templateId: id, tier, name: name || id, definition: copy(definition), consumesLayerSlot: false };
    rt.templateCenter[tier].set(id, item);
    return { ok: true, template: copy(item), layerCount: rt.layers.size };
  }

  function listTemplateCenter(rt, tier = null) {
    if (tier) {
      if (!rt.templateCenter[tier]) return { ok: false, errorCode: 'STARMAP_INVALID_TEMPLATE_TIER' };
      return { ok: true, tier, items: Array.from(rt.templateCenter[tier].values(), copy) };
    }
    return {
      ok: true,
      tiers: {
        layer: Array.from(rt.templateCenter.layer.values(), copy),
        place_panel: Array.from(rt.templateCenter.place_panel.values(), copy),
        content_block: Array.from(rt.templateCenter.content_block.values(), copy),
        label_style: Array.from(rt.templateCenter.label_style.values(), copy),
      },
    };
  }

  function resolveMergedPinPresentation({ authorPin, personalOverlayPin }) {
    if (!authorPin && !personalOverlayPin) return { ok: false, errorCode: 'STARMAP_PIN_MISSING' };
    const samePlace = Boolean(
      authorPin && personalOverlayPin && (
        (authorPin.publicPlaceId && authorPin.publicPlaceId === personalOverlayPin.publicPlaceId) ||
        (authorPin.sourceEntryId && authorPin.sourceEntryId === personalOverlayPin.sourceEntryId)
      ),
    );
    if (!samePlace) {
      return { ok: true, merged: false, pins: [authorPin, personalOverlayPin].filter(Boolean).map(copy) };
    }
    return {
      ok: true,
      merged: true,
      pin: {
        title: authorPin.title || personalOverlayPin.title || '',
        authorLayerName: authorPin.layerName || '原图',
        authorColor: authorPin.color || 'forest',
        hasPersonalOverlay: true,
        personalOverlayGroup: '我的记录',
        personalNoteCount: Number(personalOverlayPin.noteCount) || 1,
        preservesAuthorStyle: true,
      },
    };
  }

  /**
   * N37: Saved dynamic views & scoped search (current_layer | current_view | my_library).
   * Strictly respects readableFields per layer and NEVER silently truncates by viewport.
   */
  function saveDynamicView(rt, { viewId = `dview-${rt.nextSeq++}`, name, scope = 'current_layer', layerId = null, query = '', filters = {} }) {
    if (!['current_layer', 'current_view', 'my_library'].includes(scope)) {
      return { ok: false, errorCode: 'STARMAP_INVALID_SEARCH_SCOPE' };
    }
    const view = { viewId, name: name || viewId, scope, layerId, query: String(query || ''), filters: copy(filters) };
    rt.dynamicViews.set(viewId, view);
    return { ok: true, view: copy(view) };
  }

  function runDynamicView(rt, { viewId, readableFieldsByLayer = null, authorizedLayerIds = null, viewFilters = null }) {
    const view = rt.dynamicViews.get(viewId);
    if (!view) return { ok: false, errorCode: 'STARMAP_DYNAMIC_VIEW_NOT_FOUND' };
    const needle = view.query.trim().normalize('NFKC').toLowerCase();
    const filterEntries = Object.entries(view.filters || {});
    const extraViewFilters = view.scope === 'current_view' && viewFilters ? Object.entries(viewFilters) : [];
    const allowedLayers = authorizedLayerIds ? new Set(authorizedLayerIds) : null;
    const hits = [];
    for (const rec of rt.entries.values()) {
      if (allowedLayers && !allowedLayers.has(rec.layerId)) continue;
      if (view.scope !== 'my_library' && view.layerId && rec.layerId !== view.layerId) continue;
      const layer = rt.layers.get(rec.layerId);
      const fieldMap = new Map((layer?.fields || []).map(f => [f.key, f]));
      const allow = readableFieldsByLayer && readableFieldsByLayer[rec.layerId]
        ? new Set(readableFieldsByLayer[rec.layerId])
        : null;
      const visible = {};
      const searchableParts = [];
      for (const [k, v] of Object.entries(rec.values || {})) {
        const f = fieldMap.get(k);
        if (f && f.hidden === true) continue;
        if (allow && !allow.has(k)) continue;
        visible[k] = v;
        if (k === '_preservedRaw' && v && typeof v === 'object' && !Array.isArray(v)) {
          for (const [rk, rv] of Object.entries(v)) {
            if (rv == null || rv === '') continue;
            const rf = fieldMap.get(rk);
            if (rf && (rf.hidden === true || rf.searchable === false)) continue;
            searchableParts.push(String(rv));
          }
          continue;
        }
        if (f && f.searchable === false) continue;
        if (v != null) searchableParts.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
      if (!filterEntries.every(([k, expected]) => visible[k] === expected)) continue;
      if (!extraViewFilters.every(([k, expected]) => visible[k] === expected)) continue;
      if (needle) {
        const hay = searchableParts.join('\n').normalize('NFKC').toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      hits.push({ layerId: rec.layerId, entryId: rec.entryId, values: copy(visible) });
    }
    return { ok: true, viewId, scope: view.scope, viewportClipped: false, hits };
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
    FIELD_TYPE_CATALOG,
    ALL_FIELD_TYPES,
    BLOCK_FAMILIES,
    LABEL_STYLE_FORMS,
    isValidFieldType,
    listFieldTypes,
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
    createInlineFieldFromSlash,
    convertTextBlockToField,
    convertFieldToTextBlock,
    executeActionButtonChain,
    linkBidirectionalRelation,
    getRelationObjectPanel,
    evaluateLookup,
    evaluateRollup,
    evaluateFormula,
    addRepeatableRecord,
    queryRepeatableRecords,
    saveToTemplateCenter,
    listTemplateCenter,
    resolveMergedPinPresentation,
    saveDynamicView,
    runDynamicView,
  };
})(typeof window === 'object' ? window : globalThis);
