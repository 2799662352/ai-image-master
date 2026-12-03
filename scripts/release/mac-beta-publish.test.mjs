import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildMacBetaManifest,
  collectMacBetaFiles,
  macBetaAssetName,
  macBetaPointerKey,
} from './mac-beta-manifest.mjs'
import {
  COS_REQUEST_TIMEOUT_MS,
  createCosStore,
  loadMacBetaRelease,
  publishMacBeta,
  publishOptionsFromEnv,
  runCommand,
  verifyPublicMacBeta,
} from './mac-beta-publish.mjs'

const SHA = 'd'.repeat(40)
const PREFIX = 'releases'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Writes what the build job's artifact contains: dmg, zip, manifest, checksums. */
function makeRelease({ version = '4.9.51', signing = 'adhoc', dmgBytes = 'dmg-bytes', zipBytes = 'zip-bytes' } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mac-publish-'))
  writeFileSync(path.join(dir, macBetaAssetName(version, 'dmg')), dmgBytes)
  writeFileSync(path.join(dir, macBetaAssetName(version, 'zip')), zipBytes)
  const manifest = buildMacBetaManifest({
    version,
    releaseSha: SHA,
    signingStatus: signing,
    builtAt: '2026-12-03T08:00:00.000Z',
    files: collectMacBetaFiles(dir, version),
  })
  writeFileSync(path.join(dir, 'mac-beta-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(
    path.join(dir, 'SHA256SUMS-mac.txt'),
    `${manifest.files.map((file) => `${file.sha256}  ${file.name}`).join('\n')}\n`,
  )
  return { dir, manifest, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** In-memory COS with forbid-overwrite semantics and an operation log. */
function fakeStore({ corrupt = false, failOn = null } = {}) {
  const objects = new Map()
  const log = []
  return {
    objects,
    log,
    async headObject(key) {
      const object = objects.get(key)
      return object ? { size: object.size, sha256: object.sha256 } : null
    },
    async getObject(key) {
      const object = objects.get(key)
      return object?.body ?? null
    },
    async putObject(input) {
      if (failOn && input.key.endsWith(failOn)) throw new Error(`simulated failure for ${input.key}`)
      if (input.forbidOverwrite && objects.has(input.key)) throw new Error(`PathConflict ${input.key}`)
      log.push({ op: 'put', ...input, body: undefined })
      objects.set(input.key, {
        size: corrupt === 'size' ? input.size + 1 : input.size,
        sha256: corrupt === 'sha' ? 'f'.repeat(64) : input.sha256,
        body: input.body ?? Buffer.from(`file:${input.filePath}`),
      })
    },
  }
}

async function publish(release, store, extra = {}) {
  return publishMacBeta({ store, prefix: PREFIX, releaseDir: release.dir, expectedSha: SHA, ...extra })
}

const keysOf = (store) => store.log.map((entry) => entry.key)

test('publishes the four immutable objects and moves the pointer LAST', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    const result = await publish(release, store)
    const keys = keysOf(store)
    assert.equal(keys.length, 5)
    assert.equal(keys.at(-1), 'releases/mac-beta/latest.json')
    assert.deepEqual(keys.slice(0, 4).sort(), [
      `releases/mac-beta/4.9.51/${macBetaAssetName('4.9.51', 'dmg')}`,
      `releases/mac-beta/4.9.51/${macBetaAssetName('4.9.51', 'zip')}`,
      'releases/mac-beta/4.9.51/SHA256SUMS-mac.txt',
      'releases/mac-beta/4.9.51/mac-beta-manifest.json',
    ].sort())
    assert.equal(result.pointerAction, 'write')
    assert.equal(result.uploaded.length, 4)
    assert.deepEqual(result.skipped, [])
  } finally {
    release.cleanup()
  }
})

test('versioned objects are immutable and the pointer is the only mutable one', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    await publish(release, store)
    for (const entry of store.log) {
      if (entry.key === macBetaPointerKey(PREFIX)) {
        assert.equal(entry.forbidOverwrite, false)
        assert.match(entry.cacheControl, /no-cache/)
        assert.equal(entry.contentType, 'application/json')
      } else {
        assert.equal(entry.forbidOverwrite, true, entry.key)
        assert.match(entry.cacheControl, /immutable/, entry.key)
      }
      assert.match(entry.sha256, /^[a-f0-9]{64}$/)
    }
    const dmg = store.log.find((entry) => entry.key.endsWith('.dmg'))
    assert.equal(dmg.contentType, 'application/x-apple-diskimage')
    assert.ok(dmg.filePath, 'installers stream from disk instead of being read into memory')
  } finally {
    release.cleanup()
  }
})

test('every key stays under <prefix>/mac-beta/ and never touches the Windows feed', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    await publishMacBeta({ store, prefix: '/releases/', releaseDir: release.dir, expectedSha: SHA })
    for (const key of keysOf(store)) {
      assert.match(key, /^releases\/mac-beta\//)
      assert.doesNotMatch(key, /latest\.yml|\/versions\/|beta\.yml|alpha\.yml/)
    }
  } finally {
    release.cleanup()
  }
})

test('re-running the same release is idempotent: nothing is rewritten', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    await publish(release, store)
    const before = store.log.length
    const again = await publish(release, store)
    assert.equal(store.log.length, before, 'no second write of any kind')
    assert.equal(again.uploaded.length, 0)
    assert.equal(again.skipped.length, 4)
    assert.equal(again.pointerAction, 'unchanged')
  } finally {
    release.cleanup()
  }
})

test('an interrupted publish (objects there, pointer missing) completes on re-run', async () => {
  const release = makeRelease()
  const store = fakeStore({ failOn: 'latest.json' })
  try {
    await assert.rejects(publish(release, store), /simulated failure/)
    assert.equal(store.objects.has(macBetaPointerKey(PREFIX)), false)
    const healthy = fakeStore()
    for (const [key, value] of store.objects) healthy.objects.set(key, value)
    const result = await publish(release, healthy)
    assert.equal(result.uploaded.length, 0)
    assert.equal(result.pointerAction, 'write')
    assert.equal(keysOf(healthy).join(), macBetaPointerKey(PREFIX))
  } finally {
    release.cleanup()
  }
})

test('an existing immutable object with different content is never overwritten', async () => {
  const first = makeRelease()
  // Same length, different bytes: a size-only comparison would let this through.
  const second = makeRelease({ dmgBytes: 'DMG-BYTES' })
  const store = fakeStore()
  try {
    await publish(first, store)
    const snapshot = new Map(store.objects)
    store.log.length = 0
    await assert.rejects(publish(second, store), /Refusing to overwrite immutable object/)
    assert.equal(store.log.length, 0, 'nothing was written')
    for (const [key, value] of snapshot) assert.equal(store.objects.get(key), value, key)
  } finally {
    first.cleanup()
    second.cleanup()
  }
})

test('a pointer-ready check happens before any write: refusal leaves COS untouched', async () => {
  const release = makeRelease({ version: '4.9.51' })
  const newer = makeRelease({ version: '4.9.52' })
  const store = fakeStore()
  try {
    await publish(newer, store)
    store.log.length = 0
    await assert.rejects(publish(release, store), /Refusing to move .* back from 4\.9\.52 to 4\.9\.51/)
    assert.equal(store.log.length, 0)
  } finally {
    release.cleanup()
    newer.cleanup()
  }
})

test('the pointer can be moved back only when explicitly allowed', async () => {
  const older = makeRelease({ version: '4.9.51' })
  const newer = makeRelease({ version: '4.9.52' })
  const store = fakeStore()
  try {
    await publish(newer, store)
    const result = await publish(older, store, { allowDowngrade: true })
    assert.equal(result.pointerAction, 'write')
    const pointer = JSON.parse(store.objects.get(macBetaPointerKey(PREFIX)).body.toString('utf8'))
    assert.equal(pointer.version, '4.9.51')
  } finally {
    older.cleanup()
    newer.cleanup()
  }
})

test('a newer version moves the pointer forward and keeps the old version objects', async () => {
  const older = makeRelease({ version: '4.9.51' })
  const newer = makeRelease({ version: '4.9.52' })
  const store = fakeStore()
  try {
    await publish(older, store)
    await publish(newer, store)
    const pointer = JSON.parse(store.objects.get(macBetaPointerKey(PREFIX)).body.toString('utf8'))
    assert.equal(pointer.version, '4.9.52')
    assert.ok(store.objects.has(`releases/mac-beta/4.9.51/${macBetaAssetName('4.9.51', 'dmg')}`))
  } finally {
    older.cleanup()
    newer.cleanup()
  }
})

test('a failed installer upload never moves the pointer', async () => {
  const release = makeRelease()
  const store = fakeStore({ failOn: '.dmg' })
  try {
    await assert.rejects(publish(release, store), /simulated failure/)
    assert.equal(store.objects.has(macBetaPointerKey(PREFIX)), false)
    assert.ok(!keysOf(store).includes(macBetaPointerKey(PREFIX)))
  } finally {
    release.cleanup()
  }
})

test('an upload that does not verify (wrong size OR wrong digest) stops before the pointer', async () => {
  for (const corrupt of ['size', 'sha']) {
    const release = makeRelease()
    const store = fakeStore({ corrupt })
    try {
      await assert.rejects(publish(release, store), /did not verify after upload/, corrupt)
      assert.equal(store.objects.has(macBetaPointerKey(PREFIX)), false, corrupt)
    } finally {
      release.cleanup()
    }
  }
})

test('each object is stored with the content type clients expect', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    await publish(release, store)
    const typeOf = (suffix) => store.log.find((entry) => entry.key.endsWith(suffix)).contentType
    assert.equal(typeOf('.dmg'), 'application/x-apple-diskimage')
    assert.equal(typeOf('.zip'), 'application/zip')
    assert.equal(typeOf('mac-beta-manifest.json'), 'application/json')
    assert.equal(typeOf('SHA256SUMS-mac.txt'), 'text/plain; charset=utf-8')
  } finally {
    release.cleanup()
  }
})

test('a tampered artifact is rejected before anything is written', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    writeFileSync(path.join(release.dir, macBetaAssetName('4.9.51', 'dmg')), 'dmg-bytes!')
    await assert.rejects(publish(release, store), /bytes on disk but the manifest says/)
    writeFileSync(path.join(release.dir, macBetaAssetName('4.9.51', 'dmg')), 'DMG-BYTES')
    await assert.rejects(publish(release, store), /SHA-256 on disk does not match/)
    assert.equal(store.log.length, 0)
  } finally {
    release.cleanup()
  }
})

test('a checksum file that disagrees with the manifest is rejected', async () => {
  const release = makeRelease()
  try {
    writeFileSync(path.join(release.dir, 'SHA256SUMS-mac.txt'), `${'0'.repeat(64)}  x.dmg\n`)
    await assert.rejects(loadMacBetaRelease({ releaseDir: release.dir }), /SHA256SUMS-mac\.txt does not match/)
  } finally {
    release.cleanup()
  }
})

test('a manifest built from a different commit than the one being published is rejected', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    await assert.rejects(publish(release, store, { expectedSha: 'e'.repeat(40) }), /does not match the commit being published/)
    assert.equal(store.log.length, 0)
  } finally {
    release.cleanup()
  }
})

test('dry run reads COS but writes nothing', async () => {
  const release = makeRelease()
  const store = fakeStore()
  try {
    const result = await publish(release, store, { dryRun: true })
    assert.equal(store.log.length, 0)
    assert.equal(store.objects.size, 0)
    assert.equal(result.uploaded.length, 4)
    assert.match(result.pointerAction, /^dry-run/)
  } finally {
    release.cleanup()
  }
})

test('createCosStore needs real credentials and refuses keys outside mac-beta/', async () => {
  assert.throws(() => createCosStore({ bucket: 'b', region: 'r', prefix: 'releases' }), /required/)
  const store = createCosStore({ secretId: 'id', secretKey: 'key', bucket: 'b', region: 'ap-guangzhou', prefix: '/releases/' })
  for (const key of ['releases/latest.yml', 'releases/versions/4.9.51/x.exe', 'releases/mac-beta-evil/x', 'other/mac-beta/x']) {
    await assert.rejects(store.headObject(key), /outside releases\/mac-beta\//, key)
    await assert.rejects(store.getObject(key), /outside releases\/mac-beta\//, key)
    await assert.rejects(store.putObject({ key }), /outside releases\/mac-beta\//, key)
  }
})

test('createCosStore sets an explicit request timeout (the SDK default is none, which hung the first publish)', () => {
  const seen = []
  const base = { secretId: 'id', secretKey: 'key', bucket: 'b', region: 'ap-guangzhou', prefix: 'releases' }
  createCosStore({ ...base, createClient: (options) => (seen.push(options), {}) })
  createCosStore({ ...base, timeoutMs: 5000, createClient: (options) => (seen.push(options), {}) })
  assert.ok(COS_REQUEST_TIMEOUT_MS > 0 && COS_REQUEST_TIMEOUT_MS <= 300_000)
  assert.equal(seen[0].Timeout, COS_REQUEST_TIMEOUT_MS)
  assert.equal(seen[0].SecretId, 'id')
  assert.equal(seen[0].SecretKey, 'key')
  assert.equal(seen[1].Timeout, 5000)
})

test('createCosStore maps SDK answers: 404 is "absent", other errors surface, uploads use the right call', async () => {
  const calls = []
  const notFound = Object.assign(new Error('nope'), { statusCode: 404 })
  const boom = Object.assign(new Error('boom'), { statusCode: 500, code: 'InternalError' })
  const client = {
    async headObject(p) {
      calls.push(['head', p])
      if (p.Key.endsWith('missing')) throw notFound
      if (p.Key.endsWith('broken')) throw boom
      return { headers: { 'Content-Length': '12', 'X-Cos-Meta-Sha256': 'ab' } }
    },
    async getObject(p) {
      calls.push(['get', p])
      if (p.Key.endsWith('missing')) throw notFound
      if (p.Key.endsWith('broken')) throw boom
      return { Body: Buffer.from('hello') }
    },
    async putObject(p) {
      calls.push(['put', p])
    },
    async sliceUploadFile(p) {
      calls.push(['slice', p])
    },
  }
  const store = createCosStore({
    secretId: 'id',
    secretKey: 'key',
    bucket: 'bucket-1',
    region: 'ap-guangzhou',
    prefix: 'releases',
    createClient: () => client,
  })
  const dir = 'releases/mac-beta/4.9.51/'

  assert.deepEqual(await store.headObject(`${dir}present`), { size: 12, sha256: 'ab' })
  assert.equal(await store.headObject(`${dir}missing`), null)
  assert.equal(await store.getObject(`${dir}missing`), null)
  assert.equal((await store.getObject(`${dir}present`)).toString(), 'hello')
  await assert.rejects(store.headObject(`${dir}broken`), /boom|InternalError|500/)
  await assert.rejects(store.getObject(`${dir}broken`), /boom|InternalError|500/)
  assert.equal(calls[0][1].Bucket, 'bucket-1')
  assert.equal(calls[0][1].Region, 'ap-guangzhou')

  calls.length = 0
  await store.putObject({
    key: `${dir}big.dmg`,
    filePath: '/tmp/big.dmg',
    size: 5,
    sha256: 'cd',
    contentType: 'application/x-apple-diskimage',
    cacheControl: 'public, immutable',
    forbidOverwrite: true,
  })
  await store.putObject({
    key: 'releases/mac-beta/latest.json',
    body: Buffer.from('{}'),
    size: 2,
    sha256: 'ef',
    contentType: 'application/json',
    cacheControl: 'no-cache',
    forbidOverwrite: false,
  })
  assert.deepEqual(calls.map(([kind]) => kind), ['slice', 'put'])
  const [, slice] = calls[0]
  assert.equal(slice.FilePath, '/tmp/big.dmg')
  assert.equal(slice.SliceSize, 5 * 1024 * 1024)
  assert.deepEqual(slice.Headers, { 'x-cos-forbid-overwrite': 'true' })
  assert.equal(slice['x-cos-meta-sha256'], 'cd')
  assert.equal(slice.ContentType, 'application/x-apple-diskimage')
  assert.equal(slice.CacheControl, 'public, immutable')
  const [, put] = calls[1]
  assert.equal(put.Body.toString(), '{}')
  assert.equal(put.ContentLength, 2)
  assert.equal(put.Headers, undefined, 'the pointer is the one object that may be overwritten')
  assert.equal(put['x-cos-meta-sha256'], 'ef')
})

/** Same as fakeStore but every call answers only after `delayMs`. */
function slowStore(delayMs, inner = fakeStore()) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, delayMs))
  return {
    objects: inner.objects,
    log: inner.log,
    async headObject(key) {
      await pause()
      return inner.headObject(key)
    },
    async getObject(key) {
      await pause()
      return inner.getObject(key)
    },
    async putObject(input) {
      await pause()
      return inner.putObject(input)
    },
  }
}

test('a COS call that stalls is reported while it waits, so the job log is never silent', async () => {
  const release = makeRelease()
  const lines = []
  try {
    await publish(release, slowStore(60), { heartbeatMs: 10, log: (message) => lines.push(message) })
    const waiting = lines.filter((line) => /^still waiting for /.test(line))
    assert.ok(waiting.some((line) => line.includes('releases/mac-beta/latest.json (read)')), waiting.join('\n'))
    assert.ok(waiting.some((line) => /\(check\)/.test(line)))
    assert.ok(waiting.some((line) => /\.dmg \(upload\)/.test(line)))
    assert.ok(waiting.some((line) => /\(verify\)/.test(line)))
    assert.ok(waiting.some((line) => line.includes('releases/mac-beta/latest.json (write)')))
  } finally {
    release.cleanup()
  }
})

test('a normal run logs each phase in order and never prints a heartbeat', async () => {
  const release = makeRelease()
  const lines = []
  try {
    await publish(release, fakeStore(), { log: (message) => lines.push(message) })
    assert.deepEqual(lines.filter((line) => /still waiting/.test(line)), [])
    const at = (pattern) => lines.findIndex((line) => pattern.test(line))
    const order = [
      /^verifying the release files on disk$/,
      /^release files verified: version 4\.9\.51, 4 objects$/,
      /^reading releases\/mac-beta\/latest\.json$/,
      /^uploading .*\.dmg \(/,
      /^uploaded .*\.dmg in [0-9.]+ s$/,
      /^moving pointer /,
    ].map(at)
    assert.ok(order.every((index) => index >= 0), `missing phase log: ${JSON.stringify(order)}\n${lines.join('\n')}`)
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'phase logs must appear in execution order')
  } finally {
    release.cleanup()
  }
})

test('the heartbeat stops once a call settles, including when it fails', async () => {
  const release = makeRelease()
  const lines = []
  const failing = slowStore(25, fakeStore({ failOn: '.dmg' }))
  try {
    await assert.rejects(
      publish(release, failing, { heartbeatMs: 5, log: (message) => lines.push(message) }),
      /simulated failure/,
    )
    const settled = lines.length
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(lines.length, settled, 'no timer may keep logging after the publish has failed')
  } finally {
    release.cleanup()
  }
})

// -------------------------------------------------------------- public check

function publicFetch(manifest, overrides = {}) {
  const base = 'https://bucket.cos.ap-guangzhou.myqcloud.com/releases'
  const routes = new Map([
    [`${base}/mac-beta/latest.json`, { status: 200, body: JSON.stringify(manifest) }],
    ...manifest.files.map((file) => [
      `${base}/mac-beta/${manifest.version}/${file.name}`,
      { status: 200, length: file.size },
    ]),
  ])
  for (const [url, value] of Object.entries(overrides)) routes.set(`${base}/${url}`, value)
  return {
    base,
    fetchImplementation: async (url, options = {}) => {
      const route = routes.get(url) ?? { status: 404 }
      return {
        ok: route.status >= 200 && route.status < 300,
        status: route.status,
        text: async () => route.body ?? '',
        headers: { get: (name) => (name.toLowerCase() === 'content-length' && route.length !== undefined ? String(route.length) : null) },
        method: options.method,
      }
    },
  }
}

test('public verification passes when pointer and both files are served correctly', async () => {
  const { manifest, cleanup } = makeRelease()
  try {
    const { base, fetchImplementation } = publicFetch(manifest)
    const result = await verifyPublicMacBeta({ baseUrl: `${base}/`, manifest, fetchImplementation })
    assert.equal(result.files.length, 2)
  } finally {
    cleanup()
  }
})

test('public verification fails on a missing pointer, a stale pointer and a wrong file size', async () => {
  const { manifest, cleanup } = makeRelease()
  const stale = makeRelease({ version: '4.9.50' })
  try {
    let setup = publicFetch(manifest, { 'mac-beta/latest.json': { status: 404 } })
    await assert.rejects(verifyPublicMacBeta({ baseUrl: setup.base, manifest, fetchImplementation: setup.fetchImplementation }), /HTTP 404/)

    setup = publicFetch(manifest, { 'mac-beta/latest.json': { status: 200, body: JSON.stringify(stale.manifest) } })
    await assert.rejects(verifyPublicMacBeta({ baseUrl: setup.base, manifest, fetchImplementation: setup.fetchImplementation }), /does not serve the manifest/)

    const dmg = macBetaAssetName('4.9.51', 'dmg')
    setup = publicFetch(manifest, { [`mac-beta/4.9.51/${dmg}`]: { status: 200, length: 1 } })
    await assert.rejects(verifyPublicMacBeta({ baseUrl: setup.base, manifest, fetchImplementation: setup.fetchImplementation }), /serves 1 bytes/)

    setup = publicFetch(manifest, { [`mac-beta/4.9.51/${dmg}`]: { status: 403 } })
    await assert.rejects(verifyPublicMacBeta({ baseUrl: setup.base, manifest, fetchImplementation: setup.fetchImplementation }), /HTTP 403/)
  } finally {
    cleanup()
    stale.cleanup()
  }
})

// ------------------------------------------------------------------- the CLI

function runCli(args, env) {
  return spawnSync(process.execPath, [fileURLToPath(new URL('./mac-beta-publish.mjs', import.meta.url)), ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  })
}

test('safety switches are off by default and only the literal "1" enables them', () => {
  assert.deepEqual(publishOptionsFromEnv({}), { expectedSha: undefined, allowDowngrade: false, dryRun: false })
  assert.deepEqual(publishOptionsFromEnv({ RELEASE_SHA: SHA }).expectedSha, SHA)
  assert.equal(publishOptionsFromEnv({ RELEASE_SHA: '' }).expectedSha, undefined)
  assert.equal(publishOptionsFromEnv({ MAC_BETA_ALLOW_DOWNGRADE: '1' }).allowDowngrade, true)
  assert.equal(publishOptionsFromEnv({ MAC_BETA_DRY_RUN: '1' }).dryRun, true)
  for (const value of ['0', 'true', 'yes', '', ' 1']) {
    assert.equal(publishOptionsFromEnv({ MAC_BETA_ALLOW_DOWNGRADE: value }).allowDowngrade, false, value)
    assert.equal(publishOptionsFromEnv({ MAC_BETA_DRY_RUN: value }).dryRun, false, value)
  }
})

function cliEnv(release, extra = {}) {
  return {
    RELEASE_DIR: release.dir,
    COS_PREFIX: PREFIX,
    COS_BUCKET: 'bucket',
    COS_REGION: 'ap-guangzhou',
    COS_SECRET_ID: 'id',
    COS_SECRET_KEY: 'key',
    RELEASE_SHA: SHA,
    ...extra,
  }
}

test('runCommand upload wires the environment into the real publish path', async () => {
  const release = makeRelease()
  const newer = makeRelease({ version: '4.9.52' })
  const store = fakeStore()
  let storeOptions = null
  const createStore = (options) => {
    storeOptions = options
    return store
  }
  try {
    const dry = await runCommand({ command: 'upload', env: cliEnv(release, { MAC_BETA_DRY_RUN: '1' }), createStore })
    assert.deepEqual(storeOptions, { secretId: 'id', secretKey: 'key', bucket: 'bucket', region: 'ap-guangzhou', prefix: PREFIX })
    assert.equal(store.log.length, 0, 'MAC_BETA_DRY_RUN=1 must not write')
    assert.match(dry.pointerAction, /^dry-run/)

    const real = await runCommand({ command: 'upload', env: cliEnv(release), createStore })
    assert.equal(real.ok, true)
    assert.equal(store.log.length, 5)

    await assert.rejects(
      runCommand({ command: 'upload', env: cliEnv(release, { RELEASE_SHA: 'e'.repeat(40) }), createStore }),
      /does not match the commit being published/,
    )

    await runCommand({ command: 'upload', env: cliEnv(newer), createStore })
    await assert.rejects(
      runCommand({ command: 'upload', env: cliEnv(release), createStore }),
      /Refusing to move/,
      'without the switch an older version never replaces a newer pointer',
    )
    const forced = await runCommand({ command: 'upload', env: cliEnv(release, { MAC_BETA_ALLOW_DOWNGRADE: '1' }), createStore })
    assert.equal(forced.pointerAction, 'write')
  } finally {
    release.cleanup()
    newer.cleanup()
  }
})

test('runCommand verify checks the public endpoint for the pinned commit', async () => {
  const release = makeRelease()
  try {
    const { fetchImplementation } = publicFetch(release.manifest)
    const ok = await runCommand({ command: 'verify', env: cliEnv(release), fetchImplementation })
    assert.equal(ok.ok, true)
    assert.equal(ok.version, '4.9.51')
    await assert.rejects(
      runCommand({ command: 'verify', env: cliEnv(release, { RELEASE_SHA: 'e'.repeat(40) }), fetchImplementation }),
      /does not match the commit being published/,
    )
    await assert.rejects(
      runCommand({ command: 'verify', env: cliEnv(release), fetchImplementation: async () => ({ ok: false, status: 404 }) }),
      /HTTP 404/,
    )
  } finally {
    release.cleanup()
  }
})

test('the CLI refuses to run without its inputs and rejects unknown commands (no network involved)', () => {
  const missing = runCli(['upload'], {})
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Missing required environment variable RELEASE_DIR/)

  const base = { RELEASE_DIR: os.tmpdir(), COS_PREFIX: PREFIX, COS_BUCKET: 'bucket-1', COS_REGION: 'ap-guangzhou' }
  const noKeys = runCli(['upload'], base)
  assert.equal(noKeys.status, 1)
  assert.match(noKeys.stderr, /Missing required environment variable COS_SECRET_ID/)

  const unknown = runCli(['promote'], base)
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /Unknown command: promote/)
})

test('sha256 helper agrees with the manifest digests the page shows', () => {
  const { manifest, cleanup } = makeRelease()
  try {
    const dmg = manifest.files.find((file) => file.name.endsWith('.dmg'))
    assert.equal(dmg.sha256, sha256('dmg-bytes'))
  } finally {
    cleanup()
  }
})
