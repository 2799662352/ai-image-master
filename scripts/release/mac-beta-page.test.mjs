import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { JSDOM } from 'jsdom'

import {
  buildDownloadPageData,
  buildMacBetaBlock,
  MAC_BETA_COPY,
} from './generate-download-page.mjs'
import {
  buildMacBetaManifest,
  macBetaAssetName,
  macBetaObjectKey,
  macBetaPointerKey,
  sha256Hex,
} from './mac-beta-manifest.mjs'
import {
  fetchMacBetaManifest,
  refreshDownloadPageFromChannel,
} from './refresh-download-page.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const downloadDir = path.join(repoRoot, 'docs', 'download')
const baseUrl = 'https://bucket-123.cos.ap-guangzhou.myqcloud.com/releases'

const windowsManifest = {
  schemaVersion: 1,
  version: '4.9.51',
  channel: 'stable',
  channelManifest: 'latest.yml',
  createdAt: '2026-12-03T05:00:00.000Z',
  signing: { status: 'unsigned', subject: null },
  files: [
    {
      name: 'catimation-cyberpunk-master-4.9.51-setup.exe',
      size: 507960372,
      sha256: 'b'.repeat(64),
      sha512: 'b'.repeat(128),
    },
  ],
}

function macManifest({ signingStatus = 'adhoc', version = '4.9.51' } = {}) {
  return buildMacBetaManifest({
    version,
    releaseSha: 'c'.repeat(40),
    signingStatus,
    builtAt: '2026-12-03T08:00:00.000Z',
    files: [
      { name: macBetaAssetName(version, 'dmg'), size: 612345678, sha256: sha256Hex(Buffer.from('dmg')) },
      { name: macBetaAssetName(version, 'zip'), size: 598765432, sha256: sha256Hex(Buffer.from('zip')) },
    ],
  })
}

function pageData(macBetaManifest) {
  return buildDownloadPageData({
    manifest: windowsManifest,
    cosBaseUrl: `${baseUrl}/`,
    githubReleaseUrl: 'https://github.com/2799662352/ai-image-master/releases/tag/v4.9.51',
    repository: '2799662352/ai-image-master',
    macBetaManifest,
  })
}

// ---------------------------------------------------------------- generator

test('no Mac manifest means no Mac card', () => {
  assert.equal(buildMacBetaBlock({ manifest: null, cosBaseUrl: baseUrl }), null)
  assert.equal(pageData(null).macBeta, null)
  assert.equal(pageData(undefined).macBeta, null)
})

test('the Mac block describes both files and points at the mac-beta directory', () => {
  const manifest = macManifest()
  const block = buildMacBetaBlock({ manifest, cosBaseUrl: baseUrl })
  assert.equal(block.version, '4.9.51')
  assert.equal(block.arch, 'arm64')
  assert.equal(block.autoUpdate, false)
  assert.equal(block.badge, 'Beta / 实验版')
  assert.equal(block.signing.status, 'adhoc')
  assert.equal(block.publishedAt, manifest.builtAt)
  assert.equal(block.dmg.name, macBetaAssetName('4.9.51', 'dmg'))
  assert.equal(block.zip.name, macBetaAssetName('4.9.51', 'zip'))
  assert.equal(block.dmg.sizeLabel, '584.0 MB')
  assert.equal(block.dmg.sha256, sha256Hex(Buffer.from('dmg')))
  assert.equal(block.zip.sha256, sha256Hex(Buffer.from('zip')))
})

test('download URLs are exactly the COS keys the publisher writes', () => {
  const block = buildMacBetaBlock({ manifest: macManifest(), cosBaseUrl: `${baseUrl}/` })
  for (const file of [block.dmg, block.zip]) {
    const url = new URL(file.downloadUrl)
    assert.equal(url.pathname, `/${macBetaObjectKey('releases', '4.9.51', file.name)}`)
    assert.equal(url.host, 'bucket-123.cos.ap-guangzhou.myqcloud.com')
  }
})

test('Mac URLs can never collide with the Windows update feed', () => {
  const data = pageData(macManifest())
  for (const file of [data.macBeta.dmg, data.macBeta.zip]) {
    assert.doesNotMatch(file.downloadUrl, /latest\.yml|\/versions\//)
  }
  // ...and publishing a Mac Beta leaves every Windows field untouched.
  const without = pageData(null)
  assert.equal(data.platform.downloadUrl, without.platform.downloadUrl)
  assert.match(data.platform.downloadUrl, /-setup\.exe$/)
  assert.equal(data.version, without.version)
  assert.equal(data.hotUpdateUrl, `${baseUrl}/latest.yml`)
  assert.equal(data.platform.sha256, without.platform.sha256)
})

test('an unsigned build explains how to open it, with the real quarantine command', () => {
  const block = buildMacBetaBlock({ manifest: macManifest(), cosBaseUrl: baseUrl })
  assert.equal(block.openSteps.length, 3)
  assert.match(block.openSteps[0], /拖进「应用程序」/)
  assert.match(block.openSteps[1], /隐私与安全性/)
  assert.match(block.openSteps[1], /仍要打开/)
  assert.equal(
    block.quarantineCommand,
    'xattr -dr com.apple.quarantine "/Applications/CATIMATION-Cyberpunk Master.app"',
  )
  assert.ok(block.limits.some((item) => item.includes('未签名')))
  assert.ok(block.limits.some((item) => item.includes('Apple Silicon')))
  assert.ok(block.limits.some((item) => item.includes('自动更新')))
})

test('a signed build drops the unsigned workaround entirely', () => {
  const block = buildMacBetaBlock({
    manifest: macManifest({ signingStatus: 'signed' }),
    cosBaseUrl: baseUrl,
  })
  assert.deepEqual(block.openSteps, [MAC_BETA_COPY.installStep])
  assert.equal(block.quarantineCommand, null)
  assert.ok(!block.limits.some((item) => item.includes('未签名')))
  assert.ok(block.limits.some((item) => item.includes('自动更新')))
})

test('a manifest that fails validation is rejected, not published', () => {
  const tampered = { ...macManifest(), autoUpdate: true }
  assert.throws(() => buildMacBetaBlock({ manifest: tampered, cosBaseUrl: baseUrl }), /autoUpdate/)
  const wrongChannel = { ...macManifest(), channel: 'stable' }
  assert.throws(() => pageData(wrongChannel), /channel must be mac-beta/)
})

test('the block survives a JSON round trip (that is how the page reads it)', () => {
  const data = pageData(macManifest())
  assert.deepEqual(JSON.parse(JSON.stringify(data)).macBeta, data.macBeta)
})

// ------------------------------------------------------------------ refresh

function stubFetch(routes) {
  const requested = []
  const fetchImplementation = async (url) => {
    requested.push(url)
    const route = routes[url]
    if (route instanceof Error) throw route
    if (route === undefined) return { ok: false, status: 404, text: async () => 'not found' }
    if (typeof route === 'object') {
      return { ok: route.status >= 200 && route.status < 300, status: route.status, text: async () => route.body ?? '' }
    }
    return { ok: true, status: 200, text: async () => route }
  }
  return { fetchImplementation, requested }
}

const pointerUrl = `${baseUrl}/mac-beta/latest.json`

function windowsRoutes() {
  return {
    [`${baseUrl}/latest.yml`]: 'version: 4.9.51\n',
    [`${baseUrl}/versions/4.9.51/release-manifest.json`]: JSON.stringify(windowsManifest),
  }
}

function tempRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mac-page-'))
  mkdirSync(path.join(dir, 'images'), { recursive: true })
  mkdirSync(path.join(dir, 'docs', 'releases'), { recursive: true })
  writeFileSync(path.join(dir, 'images', 'logo.svg'), readFileSync(path.join(repoRoot, 'images', 'logo.svg')))
  return dir
}

async function refresh(routes) {
  const repo = tempRepo()
  const warnings = []
  const { fetchImplementation, requested } = stubFetch(routes)
  try {
    const data = await refreshDownloadPageFromChannel({
      bucket: 'bucket-123',
      region: 'ap-guangzhou',
      prefix: 'releases',
      repository: '2799662352/ai-image-master',
      repoRoot: repo,
      fetchImplementation,
      warn: (message) => warnings.push(message),
    })
    const written = JSON.parse(readFileSync(path.join(repo, 'docs', 'download', 'data.json'), 'utf8'))
    return { data, written, warnings, requested }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
}

test('refresh: pointer is read from <prefix>/mac-beta/latest.json, once', async () => {
  const { requested } = await refresh({
    ...windowsRoutes(),
    [pointerUrl]: JSON.stringify(macManifest()),
  })
  assert.equal(pointerUrl, `${baseUrl}/${macBetaPointerKey('releases').replace(/^releases\//, '')}`)
  assert.equal(requested.filter((url) => url === pointerUrl).length, 1)
})

test('refresh: a published Mac Beta appears in data.json next to the Windows entry', async () => {
  const { data, written, warnings } = await refresh({
    ...windowsRoutes(),
    [pointerUrl]: JSON.stringify(macManifest()),
  })
  assert.equal(data.macBeta.version, '4.9.51')
  assert.equal(written.macBeta.dmg.name, macBetaAssetName('4.9.51', 'dmg'))
  assert.match(written.platform.downloadUrl, /-setup\.exe$/)
  assert.deepEqual(warnings, [])
})

test('refresh: never published (404) is normal and silent', async () => {
  const { written, warnings } = await refresh(windowsRoutes())
  assert.equal(written.macBeta, null)
  assert.equal(written.version, '4.9.51')
  assert.deepEqual(warnings, [])
})

test('refresh: every other Mac failure only omits the card and warns', async () => {
  const cases = {
    'server error': { status: 503, body: 'down' },
    'forbidden': { status: 403, body: 'denied' },
    'error page whose body happens to parse': { status: 503, body: JSON.stringify(macManifest()) },
    'bad json': JSON.stringify({}).slice(0, 1) + 'not json',
    'foreign manifest': JSON.stringify({ ...macManifest(), channel: 'stable' }),
    'auto update promised': JSON.stringify({ ...macManifest(), autoUpdate: true }),
    'network error': new Error('socket hang up'),
  }
  for (const [label, route] of Object.entries(cases)) {
    const { written, warnings } = await refresh({ ...windowsRoutes(), [pointerUrl]: route })
    assert.equal(written.macBeta, null, label)
    assert.equal(written.version, '4.9.51', `${label}: Windows entry must be unaffected`)
    assert.match(written.platform.downloadUrl, /-setup\.exe$/, label)
    assert.equal(warnings.length, 1, `${label}: exactly one warning`)
    assert.match(warnings[0], /Mac Beta entry omitted/, label)
  }
})

test('refresh: a Windows failure still fails loudly even when the Mac pointer is fine', async () => {
  await assert.rejects(
    refresh({ [pointerUrl]: JSON.stringify(macManifest()) }),
    /HTTP 404/,
  )
})

test('fetchMacBetaManifest returns the validated manifest and never throws', async () => {
  const manifest = macManifest()
  const { fetchImplementation } = stubFetch({ [pointerUrl]: JSON.stringify(manifest) })
  assert.deepEqual(await fetchMacBetaManifest({ cosBaseUrl: baseUrl, fetchImplementation }), manifest)
  const { fetchImplementation: boom } = stubFetch({ [pointerUrl]: new Error('x') })
  assert.equal(await fetchMacBetaManifest({ cosBaseUrl: baseUrl, fetchImplementation: boom, warn: () => {} }), null)
})

// ------------------------------------------------------------ the page (DOM)

const indexHtml = readFileSync(path.join(downloadDir, 'index.html'), 'utf8')
const appJs = readFileSync(path.join(downloadDir, 'app.js'), 'utf8')

async function loadPage(data) {
  const copied = []
  const dom = new JSDOM(indexHtml, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'https://example.test/',
    beforeParse(window) {
      window.fetch = async () => ({ ok: true, status: 200, json: async () => data })
      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => copied.push(text) },
      })
    },
  })
  dom.window.eval(appJs)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (dom.window.document.getElementById('version').textContent === data.version) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return { window: dom.window, document: dom.window.document, copied }
}

const byId = (document, id) => document.getElementById(id)

test('page: without Mac data the card and both shortcuts stay hidden', async () => {
  const { document } = await loadPage(pageData(null))
  assert.equal(byId(document, 'mac-beta').hidden, true)
  assert.equal(byId(document, 'mac-beta-nav').hidden, true)
  assert.equal(byId(document, 'mac-beta-hero-link').hidden, true)
  // the Windows card is exactly what it was
  assert.equal(byId(document, 'version').textContent, '4.9.51')
  assert.match(byId(document, 'download-button').href, /-setup\.exe$/)
})

test('page: Mac data shows the card with real links, hashes and instructions', async () => {
  const data = pageData(macManifest())
  const { document } = await loadPage(data)
  assert.equal(byId(document, 'mac-beta').hidden, false)
  assert.equal(byId(document, 'mac-beta-nav').hidden, false)
  assert.equal(byId(document, 'mac-beta-hero-link').hidden, false)
  assert.equal(byId(document, 'mac-beta-badge').textContent, 'Beta / 实验版')
  assert.equal(byId(document, 'mac-beta-version').textContent, '4.9.51')
  assert.equal(byId(document, 'mac-beta-size').textContent, '584.0 MB')
  assert.equal(byId(document, 'mac-beta-signing').textContent, '未签名 / 未公证')
  assert.equal(byId(document, 'mac-beta-dmg-button').href, data.macBeta.dmg.downloadUrl)
  assert.equal(byId(document, 'mac-beta-dmg-button').getAttribute('download'), data.macBeta.dmg.name)
  assert.equal(byId(document, 'mac-beta-zip-link').href, data.macBeta.zip.downloadUrl)
  assert.equal(byId(document, 'mac-beta-sha256').textContent, data.macBeta.dmg.sha256)
  assert.equal(byId(document, 'mac-beta-steps').children.length, 3)
  assert.equal(byId(document, 'mac-beta-limits').children.length, data.macBeta.limits.length)
  assert.equal(byId(document, 'mac-beta-command-box').hidden, false)
  assert.equal(byId(document, 'mac-beta-command').textContent, data.macBeta.quarantineCommand)
  // the Windows card keeps pointing at the Windows installer
  assert.match(byId(document, 'download-button').href, /-setup\.exe$/)
  assert.doesNotMatch(byId(document, 'download-button').href, /mac-beta/)
})

test('page: a signed Mac build hides the terminal workaround', async () => {
  const { document } = await loadPage(pageData(macManifest({ signingStatus: 'signed' })))
  assert.equal(byId(document, 'mac-beta').hidden, false)
  assert.equal(byId(document, 'mac-beta-signing').textContent, '已签名并公证')
  assert.equal(byId(document, 'mac-beta-command-box').hidden, true)
  assert.equal(byId(document, 'mac-beta-steps').children.length, 1)
})

test('page: copy buttons put the dmg hash and the command on the clipboard', async () => {
  const data = pageData(macManifest())
  const { document, copied } = await loadPage(data)
  byId(document, 'copy-mac-beta-sha256').click()
  byId(document, 'copy-mac-beta-command').click()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(copied, [data.macBeta.dmg.sha256, data.macBeta.quarantineCommand])
  assert.equal(byId(document, 'copy-mac-beta-sha256').textContent, '已复制')
})

test('page: manifest text is rendered as text, never as markup', async () => {
  const data = pageData(macManifest())
  data.macBeta.openSteps = ['<img src=x onerror="window.__pwned=1"> 第一步']
  data.macBeta.limits = ['<script>window.__pwned=1</script>']
  data.macBeta.quarantineCommand = '<b>rm</b>'
  data.macBeta.summary = '<i>summary</i>'
  const { window, document } = await loadPage(data)
  const card = byId(document, 'mac-beta')
  assert.equal(card.querySelector('img'), null)
  assert.equal(card.querySelector('script'), null)
  assert.equal(card.querySelector('b'), null)
  assert.equal(card.querySelector('i'), null)
  assert.equal(window.__pwned, undefined)
  assert.match(byId(document, 'mac-beta-steps').textContent, /<img src=x/)
})

test('page: every id the script touches exists in index.html', () => {
  const dom = new JSDOM(indexHtml)
  const ids = new Set(
    [...appJs.matchAll(/(?:getElementById|setText|fillList|bindCopyButton)\(\s*'([^']+)'/g)].map((match) => match[1]),
  )
  for (const id of ['mac-beta', 'mac-beta-nav', 'mac-beta-hero-link']) ids.add(id)
  const missing = [...ids].filter((id) => !dom.window.document.getElementById(id))
  assert.deepEqual(missing, [])
})

test('page: the Mac card is hidden in the raw HTML, so a failed data load never shows an empty card', () => {
  const { document } = new JSDOM(indexHtml).window
  for (const id of ['mac-beta', 'mac-beta-nav', 'mac-beta-hero-link', 'mac-beta-command-box']) {
    assert.equal(document.getElementById(id).hasAttribute('hidden'), true, id)
  }
})

test('page: styles.css lets the hidden attribute win over .button / .section display rules', () => {
  const css = readFileSync(path.join(downloadDir, 'styles.css'), 'utf8')
  const dom = new JSDOM(`<!doctype html><body>
    <section class="section mac-beta" id="a" hidden></section>
    <nav class="topnav"><a id="b" href="#" hidden>x</a></nav>
    <div class="hero-actions"><a class="button ghost" id="c" href="#" hidden>x</a></div>
    <div class="checksum" id="d" hidden></div>
  </body>`, { pretendToBeVisual: true })
  const style = dom.window.document.createElement('style')
  style.textContent = css
  dom.window.document.head.appendChild(style)
  for (const id of ['a', 'b', 'c', 'd']) {
    const element = dom.window.document.getElementById(id)
    assert.equal(dom.window.getComputedStyle(element).display, 'none', id)
  }
})