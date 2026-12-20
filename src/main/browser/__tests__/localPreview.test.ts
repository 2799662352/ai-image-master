// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setFsAllowedRoots } from '../../file-explorer/fsIpc'
import { localPreview } from '../localPreview'
import { contentBounds } from '../agentBrowser'
import { webAddress } from '../../../shared/agentBrowser'

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-preview-'))
  setFsAllowedRoots([root])
})
afterEach(async () => {
  setFsAllowedRoots([])
  await fs.rm(root, { recursive: true, force: true })
})

describe('preview scope', () => {
  it('serves a local page and its relative resources, rejects stale versions and revocation', async () => {
    const file = path.join(root, '第 2 镜.html')
    await fs.writeFile(file, '<link rel="stylesheet" href="styles.css">')
    await fs.writeFile(path.join(root, 'styles.css'), 'p{padding:0}')
    await fs.writeFile(path.join(root, 'notes.md'), 'notes')
    const preview = await localPreview(file)
    const doc = await preview.read(new Request(preview.url))
    expect(await doc.text()).toContain('styles.css')
    expect(doc.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    const css = new Request(new URL('styles.css', preview.url))
    expect(await (await preview.read(css)).text()).toBe('p{padding:0}')
    expect((await preview.read(new Request(new URL('notes.md', preview.url)))).ok).toBe(false)
    await expect(localPreview(file, 0)).rejects.toThrow('已更新')
    setFsAllowedRoots([])
    expect((await preview.read(css)).ok).toBe(false)
  })

  it('uses display zoom and clips to the host content bounds', () => {
    expect(contentBounds({ x: 10, y: 50, width: 500, height: 500 }, 1.5, [500, 600]))
      .toEqual({ x: 15, y: 75, width: 485, height: 525 })
    for (const zoom of [1, 1.25, 1.5]) {
      const box = contentBounds({ x: 88, y: 24, width: 400, height: 200 }, zoom, [1300, 900])
      expect(box).toEqual({ x: 88 * zoom, y: 24 * zoom, width: 400 * zoom, height: 200 * zoom })
    }
    expect(contentBounds({ x: 112.5, y: 0, width: 390, height: 580 }, 1, [615, 680]).width).toBe(390)
    expect(() => contentBounds({ x: 500, y: 0, width: 0, height: 0 }, 1, [100, 100])).toThrow()
  })

  it('accepts HTTP(S) and loopback only as web destinations', () => {
    expect(webAddress('localhost:3000')).toBe('http://localhost:3000/')
    expect(webAddress('127.0.0.1:4173/pitch')).toBe('http://127.0.0.1:4173/pitch')
    expect(webAddress('example.org')).toBe('https://example.org/')
    for (const target of ['file:///index.html', 'local-file:///a.png', 'data:text/plain,hi', 'https://a:b@site.test', 'javascript:void(0)']) {
      expect(webAddress(target)).toBeNull()
    }
  })
})
