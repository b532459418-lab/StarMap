import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { CloudNoteStaleError, readCloudMovieNote, saveCloudMovieNote, type CloudMovieNote, type CloudNoteSave, type CloudTrialSession } from '../extensions/cloudTrialPreview'
import { useUiLocale } from '../i18n/useUiLocale'

type NoteDraft = { recordId: string; baseRevision: number; note: string }

function readDraft(key: string, recordId: string): NoteDraft | undefined {
  try {
    const draft: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (draft && typeof draft === 'object' && 'recordId' in draft && draft.recordId === recordId
      && 'baseRevision' in draft && typeof draft.baseRevision === 'number' && Number.isSafeInteger(draft.baseRevision)
      && 'note' in draft && typeof draft.note === 'string' && draft.note.length <= 1000) {
      return { recordId, baseRevision: draft.baseRevision, note: draft.note }
    }
  } catch {
    // A missing, unreadable, or older draft format leaves the cloud version available.
  }
}

export function CloudMovieNoteEditor({ session }: { session: CloudTrialSession }) {
  const { t } = useUiLocale()
  const draftKey = 'starmap:cloud-trial:film-note:' + session.userId
  const [record, setRecord] = useState<CloudMovieNote>()
  const [draft, setDraft] = useState<NoteDraft>()
  const [state, setState] = useState<'loading' | 'readFailed' | 'ready' | 'saving' | 'saved' | 'saveFailed'>('loading')
  const [online, setOnline] = useState(() => navigator.onLine)
  const [reload, setReload] = useState(0)
  const [storageFailed, setStorageFailed] = useState(false)
  const currentDraft = useRef<NoteDraft>(undefined)
  const saveRequest = useRef<AbortController>(null)
  const pendingSave = useRef<CloudNoteSave>(null)

  const updateDraft = useCallback((next: NoteDraft | undefined) => {
    const previous = currentDraft.current
    currentDraft.current = next
    setDraft(next)
    try {
      if (next) localStorage.setItem(draftKey, JSON.stringify(next))
      else if (previous) {
        const stored = readDraft(draftKey, previous.recordId)
        if (stored?.baseRevision === previous.baseRevision && stored.note === previous.note) localStorage.removeItem(draftKey)
      }
      setStorageFailed(false)
    } catch {
      setStorageFailed(true)
    }
  }, [draftKey])

  const refresh = () => {
    setState('loading')
    setReload((version) => version + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    void readCloudMovieNote(session, controller.signal).then((note) => {
      if (controller.signal.aborted) return
      const restored = currentDraft.current?.recordId === note.recordId
        ? currentDraft.current : readDraft(draftKey, note.recordId)
      currentDraft.current = restored
      if (restored?.note === note.note) updateDraft(undefined)
      else setDraft(restored)
      setRecord(note)
      setState('ready')
    }, () => {
      if (!controller.signal.aborted) setState('readFailed')
    })
    return () => controller.abort()
  }, [session, draftKey, reload, updateDraft])

  useEffect(() => {
    const reconnect = () => {
      setOnline(true)
      if (!saveRequest.current) {
        setState('loading')
        setReload((version) => version + 1)
      }
    }
    const disconnect = () => setOnline(false)
    window.addEventListener('online', reconnect)
    window.addEventListener('offline', disconnect)
    return () => {
      window.removeEventListener('online', reconnect)
      window.removeEventListener('offline', disconnect)
      saveRequest.current?.abort()
    }
  }, [session])

  const busy = state === 'loading' || state === 'saving'
  const conflict = record && draft && draft.baseRevision !== record.revision
  const canSubmit = record?.canWrite && draft && online && !busy && state !== 'readFailed'

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || !record || !draft || !navigator.onLine || saveRequest.current) return
    const previous = pendingSave.current
    const operation = previous?.baseRevision === record.revision && previous.note === draft.note
      ? previous
      : { baseRevision: record.revision, note: draft.note, operationId: crypto.randomUUID() }
    pendingSave.current = operation
    const controller = new AbortController()
    saveRequest.current = controller
    setState('saving')
    try {
      const saved = await saveCloudMovieNote(session, operation, controller.signal)
      if (controller.signal.aborted) return
      setRecord({ ...record, ...saved })
      updateDraft(undefined)
      pendingSave.current = null
      setState('saved')
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof CloudNoteStaleError) refresh()
        else setState('saveFailed')
      }
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null
    }
  }

  return (
    <section aria-labelledby="cloud-movie-note-title" className="mt-4 grid gap-3">
      <h3 id="cloud-movie-note-title" className="font-semibold">{t('appShell:cloudMovieNoteTitle')}</h3>
      {!online ? <p role="status">{t('appShell:cloudMovieNoteOffline')}</p> : null}
      {storageFailed ? <p role="alert">{t('appShell:cloudMovieNoteDraftStorageFailed')}</p> : null}
      {state === 'loading' ? <p role="status">{t('appShell:cloudMovieNoteLoading')}</p> : null}
      {state === 'readFailed' && online ? (
        <div>
          <p role="alert">{t('appShell:cloudMovieNoteReadFailed')}</p>
          <button type="button" className="mt-2 rounded-lg border border-slate-500 px-3 py-2 text-sm" onClick={refresh}>
            {t('appShell:cloudMovieNoteReadAgain')}
          </button>
        </div>
      ) : null}
      {record ? (
        <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
          {conflict ? (
            <section aria-label={t('appShell:cloudMovieNoteConflict')} className="grid gap-3 rounded-lg border border-amber-300/60 bg-slate-950 p-3">
              <p role="status">{t('appShell:cloudMovieNoteConflict')}</p>
              <dl className="grid gap-3 sm:grid-cols-2">
                <div aria-label={t('appShell:cloudMovieNoteLocalDraft')} role="group" className="min-w-0">
                  <dt className="font-medium">{t('appShell:cloudMovieNoteLocalDraft')}</dt>
                  <dd className="whitespace-pre-wrap break-words">{draft.note}</dd>
                </div>
                <div aria-label={t('appShell:cloudMovieNoteCloudVersion')} role="group" className="min-w-0">
                  <dt className="font-medium">{t('appShell:cloudMovieNoteCloudVersion')}</dt>
                  <dd className="whitespace-pre-wrap break-words">{record.note}</dd>
                </div>
              </dl>
            </section>
          ) : (
            <label className="grid gap-1.5 text-sm">
              {t('appShell:cloudMovieNoteLabel')}
              <textarea className="min-h-24 rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-slate-100"
                maxLength={1000} value={draft?.note ?? record.note} readOnly={!record.canWrite || busy}
                onChange={(event) => {
                  const note = event.target.value
                  updateDraft(note === record.note ? undefined : { recordId: record.recordId, baseRevision: record.revision, note })
                  if (state === 'saved' || state === 'saveFailed') setState('ready')
                }} />
            </label>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-slate-300">{t('appShell:cloudMovieNoteRevision', { revision: record.revision })}</span>
            <div className="flex flex-wrap gap-2">
              {conflict ? (
                <button type="button" disabled={busy || !online || state === 'readFailed'}
                  className="rounded-lg border border-slate-500 px-3 py-2 text-sm disabled:opacity-60"
                  onClick={() => { updateDraft(undefined); pendingSave.current = null; setState('ready') }}>
                  {t('appShell:cloudMovieNoteKeepCloud')}
                </button>
              ) : null}
              <button type="submit" disabled={!canSubmit}
                className="rounded-lg bg-sky-200 px-4 py-2 text-sm font-medium text-slate-950 disabled:opacity-60">
                {t(state === 'saving' ? 'appShell:cloudMovieNoteSaving' : conflict ? 'appShell:cloudMovieNoteKeepDraft' : 'appShell:cloudMovieNoteSave')}
              </button>
            </div>
          </div>
          {state === 'saved' ? <p role="status">{t('appShell:cloudMovieNoteSaved')}</p> : null}
          {state === 'saveFailed' ? <p role="alert">{t('appShell:cloudMovieNoteSaveFailed')}</p> : null}
        </form>
      ) : null}
    </section>
  )
}
