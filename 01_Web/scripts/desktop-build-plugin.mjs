import path from 'node:path'

const VIRTUAL_ID = 'virtual:starmap-private-data'
const RESOLVED_VIRTUAL_ID = `\0${VIRTUAL_ID}`

/**
 * Desktop prebuilt bundle plugin (only active when STARMAP_DESKTOP_BUILD=1 and mode === 'personal').
 *
 * - Keeps React, Cesium, and all third-party libraries in minified production mode.
 * - Enables local-editor gates (`import.meta.env.DEV`) exclusively inside `01_Web/src/` so the
 *   prebuilt desktop bundle can talk to the loopback local-editor middleware without shipping Vite.
 * - Resolves `virtual:starmap-private-data` to read live per-user state from
 *   `globalThis.__STARMAP_DESKTOP_PRIVATE_DATA__` (injected by `desktop-static-server.mjs` at
 *   `/__starmap/desktop-runtime.js`), guaranteeing zero private user data is ever baked into dist.
 */
export function desktopBuildPlugin({ srcRoot }) {
  const normalizedSrcRoot = path.resolve(srcRoot).replace(/\\/g, '/').toLowerCase() + '/'

  return {
    name: 'starmap-desktop-prebuilt-bundle',
    enforce: 'pre',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID
      return null
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return null
      return [
        'const rt = globalThis.__STARMAP_DESKTOP_PRIVATE_DATA__ ?? {};',
        'export const privateReadModelUrl = rt.privateReadModelUrl;',
        'export const privateLegacyUnmigrated = rt.privateLegacyUnmigrated === true;',
        'export const privateStoreRevision = rt.privateStoreRevision;',
        'export const privateStoreReadOnly = rt.privateStoreReadOnly === true;',
        'export const privateStoreMigrationRequired = rt.privateStoreMigrationRequired === true;',
        'export const privateStoreRecoveryRequired = rt.privateStoreRecoveryRequired === true;',
      ].join('\n')
    },
    transform(code, id) {
      const cleanId = id.split('?')[0].replace(/\\/g, '/').toLowerCase()
      if (!cleanId.startsWith(normalizedSrcRoot)) return null
      if (!code.includes('import.meta.env.DEV')) return null
      return {
        code: code.replace(/\bimport\.meta\.env\.DEV\b/g, 'true'),
        map: null,
      }
    },
    transformIndexHtml(html) {
      const scriptTag = '<script src="/__starmap/desktop-runtime.js"></script>'
      if (html.includes(scriptTag)) return html
      if (html.includes('<meta charset="UTF-8" />')) {
        return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    ${scriptTag}`)
      }
      return html.replace('</head>', `    ${scriptTag}\n  </head>`)
    },
  }
}
