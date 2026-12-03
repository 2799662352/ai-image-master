import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/

export function readRuntimeAssetLock(filePath) {
  const lock = JSON.parse(readFileSync(filePath, 'utf8'))
  if (
    lock?.schemaVersion !== 1 ||
    !lock.components ||
    typeof lock.components !== 'object'
  ) {
    throw new Error('Invalid runtime asset lock schema')
  }
  return lock
}

export function expectedRuntimeAssetDigest(
  lock,
  { component, version, target, assetName },
) {
  const entry = lock.components[component]
  if (!entry || entry.version !== version) {
    throw new Error(
      `Runtime asset lock does not pin ${component} version ${version}`,
    )
  }
  const digest = entry.targets?.[target]?.[assetName]
  if (!SHA256_DIGEST_PATTERN.test(digest ?? '')) {
    throw new Error(
      `Runtime asset lock is missing ${component}/${target}/${assetName}`,
    )
  }
  return digest
}

export function githubAssetDigest(asset) {
  if (!SHA256_DIGEST_PATTERN.test(asset?.digest ?? '')) {
    throw new Error(`GitHub asset ${asset?.name ?? '<unknown>'} has no SHA-256 digest`)
  }
  return asset.digest
}

export function verifyRuntimeAssetBytes(bytes, expectedDigest, assetName) {
  if (!SHA256_DIGEST_PATTERN.test(expectedDigest ?? '')) {
    throw new Error(`Invalid expected SHA-256 digest for ${assetName}`)
  }
  const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (actual !== expectedDigest) {
    throw new Error(
      `Runtime asset SHA-256 mismatch for ${assetName}: expected ${expectedDigest}, got ${actual}`,
    )
  }
}

/**
 * A component's lock entry carries ONE version for ALL of its targets, and
 * {@link writeRuntimeAssetComponent} replaces the whole entry. So a version
 * bump that fetched only some of the locked targets (say `win32-x64` on a Windows
 * dev box while the lock also pins `darwin-arm64`) would silently erase the other
 * targets' digests — and the next build for that platform would fail with "lock
 * is missing …", far from the cause.
 *
 * Call this before writing a bumped entry. Same-version writes are not a bump and
 * are not checked.
 */
export function assertBumpCoversLockedTargets(lock, { component, nextVersion, recordedTargets }) {
  const entry = lock.components?.[component]
  if (!entry || entry.version === nextVersion) return
  const missing = Object.keys(entry.targets ?? {}).filter((target) => !recordedTargets?.[target])
  if (missing.length > 0) {
    throw new Error(
      `Bumping ${component} ${entry.version} → ${nextVersion} must fetch every locked target, `
      + `otherwise their digests are dropped from the lock. Missing: ${missing.join(', ')}. `
      + `Fetch all of [${Object.keys(entry.targets).join(', ')}] in the same run `
      + '(for codex: CODEX_TARGETS=win32-x64,darwin-arm64).',
    )
  }
}

export function writeRuntimeAssetComponent(
  filePath,
  lock,
  { component, version, targets },
) {
  const next = structuredClone(lock)
  next.components[component] = { version, targets }
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`)
  return next
}
