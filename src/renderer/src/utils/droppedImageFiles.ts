import {
  parseChatMediaDrop,
  parseFileDrop,
} from '../features/file-explorer/dragHelpers'
import { externalImageUrlFromText } from '../features/video-workbench/externalImageUrl'
import { stripCosThumb } from './cosThumb'

export type DroppedImageTarget =
  | { kind: 'chatMedia'; url?: string; localPath?: string; name: string; mime?: string }
  | { kind: 'localPaths'; paths: string[] }
  | { kind: 'files'; files: File[] }
  | { kind: 'url'; url: string }

/**
 * 统一解析生图参考图区收到的拖放载荷:
 *  1. 聊天栏媒体(`application/x-catimation-chat-media`)—— 始终是原图而非 512px 缩略图
 *  2. 系统文件(`dataTransfer.files`)
 *  3. 左侧文件栏路径(`application/x-catimation-file-paths`)
 *  4. 浏览器外链(`text/uri-list` / `text/plain`)—— 兜底剥离 `?imageMogr2/...`
 */
export function extractDroppedImageTarget(dt: DataTransfer): DroppedImageTarget | null {
  const chatMedia = parseChatMediaDrop(dt)
  if (chatMedia) {
    if (chatMedia.kind !== 'image') return null
    const clean = stripCosThumb(chatMedia.uri)
    const url = /^https?:\/\//i.test(clean) ? clean : undefined
    if (!url && !chatMedia.localPath) return null
    return {
      kind: 'chatMedia',
      url,
      localPath: chatMedia.localPath,
      name: chatMedia.name,
      mime: chatMedia.mime,
    }
  }

  const files = Array.from(dt.files ?? [])
  if (files.length > 0) return { kind: 'files', files }

  const localPaths = parseFileDrop(dt)
  if (localPaths.length > 0) return { kind: 'localPaths', paths: localPaths }

  const rawUrl = externalImageUrlFromText(
    dt.getData('text/uri-list') || dt.getData('text/plain'),
  )
  if (rawUrl) return { kind: 'url', url: stripCosThumb(rawUrl) }

  return null
}

function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64)
  const buf = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

interface ReadThumbBridge {
  readThumb?: (
    p: string,
  ) => Promise<{ ok: true; base64: string; mime: string } | { ok: false; reason: string }>
}

/**
 * 把本地图片路径经主进程 `attachments.readThumb`(读原图全分辨率字节)还原成 `File`,
 * 让生图参考图区复用既有上传/压缩管线。
 */
export async function localImagePathsToFiles(paths: readonly string[]): Promise<File[]> {
  const readThumb = (
    window as unknown as { electronAPI?: { attachments?: ReadThumbBridge } }
  ).electronAPI?.attachments?.readThumb
  if (!readThumb) return []

  const out: File[] = []
  for (const p of paths) {
    try {
      const res = await readThumb(p)
      if (!res?.ok || !res.base64) continue
      const mime = res.mime || 'image/png'
      if (!mime.startsWith('image/')) continue
      const name = p.split(/[\\/]/).pop() || 'image.png'
      out.push(new File([base64ToUint8Array(res.base64)], name, { type: mime }))
    } catch {
      // 跳过读不出的路径
    }
  }
  return out
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
}

/**
 * 拉取远程原图 URL 为 `File`(给要求 base64 inline 的模型或只吃 `File` 的组件用)。
 * 跨域或网络失败时返回 null,由调用方决定是否降级为 URL 参考图。
 */
export async function fetchRemoteImageAsFile(
  url: string,
  fallbackName?: string,
): Promise<File | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    const mime = (blob.type || '').split(';')[0].trim().toLowerCase()
    if (!mime.startsWith('image/')) return null
    let name = fallbackName?.trim()
    if (!name) {
      try {
        name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '')
      } catch {
        name = ''
      }
    }
    if (!name) name = `image${MIME_TO_EXT[mime] ?? '.png'}`
    return new File([blob], name, { type: mime })
  } catch {
    return null
  }
}
