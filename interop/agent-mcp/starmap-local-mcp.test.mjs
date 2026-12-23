import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLocalAgentHost, MCP_PROTOCOL_VERSION } from './starmap-local-mcp.mjs'
import { runLocalCli } from './starmap-local-cli.mjs'

function makeSampleWorkspace() {
  return {
    layers: [
      {
        layerId: 'arch',
        displayName: '电影里的建筑',
        readOnly: false,
        fields: [
          { key: 'f_title', type: 'text', searchable: true },
          { key: 'f_status', type: 'text', searchable: true },
          { key: 'f_note', type: 'text', searchable: true },
          { key: 'internal_id', type: 'text', searchable: false },
          { key: 'secret_flag', type: 'text', hidden: true },
        ],
      },
      {
        layerId: 'readonly-pub',
        displayName: '只读参考图',
        readOnly: true,
        fields: [{ key: 'f_title', type: 'text', searchable: true }],
      },
      {
        layerId: 'ungranted-private',
        displayName: '未授权私密层',
        readOnly: false,
        fields: [{ key: 'f_title', type: 'text', searchable: true }],
      },
    ],
    entries: [
      {
        entryId: 'e1',
        layerId: 'arch',
        revision: 1,
        values: { f_title: '河湾图书馆', f_status: 'queued', f_note: '初访', internal_id: 'NO_SEARCH_99', secret_flag: 'HIDDEN_VAL' },
      },
      {
        entryId: 'e2',
        layerId: 'arch',
        revision: 1,
        values: { f_title: '北岸旧仓', f_status: 'queued', f_note: '待定位' },
      },
      {
        entryId: 'r1',
        layerId: 'readonly-pub',
        revision: 1,
        values: { f_title: '河湾图书馆（参考）' },
      },
      {
        entryId: 'u1',
        layerId: 'ungranted-private',
        revision: 1,
        values: { f_title: '河湾图书馆（未授权）' },
      },
    ],
  }
}

test('N15: Offline local MCP JSON-RPC & CLI allow authorized read/write, block read-only writes and hosted AI/automation with 0 AI credits', () => {
  const ws = makeSampleWorkspace()
  const host = createLocalAgentHost({
    workspace: ws,
    grant: {
      grantId: 'g-free',
      allowedLayers: ['arch', 'readonly-pub'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    },
  })

  // MCP JSON-RPC initialize & tools/list
  const init = host.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  assert.equal(init.result.protocolVersion, MCP_PROTOCOL_VERSION)
  const listTools = host.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(listTools.result.tools.length, 6)

  // list_layers excludes ungranted-private
  const layersRes = host.handleJsonRpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'starmap_list_layers', arguments: {} },
  })
  assert.deepEqual(layersRes.result.structuredContent.layers.map(l => l.layerId), ['arch', 'readonly-pub'])

  // search_records excludes searchable:false, hidden, and ungranted layers
  const curSearch = host.searchRecords({ scope: 'current', layerId: 'arch', query: '河湾图书馆' })
  assert.equal(curSearch.hits.length, 1)
  assert.equal('secret_flag' in curSearch.hits[0].values, false)
  assert.equal(host.searchRecords({ scope: 'current', layerId: 'arch', query: 'NO_SEARCH_99' }).hits.length, 0)
  assert.equal(host.searchRecords({ scope: 'my_library', query: '河湾图书馆' }).hits.map(h => h.layerId).join(','), 'arch,readonly-pub')

  // Authorized field write succeeds with 0 official AI credits; read-only map write & hosted AI rejected
  const preview = host.previewChanges({
    operations: [
      { opId: 'a1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
      { opId: 'a2', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_note', value: 'disallowed' },
      { opId: 'a3', kind: 'write_field', layerId: 'readonly-pub', entryId: 'r1', fieldKey: 'f_title', value: 'tamper' },
      { opId: 'a4', kind: 'official_ai', layerId: 'arch' },
    ],
  })
  assert.equal(preview.committed, false)
  assert.equal(preview.allowedCount, 1)
  assert.equal(preview.items[1].errorCode, 'STARMAP_AGENT_FIELD_NOT_GRANTED')
  assert.equal(preview.items[2].errorCode, 'STARMAP_LAYER_READ_ONLY')
  assert.equal(preview.items[3].errorCode, 'STARMAP_HOSTED_SERVICE_UNAVAILABLE_IN_CORE')

  // CLI end-to-end against real temp workspace file (persists write, verifies read-back, rejects hosted AI)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-local-cli-'))
  try {
    const wsFile = path.join(tmpDir, 'workspace.json')
    const grantFile = path.join(tmpDir, 'grant.json')
    fs.writeFileSync(wsFile, JSON.stringify(makeSampleWorkspace()), 'utf8')
    fs.writeFileSync(grantFile, JSON.stringify({
      allowedLayers: ['arch', 'readonly-pub'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    }), 'utf8')

    const applied = runLocalCli([
      '--workspace', wsFile,
      '--grant', grantFile,
      'apply-changes',
      JSON.stringify({ operations: [{ opId: 'c1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }] }),
    ])
    assert.equal(applied.exitCode, 0)
    assert.equal(applied.output.officialAiCreditsCharged, 0)

    const verified = runLocalCli([
      '--workspace', wsFile,
      '--grant', grantFile,
      'verify-records',
      JSON.stringify({ layerId: 'arch', entryIds: ['e1'] }),
    ])
    assert.equal(verified.exitCode, 0)
    assert.equal(verified.output.records[0].values.f_status, 'visited')
    assert.equal(verified.output.records[0].revision, 2)

    const aiBlocked = runLocalCli(['--workspace', wsFile, '--grant', grantFile, 'official-ai'])
    assert.equal(aiBlocked.exitCode, 1)
    assert.equal(aiBlocked.output.errorCode, 'STARMAP_HOSTED_SERVICE_UNAVAILABLE_IN_CORE')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('N16: Local MCP re-checks revocation mid-batch and separates completed, rejected, and unexecuted operations', () => {
  const host = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-revoke',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    },
  })

  const res = host.applyChanges({
    operations: [
      { opId: 's1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
      { opId: 's2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
      { opId: 's3', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'revisit' },
    ],
    onBeforeStep(i) {
      if (i === 1) host.revoke()
    },
  })

  assert.equal(res.ok, false)
  assert.equal(res.completed.length, 1)
  assert.equal(res.rejected.length, 1)
  assert.equal(res.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_REVOKED')
  assert.equal(res.unexecuted.length, 1)
})
