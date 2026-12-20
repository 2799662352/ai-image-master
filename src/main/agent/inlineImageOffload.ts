/**
 * Codex Responses 图片转存。每次请求读取当前存储线路，按桶隔离缓存与在途上传。
 * 国内 COS 使用 image-history/cn/，国外 R2 仍走 HEAD 去重和条件 PUT。
 * 不压缩原图。上传失败时保留内嵌图片，绝不向另一个桶重传。
 */

import crypto from 'node:crypto'
import {
  COS_CN_BUCKET,
  COS_CN_REGION,
  rewriteCosCnIsolatedKey,
  type AssetStorageRegion,
} from '../../shared/assetStorageRegion'
import { supportsRemoteImageUrl } from '../../shared/modelSettings'
import { getAssetStorageRegion } from '../services/assetStorageRegion'
import {
  buildContentAddressedR2Key,
  uploadContentAddressedBufferToR2Assets,
  type ContentAddressedR2UploadResult,
} from '../services/r2/assetsUploadClient'

type JsonObject = Record<string, unknown>

const DEFAULT_MIN_BYTES = 4 * 1024 // 4 KB 以下小图标没必要走网络
const DEFAULT_MAX_BYTES = 90 * 1024 * 1024 // 低于 Worker 95 MB 单次 PUT 上限
const DEFAULT_MAX_CONCURRENCY = 4
const DEFAULT_TIMEOUT_MS = 25_000
const DEFAULT_CACHE_MAX_ENTRIES = 4096
const DEFAULT_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 天，按存储线路隔离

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
  region: AssetStorageRegion
  body: Buffer
  contentType: string
  sha256Hex: string
  signal?: AbortSignal
}) => Promise<ContentAddressedR2UploadResult>

// Only the desktop COS route needs the Electron credential module.
const uploadOriginal: InlineImageUploader = async ({ region, ...opts }) => {
  if (region === 'r2-global') return uploadContentAddressedBufferToR2Assets(opts)
  const { uploadBufferToCos } = await import('../services/tencent/cosClient')
  const key = rewriteCosCnIsolatedKey(COS_CN_BUCKET, buildContentAddressedR2Key(opts.sha256Hex, opts.contentType))
  const url = await uploadBufferToCos({
    bucket: COS_CN_BUCKET,
    region: COS_CN_REGION,
    key,
    body: opts.body,
    contentType: opts.contentType,
  }, opts.signal)
  return { key, url, deduplicated: false }
}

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

// A shared STS lookup or another request's in-flight upload may outlive this
// turn. Stop waiting on our own signal without cancelling someone else's work.
async function waitForUpload<T>(upload: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let abort: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([upload, cancelled])
  } finally {
    signal.removeEventListener('abort', abort!)
  }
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
 * 进程共享，存储线路在每次请求开始时确定。
 */
export function createInlineImageOffloader(
  options: InlineImageOffloaderOptions = {},
): InlineImageOffloader {
  const uploader = options.uploader ?? uploadOriginal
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

    const region = getAssetStorageRegion()
    const cacheKey = (digest: string): string => `${region}:${digest}`
    const encodedCacheKey = (slot: ImageSlot): string =>
      cacheKey(crypto.createHash('sha256').update(slot.rawUrl).digest('hex'))

    interface PendingUpload {
      digest: string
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

      const encodedKey = encodedCacheKey(slot)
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
      const cachedContentUrl = contentCache.get(cacheKey(digest))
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
              const key = cacheKey(item.digest)
              let promise = inFlightByDigest.get(key)
              let coalesced = false
              if (promise) {
                coalesced = true
              } else {
                promise = uploader({
                  region,
                  body: item.buffer,
                  contentType: item.mimeType,
                  sha256Hex: item.digest,
                  signal: budget.signal,
                })
                inFlightByDigest.set(key, promise)
                const cleanupInFlight = (): void => {
                  if (inFlightByDigest.get(key) === promise) {
                    inFlightByDigest.delete(key)
                  }
                }
                promise.then(cleanupInFlight, cleanupInFlight)
              }

              const result = await waitForUpload(promise, budget.signal)
              contentCache.set(key, result.url)
              for (const slot of item.slots) {
                encodedCache.set(encodedCacheKey(slot), result.url)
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
                `[bridge] ${region} 无损内联图片转存失败，保留原 base64 (${item.mimeType}, ${item.buffer.byteLength}B):`,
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
          `[bridge] ${region} 原图无损转存 (${model}): 转存 ${offloaded} 张（去重 ${deduplicated}，失败回退 ${failed}，缩减请求体 ${freedKb} KB）`,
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
