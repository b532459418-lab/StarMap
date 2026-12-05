/**
 * 本地编辑器的全部请求（`/__travelatlas/editor/*`）。浏览器里只由 ./localEditorClient.ts 在 `localEditorAvailable`
 * 为真时动态加载，构建产物里没有本模块（第 5B 批）。组件不直接导入它（`import type` 除外）；单元测试直接导入。
 */
import type { ViewOperation } from './editor/rules/editorView.ts'
import type { WantToGoItem } from './derive/wantToGo.ts'
import { parseLocalEditorResponse as parseResponse } from './localEditorResponse.ts'
import { LocalEditorError } from '../i18n/editorErrors.ts'
import { requireLocalEditorReload, withLocalEditorWrite, type MediaImportPermit } from './localEditorCoordination.ts'
import { pauseRendering } from './renderPause.ts'
import { sendStoreWrite, STORE_BASE_REVISION_HEADER, STORE_REQUEST_ID_HEADER, type StoreWriteHeaders } from './storeWriteProtocol.ts'
import { assertMediaJob, assertMediaJobsRead, assertMediaJobPreview, type MediaJob, type MediaJobsRead, type MediaJobPreview, type MediaJobIntent, type MediaJobVersion } from './mediaJobs.ts'
import {
  isMediaReimportCandidates, isMediaReimportPreview, isMediaReimportResult, isMediaRereadPreview, isMediaRereadResult,
  type MediaReimportCandidates, type MediaReimportPreview, type MediaReimportResult, type MediaRereadPreview, type MediaRereadResult, type MediaRereadScope,
} from './mediaMaintenance.ts'

/** 第 2A 批：409 `E_PLACE_CHOICE_REQUIRED` 的候选列表交给界面（./placeChoice.ts）。 */
export { placeChoiceCandidatesOf, type PlaceChoiceCandidate } from './placeChoice.ts'
/** 第 2C 批：409 `E_JOURNEY_CHOICE_REQUIRED` 的候选行程交给界面（./journeyChoice.ts）。 */
export { journeyChoiceCandidatesOf, type JourneyChoiceCandidate } from './journeyChoice.ts'

/**
 * 行程选择（第 2C 批）：新记录的行程标题与已有行程相同时，服务端返回 409 `E_JOURNEY_CHOICE_REQUIRED`（什么都不写）；
 * 用户选定后再提交，加入已有行程带 `journeyId`，新建行程带 `newJourney: true`。
 */
export type JourneyChoiceFields = { journeyId?: string; newJourney?: true }

const editorHeaders = {
  'content-type': 'application/json',
  'x-travelatlas-local-editor': '1',
}

// 新库（3C-3 起；3C-4d 起是唯一的写入方式）的全库修订号，没有 `storeSync` 时（单元测试；不是新库的页面）用这个固定值：
// 一次写入提交成功后改为它回答的修订号。不是新库时为 undefined。
let storeBaseRevision: number | undefined
export const setStoreBaseRevision = (revision: number | undefined) => {
  storeBaseRevision = Number.isSafeInteger(revision) ? revision : undefined
}

/**
 * 3C-5 D: how the page keeps its data current without a reload (./storeSync.ts, wired by ./localEditorClient.ts):
 * the revision of the data the page shows, applying an answer's changed rows, fetching the changes by revision, and
 * waiting for the dev server to answer again.
 */
export interface LocalEditorStoreSync {
  baseRevision(): number | undefined
  applySaved(result: unknown, onApplied?: () => void): Promise<void>
  /** A write started: the revision pushes wait for it (./storeSync.ts); the release is idempotent. */
  writeStarted(): () => void
  pull(): Promise<void>
  waitForServer(): Promise<void>
}
let storeSync: LocalEditorStoreSync | undefined
export const setLocalEditorStoreSync = (sync: LocalEditorStoreSync | undefined) => { storeSync = sync }
const currentBaseRevision = () => (storeSync ? storeSync.baseRevision() : storeBaseRevision)

/**
 * 3C-5 D: a write's options: the revision its draft is based on (default: the revision of the data on the page), and
 * whether the record the draft concerns changed meanwhile (asked after an E_STALE and the changes fetched: then the
 * write is not sent again but refused with E_DRAFT_CONFLICT, and the editor shows the conflict; ./drafts.ts).
 * `onApplied`: the editor's end of the save (close the draft, clear the busy state), run once with the applying of the
 * write's data, so React renders both together (review F; ./storeSync.ts). The write's promise resolves after it; an
 * editor that also ends the save there makes the end idempotent (./drafts.ts `once`).
 */
export interface EditorWriteOptions {
  readonly baseRevision?: number
  readonly changedMeanwhile?: () => boolean
  readonly onApplied?: () => void
  /**
   * 3C-5 F: false for a write that confirms a preview (re-reading, re-importing). Its E_STALE is not retried on the new
   * revision (the server would only refuse the preview's digest there): it reaches the caller, which asks to preview again.
   */
  readonly retryStale?: false
}
/** E_STALE retries of one write: the changes are fetched and the request sent again on the new revision. */
export const STALE_RETRIES = 3

/**
 * 新库模式的一次写入（3C-3、3C-4a，./storeWriteProtocol.ts）：带上请求编号与修订号；结果不明时用同一个请求编号重试，
 * 仍然不明就要求整页刷新。
 * 3C-5 D（有 `storeSync` 时）：
 * - 提交成功后，回答里改动的行套用到页面的数据上（不刷新页面），之后才算写完；
 * - E_STALE（库在这期间被别处改过，确定没有提交）：先取回这期间的变化；草稿涉及的记录被改过时不重发（E_DRAFT_CONFLICT，
 *   编辑区显示冲突），否则用新的修订号、新的请求编号重发，至多 STALE_RETRIES 次；
 * - 结果不明：同一个请求编号立刻重试一次；还不明时等开发服务器重新应答，再用同一个请求编号试最后一次。
 */
const sendToStore = async <T>(send: (protocol: StoreWriteHeaders) => Promise<T>, baseRevision: number, options: EditorWriteOptions = {}): Promise<T> => {
  let base = baseRevision
  // The revision pushes wait while this write is in flight (it applies its own answer); released whatever happens.
  const release = storeSync?.writeStarted()
  // A′ (./renderPause.ts): the map pauses from here (the click) until the write's changes are applied, or its first try
  // fails (refused, outcome unknown), or the watchdog; `finally` ends it in any case.
  const resume = pauseRendering()
  const watched = async (protocol: StoreWriteHeaders) => {
    try {
      return await send(protocol)
    } catch (error) {
      resume('failed')
      throw error
    }
  }
  const onApplied = () => {
    resume('applied')
    options.onApplied?.()
  }
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const sync = storeSync
        const result = await sendStoreWrite(watched, {
          baseRevision: base, onUnconfirmed: requireLocalEditorReload, ...(sync ? { beforeLastTry: () => sync.waitForServer() } : {}),
        })
        if (sync) await sync.applySaved(result, onApplied)
        else {
          const revision = (result as { revision?: unknown }).revision
          if (typeof revision === 'number') setStoreBaseRevision(revision)
          onApplied()
        }
        return result
      } catch (error) {
        const sync = storeSync
        if (!sync || !(error instanceof LocalEditorError) || error.code !== 'E_STALE' || attempt >= STALE_RETRIES || options.retryStale === false) throw error
        await sync.pull()
        if (options.changedMeanwhile?.()) throw new LocalEditorError({ code: 'E_DRAFT_CONFLICT' })
        const next = sync.baseRevision()
        if (next === undefined || next === base) throw error
        base = next
      }
    }
  } finally {
    release?.()
    resume()
  }
}

type DesktopWrite = (protocol: StoreWriteHeaders) => Promise<Response | undefined>

/**
 * 8 个编辑端点（JSON 请求体）共用的写入：V2 模式与原来完全相同（同样的请求）；新库模式下经 `sendToStore` 带上协议。
 * `parse` 解析响应（parseResponse 或在它之上再校验）。
 */
const editorWrite = <T>(path: string, method: 'POST' | 'PUT', body: unknown, parse: (response: Response) => Promise<T>, options: EditorWriteOptions = {}, desktopWrite?: DesktopWrite) => {
  const send = (protocol: StoreWriteHeaders = {}) => withLocalEditorWrite(async () => {
    const desktopResponse = desktopWrite && await desktopWrite(protocol)
    const response = desktopResponse ?? await fetch(path, { method, headers: { ...editorHeaders, ...protocol }, body: JSON.stringify(body) })
    return parse(response)
  })
  const baseRevision = options.baseRevision ?? currentBaseRevision()
  return baseRevision === undefined ? send() : sendToStore(send, baseRevision, options)
}

export type CountrySearchOption = {
  id: string
  nameZh: string
  nameEn: string
  countryCode: string
  centerLat: number
  centerLng: number
  region?: string
}

export type CitySearchOption = {
  id: string
  nameZh: string
  nameEn: string
  countryCode: string
  lat: number
  lng: number
  detail: string
  provider: 'cesium' | 'openstreetmap' | 'geonames' | 'manual'
}

export const searchLocalCountries = async (query: string, signal?: AbortSignal) => {
  const search = new URLSearchParams({ q: query })
  const response = await fetch(`/__travelatlas/editor/catalog/countries?${search}`, {
    cache: 'no-store',
    signal,
  })
  return (await parseResponse<{ results: CountrySearchOption[] }>(response)).results
}

export const searchLocalCities = async (
  query: string,
  countryCode: string,
  signal?: AbortSignal,
) => {
  const search = new URLSearchParams({ q: query, countryCode })
  const response = await fetch(`/__travelatlas/editor/catalog/cities?${search}`, {
    cache: 'no-store',
    signal,
  })
  return (await parseResponse<{ results: CitySearchOption[] }>(response)).results
}

export const addLocalCountry = (countryCode: string, visitedDate?: string, options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/countries', 'POST', { countryCode, visitedDate }, parseResponse<{ countryId: string }>, options)

/**
 * 视图操作（3C-5 C1，`POST /__travelatlas/editor/view`）：排序、隐藏、封面只发这次编辑做了什么（./editorStateDelta.ts 的
 * `*Operations`），服务端在当前的编辑状态上合并、只写变了的行。回答新的修订号（没有改动时是原来的修订号，什么都不提交）。
 */
export const applyLocalViewOperations = (operations: readonly ViewOperation[], options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/view', 'POST', { operations }, parseResponse<{ revision?: number; unchanged?: boolean }>, options)

export type LocalMediaUpload = {
  countryId: string
  cityId: string
  kind: 'photo' | 'panorama360' | 'aerialPhoto'
  file: File
  date?: string
  lat?: number
  lng?: number
  altitudeMeters?: number
  relativeAltitudeMeters?: number
  titleZh?: string
  titleEn?: string
}

const mediaJobsPath = '/__travelatlas/editor/media/jobs'
const responseInvalid = () => new LocalEditorError({ code: 'E_EDITOR_RESPONSE_INVALID' })
const jobResponse = async (response: Response, expectedJobId?: string): Promise<MediaJob> => {
  const body = await parseResponse<{job: unknown}>(response)
  assertMediaJob(body.job)
  if (expectedJobId && body.job.jobId !== expectedJobId) throw responseInvalid()
  return body.job
}
export const readMediaJobs = async (): Promise<MediaJobsRead> => {
  const response = await fetch(mediaJobsPath, {cache: 'no-store', headers: {'x-travelatlas-local-editor': '1'}})
  const body = await parseResponse<MediaJobsRead>(response)
  assertMediaJobsRead(body)
  return {libraryId: body.libraryId, jobs: body.jobs, ...(body.status ? {status: body.status} : {})}
}
export const createMediaJob = (intent: MediaJobIntent, permit: MediaImportPermit) => withLocalEditorWrite(async () => {
  const response = await fetch(mediaJobsPath, {method: 'POST', headers: editorHeaders, body: JSON.stringify(intent)})
  return jobResponse(response)
}, permit)
export const receiveMediaJobFile = (jobId: string, fileId: string,
  input: MediaJobVersion & {operationId: string; sha256: string}, file: File, permit: MediaImportPermit) => withLocalEditorWrite(async () => {
  const query = new URLSearchParams({...input, revision: String(input.revision)})
  const response = await fetch(`${mediaJobsPath}/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileId)}?${query}`, {
    method: 'POST', headers: {'content-type': file.type || 'application/octet-stream', 'x-travelatlas-local-editor': '1'}, body: file,
  })
  return jobResponse(response, jobId)
}, permit)
export const previewMediaJob = async (jobId: string, input: MediaJobVersion & {selectedFileIds: string[]}): Promise<MediaJobPreview> => {
  const response = await fetch(`${mediaJobsPath}/${encodeURIComponent(jobId)}/preview`, {method: 'POST', headers: editorHeaders, body: JSON.stringify(input)})
  const body = await parseResponse<{job: unknown; plan: unknown}>(response)
  assertMediaJob(body.job)
  if (body.job.jobId !== jobId || body.job.libraryId !== input.libraryId || body.job.revision !== input.revision || body.plan === null || typeof body.plan !== 'object') throw responseInvalid()
  const plan = body.plan as Record<string, unknown>
  const result = {
    jobId, revision: body.job.revision, plan: {digest: plan.digest, summary: plan.summary}, selectedFileIds: plan.selectedFileIds, blockers: plan.blockers,
    // 3C-5 F: the files deleted for good this import skips (a hint; absent from older answers).
    ...(Number.isSafeInteger(plan.deletedSkipped) && Number(plan.deletedSkipped) > 0 ? {deletedSkipped: Number(plan.deletedSkipped)} : {}),
  }
  // The new library's preview only (3C-5 E: no V2 import any more).
  assertMediaJobPreview(result)
  if (body.job.canImport !== (result.blockers.length === 0)) throw responseInvalid()
  return result
}
const mutateMediaJob = (action: 'import' | 'pause' | 'close' | 'abandon', jobId: string, input: MediaJobVersion, permit: MediaImportPermit) => withLocalEditorWrite(async () => {
  const response = await fetch(`${mediaJobsPath}/${encodeURIComponent(jobId)}/${action}`, {method: 'POST', headers: editorHeaders, body: JSON.stringify(input)})
  const job = await jobResponse(response, jobId)
  if (job.libraryId !== input.libraryId || job.revision < input.revision) throw responseInvalid()
  return job
}, permit)
/** Batch 2A: `acceptFolderBindings` confirms the preview's folder bindings found by name; required when it lists any. */
export const importMediaJob = (jobId: string, input: MediaJobVersion & {selectedFileIds: string[]; operationId: string; planDigest: string; acceptFolderBindings?: boolean; acceptSourceMatches?: boolean}, permit: MediaImportPermit) => mutateMediaJob('import', jobId, input, permit)
export const pauseMediaJob = (jobId: string, input: MediaJobVersion, permit: MediaImportPermit) => mutateMediaJob('pause', jobId, input, permit)
export const closeMediaJob = (jobId: string, input: MediaJobVersion, permit: MediaImportPermit) => mutateMediaJob('close', jobId, input, permit)
/** Batch 1 D2: end an open/paused task without touching any file; the next import realigns with the Inbox. */
export const abandonMediaJob = (jobId: string, input: MediaJobVersion, permit: MediaImportPermit) => mutateMediaJob('abandon', jobId, input, permit)

// ---- 3C-5 F：重新读取说明与重新导入 ----
// 预览只读（不带请求协议、不取库租约）；执行经 `editorWrite` 带上请求编号与预览的修订号，交回预览的摘要，不自动重发：
// 预览之后有任何变化时服务端以 E_MEDIA_PREVIEW_STALE（或 E_STALE）拒绝，什么都不写，页面请用户重新预览。

const mediaPreview = async <T>(path: string, body: unknown, valid: (value: unknown) => value is T): Promise<T> => {
  const response = await fetch(path, { method: 'POST', headers: editorHeaders, body: JSON.stringify(body) })
  const value = await parseResponse<unknown>(response)
  if (!valid(value)) throw responseInvalid()
  return value
}
const confirmed = <T>(valid: (value: unknown) => value is T) => async (response: Response): Promise<T> => {
  const value = await parseResponse<unknown>(response)
  if (!valid(value)) throw responseInvalid()
  return value
}

/** What re-reading the descriptions of one item or of a city's items would change. */
export const previewMediaReread = (scope: MediaRereadScope): Promise<MediaRereadPreview> =>
  mediaPreview('/__travelatlas/editor/media/reread/preview', { scope }, isMediaRereadPreview)

/** Write a re-read preview: the same scope and its digest, on the preview's revision. */
export const rereadMedia = (preview: Pick<MediaRereadPreview, 'scope' | 'planDigest' | 'revision'>, options: EditorWriteOptions = {}): Promise<MediaRereadResult> =>
  editorWrite('/__travelatlas/editor/media/reread', 'POST', { scope: preview.scope, planDigest: preview.planDigest }, confirmed(isMediaRereadResult),
    { ...options, baseRevision: preview.revision, retryStale: false })

/** The files deleted for good and back in the Inbox (scans the Inbox): of one city, or all. */
export const listMediaReimportCandidates = (cityId?: string): Promise<MediaReimportCandidates> =>
  mediaPreview('/__travelatlas/editor/media/reimport/candidates', cityId === undefined ? {} : { cityId }, isMediaReimportCandidates)

/** What re-importing one of those files would do (the record it becomes; nothing else of the Inbox is imported). */
export const previewMediaReimport = (path: string): Promise<MediaReimportPreview> =>
  mediaPreview('/__travelatlas/editor/media/reimport/preview', { path }, isMediaReimportPreview)

/** Write a re-import preview: the same file and its digest, on the preview's revision; `acceptFolderBindings` confirms the bindings it listed. */
export const reimportMedia = (preview: Pick<MediaReimportPreview, 'planDigest' | 'revision'> & { file: { path: string } }, { acceptFolderBindings = false }: { acceptFolderBindings?: boolean } = {}, options: EditorWriteOptions = {}): Promise<MediaReimportResult> =>
  editorWrite('/__travelatlas/editor/media/reimport', 'POST', { path: preview.file.path, planDigest: preview.planDigest, ...(acceptFolderBindings ? { acceptFolderBindings: true } : {}) },
    confirmed(isMediaReimportResult), { ...options, baseRevision: preview.revision, retryStale: false })

/** 彻底删除隐藏媒体。V2 模式的请求不变；新库模式（3C-4c）经 `editorWrite` 带上请求编号与修订号。 */
export const deleteHiddenLocalMedia = (cityId: string, ids: string[], options?: EditorWriteOptions) => editorWrite('/__travelatlas/editor/media/delete', 'POST', { cityId, ids },
  parseResponse<{ deletedIds: string[]; deletedSourceFiles: number; output: string }>, options)

export const deleteHiddenLocalCountries = (ids: string[], options?: EditorWriteOptions) => editorWrite('/__travelatlas/editor/countries/delete', 'POST', { ids }, parseResponse<{
  deletedCountryIds: string[]
  deletedRecordCount: number
}>, options)

/**
 * 按名称新增足迹城市。服务端在同一国家找到同名的已有地点时返回 409 `E_PLACE_CHOICE_REQUIRED`（什么都不写），
 * 候选列表用 `placeChoiceCandidatesOf` 取出；用户选「新建独立地点」时带 `createNew: true` 再提交（第 2A 批）。
 */
export type NamedTravelRecordInput = {
  country: string
  country_en: string
  country_code?: string
  city: string
  city_en: string
  start_date: string
  end_date?: string
  lat: number
  lng: number
  trip_title?: string
  createNew?: true
} & JourneyChoiceFields

/** 引用用户选定的已有城市（第 2A 批）：记录坐标就是地点坐标；`lat` / `lng` 只在地点没有坐标时补上。 */
export type ExistingPlaceTravelRecordInput = {
  placeId: string
  start_date: string
  end_date?: string
  lat?: number
  lng?: number
  trip_title?: string
} & JourneyChoiceFields

export type LocalTravelRecordInput = NamedTravelRecordInput | ExistingPlaceTravelRecordInput

export const addLocalTravelRecord = (input: LocalTravelRecordInput, options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/records', 'POST', input, parseResponse<{ id: string; countryId: string; cityId: string }>, options)

// ---- Want to Go（FR-WTG-6 / D26）----
// 写入路径的唯一出口就是本文件：组件里不得出现任何 fetch。

/** 按名称新增想去；城市有同名候选时同样返回 409 `E_PLACE_CHOICE_REQUIRED`，选「新建」时带 `createNew: true`（第 2A 批）。 */
export type LocalWantToGoInput = {
  place: {
    kind: 'city' | 'country'
    nameZh?: string
    nameEn: string
    countryCode: string
    lat?: number
    lng?: number
  }
  createNew?: true
  note?: string
  addedAt?: string
}

export type ExistingPlaceWantToGoInput = { placeId: string; note?: string; addedAt?: string }

export const addLocalWantToGo = (input: LocalWantToGoInput | ExistingPlaceWantToGoInput, options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/wanttogo', 'POST', input, async (response) => {
    const result = await parseResponse<{ id: string; item: WantToGoItem; duplicate?: boolean }>(response)
    // 新库模式：开发服务器重启之后重放的请求只带回执（已经提交，页面随即刷新），没有条目可校验。V2 模式没有这个字段。
    if (result.duplicate === true) return result
    if (typeof result.id !== 'string' || !result.id || result.item?.id !== result.id || !result.item?.place) {
      throw new LocalEditorError({ code: 'E_EDITOR_RESPONSE_INVALID', params: { status: response.status } })
    }
    return result
  }, options, (protocol) => writeDesktopWantToGo('add_want_to_go', { input }, protocol))

async function writeDesktopWantToGo(
  command: 'add_want_to_go' | 'save_want_to_go_note' | 'set_want_to_go_hidden' | 'delete_hidden_want_to_go',
  args: Record<string, unknown>,
  protocol: StoreWriteHeaders,
): Promise<Response | undefined> {
  if (import.meta.env?.VITE_DESKTOP_LOCAL !== '1') return undefined
  const desktop = (globalThis as typeof globalThis & {
    __TAURI__?: { core?: { invoke: (command: string, args: Record<string, unknown>) => Promise<[number, string]> } }
  }).__TAURI__?.core
  const requestId = protocol[STORE_REQUEST_ID_HEADER]
  const baseRevision = protocol[STORE_BASE_REVISION_HEADER]
  if (!desktop || requestId === undefined || baseRevision === undefined) return undefined
  try {
    const [status, body] = await desktop.invoke(command, { ...args, requestId, baseRevision })
    return new Response(body, { status, headers: { 'content-type': 'application/json' } })
  } catch (error) {
    // Keep same-request retries for uncertain delivery without a second write over browser HTTP.
    throw new TypeError('Desktop write response unavailable', { cause: error })
  }
}

/** 修改想去。桌面宿主通过原生 IPC 提交独立的备注修改和隐藏状态修改。 */
export const updateLocalWantToGo = (id: string, patch: { hidden?: boolean; note?: string }, options?: EditorWriteOptions) => {
  const { note, hidden } = patch
  let desktopWrite: DesktopWrite | undefined
  if (typeof note === 'string' && hidden === undefined) {
    desktopWrite = (protocol) => writeDesktopWantToGo('save_want_to_go_note', { id, note }, protocol)
  } else if (typeof hidden === 'boolean' && note === undefined) {
    desktopWrite = (protocol) => writeDesktopWantToGo('set_want_to_go_hidden', { id, hidden }, protocol)
  }
  return editorWrite('/__travelatlas/editor/wanttogo/update', 'POST', { id, ...patch }, parseResponse<{ item: WantToGoItem }>, options, desktopWrite)
}

export const deleteHiddenLocalWantToGo = (ids: string[], options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/wanttogo/delete', 'POST', { ids }, parseResponse<{ deletedIds: string[] }>, options,
    (protocol) => writeDesktopWantToGo('delete_hidden_want_to_go', { ids }, protocol))

// ---- 想去 → 足迹（PR9，PRD S5 / R13）----
// 一个端点完成整件事：新增足迹城市（或把 planned 改为已去过）、按需更新国家排序、默认移除想去条目。
// 日期一律由用户填写，这里原样转发，不补默认值。

export type LocalConvertToTravelInput =
  | ({
      source: 'want-to-go'
      id: string
      startDate: string
      endDate?: string
      tripTitle?: string
      keepWantToGo?: boolean
    } & JourneyChoiceFields)
  | ({ source: 'planned'; recordId: string; startDate: string; endDate?: string } & JourneyChoiceFields)

export type LocalConvertToTravelResult = {
  travelRecordId: string
  countryId: string
  cityId: string
  wantToGoRemoved: boolean
}

export const convertLocalWantToGoToTravel = (input: LocalConvertToTravelInput, options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/wanttogo/convert', 'POST', input, parseResponse<LocalConvertToTravelResult>, options)

/** 定义在 ./localEditorCoordination.ts（第 5B 批）：组件经 ./localEditorClient.ts 同步调用它，不必先加载本模块。 */
export { reloadAfterLocalSave } from './localEditorCoordination.ts'

export const writeLocalInterest = (input: import('./interest/templates.ts').InterestWrite, options?: EditorWriteOptions) =>
  editorWrite('/__travelatlas/editor/interests', 'POST', input,
    parseResponse<import('./interest/templates.ts').InterestWriteResult>, { ...options, retryStale: false })
