import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMapPayerController, mapConnectionCacheKey } from './mapPayerContext.ts'

test('Saving a user Key does NOT enable it until enableUserKey is explicitly called', () => {
  const ctrl = createMapPayerController({ initialSource: 'local' })
  assert.equal(ctrl.getSnapshot().context.payer, 'standard')

  const secret = 'AIzaSy-TEST-USER-SECRET-9999'
  const summary = ctrl.saveUserKey('google', secret)
  assert.equal(summary.saved, true)
  assert.equal(summary.active, false)
  assert.equal(summary.credentialVersion, 1)

  // Still on standard local basemap; raw secret is not exposed as active
  const afterSave = ctrl.getSnapshot()
  assert.equal(afterSave.context.source, 'local')
  assert.equal(afterSave.context.payer, 'standard')
  assert.equal(ctrl.getActiveUserKey('google'), undefined)
  assert.equal(afterSave.cacheKey.includes(secret), false)

  // Explicit activation switches payer to user-key
  const afterEnable = ctrl.enableUserKey('google')
  assert.equal(afterEnable.context.source, 'google')
  assert.equal(afterEnable.context.payer, 'user-key')
  assert.equal(afterEnable.context.credentialVersion, 1)
  assert.equal(afterEnable.userKeys.google.active, true)
  assert.equal(ctrl.getActiveUserKey('google'), secret)
  assert.equal(afterEnable.cacheKey, 'google|local-anonymous|user-key|v1')
  assert.equal(afterEnable.cacheKey.includes(secret), false)
})

test('Switching account identity, credential version, or source closes old connection and discards late results', () => {
  const ctrl = createMapPayerController({
    initialSource: 'google',
    identityScope: 'acct:alice',
    platformConfigured: { google: true },
  })
  assert.equal(ctrl.getSnapshot().context.payer, 'platform')

  let disposedCount = 0
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposedCount += 1 })
  const oldRequest = ctrl.beginRequest()
  assert.equal(oldRequest.isCurrent(), true)

  // Account switch closes old paid connection and invalidates old in-flight request
  ctrl.setIdentityScope('acct:bob')
  assert.equal(disposedCount, 1)
  assert.equal(oldRequest.isCurrent(), false)
  assert.equal(oldRequest.accept({ tiles: ['stale'] }), undefined)
  assert.equal(ctrl.getSnapshot().context.payer, 'standard')
  assert.equal(ctrl.getSnapshot().context.source, 'local')

  // Activate Bob's user key, then rotate to a new key -> old key connection torn down, must explicitly re-enable
  ctrl.saveUserKey('cesium', 'eyJ-bob-v1')
  ctrl.enableUserKey('cesium')
  const v1Req = ctrl.beginRequest()
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposedCount += 1 })

  ctrl.saveUserKey('cesium', 'eyJ-bob-v2')
  assert.equal(disposedCount, 2)
  assert.equal(v1Req.isCurrent(), false)
  assert.equal(ctrl.getSnapshot().context.payer, 'standard')
  assert.equal(ctrl.getSnapshot().userKeys.cesium.credentialVersion, 2)
  assert.equal(ctrl.getSnapshot().userKeys.cesium.active, false)

  ctrl.enableUserKey('cesium')
  assert.equal(ctrl.getSnapshot().cacheKey, 'cesium|acct:bob|user-key|v2')
})

test('Platform unavailability falls back to local standard basemap without silently enabling saved user Key', () => {
  const ctrl = createMapPayerController({
    initialSource: 'google',
    identityScope: 'acct:member-1',
    platformConfigured: { google: true },
  })
  ctrl.saveUserKey('google', 'AIzaSy-SAVED-BUT-INACTIVE')
  assert.equal(ctrl.getSnapshot().context.payer, 'platform')

  let disposed = 0
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposed += 1 })

  const afterFallback = ctrl.handlePlatformUnavailable()
  assert.equal(disposed, 1)
  assert.equal(afterFallback.context.source, 'local')
  assert.equal(afterFallback.context.payer, 'standard')
  assert.equal(afterFallback.platformUnavailableNotice, true)
  // Saved user key remains saved, NOT auto-enabled!
  assert.equal(afterFallback.userKeys.google.saved, true)
  assert.equal(afterFallback.userKeys.google.active, false)
  assert.equal(ctrl.getActiveUserKey('google'), undefined)

  // User explicitly chooses to enable their own Key afterward
  const afterManualEnable = ctrl.enableUserKey('google')
  assert.equal(afterManualEnable.context.source, 'google')
  assert.equal(afterManualEnable.context.payer, 'user-key')
  assert.equal(afterManualEnable.platformUnavailableNotice, false)
})

test('mapConnectionCacheKey formats deterministic opaque identity key without secrets', () => {
  assert.equal(
    mapConnectionCacheKey({ source: 'tianditu', identityScope: 'deploy:self-host', payer: 'deployer', credentialVersion: 0 }),
    'tianditu|deploy:self-host|deployer|v0',
  )
})
