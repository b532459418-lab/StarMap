import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('./01_Web/', import.meta.url))
const profile = process.argv[2]
if (!profile || !path.isAbsolute(profile)) throw Error('Expected an absolute desktop profile')

const library = path.join(profile, 'library')
await mkdir(library, { recursive: true })
process.chdir(app)
for (const key of Object.keys(process.env)) {
  if (key.startsWith('VITE_') || key === 'NODE_ENV') delete process.env[key]
}
process.env.STARMAP_PRIVATE_ROOT = library
process.env.VITE_MAP_SOURCE = 'local'
process.env.VITE_DESKTOP_LOCAL = '1'
process.env.VITE_GITHUB_REPOSITORY = 'offline-prototype'
const { createServer } = await import('./01_Web/node_modules/vite/dist/node/index.js')
const origin = 'http://127.0.0.1:19261'
const wantToGoRoutes = new Map([
  ['add', '/__travelatlas/editor/wanttogo'],
  ['note', '/__travelatlas/editor/wanttogo/update'],
  ['visibility', '/__travelatlas/editor/wanttogo/update'],
  ['delete', '/__travelatlas/editor/wanttogo/delete'],
])
const server = await createServer({
  root: app,
  mode: 'personal',
  cacheDir: path.join(profile, 'vite-cache'),
  server: { host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true, fs: { allow: [app] } },
})
try {
  await server.listen()
  console.log(`STARMAP_NODE_READY ${process.pid}`)
  const control = createInterface({ input: process.stdin })
  for await (const line of control) {
    if (line === 'close') break
    const { operation, input, requestId, baseRevision } = JSON.parse(line)
    let reply
    try {
      const route = wantToGoRoutes.get(operation)
      if (!route) throw new Error('Unknown desktop write operation')
      const response = await fetch(origin + route, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-travelatlas-local-editor': '1',
          'x-starmap-request-id': requestId,
          'x-starmap-base-revision': baseRevision,
          origin,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      })
      reply = { status: response.status, body: await response.text() }
    } catch {
      reply = { status: 0, body: '' }
    }
    console.log(`STARMAP_WANT_TO_GO_REPLY ${JSON.stringify({ requestId, ...reply })}`)
  }
} finally {
  await server.close()
}
