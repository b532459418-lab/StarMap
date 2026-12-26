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
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const copy = value => JSON.parse(JSON.stringify(value))
const fold = value => String(value ?? '').normalize('NFKC').toLowerCase()
const BRIDGE_HELPER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'starmap-sqlite-bridge.py')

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
    description: 'Search records within the current layer or explicitly across authorized layers ("my_library").',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['current', 'my_library'], default: 'current' },
        layerId: { type: 'string' },
        query: { type: 'string', default: '' },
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
      properties: { operations: { type: 'array', items: { type: 'object' } } },
      additionalProperties: false,
    },
  },
  {
    name: 'starmap_apply_changes',
    description: 'Apply authorized field updates with per-step revocation re-checking.',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: { operations: { type: 'array', items: { type: 'object' } } },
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

export function createLocalAgentHost({ workspace, grant, onPersist = null }) {
  if (!workspace || !Array.isArray(workspace.layers) || !Array.isArray(workspace.entries)) {
    throw new Error('STARMAP_INVALID_LOCAL_WORKSPACE')
  }
  const activeGrant = {
    grantId: grant?.grantId || 'local-default',
    allowedLayers: new Set(grant?.allowedLayers || workspace.layers.map(l => l.layerId)),
    readOnlyLayers: new Set(grant?.readOnlyLayers || []),
    allowedFieldsByLayer: new Map(
      Object.entries(grant?.allowedFieldsByLayer || {}).map(([k, v]) => [k, new Set(v)]),
    ),
    readableFieldsByLayer: new Map(
      Object.entries(grant?.readableFieldsByLayer || {}).map(([k, v]) => [k, new Set(v)]),
    ),
    allowedOps: new Set(grant?.allowedOps || ['read', 'write_field']),
    revoked: Boolean(grant?.revoked),
  }

  function revoke() {
    activeGrant.revoked = true
    return { ok: true, grantId: activeGrant.grantId, revoked: true }
  }

  function revokeLayer(layerId) {
    activeGrant.allowedLayers.delete(layerId)
    return { ok: true, grantId: activeGrant.grantId, revokedLayerId: layerId }
  }

  function setLayerReadOnly(layerId, readOnly = true) {
    if (readOnly) activeGrant.readOnlyLayers.add(layerId)
    else activeGrant.readOnlyLayers.delete(layerId)
  }

  function getLayer(layerId) {
    return workspace.layers.find(l => l.layerId === layerId) || null
  }

  function checkReadLayer(layerId) {
    if (activeGrant.revoked) return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REVOKED' }
    if (!activeGrant.allowedOps.has('read')) return { ok: false, errorCode: 'STARMAP_AGENT_READ_NOT_GRANTED' }
    if (!activeGrant.allowedLayers.has(layerId)) return { ok: false, errorCode: 'STARMAP_AGENT_LAYER_NOT_GRANTED' }
    const layer = getLayer(layerId)
    if (!layer) return { ok: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' }
    return { ok: true, layer }
  }

  function checkOperation(op) {
    if (activeGrant.revoked) return { allowed: false, errorCode: 'STARMAP_AGENT_GRANT_REVOKED' }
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
    if (!activeGrant.allowedLayers.has(op.layerId)) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_LAYER_NOT_GRANTED' }
    }
    const layer = getLayer(op.layerId)
    if (!layer) return { allowed: false, errorCode: 'STARMAP_LAYER_NOT_FOUND' }
    if (layer.readOnly || activeGrant.readOnlyLayers.has(op.layerId)) {
      return { allowed: false, errorCode: 'STARMAP_LAYER_READ_ONLY' }
    }
    const fieldAllow = activeGrant.allowedFieldsByLayer.get(op.layerId)
    if (fieldAllow && !fieldAllow.has(op.fieldKey)) {
      return { allowed: false, errorCode: 'STARMAP_AGENT_FIELD_NOT_GRANTED' }
    }
    const entry = workspace.entries.find(e => e.layerId === op.layerId && e.entryId === op.entryId)
    if (!entry) return { allowed: false, errorCode: 'STARMAP_ENTRY_NOT_FOUND' }
    return { allowed: true, entry }
  }

  function listLayers() {
    if (activeGrant.revoked) return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REVOKED' }
    const layers = workspace.layers
      .filter(l => activeGrant.allowedLayers.has(l.layerId))
      .map(l => ({
        layerId: l.layerId,
        displayName: l.displayName || l.layerId,
        readOnly: Boolean(l.readOnly || activeGrant.readOnlyLayers.has(l.layerId)),
        fieldCount: (l.fields || []).length,
      }))
    return { ok: true, layers }
  }

  function describeLayer({ layerId }) {
    const check = checkReadLayer(layerId)
    if (!check.ok) return check
    return { ok: true, layer: copy(check.layer) }
  }

  function searchRecords({ scope = 'current', layerId = null, query = '', filter = 'all', viewFilter = null } = {}) {
    if (activeGrant.revoked) return { ok: false, errorCode: 'STARMAP_AGENT_GRANT_REVOKED' }
    if (!activeGrant.allowedOps.has('read')) return { ok: false, errorCode: 'STARMAP_AGENT_READ_NOT_GRANTED' }
    const term = fold(String(query || '').trim())
    const normalizedScope = scope === 'current' ? 'current_layer' : scope
    const targetLayers =
      normalizedScope === 'my_library'
        ? workspace.layers.filter(l => activeGrant.allowedLayers.has(l.layerId))
        : (layerId && activeGrant.allowedLayers.has(layerId) ? [getLayer(layerId)].filter(Boolean) : [])

    const hits = []
    for (const layer of targetLayers) {
      const readableSet = activeGrant.readableFieldsByLayer.get(layer.layerId) || null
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

  function previewChanges({ operations = [] }) {
    const items = operations.map((op, index) => {
      const res = checkOperation(op)
      return {
        index,
        opId: op.opId || `op-${index}`,
        layerId: op.layerId,
        entryId: op.entryId,
        fieldKey: op.fieldKey,
        allowed: res.allowed,
        ...(res.errorCode ? { errorCode: res.errorCode } : {}),
      }
    })
    return {
      ok: items.every(i => i.allowed),
      committed: false,
      allowedCount: items.filter(i => i.allowed).length,
      deniedCount: items.filter(i => !i.allowed).length,
      items,
    }
  }

  function applyChanges({ operations = [], onBeforeStep = null }) {
    const completed = []
    const rejected = []
    const unexecuted = []
    let halted = false

    const changedEntries = []
    const changedSet = new Set()

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i]
      const opId = op.opId || `op-${i}`
      if (typeof onBeforeStep === 'function') onBeforeStep(i, op)
      if (halted) {
        unexecuted.push({ index: i, opId, reason: 'HALTED_AFTER_REVOCATION' })
        continue
      }
      const res = checkOperation(op)
      if (!res.allowed) {
        rejected.push({ index: i, opId, layerId: op.layerId, entryId: op.entryId, fieldKey: op.fieldKey, errorCode: res.errorCode })
        if (res.errorCode === 'STARMAP_AGENT_GRANT_REVOKED' || res.errorCode === 'STARMAP_LAYER_READ_ONLY') {
          halted = true
        }
        continue
      }
      res.entry.values = res.entry.values || {}
      res.entry.values[op.fieldKey] = copy(op.value)
      res.entry.revision = (res.entry.revision || 1) + 1
      if (!changedSet.has(res.entry.entryId)) {
        changedSet.add(res.entry.entryId)
        changedEntries.push(res.entry)
      }
      completed.push({
        index: i,
        opId,
        layerId: op.layerId,
        entryId: op.entryId,
        fieldKey: op.fieldKey,
        revision: res.entry.revision,
      })
    }

    if (completed.length > 0 && typeof onPersist === 'function') {
      onPersist(workspace, changedEntries)
    }

    return {
      ok: rejected.length === 0 && unexecuted.length === 0,
      officialAiCreditsCharged: 0,
      completed,
      rejected,
      unexecuted,
    }
  }

  function verifyRecords({ layerId, entryIds = [] }) {
    const check = checkReadLayer(layerId)
    if (!check.ok) return check
    const idSet = new Set(entryIds)
    const records = workspace.entries
      .filter(e => e.layerId === layerId && idSet.has(e.entryId))
      .map(e => ({ entryId: e.entryId, revision: e.revision || 1, values: copy(e.values || {}) }))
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
  const stdout = execFileSync(pythonBin, args, {
    input: input == null ? undefined : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    windowsHide: true,
  })
  return JSON.parse(stdout)
}

/**
 * Opens an offline Format v5 SQLite library directly via the Rust `starmap_bridge` C-ABI
 * and returns a local MCP Agent host whose mutations commit atomically with WAL + FULL.
 */
export function openSqliteBackedAgentHost({ dbPath, grant = null, scope = 'local', bridgePath = null, pythonBin = defaultPythonBin() }) {
  const absDb = path.resolve(dbPath)
  const loaded = invokeSqliteBridge({ action: 'read', dbPath: absDb, scope, bridgePath, pythonBin })
  if (!loaded.ok) {
    const err = new Error(loaded.errorCode || 'STARMAP_SQLITE_READ_FAILED')
    err.detail = loaded
    throw err
  }
  let currentVersion = Number(loaded.version || 0)
  const workspaceState = loaded.state && typeof loaded.state === 'object' ? loaded.state : {}
  const workspace = {
    layers: Array.isArray(loaded.layers) ? loaded.layers : [],
    entries: Array.isArray(loaded.entries) ? loaded.entries : [],
  }

  const host = createLocalAgentHost({
    workspace,
    grant,
    onPersist(_updated, changedEntries) {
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
          state: workspaceState,
        },
      })
      if (!committed.ok) {
        const err = new Error(committed.errorCode || 'STARMAP_SQLITE_WRITE_FAILED')
        err.detail = committed
        throw err
      }
      currentVersion = Number(committed.version)
    },
  })

  return {
    ...host,
    getVersion: () => currentVersion,
    auditRuntime: () => invokeSqliteBridge({ action: 'audit', dbPath: absDb, bridgePath, pythonBin }),
  }
}
