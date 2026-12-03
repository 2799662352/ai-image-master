/**
 * Which Codex release assets make up the macOS runtime, and how to notice when
 * upstream adds one we do not know about.
 *
 * Pure naming/selection logic split out of `fetch-codex.ts` so it can be tested
 * without a network (that script runs `main()` on import). Windows selection
 * stays in `fetch-codex.ts` untouched; this module only knows darwin.
 *
 * Layout of a darwin release, checked against rust-v0.173.0 (194 assets):
 *   - `codex-<triple>.tar.gz` holds the single `codex-<triple>` executable. The
 *     same release also carries `.dmg`, `.zst`, `-package`, `-provisioned-package`,
 *     `-symbols` and `-npm-` variants, which all match a loose "contains codex +
 *     triple" filter — so the main asset MUST be picked by exact name. (The loose
 *     filter used for Windows would pick the `.dmg` here.)
 *   - the helpers codex resolves next to its own executable are shipped the same
 *     way: `codex-code-mode-host-<triple>.tar.gz`, `codex-responses-api-proxy-<triple>.tar.gz`.
 *     Windows additionally needs the sandbox setup / command runner; macOS uses
 *     the system Seatbelt (`/usr/bin/sandbox-exec`) and has no such helpers.
 */

const DARWIN_TRIPLES = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
}

export function isDarwinTarget(target) {
  return Object.hasOwn(DARWIN_TRIPLES, target)
}

export function darwinTriple(target) {
  const triple = DARWIN_TRIPLES[target]
  if (!triple) throw new Error(`Not a darwin target: ${target}`)
  return triple
}

/** Exact asset name of the main binary archive. */
export function darwinCodexAssetName(target) {
  return `codex-${darwinTriple(target)}.tar.gz`
}

/** Name of the single executable inside the main archive. */
export function darwinCodexInnerName(target) {
  return `codex-${darwinTriple(target)}`
}

/**
 * Sibling helpers bundled next to `codex`. `fileName` is what codex probes for
 * (no triple, no extension); `innerName` is the entry inside the tarball.
 */
export function darwinHelperBinaries(target) {
  const triple = darwinTriple(target)
  return ['codex-code-mode-host', 'codex-responses-api-proxy'].map((base) => ({
    assetName: `${base}-${triple}.tar.gz`,
    innerName: `${base}-${triple}`,
    fileName: base,
  }))
}

/**
 * Release artifacts that carry a `codex-` prefix and the darwin triple but are
 * not extra runtime executables: other packagings of the same binary, the
 * standalone app-server / exec-server (reachable as `codex app-server` /
 * `codex exec-server`), and debug symbols. Listed so the unlisted-binary guard
 * can tell "known and skipped" from "upstream added a helper".
 */
const INTENTIONALLY_UNBUNDLED_DARWIN_PREFIXES = [
  'codex-app-server',
  'codex-exec-server',
  'codex-package',
  'codex-provisioned-package',
  'codex-symbols',
]

/**
 * Names of darwin runtime archives in a release that we neither bundle nor
 * explicitly skip. Non-empty means a CLI bump introduced a helper that would
 * otherwise only surface at runtime as "cannot find file".
 */
export function findUnlistedDarwinBinaries(assetNames, target) {
  const triple = darwinTriple(target)
  const bundled = new Set([
    darwinCodexAssetName(target),
    ...darwinHelperBinaries(target).map((helper) => helper.assetName),
  ])
  return assetNames
    .filter((name) => name.startsWith('codex-') && name.endsWith(`-${triple}.tar.gz`))
    .filter((name) => !bundled.has(name))
    .filter((name) => !INTENTIONALLY_UNBUNDLED_DARWIN_PREFIXES.some((skip) => name.startsWith(`${skip}-`)))
}
