import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
  assertBumpCoversLockedTargets,
  expectedRuntimeAssetDigest,
  githubAssetDigest,
  verifyRuntimeAssetBytes,
} from './runtime-asset-integrity.mjs'

const bytes = Buffer.from('trusted-runtime')
const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const lock = {
  schemaVersion: 1,
  components: {
    codex: {
      version: '1.2.3',
      targets: {
        'win32-x64': {
          'codex.exe': digest,
        },
      },
    },
  },
}

test('requires exact component version, target, asset, and bytes', () => {
  const expected = expectedRuntimeAssetDigest(lock, {
    component: 'codex',
    version: '1.2.3',
    target: 'win32-x64',
    assetName: 'codex.exe',
  })
  assert.equal(expected, digest)
  assert.doesNotThrow(() =>
    verifyRuntimeAssetBytes(bytes, expected, 'codex.exe'),
  )
  assert.throws(
    () => verifyRuntimeAssetBytes(Buffer.from('changed'), expected, 'codex.exe'),
    /SHA-256 mismatch/,
  )
  assert.throws(
    () =>
      expectedRuntimeAssetDigest(lock, {
        component: 'codex',
        version: '1.2.4',
        target: 'win32-x64',
        assetName: 'codex.exe',
      }),
    /does not pin/,
  )
})

test('accepts only GitHub SHA-256 asset digests', () => {
  assert.equal(githubAssetDigest({ name: 'codex.exe', digest }), digest)
  assert.throws(
    () => githubAssetDigest({ name: 'codex.exe', digest: null }),
    /no SHA-256 digest/,
  )
})

const twoTargetLock = {
  schemaVersion: 1,
  components: {
    codex: {
      version: '1.2.3',
      targets: {
        'win32-x64': { 'codex.exe': digest },
        'darwin-arm64': { 'codex-aarch64-apple-darwin.tar.gz': digest },
      },
    },
  },
}

test('a version bump must cover every locked target, or the others lose their digests', () => {
  assert.throws(
    () =>
      assertBumpCoversLockedTargets(twoTargetLock, {
        component: 'codex',
        nextVersion: '1.3.0',
        recordedTargets: { 'win32-x64': { 'codex.exe': digest } },
      }),
    /Missing: darwin-arm64/,
  )
  assert.doesNotThrow(() =>
    assertBumpCoversLockedTargets(twoTargetLock, {
      component: 'codex',
      nextVersion: '1.3.0',
      recordedTargets: {
        'win32-x64': { 'codex.exe': digest },
        'darwin-arm64': { 'codex-aarch64-apple-darwin.tar.gz': digest },
      },
    }),
  )
})

test('bump coverage check: same version and unknown components are not bumps', () => {
  assert.doesNotThrow(() =>
    assertBumpCoversLockedTargets(twoTargetLock, {
      component: 'codex',
      nextVersion: '1.2.3',
      recordedTargets: {},
    }),
  )
  assert.doesNotThrow(() =>
    assertBumpCoversLockedTargets(twoTargetLock, {
      component: 'brand-new',
      nextVersion: '0.1.0',
      recordedTargets: {},
    }),
  )
})

test('bump coverage check: an empty recorded entry for a locked target does not count as covered', () => {
  assert.throws(
    () =>
      assertBumpCoversLockedTargets(twoTargetLock, {
        component: 'codex',
        nextVersion: '1.3.0',
        recordedTargets: { 'win32-x64': { 'codex.exe': digest }, 'darwin-arm64': undefined },
      }),
    /Missing: darwin-arm64/,
  )
})