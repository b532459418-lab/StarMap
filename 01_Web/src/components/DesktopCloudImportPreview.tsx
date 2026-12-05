import { useRef, useState, type ChangeEvent } from 'react'
import { interestTitle } from '../data/interest/read'
import { defaultLayerId } from '../data/interest/templates'
import { OFFICIAL, OFFICIAL_POLICY } from '../data/store/officialDefinitions'
import { cloudR15ConfirmEnabled, cloudR15NoteEnabled, confirmCloudR15Film, editableR15Sample,
  listCloudR15Films, saveCloudR15FilmNote,
  type CloudR15Film, type CloudTrialSession } from '../extensions/cloudTrialPreview'
import { useUiLocale } from '../i18n/useUiLocale'
import { EXCHANGE_FORMAT, EXCHANGE_VERSION } from '../worldgraph/store/exchange'
import { readFormalState } from '../worldgraph/store/formal'
import { shape } from '../worldgraph/store/primitives'

function readPreview(data: unknown, zh: boolean) {
  shape(data, ['format', 'version', 'scope', 'graph', 'media'])
  shape(data.scope, ['kind'])
  shape(data.media, ['files', 'registrations', 'links'])
  if (data.format !== EXCHANGE_FORMAT || data.version !== EXCHANGE_VERSION || data.scope.kind !== 'library'
    || Object.values(data.media).some(list => !Array.isArray(list) || list.length > 0)) {
    throw new Error('Expected an R15 library without attachments')
  }
  const graph = readFormalState(data.graph, OFFICIAL_POLICY)
  if (graph.assets.length) throw new Error('Expected an R15 library without assets')
  const entities = new Map(graph.entities.map(entity => [entity.id, entity]))
  const places = new Map(graph.entities.filter(entity => entity.typeId === OFFICIAL.place).map(entity => [entity.id, entity]))
  const layers = new Map(graph.layers.map(layer => [layer.id, layer]))
  const links = graph.entries.flatMap(entry => {
    const ids = new Set<string>()
    if (places.has(entry.entityId)) ids.add(entry.entityId)
    for (const field of layers.get(entry.layerId)?.entryFields ?? []) {
      const value = entry.fields[field.key]
      if (field.kind === 'entity_ref' && typeof value === 'string' && places.has(value)) ids.add(value)
    }
    const entity = entities.get(entry.entityId)
    const title = entity ? interestTitle(entity, zh) || entity.id : entry.entityId
    return [...ids].map(placeId => ({ entryId: entry.id, title, placeId, place: interestTitle(places.get(placeId)!, zh) || placeId }))
  })
  const [entry] = graph.entries
  const [link] = links
  const film: CloudR15Film | undefined = graph.entries.length === 1 && links.length === 1
    && entry.layerId === defaultLayerId('movie') && entry.fields.watchPlaceId === link.placeId
    ? { record_id: entry.id, movie_id: entry.entityId, layer_id: entry.layerId, place_id: link.placeId,
      film_title: link.title, place_title: link.place, note: typeof entry.fields.note === 'string' ? entry.fields.note : '' }
    : undefined
  return { entries: graph.entries.length, links, film }
}

export function DesktopCloudImportPreview({ session }: { session: CloudTrialSession }) {
  const { locale, t } = useUiLocale()
  const inputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<ReturnType<typeof readPreview>>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const cloudBusy = useRef(false)
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState<'confirmed' | 'saved' | 'failed'>()
  const [films, setFilms] = useState<CloudR15Film[]>()
  const [editing, setEditing] = useState<{ film: CloudR15Film; draft: string }>()

  const selectFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setPreview(undefined)
    setFailed(false)
    setLoading(true)
    try {
      if (file.size > 128 * 1024 * 1024) throw new Error('R15 manifest exceeds the exchange size limit')
      setPreview(readPreview(JSON.parse(await file.text()), locale.startsWith('zh')))
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const cancel = () => {
    setPreview(undefined)
    setFailed(false)
    if (inputRef.current) inputRef.current.value = ''
  }

  const runCloudAction = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (cloudBusy.current) return
    cloudBusy.current = true
    setPending(true)
    setStatus(undefined)
    try {
      await action(AbortSignal.timeout(15000))
    } catch {
      setStatus('failed')
    } finally {
      cloudBusy.current = false
      setPending(false)
    }
  }

  const confirm = (film: CloudR15Film) => runCloudAction(async signal => {
    await confirmCloudR15Film(session, film, signal)
    setFilms(undefined)
    cancel()
    setStatus('confirmed')
  })

  const saveNote = () => {
    if (!editing || editing.draft === editing.film.note) return
    return runCloudAction(async signal => {
      const saved = await saveCloudR15FilmNote(session, editing.film, editing.draft, signal)
      setFilms(rows => rows?.map(row => row.record_id === saved.record_id ? saved : row))
      setEditing(undefined)
      setStatus('saved')
    })
  }

  return (
    <section className="mt-6 grid gap-3 border-t border-slate-700 pt-5" aria-labelledby="desktop-r15-source">
      <h3 id="desktop-r15-source" className="font-semibold">{t('appShell:desktopR15Title')}</h3>
      <label className="grid gap-2 text-sm">
        {t('appShell:desktopR15Select')}
        <input ref={inputRef} type="file" accept=".json,application/json" disabled={loading || pending}
          onChange={(event) => void selectFile(event)} className="rounded-lg border border-slate-500 p-2" />
      </label>
      {failed ? <p role="alert">{t('appShell:desktopR15Invalid')}</p> : null}
      {preview ? (
        <section aria-labelledby="desktop-r15-preview" className="grid gap-2 rounded-lg border border-slate-500 p-3">
          <h4 id="desktop-r15-preview" className="font-medium">{t('appShell:desktopR15Preview')}</h4>
          <p>{t('appShell:desktopR15EntryCount', { count: preview.entries })}</p>
          <p>{t('appShell:desktopR15LinkCount', { count: preview.links.length })}</p>
          <ul className="grid gap-1 text-sm">
            {preview.links.map(link => (
              <li key={link.entryId + ':' + link.placeId} data-entry-id={link.entryId} data-place-id={link.placeId}>
                {link.title} → {link.place}
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={pending} onClick={cancel} className="rounded-lg border border-slate-500 px-3 py-2 text-sm">
              {t('appShell:desktopR15Cancel')}
            </button>
            {cloudR15ConfirmEnabled && preview.film ? (
              <button type="button" disabled={pending} onClick={() => void confirm(preview.film!)}
                className="rounded-lg bg-slate-600 px-3 py-2 text-sm text-white">
                {t('appShell:desktopR15Confirm')}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
      {cloudR15ConfirmEnabled || cloudR15NoteEnabled ? (
        <div className="grid gap-2">
          {status === 'confirmed' ? <p role="status">{t('appShell:desktopR15Confirmed')}</p> : null}
          {status === 'saved' ? <p role="status">{t('appShell:desktopR15NoteSaved')}</p> : null}
          {status === 'failed' ? <p role="alert">{t('appShell:desktopR15CloudError')}</p> : null}
          <button type="button" disabled={pending || !!editing} className="justify-self-start rounded-lg border border-slate-500 px-3 py-2 text-sm"
            onClick={() => void runCloudAction(async signal => setFilms(await listCloudR15Films(session, signal)))}>
            {t('appShell:desktopR15LoadFilms')}
          </button>
          {films ? (
            <ul aria-label={t('appShell:desktopR15Films')} className="grid gap-1 text-sm">
              {films.map(film => (
                <li key={film.record_id} data-entry-id={film.record_id} data-place-id={film.place_id}>
                  {film.film_title} → {film.place_title}
                  {cloudR15NoteEnabled ? <p className="whitespace-pre-wrap">{film.note}</p> : null}
                  {cloudR15NoteEnabled && '__TAURI__' in window && film.record_id === editableR15Sample && !editing ? (
                    <button type="button" disabled={pending} className="mt-2 rounded-lg border border-slate-500 px-3 py-2"
                      onClick={() => { setStatus(undefined); setEditing({ film, draft: film.note }) }}>
                      {t('appShell:desktopR15EditNote')}
                    </button>
                  ) : null}
                  {editing?.film.record_id === film.record_id ? (
                    <form className="mt-2 grid gap-2" onSubmit={event => { event.preventDefault(); void saveNote() }}>
                      <label className="grid gap-1">
                        {t('appShell:desktopR15Note')}
                        <textarea value={editing.draft} maxLength={10000} disabled={pending}
                          className="rounded-lg border border-slate-500 bg-transparent p-2"
                          onChange={event => setEditing({ film, draft: event.target.value })} />
                      </label>
                      <div className="flex justify-end gap-2">
                        <button type="button" disabled={pending} className="rounded-lg border border-slate-500 px-3 py-2"
                          onClick={() => setEditing(undefined)}>{t('appShell:desktopR15CancelEdit')}</button>
                        <button type="submit" disabled={pending || editing.draft === film.note}
                          className="rounded-lg bg-slate-600 px-3 py-2 text-white">{t('appShell:desktopR15SaveNote')}</button>
                      </div>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
