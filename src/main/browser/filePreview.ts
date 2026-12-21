import { promises as fs } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { assertContained, TEXT_READ_LIMIT } from '../file-explorer/fsIpc'
import { serveMedia } from '../file-explorer/protocolHandler'

const images = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.jfif', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'], ['.gif', 'image/gif'], ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'], ['.ico', 'image/x-icon'], ['.apng', 'image/apng'],
])
const video = /^\.(mp4|webm|mov|m4v|mkv|avi|ogv|ogg)$/
const audio = /^\.(mp3|wav|m4a|aac|flac|oga|opus|weba)$/
const maxZipBytes = 32 * 1024 * 1024
const maxMarkdownBytes = 512 * 1024
const safeHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'",
}
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const style = [
  ':root{color-scheme:light dark;font:15px/1.75 system-ui,sans-serif}',
  'body{margin:0;overflow-wrap:anywhere;background:light-dark(#f7f7f4,#18181b);color:light-dark(#26251e,#e4e4e7)}',
  'article{max-width:860px;margin:auto;padding:clamp(16px,5vw,48px)}',
  'h1,h2,h3{font-weight:500;line-height:1.35}h1{font-size:26px}h2{font-size:22px}',
  'pre,code{font:13px/1.65 "JetBrains Mono",Consolas,monospace}pre{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}',
  'article pre{padding:16px;border-radius:8px;background:light-dark(#efeee8,#27272a)}',
  'table{display:block;max-width:100%;overflow:auto;border-collapse:collapse}th,td{border:1px solid light-dark(#cfcdc4,#52525b);padding:6px 12px}',
  'small,blockquote{color:light-dark(#5a5852,#a1a1aa)}blockquote{margin:12px 0;padding-left:16px;border-left:2px solid currentColor}',
  'main{height:100dvh;display:grid;place-items:center;background:#18181b}main img,main video{max-width:100%;max-height:100dvh;object-fit:contain}',
  'main audio{width:min(90%,520px)}li{margin-block:4px}',
].join('')

function documentPage(name: string, content: string) {
  return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escape(name) + '</title><style>' + style + '</style><body>' + content + '</body></html>', {
    headers: { ...safeHeaders, 'Content-Type': 'text/html; charset=utf-8' },
  })
}

function renderMarkdown(text: string) {
  // A single-file preview never fetches links or adjacent files.
  return renderToStaticMarkup(createElement(Markdown, {
    skipHtml: true, remarkPlugins: [gfm], children: text,
    components: {
      a: ({ children }) => createElement('span', null, children),
      img: ({ alt }) => createElement('span', null, alt || '图片'),
    },
  }))
}

async function renderFile(entry: string, ext: string, size: number, mtime: number) {
  const name = path.basename(entry)
  const article = (content: string) => documentPage(name, '<article>' + content + '</article>')
  const info = (reason: string) => article('<h1>' + escape(name) + '</h1><small>' +
    size.toLocaleString('zh-CN') + ' 字节 · ' + new Date(mtime).toLocaleString('zh-CN') + '</small><p>' +
    reason + '</p><p>点击上方「在文件查看器中打开」返回文件查看器。</p>')
  if (!size) return info('空文件')
  if (images.has(ext)) return documentPage(name, '<main><img alt="图片无法显示" src="/content"></main>')
  if (audio.test(ext) || video.test(ext)) {
    const tag = audio.test(ext) ? 'audio' : 'video'
    return documentPage(name, '<main><' + tag + ' controls preload="metadata" src="/content"></' + tag + '></main>')
  }
  if (ext === '.zip') {
    if (size > maxZipBytes) return info('压缩包超过 32 MB，未加载目录。')
    try {
      const zip = await JSZip.loadAsync(await fs.readFile(entry))
      const paths = Object.keys(zip.files)
      const summary = paths.length > 500 ? ' 项，显示前 500 项' : ' 项'
      return article('<h1>' + escape(name) + '</h1><small>' + paths.length + summary +
        ' · 仅显示目录，未解压</small><ul>' + paths.slice(0, 500).map(p => '<li>' + escape(p) + '</li>').join('') + '</ul>')
    } catch { return info('无法读取压缩包目录。') }
  }
  if (size > TEXT_READ_LIMIT) return info('当前格式超过 10 MB 的文本预览上限。')
  let text: string
  try {
    const bytes = await fs.readFile(entry)
    if (bytes.includes(0)) return info('当前二进制格式无法直接显示。')
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { return info('当前文件无法按 UTF-8 文本显示。') }
  if (/^\.(md|markdown|mdx)$/.test(ext)) {
    if (size <= maxMarkdownBytes) {
      try { return article(renderMarkdown(text)) } catch { /* fall back to source */ }
    }
    return article('<small>当前显示 Markdown 原文</small><pre>' + escape(text) + '</pre>')
  }
  if (ext === '.json' && size <= maxMarkdownBytes) {
    try { text = JSON.stringify(JSON.parse(text), null, 2) } catch { /* show original */ }
  }
  return article('<pre>' + escape(text) + '</pre>')
}

/** A separate single-document origin. HTML previews keep their own, narrower
 * resource list. A non-HTML tab can only request its selected file. */
export async function filePreview(file: string, expected?: number) {
  if (!path.isAbsolute(file)) throw new Error('请选择工作区文件')
  await assertContained(file)
  const entry = await fs.realpath(file)
  const info = await fs.stat(entry)
  if (!info.isFile()) throw new Error('请选择文件')
  if (expected !== undefined && expected !== info.mtimeMs) throw new Error('文件已更新，请打开当前文件')
  const ext = path.extname(entry).toLowerCase()
  const url = 'cat-preview://file/' + encodeURIComponent(path.basename(entry))
  const read = async (request: Request): Promise<Response> => {
    const resource = request.url === 'cat-preview://file/content' && (images.has(ext) || video.test(ext) || audio.test(ext))
    if (request.method !== 'GET' || (request.url !== url && !resource)) return new Response(null, { status: 403 })
    try {
      await assertContained(entry)
      const current = await fs.stat(entry)
      if (!current.isFile() || current.mtimeMs !== info.mtimeMs || current.size !== info.size) return new Response(null, { status: 409 })
      if (current.size && (resource || ext === '.pdf')) {
        const response = await serveMedia(entry, request.headers.get('range'))
        const mime = images.get(ext) ?? (ext === '.pdf' ? 'application/pdf' : undefined)
        if (mime) response.headers.set('Content-Type', mime)
        response.headers.set('Cache-Control', 'no-store')
        response.headers.set('X-Content-Type-Options', 'nosniff')
        if (ext === '.svg') response.headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
        return response
      }
      return await renderFile(entry, ext, current.size, current.mtimeMs)
    } catch {
      return new Response(null, { status: 404 })
    }
  }
  return { url, read, mtime: info.mtimeMs }
}
