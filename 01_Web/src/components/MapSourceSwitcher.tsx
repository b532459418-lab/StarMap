import { useEffect, useRef, useState } from 'react'
import { Check, KeyRound, Layers3 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { mapPayerController, mapSourceOptions } from '../extensions/mapSources'
import type { MapCredentialProviderId, MapPayerId, MapSourceId } from '../extensions/mapSources'

type MapSourceSwitcherProps = {
  value: MapSourceId
  onChange: (source: MapSourceId) => void
}

const BYOK_PROVIDERS: readonly MapCredentialProviderId[] = ['google', 'cesium', 'tianditu']

function translatePayer(t: (key: string) => string, payer: MapPayerId): string {
  switch (payer) {
    case 'standard': return t('payer.standard')
    case 'deployer': return t('payer.deployer')
    case 'platform': return t('payer.platform')
    case 'user-key': return t('payer.user-key')
  }
}

function translateProviderLabel(t: (key: string) => string, provider: MapCredentialProviderId): string {
  switch (provider) {
    case 'google': return t('source.google.label')
    case 'cesium': return t('source.cesium.label')
    case 'tianditu': return t('source.tianditu.label')
  }
}

export function MapSourceSwitcher({ value, onChange }: MapSourceSwitcherProps) {
  const { t } = useTranslation('mapMenu')
  const [open, setOpen] = useState(false)
  const [showByok, setShowByok] = useState(false)
  const [byokProvider, setByokProvider] = useState<MapCredentialProviderId>('google')
  const [keyDraft, setKeyDraft] = useState('')
  const [payerSnapshot, setPayerSnapshot] = useState(() => mapPayerController.getSnapshot())
  const shellRef = useRef<HTMLDivElement>(null)

  useEffect(() => mapPayerController.subscribe(setPayerSnapshot), [])

  useEffect(() => {
    if (!open) return undefined

    const closeOnPointerDown = (event: PointerEvent) => {
      if (!shellRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('pointerdown', closeOnPointerDown)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const activeOption = mapSourceOptions.find((option) => option.id === value)
  const activeLabel = t(`source.${activeOption?.id ?? 'local'}.label`)
  const payerName = translatePayer(t, payerSnapshot.context.payer)
  const selectedKeyState = payerSnapshot.userKeys[byokProvider]

  const handleSaveKey = () => {
    if (!keyDraft.trim()) return
    mapPayerController.saveUserKey(byokProvider, keyDraft)
    setKeyDraft('')
  }

  const handleEnableKey = () => {
    const next = mapPayerController.enableUserKey(byokProvider)
    onChange(next.context.source)
  }

  const handleClearKey = () => {
    const next = mapPayerController.clearUserKey(byokProvider)
    if (next.context.source !== value) {
      onChange(next.context.source)
    }
  }

  return (
    <div ref={shellRef} className="atlas-map-source-switcher">
      {open ? (
        <div className="atlas-map-source-menu" role="menu" aria-label={t('selectSource')}>
          <p>{t('sources')}</p>
          <p className="text-[11px] opacity-80 px-2 pb-1" data-testid="map-payer-indicator">
            {t('payerLabel', { payer: payerName })}
          </p>
          {payerSnapshot.platformUnavailableNotice ? (
            <p className="text-[11px] text-amber-300 px-2 pb-1" role="status">
              {t('platformUnavailableFallback')}
            </p>
          ) : null}
          {mapSourceOptions.map((option) => {
            const usable = option.configured || mapPayerController.isSourceUsable(option.id)
            return (
              <button
                key={option.id}
                type="button"
                role="menuitemradio"
                aria-checked={option.id === value}
                aria-disabled={!usable}
                data-active={option.id === value ? 'true' : 'false'}
                data-configured={usable ? 'true' : 'false'}
                disabled={!usable}
                title={t(option.id === 'local' ? 'bundledSource' : usable ? 'credentialsPresent' : 'missingCredentials')}
                onClick={() => {
                  mapPayerController.selectSource(option.id)
                  onChange(option.id)
                  setOpen(false)
                }}
              >
                <span className="atlas-map-source-status" aria-hidden="true" />
                <span className="atlas-map-source-copy">
                  <strong>{t(`source.${option.id}.label`)}</strong>
                  <small>
                    {usable ? t(`source.${option.id}.description`) : t('missingCredentials')}
                  </small>
                </span>
                {option.id === value ? <Check aria-hidden="true" /> : null}
              </button>
            )
          })}

          <div className="border-t border-white/10 mt-1 pt-1 px-2 pb-1">
            <button
              type="button"
              className="w-full flex items-center gap-1.5 text-left text-xs opacity-90 hover:opacity-100 py-1"
              aria-expanded={showByok}
              onClick={() => setShowByok((prev) => !prev)}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t('byokToggle')}</span>
            </button>
            {showByok ? (
              <div className="mt-1.5 space-y-1.5 text-xs">
                <label className="flex items-center justify-between gap-2">
                  <span className="opacity-75">{t('byokProvider')}</span>
                  <select
                    aria-label={t('byokProvider')}
                    value={byokProvider}
                    onChange={(e) => setByokProvider(e.target.value as MapCredentialProviderId)}
                    className="bg-black/40 border border-white/15 rounded px-1.5 py-0.5 text-xs"
                  >
                    {BYOK_PROVIDERS.map((p) => (
                      <option key={p} value={p}>{translateProviderLabel(t, p)}</option>
                    ))}
                  </select>
                </label>
                <input
                  type="password"
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  placeholder={t('byokInputPlaceholder')}
                  className="w-full bg-black/40 border border-white/15 rounded px-2 py-1 text-xs"
                />
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={!keyDraft.trim()}
                    onClick={handleSaveKey}
                    className="px-2 py-0.5 rounded bg-white/15 hover:bg-white/25 disabled:opacity-40"
                  >
                    {t('byokSave')}
                  </button>
                  <button
                    type="button"
                    disabled={!selectedKeyState.saved || selectedKeyState.active}
                    onClick={handleEnableKey}
                    className="px-2 py-0.5 rounded bg-emerald-500/30 hover:bg-emerald-500/45 disabled:opacity-40"
                  >
                    {t('byokEnable')}
                  </button>
                  {selectedKeyState.saved ? (
                    <button
                      type="button"
                      onClick={handleClearKey}
                      className="px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40"
                    >
                      {t('byokClear')}
                    </button>
                  ) : null}
                </div>
                {selectedKeyState.saved ? (
                  <p className="text-[11px] opacity-75">
                    {selectedKeyState.active
                      ? t('byokActiveHint', { version: selectedKeyState.credentialVersion })
                      : t('byokSavedHint', { version: selectedKeyState.credentialVersion })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      <button
        type="button"
        className="atlas-dock-button atlas-map-source-button pointer-events-auto"
        aria-label={t('switchSource', { name: activeLabel })}
        aria-expanded={open}
        title={t('sourceTitle', { name: activeLabel })}
        onClick={() => setOpen((visible) => !visible)}
      >
        <Layers3 aria-hidden="true" />
      </button>
    </div>
  )
}
