import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RESOLVED_VIRTUAL_ID = '\0virtual:starmap-private-data'

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.xml': 'text/xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

function contentTypeOf(filePath) {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

function parseRenderedPrivateDataModule(moduleSource) {
  const result = {}
  for (const line of String(moduleSource || '').split(/\r?\n/)) {
    const match = line.match(/^export const ([A-Za-z0-9_]+)\s*=\s*(.+?);?\s*$/)
    if (!match) continue
    const [, key, rawValue] = match
    if (rawValue === 'undefined') {
      result[key] = undefined
    } else {
      try { result[key] = JSON.parse(rawValue) } catch { result[key] = undefined }
    }
  }
  return result
}

function resolveDistFile(distRoot, pathname) {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return null }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const trimmed = decoded.replace(/^\/+/, '')
  const candidate = path.resolve(distRoot, trimmed || 'index.html')
  const allowedRoot = path.resolve(distRoot)
  if (candidate !== allowedRoot && !candidate.startsWith(allowedRoot + path.sep)) return null
  return candidate
}

async function serveStaticFile(request, response, filePath, { immutable = false } = {}) {
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) return false
  response.statusCode = 200
  response.setHeader('Content-Type', contentTypeOf(filePath))
  response.setHeader('Content-Length', info.size)
  response.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-store')
  if (request.method === 'HEAD') {
    response.end()
    return true
  }
  createReadStream(filePath).on('error', () => response.destroy()).pipe(response)
  return true
}

/**
 * Production loopback HTTP server for prebuilt StarMap desktop payloads.
 * Mounts the exact `travelAtlasLocalEditor` middleware without loading Vite at runtime.
 */
export async function createDesktopStaticServer({ appDir, distDir, privateRoot, host = '127.0.0.1', port = 19261 }) {
  const editorPluginUrl = pathToFileURL(path.join(appDir, 'scripts', 'local-editor-plugin.mjs')).href
  const guardUrl = pathToFileURL(path.join(appDir, 'scripts', 'local-editor-request-guard.mjs')).href
  const { travelAtlasLocalEditor } = await import(editorPluginUrl)
  const { crossSiteRequestGuard } = await import(guardUrl)

  const plugin = travelAtlasLocalEditor({
    profile: 'personal',
    privateRoot,
    mapSource: 'local',
    forceSample: false,
  })

  await plugin.configResolved?.({
    command: 'serve',
    mode: 'personal',
    root: appDir,
    build: { outDir: path.relative(appDir, distDir) || 'dist-desktop' },
  })

  const middlewares = [crossSiteRequestGuard]
  const serverShim = {
    middlewares: {
      use(fn) { middlewares.push(fn) },
    },
    ws: {
      send() {},
    },
    watcher: {
      add() {},
      on() {},
    },
    moduleGraph: {
      getModuleById() { return undefined },
      invalidateModule() {},
    },
  }

  await plugin.configureServer?.(serverShim)

  async function runMiddlewares(request, response) {
    let idx = 0
    const next = async () => {
      if (response.writableEnded) return
      if (idx < middlewares.length) {
        const fn = middlewares[idx++]
        let nextCalled = false
        await fn(request, response, () => {
          nextCalled = true
          return next()
        })
        if (!nextCalled && !response.writableEnded) {
          // Middleware handled the response asynchronously or ended it.
        }
        return
      }
      await handleStatic(request, response)
    }
    await next()
  }

  async function handleStatic(request, response) {
    if (response.writableEnded) return
    const url = new URL(request.url ?? '/', `http://${host}:${port}`)
    if (request.method === 'GET' && url.pathname === '/__starmap/desktop-runtime.js') {
      const source = await plugin.load?.(RESOLVED_VIRTUAL_ID)
      const runtimeData = parseRenderedPrivateDataModule(source)
      const body = `window.__STARMAP_DESKTOP_PRIVATE_DATA__ = ${JSON.stringify(runtimeData)};\n`
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.end(body)
      return
    }

    if (!['GET', 'HEAD'].includes(request.method || '')) {
      response.statusCode = 404
      response.end()
      return
    }

    const file = resolveDistFile(distDir, url.pathname)
    if (file) {
      const immutable = url.pathname.startsWith('/assets/') || url.pathname.startsWith('/cesium/')
      if (await serveStaticFile(request, response, file, { immutable })) return
    }

    // SPA fallback for top-level navigation routes without file extensions
    if (!path.extname(url.pathname)) {
      const indexFile = path.join(distDir, 'index.html')
      if (await serveStaticFile(request, response, indexFile, { immutable: false })) return
    }

    response.statusCode = 404
    response.end()
  }

  const httpServer = createServer((request, response) => {
    runMiddlewares(request, response).catch((error) => {
      if (!response.headersSent) {
        response.statusCode = 500
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({ ok: false, error: error?.message || 'Internal desktop server error' }))
      } else if (!response.writableEnded) {
        response.end()
      }
    })
  })

  return {
    httpServer,
    listen() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject)
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject)
          resolve()
        })
      })
    },
    async close() {
      await new Promise(resolve => {
        httpServer.close(() => resolve())
        httpServer.closeAllConnections?.()
      })
      await plugin.buildEnd?.()
    },
  }
}
