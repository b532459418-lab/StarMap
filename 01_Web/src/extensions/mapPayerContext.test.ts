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

  // Explicit activation switches source to user-key
  const afterEnable = ctrl.enableUserKey('google')
  assert.equal(afterEnable.context.source, 'google')
  assert.equal(afterEnable.context.payer, 'user-key')
  assert.equal(afterEnable.context.credentialVersion, 1)
  assert.equal(afterEnable.userKeys.google.active, true)
  assert.equal(ctrl.getActiveUserKey('google'), secret)
  assert.equal(afterEnable.cacheKey, 'google|local-anonymous|user-key|v1')
  assert.equal(afterEnable.cacheKey.includes(secret), false)
})

test('Rotating a key or switching scope closes old connection and discards late results', () => {
  const ctrl = createMapPayerController({
    initialSource: 'google',
    identityScope: 'local:profile-a',
    deployerConfigured: { google: true },
  })
  assert.equal(ctrl.getSnapshot().context.payer, 'deployer')

  let disposedCount = 0
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposedCount += 1 })
  const oldRequest = ctrl.beginRequest()
  assert.equal(oldRequest.isCurrent(), true)

  // Scope switch closes old connection and invalidates old in-flight request
  ctrl.setIdentityScope('local:profile-b')
  assert.equal(disposedCount, 1)
  assert.equal(oldRequest.isCurrent(), false)
  assert.equal(oldRequest.accept({ tiles: ['stale'] }), undefined)
  assert.equal(ctrl.getSnapshot().cacheKey, 'google|local:profile-b|deployer|v0')

  // Activate user key, then rotate to a new key -> old key connection torn down, must explicitly re-enable
  ctrl.saveUserKey('cesium', 'eyJ-local-v1')
  ctrl.enableUserKey('cesium')
  const v1Req = ctrl.beginRequest()
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposedCount += 1 })

  ctrl.saveUserKey('cesium', 'eyJ-local-v2')
  assert.equal(disposedCount, 2)
  assert.equal(v1Req.isCurrent(), false)
  assert.equal(ctrl.getSnapshot().context.payer, 'standard')
  assert.equal(ctrl.getSnapshot().userKeys.cesium.credentialVersion, 2)
  assert.equal(ctrl.getSnapshot().userKeys.cesium.active, false)

  ctrl.enableUserKey('cesium')
  assert.equal(ctrl.getSnapshot().cacheKey, 'cesium|local:profile-b|user-key|v2')
})

test('Clearing active user Key returns safely to standard local basemap without auto-enabling other saved keys', () => {
  const ctrl = createMapPayerController({ initialSource: 'local' })
  ctrl.saveUserKey('google', 'AIzaSy-GOOGLE-SAVED')
  ctrl.saveUserKey('cesium', 'eyJ-CESIUM-SAVED')
  ctrl.enableUserKey('google')
  assert.equal(ctrl.getSnapshot().context.source, 'google')

  let disposed = 0
  ctrl.registerActiveConnection(ctrl.getSnapshot().cacheKey, () => { disposed += 1 })

  const afterClear = ctrl.clearUserKey('google')
  assert.equal(disposed, 1)
  assert.equal(afterClear.context.source, 'local')
  assert.equal(afterClear.context.payer, 'standard')
  assert.equal(afterClear.userKeys.google.saved, false)
  // Saved cesium key remains saved, NOT auto-enabled
  assert.equal(afterClear.userKeys.cesium.saved, true)
  assert.equal(afterClear.userKeys.cesium.active, false)
  assert.equal(ctrl.getActiveUserKey('cesium'), undefined)
})

test('mapConnectionCacheKey formats deterministic opaque identity key without secrets', () => {
  assert.equal(
    mapConnectionCacheKey({ source: 'tianditu', identityScope: 'deploy:self-host', payer: 'deployer', credentialVersion: 0 }),
    'tianditu|deploy:self-host|deployer|v0',
  )
})
