import type { ImageryProvider } from 'cesium'
import {
  createMapSourceLayers as createOfficialMapSourceLayers,
  getInitialMapSource as getOfficialInitialMapSource,
  mapSourceOptions as officialMapSourceOptions,
} from '../data/mapSources'
import type { MapSourceId as OfficialMapSourceId } from '../data/mapSources'
import { createGoogleImagery, createGoogleRoadmapOverlay, googleConfigured } from './googleImagery'
import { createMapPayerController, isCredentialProvider, mapConnectionCacheKey } from './mapPayerContext'
import type { MapConnectionContext, MapCredentialProviderId, MapPayerId } from './mapPayerContext'

export { mapConnectionCacheKey }
export type { MapConnectionContext, MapCredentialProviderId, MapPayerId }

type OfficialMapSourceLayers = ReturnType<typeof createOfficialMapSourceLayers>

// Google's label overlay can only be built asynchronously, so the official synchronous
// `labels` type is widened here. Resium's ImageryLayer already accepts a promise.
export type MapSourceLayers = Omit<OfficialMapSourceLayers, 'labels'> & {
  labels?: ImageryProvider | Promise<ImageryProvider>
}

export type ExtendedMapSourceId = OfficialMapSourceId | 'google'
export type MapSourceId = ExtendedMapSourceId

export type MapSourceOption = {
  id: MapSourceId
  label: string
  description: string
  configured: boolean
}

const mapSourceStorageKey = 'starmap:map-source'
const configuredDefault = (import.meta.env.VITE_MAP_SOURCE ?? 'auto').trim().toLowerCase()

const googleOption: MapSourceOption = {
  id: 'google',
  label: '谷歌',
  description: 'Google 卫星影像与中文注记',
  configured: googleConfigured,
}

export const mapSourceOptions: MapSourceOption[] = [
  ...officialMapSourceOptions.filter((option) => option.id !== 'local'),
  googleOption,
  ...officialMapSourceOptions.filter((option) => option.id === 'local'),
]

const configuredMapSourceIds = new Set<MapSourceId>(
  mapSourceOptions.filter((option) => option.configured).map((option) => option.id),
)

const isConfiguredMapSource = (value: string | null): value is MapSourceId => (
  value !== null && configuredMapSourceIds.has(value as MapSourceId)
)

export const getInitialMapSource = (): MapSourceId => {
  if (typeof window !== 'undefined') {
    try {
      const storedSource = window.localStorage.getItem(mapSourceStorageKey)
      if (isConfiguredMapSource(storedSource)) return storedSource
    } catch {
      // Storage can be unavailable in privacy-focused browser modes.
    }
  }

  if (configuredDefault === 'google' && googleConfigured) {
    return 'google'
  }

  return getOfficialInitialMapSource()
}

export const rememberMapSource = (source: MapSourceId) => {
  if (!isConfiguredMapSource(source) || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(mapSourceStorageKey, source)
  } catch {
    // The selected source still works for this session when storage is blocked.
  }
}

export const mapSourceHasLabelOverlay = (source: MapSourceId): boolean => (
  source === 'google' || source === 'tianditu'
)

/**
 * Providers are cached strictly by opaque connection identity `(source|identity|payer|vN)` rather than
 * bare source ID so switching accounts, payers, or user keys tears down old connections and discards
 * any late responses from superseded contexts. Raw secret keys never enter cache keys.
 */
const layerCache = new Map<string, MapSourceLayers>()

export const mapPayerController = createMapPayerController({
  initialSource: getInitialMapSource(),
  deployerConfigured: {
    cesium: officialMapSourceOptions.find((o) => o.id === 'cesium')?.configured ?? false,
    tianditu: officialMapSourceOptions.find((o) => o.id === 'tianditu')?.configured ?? false,
    google: googleConfigured,
  },
})

export const clearMapLayerCache = () => {
  layerCache.clear()
}

export const createMapSourceLayers = (
  source: MapSourceId,
  connectionContext?: Pick<MapConnectionContext, 'identityScope' | 'payer' | 'credentialVersion'>,
): MapSourceLayers => {
  const snapshot = mapPayerController.getSnapshot()
  const effectiveContext = connectionContext
    ? { source, ...connectionContext }
    : {
        source,
        identityScope: snapshot.context.identityScope,
        payer: source === snapshot.context.source ? snapshot.context.payer : (source === 'local' ? 'standard' : 'deployer'),
        credentialVersion: source === snapshot.context.source ? snapshot.context.credentialVersion : 0,
      }
  const cacheKey = mapConnectionCacheKey(effectiveContext)
  const cachedLayers = layerCache.get(cacheKey)
  if (cachedLayers) return cachedLayers

  const requestGuard = mapPayerController.beginRequest()
  const forget = () => {
    layerCache.delete(cacheKey)
  }

  const userKey = effectiveContext.payer === 'user-key' && isCredentialProvider(source)
    ? mapPayerController.getActiveUserKey(source)
    : undefined

  let layers: MapSourceLayers
  if (source === 'google') {
    const basePromise = createGoogleImagery(forget, userKey).then((provider) => {
      if (!requestGuard.isCurrent()) {
        forget()
      }
      return provider
    })
    const labelsPromise = createGoogleRoadmapOverlay(forget, userKey)?.then((provider) => {
      if (!requestGuard.isCurrent()) {
        forget()
      }
      return provider
    })
    layers = { base: basePromise, labels: labelsPromise }
  } else {
    layers = createOfficialMapSourceLayers(source)
  }

  layerCache.set(cacheKey, layers)
  mapPayerController.registerActiveConnection(cacheKey, () => {
    layerCache.delete(cacheKey)
  })
  return layers
}
