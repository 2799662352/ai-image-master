#!/usr/bin/env node
// Publishes the experimental macOS (Apple Silicon) Beta to COS.
//
// Layout, all strictly under `<COS_PREFIX>/mac-beta/` (a sibling of — never
// inside — the Windows `versions/` tree and `latest.yml`, which this script
// can neither read nor write):
//
//   mac-beta/<version>/<dmg|zip|mac-beta-manifest.json|SHA256SUMS-mac.txt>
//                                     immutable: written with forbid-overwrite
//   mac-beta/latest.json              the pointer the download page reads; the
//                                     ONLY mutable object, written LAST
//
// Usage: RELEASE_DIR=<dir> RELEASE_SHA=<40-hex> COS_SECRET_ID=… COS_SECRET_KEY=… \
//        COS_BUCKET=… COS_REGION=… COS_PREFIX=… \
//        node scripts/release/mac-beta-publish.mjs [upload|verify]
//        (MAC_BETA_DRY_RUN=1 prints the plan and writes nothing)

import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import COS from 'cos-nodejs-sdk-v5'
import semver from 'semver'

import { describeCosError } from './cos-client.mjs'
import {
  macBetaObjectKey,
  macBetaPointerKey,
  validateMacBetaManifest,
} from './mac-beta-manifest.mjs'
import { expectedCosUpdateUrl } from './update-url-contract.mjs'

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const POINTER_CACHE_CONTROL = 'no-cache, max-age=0'
const MANIFEST_FILE = 'mac-beta-manifest.json'
const SUMS_FILE = 'SHA256SUMS-mac.txt'

// The COS SDK's default is Timeout: 0 = no timeout at all, so one request that
// is never answered hangs the job silently (the first publish sat 16 minutes
// without a single log line while the relay-to-COS path stalled). With a
// timeout the SDK's own retries (ChunkRetryTimes) get a chance to recover.
export const COS_REQUEST_TIMEOUT_MS = 120_000
const HEARTBEAT_MS = 30_000

function sha256OfBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function sha256OfFile(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

/** Logs "still waiting" while `promise` is pending, so a stalled call is visible. */
async function withHeartbeat(label, promise, { log, intervalMs }) {
  const started = Date.now()
  const timer = setInterval(() => {
    log(`still waiting for ${label} (${Math.round((Date.now() - started) / 1000)} s)`)
  }, intervalMs)
  try {
    return await promise
  } finally {
    clearInterval(timer)
  }
}

/**
 * Reads the release directory and proves it is internally consistent: the
 * manifest is valid, the two installers on disk have exactly the size and
 * SHA-256 the manifest declares, and the checksum file lists the same digests.
 * Nothing is written to COS until this passes.
 */
export async function loadMacBetaRelease({ releaseDir, expectedSha }) {
  const manifestPath = path.join(releaseDir, MANIFEST_FILE)
  const manifestBytes = readFileSync(manifestPath)
  const manifest = validateMacBetaManifest(JSON.parse(manifestBytes.toString('utf8')))

  if (expectedSha && manifest.releaseSha !== expectedSha) {
    throw new Error(
      `manifest releaseSha ${manifest.releaseSha} does not match the commit being published ${expectedSha}`,
    )
  }

  const installers = []
  for (const file of manifest.files) {
    const filePath = path.join(releaseDir, file.name)
    const size = statSync(filePath).size
    if (size !== file.size) {
      throw new Error(`${file.name} is ${size} bytes on disk but the manifest says ${file.size}`)
    }
    const digest = await sha256OfFile(filePath)
    if (digest !== file.sha256) {
      throw new Error(`${file.name} SHA-256 on disk does not match the manifest`)
    }
    installers.push({ name: file.name, filePath, size, sha256: digest })
  }

  const sumsBytes = readFileSync(path.join(releaseDir, SUMS_FILE))
  const expectedSums = manifest.files.map((file) => `${file.sha256}  ${file.name}`).join('\n') + '\n'
  if (sumsBytes.toString('utf8') !== expectedSums) {
    throw new Error(`${SUMS_FILE} does not match the manifest`)
  }

  const contentTypes = {
    dmg: 'application/x-apple-diskimage',
    zip: 'application/zip',
  }
  return {
    manifest,
    manifestBytes,
    objects: [
      ...installers.map((file) => ({
        ...file,
        contentType: contentTypes[file.name.split('.').pop()],
      })),
      {
        name: MANIFEST_FILE,
        body: manifestBytes,
        size: manifestBytes.length,
        sha256: sha256OfBytes(manifestBytes),
        contentType: 'application/json',
      },
      {
        name: SUMS_FILE,
        body: sumsBytes,
        size: sumsBytes.length,
        sha256: sha256OfBytes(sumsBytes),
        contentType: 'text/plain; charset=utf-8',
      },
    ],
  }
}

/**
 * `store` is the narrow COS surface this script needs (a real one is built by
 * `createCosStore`; tests pass an in-memory fake):
 *   headObject(key)  -> { size, sha256 } | null
 *   getObject(key)   -> Buffer | null
 *   putObject({ key, body?, filePath?, size, sha256, contentType, cacheControl, forbidOverwrite })
 */
export async function publishMacBeta({
  store,
  prefix,
  releaseDir,
  expectedSha,
  allowDowngrade = false,
  dryRun = false,
  heartbeatMs = HEARTBEAT_MS,
  log = () => {},
}) {
  const waiting = (label, promise) => withHeartbeat(label, promise, { log, intervalMs: heartbeatMs })
  log('verifying the release files on disk')
  const release = await loadMacBetaRelease({ releaseDir, expectedSha })
  const { manifest, manifestBytes, objects } = release
  log(`release files verified: version ${manifest.version}, ${objects.length} objects`)
  const plan = objects.map((object) => ({
    key: macBetaObjectKey(prefix, manifest.version, object.name),
    object,
  }))
  const pointerKey = macBetaPointerKey(prefix)

  // Decide up-front whether the pointer may move, so a refusal leaves COS untouched.
  log(`reading ${pointerKey}`)
  const currentBytes = await waiting(`${pointerKey} (read)`, store.getObject(pointerKey))
  let pointerAction = 'write'
  if (currentBytes) {
    const current = validateMacBetaManifest(JSON.parse(currentBytes.toString('utf8')))
    if (current.version === manifest.version) {
      pointerAction = sha256OfBytes(currentBytes) === sha256OfBytes(manifestBytes) ? 'unchanged' : 'write'
    } else if (semver.gt(current.version, manifest.version) && !allowDowngrade) {
      throw new Error(
        `Refusing to move ${pointerKey} back from ${current.version} to ${manifest.version} (set MAC_BETA_ALLOW_DOWNGRADE=1 to force)`,
      )
    }
  }

  const uploaded = []
  const skipped = []
  for (const { key, object } of plan) {
    const existing = await waiting(`${key} (check)`, store.headObject(key))
    if (existing) {
      if (existing.size === object.size && existing.sha256 === object.sha256) {
        skipped.push(key)
        log(`already present, identical: ${key}`)
        continue
      }
      throw new Error(
        `Refusing to overwrite immutable object ${key}: it exists with different content (publish a new version instead)`,
      )
    }
    if (dryRun) {
      uploaded.push(key)
      continue
    }
    log(`uploading ${key} (${object.size} B)`)
    const uploadStarted = Date.now()
    await waiting(
      `${key} (upload)`,
      store.putObject({
        key,
        ...(object.filePath ? { filePath: object.filePath } : { body: object.body }),
        size: object.size,
        sha256: object.sha256,
        contentType: object.contentType,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
        forbidOverwrite: true,
      }),
    )
    log(`uploaded ${key} in ${((Date.now() - uploadStarted) / 1000).toFixed(1)} s`)
    const stored = await waiting(`${key} (verify)`, store.headObject(key))
    if (!stored || stored.size !== object.size || stored.sha256 !== object.sha256) {
      throw new Error(`${key} did not verify after upload (size/sha256 mismatch); pointer left untouched`)
    }
    uploaded.push(key)
  }

  if (!dryRun && pointerAction === 'write') {
    log(`moving pointer ${pointerKey} -> ${manifest.version}`)
    await waiting(
      `${pointerKey} (write)`,
      store.putObject({
        key: pointerKey,
        body: manifestBytes,
        size: manifestBytes.length,
        sha256: sha256OfBytes(manifestBytes),
        contentType: 'application/json',
        cacheControl: POINTER_CACHE_CONTROL,
        forbidOverwrite: false,
      }),
    )
  }

  return {
    version: manifest.version,
    signing: manifest.signing.status,
    pointerKey,
    pointerAction: dryRun ? `dry-run (${pointerAction})` : pointerAction,
    uploaded,
    skipped,
  }
}

/** Re-reads what the public endpoint serves, the way the download page does. */
export async function verifyPublicMacBeta({ baseUrl, manifest, fetchImplementation = fetch }) {
  const root = baseUrl.replace(/\/+$/, '')
  const pointerUrl = `${root}/mac-beta/latest.json`
  const pointerResponse = await fetchImplementation(pointerUrl, { cache: 'no-store' })
  if (!pointerResponse.ok) {
    throw new Error(`GET ${pointerUrl} failed with HTTP ${pointerResponse.status}`)
  }
  const served = validateMacBetaManifest(JSON.parse(await pointerResponse.text()))
  if (JSON.stringify(served) !== JSON.stringify(manifest)) {
    throw new Error(`${pointerUrl} does not serve the manifest that was just published`)
  }
  for (const file of manifest.files) {
    const url = `${root}/mac-beta/${manifest.version}/${file.name}`
    const response = await fetchImplementation(url, { method: 'HEAD', cache: 'no-store' })
    if (!response.ok) throw new Error(`HEAD ${url} failed with HTTP ${response.status}`)
    const length = Number(response.headers?.get?.('content-length'))
    if (length !== file.size) {
      throw new Error(`${url} serves ${length} bytes, expected ${file.size}`)
    }
  }
  return { pointerUrl, files: manifest.files.map((file) => file.name) }
}

function header(headers, name) {
  const expected = name.toLowerCase()
  const entry = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === expected)
  return entry?.[1] ?? null
}

function isNotFound(error) {
  return error?.statusCode === 404 || error?.code === 'NoSuchKey' || error?.code === 'NotFound'
}

export function createCosStore({
  secretId,
  secretKey,
  bucket,
  region,
  prefix,
  timeoutMs = COS_REQUEST_TIMEOUT_MS,
  createClient = (options) => new COS(options),
}) {
  if (!secretId || !secretKey || !bucket || !region || !prefix) {
    throw new Error('COS credentials, bucket, region, and prefix are required')
  }
  const cos = createClient({ SecretId: secretId, SecretKey: secretKey, Timeout: timeoutMs })
  const root = `${prefix.replace(/^\/+|\/+$/g, '')}/mac-beta/`
  const params = (key) => ({ Bucket: bucket, Region: region, Key: key })
  const assertScoped = (key) => {
    // The whole point of this adapter: it cannot touch anything outside mac-beta/.
    if (!key.startsWith(root)) throw new Error(`Refusing COS operation outside ${root}: ${key}`)
  }

  return {
    async headObject(key) {
      assertScoped(key)
      try {
        const result = await cos.headObject(params(key))
        const length = header(result.headers, 'content-length')
        return {
          size: length === null ? null : Number(length),
          sha256: header(result.headers, 'x-cos-meta-sha256'),
        }
      } catch (error) {
        if (isNotFound(error)) return null
        throw new Error(describeCosError(error))
      }
    },
    async getObject(key) {
      assertScoped(key)
      try {
        const result = await cos.getObject(params(key))
        return Buffer.isBuffer(result.Body) ? result.Body : Buffer.from(result.Body)
      } catch (error) {
        if (isNotFound(error)) return null
        throw new Error(describeCosError(error))
      }
    },
    async putObject(input) {
      assertScoped(input.key)
      const common = {
        ...params(input.key),
        CacheControl: input.cacheControl,
        ContentType: input.contentType,
        ...(input.forbidOverwrite ? { Headers: { 'x-cos-forbid-overwrite': 'true' } } : {}),
        'x-cos-meta-sha256': input.sha256,
      }
      try {
        if (input.filePath) {
          await cos.sliceUploadFile({ ...common, FilePath: input.filePath, SliceSize: 5 * 1024 * 1024 })
        } else {
          await cos.putObject({ ...common, Body: input.body, ContentLength: input.size })
        }
      } catch (error) {
        throw new Error(describeCosError(error))
      }
    },
  }
}

function requiredEnvironment(env, name) {
  const value = env[name]
  if (!value) throw new Error(`Missing required environment variable ${name}`)
  return value
}

/** Safety switches come from the environment; only the literal "1" turns one on. */
export function publishOptionsFromEnv(env) {
  return {
    expectedSha: env.RELEASE_SHA || undefined,
    allowDowngrade: env.MAC_BETA_ALLOW_DOWNGRADE === '1',
    dryRun: env.MAC_BETA_DRY_RUN === '1',
  }
}

/**
 * The whole CLI behind an injectable COS store factory and public-fetch, so the
 * real command path (env parsing -> options -> publish/verify) is testable
 * without a network. Returns the result object the CLI prints.
 */
export async function runCommand({
  command = 'upload',
  env,
  createStore = createCosStore,
  fetchImplementation = fetch,
  log = () => {},
}) {
  const releaseDir = path.resolve(requiredEnvironment(env, 'RELEASE_DIR'))
  const prefix = requiredEnvironment(env, 'COS_PREFIX')
  const bucket = requiredEnvironment(env, 'COS_BUCKET')
  const region = requiredEnvironment(env, 'COS_REGION')

  if (command === 'upload') {
    const store = createStore({
      secretId: requiredEnvironment(env, 'COS_SECRET_ID'),
      secretKey: requiredEnvironment(env, 'COS_SECRET_KEY'),
      bucket,
      region,
      prefix,
    })
    const result = await publishMacBeta({
      store,
      prefix,
      releaseDir,
      ...publishOptionsFromEnv(env),
      log,
    })
    return { ok: true, ...result }
  }

  if (command === 'verify') {
    const { manifest } = await loadMacBetaRelease({
      releaseDir,
      expectedSha: publishOptionsFromEnv(env).expectedSha,
    })
    const result = await verifyPublicMacBeta({
      baseUrl: expectedCosUpdateUrl({ bucket, region, prefix }),
      manifest,
      fetchImplementation,
    })
    return { ok: true, version: manifest.version, ...result }
  }

  throw new Error(`Unknown command: ${command} (expected upload or verify)`)
}

async function runCli() {
  const result = await runCommand({
    command: process.argv[2] ?? 'upload',
    env: process.env,
    log: (message) => console.log(`[mac-beta-publish] ${message}`),
  })
  console.log(JSON.stringify(result))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runCli().catch((error) => {
    console.error(`[mac-beta-publish] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
