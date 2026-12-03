#!/usr/bin/env node
// Packaged-app smoke test for the macOS (Apple Silicon) Beta build.
//
// Runs on a macOS runner against an already-packaged .app (ideally the copy
// extracted from the DMG, so the DMG itself is covered). It checks the things
// that only break on a real Mac: CPU architecture, code signature, bundled
// runtime binaries (Codex / docker-mcp), unpacked native addons, and that the
// app actually launches and the renderer initialises.
//
// Env:
//   MAC_APP_PATH          absolute path of the .app bundle (required)
//   MAC_SMOKE_OUT         output dir for report.json + screenshot (default ./mac-smoke-out)
//   EXPECT_CODEX_VERSION  e.g. 0.173.0 (default: package.json codexCliVersion)
//   EXPECT_VERSION        app version (default: package.json version)
//   MAC_SMOKE_SKIP_LAUNCH=1  only run the static bundle checks

import { execFileSync, spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RENDERER_READY_TIMEOUT_MS = 90_000
const LAUNCH_TIMEOUT_MS = 120_000

export function matchesCodexVersion(output, expected) {
  // `codex --version` prints e.g. "codex-cli 0.173.0".
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|\\s)${escaped}(\\s|$)`).test(String(output).trim())
}

// On macOS the Cmd+C / Cmd+V / Cmd+A shortcuts only work through application
// menu items, so a packaged app must carry the standard Edit roles.
// `menu` is [{ label, submenuRoles: string[] }] as read from the running app.
export function menuHasEditShortcuts(menu) {
  if (!Array.isArray(menu)) return false
  const roles = new Set(
    menu.flatMap((item) => item?.submenuRoles ?? []).map((role) => String(role).toLowerCase()),
  )
  return ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall'].every((role) => roles.has(role))
}

export function findFilesByName(root, fileName, { maxDepth = 8 } = {}) {
  const found = []
  const walk = (directory, depth) => {
    if (depth > maxDepth) return
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.name === fileName) found.push(full)
    }
  }
  walk(root, 0)
  return found
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    ...options,
  })
}

// codesign writes its details (Signature=, Authority=) to stderr even on success,
// so both streams are always captured.
function runCapturingBoth(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  return { ok: result.status === 0, output: output || (result.error ? String(result.error) : '') }
}

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

async function main() {
  const appPath = process.env.MAC_APP_PATH
  if (!appPath || !existsSync(appPath)) {
    throw new Error(`MAC_APP_PATH is missing or does not exist: ${appPath}`)
  }
  if (process.platform !== 'darwin') {
    throw new Error('mac-smoke must run on macOS')
  }
  const outDir = path.resolve(process.env.MAC_SMOKE_OUT ?? 'mac-smoke-out')
  mkdirSync(outDir, { recursive: true })

  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const expectCodex = process.env.EXPECT_CODEX_VERSION ?? pkg.codexCliVersion
  const expectVersion = process.env.EXPECT_VERSION ?? pkg.version

  const checks = []
  const record = (name, ok, detail = '') => {
    checks.push({ name, ok, detail: String(detail).slice(0, 2000) })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).split('\n')[0]}` : ''}`)
  }

  // ---- static bundle checks -------------------------------------------------
  const plist = path.join(appPath, 'Contents', 'Info.plist')
  const executableName = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', plist]).trim()
  const executable = path.join(appPath, 'Contents', 'MacOS', executableName)
  record('main executable exists', isExecutable(executable), executable)

  const shortVersion = run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]).trim()
  record('bundle version matches package.json', shortVersion === expectVersion, `bundle=${shortVersion} expected=${expectVersion}`)

  const archs = run('lipo', ['-archs', executable]).trim()
  record('main executable is arm64 only', archs === 'arm64', archs)

  // An arm64 app without any valid signature does not launch at all, so this is
  // a hard requirement even for the unsigned (ad-hoc) Beta.
  const verify = runCapturingBoth('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
  record('code signature verifies (deep, strict)', verify.ok, verify.output)
  const details = runCapturingBoth('codesign', ['-dvv', appPath])
  const signature = /Signature=(\S+)/.exec(details.output)?.[1] ?? 'none'
  const authority = /Authority=(.+)/.exec(details.output)?.[1] ?? ''
  console.log(`INFO  signature=${signature}${authority ? ` authority=${authority}` : ''}`)

  const resources = path.join(appPath, 'Contents', 'Resources')
  const codexDir = path.join(resources, 'codex', 'darwin-arm64')
  for (const name of ['codex', 'codex-code-mode-host', 'codex-responses-api-proxy']) {
    const file = path.join(codexDir, name)
    record(`bundled ${name} is executable`, isExecutable(file), file)
    if (isExecutable(file)) {
      record(`bundled ${name} is arm64`, run('lipo', ['-archs', file]).trim() === 'arm64')
    }
  }
  const codexBinary = path.join(codexDir, 'codex')
  if (isExecutable(codexBinary)) {
    const version = runCapturingBoth(codexBinary, ['--version'])
    record(`bundled codex runs and reports ${expectCodex}`, version.ok && matchesCodexVersion(version.output, expectCodex), version.output)
  }
  const dockerMcp = path.join(resources, 'docker-mcp', 'darwin-arm64', 'docker-mcp')
  record('bundled docker-mcp is executable', isExecutable(dockerMcp), dockerMcp)

  const unpacked = path.join(resources, 'app.asar.unpacked')
  for (const addon of ['sharp-darwin-arm64.node', 'watcher.node']) {
    const hits = findFilesByName(unpacked, addon)
    record(`unpacked native addon ${addon}`, hits.length > 0, hits[0] ?? 'not found under app.asar.unpacked')
    for (const hit of hits.slice(0, 1)) {
      record(`${addon} is arm64`, run('lipo', ['-archs', hit]).trim() === 'arm64', hit)
    }
  }

  // ---- launch ---------------------------------------------------------------
  let launched = null
  if (process.env.MAC_SMOKE_SKIP_LAUNCH !== '1') {
    const { _electron } = await import('@playwright/test')
    const userData = mkdtempSync(path.join(os.tmpdir(), 'catimation-mac-smoke-'))
    const pageErrors = []
    const consoleErrors = []
    let app = null
    try {
      app = await _electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${userData}`],
        env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
        timeout: LAUNCH_TIMEOUT_MS,
      })
      launched = await app.evaluate(({ app: electronApp }) => ({
        packaged: electronApp.isPackaged,
        version: electronApp.getVersion(),
        platform: process.platform,
        arch: process.arch,
        resourcesPath: process.resourcesPath,
      }))
      record('app launches as a packaged macOS arm64 build', launched.packaged === true && launched.platform === 'darwin' && launched.arch === 'arm64', JSON.stringify(launched))
      record('running app version matches', launched.version === expectVersion, launched.version)

      const page = await app.firstWindow()
      page.on('pageerror', (error) => pageErrors.push(String(error)))
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text())
      })
      await page.waitForLoadState('domcontentloaded')
      const ready = await page
        .waitForFunction(
          () => window.__serviceBridgeInitialized === true || window.app !== undefined,
          null,
          { timeout: RENDERER_READY_TIMEOUT_MS },
        )
        .then(() => true)
        .catch(() => false)
      record('renderer initialises (service bridge / window.app)', ready)
      const url = page.url()
      record('renderer did not land on an error page', !url.startsWith('chrome-error://'), url)
      const menu = await app.evaluate(({ Menu }) =>
        (Menu.getApplicationMenu()?.items ?? []).map((item) => ({
          label: item.label,
          submenuRoles: (item.submenu?.items ?? []).map((sub) => sub.role ?? ''),
        })),
      )
      record(
        'application menu carries the standard Edit shortcuts (undo/redo/cut/copy/paste/select all)',
        menuHasEditShortcuts(menu),
        menu.map((item) => item.label).join(' | '),
      )
      await page.screenshot({ path: path.join(outDir, 'window.png') }).catch(() => {})
      writeFileSync(path.join(outDir, 'renderer-errors.json'), JSON.stringify({ pageErrors, consoleErrors: consoleErrors.slice(0, 50) }, null, 2))
      console.log(`INFO  renderer pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`)
    } catch (error) {
      record('app launch and renderer checks', false, error instanceof Error ? error.stack ?? error.message : String(error))
    } finally {
      if (app) await app.close().catch(() => {})
      rmSync(userData, { recursive: true, force: true })
    }
  }

  const failed = checks.filter((check) => !check.ok)
  writeFileSync(
    path.join(outDir, 'report.json'),
    JSON.stringify({ appPath, signature, authority, launched, checks, failed: failed.length }, null, 2),
  )
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length > 0) process.exitCode = 1
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(`[mac-smoke] ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exitCode = 1
  })
}
