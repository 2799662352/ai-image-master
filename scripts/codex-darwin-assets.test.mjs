/**
 * codex-darwin-assets.mjs —— macOS 运行时资产的命名 / 选取 / 「上游新增 helper」守卫。
 *
 * 关键事实(rust-v0.173.0 实录,194 个资产):同一个 release 里,「名字含 codex + 三元组」的 darwin 资产
 * 有 .dmg / .zst / -package / -provisioned-package / -symbols / -npm- 等十几种。Windows 那套宽松过滤
 * (含 codex 且含别名、取名字最短的 raw 档)在这里会选中 `.dmg`。所以主程序必须按确切名字取。
 *
 * 跑法:node --test scripts/codex-darwin-assets.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  darwinCodexAssetName,
  darwinCodexInnerName,
  darwinHelperBinaries,
  darwinTriple,
  findUnlistedDarwinBinaries,
  isDarwinTarget,
} from './codex-darwin-assets.mjs'

// rust-v0.173.0 里 aarch64-apple-darwin 相关的全部资产名(照抄 GitHub API 返回)。
const RELEASE_0173_ARM64_ASSETS = [
  'argument-comment-lint-aarch64-apple-darwin.tar.gz',
  'codex-aarch64-apple-darwin.dmg',
  'codex-aarch64-apple-darwin.tar.gz',
  'codex-aarch64-apple-darwin.zst',
  'codex-app-server-aarch64-apple-darwin.tar.gz',
  'codex-app-server-aarch64-apple-darwin.zst',
  'codex-app-server-package-aarch64-apple-darwin.tar.gz',
  'codex-app-server-package-aarch64-apple-darwin.tar.zst',
  'codex-code-mode-host-aarch64-apple-darwin.tar.gz',
  'codex-code-mode-host-aarch64-apple-darwin.zst',
  'codex-exec-server-aarch64-apple-darwin.tar.gz',
  'codex-exec-server-aarch64-apple-darwin.zst',
  'codex-npm-darwin-arm64-0.173.0.tgz',
  'codex-package-aarch64-apple-darwin.tar.gz',
  'codex-package-aarch64-apple-darwin.tar.zst',
  'codex-provisioned-package-aarch64-apple-darwin.tar.gz',
  'codex-responses-api-proxy-aarch64-apple-darwin.tar.gz',
  'codex-responses-api-proxy-aarch64-apple-darwin.zst',
  'codex-symbols-aarch64-apple-darwin-app-server.tar.gz',
  'codex-symbols-aarch64-apple-darwin.tar.gz',
  // 另一个架构的同类资产不该被误算进来
  'codex-code-mode-host-x86_64-apple-darwin.tar.gz',
  'codex-x86_64-apple-darwin.tar.gz',
  // Windows 资产
  'codex-x86_64-pc-windows-msvc.exe',
]

test('三元组 / 目标识别', () => {
  assert.equal(darwinTriple('darwin-arm64'), 'aarch64-apple-darwin')
  assert.equal(darwinTriple('darwin-x64'), 'x86_64-apple-darwin')
  assert.equal(isDarwinTarget('darwin-arm64'), true)
  assert.equal(isDarwinTarget('win32-x64'), false)
  assert.equal(isDarwinTarget('linux-x64'), false)
  assert.equal(isDarwinTarget('constructor'), false) // 不能被原型链上的属性骗过
  assert.throws(() => darwinTriple('win32-x64'), /Not a darwin target/)
})

test('主程序按确切名字取:tar.gz,不是 .dmg / .zst / package', () => {
  assert.equal(darwinCodexAssetName('darwin-arm64'), 'codex-aarch64-apple-darwin.tar.gz')
  assert.equal(darwinCodexInnerName('darwin-arm64'), 'codex-aarch64-apple-darwin')
  assert.ok(RELEASE_0173_ARM64_ASSETS.includes(darwinCodexAssetName('darwin-arm64')))
})

test('helper:只有 code-mode-host 与 responses-api-proxy;落盘名不带三元组与扩展名', () => {
  const helpers = darwinHelperBinaries('darwin-arm64')
  assert.deepEqual(helpers, [
    {
      assetName: 'codex-code-mode-host-aarch64-apple-darwin.tar.gz',
      innerName: 'codex-code-mode-host-aarch64-apple-darwin',
      fileName: 'codex-code-mode-host',
    },
    {
      assetName: 'codex-responses-api-proxy-aarch64-apple-darwin.tar.gz',
      innerName: 'codex-responses-api-proxy-aarch64-apple-darwin',
      fileName: 'codex-responses-api-proxy',
    },
  ])
  for (const helper of helpers) assert.ok(RELEASE_0173_ARM64_ASSETS.includes(helper.assetName))
})

test('守卫:0.173.0 的真实资产清单里没有「未登记」的 darwin helper', () => {
  assert.deepEqual(findUnlistedDarwinBinaries(RELEASE_0173_ARM64_ASSETS, 'darwin-arm64'), [])
})

test('守卫:上游新增一个 codex-* helper 时报出来(而不是等到用户机器上「找不到文件」)', () => {
  const withNew = [...RELEASE_0173_ARM64_ASSETS, 'codex-new-helper-aarch64-apple-darwin.tar.gz']
  assert.deepEqual(findUnlistedDarwinBinaries(withNew, 'darwin-arm64'), ['codex-new-helper-aarch64-apple-darwin.tar.gz'])
})

test('守卫:只看当前架构,别的架构新增的 helper 不会让 arm64 构建失败', () => {
  const withIntel = [...RELEASE_0173_ARM64_ASSETS, 'codex-new-helper-x86_64-apple-darwin.tar.gz']
  assert.deepEqual(findUnlistedDarwinBinaries(withIntel, 'darwin-arm64'), [])
  assert.deepEqual(findUnlistedDarwinBinaries(withIntel, 'darwin-x64'), ['codex-new-helper-x86_64-apple-darwin.tar.gz'])
})

test('守卫:不会把 `codex-package` / `codex-symbols` 之类的打包变体当成 helper', () => {
  const names = [
    'codex-package-aarch64-apple-darwin.tar.gz',
    'codex-provisioned-package-aarch64-apple-darwin.tar.gz',
    'codex-symbols-aarch64-apple-darwin.tar.gz',
    'codex-app-server-package-aarch64-apple-darwin.tar.gz',
    'codex-exec-server-aarch64-apple-darwin.tar.gz',
  ]
  assert.deepEqual(findUnlistedDarwinBinaries(names, 'darwin-arm64'), [])
})
