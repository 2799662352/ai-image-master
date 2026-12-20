/**
 * Codex `/v1/responses` 出网内联图片无损转存器（Cloudflare R2 内容寻址最佳实践）。
 *
 * 背景：
 * - `codex.exe` 内部不允许直接传入远程 HTTP(S) 图片 URL（openai/codex#29417），
 *   每轮请求都会把本轮及历史所有图片编码成 `data:image/...;base64,...` 发往兼容代理。
 * - 多图或多轮对话下，base64 膨胀 ~33% 会把单个请求撑爆上游 413 Payload Too Large。
 *
 * 做法：
 * - 在本机 Responses 兼容代理转发上游之前，对支持远程 URL 的模型将大体积内联图片
 *   无损上传到 Cloudflare R2（`assets.catimation.com`），不压缩、不改像素、不丢清晰度；
 * - 对象键固定为原始内容 SHA-256（无日期），先 `HEAD` 预检再 `PUT` + `If-None-Match: *`
 *   原子单次写入，配合 30 天两级进程内存缓存与在途去重，同一张图跨天/跨设备零重复上传；
 * - 已知仅收 base64 或纯文本的模型（如 `deepseek-v4.1-flash-abliterated-fast`、
 *   `qwen4-35b-a3b-uncensored`、`GLM-5.3-Uncensored`）直接跳过、原样透传；
 * - 全链路 fail-open：任何网络/超时/Worker 错误仅留原 base64 并告警，绝不打断对话。
 *
 * 零 Electron 依赖，可在纯 Node 单元测试与主进程安全复用。
 */

import crypto from 'node:crypto'
import { supportsRemoteImageUrl } from '../../shared/modelSettings'
import {
  uploadContentAddressedBufferToR2Assets,
  type ContentAddressedR2UploadResult,
} from '../services/r2/assetsUploadClient'

type JsonObject = Record<string, unknown>

const DEFAULT_MIN_BYTES = 4 * 1024 // 4 KB 以下小图标没必要走网络
const DEFAULT_MAX_BYTES = 90 * 1024 * 1024 // 低于 Worker 95 MB 单次 PUT 上限
const DEFAULT_MAX_CONCURRENCY = 4
const DEFAULT_TIMEOUT_MS = 25_000
const DEFAULT_CACHE_MAX_ENTRIES = 4096
const DEFAULT_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 天（R2 对象本身永久保存，内存缓存过期后仍走 HEAD 秒级去重）

const ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'image/heic',
  'image/heif',
])

export interface ParsedImageDataUrl {
  mimeType: string
  base64Payload: string
  estimatedDecodedBytes: number
}

/**
 * 严格解析 `data:image/<subtype>[;params];base64,<payload>`。
 * 非白名单图片 MIME 或非 base64 一律返回 null，原样保留。
 */
export function parseImageDataUrl(raw: string): ParsedImageDataUrl | null {
  if (!raw.startsWith('data:image/') && !raw.startsWith('DATA:IMAGE/')) {
    if (!raw.slice(0, 11).toLowerCase().startsWith('data:image/')) return null
  }
  const commaIdx = raw.indexOf(',')
  if (commaIdx <= 11 || commaIdx >= raw.length - 1) return null
  const header = raw.slice(5, commaIdx)
  const parts = header.split(';')
  const mimeRaw = parts[0]?.trim().toLowerCase() ?? ''
  if (!ALLOWED_IMAGE_MIMES.has(mimeRaw)) return null
  const hasBase64 = parts.slice(1).some((p) => p.trim().toLowerCase() === 'base64')
  if (!hasBase64) return null

  const base64Payload = raw.slice(commaIdx + 1)
  if (!base64Payload) return null
  const mimeType = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw
  const trimmedLen = base64Payload.length
  const padding = base64Payload.endsWith('==') ? 2 : base64Payload.endsWith('=') ? 1 : 0
  const estimatedDecodedBytes = Math.max(0, Math.floor((trimmedLen * 3) / 4) - padding)

  return { mimeType, base64Payload, estimatedDecodedBytes }
}

interface ImageSlot {
  rawUrl: string
  parsed: ParsedImageDataUrl
  applyUrl: (url: string) => void
}

function collectImageSlots(value: unknown, out: ImageSlot[]): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) {
      collectImageSlots(item, out)
    }
    return
  }

  const obj = value as JsonObject
  if (obj.type === 'input_image' && typeof obj.image_url === 'string') {
    const parsed = parseImageDataUrl(obj.image_url)
    if (parsed) {
      out.push({
        rawUrl: obj.image_url,
        parsed,
        applyUrl: (url) => {
          obj.image_url = url
        },
      })
    }
    return
  }

  if (obj.type === 'image_url' && obj.image_url && typeof obj.image_url === 'object' && !Array.isArray(obj.image_url)) {
    const imageUrlObj = obj.image_url as JsonObject
    if (typeof imageUrlObj.url === 'string') {
      const parsed = parseImageDataUrl(imageUrlObj.url)
      if (parsed) {
        out.push({
          rawUrl: imageUrlObj.url,
          parsed,
          applyUrl: (url) => {
            imageUrlObj.url = url
          },
        })
      }
    }
    return
  }

  if (Array.isArray(obj.content)) {
    collectImageSlots(obj.content, out)
  }
  if (Array.isArray(obj.output)) {
    collectImageSlots(obj.output, out)
  }
}

interface CacheEntry {
  url: string
  expiresAt: number
}

class BoundedTtlCache {
  private readonly map = new Map<string, CacheEntry>()

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number,
  ) {}

  get(key: string): string | undefined {
    const entry = this.map.get(key)
    if (!entry) return undefined
    if (this.now() >= entry.expiresAt) {
      this.map.delete(key)
      return undefined
    }
    return entry.url
  }

  set(key: string, url: string): void {
    const now = this.now()
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      for (const [k, v] of this.map) {
        if (now >= v.expiresAt) this.map.delete(k)
      }
      if (this.map.size >= this.maxEntries) {
        const oldestKey = this.map.keys().next().value
        if (oldestKey !== undefined) this.map.delete(oldestKey)
      }
    }
    this.map.set(key, { url, expiresAt: now + this.ttlMs })
  }
}

export type InlineImageUploader = (opts: {
  body: Buffer
  contentType: string
  sha256Hex: string
  signal?: AbortSignal
}) => Promise<ContentAddressedR2UploadResult>

export interface InlineImageOffloadResult {
  offloaded: number
  deduplicated: number
  failed: number
  skippedModel: boolean
  freedBytes: number
  /** Undo only this request's replacements. Never expose original images to the shared cache or summary. */
  restoreInlineImages?: () => void
}

export interface InlineImageOffloaderOptions {
  uploader?: InlineImageUploader
  minBytes?: number
  maxBytes?: number
  maxConcurrency?: number
  timeoutMs?: number
  cacheMaxEntries?: number
  cacheTtlMs?: number
  now?: () => number
  onSummary?: (summary: InlineImageOffloadResult & { model: string }) => void
}

export type InlineImageOffloader = (
  body: JsonObject,
  signal?: AbortSignal,
) => Promise<InlineImageOffloadResult>

function isOffloadDisabledByEnv(): boolean {
  return (
    process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD === '1'
    || process.env.CATIMATION_DISABLE_R2_ASSETS === '1'
  )
}

function createBudgetSignal(outerSignal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal
  cleanup: () => void
} {
  const ctrl = new AbortController()
  const onOuterAbort = (): void => ctrl.abort(outerSignal?.reason)
  if (outerSignal) {
    if (outerSignal.aborted) {
      ctrl.abort(outerSignal.reason)
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
  }
  const timer = setTimeout(() => {
    ctrl.abort(new Error(`inline image offload exceeded ${timeoutMs}ms budget`))
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer)
      outerSignal?.removeEventListener('abort', onOuterAbort)
    },
  }
}

/**
 * 创建进程级可复用的 R2 无损内联图片转存器（共享 30 天两级缓存与在途并发去重）。
 */
export function createR2InlineImageOffloader(
  options: InlineImageOffloaderOptions = {},
): InlineImageOffloader {
  const uploader: InlineImageUploader = options.uploader ?? ((opts) => uploadContentAddressedBufferToR2Assets(opts))
  const minBytes = options.minBytes ?? DEFAULT_MIN_BYTES
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? (() => Date.now())
  const cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS

  const encodedCache = new BoundedTtlCache(cacheMaxEntries, cacheTtlMs, now)
  const contentCache = new BoundedTtlCache(cacheMaxEntries, cacheTtlMs, now)
  const inFlightByDigest = new Map<string, Promise<ContentAddressedR2UploadResult>>()

  return async function offloadInlineImages(
    body: JsonObject,
    outerSignal?: AbortSignal,
  ): Promise<InlineImageOffloadResult> {
    const empty: InlineImageOffloadResult = {
      offloaded: 0,
      deduplicated: 0,
      failed: 0,
      skippedModel: false,
      freedBytes: 0,
    }
    if (isOffloadDisabledByEnv()) return empty

    const model = typeof body.model === 'string' ? body.model : ''
    if (!supportsRemoteImageUrl(model)) {
      return { ...empty, skippedModel: true }
    }

    const slots: ImageSlot[] = []
    if (Array.isArray(body.input)) {
      collectImageSlots(body.input, slots)
    } else if (Array.isArray(body.messages)) {
      collectImageSlots(body.messages, slots)
    }
    if (slots.length === 0) return empty

    interface PendingUpload {
      digest: string
      encodedKey: string
      mimeType: string
      buffer: Buffer
      slots: ImageSlot[]
    }

    let offloaded = 0
    let deduplicated = 0
    let failed = 0
    let freedBytes = 0

    const pendingByDigest = new Map<string, PendingUpload>()

    for (const slot of slots) {
      if (slot.parsed.estimatedDecodedBytes < minBytes || slot.parsed.estimatedDecodedBytes > maxBytes) {
        continue
      }

      const encodedKey = crypto.createHash('sha256').update(slot.rawUrl).digest('hex')
      const cachedEncodedUrl = encodedCache.get(encodedKey)
      if (cachedEncodedUrl) {
        slot.applyUrl(cachedEncodedUrl)
        offloaded += 1
        deduplicated += 1
        freedBytes += Math.max(0, slot.rawUrl.length - cachedEncodedUrl.length)
        continue
      }

      const buffer = Buffer.from(slot.parsed.base64Payload, 'base64')
      if (buffer.byteLength < minBytes || buffer.byteLength > maxBytes) {
        continue
      }

      const digest = crypto.createHash('sha256').update(buffer).digest('hex')
      const cachedContentUrl = contentCache.get(digest)
      if (cachedContentUrl) {
        encodedCache.set(encodedKey, cachedContentUrl)
        slot.applyUrl(cachedContentUrl)
        offloaded += 1
        deduplicated += 1
        freedBytes += Math.max(0, slot.rawUrl.length - cachedContentUrl.length)
        continue
      }

      const existing = pendingByDigest.get(digest)
      if (existing) {
        existing.slots.push(slot)
      } else {
        pendingByDigest.set(digest, {
          digest,
          encodedKey,
          mimeType: slot.parsed.mimeType,
          buffer,
          slots: [slot],
        })
      }
    }

    const queue = Array.from(pendingByDigest.values())
    if (queue.length > 0) {
      const budget = createBudgetSignal(outerSignal, timeoutMs)
      try {
        let cursor = 0
        const worker = async (): Promise<void> => {
          while (cursor < queue.length) {
            const item = queue[cursor++]
            if (budget.signal.aborted) {
              failed += item.slots.length
              continue
            }
            try {
              let promise = inFlightByDigest.get(item.digest)
              let coalesced = false
              if (promise) {
                coalesced = true
              } else {
                promise = uploader({
                  body: item.buffer,
                  contentType: item.mimeType,
                  sha256Hex: item.digest,
                  signal: budget.signal,
                })
                inFlightByDigest.set(item.digest, promise)
                const cleanupInFlight = (): void => {
                  if (inFlightByDigest.get(item.digest) === promise) {
                    inFlightByDigest.delete(item.digest)
                  }
                }
                promise.then(cleanupInFlight, cleanupInFlight)
              }

              const result = await promise
              contentCache.set(item.digest, result.url)
              for (const slot of item.slots) {
                const slotEncodedKey = crypto.createHash('sha256').update(slot.rawUrl).digest('hex')
                encodedCache.set(slotEncodedKey, result.url)
                slot.applyUrl(result.url)
                offloaded += 1
                freedBytes += Math.max(0, slot.rawUrl.length - result.url.length)
              }
              if (coalesced || result.deduplicated) {
                deduplicated += item.slots.length
              } else if (item.slots.length > 1) {
                deduplicated += item.slots.length - 1
              }
            } catch (err) {
              failed += item.slots.length
              console.warn(
                `[bridge] R2 无损内联图片转存失败，保留原 base64 (${item.mimeType}, ${item.buffer.byteLength}B):`,
                err instanceof Error ? err.message : String(err),
              )
            }
          }
        }

        const workerCount = Math.min(maxConcurrency, queue.length)
        await Promise.all(Array.from({ length: workerCount }, () => worker()))
      } finally {
        budget.cleanup()
      }
    }

    const summary: InlineImageOffloadResult = {
      offloaded,
      deduplicated,
      failed,
      skippedModel: false,
      freedBytes,
    }
    if (offloaded > 0 || failed > 0) {
      if (options.onSummary) {
        options.onSummary({ ...summary, model })
      } else {
        const freedKb = Math.round(freedBytes / 1024)
        console.info(
          `[bridge] R2 原图无损转存 (${model}): 转存 ${offloaded} 张（去重 ${deduplicated}，失败回退 ${failed}，缩减请求体 ${freedKb} KB）`,
        )
      }
    }
    if (!offloaded) return summary
    // Never share the fallback across requests, even for a cached or deduplicated URL.
    return {
      ...summary,
      restoreInlineImages: () => {
        for (const slot of slots) slot.applyUrl(slot.rawUrl)
      },
    }
  }
}
