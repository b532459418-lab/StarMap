export type MapSourceId = 'cesium' | 'tianditu' | 'google' | 'local'
export type MapCredentialProviderId = 'cesium' | 'tianditu' | 'google'
export type MapPayerId = 'standard' | 'deployer' | 'platform' | 'user-key'

export type MapConnectionContext = {
  readonly source: MapSourceId
  readonly identityScope: string
  readonly payer: MapPayerId
  readonly credentialVersion: number
  readonly epoch: number
}

export type MapUserKeySummary = {
  readonly provider: MapCredentialProviderId
  readonly saved: boolean
  readonly active: boolean
  readonly credentialVersion: number
}

export type MapPayerSnapshot = {
  readonly context: MapConnectionContext
  readonly cacheKey: string
  readonly platformAvailable: boolean
  readonly platformUnavailableNotice: boolean
  readonly userKeys: Readonly<Record<MapCredentialProviderId, MapUserKeySummary>>
}

export type MapPayerRequestGuard = {
  readonly epoch: number
  readonly cacheKey: string
  isCurrent(): boolean
  accept<T>(value: T): T | undefined
}

export type MapPayerControllerOptions = {
  initialSource?: MapSourceId
  identityScope?: string
  deployerConfigured?: Partial<Record<MapCredentialProviderId, boolean>>
  platformConfigured?: Partial<Record<MapCredentialProviderId, boolean>>
}

const PROVIDERS: readonly MapCredentialProviderId[] = ['cesium', 'tianditu', 'google']

/**
 * Deterministic cache & connection identity key (V0.7 §3.2):
 * Keyed strictly by source, identity scope (account or deployment), payer, and opaque credential version.
 * Raw API keys are NEVER placed in cache keys, localStorage, or logs.
 */
export function mapConnectionCacheKey(context: Pick<MapConnectionContext, 'source' | 'identityScope' | 'payer' | 'credentialVersion'>): string {
  const scope = context.identityScope.trim() || 'local-anonymous'
  return `${context.source}|${scope}|${context.payer}|v${context.credentialVersion}`
}

export function isCredentialProvider(source: MapSourceId): source is MapCredentialProviderId {
  return source === 'cesium' || source === 'tianditu' || source === 'google'
}

export function createMapPayerController(options: MapPayerControllerOptions = {}) {
  const deployerConfigured: Record<MapCredentialProviderId, boolean> = {
    cesium: Boolean(options.deployerConfigured?.cesium),
    tianditu: Boolean(options.deployerConfigured?.tianditu),
    google: Boolean(options.deployerConfigured?.google),
  }
  const platformConfigured: Record<MapCredentialProviderId, boolean> = {
    cesium: Boolean(options.platformConfigured?.cesium),
    tianditu: Boolean(options.platformConfigured?.tianditu),
    google: Boolean(options.platformConfigured?.google),
  }

  // Saved user BYOK credentials live strictly in memory (never localStorage or World Graph).
  const savedKeys = new Map<MapCredentialProviderId, { key: string; version: number }>()
  const versionCounters: Record<MapCredentialProviderId, number> = { cesium: 0, tianditu: 0, google: 0 }

  let identityScope = (options.identityScope ?? 'local-anonymous').trim() || 'local-anonymous'
  let activeSource: MapSourceId = options.initialSource ?? 'local'
  let activePayer: MapPayerId = resolveInitialPayer(activeSource)
  let activeCredentialVersion = 0
  let epoch = 1
  let platformUnavailableNotice = false

  const activeConnections = new Map<string, () => void>()
  const listeners = new Set<(snapshot: MapPayerSnapshot) => void>()

  function resolveInitialPayer(source: MapSourceId): MapPayerId {
    if (source === 'local') return 'standard'
    if (platformConfigured[source]) return 'platform'
    if (deployerConfigured[source]) return 'deployer'
    return 'standard'
  }

  function currentContext(): MapConnectionContext {
    return {
      source: activeSource,
      identityScope,
      payer: activePayer,
      credentialVersion: activeCredentialVersion,
      epoch,
    }
  }

  function buildSnapshot(): MapPayerSnapshot {
    const context = currentContext()
    const userKeys = {} as Record<MapCredentialProviderId, MapUserKeySummary>
    for (const provider of PROVIDERS) {
      const entry = savedKeys.get(provider)
      userKeys[provider] = {
        provider,
        saved: Boolean(entry),
        active: activePayer === 'user-key' && activeSource === provider && Boolean(entry),
        credentialVersion: versionCounters[provider],
      }
    }
    return {
      context,
      cacheKey: mapConnectionCacheKey(context),
      platformAvailable: PROVIDERS.some((p) => platformConfigured[p]),
      platformUnavailableNotice,
      userKeys,
    }
  }

  function disposeAllConnections() {
    for (const [key, dispose] of [...activeConnections.entries()]) {
      activeConnections.delete(key)
      try {
        dispose()
      } catch {
        // Provider disposal errors must not block switching back to standard basemap.
      }
    }
  }

  function emit() {
    const snap = buildSnapshot()
    for (const listener of listeners) {
      listener(snap)
    }
  }

  function transition(nextSource: MapSourceId, nextPayer: MapPayerId, nextCredentialVersion: number, forceReset = false) {
    const prevKey = mapConnectionCacheKey(currentContext())
    const nextKey = mapConnectionCacheKey({
      source: nextSource,
      identityScope,
      payer: nextPayer,
      credentialVersion: nextCredentialVersion,
    })

    const changed = forceReset || prevKey !== nextKey
    activeSource = nextSource
    activePayer = nextPayer
    activeCredentialVersion = nextCredentialVersion

    if (changed) {
      epoch += 1
      disposeAllConnections()
    }
    emit()
  }

  return {
    getSnapshot: buildSnapshot,

    subscribe(listener: (snapshot: MapPayerSnapshot) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    /** Returns the active user BYOK secret ONLY when payer === 'user-key' for the requested provider. */
    getActiveUserKey(provider: MapCredentialProviderId): string | undefined {
      if (activePayer !== 'user-key' || activeSource !== provider) return undefined
      return savedKeys.get(provider)?.key
    },

    /** Returns whether a provider is currently usable under any authorized payer (platform, deployer, or saved user key). */
    isSourceUsable(source: MapSourceId): boolean {
      if (source === 'local') return true
      return Boolean(platformConfigured[source] || deployerConfigured[source] || savedKeys.has(source))
    },

    /**
     * Step 1 of BYOK (V0.7 §3.2): Saving a user Key stores it and bumps its credential version
     * WITHOUT automatically enabling it or switching away from the current payer.
     * If that same provider is already active under 'user-key', tears down the old key's connection
     * and requires explicit re-enable or refreshes safely only on explicit enableUserKey().
     */
    saveUserKey(provider: MapCredentialProviderId, rawKey: string): MapUserKeySummary {
      const trimmed = rawKey.trim()
      if (!trimmed) {
        throw new Error('STARMAP_EMPTY_MAP_KEY')
      }
      const nextVersion = versionCounters[provider] + 1
      versionCounters[provider] = nextVersion
      savedKeys.set(provider, { key: trimmed, version: nextVersion })

      // If this provider was previously active with an older user key, tear down old connection and return to standard
      // so the user explicitly activates the newly saved key.
      if (activePayer === 'user-key' && activeSource === provider) {
        transition('local', 'standard', 0, true)
      } else {
        emit()
      }

      return buildSnapshot().userKeys[provider]
    },

    /**
     * Step 2 of BYOK (V0.7 §3.2): Explicitly activate a previously saved user Key.
     * Subsequent map requests bill the user's own provider account under a fresh epoch.
     */
    enableUserKey(provider: MapCredentialProviderId): MapPayerSnapshot {
      const saved = savedKeys.get(provider)
      if (!saved) {
        throw new Error('STARMAP_USER_KEY_NOT_SAVED')
      }
      platformUnavailableNotice = false
      transition(provider, 'user-key', saved.version, true)
      return buildSnapshot()
    },

    clearUserKey(provider: MapCredentialProviderId): MapPayerSnapshot {
      const existed = savedKeys.delete(provider)
      if (existed) {
        versionCounters[provider] += 1
      }
      if (activePayer === 'user-key' && activeSource === provider) {
        transition('local', 'standard', 0, true)
      } else if (existed) {
        emit()
      }
      return buildSnapshot()
    },

    /**
     * Switch active account or deployment identity.
     * Closes any active paid connection and increments epoch so late responses from the old identity are discarded.
     */
    setIdentityScope(nextIdentityScope: string): MapPayerSnapshot {
      const normalized = nextIdentityScope.trim() || 'local-anonymous'
      if (normalized === identityScope) return buildSnapshot()
      identityScope = normalized
      platformUnavailableNotice = false
      // On identity change, fall back from platform/user-key paid connections to safe non-billed or rebuilt state.
      if (activePayer === 'platform') {
        transition('local', 'standard', 0, true)
      } else {
        transition(activeSource, activePayer, activeCredentialVersion, true)
      }
      return buildSnapshot()
    },

    /** Update whether a platform-funded provider is currently authorized by the Cloud entitlement/quota layer. */
    setPlatformProviderAvailability(provider: MapCredentialProviderId, available: boolean): MapPayerSnapshot {
      platformConfigured[provider] = available
      if (!available && activePayer === 'platform' && activeSource === provider) {
        platformUnavailableNotice = true
        transition('local', 'standard', 0, true)
      } else {
        if (available) platformUnavailableNotice = false
        emit()
      }
      return buildSnapshot()
    },

    /**
     * Called when platform authorization fails or monthly map quota is exhausted (V0.7 §3.2):
     * Immediately falls back to local standard basemap without silently enabling any saved user Key.
     */
    handlePlatformUnavailable(): MapPayerSnapshot {
      for (const provider of PROVIDERS) {
        platformConfigured[provider] = false
      }
      platformUnavailableNotice = true
      if (activePayer === 'platform') {
        transition('local', 'standard', 0, true)
      } else {
        emit()
      }
      return buildSnapshot()
    },

    /** Select a map source under an explicit or resolved payer. Never silently switches to a saved user key unless preferredPayer === 'user-key'. */
    selectSource(source: MapSourceId, preferredPayer?: MapPayerId): MapPayerSnapshot {
      if (source === 'local') {
        transition('local', 'standard', 0)
        return buildSnapshot()
      }
      if (preferredPayer === 'user-key') {
        return this.enableUserKey(source)
      }
      if (preferredPayer === 'platform') {
        if (!platformConfigured[source]) {
          platformUnavailableNotice = true
          transition('local', 'standard', 0, true)
          return buildSnapshot()
        }
        platformUnavailableNotice = false
        transition(source, 'platform', 0)
        return buildSnapshot()
      }
      if (preferredPayer === 'deployer') {
        if (!deployerConfigured[source]) {
          transition('local', 'standard', 0)
          return buildSnapshot()
        }
        transition(source, 'deployer', 0)
        return buildSnapshot()
      }

      // Default resolution for standard source switch: keep active user-key only if already active for this source;
      // otherwise prefer platform -> deployer -> local (never auto-activating an inactive saved user key).
      if (activePayer === 'user-key' && activeSource === source && savedKeys.has(source)) {
        return buildSnapshot()
      }
      if (platformConfigured[source]) {
        platformUnavailableNotice = false
        transition(source, 'platform', 0)
      } else if (deployerConfigured[source]) {
        transition(source, 'deployer', 0)
      } else {
        transition('local', 'standard', 0)
      }
      return buildSnapshot()
    },

    /** Register an active paid provider connection so it is deterministically closed on identity/payer/version switch. */
    registerActiveConnection(cacheKey: string, dispose: () => void): void {
      if (cacheKey !== mapConnectionCacheKey(currentContext())) {
        try { dispose() } catch { /* ignore */ }
        return
      }
      const prev = activeConnections.get(cacheKey)
      if (prev && prev !== dispose) {
        try { prev() } catch { /* ignore */ }
      }
      activeConnections.set(cacheKey, dispose)
    },

    /** Guard an asynchronous tile/provider creation request so late responses from superseded contexts are discarded. */
    beginRequest(): MapPayerRequestGuard {
      const capturedEpoch = epoch
      const capturedKey = mapConnectionCacheKey(currentContext())
      return {
        epoch: capturedEpoch,
        cacheKey: capturedKey,
        isCurrent() {
          return epoch === capturedEpoch && mapConnectionCacheKey(currentContext()) === capturedKey
        },
        accept<T>(value: T): T | undefined {
          return this.isCurrent() ? value : undefined
        },
      }
    },
  }
}

export type MapPayerController = ReturnType<typeof createMapPayerController>
