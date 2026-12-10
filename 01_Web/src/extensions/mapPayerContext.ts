export type MapSourceId = 'cesium' | 'tianditu' | 'google' | 'local'
export type MapCredentialProviderId = 'cesium' | 'tianditu' | 'google'
export type MapPayerId = 'standard' | 'deployer' | 'user-key'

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
}

const PROVIDERS: readonly MapCredentialProviderId[] = ['cesium', 'tianditu', 'google']

/**
 * Deterministic local cache & connection identity key:
 * Keyed strictly by source, local scope, credential mode, and opaque credential version.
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

  // Saved user BYOK credentials live strictly in memory (never localStorage or World Graph).
  const savedKeys = new Map<MapCredentialProviderId, { key: string; version: number }>()
  const versionCounters: Record<MapCredentialProviderId, number> = { cesium: 0, tianditu: 0, google: 0 }

  let identityScope = (options.identityScope ?? 'local-anonymous').trim() || 'local-anonymous'
  let activeSource: MapSourceId = options.initialSource ?? 'local'
  let activePayer: MapPayerId = resolveInitialPayer(activeSource)
  let activeCredentialVersion = 0
  let epoch = 1

  const activeConnections = new Map<string, () => void>()
  const listeners = new Set<(snapshot: MapPayerSnapshot) => void>()

  function resolveInitialPayer(source: MapSourceId): MapPayerId {
    if (source === 'local') return 'standard'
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

    /** Returns whether a provider is currently usable under local deployer config or a saved user key. */
    isSourceUsable(source: MapSourceId): boolean {
      if (source === 'local') return true
      return Boolean(deployerConfigured[source] || savedKeys.has(source))
    },

    /**
     * Step 1 of local BYOK: Saving a user Key stores it in memory and bumps its credential version
     * WITHOUT automatically enabling it or switching away from the current source.
     * If that same provider is already active under 'user-key', tears down the old key's connection
     * and returns to local standard until enableUserKey() is explicitly called.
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
     * Step 2 of local BYOK: Explicitly activate a previously saved user Key under a fresh epoch.
     */
    enableUserKey(provider: MapCredentialProviderId): MapPayerSnapshot {
      const saved = savedKeys.get(provider)
      if (!saved) {
        throw new Error('STARMAP_USER_KEY_NOT_SAVED')
      }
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
     * Switch active local deployment/profile scope.
     * Closes any active provider connection and increments epoch so late responses from the old scope are discarded.
     */
    setIdentityScope(nextIdentityScope: string): MapPayerSnapshot {
      const normalized = nextIdentityScope.trim() || 'local-anonymous'
      if (normalized === identityScope) return buildSnapshot()
      identityScope = normalized
      transition(activeSource, activePayer, activeCredentialVersion, true)
      return buildSnapshot()
    },

    /** Select a map source under local standard, deployer env credentials, or an explicitly enabled user key. */
    selectSource(source: MapSourceId, preferredPayer?: MapPayerId): MapPayerSnapshot {
      if (source === 'local') {
        transition('local', 'standard', 0)
        return buildSnapshot()
      }
      if (preferredPayer === 'user-key') {
        return this.enableUserKey(source)
      }
      if (preferredPayer === 'deployer') {
        if (!deployerConfigured[source]) {
          transition('local', 'standard', 0)
          return buildSnapshot()
        }
        transition(source, 'deployer', 0)
        return buildSnapshot()
      }

      // Default resolution for source switch: keep active user-key only if already active for this source;
      // otherwise prefer deployer -> local (never auto-activating an inactive saved user key).
      if (activePayer === 'user-key' && activeSource === source && savedKeys.has(source)) {
        return buildSnapshot()
      }
      if (deployerConfigured[source]) {
        transition(source, 'deployer', 0)
      } else {
        transition('local', 'standard', 0)
      }
      return buildSnapshot()
    },

    /** Register an active provider connection so it is deterministically closed on scope/source/version switch. */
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
