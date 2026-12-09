import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { signWindowsFiles } from './sign-windows-release.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const WEB_DIR = path.join(ROOT, '01_Web')
const DESKTOP_DIR = path.join(ROOT, 'desktop')
const NATIVE_DIR = path.join(DESKTOP_DIR, 'native')

const DEFAULT_MAX_INSTALLER_MIB = 120
const RUNTIME_ROOT_PACKAGES = ['sharp', 'undici', 'world-countries']

function parseCliArgs(argv) {
  const opts = {
    version: '0.1.8',
    outDir: path.join(ROOT, 'desktop', '.slim-build'),
    maxMib: DEFAULT_MAX_INSTALLER_MIB,
    exePath: null,
    nodeExePath: process.execPath,
    vcRuntimeDir: null,
    webView2Installer: null,
    nodeModulesSource: null,
    skipCargo: false,
    skipWebBuild: false,
    stageOnly: false,
    sign: false,
    signDryRun: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--version') opts.version = argv[++i]
    else if (a === '--out-dir') opts.outDir = path.resolve(argv[++i])
    else if (a === '--max-mib') opts.maxMib = Number(argv[++i])
    else if (a === '--exe') opts.exePath = path.resolve(argv[++i])
    else if (a === '--node-exe') opts.nodeExePath = path.resolve(argv[++i])
    else if (a === '--vcruntime-dir') opts.vcRuntimeDir = path.resolve(argv[++i])
    else if (a === '--webview2-installer') opts.webView2Installer = path.resolve(argv[++i])
    else if (a === '--node-modules-source') opts.nodeModulesSource = path.resolve(argv[++i])
    else if (a === '--skip-cargo') opts.skipCargo = true
    else if (a === '--skip-web-build') opts.skipWebBuild = true
    else if (a === '--stage-only') opts.stageOnly = true
    else if (a === '--sign') opts.sign = true
    else if (a === '--sign-dry-run') opts.signDryRun = true
  }
  return opts
}

function findVcVars64() {
  for (const cand of [
    process.env.STARMAP_VCVARS64_PATH,
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat',
  ].filter(Boolean)) {
    if (existsSync(cand)) return cand
  }
  return null
}

function runCargoRelease(manifestPath, cwd) {
  const cargoArgs = ['build', '--release', '--manifest-path', manifestPath, '--locked', '--bin', 'starmap-managed-spike']
  const vcvars = process.platform === 'win32' ? findVcVars64() : null
  if (vcvars) {
    const cmdLine = `call "${vcvars}" >nul && cargo ${cargoArgs.map(a => `"${a}"`).join(' ')}`
    execFileSync('cmd.exe', ['/d', '/s', '/c', cmdLine], { cwd, stdio: 'inherit' })
  } else {
    execFileSync('cargo', cargoArgs, { cwd, stdio: 'inherit' })
  }
}

function findMakensis() {
  const candidates = [
    process.env.STARMAP_MAKENSIS_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'tauri', 'NSIS', 'makensis.exe') : null,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local', 'tauri', 'NSIS', 'makensis.exe') : null,
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ].filter(Boolean)
  for (const cand of candidates) {
    if (existsSync(cand)) return cand
  }
  throw new Error('NSIS makensis.exe not found; set STARMAP_MAKENSIS_PATH or install NSIS 3')
}

function walkStats(dir) {
  let bytes = 0
  let files = 0
  if (!existsSync(dir)) return { bytes, files }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = walkStats(full)
      bytes += sub.bytes
      files += sub.files
    } else if (entry.isFile()) {
      bytes += statSync(full).size
      files += 1
    }
  }
  return { bytes, files }
}

function traceReachableWebFiles(webDir) {
  const entry = path.join(webDir, 'scripts', 'local-editor-plugin.mjs')
  const visited = new Set()

  function resolveLocal(fromFile, spec) {
    const raw = path.resolve(path.dirname(fromFile), spec)
    for (const cand of [
      raw, `${raw}.mjs`, `${raw}.js`, `${raw}.ts`, `${raw}.json`,
      path.join(raw, 'index.mjs'), path.join(raw, 'index.js'), path.join(raw, 'index.ts'),
    ]) {
      if (existsSync(cand) && statSync(cand).isFile()) return cand
    }
    return null
  }

  function walk(file) {
    if (visited.has(file)) return
    visited.add(file)
    if (file.endsWith('.json')) return
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
      const spec = m[1]
      if (spec.startsWith('.')) {
        const next = resolveLocal(file, spec)
        if (next) walk(next)
      }
    }
  }

  walk(entry)
  // Include offline GeoNames city catalog data file loaded via URL
  const geonames = path.join(webDir, 'scripts', 'geonames-cities.json.gz')
  if (existsSync(geonames)) visited.add(geonames)

  return [...visited].map(f => path.relative(webDir, f))
}

function collectRuntimeNpmPackages(nodeModulesDir, rootNames) {
  const selected = new Set()
  const queue = [...rootNames]

  function pkgDir(name) {
    return path.join(nodeModulesDir, ...name.split('/'))
  }

  while (queue.length > 0) {
    const name = queue.shift()
    if (selected.has(name)) continue
    const dir = pkgDir(name)
    if (!existsSync(dir)) continue
    selected.add(name)

    const pkgJsonPath = path.join(dir, 'package.json')
    if (!existsSync(pkgJsonPath)) continue
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))

    for (const dep of Object.keys(pkg.dependencies || {})) {
      if (!selected.has(dep)) queue.push(dep)
    }
    for (const opt of Object.keys(pkg.optionalDependencies || {})) {
      // Keep only Windows x64 native prebuilds (skip linux/darwin/arm64/ia32/wasm binaries)
      if (/-(linux|darwin|freebsd|android|wasm|arm64|arm|ia32|s390x|ppc64|riscv64)/i.test(opt)) continue
      if (existsSync(pkgDir(opt)) && !selected.has(opt)) queue.push(opt)
    }
  }

  return [...selected].sort()
}

function shouldKeepNodeModuleFile(pkgName, relPath) {
  const norm = relPath.replace(/\\/g, '/')
  // Prune 18.5 MiB unused GeoJSON country polygon files from world-countries (only countries.json is imported).
  if (pkgName === 'world-countries' && (norm.startsWith('data/') || norm === 'data')) return false
  // Prune non-runtime docs, source maps, type declarations, and tests.
  if (/\.(d\.ts|d\.mts|d\.cts|map|md|markdown)$/i.test(norm) && !/license/i.test(norm)) return false
  if (/(^|\/)(test|tests|__tests__|docs|example|examples|\.github)(\/|$)/i.test(norm)) return false
  // Prune sharp C++ source headers (not needed when prebuilt win32-x64 native addon is present)
  if (pkgName === 'sharp' && (norm.startsWith('src/') || norm === 'src')) return false
  return true
}

function copyPrunedRuntimeNodeModules(sourceNodeModules, targetNodeModules) {
  const pkgNames = collectRuntimeNpmPackages(sourceNodeModules, RUNTIME_ROOT_PACKAGES)
  mkdirSync(targetNodeModules, { recursive: true })
  for (const name of pkgNames) {
    const src = path.join(sourceNodeModules, ...name.split('/'))
    const dst = path.join(targetNodeModules, ...name.split('/'))
    mkdirSync(path.dirname(dst), { recursive: true })
    cpSync(src, dst, {
      recursive: true,
      filter(srcPath) {
        const rel = path.relative(src, srcPath)
        if (!rel) return true
        return shouldKeepNodeModuleFile(name, rel)
      },
    })
  }
  return pkgNames
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const makensis = opts.stageOnly ? null : findMakensis()
  const stageDir = path.join(opts.outDir, 'stage')
  const packagesDir = path.join(opts.outDir, 'packages')
  const outputExe = path.join(packagesDir, `StarMap-${opts.version}-x64-setup.exe`)
  const reportFile = path.join(opts.outDir, 'size-report.json')

  mkdirSync(opts.outDir, { recursive: true })
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  mkdirSync(packagesDir, { recursive: true })

  // 1. Build or locate Release StarMap.exe
  let builtExe = opts.exePath
  if (!builtExe) {
    if (!opts.skipCargo) {
      console.log('[1/5] Building optimized release StarMap.exe via Cargo...')
      runCargoRelease(path.join(NATIVE_DIR, 'Cargo.toml'), ROOT)
    }
    builtExe = path.join(NATIVE_DIR, 'target', 'release', 'starmap-managed-spike.exe')
  }
  if (!existsSync(builtExe)) throw new Error(`Missing StarMap binary: ${builtExe}`)

  // 2. Build prebuilt desktop SPA (`01_Web/dist-desktop`)
  const sourceNodeModules = opts.nodeModulesSource || path.join(WEB_DIR, 'node_modules')
  if (!existsSync(sourceNodeModules)) {
    throw new Error(`Missing node_modules at ${sourceNodeModules}; run npm ci in 01_Web or pass --node-modules-source`)
  }

  const distDesktopDir = path.join(WEB_DIR, 'dist-desktop')
  if (!opts.skipWebBuild) {
    console.log('[2/5] Building prebuilt desktop web bundle (01_Web/dist-desktop)...')
    const viteBin = path.join(sourceNodeModules, 'vite', 'bin', 'vite.js')
    const buildEnv = {
      ...process.env,
      STARMAP_DESKTOP_BUILD: '1',
      VITE_DESKTOP_LOCAL: '1',
      VITE_MAP_SOURCE: 'local',
      VITE_GITHUB_REPOSITORY: 'offline-prototype',
      NODE_PATH: sourceNodeModules,
    }
    execFileSync(process.execPath, [viteBin, 'build', '--mode', 'personal', '--outDir', distDesktopDir, '--emptyOutDir'], {
      cwd: WEB_DIR,
      env: buildEnv,
      stdio: 'inherit',
    })
  }
  if (!existsSync(path.join(distDesktopDir, 'index.html'))) {
    throw new Error(`Missing prebuilt desktop bundle at ${distDesktopDir}`)
  }

  // 3. Stage minimal self-contained desktop payload
  console.log('[3/5] Staging slim desktop payload...')
  const stagedExe = path.join(stageDir, 'StarMap.exe')
  copyFileSync(builtExe, stagedExe)
  copyFileSync(path.join(DESKTOP_DIR, 'desktop-service.mjs'), path.join(stageDir, 'desktop-service.mjs'))
  copyFileSync(path.join(DESKTOP_DIR, 'desktop-static-server.mjs'), path.join(stageDir, 'desktop-static-server.mjs'))
  writeFileSync(path.join(stageDir, 'version.txt'), `${opts.version}\n`, 'utf8')

  for (const noticeFile of ['LICENSE', 'NOTICE.md', 'THIRD_PARTY_NOTICES.md']) {
    const src = path.join(ROOT, noticeFile)
    if (existsSync(src)) copyFileSync(src, path.join(stageDir, noticeFile))
  }

  // Node runtime
  const runtimeDir = path.join(stageDir, 'runtime')
  mkdirSync(runtimeDir, { recursive: true })
  copyFileSync(opts.nodeExePath, path.join(runtimeDir, 'node.exe'))
  const nodeLicense = path.join(path.dirname(opts.nodeExePath), 'LICENSE')
  if (existsSync(nodeLicense)) copyFileSync(nodeLicense, path.join(runtimeDir, 'LICENSE.txt'))

  // Optional VC++ runtime DLLs alongside StarMap.exe
  const vcDir = opts.vcRuntimeDir || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll']) {
    const dllSrc = path.join(vcDir, dll)
    if (existsSync(dllSrc)) copyFileSync(dllSrc, path.join(stageDir, dll))
  }

  // Copy prebuilt dist-desktop + package.json (needed for ESM `"type": "module"`)
  const stagedWeb = path.join(stageDir, '01_Web')
  mkdirSync(stagedWeb, { recursive: true })
  copyFileSync(path.join(WEB_DIR, 'package.json'), path.join(stagedWeb, 'package.json'))
  cpSync(distDesktopDir, path.join(stagedWeb, 'dist-desktop'), { recursive: true })

  // Copy ONLY reachable runtime scripts + src files
  const reachableFiles = traceReachableWebFiles(WEB_DIR)
  for (const rel of reachableFiles) {
    const src = path.join(WEB_DIR, rel)
    const dst = path.join(stagedWeb, rel)
    mkdirSync(path.dirname(dst), { recursive: true })
    copyFileSync(src, dst)
  }

  // Copy pruned runtime node_modules (sharp, undici, world-countries without 18.5 MiB GeoJSON data)
  const runtimePackages = copyPrunedRuntimeNodeModules(sourceNodeModules, path.join(stagedWeb, 'node_modules'))

  // Optional signing of StarMap.exe before NSIS packaging
  let signReportExe = null
  if (opts.sign || opts.signDryRun) {
    signReportExe = signWindowsFiles([stagedExe], { dryRun: opts.signDryRun })
  }

  // 4. Build LZMA-compressed NSIS installer (unless --stage-only)
  let installerBytes = null
  let installerMib = null
  let signReportSetup = null
  if (!opts.stageOnly) {
    console.log('[4/5] Packaging LZMA NSIS installer...')
    const nsisArgs = [
      `/DPACKAGE_VERSION=${opts.version}`,
      `/DOUTPUT_FILE=${outputExe}`,
      `/DPAYLOAD_DIR=${stageDir}`,
    ]
    if (opts.webView2Installer) {
      nsisArgs.push(`/DWEBVIEW2_INSTALLER=${opts.webView2Installer}`)
    }
    nsisArgs.push(path.join(DESKTOP_DIR, 'installer', 'StarMap.nsi'))
    execFileSync(makensis, nsisArgs, { cwd: DESKTOP_DIR, stdio: 'inherit' })

    if (opts.sign || opts.signDryRun) {
      signReportSetup = signWindowsFiles([outputExe], { dryRun: opts.signDryRun })
    }
    installerBytes = statSync(outputExe).size
    installerMib = +(installerBytes / 1048576).toFixed(2)
  }

  // 5. Measure breakdown and enforce size budget gate
  console.log('[5/5] Computing size breakdown and verifying budget gate...')
  const maxBytes = Math.round(opts.maxMib * 1048576)

  const breakdown = {
    starMapExe: { bytes: statSync(stagedExe).size, mib: +(statSync(stagedExe).size / 1048576).toFixed(2) },
    nodeRuntime: walkStats(runtimeDir),
    distDesktop: walkStats(path.join(stagedWeb, 'dist-desktop')),
    runtimeScriptsAndSrc: {
      files: reachableFiles.length,
      bytes: reachableFiles.reduce((acc, r) => acc + statSync(path.join(stagedWeb, r)).size, 0),
    },
    runtimeNodeModules: { ...walkStats(path.join(stagedWeb, 'node_modules')), packages: runtimePackages },
    totalUnpackedPayload: walkStats(stageDir),
  }
  for (const key of ['nodeRuntime', 'distDesktop', 'runtimeScriptsAndSrc', 'runtimeNodeModules', 'totalUnpackedPayload']) {
    breakdown[key].mib = +(breakdown[key].bytes / 1048576).toFixed(2)
  }

  const report = {
    builtAt: new Date().toISOString(),
    version: opts.version,
    outputExe,
    webview2Mode: opts.webView2Installer ? `bundled:${path.basename(opts.webView2Installer)}` : 'on-demand-bootstrapper',
    installerBytes,
    installerMib,
    budgetMaxMib: opts.maxMib,
    withinBudget: installerBytes === null ? null : installerBytes <= maxBytes,
    baselineMib: 425.24,
    reductionPercent: installerMib === null ? null : +(((425.24 - installerMib) / 425.24) * 100).toFixed(1),
    breakdown,
    signing: {
      exe: signReportExe,
      setup: signReportSetup,
    },
  }

  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(report, null, 2))

  if (report.withinBudget === false) {
    throw new Error(`Installer size ${installerMib} MiB exceeds budget ${opts.maxMib} MiB`)
  }
}

main()
