/**
 * StarMap Core Local Agent MCP (JSON-RPC 2.0) & Workspace Adapter (MIT Offline Core).
 *
 * Enables free and community users to connect their own Agent / model locally via MCP or CLI
 * without requiring an account, network access, or hosted AI services (N15, N16):
 * - Exposes: list_layers, describe_layer, search_records, preview_changes, apply_changes, verify_records
 * - Strictly enforces local grant boundaries (allowedLayers, allowedFieldsByLayer, readOnlyLayers, live revocation)
 * - Never calls network services; explicitly rejects hosted-only actions (`official_ai`, `hosted_automation`)
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const copy = value => JSON.parse(JSON.stringify(value))
const fold = value => String(value ?? '').normalize('NFKC').toLowerCase()
const BRIDGE_HELPER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'starmap-sqlite-bridge.py')
const VALID_GRANT_OPS = new Set(['read', 'write_field'])

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function parseTimestampMs(raw) {
  if (raw instanceof Date) {
    const ms = raw.getTime()
    return Number.isFinite(ms) && ms > 0 ? ms : NaN
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : NaN
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return NaN
    if (/^\d+$/.test(trimmed)) {
      const asNum = Number(trimmed)
      return Number.isFinite(asNum) && asNum > 0 ? asNum : NaN
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN
  }
  return NaN
}

function parsePositiveDurationMs(raw, scale = 1) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return NaN
  const ms = raw * scale
  return Number.isFinite(ms) && ms > 0 ? ms : NaN
}

function parseFieldAllowMap(rawMap) {
  if (rawMap === undefined) return { ok: true, map: new Map() }
  if (!isPlainObject(rawMap)) return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  const map = new Map()
  for (const [layerId, fields] of Object.entries(rawMap)) {
    if (!layerId || !Array.isArray(fields)) return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
    const set = new Set()
    for (const f of fields) {
      if (typeof f !== 'string' || !f.trim() || f.trim() === '*') {
        return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      set.add(f.trim())
    }
    map.set(layerId, set)
  }
  return { ok: true, map }
}

export function normalizeLocalGrant(rawGrant) {
  if (rawGrant === null || rawGrant === undefined) {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_REQUIRED' }
  }
  if (!isPlainObject(rawGrant)) {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  }
  if (rawGrant.revoked !== undefined && typeof rawGrant.revoked !== 'boolean') {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  }
  if (rawGrant.grantId !== undefined && (typeof rawGrant.grantId !== 'string' || !rawGrant.grantId.trim())) {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  }

  // Layers: missing allowedLayers NEVER defaults to the whole workspace!
  const allowedLayers = new Set()
  if (rawGrant.allowedLayers !== undefined) {
    if (!Array.isArray(rawGrant.allowedLayers)) {
      return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
    }
    for (const lid of rawGrant.allowedLayers) {
      if (typeof lid !== 'string' || !lid.trim() || lid.trim() === '*') {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      allowedLayers.add(lid.trim())
    }
  }

  const readOnlyLayers = new Set()
  if (rawGrant.readOnlyLayers !== undefined) {
    if (!Array.isArray(rawGrant.readOnlyLayers)) {
      return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
    }
    for (const lid of rawGrant.readOnlyLayers) {
      if (typeof lid !== 'string' || !lid.trim()) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      readOnlyLayers.add(lid.trim())
    }
  }

  // Operations: missing allowedOps NEVER grants write_field (read-only fallback preserves existing read-only grants).
  const allowedOps = new Set()
  if (rawGrant.allowedOps === undefined) {
    allowedOps.add('read')
  } else {
    if (!Array.isArray(rawGrant.allowedOps)) {
      return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
    }
    for (const op of rawGrant.allowedOps) {
      if (typeof op !== 'string' || !VALID_GRANT_OPS.has(op)) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      allowedOps.add(op)
    }
  }

  const writeFieldsRes = parseFieldAllowMap(rawGrant.allowedFieldsByLayer)
  if (!writeFieldsRes.ok) return { valid: false, errorCode: writeFieldsRes.errorCode }
  const readFieldsRes = parseFieldAllowMap(rawGrant.readableFieldsByLayer)
  if (!readFieldsRes.ok) return { valid: false, errorCode: readFieldsRes.errorCode }

  // Expiry: support expiresAt / equivalent epoch ms AND explicit start + duration.
  // A relative duration without a fixed start timestamp is rejected so restarts/retries can never extend expiry.
  const EXPLICIT_EXPIRY_KEYS = ['expiresAt', 'expiresAtMs', 'expiryMs', 'expMs', 'validUntil', 'validUntilMs']
  const DURATION_KEY_SCALES = [
    ['ttlMs', 1],
    ['durationMs', 1],
    ['maxDurationMs', 1],
    ['expiresInMs', 1],
    ['validForMs', 1],
    ['lifetimeMs', 1],
    ['ttlSeconds', 1000],
    ['ttlSec', 1000],
    ['durationSeconds', 1000],
    ['durationSec', 1000],
    ['expiresInSeconds', 1000],
    ['expiresInSec', 1000],
    ['validForSeconds', 1000],
    ['validForSec', 1000],
    ['lifetimeSeconds', 1000],
    ['ttlMinutes', 60 * 1000],
    ['ttlMin', 60 * 1000],
    ['durationMinutes', 60 * 1000],
    ['durationMin', 60 * 1000],
    ['expiresInMinutes', 60 * 1000],
    ['expiresInMin', 60 * 1000],
    ['validForMinutes', 60 * 1000],
    ['validForMin', 60 * 1000],
    ['lifetimeMinutes', 60 * 1000],
    ['ttlHours', 60 * 60 * 1000],
    ['ttlHr', 60 * 60 * 1000],
    ['durationHours', 60 * 60 * 1000],
    ['durationHr', 60 * 60 * 1000],
    ['expiresInHours', 60 * 60 * 1000],
    ['expiresInHr', 60 * 60 * 1000],
    ['validForHours', 60 * 60 * 1000],
    ['validForHr', 60 * 60 * 1000],
    ['lifetimeHours', 60 * 60 * 1000],
    ['ttlDays', 24 * 60 * 60 * 1000],
    ['durationDays', 24 * 60 * 60 * 1000],
    ['expiresInDays', 24 * 60 * 60 * 1000],
    ['validForDays', 24 * 60 * 60 * 1000],
    ['lifetimeDays', 24 * 60 * 60 * 1000],
  ]
  const handledExpiryKeys = new Set([
    ...EXPLICIT_EXPIRY_KEYS,
    ...DURATION_KEY_SCALES.map(([k]) => k),
  ])
  for (const key of Object.keys(rawGrant)) {
    if (
      !handledExpiryKeys.has(key) &&
      rawGrant[key] !== undefined &&
      rawGrant[key] !== null &&
      /^(expires?At|expiresIn|expiry|expMs|validUntil|ttl|duration|maxDuration|validFor|lifetime)/i.test(key)
    ) {
      return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
    }
  }

  const explicitExpiryValues = []
  for (const key of EXPLICIT_EXPIRY_KEYS) {
    if (rawGrant[key] !== undefined && rawGrant[key] !== null) {
      const parsed = parseTimestampMs(rawGrant[key])
      if (!Number.isFinite(parsed)) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      explicitExpiryValues.push(parsed)
    }
  }

  const anchorValues = []
  const notBeforeValues = []
  for (const key of ['issuedAt', 'issuedAtMs', 'createdAt', 'createdAtMs', 'grantedAt', 'grantedAtMs']) {
    if (rawGrant[key] !== undefined && rawGrant[key] !== null) {
      const parsed = parseTimestampMs(rawGrant[key])
      if (!Number.isFinite(parsed)) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      anchorValues.push(parsed)
    }
  }
  for (const key of ['startsAt', 'startsAtMs', 'notBefore', 'notBeforeMs', 'validFrom', 'validFromMs']) {
    if (rawGrant[key] !== undefined && rawGrant[key] !== null) {
      const parsed = parseTimestampMs(rawGrant[key])
      if (!Number.isFinite(parsed)) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      anchorValues.push(parsed)
      notBeforeValues.push(parsed)
    }
  }
  const durationAnchorMs = anchorValues.length ? Math.min(...anchorValues) : null
  const notBeforeMs = notBeforeValues.length ? Math.max(...notBeforeValues) : null

  const durationValues = []
  for (const [key, scale] of DURATION_KEY_SCALES) {
    if (rawGrant[key] !== undefined && rawGrant[key] !== null) {
      const parsed = parsePositiveDurationMs(rawGrant[key], scale)
      if (!Number.isFinite(parsed)) {
        return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
      }
      durationValues.push(parsed)
    }
  }

  if (durationValues.length > 0 && durationAnchorMs === null) {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  }

  let expiresAtMs = explicitExpiryValues.length ? Math.min(...explicitExpiryValues) : null
  if (durationValues.length > 0 && durationAnchorMs !== null) {
    const computedExpiry = durationAnchorMs + Math.min(...durationValues)
    expiresAtMs = expiresAtMs === null ? computedExpiry : Math.min(expiresAtMs, computedExpiry)
  }
  if (notBeforeMs !== null && expiresAtMs !== null && expiresAtMs < notBeforeMs) {
    return { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID' }
  }

  return {
    valid: true,
    grantId: rawGrant.grantId ? rawGrant.grantId.trim() : 'local-grant',
    allowedLayers,
    readOnlyLayers,
    allowedFieldsByLayer: writeFieldsRes.map,
    readableFieldsByLayer: readFieldsRes.map,
    allowedOps,
    revoked: Boolean(rawGrant.revoked),
    notBeforeMs,
    expiresAtMs,
  }
}

export function readGrantFile(grantPath) {
  if (!grantPath || typeof grantPath !== 'string') {
    return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REQUIRED' }
  }
  const absPath = path.resolve(grantPath)
  let rawText
  try {
    rawText = fs.readFileSync(absPath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REQUIRED' }
    }
    return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID', message: err?.message }
  }
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID', message: err?.message }
  }
  const normalized = normalizeLocalGrant(parsed)
  if (!normalized.valid) return { ok: false, errorCode: normalized.errorCode }
  return { ok: true, grant: parsed, normalized, rawText }
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return '[' + value.map(item => (
      item === undefined || typeof item === 'function' || typeof item === 'symbol' ? 'null' : stableJson(item)
    )).join(',') + ']'
  }
  const keys = Object.keys(value)
    .filter(k => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol')
    .sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}'
}

function buildIdempotencyKey(batchId, opId) {
  return JSON.stringify([batchId, opId])
}

function buildOpFingerprint(op) {
  const canonical = stableJson({
    kind: op.kind || 'write_field',
    layerId: op.layerId || '',
    entryId: op.entryId || '',
    fieldKey: op.fieldKey || '',
    value: op.value === undefined ? null : copy(op.value),
  })
  return 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export const MCP_PROTOCOL_VERSION = '2025-03-26'

export const LOCAL_MCP_TOOLS = Object.freeze([
  {
    name: 'starmap_list_layers',
    description: 'List local StarMap layers authorized for this Agent grant.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'starmap_describe_layer',
    description: 'Read field definitions, views, and panel layout for an authorized layer.',
    inputSchema: {
      type: 'object',
      required: ['layerId'],
      properties: { layerId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'starmap_search_records',
    description: 'Search records within the current layer, current view, or explicitly across authorized layers ("my_library").',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['current', 'current_layer', 'current_view', 'my_library'], default: 'current' },
        layerId: { type: 'string' },
        query: { type: 'string', default: '' },
        filter: { type: 'string', default: 'all' },
        viewFilter: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'starmap_preview_changes',
    description: 'Validate a batch of field updates against grant and layer policies without writing.',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: {
        batchId: { type: 'string' },
        operations: { type: 'array', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'starmap_apply_changes',
    description: 'Apply authorized field updates with per-step grant, expiry, revocation, and idempotency checks.',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: {
        batchId: { type: 'string' },
        operations: { type: 'array', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'starmap_verify_records',
    description: 'Read back committed values and revisions for authorized entries.',
    inputSchema: {
      type: 'object',
      required: ['layerId', 'entryIds'],
      properties: {
        layerId: { type: 'string' },
        entryIds: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
  },
])

export function createLocalAgentHost({
  workspace,
  grant = null,
  grantPath = null,
  grantProvider = null,
  onPersist = null,
  now = () => Date.now(),
}) {
  if (!workspace || !Array.isArray(workspace.layers) || !Array.isArray(workspace.entries)) {
    throw new Error('STARMAP_INVALID_LOCAL_WORKSPACE')
  }

  let staticGrantInput = grant
  let useDynamicProvider = typeof grantProvider === 'function'
  let dynamicGrantPath = !useDynamicProvider && grantPath ? path.resolve(grantPath) : null
  let lastDynamicSnapshot = null
  let localRevoked = false
  const localRevokedLayers = new Set()
  const localReadOnlyOverrides = new Map()
  let activeGrant = { valid: false, errorCode: 'STARMAP_AGENT_GRANT_REQUIRED' }

  function getCurrentNowMs() {
    if (typeof now === 'function') {
      const val = Number(now())
      if (Number.isFinite(val)) return val
    }
    return Date.now()
  }

  function applyLocalOverrides(norm) {
    if (!norm || !norm.valid) return norm || { valid: false, errorCode: 'STARMAP_AGENT_GRANT_REQUIRED' }
    const allowedLayers = new Set(norm.allowedLayers)
    for (const lid of localRevokedLayers) allowedLayers.delete(lid)
    const readOnlyLayers = new Set(norm.readOnlyLayers)
    for (const [lid, ro] of localReadOnlyOverrides.entries()) {
      if (ro) readOnlyLayers.add(lid)
      else readOnlyLayers.delete(lid)
    }
    return {
      ...norm,
      allowedLayers,
      readOnlyLayers,
      revoked: Boolean(norm.revoked || localRevoked),
    }
  }

  function refreshGrant() {
    if (useDynamicProvider) {
      let raw
      try {
        raw = grantProvider()
      } catch (err) {
        lastDynamicSnapshot = null
        activeGrant = { valid: false, errorCode: 'STARMAP_AGENT_GRANT_INVALID', message: err?.message }
        return activeGrant
      }
      const snapshot = stableJson(raw === undefined ? null : raw)
      if (lastDynamicSnapshot !== null && snapshot !== lastDynamicSnapshot) {
        localRevoked = false
        localRevokedLayers.clear()
        localReadOnlyOverrides.clear()
      }
      lastDynamicSnapshot = snapshot
      activeGrant = applyLocalOverrides(normalizeLocalGrant(raw))
      return activeGrant
    }
    if (dynamicGrantPath) {
      const loaded = readGrantFile(dynamicGrantPath)
      if (!loaded.ok) {
        lastDynamicSnapshot = null
        activeGrant = {
          valid: false,
          errorCode: loaded.errorCode,
          ...(loaded.message ? { message: loaded.message } : {}),
        }
        return activeGrant
      }
      const snapshot = loaded.rawText
      if (lastDynamicSnapshot !== null && snapshot !== lastDynamicSnapshot) {
        localRevoked = false
        localRevokedLayers.clear()
        localReadOnlyOverrides.clear()
      }
      lastDynamicSnapshot = snapshot
      activeGrant = applyLocalOverrides(loaded.normalized)
      return activeGrant
    }
    activeGrant = applyLocalOverrides(normalizeLocalGrant(staticGrantInput))
    return activeGrant
  }

  refreshGrant()

  function checkGrantActive() {
    if (!activeGrant || !activeGrant.valid) {
      return {
        ok: false,
        errorCode: activeGrant?.errorCode || 'STARMAP_AGENT_GRANT_REQUIRED',
      }
    }
    if (activeGrant.revoked) {
      return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REVOKED' }
    }
    const currentMs = getCurrentNowMs()
    if (activeGrant.notBeforeMs !== null && currentMs < activeGrant.notBeforeMs) {
      return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_NOT_YET_VALID' }
    }
    if (activeGrant.expiresAtMs !== null && currentMs >= activeGrant.expiresAtMs) {
      return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_EXPIRED' }
    }
    return { ok: true }
  }

  function revoke() {
    localRevoked = true
    refreshGrant()
    return { ok: true, grantId: activeGrant?.grantId || 'local-grant', revoked: true }
  }

  function revokeLayer(layerId) {
    localRevokedLayers.add(layerId)
    refreshGrant()
    return { ok: true, grantId: activeGrant?.grantId || 'local-grant', revokedLayerId: layerId }
  }

  function setLayerReadOnly(layerId, readOnly = true) {
    localReadOnlyOverrides.set(layerId, Boolean(readOnly))
    refreshGrant()
  }

  function reauthorize(nextGrant) {
    useDynamicProvider = false
    dynamicGrantPath = null
    lastDynamicSnapshot = null
    staticGrantInput = nextGrant
    localRevoked = false
    localRevokedLayers.clear()
    localReadOnlyOverrides.clear()
    refreshGrant()
    const status = checkGrantActive()
    if (!status.ok) return status
    return { ok: true, grantId: activeGrant.grantId }
  }

  function getLayer(layerId) {
    return workspace.layers.find(l => l.layerId === layerId) || null
  }

  function getReadableFieldSet(layerId) {
    return activeGrant?.readableFieldsByLayer?.get(layerId) || null
  }

  function checkReadLayer(layerId) {
    const active = checkGrantActive()
    if (!active.ok) return active
    if (!activeGrant.allowedOps.has('read')) return { ok: false, errorCode: 'STARMAP_AGENT_READ_NOT_GRANTED' }
    if (!layerId || !activeGrant.allowedLayers.has(layerId)) return { ok: false, errorCode: 'STARMAP_AGENT_LAYER_NOT_GRANTED' }
    const layer = getLayer(layerId)
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' }
    return { ok: true, layer }
  }

  function checkOperation(op) {
    const active = checkGrantActive()
    if (!active.ok) return { allowed: false, errorCode: active.errorCode }
    if (!isPlainObject(op)) {
      return { allowed: false, errorCode: 'STARMAP_UNSUPPORTED_AGENT_OP' }
    }
    if (op.kind === 'official_ai' || op.kind === 'hosted_automation') {
      return { allowed: false, errorCode: 'STARMAP_HOSTED_SERVICE_UNAVAILABLE_IN_CORE' }
    }
    if (op.kind === 'create_share_link' || op.kind === 'export_attachment') {
      return { allowed: false, errorCode: 'STARMAP_AGENT_ACTION_FORBIDDEN' }
    }
    if (op.kind !== 'write_field') {
      return { allowed: false, errorCode: 'STARMAP_UNSUPPORTED_AGENT_OP' }
    }
    if (!activeGrant.allowedOps.has('write_field')) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_WRITE_NOT_GRANTED' }
    }
    if (!op.layerId || !activeGrant.allowedLayers.has(op.layerId)) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_LAYER_NOT_GRANTED' }
    }
    const layer = getLayer(op.layerId)
    if (!layer) return { allowed: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' }
    if (layer.readOnly || activeGrant.readOnlyLayers.has(op.layerId)) {
      return { allowed: false, errorCode: 'STARMAP_LAYER_READ_ONLY' }
    }
    const fieldAllow = activeGrant.allowedFieldsByLayer.get(op.layerId)
    if (!fieldAllow || typeof op.fieldKey !== 'string' || !fieldAllow.has(op.fieldKey)) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_FIELD_NOT_GRANTED' }
    }
    if (!Object.prototype.hasOwnProperty.call(op, 'value') || op.value === undefined) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_VALUE_REQUIRED' }
    }
    try {
      const serialized = JSON.stringify(op.value)
      if (serialized === undefined) {
        return { allowed: false, errorCode: 'STARMAP_AGENT_VALUE_INVALID' }
      }
    } catch (_) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_VALUE_INVALID' }
    }
    const entry = workspace.entries.find(e => e.layerId === op.layerId && e.entryId === op.entryId)
    if (!entry) return { allowed: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' }
    return { allowed: true, entry }
  }

  function listLayers() {
    refreshGrant()
    const active = checkGrantActive()
    if (!active.ok) return active
    if (!activeGrant.allowedOps.has('read')) return { ok: false, errorCode: 'STARMAP_AGENT_READ_NOT_GRANTED' }
    const layers = workspace.layers
      .filter(l => activeGrant.allowedLayers.has(l.layerId))
      .map(l => {
        const readableSet = getReadableFieldSet(l.layerId)
        const visibleFields = (l.fields || []).filter(
          f => f.hidden !== true && (!readableSet || readableSet.has(f.key)),
        )
        return {
          layerId: l.layerId,
          displayName: l.displayName || l.layerId,
          readOnly: Boolean(l.readOnly || activeGrant.readOnlyLayers.has(l.layerId)),
          fieldCount: visibleFields.length,
        }
      })
    return { ok: true, layers }
  }

  function describeLayer({ layerId } = {}) {
    refreshGrant()
    const check = checkReadLayer(layerId)
    if (!check.ok) return check
    const readableSet = getReadableFieldSet(layerId)
    const layerCopy = copy(check.layer)
    if (Array.isArray(layerCopy.fields)) {
      layerCopy.fields = layerCopy.fields.filter(
        f => f.hidden !== true && (!readableSet || readableSet.has(f.key)),
      )
    }
    return { ok: true, layer: layerCopy }
  }

  function searchRecords({ scope = 'current', layerId = null, query = '', filter = 'all', viewFilter = null } = {}) {
    refreshGrant()
    const active = checkGrantActive()
    if (!active.ok) return active
    if (!activeGrant.allowedOps.has('read')) return { ok: false, errorCode: 'STARMAP_AGENT_READ_NOT_GRANTED' }
    const term = fold(String(query || '').trim())
    const normalizedScope = scope === 'current' ? 'current_layer' : scope
    let targetLayers
    if (normalizedScope === 'my_library') {
      targetLayers = workspace.layers.filter(l => activeGrant.allowedLayers.has(l.layerId))
    } else {
      if (!layerId || !activeGrant.allowedLayers.has(layerId)) {
        return { ok: false, errorCode: 'STARMAP_AGENT_LAYER_NOT_GRANTED' }
      }
      const layer = getLayer(layerId)
      if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' }
      targetLayers = [layer]
    }

    const hits = []
    for (const layer of targetLayers) {
      const readableSet = getReadableFieldSet(layer.layerId)
      const fieldMap = new Map((layer.fields || []).map(f => [f.key, f]))
      const hiddenKeys = new Set((layer.fields || []).filter(f => f.hidden === true).map(f => f.key))
      const nonSearchableKeys = new Set(
        (layer.fields || [])
          .filter(f => f.searchable === false || f.hidden === true || (readableSet && !readableSet.has(f.key)))
          .map(f => f.key),
      )
      const searchableKeys = new Set(
        (layer.fields || [])
          .filter(f => f.searchable !== false && !f.hidden && (!readableSet || readableSet.has(f.key)))
          .map(f => f.key),
      )
      // Legacy fallback: include f_title when not declared as hidden or searchable:false
      if (!fieldMap.has('f_title') && (!readableSet || readableSet.has('f_title'))) {
        searchableKeys.add('f_title')
      }

      for (const entry of workspace.entries) {
        if (entry.layerId !== layer.layerId) continue
        const values = entry.values || {}
        if (normalizedScope === 'current_view') {
          if (filter && filter !== 'all') {
            const pt = values.f_point
            const placed = pt && typeof pt.lat === 'number' && typeof pt.lon === 'number'
            const rawStatus = String(values.f_status || 'visited').toLowerCase()
            const state = !placed ? 'unplaced' : (['visited', 'reviewed', 'revisit'].includes(rawStatus) ? 'visited' : 'wishlist')
            if (state !== filter) continue
          }
          if (viewFilter && typeof viewFilter === 'object') {
            const okView = Object.entries(viewFilter).every(([k, expected]) => {
              if (hiddenKeys.has(k) || (readableSet && !readableSet.has(k))) return false
              return values[k] === expected
            })
            if (!okView) continue
          }
        }
        const hayParts = []
        for (const k of searchableKeys) {
          if (hiddenKeys.has(k) || values[k] == null) continue
          const f = fieldMap.get(k)
          const rawVal = values[k]
          if (f && f.type === 'select' && Array.isArray(f.options)) {
            const opt = f.options.find(o => String(typeof o === 'object' ? o.id : o) === String(rawVal))
            hayParts.push(opt ? (typeof opt === 'object' ? (opt.label?.['zh-Hans'] || opt.label?.en || opt.label || String(opt.id)) : String(opt)) : String(rawVal))
          } else if (typeof rawVal === 'boolean') {
            hayParts.push(rawVal ? '是' : '否', String(rawVal))
          } else {
            hayParts.push(typeof rawVal === 'object' ? JSON.stringify(rawVal) : String(rawVal))
          }
        }
        const preserved = values._preservedRaw
        if (preserved && typeof preserved === 'object' && !Array.isArray(preserved) && (!readableSet || readableSet.has('_preservedRaw'))) {
          for (const [pk, pv] of Object.entries(preserved)) {
            if (pv == null || pv === '' || nonSearchableKeys.has(pk)) continue
            hayParts.push(String(pv))
          }
        }
        if (!term || fold(hayParts.join('\n')).includes(term)) {
          const visibleValues = {}
          for (const [k, v] of Object.entries(values)) {
            if (hiddenKeys.has(k)) continue
            if (readableSet && !readableSet.has(k)) continue
            visibleValues[k] = copy(v)
          }
          hits.push({
            layerId: layer.layerId,
            layerName: layer.displayName || layer.layerId,
            entryId: entry.entryId,
            revision: entry.revision || 1,
            values: visibleValues,
          })
        }
      }
    }
    return { ok: true, scope, hits }
  }

  function previewChanges({ batchId = null, operations = [] } = {}) {
    refreshGrant()
    const active = checkGrantActive()
    if (!Array.isArray(operations)) {
      return {
        ok: false,
        errorCode: 'STARMAP_INVALID_AGENT_OPERATIONS',
        committed: false,
        allowedCount: 0,
        deniedCount: 0,
        items: [],
      }
    }
    if (!active.ok) {
      const items = operations.map((op, index) => ({
        index,
        opId: (isPlainObject(op) && typeof op.opId === 'string' && op.opId.trim()) ? op.opId.trim() : `op-${index}`,
        layerId: op?.layerId,
        entryId: op?.entryId,
        fieldKey: op?.fieldKey,
        allowed: false,
        errorCode: active.errorCode,
        reason: active.errorCode,
      }))
      return {
        ok: false,
        errorCode: active.errorCode,
        committed: false,
        allowedCount: 0,
        deniedCount: items.length,
        items,
      }
    }
    if (operations.length === 0 && !activeGrant.allowedOps.has('write_field')) {
      return {
        ok: false,
        errorCode: 'STARMAP_AGENT_WRITE_NOT_GRANTED',
        committed: false,
        allowedCount: 0,
        deniedCount: 0,
        items: [],
      }
    }

    const ledger = isPlainObject(workspace._agentAppliedOps) ? workspace._agentAppliedOps : {}
    const items = operations.map((op, index) => {
      const rawOpId = isPlainObject(op) && typeof op.opId === 'string' && op.opId.trim() ? op.opId.trim() : null
      const opId = rawOpId || `op-${index}`
      const effectiveBatchId =
        (isPlainObject(op) && typeof op.batchId === 'string' && op.batchId.trim())
          ? op.batchId.trim()
          : (typeof batchId === 'string' && batchId.trim() ? batchId.trim() : null)
      const res = checkOperation(op)
      if (!res.allowed) {
        return {
          index,
          opId,
          ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
          layerId: op?.layerId,
          entryId: op?.entryId,
          fieldKey: op?.fieldKey,
          allowed: false,
          errorCode: res.errorCode,
          reason: res.errorCode,
        }
      }
      if (effectiveBatchId && rawOpId) {
        const idemKey = buildIdempotencyKey(effectiveBatchId, rawOpId)
        if (Object.prototype.hasOwnProperty.call(ledger, idemKey)) {
          const existing = ledger[idemKey]
          if (existing && existing.fingerprint === buildOpFingerprint(op)) {
            return {
              index,
              opId,
              batchId: effectiveBatchId,
              layerId: op.layerId,
              entryId: op.entryId,
              fieldKey: op.fieldKey,
              allowed: true,
              alreadyApplied: true,
              revision: existing.revision,
            }
          }
          return {
            index,
            opId,
            batchId: effectiveBatchId,
            layerId: op.layerId,
            entryId: op.entryId,
            fieldKey: op.fieldKey,
            allowed: false,
            errorCode: 'STARMAP_AGENT_OP_ID_CONFLICT',
            reason: 'STARMAP_AGENT_OP_ID_CONFLICT',
          }
        }
      }
      return {
        index,
        opId,
        ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
        layerId: op.layerId,
        entryId: op.entryId,
        fieldKey: op.fieldKey,
        allowed: true,
      }
    })
    return {
      ok: items.every(i => i.allowed),
      committed: false,
      ...(batchId ? { batchId } : {}),
      allowedCount: items.filter(i => i.allowed).length,
      deniedCount: items.filter(i => !i.allowed).length,
      items,
    }
  }

  function applyChanges({ batchId = null, operations = [], onBeforeStep = null } = {}) {
    refreshGrant()
    const completed = []
    const alreadyApplied = []
    const rejected = []
    const unexecuted = []

    if (!Array.isArray(operations)) {
      return {
        ok: false,
        persisted: false,
        errorCode: 'STARMAP_INVALID_AGENT_OPERATIONS',
        officialAiCreditsCharged: 0,
        completed,
        alreadyApplied,
        rejected,
        unexecuted,
      }
    }

    if (operations.length === 0) {
      const active = checkGrantActive()
      if (!active.ok) {
        return {
          ok: false,
          persisted: false,
          errorCode: active.errorCode,
          officialAiCreditsCharged: 0,
          ...(batchId ? { batchId } : {}),
          completed,
          alreadyApplied,
          rejected,
          unexecuted,
        }
      }
      if (!activeGrant.allowedOps.has('write_field')) {
        return {
          ok: false,
          persisted: false,
          errorCode: 'STARMAP_AGENT_WRITE_NOT_GRANTED',
          officialAiCreditsCharged: 0,
          ...(batchId ? { batchId } : {}),
          completed,
          alreadyApplied,
          rejected,
          unexecuted,
        }
      }
      return {
        ok: true,
        persisted: false,
        officialAiCreditsCharged: 0,
        ...(batchId ? { batchId } : {}),
        completed,
        alreadyApplied,
        rejected,
        unexecuted,
      }
    }

    let halted = false
    let haltReason = null

    const hadLedger = Object.prototype.hasOwnProperty.call(workspace, '_agentAppliedOps')
    const prevLedger = hadLedger && isPlainObject(workspace._agentAppliedOps) ? copy(workspace._agentAppliedOps) : null
    const ledger = isPlainObject(workspace._agentAppliedOps) ? workspace._agentAppliedOps : {}
    let touchedLedger = false

    const entrySnapshots = new Map()
    const changedEntries = []
    const changedSet = new Set()

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i]
      const rawOpId = isPlainObject(op) && typeof op.opId === 'string' && op.opId.trim() ? op.opId.trim() : null
      const opId = rawOpId || `op-${i}`
      const effectiveBatchId =
        (isPlainObject(op) && typeof op.batchId === 'string' && op.batchId.trim())
          ? op.batchId.trim()
          : (typeof batchId === 'string' && batchId.trim() ? batchId.trim() : null)

      if (typeof onBeforeStep === 'function') onBeforeStep(i, op)
      refreshGrant()

      if (halted) {
        unexecuted.push({
          index: i,
          opId,
          ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
          layerId: op?.layerId,
          entryId: op?.entryId,
          fieldKey: op?.fieldKey,
          reason: haltReason || 'HALTED_AFTER_REVOCATION',
        })
        continue
      }

      const res = checkOperation(op)
      if (!res.allowed) {
        rejected.push({
          index: i,
          opId,
          ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
          layerId: op?.layerId,
          entryId: op?.entryId,
          fieldKey: op?.fieldKey,
          errorCode: res.errorCode,
          reason: res.errorCode,
        })
        if (res.errorCode === 'STARMAP_AGENT_GRANT_REVOKED') {
          halted = true
          haltReason = 'HALTED_AFTER_REVOCATION'
        } else if (res.errorCode === 'STARMAP_AGENT_GRANT_EXPIRED') {
          halted = true
          haltReason = 'HALTED_AFTER_EXPIRY'
        } else if (
          res.errorCode === 'STARMAP_AGENT_GRANT_REQUIRED' ||
          res.errorCode === 'STARMAP_AGENT_GRANT_INVALID' ||
          res.errorCode === 'STARMAP_AGENT_GRANT_NOT_YET_VALID'
        ) {
          halted = true
          haltReason = 'HALTED_AFTER_GRANT_INVALID'
        } else if (res.errorCode === 'STARMAP_LAYER_READ_ONLY') {
          halted = true
          haltReason = 'HALTED_AFTER_READ_ONLY'
        }
        continue
      }

      if (effectiveBatchId && rawOpId) {
        const idemKey = buildIdempotencyKey(effectiveBatchId, rawOpId)
        const fp = buildOpFingerprint(op)
        if (Object.prototype.hasOwnProperty.call(ledger, idemKey)) {
          const existing = ledger[idemKey]
          if (existing && existing.fingerprint === fp) {
            alreadyApplied.push({
              index: i,
              opId,
              batchId: effectiveBatchId,
              layerId: op.layerId,
              entryId: op.entryId,
              fieldKey: op.fieldKey,
              revision: existing.revision,
              reason: 'ALREADY_APPLIED',
            })
            continue
          }
          rejected.push({
            index: i,
            opId,
            batchId: effectiveBatchId,
            layerId: op.layerId,
            entryId: op.entryId,
            fieldKey: op.fieldKey,
            errorCode: 'STARMAP_AGENT_OP_ID_CONFLICT',
            reason: 'STARMAP_AGENT_OP_ID_CONFLICT',
          })
          continue
        }
      }

      if (!entrySnapshots.has(res.entry)) {
        entrySnapshots.set(res.entry, {
          hadValues: Object.prototype.hasOwnProperty.call(res.entry, 'values'),
          values: res.entry.values === undefined ? undefined : copy(res.entry.values),
          hadRevision: Object.prototype.hasOwnProperty.call(res.entry, 'revision'),
          revision: res.entry.revision,
        })
      }

      res.entry.values = res.entry.values || {}
      res.entry.values[op.fieldKey] = copy(op.value)
      res.entry.revision = (res.entry.revision || 1) + 1
      if (!changedSet.has(res.entry.entryId)) {
        changedSet.add(res.entry.entryId)
        changedEntries.push(res.entry)
      }

      if (effectiveBatchId && rawOpId) {
        workspace._agentAppliedOps = ledger
        touchedLedger = true
        ledger[buildIdempotencyKey(effectiveBatchId, rawOpId)] = {
          batchId: effectiveBatchId,
          opId: rawOpId,
          fingerprint: buildOpFingerprint(op),
          layerId: op.layerId,
          entryId: op.entryId,
          fieldKey: op.fieldKey,
          revision: res.entry.revision,
          appliedAtMs: getCurrentNowMs(),
        }
      }

      completed.push({
        index: i,
        opId,
        ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
        layerId: op.layerId,
        entryId: op.entryId,
        fieldKey: op.fieldKey,
        revision: res.entry.revision,
      })
    }

    let persisted = false
    if (completed.length > 0 && typeof onPersist === 'function') {
      let persistFailed = false
      let persistErrorCode = 'STARMAP_PERSIST_FAILED'
      let persistMessage = 'Persistence failed'
      try {
        const persistResult = onPersist(workspace, changedEntries)
        if (persistResult && persistResult.ok === false) {
          persistFailed = true
          persistErrorCode = persistResult.errorCode || 'STARMAP_PERSIST_FAILED'
          persistMessage = persistResult.message || persistErrorCode
        }
      } catch (err) {
        persistFailed = true
        persistErrorCode = err?.errorCode || err?.detail?.errorCode || 'STARMAP_PERSIST_FAILED'
        persistMessage = err?.message || persistErrorCode
      }

      if (persistFailed) {
        for (const [entry, snap] of entrySnapshots.entries()) {
          if (snap.hadValues) entry.values = snap.values
          else delete entry.values
          if (snap.hadRevision) entry.revision = snap.revision
          else delete entry.revision
        }
        if (hadLedger) workspace._agentAppliedOps = prevLedger
        else if (touchedLedger) delete workspace._agentAppliedOps

        const rolledBackRejected = completed.map(item => ({
          ...item,
          errorCode: persistErrorCode,
          reason: persistErrorCode,
        }))

        return {
          ok: false,
          persisted: false,
          errorCode: persistErrorCode,
          message: persistMessage,
          officialAiCreditsCharged: 0,
          ...(batchId ? { batchId } : {}),
          completed: [],
          alreadyApplied,
          rejected: [...rolledBackRejected, ...rejected],
          unexecuted,
        }
      }
      persisted = true
    }

    return {
      ok: rejected.length === 0 && unexecuted.length === 0,
      persisted: completed.length > 0 ? (typeof onPersist === 'function' ? persisted : true) : false,
      officialAiCreditsCharged: 0,
      ...(batchId ? { batchId } : {}),
      completed,
      alreadyApplied,
      rejected,
      unexecuted,
    }
  }

  function verifyRecords({ layerId, entryIds = [] } = {}) {
    refreshGrant()
    const check = checkReadLayer(layerId)
    if (!check.ok) return check
    const readableSet = getReadableFieldSet(layerId)
    const hiddenKeys = new Set((check.layer.fields || []).filter(f => f.hidden === true).map(f => f.key))
    const idSet = new Set(Array.isArray(entryIds) ? entryIds : [])
    const records = workspace.entries
      .filter(e => e.layerId === layerId && idSet.has(e.entryId))
      .map(e => {
        const visibleValues = {}
        for (const [k, v] of Object.entries(e.values || {})) {
          if (hiddenKeys.has(k)) continue
          if (readableSet && !readableSet.has(k)) continue
          visibleValues[k] = copy(v)
        }
        return { entryId: e.entryId, revision: e.revision || 1, values: visibleValues }
      })
    return { ok: true, layerId, records }
  }

  function callTool(name, args = {}) {
    switch (name) {
      case 'starmap_list_layers': return listLayers()
      case 'starmap_describe_layer': return describeLayer(args)
      case 'starmap_search_records': return searchRecords(args)
      case 'starmap_preview_changes': return previewChanges(args)
      case 'starmap_apply_changes': return applyChanges(args)
      case 'starmap_verify_records': return verifyRecords(args)
      case 'official_ai':
      case 'hosted_automation':
        return { ok: false, errorCode: 'STARMAP_HOSTED_SERVICE_UNAVAILABLE_IN_CORE', officialAiCreditsCharged: 0 }
      default:
        return { ok: false, errorCode: 'STARMAP_UNKNOWN_MCP_TOOL' }
    }
  }

  function handleJsonRpc(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }
    }
    if (msg.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: { name: 'starmap-core-local-mcp', version: '1.5.0' },
          capabilities: { tools: {} },
        },
      }
    }
    if (msg.method === 'tools/list') {
      return { jsonrpc: '2.0', id: msg.id, result: { tools: LOCAL_MCP_TOOLS } }
    }
    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name
      const toolArgs = msg.params?.arguments || {}
      const payload = callTool(toolName, toolArgs)
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: !payload.ok,
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        },
      }
    }
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } }
  }

  return {
    revoke,
    revokeLayer,
    setLayerReadOnly,
    reauthorize,
    refreshGrant,
    listLayers,
    describeLayer,
    searchRecords,
    previewChanges,
    applyChanges,
    verifyRecords,
    callTool,
    handleJsonRpc,
  }
}

function defaultPythonBin() {
  return process.env.STARMAP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
}

export function invokeSqliteBridge({ action, dbPath, scope = 'local', bridgePath = null, pythonBin = defaultPythonBin(), input = null }) {
  const args = [BRIDGE_HELPER_PATH, action, '--db', path.resolve(dbPath)]
  if (action !== 'audit') args.push('--scope', scope)
  if (bridgePath) args.push('--bridge', path.resolve(bridgePath))
  try {
    const stdout = execFileSync(pythonBin, args, {
      input: input == null ? undefined : JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: true,
    })
    return JSON.parse(stdout)
  } catch (err) {
    if (err && typeof err.stdout === 'string' && err.stdout.trim()) {
      try {
        return JSON.parse(err.stdout)
      } catch (_) {
        // fall through to rethrow original process error
      }
    }
    throw err
  }
}

/**
 * Opens an offline Format v5 SQLite library directly via the Rust `starmap_bridge` C-ABI
 * and returns a local MCP Agent host whose mutations commit atomically with WAL + FULL.
 */
export function openSqliteBackedAgentHost({
  dbPath,
  grant = null,
  grantPath = null,
  grantProvider = null,
  scope = 'local',
  bridgePath = null,
  pythonBin = defaultPythonBin(),
  now = () => Date.now(),
}) {
  const absDb = path.resolve(dbPath)
  const loaded = invokeSqliteBridge({ action: 'read', dbPath: absDb, scope, bridgePath, pythonBin })
  if (!loaded.ok) {
    const err = new Error(loaded.errorCode || 'STARMAP_SQLITE_READ_FAILED')
    err.errorCode = loaded.errorCode || 'STARMAP_SQLITE_READ_FAILED'
    err.detail = loaded
    throw err
  }
  let currentVersion = Number(loaded.version || 0)
  let workspaceState = loaded.state && typeof loaded.state === 'object' ? copy(loaded.state) : {}
  const workspace = {
    layers: Array.isArray(loaded.layers) ? loaded.layers : [],
    entries: Array.isArray(loaded.entries) ? loaded.entries : [],
  }
  if (isPlainObject(workspaceState.agentAppliedOps)) {
    workspace._agentAppliedOps = copy(workspaceState.agentAppliedOps)
  }

  const host = createLocalAgentHost({
    workspace,
    grant,
    grantPath,
    grantProvider,
    now,
    onPersist(updated, changedEntries) {
      const nextState = copy(workspaceState)
      if (isPlainObject(updated._agentAppliedOps)) {
        nextState.agentAppliedOps = copy(updated._agentAppliedOps)
      }
      const committed = invokeSqliteBridge({
        action: 'write',
        dbPath: absDb,
        scope,
        bridgePath,
        pythonBin,
        input: {
          expected: currentVersion,
          layers: [],
          entries: changedEntries.map(e => ({
            entryId: e.entryId,
            layerId: e.layerId,
            entityId: e.entityId ?? null,
            revision: e.revision || 1,
            values: e.values || {},
          })),
          state: nextState,
        },
      })
      if (!committed.ok) {
        const err = new Error(committed.errorCode || 'STARMAP_SQLITE_WRITE_FAILED')
        err.errorCode = committed.errorCode || 'STARMAP_SQLITE_WRITE_FAILED'
        err.detail = committed
        throw err
      }
      currentVersion = Number(committed.version)
      workspaceState = nextState
    },
  })

  return {
    ...host,
    getVersion: () => currentVersion,
    auditRuntime: () => invokeSqliteBridge({ action: 'audit', dbPath: absDb, bridgePath, pythonBin }),
  }
}
