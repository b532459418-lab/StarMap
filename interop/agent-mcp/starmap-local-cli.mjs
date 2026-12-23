#!/usr/bin/env node
/**
 * StarMap Core Offline Local Agent CLI (MIT Public Core).
 *
 * Usage:
 *   node interop/agent-mcp/starmap-local-cli.mjs (--workspace <workspace.json> | --db <library.db> [--bridge <lib>]) [--grant <grant.json>] <command> [argsJson]
 *
 * Commands:
 *   list-layers
 *   describe-layer '{"layerId":"arch"}'
 *   search '{"scope":"current","layerId":"arch","query":"图书馆"}'
 *   preview-changes '{"operations":[...]}'
 *   apply-changes '{"operations":[...]}'
 *   verify-records '{"layerId":"arch","entryIds":["e1"]}'
 *   mcp-rpc '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLocalAgentHost, openSqliteBackedAgentHost } from './starmap-local-mcp.mjs'

export function runLocalCli(argv) {
  let workspacePath = null
  let dbPath = null
  let bridgePath = null
  let scope = 'local'
  let grantPath = null
  const positional = []

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--workspace') {
      workspacePath = argv[++i]
    } else if (argv[i] === '--db') {
      dbPath = argv[++i]
    } else if (argv[i] === '--bridge') {
      bridgePath = argv[++i]
    } else if (argv[i] === '--scope') {
      scope = argv[++i]
    } else if (argv[i] === '--grant') {
      grantPath = argv[++i]
    } else {
      positional.push(argv[i])
    }
  }

  if (!workspacePath && !dbPath) {
    return { exitCode: 2, output: { ok: false, errorCode: 'STARMAP_CLI_WORKSPACE_REQUIRED' } }
  }
  const command = positional[0]
  if (!command) {
    return { exitCode: 2, output: { ok: false, errorCode: 'STARMAP_CLI_COMMAND_REQUIRED' } }
  }

  const grant = grantPath ? JSON.parse(fs.readFileSync(path.resolve(grantPath), 'utf8')) : null
  const args = positional[1] ? JSON.parse(positional[1]) : {}

  let host
  if (dbPath) {
    host = openSqliteBackedAgentHost({ dbPath, grant, scope, bridgePath })
  } else {
    const absWorkspace = path.resolve(workspacePath)
    const workspace = JSON.parse(fs.readFileSync(absWorkspace, 'utf8'))
    host = createLocalAgentHost({
      workspace,
      grant,
      onPersist(updated) {
        fs.writeFileSync(absWorkspace, JSON.stringify(updated, null, 2) + '\n', 'utf8')
      },
    })
  }

  if (command === 'mcp-rpc') {
    const rpcRes = host.handleJsonRpc(args)
    return { exitCode: rpcRes.error ? 1 : 0, output: rpcRes }
  }

  const toolMap = {
    'list-layers': 'starmap_list_layers',
    'describe-layer': 'starmap_describe_layer',
    'search': 'starmap_search_records',
    'preview-changes': 'starmap_preview_changes',
    'apply-changes': 'starmap_apply_changes',
    'verify-records': 'starmap_verify_records',
    'official-ai': 'official_ai',
    'hosted-automation': 'hosted_automation',
  }
  const toolName = toolMap[command]
  if (!toolName) {
    return { exitCode: 2, output: { ok: false, errorCode: 'STARMAP_CLI_UNKNOWN_COMMAND', command } }
  }

  const res = host.callTool(toolName, args)
  return { exitCode: res.ok ? 0 : 1, output: res }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { exitCode, output } = runLocalCli(process.argv.slice(2))
  process.stdout.write(JSON.stringify(output, null, 2) + '\n')
  process.exit(exitCode)
}
