import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { findFilesByName, matchesCodexVersion, menuHasEditShortcuts } from './mac-smoke.mjs'

test('codex version output must contain exactly the expected version token', () => {
  assert.equal(matchesCodexVersion('codex-cli 0.173.0\n', '0.173.0'), true)
  assert.equal(matchesCodexVersion('0.173.0', '0.173.0'), true)
  assert.equal(matchesCodexVersion('codex-cli 0.173.1', '0.173.0'), false)
  assert.equal(matchesCodexVersion('codex-cli 10.173.0', '0.173.0'), false)
  assert.equal(matchesCodexVersion('codex-cli 0.173.0-alpha.1', '0.173.0'), false)
  assert.equal(matchesCodexVersion('codex-cli 0x173y0', '0.173.0'), false)
  assert.equal(matchesCodexVersion('', '0.173.0'), false)
})

test('menuHasEditShortcuts needs every standard Edit role, in any case, in any submenu', () => {
  const edit = ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']
  assert.equal(menuHasEditShortcuts([{ label: 'Edit', submenuRoles: edit }]), true)
  assert.equal(
    menuHasEditShortcuts([
      { label: 'App', submenuRoles: ['about', 'quit'] },
      { label: 'Edit', submenuRoles: edit.map((role) => role.toUpperCase()) },
    ]),
    true,
  )
  for (const missing of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) {
    const roles = edit.filter((role) => role !== missing)
    assert.equal(menuHasEditShortcuts([{ label: 'Edit', submenuRoles: roles }]), false, missing)
  }
  assert.equal(menuHasEditShortcuts([]), false)
  assert.equal(menuHasEditShortcuts(null), false)
  assert.equal(menuHasEditShortcuts([{ label: 'Edit' }]), false)
})

test('findFilesByName finds nested files and respects the depth limit', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mac-smoke-test-'))
  try {
    const nested = path.join(root, 'node_modules', '@img', 'sharp-darwin-arm64', 'lib')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'sharp-darwin-arm64.node'), 'x')
    writeFileSync(path.join(nested, 'other.node'), 'x')
    const deep = path.join(root, 'a', 'b', 'c', 'd')
    mkdirSync(deep, { recursive: true })
    writeFileSync(path.join(deep, 'deep.node'), 'x')

    const hits = findFilesByName(root, 'sharp-darwin-arm64.node')
    assert.equal(hits.length, 1)
    assert.ok(hits[0].endsWith('sharp-darwin-arm64.node'))
    assert.deepEqual(findFilesByName(root, 'missing.node'), [])
    assert.equal(findFilesByName(root, 'deep.node', { maxDepth: 2 }).length, 0)
    assert.equal(findFilesByName(root, 'deep.node', { maxDepth: 6 }).length, 1)
    assert.deepEqual(findFilesByName(path.join(root, 'nope'), 'x'), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
