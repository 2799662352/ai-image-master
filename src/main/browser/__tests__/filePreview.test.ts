// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { setFsAllowedRoots } from '../../file-explorer/fsIpc'
import { filePreview } from '../filePreview'

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-file-browser-'))
  setFsAllowedRoots([root])
})
afterEach(async () => {
  setFsAllowedRoots([])
  await fs.rm(root, { recursive: true, force: true })
})

async function open(name: string, data: string | Uint8Array) {
  const file = path.join(root, name)
  await fs.writeFile(file, data)
  const preview = await filePreview(file, (await fs.stat(file)).mtimeMs)
  const get = (uri = preview.url, range?: string) =>
    preview.read(new Request(uri, { headers: range ? { Range: range } : {} }))
  return { file, get, url: preview.url, resource: new URL('/content', preview.url).href }
}

describe('standalone browser documents', () => {
  it('renders Markdown tables without remote content, and JSON and code as readable text', async () => {
    const md = await open('分镜稿.md', '# 片名\n\n| 镜头 |\n| --- |\n| 01 |\n\n![cover](https://example.org/a.jpg)')
    const html = await (await md.get()).text()
    expect(html).toContain('<h1>片名</h1>')
    expect(html).toContain('<table>')
    expect(html).not.toContain('https://example.org')
    const json = await open('data.json', '{"shot":3}')
    expect(await (await json.get()).text()).toContain('\n  "shot": 3')
    const code = await open('demo.tsx', 'const div = <div>TEXT</div>')
    expect(await (await code.get()).text()).toContain('&lt;div&gt;TEXT&lt;/div&gt;')
  })

  it.each([['封面.JPG', 'image/jpeg'], ['音轨.wav', 'audio/wav'], ['片头.mp4', 'video/mp4']])(
    'streams only the requested resource for %s', async (name, mime) => {
      const { get, resource, url } = await open(name, Uint8Array.of(1, 2, 3, 4))
      expect(await (await get()).text()).toContain('src="/content"')
      const res = await get(resource, 'bytes=1-2')
      expect(res.status).toBe(206)
      expect(res.headers.get('Content-Type')).toBe(mime)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(Uint8Array.of(2, 3))
      expect((await get(new URL('other.md', url).href)).ok).toBe(false)
      setFsAllowedRoots([])
      expect((await get(resource)).ok).toBe(false)
    },
  )

  it('serves PDFs inline with range support', async () => {
    const pdf = await open('一页.pdf', '%PDF-1.4')
    const res = await pdf.get(pdf.url, 'bytes=0-3')
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(await res.text()).toBe('%PDF')
  })

  it('lists a ZIP without extracting it, and explains unknown binaries', async () => {
    const zip = new JSZip()
    zip.file('分镜/scene-01.txt', 'document content')
    const doc = await open('提案.zip', await zip.generateAsync({ type: 'uint8array' }))
    const html = await (await doc.get()).text()
    expect(html).toContain('分镜/scene-01.txt')
    expect(html).not.toContain('document content')
    expect(await fs.readdir(root)).toEqual(['提案.zip'])
    const binary = await open('data.bin', Uint8Array.of(0, 1))
    expect(await (await binary.get()).text()).toContain('二进制格式')
    await fs.writeFile(binary.file, 'changed')
    expect((await binary.get()).status).toBe(409)
  })
})
