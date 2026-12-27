// Real-runtime Node test harness for interop/map-host (starmap-map-host.html + starmap-ui.js).
// Loads the actual tracked HTML and JS scripts into an isolated VM context with a
// faithful DOM, transactional IndexedDB (with persistence across simulated restarts and
// fault injection), synthetic File/Image/Canvas, and zero access to user data or network.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { webcrypto } from 'node:crypto'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAP_HOST_DIR = path.resolve(__dirname, '../map-host')

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function camelToDash(s) {
  return String(s).replace(/[A-Z]/g, m => '-' + m.toLowerCase())
}

function dashToCamel(s) {
  return String(s).replace(/-([a-z0-9])/gi, (_, c) => c.toUpperCase())
}

function parseAttributes(attrText) {
  const attrs = new Map()
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1].toLowerCase()
    const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''))
    attrs.set(key, decodeHtmlEntities(val))
  }
  return attrs
}

function splitTopLevelCommas(selector) {
  const out = []
  let depth = 0
  let inQuote = null
  let cur = ''
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (inQuote) {
      cur += ch
      if (ch === inQuote) inQuote = null
    } else if (ch === '"' || ch === "'") {
      inQuote = ch
      cur += ch
    } else if (ch === '[' || ch === '(') {
      depth++
      cur += ch
    } else if (ch === ']' || ch === ')') {
      depth--
      cur += ch
    } else if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function splitDescendantParts(selector) {
  const out = []
  let depth = 0
  let inQuote = null
  let cur = ''
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (inQuote) {
      cur += ch
      if (ch === inQuote) inQuote = null
    } else if (ch === '"' || ch === "'") {
      inQuote = ch
      cur += ch
    } else if (ch === '[' || ch === '(') {
      depth++
      cur += ch
    } else if (ch === ']' || ch === ')') {
      depth--
      cur += ch
    } else if (/\s/.test(ch) && depth === 0) {
      if (cur) { out.push(cur); cur = '' }
    } else if (ch === '>' && depth === 0) {
      if (cur) { out.push(cur); cur = '' }
      out.push('>')
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

function matchesSimpleSelector(el, rawPart) {
  if (!el || el.nodeType !== 1) return false
  let part = rawPart.trim()
  if (!part) return false
  if (part === '*') return true

  // Handle :not(...)
  const notRe = /:not\(([^)]+)\)/g
  let nm
  while ((nm = notRe.exec(part)) !== null) {
    if (matchesSimpleSelector(el, nm[1])) return false
  }
  part = part.replace(/:not\([^)]+\)/g, '')

  // Pseudo-classes
  if (part.includes(':checked')) {
    if (!el.checked) return false
    part = part.replace(/:checked/g, '')
  }
  if (part.includes(':disabled')) {
    if (!el.disabled) return false
    part = part.replace(/:disabled/g, '')
  }

  // Attribute selectors
  const attrRe = /\[([^\]=^$*]+)(?:([*^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g
  let am
  while ((am = attrRe.exec(part)) !== null) {
    const attrName = am[1].trim().toLowerCase()
    const op = am[2] || null
    const expected = am[3] !== undefined ? am[3] : (am[4] !== undefined ? am[4] : (am[5] !== undefined ? am[5] : null))
    const actual = el.getAttribute(attrName)
    if (op === null) {
      if (actual === null) return false
    } else if (op === '=') {
      if (actual !== expected) return false
    } else if (op === '^=') {
      if (actual === null || !actual.startsWith(expected)) return false
    } else if (op === '$=') {
      if (actual === null || !actual.endsWith(expected)) return false
    } else if (op === '*=') {
      if (actual === null || !actual.includes(expected)) return false
    }
  }
  part = part.replace(/\[[^\]]+\]/g, '')

  // Tag, #id, .class
  const tokenRe = /([#.]?)([a-zA-Z0-9_-]+)/g
  let tm
  let matchedAny = false
  while ((tm = tokenRe.exec(part)) !== null) {
    matchedAny = true
    const prefix = tm[1]
    const ident = tm[2]
    if (prefix === '#') {
      if (el.id !== ident) return false
    } else if (prefix === '.') {
      if (!el.classList.contains(ident)) return false
    } else {
      if (el.tagName !== ident.toUpperCase()) return false
    }
  }
  return matchedAny || rawPart.includes('[') || rawPart.includes(':')
}

function matchesSelector(el, selector) {
  const groups = splitTopLevelCommas(selector)
  for (const group of groups) {
    const parts = splitDescendantParts(group)
    if (!parts.length) continue
    let idx = parts.length - 1
    if (!matchesSimpleSelector(el, parts[idx])) continue
    idx--
    let cur = el
    let ok = true
    while (idx >= 0) {
      if (parts[idx] === '>') {
        idx--
        cur = cur.parentElement
        if (!cur || !matchesSimpleSelector(cur, parts[idx])) { ok = false; break }
        idx--
      } else {
        const target = parts[idx]
        let anc = cur.parentElement
        let found = null
        while (anc) {
          if (matchesSimpleSelector(anc, target)) { found = anc; break }
          anc = anc.parentElement
        }
        if (!found) { ok = false; break }
        cur = found
        idx--
      }
    }
    if (ok) return true
  }
  return false
}

class MiniTextNode {
  constructor(text) {
    this.nodeType = 3
    this.textContent = String(text)
    this.parentElement = null
  }
}

class MiniElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName || 'div').toUpperCase()
    this.ownerDocument = ownerDocument
    this._attrs = new Map()
    this._listeners = new Map()
    this.childNodes = []
    this.parentElement = null
    this.style = {}
    this._value = ''
    this._checked = false
    this._disabled = false
    this._hidden = false
    this._open = false
    this.files = []
    this.scrollTop = 0
    this.scrollLeft = 0
    this.clientHeight = 600
    this.clientWidth = 800
    this.scrollHeight = 600
    this.inert = false

    const self = this
    this.classList = {
      add(...cls) {
        const set = new Set((self.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const c of cls) if (c) set.add(c)
        self.setAttribute('class', [...set].join(' '))
      },
      remove(...cls) {
        const set = new Set((self.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const c of cls) set.delete(c)
        self.setAttribute('class', [...set].join(' '))
      },
      toggle(c, force) {
        const has = this.contains(c)
        const next = force === undefined ? !has : Boolean(force)
        if (next) this.add(c)
        else this.remove(c)
        return next
      },
      contains(c) {
        return (self.getAttribute('class') || '').split(/\s+/).includes(c)
      },
    }

    this.dataset = new Proxy({}, {
      get(_t, prop) {
        if (typeof prop !== 'string') return undefined
        const v = self.getAttribute('data-' + camelToDash(prop))
        return v === null ? undefined : v
      },
      set(_t, prop, val) {
        if (typeof prop === 'string') self.setAttribute('data-' + camelToDash(prop), String(val))
        return true
      },
      deleteProperty(_t, prop) {
        if (typeof prop === 'string') self.removeAttribute('data-' + camelToDash(prop))
        return true
      },
      ownKeys() {
        const keys = []
        for (const k of self._attrs.keys()) {
          if (k.startsWith('data-')) keys.push(dashToCamel(k.slice(5)))
        }
        return keys
      },
      getOwnPropertyDescriptor(_t, prop) {
        const v = self.getAttribute('data-' + camelToDash(String(prop)))
        return v === null ? undefined : { configurable: true, enumerable: true, value: v }
      },
    })
  }

  get id() { return this.getAttribute('id') || '' }
  set id(v) { this.setAttribute('id', String(v || '')) }

  get className() { return this.getAttribute('class') || '' }
  set className(v) { this.setAttribute('class', String(v || '')) }

  get name() { return this.getAttribute('name') || '' }
  set name(v) { this.setAttribute('name', String(v || '')) }

  get type() { return this.getAttribute('type') || '' }
  set type(v) { this.setAttribute('type', String(v || '')) }

  get title() { return this.getAttribute('title') || '' }
  set title(v) { this.setAttribute('title', String(v || '')) }

  get placeholder() { return this.getAttribute('placeholder') || '' }
  set placeholder(v) { this.setAttribute('placeholder', String(v || '')) }

  get href() { return this.getAttribute('href') || '' }
  set href(v) { this.setAttribute('href', String(v || '')) }

  get download() { return this.getAttribute('download') || '' }
  set download(v) { this.setAttribute('download', String(v || '')) }

  get hidden() { return this._hidden }
  set hidden(v) {
    this._hidden = Boolean(v)
    if (this._hidden) this._attrs.set('hidden', '')
    else this._attrs.delete('hidden')
  }

  get disabled() { return this._disabled }
  set disabled(v) {
    this._disabled = Boolean(v)
    if (this._disabled) this._attrs.set('disabled', '')
    else this._attrs.delete('disabled')
  }

  get checked() { return this._checked }
  set checked(v) {
    this._checked = Boolean(v)
    if (this._checked) this._attrs.set('checked', '')
    else this._attrs.delete('checked')
  }

  get open() { return this._open }
  set open(v) {
    this._open = Boolean(v)
    if (this._open) this._attrs.set('open', '')
    else this._attrs.delete('open')
  }

  get value() {
    if (this.tagName === 'SELECT') {
      if (this._value !== '') return this._value
      const opts = this.options
      return opts.length ? opts[0].value : ''
    }
    return this._value
  }
  set value(v) {
    this._value = v == null ? '' : String(v)
    if (this.tagName === 'OPTION') this._attrs.set('value', this._value)
  }

  get options() {
    if (this.tagName !== 'SELECT') return []
    const out = []
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType !== 1) continue
        if (ch.tagName === 'OPTION') out.push(ch)
        else walk(ch)
      }
    }
    walk(this)
    return out
  }

  get selectedOptions() {
    if (this.tagName !== 'SELECT') return []
    const v = this.value
    const hit = this.options.find(o => o.value === v)
    return hit ? [hit] : []
  }

  add(opt) {
    if (opt) this.appendChild(opt)
  }

  get children() {
    return this.childNodes.filter(c => c.nodeType === 1)
  }

  get isConnected() {
    let cur = this
    while (cur) {
      if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true
      cur = cur.parentElement
    }
    return false
  }

  getAttribute(k) {
    const key = String(k).toLowerCase()
    if (key === 'disabled') return this._disabled ? '' : null
    if (key === 'checked') return this._checked ? '' : null
    if (key === 'hidden') return this._hidden ? '' : null
    if (key === 'value' && this.tagName === 'OPTION') return this._value
    return this._attrs.has(key) ? this._attrs.get(key) : null
  }

  setAttribute(k, v) {
    const key = String(k).toLowerCase()
    const val = String(v)
    this._attrs.set(key, val)
    if (key === 'disabled') this._disabled = true
    else if (key === 'checked') this._checked = true
    else if (key === 'hidden') this._hidden = true
    else if (key === 'open') this._open = true
    else if (key === 'value') this._value = val
  }

  removeAttribute(k) {
    const key = String(k).toLowerCase()
    this._attrs.delete(key)
    if (key === 'disabled') this._disabled = false
    else if (key === 'checked') this._checked = false
    else if (key === 'hidden') this._hidden = false
    else if (key === 'open') this._open = false
  }

  hasAttribute(k) {
    return this.getAttribute(k) !== null
  }

  appendChild(node) {
    if (!node) return node
    if (node.parentElement) node.parentElement.removeChild(node)
    node.parentElement = this
    this.childNodes.push(node)
    return node
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      node.parentElement = null
    }
    return node
  }

  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node)
    if (node.parentElement) node.parentElement.removeChild(node)
    const idx = this.childNodes.indexOf(ref)
    node.parentElement = this
    if (idx >= 0) this.childNodes.splice(idx, 0, node)
    else this.childNodes.push(node)
    return node
  }

  replaceChildren(...nodes) {
    for (const ch of this.childNodes) ch.parentElement = null
    this.childNodes = []
    for (const n of nodes) {
      if (typeof n === 'string') this.appendChild(new MiniTextNode(n))
      else if (n) this.appendChild(n)
    }
  }

  get textContent() {
    let out = ''
    for (const ch of this.childNodes) {
      out += ch.nodeType === 3 ? ch.textContent : ch.textContent
    }
    return out
  }

  set textContent(v) {
    for (const ch of this.childNodes) ch.parentElement = null
    this.childNodes = []
    if (v != null && String(v) !== '') {
      const t = new MiniTextNode(String(v))
      t.parentElement = this
      this.childNodes.push(t)
    }
  }

  get innerHTML() {
    return this._rawInnerHTML || this.textContent
  }

  set innerHTML(html) {
    this._rawInnerHTML = String(html || '')
    for (const ch of this.childNodes) ch.parentElement = null
    this.childNodes = []
    if (!this._rawInnerHTML) return
    parseHtmlInto(this, this._rawInnerHTML, this.ownerDocument)
  }

  insertAdjacentHTML(position, html) {
    const tmp = this.ownerDocument.createElement('div')
    parseHtmlInto(tmp, String(html || ''), this.ownerDocument)
    const nodes = tmp.childNodes.slice()
    const pos = String(position || 'beforeend').toLowerCase()
    if (pos === 'beforeend') {
      for (const n of nodes) this.appendChild(n)
    } else if (pos === 'afterbegin') {
      const first = this.childNodes[0] || null
      for (const n of nodes) this.insertBefore(n, first)
    } else if (pos === 'beforebegin' && this.parentElement) {
      for (const n of nodes) this.parentElement.insertBefore(n, this)
    } else if (pos === 'afterend' && this.parentElement) {
      const idx = this.parentElement.childNodes.indexOf(this)
      const ref = idx >= 0 ? (this.parentElement.childNodes[idx + 1] || null) : null
      for (const n of nodes) this.parentElement.insertBefore(n, ref)
    }
  }

  addEventListener(type, fn) {
    if (typeof fn !== 'function') return
    let list = this._listeners.get(type)
    if (!list) { list = []; this._listeners.set(type, list) }
    if (!list.includes(fn)) list.push(fn)
  }

  removeEventListener(type, fn) {
    const list = this._listeners.get(type)
    if (!list) return
    const idx = list.indexOf(fn)
    if (idx >= 0) list.splice(idx, 1)
  }

  dispatchEvent(ev) {
    const event = typeof ev === 'string' ? { type: ev } : (ev || {})
    if (!event.target) event.target = this
    event.currentTarget = this
    if (typeof event.preventDefault !== 'function') event.preventDefault = () => { event.defaultPrevented = true }
    if (typeof event.stopPropagation !== 'function') event.stopPropagation = () => { event._stopped = true }

    const propHandler = this['on' + event.type]
    if (typeof propHandler === 'function') propHandler.call(this, event)

    const list = (this._listeners.get(event.type) || []).slice()
    for (const fn of list) fn.call(this, event)

    if (event.bubbles && !event._stopped && this.parentElement) {
      this.parentElement.dispatchEvent(event)
    }
    return !event.defaultPrevented
  }

  click() {
    if (this._disabled) return
    if (this.tagName === 'INPUT' && this.type === 'checkbox') {
      this.checked = !this.checked
      this.dispatchEvent({ type: 'change', bubbles: true, target: this })
    }
    this.dispatchEvent({ type: 'click', bubbles: true, target: this })
  }

  focus() { this.ownerDocument.activeElement = this }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body }
  select() {}

  get tHead() {
    if (this.tagName !== 'TABLE') return null
    return this.querySelector('thead')
  }

  get rows() {
    return this.querySelectorAll('tr')
  }

  get elements() {
    const map = {}
    for (const node of this.querySelectorAll('input, select, textarea, button')) {
      const n = node.getAttribute('name')
      if (n) map[n] = node
    }
    return map
  }

  reset() {
    for (const node of this.querySelectorAll('input, select, textarea')) {
      if (node.type === 'checkbox') node.checked = node._attrs.has('checked')
      else node.value = ''
    }
  }

  showModal() { this.open = true }
  close() {
    this.open = false
    this.dispatchEvent({ type: 'close', target: this })
  }

  matches(sel) { return matchesSelector(this, sel) }

  closest(sel) {
    let cur = this
    while (cur) {
      if (matchesSelector(cur, sel)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(sel) {
    const out = []
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType !== 1) continue
        if (matchesSelector(ch, sel)) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40 }
  }

  getContext(kind) {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null
    const canvas = this
    let lastImageBytes = null
    return {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      createLinearGradient() { return { addColorStop() {} } },
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      fillText() {},
      measureText(t) { return { width: String(t || '').length * 8 } },
      drawImage(img) {
        lastImageBytes = img && img._rawBytes ? img._rawBytes : null
      },
      _getRenderedBytes() { return lastImageBytes },
    }
  }

  toDataURL(mime = 'image/jpeg') {
    const sig = this._lastDrawSig || `canvas:${this.width || 1}x${this.height || 1}`
    return `data:${mime};base64,${Buffer.from(sig).toString('base64')}`
  }
}

// Enhance canvas drawImage -> toDataURL linkage so thumbnails reflect actual image content
const origGetContext = MiniElement.prototype.getContext
MiniElement.prototype.getContext = function (kind) {
  const ctx = origGetContext.call(this, kind)
  if (!ctx) return null
  const canvas = this
  ctx.drawImage = function (img, _x, _y, w, h) {
    const sample = img && img._rawBytes
      ? Buffer.from(img._rawBytes.subarray(0, Math.min(64, img._rawBytes.length))).toString('hex')
      : String((img && img.src) || '')
    canvas._lastDrawSig = `thumb:${w || canvas.width}x${h || canvas.height}:${sample}`
  }
  return ctx
}

function parseHtmlInto(rootEl, html, ownerDocument) {
  const cleaned = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
  const tokenRe = /<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)((?:\s+(?:"[^"]*"|'[^']*'|[^<>"'/]|\/(?!>))*)?)\s*(\/?)>|([^<]+)/g
  const stack = [rootEl]
  let m
  while ((m = tokenRe.exec(cleaned)) !== null) {
    const parent = stack[stack.length - 1]
    if (m[1]) {
      const closeTag = m[1].toUpperCase()
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i
          break
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase()
      const attrStr = m[3] || ''
      const selfClose = Boolean(m[4]) || VOID_TAGS.has(tag)
      const el = ownerDocument.createElement(tag)
      const attrs = parseAttributes(attrStr)
      for (const [k, v] of attrs.entries()) el.setAttribute(k, v)
      parent.appendChild(el)
      if (!selfClose) stack.push(el)
    } else if (m[5]) {
      const text = decodeHtmlEntities(m[5])
      if (parent.tagName === 'TEXTAREA') {
        parent.value = (parent.value || '') + text
      } else {
        parent.appendChild(new MiniTextNode(text))
      }
    }
  }
}

export function createFakeIndexedDbBacking() {
  return {
    databases: new Map(), // dbName -> { version, stores: Map<storeName, { keyPath, rows: Map }> }
    hooks: {
      beforePut: null, // ({ dbName, storeName, value, counts }) => void | throw Error
    },
    counts: {
      putsByStore: new Map(),
      deletesByStore: new Map(),
      transactions: 0,
    },
  }
}

function createFakeIndexedDB(backing) {
  return {
    open(dbName, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null }
      queueMicrotask(() => {
        let dbState = backing.databases.get(dbName)
        const isUpgrade = !dbState || dbState.version < version
        if (!dbState) {
          dbState = { version, stores: new Map() }
          backing.databases.set(dbName, dbState)
        }
        const dbHandle = {
          name: dbName,
          version: dbState.version,
          objectStoreNames: {
            contains: name => dbState.stores.has(name),
          },
          createObjectStore(name, opts = {}) {
            if (!dbState.stores.has(name)) {
              dbState.stores.set(name, { keyPath: opts.keyPath, rows: new Map() })
            }
            return dbState.stores.get(name)
          },
          transaction(storeNames, mode = 'readonly') {
            backing.counts.transactions++
            const names = Array.isArray(storeNames) ? storeNames : [storeNames]
            const tx = { oncomplete: null, onabort: null, error: null, _aborted: false }
            // Snapshot stores for transactional rollback on abort
            const backup = new Map()
            if (mode === 'readwrite') {
              for (const n of names) {
                const st = dbState.stores.get(n)
                if (st) backup.set(n, new Map(st.rows))
              }
            }
            const pendingCallbacks = []
            let finalized = false
            const abortTx = err => {
              if (tx._aborted || finalized) return
              tx._aborted = true
              finalized = true
              tx.error = err || tx.error || new Error('Transaction aborted')
              for (const [n, prevRows] of backup.entries()) {
                const st = dbState.stores.get(n)
                if (st) st.rows = prevRows
              }
              queueMicrotask(() => { if (typeof tx.onabort === 'function') tx.onabort() })
            }
            tx.abort = () => abortTx(tx.error || new Error('Transaction aborted'))
            tx.objectStore = name => {
              const st = dbState.stores.get(name)
              if (!st) throw new Error(`Missing objectStore: ${name}`)
              return {
                get(key) {
                  const r = { result: undefined, onsuccess: null }
                  const val = st.rows.get(key)
                  r.result = val === undefined ? undefined : val
                  pendingCallbacks.push(() => { if (!tx._aborted && typeof r.onsuccess === 'function') r.onsuccess() })
                  return r
                },
                getAll() {
                  const r = { result: [...st.rows.values()], onsuccess: null }
                  pendingCallbacks.push(() => { if (!tx._aborted && typeof r.onsuccess === 'function') r.onsuccess() })
                  return r
                },
                put(value) {
                  if (mode !== 'readwrite') throw new Error('ReadOnlyError')
                  if (backing.hooks.beforePut) {
                    backing.hooks.beforePut({ dbName, storeName: name, value, counts: backing.counts })
                  }
                  const key = value[st.keyPath]
                  st.rows.set(key, value)
                  backing.counts.putsByStore.set(name, (backing.counts.putsByStore.get(name) || 0) + 1)
                  const r = { result: key, onsuccess: null }
                  pendingCallbacks.push(() => { if (!tx._aborted && typeof r.onsuccess === 'function') r.onsuccess() })
                  return r
                },
                delete(key) {
                  if (mode !== 'readwrite') throw new Error('ReadOnlyError')
                  st.rows.delete(key)
                  backing.counts.deletesByStore.set(name, (backing.counts.deletesByStore.get(name) || 0) + 1)
                  const r = { result: undefined, onsuccess: null }
                  pendingCallbacks.push(() => { if (!tx._aborted && typeof r.onsuccess === 'function') r.onsuccess() })
                  return r
                },
              }
            }
            queueMicrotask(() => {
              if (tx._aborted || finalized) return
              try {
                for (const cb of pendingCallbacks) {
                  if (tx._aborted) return
                  cb()
                }
                if (tx._aborted) return
                finalized = true
                if (typeof tx.oncomplete === 'function') tx.oncomplete()
              } catch (err) {
                abortTx(err)
              }
            })
            return tx
          },
        }
        req.result = dbHandle
        if (isUpgrade) {
          dbState.version = version
          dbHandle.version = version
          if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req })
        }
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req })
      })
      return req
    },
  }
}

export class SyntheticFile {
  constructor(bytes, name, { type = 'application/octet-stream', lastModified = 1700000000000, readDelayMs = 0, readError = null } = {}) {
    this._bytes = bytes instanceof Uint8Array
      ? new Uint8Array(bytes)
      : (typeof bytes === 'string' ? new Uint8Array(Buffer.from(bytes, 'utf8')) : new Uint8Array(bytes))
    this.name = String(name)
    this.type = type
    this.size = this._bytes.byteLength
    this.lastModified = lastModified
    this._readDelayMs = readDelayMs
    this._readError = readError
  }
  async _wait() {
    if (this._readDelayMs > 0) await new Promise(r => setTimeout(r, this._readDelayMs))
    if (this._readError) throw (this._readError instanceof Error ? this._readError : new Error(String(this._readError)))
  }
  async arrayBuffer() {
    await this._wait()
    return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength)
  }
  async text() {
    await this._wait()
    return Buffer.from(this._bytes).toString('utf8')
  }
  slice(start = 0, end = this.size) {
    const sliced = this._bytes.subarray(start, end)
    return new SyntheticFile(sliced, this.name, { type: this.type, lastModified: this.lastModified, readError: this._readError })
  }
}

export async function bootMapHost(opts = {}) {
  const idbBacking = opts.idbBacking || createFakeIndexedDbBacking()
  const storageMap = opts.localStorageBacking || new Map()
  const activeObjectUrls = new Map() // url -> blob/file
  let nextUrlId = 1

  const document = {
    readyState: 'complete',
    activeElement: null,
    _listeners: new Map(),
    createElement(tag) { return new MiniElement(tag, document) },
    getElementById(id) { return document.documentElement.querySelector('#' + id) },
    querySelector(sel) { return document.documentElement.querySelector(sel) },
    querySelectorAll(sel) { return document.documentElement.querySelectorAll(sel) },
    addEventListener(type, fn) {
      let list = this._listeners.get(type)
      if (!list) { list = []; this._listeners.set(type, list) }
      list.push(fn)
    },
    dispatchEvent(ev) {
      const list = (this._listeners.get(ev.type) || []).slice()
      for (const fn of list) fn(ev)
    },
  }
  document.documentElement = new MiniElement('html', document)

  const html = readFileSync(path.join(MAP_HOST_DIR, 'starmap-map-host.html'), 'utf8')
  const bodyMatch = html.match(/<body([^>]*)>([\s\S]*?)<\/body>/i)
  const body = new MiniElement('body', document)
  if (bodyMatch) {
    for (const [k, v] of parseAttributes(bodyMatch[1]).entries()) body.setAttribute(k, v)
    parseHtmlInto(body, bodyMatch[2], document)
  }
  document.body = body
  document.documentElement.appendChild(body)
  document.activeElement = body

  const localStorage = {
    getItem(k) { return storageMap.has(String(k)) ? storageMap.get(String(k)) : null },
    setItem(k, v) { storageMap.set(String(k), String(v)) },
    removeItem(k) { storageMap.delete(String(k)) },
    clear() { storageMap.clear() },
  }

  const windowListeners = new Map()
  const dispatchedEvents = []

  class FakeImage {
    constructor() {
      this._src = ''
      this.width = 0
      this.height = 0
      this._rawBytes = null
    }
    get src() { return this._src }
    set src(v) { this._src = String(v || '') }
    async decode() {
      const blob = activeObjectUrls.get(this._src)
      if (!blob) throw new Error('Image source unavailable')
      const buf = await blob.arrayBuffer()
      const u8 = new Uint8Array(buf)
      if (opts.onImageDecode) {
        const res = await opts.onImageDecode({ blob, bytes: u8, src: this._src })
        if (res === false) throw new Error('Image decode failed')
      }
      // Accept valid JPEG (FF D8) or PNG (89 50 4E 47) headers; reject corrupt bytes
      const isJpeg = u8.length >= 4 && u8[0] === 0xFF && u8[1] === 0xD8
      const isPng = u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47
      if (!isJpeg && !isPng) throw new Error('Corrupt or unsupported image format')
      this.width = 1600
      this.height = 1200
      this._rawBytes = u8
    }
  }

  class FakeOption extends MiniElement {
    constructor(text = '', value = '') {
      super('option', document)
      this.textContent = text
      this.value = value
    }
  }

  const fakeUrl = {
    createObjectURL(blob) {
      const u = `blob:starmap-test/${nextUrlId++}`
      activeObjectUrls.set(u, blob)
      return u
    },
    revokeObjectURL(u) {
      activeObjectUrls.delete(u)
    },
  }

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type
      this.detail = init.detail
      this.bubbles = Boolean(init.bubbles)
    }
  }

  const indexedDB = createFakeIndexedDB(idbBacking)
  const initialPathname = typeof opts.pathname === 'string' && opts.pathname ? opts.pathname : '/'
  const fakeLocation = {
    pathname: initialPathname,
    search: typeof opts.search === 'string' ? opts.search : '',
    hash: typeof opts.hash === 'string' ? opts.hash : '',
    origin: 'http://localhost',
    get href() {
      return `${this.origin}${this.pathname}${this.search}${this.hash}`
    },
  }

  const sandbox = {
    console,
    location: fakeLocation,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    RegExp,
    Error,
    TypeError,
    Number,
    String,
    Boolean,
    Uint8Array,
    Uint32Array,
    ArrayBuffer,
    DataView,
    Blob,
    File: SyntheticFile,
    TextEncoder,
    TextDecoder,
    DecompressionStream: globalThis.DecompressionStream,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    encodeURIComponent,
    decodeURIComponent,
    URL: fakeUrl,
    Image: FakeImage,
    Option: FakeOption,
    CustomEvent: FakeCustomEvent,
    Event: FakeCustomEvent,
    crypto: webcrypto,
    performance: { now: () => Date.now(), mark() {} },
    navigator: { clipboard: { writeText: async () => {} }, userAgent: 'StarMapNodeHarness' },
    document,
    localStorage,
    indexedDB,
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: q => ({
      matches: false,
      media: String(q || ''),
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    ResizeObserver: class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
      takeRecords() { return [] }
    },
    requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => clearTimeout(id),
    addEventListener(type, fn) {
      let list = windowListeners.get(type)
      if (!list) { list = []; windowListeners.set(type, list) }
      list.push(fn)
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev)
      const list = (windowListeners.get(ev.type) || []).slice()
      for (const fn of list) fn(ev)
      return true
    },
  }
  if (opts.profileScope) {
    sandbox.StarMapProfile = () => opts.profileScope
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.globalThis = sandbox

  const ctx = vm.createContext(sandbox)
  const scripts = [
    'starmap-workspace.js',
    'starmap-beta-edit.js',
    'starmap-local-io.js',
    'starmap-local-doc-parsers.js',
    'starmap-ui.js',
  ]
  opts.beforeScripts?.(document)
  for (const name of scripts) {
    const code = readFileSync(path.join(MAP_HOST_DIR, name), 'utf8')
    vm.runInContext(code, ctx, { filename: name })
  }

  // Wait for engineReady.then(boot) and openWorkspace() to settle
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 5))
    if (!document.body.inert) break
  }
  const ws = await sandbox.StarMapApp.getWorkspace()

  return {
    window: sandbox,
    document,
    app: sandbox.StarMapApp,
    workspace: ws,
    idbBacking,
    localStorageBacking: storageMap,
    activeObjectUrls,
    dispatchedEvents,
  }
}
