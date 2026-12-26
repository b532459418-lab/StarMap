import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLocalAgentHost, invokeSqliteBridge, MCP_PROTOCOL_VERSION, openSqliteBackedAgentHost } from './starmap-local-mcp.mjs'
import { createLocalCliSession, runLocalCli } from './starmap-local-cli.mjs'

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

test('N15/N16 SQLite v5: Local MCP & CLI read, preview, commit, and reopen a real Rust Format v5 SQLite library offline', (t) => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..')
  const libNames = process.platform === 'win32'
    ? ['starmap_bridge.dll']
    : process.platform === 'darwin'
      ? ['libstarmap_bridge.dylib']
      : ['libstarmap_bridge.so']
  let bridgePath = process.env.STARMAP_BRIDGE_PATH || null
  if (!bridgePath) {
    for (const profile of ['release', 'debug']) {
      for (const name of libNames) {
        const candidate = path.join(repoRoot, 'native', 'target', profile, name)
        if (fs.existsSync(candidate)) {
          bridgePath = candidate
          break
        }
      }
      if (bridgePath) break
    }
  }
  if (!bridgePath) {
    t.skip('Compiled starmap_bridge shared library not present in native/target/{release,debug}')
    return
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-mcp-sqlite-'))
  try {
    const dbPath = path.join(tmpDir, 'offline_library_v5.db')
    const grantFile = path.join(tmpDir, 'grant.json')

    const initialRead = invokeSqliteBridge({ action: 'read', dbPath, bridgePath })
    assert.equal(initialRead.ok, true)

    const seedRes = invokeSqliteBridge({
      action: 'write',
      dbPath,
      bridgePath,
      input: {
        expected: initialRead.version,
        layers: [
          {
            layerId: 'arch',
            name: { 'zh-Hans': '电影里的建筑', en: 'Architecture' },
            definitionRevision: 1,
            spatialMapping: { mode: 'direct_or_binding', primaryGeometryField: 'f_point', allowUnplaced: true },
            fields: [
              { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
              { key: 'f_status', label: { 'zh-Hans': '状态' }, type: 'text', required: false },
              { key: 'f_note', label: { 'zh-Hans': '笔记' }, type: 'text', required: false },
            ],
          },
          {
            layerId: 'readonly-pub',
            name: { 'zh-Hans': '公开只读层', en: 'Public Readonly' },
            definitionRevision: 1,
            spatialMapping: { mode: 'direct_or_binding', primaryGeometryField: 'f_point', allowUnplaced: true },
            fields: [
              { key: 'f_title', label: { 'zh-Hans': '名称' }, type: 'text', required: true },
            ],
          },
        ],
        entries: [
          {
            entryId: 'e1',
            layerId: 'arch',
            revision: 1,
            values: { f_title: '河湾图书馆', f_status: 'queued', f_note: '旧版手记' },
          },
          {
            entryId: 'pub-1',
            layerId: 'readonly-pub',
            revision: 1,
            values: { f_title: '公开坐标' },
          },
        ],
        state: { revision: 1 },
      },
    })
    assert.equal(seedRes.ok, true)

    fs.writeFileSync(grantFile, JSON.stringify({
      grantId: 'g-sqlite-cli',
      allowedLayers: ['arch', 'readonly-pub'],
      readOnlyLayers: ['readonly-pub'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    }), 'utf8')

    const listed = runLocalCli(['--db', dbPath, '--bridge', bridgePath, '--grant', grantFile, 'list-layers'])
    assert.equal(listed.exitCode, 0)
    assert.equal(listed.output.layers.length, 2)

    const searched = runLocalCli([
      '--db', dbPath, '--bridge', bridgePath, '--grant', grantFile,
      'search', JSON.stringify({ scope: 'current', layerId: 'arch', query: '河湾' }),
    ])
    assert.equal(searched.exitCode, 0)
    assert.equal(searched.output.hits.length, 1)

    const applied = runLocalCli([
      '--db', dbPath, '--bridge', bridgePath, '--grant', grantFile,
      'apply-changes',
      JSON.stringify({ operations: [{ opId: 'db1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }] }),
    ])
    assert.equal(applied.exitCode, 0)
    assert.equal(applied.output.officialAiCreditsCharged, 0)
    assert.equal(applied.output.completed.length, 1)

    const roBlocked = runLocalCli([
      '--db', dbPath, '--bridge', bridgePath, '--grant', grantFile,
      'apply-changes',
      JSON.stringify({ operations: [{ opId: 'ro1', kind: 'write_field', layerId: 'readonly-pub', entryId: 'pub-1', fieldKey: 'f_title', value: 'hack' }] }),
    ])
    assert.equal(roBlocked.exitCode, 1)
    assert.equal(roBlocked.output.rejected[0].errorCode, 'STARMAP_LAYER_READ_ONLY')

    const reopened = openSqliteBackedAgentHost({
      dbPath,
      bridgePath,
      grant: { grantId: 'g-verify', allowedLayers: ['arch'], allowedOps: ['read'] },
    })
    assert.equal(reopened.getVersion(), seedRes.version + 1)
    const verified = reopened.verifyRecords({ layerId: 'arch', entryIds: ['e1'] })
    assert.equal(verified.ok, true)
    assert.equal(verified.records[0].values.f_status, 'visited')
    assert.equal(verified.records[0].values.f_note, '旧版手记')
    assert.equal(verified.records[0].revision, 2)

    const audit = reopened.auditRuntime()
    assert.equal(audit.ok, true)
    assert.equal(audit.data.journalMode, 'wal')
    assert.equal(audit.data.synchronousLevel, 2)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

function assertAllEntrypointsDenied(host, expectedCode) {
  const listed = host.listLayers()
  assert.equal(listed.ok, false)
  assert.equal(listed.errorCode, expectedCode)
  assert.equal(listed.layers, undefined)

  const described = host.describeLayer({ layerId: 'arch' })
  assert.equal(described.ok, false)
  assert.equal(described.errorCode, expectedCode)
  assert.equal(described.layer, undefined)

  const searched = host.searchRecords({ scope: 'current', layerId: 'arch', query: '河湾' })
  assert.equal(searched.ok, false)
  assert.equal(searched.errorCode, expectedCode)
  assert.equal(searched.hits, undefined)

  const libSearched = host.searchRecords({ scope: 'my_library', query: '河湾' })
  assert.equal(libSearched.ok, false)
  assert.equal(libSearched.errorCode, expectedCode)
  assert.equal(libSearched.hits, undefined)

  const verified = host.verifyRecords({ layerId: 'arch', entryIds: ['e1'] })
  assert.equal(verified.ok, false)
  assert.equal(verified.errorCode, expectedCode)
  assert.equal(verified.records, undefined)

  const previewed = host.previewChanges({
    operations: [{ opId: 'p1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(previewed.ok, false)
  assert.equal(previewed.errorCode, expectedCode)
  assert.equal(previewed.allowedCount, 0)

  const applied = host.applyChanges({
    operations: [{ opId: 'a1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(applied.ok, false)
  assert.equal(applied.completed.length, 0)
  assert.equal(applied.rejected[0].errorCode, expectedCode)

  const emptyApplied = host.applyChanges({ operations: [] })
  assert.equal(emptyApplied.ok, false)
  assert.equal(emptyApplied.errorCode, expectedCode)

  const rpcList = host.handleJsonRpc({
    jsonrpc: '2.0',
    id: 101,
    method: 'tools/call',
    params: { name: 'starmap_list_layers', arguments: {} },
  })
  assert.equal(rpcList.result.isError, true)
  assert.equal(rpcList.result.structuredContent.errorCode, expectedCode)
  assert.equal(rpcList.result.structuredContent.layers, undefined)
}

test('Strict explicit local grants: missing/invalid grants, omitted layers/ops/fields, and independent read vs write field boundaries', () => {
  // 1. Missing grant (undefined / null) denied on all 6 entrypoints with zero data returned
  assertAllEntrypointsDenied(createLocalAgentHost({ workspace: makeSampleWorkspace() }), 'STARMAP_AGENT_GRANT_REQUIRED')
  assertAllEntrypointsDenied(createLocalAgentHost({ workspace: makeSampleWorkspace(), grant: null }), 'STARMAP_AGENT_GRANT_REQUIRED')

  // 2. Invalid grant shapes (wildcards, unknown ops, bad dates, relative duration without fixed start)
  for (const badGrant of [
    'not-an-object',
    { allowedLayers: ['*'], allowedOps: ['read'] },
    { allowedLayers: ['arch'], allowedFieldsByLayer: { arch: ['*'] }, allowedOps: ['read', 'write_field'] },
    { allowedLayers: ['arch'], allowedOps: ['admin'] },
    { allowedLayers: ['arch'], expiresAt: 'not-a-timestamp' },
    { allowedLayers: ['arch'], ttlMs: 60000 },
    { allowedLayers: ['arch'], durationSeconds: 60 },
    { allowedLayers: ['arch'], expiresInHours: 1 },
    { allowedLayers: ['arch'], createdAt: new Date(Date.now() - 1000).toISOString(), expiresInUnknownUnit: 1 },
  ]) {
    assertAllEntrypointsDenied(
      createLocalAgentHost({ workspace: makeSampleWorkspace(), grant: badGrant }),
      'STARMAP_AGENT_GRANT_INVALID',
    )
  }

  // 3. Omitted allowedLayers never defaults to the full workspace
  const noLayersHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-no-layers',
      allowedOps: ['read', 'write_field'],
      allowedFieldsByLayer: { arch: ['f_status'] },
    },
  })
  assert.deepEqual(noLayersHost.listLayers(), { ok: true, layers: [] })
  assert.deepEqual(noLayersHost.searchRecords({ scope: 'my_library', query: '河湾' }).hits, [])
  assert.equal(noLayersHost.describeLayer({ layerId: 'arch' }).errorCode, 'STARMAP_AGENT_LAYER_NOT_GRANTED')
  assert.equal(noLayersHost.searchRecords({ scope: 'current', layerId: 'arch', query: '河湾' }).errorCode, 'STARMAP_AGENT_LAYER_NOT_GRANTED')
  assert.equal(noLayersHost.verifyRecords({ layerId: 'arch', entryIds: ['e1'] }).errorCode, 'STARMAP_AGENT_LAYER_NOT_GRANTED')
  const noLayerApply = noLayersHost.applyChanges({
    operations: [{ opId: 'nl1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(noLayerApply.ok, false)
  assert.equal(noLayerApply.rejected[0].errorCode, 'STARMAP_AGENT_LAYER_NOT_GRANTED')

  // 4. Omitted allowedOps preserves valid read-only access and never grants write_field
  const readDefaultHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: { grantId: 'g-ro-default', allowedLayers: ['arch'] },
  })
  assert.deepEqual(readDefaultHost.listLayers().layers.map(l => l.layerId), ['arch'])
  assert.equal(readDefaultHost.describeLayer({ layerId: 'arch' }).ok, true)
  assert.equal(readDefaultHost.searchRecords({ scope: 'current', layerId: 'arch', query: '河湾' }).hits.length, 1)
  const roVerify = readDefaultHost.verifyRecords({ layerId: 'arch', entryIds: ['e1'] })
  assert.equal(roVerify.ok, true)
  assert.equal(roVerify.records[0].values.f_note, '初访')
  assert.equal('secret_flag' in roVerify.records[0].values, false)
  const roWrite = readDefaultHost.applyChanges({
    operations: [{ opId: 'ro-w1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(roWrite.ok, false)
  assert.equal(roWrite.rejected[0].errorCode, 'STARMAP_AGENT_WRITE_NOT_GRANTED')
  assert.equal(readDefaultHost.previewChanges({ operations: [] }).errorCode, 'STARMAP_AGENT_WRITE_NOT_GRANTED')
  assert.equal(readDefaultHost.applyChanges({ operations: [] }).errorCode, 'STARMAP_AGENT_WRITE_NOT_GRANTED')

  // 5. Write-only grant cannot read via list/describe/search/verify
  const writeOnlyHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-write-only',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['write_field'],
    },
  })
  assert.equal(writeOnlyHost.listLayers().errorCode, 'STARMAP_AGENT_READ_NOT_GRANTED')
  assert.equal(writeOnlyHost.describeLayer({ layerId: 'arch' }).errorCode, 'STARMAP_AGENT_READ_NOT_GRANTED')
  assert.equal(writeOnlyHost.searchRecords({ scope: 'my_library', query: '河湾' }).errorCode, 'STARMAP_AGENT_READ_NOT_GRANTED')
  assert.equal(writeOnlyHost.verifyRecords({ layerId: 'arch', entryIds: ['e1'] }).errorCode, 'STARMAP_AGENT_READ_NOT_GRANTED')

  // 6. Write requires explicit allowedFieldsByLayer[layerId] even when allowedOps includes write_field
  const missingFieldsWriteHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-no-write-fields',
      allowedLayers: ['arch'],
      allowedOps: ['read', 'write_field'],
    },
  })
  // Whole-layer read still works when readableFieldsByLayer is omitted
  assert.equal(missingFieldsWriteHost.verifyRecords({ layerId: 'arch', entryIds: ['e1'] }).records[0].values.f_note, '初访')
  const writeDeniedPreview = missingFieldsWriteHost.previewChanges({
    operations: [{ opId: 'wf1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(writeDeniedPreview.ok, false)
  assert.equal(writeDeniedPreview.items[0].errorCode, 'STARMAP_AGENT_FIELD_NOT_GRANTED')
  const writeDeniedApply = missingFieldsWriteHost.applyChanges({
    operations: [{ opId: 'wf1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
  })
  assert.equal(writeDeniedApply.ok, false)
  assert.equal(writeDeniedApply.completed.length, 0)
  assert.equal(writeDeniedApply.rejected[0].errorCode, 'STARMAP_AGENT_FIELD_NOT_GRANTED')

  // 7. Independent readableFieldsByLayer vs allowedFieldsByLayer
  const splitHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-split-rw',
      allowedLayers: ['arch'],
      readableFieldsByLayer: { arch: ['f_title'] },
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    },
  })
  assert.deepEqual(splitHost.describeLayer({ layerId: 'arch' }).layer.fields.map(f => f.key), ['f_title'])
  assert.equal(splitHost.searchRecords({ scope: 'current', layerId: 'arch', query: '初访' }).hits.length, 0)
  const titleHits = splitHost.searchRecords({ scope: 'current', layerId: 'arch', query: '河湾图书馆' }).hits
  assert.equal(titleHits.length, 1)
  assert.deepEqual(Object.keys(titleHits[0].values), ['f_title'])
  const splitVerify = splitHost.verifyRecords({ layerId: 'arch', entryIds: ['e1'] })
  assert.deepEqual(Object.keys(splitVerify.records[0].values), ['f_title'])
  // Can write f_status (allowedFieldsByLayer) but cannot write f_title (readable only)
  const splitApply = splitHost.applyChanges({
    operations: [
      { opId: 'sw1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
      { opId: 'sw2', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_title', value: '篡改标题' },
    ],
  })
  assert.equal(splitApply.ok, false)
  assert.equal(splitApply.completed.length, 1)
  assert.equal(splitApply.completed[0].fieldKey, 'f_status')
  assert.equal(splitApply.rejected.length, 1)
  assert.equal(splitApply.rejected[0].errorCode, 'STARMAP_AGENT_FIELD_NOT_GRANTED')

  // 8. CLI without --grant or with missing/invalid grant file rejects all commands with zero data
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-cli-grant-strict-'))
  try {
    const wsFile = path.join(tmpDir, 'workspace.json')
    const badGrantFile = path.join(tmpDir, 'bad-grant.json')
    fs.writeFileSync(wsFile, JSON.stringify(makeSampleWorkspace()), 'utf8')
    fs.writeFileSync(badGrantFile, '{ invalid json', 'utf8')

    for (const [cmd, arg] of [
      ['list-layers', null],
      ['describe-layer', JSON.stringify({ layerId: 'arch' })],
      ['search', JSON.stringify({ scope: 'my_library', query: '河湾' })],
      ['verify-records', JSON.stringify({ layerId: 'arch', entryIds: ['e1'] })],
      ['preview-changes', JSON.stringify({ operations: [{ opId: 'c1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }] })],
      ['apply-changes', JSON.stringify({ operations: [{ opId: 'c1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }] })],
    ]) {
      const argv = ['--workspace', wsFile, cmd, ...(arg ? [arg] : [])]
      const res = runLocalCli(argv)
      assert.equal(res.exitCode, 1, `CLI ${cmd} without --grant must fail`)
      assert.equal(res.output.ok, false)
      assert.equal(res.output.layers, undefined)
      assert.equal(res.output.hits, undefined)
      assert.equal(res.output.records, undefined)
      const code = res.output.errorCode || res.output.rejected?.[0]?.errorCode
      assert.equal(code, 'STARMAP_AGENT_GRANT_REQUIRED')
    }

    const rpcNoGrant = runLocalCli([
      '--workspace', wsFile, 'mcp-rpc',
      JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'starmap_list_layers', arguments: {} } }),
    ])
    assert.equal(rpcNoGrant.exitCode, 1)
    assert.equal(rpcNoGrant.output.result.isError, true)
    assert.equal(rpcNoGrant.output.result.structuredContent.errorCode, 'STARMAP_AGENT_GRANT_REQUIRED')

    const missingFileRes = runLocalCli(['--workspace', wsFile, '--grant', path.join(tmpDir, 'nope.json'), 'list-layers'])
    assert.equal(missingFileRes.exitCode, 1)
    assert.equal(missingFileRes.output.errorCode, 'STARMAP_AGENT_GRANT_REQUIRED')

    const corruptFileRes = runLocalCli(['--workspace', wsFile, '--grant', badGrantFile, 'list-layers'])
    assert.equal(corruptFileRes.exitCode, 1)
    assert.equal(corruptFileRes.output.errorCode, 'STARMAP_AGENT_GRANT_INVALID')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Grant expiry: supports expiresAt ISO/epoch ms and fixed start + duration, blocks all entrypoints once expired, and never extends on restart or retry', async () => {
  const baseMs = Date.parse('2026-12-27T00:00:00.000Z')
  let clockMs = baseMs + 500

  // 1. expiresAt ISO string
  const isoHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-iso-exp',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
      expiresAt: new Date(baseMs + 1000).toISOString(),
    },
    now: () => clockMs,
  })
  assert.equal(isoHost.listLayers().ok, true)
  clockMs = baseMs + 1000
  assertAllEntrypointsDenied(isoHost, 'STARMAP_AGENT_GRANT_EXPIRED')

  // 2. expiresAtMs epoch ms + notBefore check
  clockMs = baseMs
  const msHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-ms-exp',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
      notBeforeMs: baseMs + 200,
      expiresAtMs: baseMs + 1200,
    },
    now: () => clockMs,
  })
  assertAllEntrypointsDenied(msHost, 'STARMAP_AGENT_GRANT_NOT_YET_VALID')
  clockMs = baseMs + 500
  assert.equal(msHost.listLayers().ok, true)
  clockMs = baseMs + 1200
  assertAllEntrypointsDenied(msHost, 'STARMAP_AGENT_GRANT_EXPIRED')

  // 3. Fixed start + duration (issuedAt + ttlMs) does NOT extend across host recreation or CLI retries
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-grant-expiry-'))
  try {
    const wsFile = path.join(tmpDir, 'workspace.json')
    const grantFile = path.join(tmpDir, 'grant.json')
    fs.writeFileSync(wsFile, JSON.stringify(makeSampleWorkspace()), 'utf8')
    fs.writeFileSync(grantFile, JSON.stringify({
      grantId: 'g-fixed-ttl',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
      issuedAt: new Date(baseMs).toISOString(),
      ttlMs: 1000,
    }), 'utf8')

    clockMs = baseMs + 400
    const beforeExp = runLocalCli(['--workspace', wsFile, '--grant', grantFile, 'list-layers'], { now: () => clockMs })
    assert.equal(beforeExp.exitCode, 0)
    assert.equal(beforeExp.output.layers.length, 1)

    // Advance past fixed issuedAt + ttlMs and retry CLI (new process/host simulation) — MUST stay expired
    clockMs = baseMs + 1000
    const afterExpRetry1 = runLocalCli(['--workspace', wsFile, '--grant', grantFile, 'list-layers'], { now: () => clockMs })
    assert.equal(afterExpRetry1.exitCode, 1)
    assert.equal(afterExpRetry1.output.errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')
    assert.equal(afterExpRetry1.output.layers, undefined)

    clockMs = baseMs + 1500
    const afterExpRetry2 = runLocalCli([
      '--workspace', wsFile, '--grant', grantFile, 'apply-changes',
      JSON.stringify({ operations: [{ opId: 'exp-op1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }] }),
    ], { now: () => clockMs })
    assert.equal(afterExpRetry2.exitCode, 1)
    assert.equal(afterExpRetry2.output.completed.length, 0)
    assert.equal(afterExpRetry2.output.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')

    // 3b. createdAt + expiresInHours (without expiresAt): valid before createdAt + 1h, expired after, never extended on restart/retry
    const hoursGrantFile = path.join(tmpDir, 'grant-hours.json')
    const pastTwoHoursIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    fs.writeFileSync(hoursGrantFile, JSON.stringify({
      grantId: 'g-created-hours',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
      createdAt: pastTwoHoursIso,
      expiresInHours: 1,
    }), 'utf8')

    const expiredHoursApply = runLocalCli([
      '--workspace', wsFile, '--grant', hoursGrantFile, 'apply-changes',
      JSON.stringify({
        batchId: 'b-expired-hours',
        operations: [
          { opId: 'eh1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
          { opId: 'eh2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
          { opId: 'eh3', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'revisit' },
        ],
      }),
    ])
    assert.equal(expiredHoursApply.exitCode, 1)
    assert.equal(expiredHoursApply.output.ok, false)
    assert.equal(expiredHoursApply.output.completed.length, 0)
    assert.equal(expiredHoursApply.output.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')
    assert.equal(expiredHoursApply.output.unexecuted.length, 2)
    assert.equal(expiredHoursApply.output.unexecuted[0].reason, 'HALTED_AFTER_EXPIRY')

    // Reopening / retrying in CLI cannot extend createdAt + expiresInHours
    const expiredHoursRetry = runLocalCli(['--workspace', wsFile, '--grant', hoursGrantFile, 'list-layers'])
    assert.equal(expiredHoursRetry.exitCode, 1)
    assert.equal(expiredHoursRetry.output.errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')
    assert.equal(expiredHoursRetry.output.layers, undefined)
    const wsAfterExpiredHours = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
    assert.equal(wsAfterExpiredHours.entries.find(e => e.entryId === 'e1').values.f_status, 'queued')
    assert.equal(wsAfterExpiredHours.entries.find(e => e.entryId === 'e1').revision, 1)

    // Same createdAt + expiresInHours IS allowed when clock is within 1 hour of createdAt
    const activeHoursRes = runLocalCli(
      ['--workspace', wsFile, '--grant', hoursGrantFile, 'list-layers'],
      { now: () => Date.parse(pastTwoHoursIso) + 30 * 60 * 1000 },
    )
    assert.equal(activeHoursRes.exitCode, 0)
    assert.equal(activeHoursRes.output.layers.length, 1)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 4. Real wall-clock short TTL check (issuedAt + ttlMs expires naturally)
  const realHost = createLocalAgentHost({
    workspace: makeSampleWorkspace(),
    grant: {
      grantId: 'g-real-short-ttl',
      allowedLayers: ['arch'],
      allowedOps: ['read'],
      issuedAtMs: Date.now(),
      ttlMs: 30,
    },
  })
  assert.equal(realHost.listLayers().ok, true)
  await new Promise(r => setTimeout(r, 50))
  assert.equal(realHost.listLayers().errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')
})

test('Batch idempotency (batchId + opId): mid-batch revoke/expiry reports reasons for unwritten ops, re-auth applies only unwritten items without re-bumping revision, and persist failure rolls back', () => {
  function makeThreeEntryWorkspace() {
    const ws = makeSampleWorkspace()
    ws.entries.push({
      entryId: 'e3',
      layerId: 'arch',
      revision: 1,
      values: { f_title: '南岸灯塔', f_status: 'queued', f_note: '初勘' },
    })
    return ws
  }

  // Scenario A: Mid-batch revocation -> persist op1 -> re-authorize -> retry same batchId + opId
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-batch-idem-'))
  try {
    const wsFile = path.join(tmpDir, 'workspace.json')
    const initialWs = makeThreeEntryWorkspace()
    fs.writeFileSync(wsFile, JSON.stringify(initialWs), 'utf8')

    const batchOps = [
      { opId: 'op-1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
      { opId: 'op-2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
      { opId: 'op-3', kind: 'write_field', layerId: 'arch', entryId: 'e3', fieldKey: 'f_status', value: 'visited' },
    ]
    const grantSpec = {
      grantId: 'g-batch-1',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    }

    const ws1 = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
    const host1 = createLocalAgentHost({
      workspace: ws1,
      grant: grantSpec,
      onPersist(updated) {
        fs.writeFileSync(wsFile, JSON.stringify(updated, null, 2) + '\n', 'utf8')
      },
    })

    const run1 = host1.applyChanges({
      batchId: 'batch-revoke-01',
      operations: batchOps,
      onBeforeStep(i) {
        if (i === 1) host1.revoke()
      },
    })
    assert.equal(run1.ok, false)
    assert.equal(run1.persisted, true)
    assert.equal(run1.completed.length, 1)
    assert.equal(run1.completed[0].opId, 'op-1')
    assert.equal(run1.completed[0].revision, 2)
    assert.equal(run1.rejected.length, 1)
    assert.equal(run1.rejected[0].opId, 'op-2')
    assert.equal(run1.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_REVOKED')
    assert.equal(run1.rejected[0].reason, 'STARMAP_AGENT_GRANT_REVOKED')
    assert.equal(run1.unexecuted.length, 1)
    assert.equal(run1.unexecuted[0].opId, 'op-3')
    assert.equal(run1.unexecuted[0].reason, 'HALTED_AFTER_REVOCATION')

    // Reopen persisted JSON workspace with a fresh re-authorized grant and retry the exact same batch
    const ws2 = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
    const host2 = createLocalAgentHost({
      workspace: ws2,
      grant: { ...grantSpec, grantId: 'g-batch-2' },
      onPersist(updated) {
        fs.writeFileSync(wsFile, JSON.stringify(updated, null, 2) + '\n', 'utf8')
      },
    })

    const previewResume = host2.previewChanges({ batchId: 'batch-revoke-01', operations: batchOps })
    assert.equal(previewResume.ok, true)
    assert.equal(previewResume.items[0].alreadyApplied, true)
    assert.equal(previewResume.items[1].alreadyApplied, undefined)

    const run2 = host2.applyChanges({ batchId: 'batch-revoke-01', operations: batchOps })
    assert.equal(run2.ok, true)
    assert.equal(run2.persisted, true)
    assert.deepEqual(run2.alreadyApplied.map(a => a.opId), ['op-1'])
    assert.deepEqual(run2.completed.map(c => c.opId), ['op-2', 'op-3'])
    assert.equal(run2.rejected.length, 0)
    assert.equal(run2.unexecuted.length, 0)

    const verified = host2.verifyRecords({ layerId: 'arch', entryIds: ['e1', 'e2', 'e3'] })
    const byId = new Map(verified.records.map(r => [r.entryId, r]))
    assert.equal(byId.get('e1').revision, 2, 'op-1 revision must not increment a second time')
    assert.equal(byId.get('e2').revision, 2)
    assert.equal(byId.get('e3').revision, 2)
    assert.equal(byId.get('e1').values.f_status, 'visited')
    assert.equal(byId.get('e2').values.f_status, 'visited')
    assert.equal(byId.get('e3').values.f_status, 'visited')

    // Replaying the completed batch again is a no-op with 0 extra revision bumps
    const run3 = host2.applyChanges({ batchId: 'batch-revoke-01', operations: batchOps })
    assert.equal(run3.ok, true)
    assert.equal(run3.completed.length, 0)
    assert.equal(run3.alreadyApplied.length, 3)
    assert.equal(host2.verifyRecords({ layerId: 'arch', entryIds: ['e1'] }).records[0].revision, 2)

    // Reusing the same batchId + opId with a conflicting value is rejected
    const conflict = host2.applyChanges({
      batchId: 'batch-revoke-01',
      operations: [{ opId: 'op-1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'different' }],
    })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.completed.length, 0)
    assert.equal(conflict.rejected[0].errorCode, 'STARMAP_AGENT_OP_ID_CONFLICT')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // Scenario B: Mid-batch expiry -> concrete reasons for both unwritten items -> reauthorize -> resume
  let clockMs = Date.parse('2026-12-27T01:00:00.000Z')
  const expWs = makeThreeEntryWorkspace()
  const expHost = createLocalAgentHost({
    workspace: expWs,
    grant: {
      grantId: 'g-exp-batch-1',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
      expiresAtMs: clockMs + 500,
    },
    now: () => clockMs,
  })
  const expOps = [
    { opId: 'eop-1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
    { opId: 'eop-2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
    { opId: 'eop-3', kind: 'write_field', layerId: 'arch', entryId: 'e3', fieldKey: 'f_status', value: 'visited' },
  ]
  const expRun1 = expHost.applyChanges({
    batchId: 'batch-exp-01',
    operations: expOps,
    onBeforeStep(i) {
      if (i === 1) clockMs += 1000
    },
  })
  assert.equal(expRun1.ok, false)
  assert.equal(expRun1.completed.length, 1)
  assert.equal(expRun1.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_EXPIRED')
  assert.equal(expRun1.rejected[0].reason, 'STARMAP_AGENT_GRANT_EXPIRED')
  assert.equal(expRun1.unexecuted[0].reason, 'HALTED_AFTER_EXPIRY')

  assert.equal(expHost.reauthorize({
    grantId: 'g-exp-batch-2',
    allowedLayers: ['arch'],
    allowedFieldsByLayer: { arch: ['f_status'] },
    allowedOps: ['read', 'write_field'],
    expiresAtMs: clockMs + 5000,
  }).ok, true)

  const expRun2 = expHost.applyChanges({ batchId: 'batch-exp-01', operations: expOps })
  assert.equal(expRun2.ok, true)
  assert.deepEqual(expRun2.alreadyApplied.map(a => a.opId), ['eop-1'])
  assert.deepEqual(expRun2.completed.map(c => c.opId), ['eop-2', 'eop-3'])
  assert.equal(expWs.entries.find(e => e.entryId === 'e1').revision, 2)
  assert.equal(expWs.entries.find(e => e.entryId === 'e2').revision, 2)
  assert.equal(expWs.entries.find(e => e.entryId === 'e3').revision, 2)

  // Scenario C: Persistence failure rolls back in-memory mutations & idempotency ledger and reports failure
  let shouldFailPersist = true
  const failWs = makeThreeEntryWorkspace()
  const failHost = createLocalAgentHost({
    workspace: failWs,
    grant: {
      grantId: 'g-persist-fail',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    },
    onPersist() {
      if (shouldFailPersist) throw new Error('Simulated disk full error')
    },
  })
  const failOps = [
    { opId: 'pf-1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
    { opId: 'pf-2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
  ]
  const failedRes = failHost.applyChanges({ batchId: 'batch-pf-01', operations: failOps })
  assert.equal(failedRes.ok, false)
  assert.equal(failedRes.persisted, false)
  assert.equal(failedRes.errorCode, 'STARMAP_PERSIST_FAILED')
  assert.equal(failedRes.completed.length, 0)
  assert.equal(failedRes.rejected.length, 2)
  assert.equal(failWs.entries.find(e => e.entryId === 'e1').values.f_status, 'queued')
  assert.equal(failWs.entries.find(e => e.entryId === 'e1').revision, 1)
  assert.equal(failWs.entries.find(e => e.entryId === 'e2').revision, 1)
  assert.equal(failWs._agentAppliedOps, undefined)

  // Once persistence recovers, retrying the same batchId + opId applies both cleanly
  shouldFailPersist = false
  const recoveredRes = failHost.applyChanges({ batchId: 'batch-pf-01', operations: failOps })
  assert.equal(recoveredRes.ok, true)
  assert.equal(recoveredRes.persisted, true)
  assert.equal(recoveredRes.completed.length, 2)
  assert.equal(failWs.entries.find(e => e.entryId === 'e1').revision, 2)
  assert.equal(failWs.entries.find(e => e.entryId === 'e2').revision, 2)
})

test('CLI --grant file live revocation: same-process next request detects revocation and blocks further writes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starmap-cli-live-revoke-'))
  try {
    const wsFile = path.join(tmpDir, 'workspace.json')
    const grantFile = path.join(tmpDir, 'grant.json')
    fs.writeFileSync(wsFile, JSON.stringify(makeSampleWorkspace()), 'utf8')
    const activeGrant = {
      grantId: 'g-cli-live',
      allowedLayers: ['arch'],
      allowedFieldsByLayer: { arch: ['f_status'] },
      allowedOps: ['read', 'write_field'],
    }
    fs.writeFileSync(grantFile, JSON.stringify(activeGrant), 'utf8')

    // 1. Repeated runLocalCli calls in the same process perceive --grant revocation on disk
    const firstWrite = runLocalCli([
      '--workspace', wsFile, '--grant', grantFile, 'apply-changes',
      JSON.stringify({
        batchId: 'cli-live-batch',
        operations: [{ opId: 'op1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' }],
      }),
    ])
    assert.equal(firstWrite.exitCode, 0)
    assert.equal(firstWrite.output.completed.length, 1)

    fs.writeFileSync(grantFile, JSON.stringify({ ...activeGrant, revoked: true }), 'utf8')

    const blockedWrite = runLocalCli([
      '--workspace', wsFile, '--grant', grantFile, 'apply-changes',
      JSON.stringify({
        batchId: 'cli-live-batch',
        operations: [{ opId: 'op2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' }],
      }),
    ])
    assert.equal(blockedWrite.exitCode, 1)
    assert.equal(blockedWrite.output.ok, false)
    assert.equal(blockedWrite.output.completed.length, 0)
    assert.equal(blockedWrite.output.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_REVOKED')

    const persistedWs = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
    assert.equal(persistedWs.entries.find(e => e.entryId === 'e2').values.f_status, 'queued')

    // 2. Persistent same-process CLI session (createLocalCliSession) also reloads --grant live on every call
    fs.writeFileSync(grantFile, JSON.stringify({ ...activeGrant, grantId: 'g-cli-live-2' }), 'utf8')
    const session = createLocalCliSession({ workspacePath: wsFile, grantPath: grantFile })

    const resumed = session.run('apply-changes', {
      batchId: 'cli-live-batch',
      operations: [
        { opId: 'op1', kind: 'write_field', layerId: 'arch', entryId: 'e1', fieldKey: 'f_status', value: 'visited' },
        { opId: 'op2', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'visited' },
      ],
    })
    assert.equal(resumed.exitCode, 0)
    assert.deepEqual(resumed.output.alreadyApplied.map(a => a.opId), ['op1'])
    assert.deepEqual(resumed.output.completed.map(c => c.opId), ['op2'])

    // Revoke grant file while session stays alive in the same process
    fs.writeFileSync(grantFile, JSON.stringify({ ...activeGrant, grantId: 'g-cli-live-2', revoked: true }), 'utf8')

    const sessionListBlocked = session.run('list-layers')
    assert.equal(sessionListBlocked.exitCode, 1)
    assert.equal(sessionListBlocked.output.errorCode, 'STARMAP_AGENT_GRANT_REVOKED')
    assert.equal(sessionListBlocked.output.layers, undefined)

    const sessionWriteBlocked = session.run('apply-changes', {
      operations: [{ opId: 'op3', kind: 'write_field', layerId: 'arch', entryId: 'e2', fieldKey: 'f_status', value: 'revisit' }],
    })
    assert.equal(sessionWriteBlocked.exitCode, 1)
    assert.equal(sessionWriteBlocked.output.rejected[0].errorCode, 'STARMAP_AGENT_GRANT_REVOKED')

    // Removing the grant file immediately fails closed as GRANT_REQUIRED
    fs.rmSync(grantFile)
    const sessionDeletedGrant = session.run('list-layers')
    assert.equal(sessionDeletedGrant.exitCode, 1)
    assert.equal(sessionDeletedGrant.output.errorCode, 'STARMAP_AGENT_GRANT_REQUIRED')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
