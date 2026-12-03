#!/usr/bin/env node
// Builds the manifest for the experimental macOS (Apple Silicon) distribution.
//
// This is deliberately NOT part of the Windows release contract
// (`prepare-release.mjs`, `release-manifest.json`, `latest.yml`): the Mac Beta
// ships on its own channel so it can never disturb the Windows hot-update feed.
//
// Usage: RELEASE_DIR=<dir with dmg+zip> MAC_BETA_VERSION=x.y.z \
//        MAC_BETA_SIGNING=adhoc|signed node scripts/release/mac-beta-manifest.mjs

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const MAC_BETA_CHANNEL = 'mac-beta'
export const MAC_BETA_ARCH = 'arm64'
// Everything the Mac Beta publishes lives under `<COS_PREFIX>/mac-beta/`, a
// sibling of (never inside) the Windows `versions/` tree and `latest.yml`.
export const MAC_BETA_COS_DIR = 'mac-beta'
export const MAC_BETA_POINTER_NAME = 'latest.json'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export function macBetaAssetName(version, extension) {
  return `catimation-cyberpunk-master-${version}-mac-${MAC_BETA_ARCH}.${extension}`
}

function trimSlashes(value) {
  return value.replace(/^\/+|\/+$/g, '')
}

/** `<prefix>/mac-beta/<version>/<name>` — immutable, never overwritten. */
export function macBetaObjectKey(prefix, version, name) {
  return `${trimSlashes(prefix)}/${MAC_BETA_COS_DIR}/${version}/${name}`
}

/** `<prefix>/mac-beta/latest.json` — the only mutable object of the channel. */
export function macBetaPointerKey(prefix) {
  return `${trimSlashes(prefix)}/${MAC_BETA_COS_DIR}/${MAC_BETA_POINTER_NAME}`
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Validates a complete manifest (the shape `buildMacBetaManifest` returns and
 * `mac-beta/latest.json` contains). Throws on the first problem; returns the
 * manifest unchanged so callers can chain.
 */
export function validateMacBetaManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Mac Beta manifest must be an object')
  }
  if (manifest.channel !== MAC_BETA_CHANNEL) {
    throw new Error(`Mac Beta manifest channel must be ${MAC_BETA_CHANNEL}`)
  }
  if (manifest.platform !== 'darwin' || manifest.arch !== MAC_BETA_ARCH) {
    throw new Error(`Mac Beta manifest must target darwin/${MAC_BETA_ARCH}`)
  }
  if (!SEMVER.test(manifest.version ?? '')) {
    throw new Error(`Invalid Mac Beta version: ${manifest.version}`)
  }
  if (!/^[a-f0-9]{40}$/.test(manifest.releaseSha ?? '')) {
    throw new Error('releaseSha must be a full 40-character commit SHA')
  }
  const status = manifest.signing?.status
  if (status !== 'adhoc' && status !== 'signed') {
    throw new Error(`signingStatus must be adhoc or signed, got: ${status}`)
  }
  if (manifest.autoUpdate !== false) {
    throw new Error('Mac Beta manifest must declare autoUpdate: false')
  }
  const files = Array.isArray(manifest.files) ? manifest.files : []
  const expected = [
    macBetaAssetName(manifest.version, 'dmg'),
    macBetaAssetName(manifest.version, 'zip'),
  ]
  const names = files.map((file) => file?.name)
  if (
    names.length !== expected.length ||
    expected.some((name) => !names.includes(name))
  ) {
    throw new Error(
      `Mac Beta assets must be exactly ${expected.join(' + ')}; found ${names.join(', ') || '<none>'}`,
    )
  }
  for (const file of files) {
    if (!Number.isInteger(file.size) || file.size <= 0) {
      throw new Error(`${file.name} has an invalid size`)
    }
    if (!/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) {
      throw new Error(`${file.name} has an invalid sha256`)
    }
  }
  return manifest
}

export function buildMacBetaManifest({
  version,
  releaseSha,
  signingStatus,
  builtAt,
  files,
}) {
  return validateMacBetaManifest({
    schemaVersion: 1,
    channel: MAC_BETA_CHANNEL,
    version,
    platform: 'darwin',
    arch: MAC_BETA_ARCH,
    releaseSha,
    builtAt,
    // `adhoc` = not Developer-ID signed, not notarized: Gatekeeper blocks the
    // first launch and the user must explicitly allow it.
    signing: { status: signingStatus },
    // electron-updater cannot update an unsigned app, so the Mac Beta never
    // publishes a latest-mac.yml. Updates are manual from the download page.
    autoUpdate: false,
    files: [...(files ?? [])]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  })
}

export function collectMacBetaFiles(directory, version) {
  const wanted = new Set([
    macBetaAssetName(version, 'dmg'),
    macBetaAssetName(version, 'zip'),
  ])
  const present = readdirSync(directory).filter((name) => wanted.has(name))
  return present.map((name) => {
    const full = path.join(directory, name)
    return {
      name,
      size: statSync(full).size,
      sha256: sha256Hex(readFileSync(full)),
    }
  })
}

function requiredEnvironment(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required environment variable ${name}`)
  return value
}

function runCli() {
  const directory = path.resolve(requiredEnvironment('RELEASE_DIR'))
  const version = requiredEnvironment('MAC_BETA_VERSION')
  const manifest = buildMacBetaManifest({
    version,
    releaseSha: requiredEnvironment('RELEASE_SHA'),
    signingStatus: requiredEnvironment('MAC_BETA_SIGNING'),
    builtAt: process.env.RELEASE_BUILT_AT ?? new Date().toISOString(),
    files: collectMacBetaFiles(directory, version),
  })
  writeFileSync(
    path.join(directory, 'mac-beta-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )
  const sums = manifest.files
    .map((file) => `${file.sha256}  ${file.name}`)
    .join('\n')
  writeFileSync(path.join(directory, 'SHA256SUMS-mac.txt'), `${sums}\n`, 'utf8')
  console.log(
    JSON.stringify({
      ok: true,
      version: manifest.version,
      signing: manifest.signing.status,
      files: manifest.files.map((file) => `${file.name} (${file.size} B)`),
    }),
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    runCli()
  } catch (error) {
    console.error(
      `[mac-beta-manifest] ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exitCode = 1
  }
}
