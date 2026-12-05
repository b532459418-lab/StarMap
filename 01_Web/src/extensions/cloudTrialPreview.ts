import { EXCHANGE_FORMAT, EXCHANGE_VERSION } from '../worldgraph/store/exchange'
import { shape } from '../worldgraph/store/primitives'

export type CloudTrialSession = { accessToken: string; email: string; userId: string }
export type CloudTrial = { startedAt: string; expiresAt: string } | { startedAt: null; expiresAt: null }
type CloudNoteRevision = { note: string; revision: number }
export type CloudMovieNote = CloudNoteRevision & { recordId: string; canWrite: boolean }
export type CloudNoteSave = { note: string; baseRevision: number; operationId: string }
export class CloudNoteStaleError extends Error {}

function readPreviewConfig() {
  if (import.meta.env.VITE_STARMAP_CLOUD_TEST_ACCOUNT !== '1') return undefined
  const key = import.meta.env.VITE_STARMAP_CLOUD_TEST_PUBLISHABLE_KEY
  if (typeof key !== 'string' || !key.startsWith('sb_publishable_')) return undefined
  try {
    const url = new URL(import.meta.env.VITE_STARMAP_CLOUD_TEST_URL)
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.supabase.co')) return undefined
    return { origin: url.origin, key }
  } catch {
    return undefined
  }
}

const config = readPreviewConfig()
const desktopReadOnly = import.meta.env.VITE_STARMAP_CLOUD_TEST_READ_ONLY === '1'
export const cloudTrialPreviewEnabled = config !== undefined
export const cloudStructuredTarget: string | undefined = desktopReadOnly
  ? import.meta.env.VITE_STARMAP_CLOUD_TEST_R15_LIBRARY : undefined

async function requestCloud(path: string, signal: AbortSignal, accessToken?: string, body?: object,
  method = body === undefined ? 'GET' : 'POST', prefer?: string): Promise<unknown> {
  if (!config) throw new Error('Cloud trial preview is disabled')
  const headers = new Headers({ apikey: config.key, 'Content-Type': 'application/json' })
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  if (prefer) headers.set('Prefer', prefer)
  const response = await fetch(`${config.origin}${path}`, {
    method,
    headers, body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error',
  })
  if (!response.ok) {
    if (response.status === 409) {
      const error = await response.json().catch(() => undefined)
      if (error?.message === 'STARMAP_STALE_REVISION') throw new CloudNoteStaleError('Cloud note revision changed')
    }
    throw new Error(`Cloud trial request failed (HTTP ${response.status})`)
  }
  if (prefer === 'return=minimal,count=exact') return response.headers.get('Content-Range')
  return prefer === 'return=minimal' || response.status === 204 ? undefined : response.json()
}

function post(path: string, body: object, signal: AbortSignal, accessToken?: string) {
  return requestCloud(path, signal, accessToken, body)
}

export function readStructuredR15(session: CloudTrialSession, targetId: string, signal: AbortSignal) {
  return requestCloud('/rest/v1/rpc/starmap_test_r15_candidate_read?' + new URLSearchParams({ target_id: targetId }),
    signal, session.accessToken)
}

export function readBoundStructuredR15(session: CloudTrialSession, signal: AbortSignal) {
  return requestCloud('/rest/v1/rpc/starmap_test_r15_candidate_bound', signal, session.accessToken)
}

export function confirmStructuredR15(session: CloudTrialSession, targetId: string, operationId: string,
  bundle: object, signal: AbortSignal) {
  return post('/rest/v1/rpc/starmap_test_r15_candidate_import',
    { target_id: targetId, operation_id: operationId, source_bundle: bundle }, signal, session.accessToken)
}

export function saveStructuredR15Note(session: CloudTrialSession, targetId: string, recordId: string,
  revision: number, note: string, signal: AbortSignal) {
  return post('/rest/v1/rpc/starmap_test_r15_candidate_note',
    { target_id: targetId, record_id: recordId, base_revision: revision, new_note: note }, signal, session.accessToken)
}

export const cloudR15ConfirmEnabled = desktopReadOnly && import.meta.env.VITE_STARMAP_CLOUD_TEST_R15_CONFIRM === '1'
export const cloudR15NoteEnabled = desktopReadOnly && import.meta.env.VITE_STARMAP_CLOUD_TEST_R15_NOTE === '1'
export const editableR15Sample = '01a2425e-5033-7d7b-b759-e77f9877d6c8'

export type CloudR15Film = {
  record_id: string
  movie_id: string
  layer_id: string
  place_id: string
  film_title: string
  place_title: string
  note: string
}

const filmColumns = ['record_id', 'movie_id', 'layer_id', 'place_id', 'film_title', 'place_title', 'note'] as const
const filmPath = '/rest/v1/starmap_test_r15_films'

function readFilms(data: unknown): CloudR15Film[] {
  if (Array.isArray(data) && data.every(row => row && typeof row === 'object'
    && filmColumns.every(key => typeof row[key] === 'string'))) return data
  throw new Error('Invalid cloud film records')
}

export async function listCloudR15Films(session: CloudTrialSession, signal: AbortSignal) {
  if (!cloudR15ConfirmEnabled && !cloudR15NoteEnabled) throw new Error('Cloud R15 readback is disabled')
  return readFilms(await requestCloud(filmPath + '?select=' + filmColumns.join(','), signal, session.accessToken))
}

export async function confirmCloudR15Film(session: CloudTrialSession, film: CloudR15Film, signal: AbortSignal) {
  if (!cloudR15ConfirmEnabled) throw new Error('Cloud R15 confirmation is disabled')
  await requestCloud(filmPath, signal, session.accessToken, film, 'POST', 'return=minimal')
}

export async function saveCloudR15FilmNote(session: CloudTrialSession, film: CloudR15Film, note: string, signal: AbortSignal) {
  if (!cloudR15NoteEnabled || !('__TAURI__' in window) || film.record_id !== editableR15Sample) {
    throw new Error('Cloud R15 edit is disabled for this record')
  }
  const query = new URLSearchParams({ record_id: 'eq.' + film.record_id, note: 'eq.' + film.note })
  const range = await requestCloud(filmPath + '?' + query, signal, session.accessToken, { note }, 'PATCH', 'return=minimal,count=exact')
  if (typeof range !== 'string' || !range.endsWith('/1')) throw new Error('Cloud R15 note was not updated')
  return { ...film, note }
}

export async function signInCloudTrial(email: string, password: string, signal: AbortSignal): Promise<CloudTrialSession> {
  const data = await post('/auth/v1/token?grant_type=password', { email, password }, signal)
  if (!data || typeof data !== 'object' || !('access_token' in data) || typeof data.access_token !== 'string' || !data.access_token
    || !('user' in data) || !data.user || typeof data.user !== 'object'
    || !('id' in data.user) || typeof data.user.id !== 'string' || !data.user.id) {
    throw new Error('Invalid cloud sign-in response')
  }
  return { accessToken: data.access_token, email, userId: data.user.id }
}

export async function signOutCloudTrial(session: CloudTrialSession, signal: AbortSignal) {
  await post('/auth/v1/logout?scope=local', {}, signal, session.accessToken)
}

export async function readCloudR15Download(session: CloudTrialSession, signal: AbortSignal) {
  if (!desktopReadOnly) throw new Error('Cloud R15 retrieval is disabled')
  const data = await requestCloud('/rest/v1/rpc/starmap_test_r15_download', signal, session.accessToken)
  shape(data, ['format', 'version', 'scope', 'graph', 'media'])
  shape(data.scope, ['kind'])
  shape(data.media, ['files', 'registrations', 'links'])
  if (data.format !== EXCHANGE_FORMAT || data.version !== EXCHANGE_VERSION || data.scope.kind !== 'library'
    || Object.values(data.media).some(rows => !Array.isArray(rows) || rows.length !== 0)) {
    throw new Error('Expected a cloud R15 library without attachments')
  }
  return data
}

export async function readCloudTrial(session: CloudTrialSession, signal: AbortSignal): Promise<CloudTrial> {
  const data = await post('/rest/v1/rpc/starmap_test_trial_read', {}, signal, session.accessToken)
  if (data && typeof data === 'object' && 'startedAt' in data && 'expiresAt' in data) {
    const { startedAt, expiresAt } = data
    if (startedAt === null && expiresAt === null) return { startedAt, expiresAt }
    if (typeof startedAt === 'string' && typeof expiresAt === 'string' && Date.parse(startedAt) < Date.parse(expiresAt)) {
      return { startedAt, expiresAt }
    }
  }
  throw new Error('Invalid cloud trial status response')
}

function readNoteRevision(data: unknown): CloudNoteRevision {
  if (data && typeof data === 'object' && 'note' in data && 'revision' in data
    && typeof data.note === 'string' && typeof data.revision === 'number' && Number.isSafeInteger(data.revision)) {
    return { note: data.note, revision: data.revision }
  }
  throw new Error('Invalid cloud note response')
}

export async function readCloudMovieNote(session: CloudTrialSession, signal: AbortSignal): Promise<CloudMovieNote> {
  const data = await post('/rest/v1/rpc/starmap_test_note_read', {}, signal, session.accessToken)
  if (data && typeof data === 'object' && 'recordId' in data && 'canWrite' in data
    && typeof data.recordId === 'string' && typeof data.canWrite === 'boolean') {
    return { ...readNoteRevision(data), recordId: data.recordId, canWrite: data.canWrite && !desktopReadOnly }
  }
  throw new Error('Invalid cloud note record')
}

export async function saveCloudMovieNote(session: CloudTrialSession, request: CloudNoteSave, signal: AbortSignal) {
  if (desktopReadOnly) throw new Error('Desktop cloud acceptance is read-only')
  const saved = await post('/rest/v1/rpc/starmap_test_note_save', {
    base_revision: request.baseRevision, new_note: request.note, operation_id: request.operationId,
  }, signal, session.accessToken)
  return readNoteRevision(saved)
}
