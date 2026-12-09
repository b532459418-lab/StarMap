import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com'

export function findSignTool(explicitPath = process.env.STARMAP_SIGNTOOL_PATH) {
  if (explicitPath && existsSync(explicitPath)) return explicitPath
  const kitsBin = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
  if (existsSync(kitsBin)) {
    const versions = readdirSync(kitsBin)
      .filter(name => /^\d+\.\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .reverse()
    for (const ver of versions) {
      const candidate = path.join(kitsBin, ver, 'x64', 'signtool.exe')
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function buildSignArgs({ targetFile, env = process.env, description = 'StarMap Desktop', url = 'https://starmap.app' }) {
  const timestampUrl = env.STARMAP_TIMESTAMP_URL || DEFAULT_TIMESTAMP_URL
  const pfx = env.STARMAP_WIN_CERT_PFX
  const pfxPassword = env.STARMAP_WIN_CERT_PASSWORD
  const sha1 = env.STARMAP_WIN_CERT_SHA1

  const args = ['sign', '/fd', 'SHA256', '/tr', timestampUrl, '/td', 'SHA256', '/d', description, '/du', url]
  if (pfx) {
    args.push('/f', pfx)
    if (pfxPassword) args.push('/p', pfxPassword)
  } else if (sha1) {
    args.push('/sha1', sha1)
    if (env.STARMAP_WIN_CERT_STORE) args.push('/s', env.STARMAP_WIN_CERT_STORE)
  } else {
    return null
  }
  args.push(targetFile)
  return args
}

export function signWindowsFiles(files, options = {}) {
  const dryRun = options.dryRun === true
  const env = options.env || process.env
  const signTool = findSignTool(options.signToolPath || env.STARMAP_SIGNTOOL_PATH)
  const report = {
    dryRun,
    signTool,
    timestampUrl: env.STARMAP_TIMESTAMP_URL || DEFAULT_TIMESTAMP_URL,
    credentialMode: env.STARMAP_WIN_CERT_PFX ? 'pfx' : env.STARMAP_WIN_CERT_SHA1 ? 'cert-store-sha1' : 'unconfigured',
    files: [],
  }

  for (const file of files) {
    const abs = path.resolve(file)
    if (!existsSync(abs)) throw new Error(`Cannot sign missing file: ${abs}`)
    const signArgs = buildSignArgs({ targetFile: abs, env, description: options.description, url: options.url })
    const verifyArgs = ['verify', '/pa', '/v', abs]

    if (dryRun) {
      report.files.push({
        file: abs,
        status: signTool ? 'ready-for-cert' : 'signtool-missing',
        plannedSignCommand: signArgs
          ? [signTool || 'signtool.exe', ...signArgs.map((a, i, arr) => (arr[i - 1] === '/p' ? '***' : a))]
          : [signTool || 'signtool.exe', 'sign', '/fd', 'SHA256', '/tr', report.timestampUrl, '/td', 'SHA256', '<CERT_REQUIRED>', abs],
        plannedVerifyCommand: [signTool || 'signtool.exe', ...verifyArgs],
      })
      continue
    }

    if (!signTool) {
      throw new Error('Windows SDK signtool.exe not found; set STARMAP_SIGNTOOL_PATH or install Windows 10/11 SDK')
    }
    if (!signArgs) {
      throw new Error('Missing Windows code-signing credentials: set STARMAP_WIN_CERT_PFX (+ STARMAP_WIN_CERT_PASSWORD) or STARMAP_WIN_CERT_SHA1')
    }

    execFileSync(signTool, signArgs, { stdio: 'inherit' })
    execFileSync(signTool, verifyArgs, { stdio: 'inherit' })
    report.files.push({ file: abs, status: 'signed-and-verified' })
  }

  return report
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const files = args.filter(a => !a.startsWith('--'))
  if (files.length === 0) {
    console.error('Usage: node desktop/scripts/sign-windows-release.mjs [--dry-run] <file1> [file2 ...]')
    process.exit(2)
  }
  const result = signWindowsFiles(files, { dryRun })
  console.log(JSON.stringify(result, null, 2))
}
