import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildMacBetaManifest,
  macBetaAssetName,
  sha256Hex,
} from './mac-beta-manifest.mjs'

const SHA = 'a'.repeat(40)
const digest = (seed) => sha256Hex(Buffer.from(seed))

function filesFor(version) {
  return [
    { name: macBetaAssetName(version, 'zip'), size: 200, sha256: digest('zip') },
    { name: macBetaAssetName(version, 'dmg'), size: 300, sha256: digest('dmg') },
  ]
}

function build(overrides = {}) {
  return buildMacBetaManifest({
    version: '4.9.51',
    releaseSha: SHA,
    signingStatus: 'adhoc',
    builtAt: '2026-12-03T00:00:00.000Z',
    files: filesFor('4.9.51'),
    ...overrides,
  })
}

test('asset names are URL-friendly and carry version, platform and arch', () => {
  assert.equal(
    macBetaAssetName('4.9.51', 'dmg'),
    'catimation-cyberpunk-master-4.9.51-mac-arm64.dmg',
  )
  assert.doesNotMatch(macBetaAssetName('4.9.51', 'zip'), /\s/)
})

test('manifest has its own channel and never advertises auto update', () => {
  const manifest = build()
  assert.equal(manifest.channel, 'mac-beta')
  assert.equal(manifest.arch, 'arm64')
  assert.equal(manifest.platform, 'darwin')
  assert.equal(manifest.autoUpdate, false)
  assert.equal(manifest.signing.status, 'adhoc')
})

test('files are emitted sorted by name regardless of input order', () => {
  const names = build().files.map((file) => file.name)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)))
  assert.equal(names.length, 2)
})

test('both dmg and zip are required, and nothing else is accepted', () => {
  const [zip, dmg] = filesFor('4.9.51')
  assert.throws(() => build({ files: [dmg] }), /exactly/)
  assert.throws(() => build({ files: [zip] }), /exactly/)
  assert.throws(
    () => build({ files: [zip, dmg, { ...dmg, name: 'extra.dmg' }] }),
    /exactly/,
  )
  assert.throws(
    () => build({ files: [zip, { ...dmg, name: 'CATIMATION Cyberpunk Master-4.9.51.dmg' }] }),
    /exactly/,
  )
})

test('a version that does not match the asset names is rejected', () => {
  assert.throws(() => build({ version: '4.9.52' }), /exactly/)
})

test('invalid version, sha, signing status, size and digest are rejected', () => {
  assert.throws(() => build({ version: 'v4.9.51' }), /Invalid Mac Beta version/)
  assert.throws(() => build({ releaseSha: 'abc123' }), /40-character/)
  assert.throws(() => build({ signingStatus: 'unsigned' }), /adhoc or signed/)
  const [zip, dmg] = filesFor('4.9.51')
  assert.throws(() => build({ files: [{ ...zip, size: 0 }, dmg] }), /invalid size/)
  assert.throws(
    () => build({ files: [zip, { ...dmg, sha256: 'XYZ' }] }),
    /invalid sha256/,
  )
})

test('the input file list is not mutated', () => {
  const files = filesFor('4.9.51')
  const before = files.map((file) => file.name)
  build({ files })
  assert.deepEqual(files.map((file) => file.name), before)
})
