import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isHtml } from '../../shared/agentBrowser'
import { assertContained, TEXT_READ_LIMIT } from '../file-explorer/fsIpc'
import { serveMedia } from '../file-explorer/protocolHandler'

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
}

// Only this tab's isolated partition handles this scheme. Never expose file:// or
// the desktop app's local-file:// protocol to authored documents.
export async function localPreview(file: string, expected?: number) {
  if (!path.isAbsolute(file) || !isHtml(file)) throw new Error('请选择工作区中的 HTML 文件')
  const entry = await fs.realpath(file)
  await assertContained(entry)
  const root = path.dirname(entry)
  const info = await fs.stat(entry)
  if (!info.isFile() || !isHtml(entry) || info.size > TEXT_READ_LIMIT) throw new Error('仅支持 10 MB 以内的 HTML 文件')
  if (expected !== undefined && expected !== info.mtimeMs) throw new Error('文件已更新，请打开当前文件')
  const url = 'cat-preview://document/' + encodeURIComponent(path.basename(entry))
  const read = async (request: Request): Promise<Response> => {
    try {
      const target = new URL(request.url)
      if (request.method !== 'GET' || target.host !== 'document' || target.protocol !== 'cat-preview:') {
        return new Response(null, { status: 403 })
      }
      const name = decodeURIComponent(target.pathname.slice(1))
      if (/[\\:\0]/.test(name) || name.split('/').some(part => part.startsWith('.'))) {
        return new Response(null, { status: 403 })
      }
      const real = await fs.realpath(path.resolve(root, name))
      const rel = path.relative(root, real)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return new Response(null, { status: 403 })
      await assertContained(real)
      const ext = path.extname(real).toLowerCase()
      if (/^\.(mp4|webm|mov|m4v|mp3|wav|ogg|m4a|aac|flac)$/.test(ext)) {
        return await serveMedia(real, request.headers.get('range'))
      }
      if (!mime[ext] || (isHtml(real) && real !== entry)) return new Response(null, { status: 403 })
      const stat = await fs.stat(real)
      if (!stat.isFile() || stat.size > (real === entry ? TEXT_READ_LIMIT : 32 * 1024 * 1024)) {
        return new Response(null, { status: 413 })
      }
      if (real === entry && expected !== undefined && stat.mtimeMs !== expected) return new Response(null, { status: 409 })
      const content = await fs.readFile(real)
      return new Response(new Uint8Array(content), { headers: {
        'Content-Type': mime[ext], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  }
  return { url, read, mtime: info.mtimeMs }
}
