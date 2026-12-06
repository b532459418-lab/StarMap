import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { interestTitle } from '../data/interest/read'
import { OFFICIAL_POLICY } from '../data/store/officialDefinitions'
import { CloudNoteStaleError, confirmStructuredR15, readBoundStructuredR15, readStructuredR15, saveStructuredR15Note, type CloudTrialSession } from '../extensions/cloudTrialPreview'
import { useUiLocale } from '../i18n/useUiLocale'
import { EXCHANGE_FORMAT, EXCHANGE_VERSION } from '../worldgraph/store/exchange'
import { readFormalState } from '../worldgraph/store/formal'
import { shape } from '../worldgraph/store/primitives'

function readBundle(bundle: unknown) {
  shape(bundle, ['format', 'version', 'scope', 'graph', 'media'])
  shape(bundle.scope, ['kind'])
  shape(bundle.media, ['files', 'registrations', 'links'])
  if (bundle.format !== EXCHANGE_FORMAT || bundle.version !== EXCHANGE_VERSION || bundle.scope.kind !== 'library'
    || Object.values(bundle.media).some(rows => !Array.isArray(rows) || rows.length > 0)) {
    throw new Error('Expected a library without attachments')
  }
  const graph = readFormalState(bundle.graph, OFFICIAL_POLICY)
  if (graph.assets.length) throw new Error('Expected a library without assets')
  return { bundle, graph }
}

function readLibrary(response: unknown) {
  shape(response, ['revision', 'bundle'])
  if (typeof response.revision !== 'number' || !Number.isSafeInteger(response.revision) || response.revision < 1) {
    throw new Error('Expected a cloud library revision')
  }
  return { revision: response.revision, ...readBundle(response.bundle) }
}

const button = 'rounded-lg border border-slate-500 px-3 py-2 text-sm disabled:opacity-60'
const noteLimit = 2000

type CloudLibrary = ReturnType<typeof readLibrary>
type CloudNoteDraft = { id: string; note: string; revision: number }

function readNoteDraft(key: string, id: string): CloudNoteDraft | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && typeof value === 'object' && 'id' in value && value.id === id
      && 'revision' in value && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0
      && 'note' in value && typeof value.note === 'string' && value.note.length <= noteLimit) {
      return { id, note: value.note, revision: value.revision }
    }
  } catch {
    // An unreadable draft leaves the current cloud note available.
  }
}

export function BoundStructuredCloudLibrary({ session, fallback }: { session: CloudTrialSession; fallback: ReactNode }) {
  const { t } = useUiLocale()
  const [binding, setBinding] = useState<{ targetId: string; library?: CloudLibrary } | null>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void readBoundStructuredR15(session, signal).then(response => {
      if (controller.signal.aborted) return
      if (response === null) {
        setBinding(null)
        return
      }
      shape(response, ['libraryId', 'library'])
      if (typeof response.libraryId !== 'string' || !response.libraryId) throw new Error('Expected a bound cloud library ID')
      setBinding({ targetId: response.libraryId, library: response.library === null ? undefined : readLibrary(response.library) })
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [session, attempt])

  if (binding === null) return fallback
  if (binding) return <StructuredCloudLibrary session={session} targetId={binding.targetId} initialLibrary={binding.library} />
  if (failed) return (
    <div className="mt-6 space-y-2">
      <p role="alert">{t('appShell:cloudOpenLibraryFailed')}</p>
      <button type="button" className={button} onClick={() => {
        setFailed(false)
        setAttempt(value => value + 1)
      }}>
        {t('appShell:errorRetry')}
      </button>
    </div>
  )
  return <p role="status" className="mt-6">{t('appShell:cloudOpeningLibrary')}</p>
}

export function StructuredCloudLibrary({ session, targetId, initialLibrary }: {
  session: CloudTrialSession; targetId: string; initialLibrary?: CloudLibrary
}) {
  const { locale, t } = useUiLocale()
  const zh = locale.startsWith('zh')
  const tr = (chinese: string, english: string) => zh ? chinese : english
  const ref = useRef<AbortController>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error?: true }>()
  const [preview, setPreview] = useState<ReturnType<typeof readBundle> & { operationId: string }>()
  const [library, setLibrary] = useState(initialLibrary)
  const [edit, setEdit] = useState<CloudNoteDraft>()
  const [unconfirmedSave, setUnconfirmedSave] = useState<(CloudNoteDraft & { recordRevision: number })>()
  const [storageFailed, setStorageFailed] = useState(false)
  useEffect(() => () => ref.current?.abort(), [])

  const draftKey = (id: string) => 'starmap:cloud-r15:note-draft:' + JSON.stringify([session.userId, targetId, id])

  const updateDraft = (next: CloudNoteDraft | undefined) => {
    setEdit(next)
    try {
      if (next) {
        localStorage.setItem(draftKey(next.id), JSON.stringify(next))
      } else if (edit) {
        const key = draftKey(edit.id)
        const stored = readNoteDraft(key, edit.id)
        if (stored?.revision === edit.revision && stored.note === edit.note) localStorage.removeItem(key)
      }
      setStorageFailed(false)
    } catch {
      setStorageFailed(true)
    }
  }

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (ref.current) return
    const controller = new AbortController()
    ref.current = controller
    setBusy(true)
    setMessage(undefined)
    try {
      await action(AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
    } catch {
      if (!controller.signal.aborted) {
        setMessage({ text: tr('云端操作未完成，请重试或刷新资料库。', 'Cloud request did not complete. Retry or refresh the library.'), error: true })
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      ref.current = null
    }
  }

  const selectFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setPreview(undefined)
    void run(async signal => {
      if (file.size > 1024 * 1024) throw new Error('R15 sample size')
      const value = readBundle(JSON.parse(await file.text()))
      if (!signal.aborted) setPreview({ ...value, operationId: crypto.randomUUID() })
    })
  }

  const refresh = (download: boolean) => run(async signal => {
    const reply = await readStructuredR15(session, targetId, signal)
    if (reply === null && !download) {
      if (unconfirmedSave) throw new Error('Could not verify the cloud note')
      setLibrary(undefined)
      setMessage({ text: tr('云端库为空。', 'Cloud library is empty.') })
      return
    }
    const value = readLibrary(reply)
    setLibrary(value)
    if (!download) {
      if (unconfirmedSave) {
        const entry = value.graph.entries.find(item => item.id === unconfirmedSave.id)
        if (value.revision > unconfirmedSave.revision && entry && entry.revision > unconfirmedSave.recordRevision
          && entry.fields.note === unconfirmedSave.note) {
          updateDraft(undefined)
          setMessage({ text: tr('已在云端读回备注。', 'Cloud note confirmed.') })
        }
        setUnconfirmedSave(undefined)
      }
      return
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(value.bundle) + '\n'], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'exchange.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  const confirm = (pending: NonNullable<typeof preview>) => run(async signal => {
    const receipt = await confirmStructuredR15(session, targetId, pending.operationId, pending.bundle, signal)
    shape(receipt, ['operationId', 'revision', 'entries'])
    if (receipt.operationId !== pending.operationId || receipt.entries !== pending.graph.entries.length || receipt.revision !== 1) {
      throw new Error('Unexpected import receipt')
    }
    setPreview(undefined)
    setMessage({ text: tr('已迁入云端资料库。', 'Imported to the Cloud library.') })
  })

  function entryRows(graph: ReturnType<typeof readFormalState>, editable: boolean) {
    const entities = new Map(graph.entities.map(entity => [entity.id, entity]))
    return graph.entries.map(entry => {
      const entity = entities.get(entry.entityId)
      const title = entity ? interestTitle(entity, zh) : entry.entityId
      const note = typeof entry.fields.note === 'string' ? entry.fields.note : ''
      const displayedRevision = library?.revision
      const conflict = editable && edit?.id === entry.id && displayedRevision !== undefined && edit.revision < displayedRevision
      return (
        <li key={entry.id} data-entry-id={entry.id} className="rounded-lg border border-slate-600 p-3">
          <p className="font-medium">{title}</p>
          {note && !conflict ? <p className="whitespace-pre-wrap">{note}</p> : null}
          {editable && library && !edit ? (
            <button type="button" className={button} disabled={busy}
              onClick={() => setEdit(readNoteDraft(draftKey(entry.id), entry.id)
                ?? { id: entry.id, note, revision: library.revision })}>{tr('编辑云端备注', 'Edit Cloud note')}</button>
          ) : null}
          {edit?.id === entry.id && editable ? (
            <form className="mt-2 grid gap-2" data-draft-base-revision={edit.revision} onSubmit={event => {
              event.preventDefault()
              if (unconfirmedSave) return
              const baseRevision = displayedRevision ?? edit.revision
              void run(async signal => {
                try {
                  const saved = await saveStructuredR15Note(session, targetId, edit.id, baseRevision, edit.note, signal)
                  if (signal.aborted) return
                  setLibrary(readLibrary(saved))
                  updateDraft(undefined)
                  setMessage({ text: tr('云端备注已保存。', 'Cloud note saved.') })
                } catch (error) {
                  if (error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')) {
                    setUnconfirmedSave({ ...edit, revision: baseRevision, recordRevision: entry.revision })
                    setMessage({ text: tr('未收到保存结果，请刷新云端资料库核对。', 'Save confirmation was lost. Refresh the Cloud library to check.'), error: true })
                    return
                  }
                  if (!(error instanceof CloudNoteStaleError)) throw error
                  const latest = readLibrary(await readStructuredR15(session, targetId, signal))
                  if (latest.revision <= baseRevision || !latest.graph.entries.some(item => item.id === edit.id)) throw error
                  if (!signal.aborted) setLibrary(latest)
                }
              })
            }}>
              {conflict ? (
                <div className="grid gap-2 rounded-lg border border-amber-300/60 p-3">
                  <p role="status">{tr('云端备注已更新，草稿已保留。', 'The cloud note changed. Your draft is still here.')}</p>
                  <div role="group" aria-label={t('appShell:cloudMovieNoteCloudVersion')}>
                    <p className="font-medium">
                      {t('appShell:cloudMovieNoteCloudVersion')}{' · '}
                      {t('appShell:cloudMovieNoteRevision', { revision: displayedRevision })}
                    </p>
                    <p className="whitespace-pre-wrap break-words">{note || tr('（空备注）', '(Empty note)')}</p>
                  </div>
                </div>
              ) : null}
              <label className="grid gap-1">{conflict ? t('appShell:cloudMovieNoteLocalDraft') : tr('云端备注', 'Cloud note')}
                <textarea className="rounded-lg border border-slate-500 bg-transparent p-2" disabled={busy || !!unconfirmedSave}
                  maxLength={noteLimit} value={edit.note} onChange={event => updateDraft({ ...edit, note: event.target.value })} />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" className={button} disabled={busy}
                  onClick={() => {
                    updateDraft(undefined)
                    if (unconfirmedSave) {
                      setUnconfirmedSave(undefined)
                      setMessage(undefined)
                    }
                  }}>
                  {conflict ? t('appShell:cloudMovieNoteKeepCloud') : tr('取消编辑', 'Cancel edit')}
                </button>
                <button type="submit" className={button} disabled={busy || !!unconfirmedSave || edit.note === note}>
                  {conflict ? t('appShell:cloudMovieNoteKeepDraft') : tr('保存云端备注', 'Save Cloud note')}
                </button>
              </div>
            </form>
          ) : null}
        </li>
      )
    })
  }

  return (
    <section aria-label={tr('R15 云端资料库', 'R15 Cloud library')} className="mt-6 grid gap-3 border-t border-slate-700 pt-5">
      <label className="grid gap-2">{tr('选择 R15 清单', 'Choose R15 manifest')}
        <input type="file" className={button} disabled={busy || !!edit} accept=".json,application/json" onChange={selectFile} />
      </label>
      {preview ? (
        <section aria-label={tr('R15 预览', 'R15 preview')} className="grid gap-2">
          <ul className="grid gap-2">{entryRows(preview.graph, false)}</ul>
          <button type="button" className={button} disabled={busy} onClick={() => void confirm(preview)}>
            {tr('确认迁入 R15', 'Confirm R15 import')}
          </button>
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || (!!edit && !unconfirmedSave)}
          onClick={() => void refresh(false)}>{tr('刷新云端资料库', 'Refresh Cloud library')}</button>
        <button type="button" className={button} disabled={busy || !!edit}
          onClick={() => void refresh(true)}>{tr('下载 R15 资料库', 'Download R15 library')}</button>
      </div>
      {message ? <p role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
      {storageFailed ? <p role="alert">{t('appShell:cloudMovieNoteDraftStorageFailed')}</p> : null}
      {library ? (
        <ul aria-label={tr('云端记录', 'Cloud records')} data-revision={library.revision}
          className="grid gap-2">{entryRows(library.graph, '__TAURI__' in window)}</ul>
      ) : null}
    </section>
  )
}
