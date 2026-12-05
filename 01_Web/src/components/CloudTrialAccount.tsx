import { useEffect, useRef, useState, type FormEvent } from 'react'
import { cloudStructuredTarget, readCloudR15Download, readCloudTrial, signInCloudTrial, type CloudTrial, type CloudTrialSession } from '../extensions/cloudTrialPreview'
import { useUiLocale } from '../i18n/useUiLocale'
import { useDialogFocus } from './useDialogFocus'
import { CloudMovieNoteEditor } from './CloudMovieNoteEditor'
import { DesktopCloudImportPreview } from './DesktopCloudImportPreview'
import { BoundStructuredCloudLibrary, StructuredCloudLibrary } from './StructuredCloudLibrary'

const desktopPreviewEnabled = import.meta.env.VITE_DESKTOP_LOCAL === '1' && import.meta.env.VITE_STARMAP_CLOUD_TEST_READ_ONLY === '1'

export function CloudTrialSignInDialog({ onSignedIn, onClose }: {
  onSignedIn: (session: CloudTrialSession) => void
  onClose: () => void
}) {
  const { t } = useUiLocale()
  const { dialogRef, trapFocus } = useDialogFocus<HTMLDivElement>()
  const request = useRef<AbortController>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => () => request.current?.abort(), [])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (request.current) return
    const form = new FormData(event.currentTarget)
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setFailed(false)
    try {
      const session = await signInCloudTrial(String(form.get('email')).trim(), String(form.get('password')), controller.signal)
      if (!controller.signal.aborted) onSignedIn(session)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="cloud-trial-sign-in" tabIndex={-1}
        className="w-full max-w-sm rounded-2xl border border-slate-600 bg-slate-900 p-6 text-slate-100 shadow-2xl"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          else trapFocus(event)
        }}>
        <h2 id="cloud-trial-sign-in" className="mb-5 text-xl font-semibold">{t('appShell:cloudSignInTitle')}</h2>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <label className="grid gap-1.5">
            {t('appShell:cloudEmail')}
            <input name="email" type="email" autoComplete="username" required
              className="rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-slate-100" />
          </label>
          <label className="grid gap-1.5">
            {t('appShell:cloudPassword')}
            <input name="password" type="password" autoComplete="current-password" required
              className="rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-slate-100" />
          </label>
          {failed ? <p role="alert" className="text-sm text-rose-200">{t('appShell:cloudSignInFailed')}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded-lg px-3 py-2 text-slate-200" onClick={onClose}>{t('appShell:errorClose')}</button>
            <button type="submit" disabled={busy} className="rounded-lg bg-sky-200 px-4 py-2 font-medium text-slate-950 disabled:opacity-60">
              {t(busy ? 'appShell:cloudSigningIn' : 'appShell:cloudSignIn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function CloudTrialAccountPage({ session, onSignOut }: { session: CloudTrialSession; onSignOut: () => void }) {
  const { locale, t } = useUiLocale()
  const [trial, setTrial] = useState<CloudTrial & { active: boolean }>()
  const [failed, setFailed] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [downloadStatus, setDownloadStatus] = useState<'busy' | 'failed'>()
  const downloadRequest = useRef<AbortController>(null)

  useEffect(() => {
    const controller = new AbortController()
    void readCloudTrial(session, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return
        setTrial({ ...data, active: data.expiresAt !== null && Date.now() < Date.parse(data.expiresAt) })
      },
      () => { if (!controller.signal.aborted) setFailed(true) },
    )
    return () => {
      controller.abort()
      downloadRequest.current?.abort()
    }
  }, [session])

  const downloadR15 = async () => {
    if (downloadRequest.current) return
    const controller = new AbortController()
    downloadRequest.current = controller
    setDownloadStatus('busy')
    try {
      const bundle = await readCloudR15Download(session, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle) + '\n'], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'exchange.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setDownloadStatus(undefined)
    } catch {
      if (!controller.signal.aborted) setDownloadStatus('failed')
    } finally {
      downloadRequest.current = null
    }
  }

  return (
    <div className="atlas-journey-scroll selector-scrollbar h-full overflow-y-auto overscroll-contain">
      <section aria-labelledby="cloud-trial-account-title" className="mx-auto max-w-2xl px-5 pb-16 text-slate-100">
        <div className="rounded-2xl border border-slate-600 bg-slate-900 p-6 shadow-xl sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="cloud-trial-account-title" className="text-2xl font-semibold">{t('appShell:cloudAccount')}</h2>
            {desktopPreviewEnabled ? (
              <button type="button" onClick={onSignOut}
                className="rounded-lg border border-slate-500 px-3 py-2 text-sm">{t('appShell:cloudSignOut')}</button>
            ) : null}
          </div>
          <p className="mt-2 break-all text-sm text-slate-300">{session.email}</p>
          <div className="mt-6 border-t border-slate-700 pt-5">
            {failed ? <p role="alert">{t('appShell:cloudTrialReadFailed')}</p> : null}
            {!failed && !trial ? <p role="status">{t('appShell:cloudLoadingTrial')}</p> : null}
            {trial ? (
              <div role="status" className="grid gap-2">
                <p className="font-medium">
                  {t(!trial.expiresAt ? 'appShell:cloudTrialNotStarted'
                    : trial.active ? 'appShell:cloudTrialActive' : 'appShell:cloudTrialExpired')}
                </p>
                {trial.expiresAt ? (
                  <p className="text-sm text-slate-300">
                    {t('appShell:cloudTrialExpiry')}{' '}
                    <time dateTime={trial.expiresAt}>
                      {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(trial.expiresAt))}
                    </time>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="mt-6 border-t border-slate-700 pt-5">
            <button type="button" aria-expanded={noteOpen}
              className="rounded-lg border border-slate-500 px-3 py-2 text-sm text-slate-100"
              onClick={() => setNoteOpen((open) => !open)}>
              {t(noteOpen ? 'appShell:cloudMovieNoteClose' : 'appShell:cloudMovieNoteOpen')}
            </button>
            {noteOpen ? <CloudMovieNoteEditor session={session} /> : null}
          </div>
          {cloudStructuredTarget ? <StructuredCloudLibrary session={session} targetId={cloudStructuredTarget} />
            : desktopPreviewEnabled ? (
              <BoundStructuredCloudLibrary key={session.userId} session={session} fallback={
                <>
                  <div className="mt-6 border-t border-slate-700 pt-5">
                    <button type="button" disabled={downloadStatus === 'busy'} onClick={() => void downloadR15()}
                      className="rounded-lg border border-slate-500 px-3 py-2 text-sm">
                      {t('appShell:cloudDownloadR15')}
                    </button>
                    {downloadStatus === 'failed' ? <p role="alert">{t('appShell:cloudDownloadR15Failed')}</p> : null}
                  </div>
                  <DesktopCloudImportPreview session={session} />
                </>
              } />
            ) : null}
        </div>
      </section>
    </div>
  )
}
