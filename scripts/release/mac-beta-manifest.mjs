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
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export function macBetaAssetName(version, extension) {
  return `catimation-cyberpunk-master-${version}-mac-${MAC_BETA_ARCH}.${extension}`
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function buildMacBetaManifest({
  version,
  releaseSha,
  signingStatus,
  builtAt,
  files,
}) {
  if (!SEMVER.test(version ?? '')) {
    throw new Error(`Invalid Mac Beta version: ${version}`)
  }
  if (!/^[a-f0-9]{40}$/.test(releaseSha ?? '')) {
    throw new Error('releaseSha must be a full 40-character commit SHA')
  }
  if (signingStatus !== 'adhoc' && signingStatus !== 'signed') {
    throw new Error(`signingStatus must be adhoc or signed, got: ${signingStatus}`)
  }
  const expected = [macBetaAssetName(version, 'dmg'), macBetaAssetName(version, 'zip')]
  const names = files.map((file) => file.name)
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
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error(`${file.name} has an invalid sha256`)
    }
  }
  return {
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
    files: [...files]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  }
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
