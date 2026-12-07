/**
 * Cloudflare R2 资产上传客户端 (`catimation-assets` → `https://assets.catimation.com`).
 *
 * 替代原腾讯云 COS `image-master-1345773498`（历史图片、视频/音频中转、视频封面）:
 * - 客户端请求发往自建 Cloudflare Worker (`https://upload.catimation.com`),
 *   Worker 侧写死前缀 `image-history/*` 与媒体 MIME 白名单, 绝不暴露账户密钥。
 * - ≤ 20 MB 走单次流式 `PUT /upload/<key>`; > 20 MB 走 16 MB 分片上传
 *   (`/multipart/create` → `/multipart/part` → `/multipart/complete`),
 *   支持最大 2 GB+ 视频且内存峰值仅 ~16 MB, 失败自动调 `/multipart/abort` 清理。
 * - 持久化缩略图: 传入 `picOperations` 时, 用主进程内置 `sharp` 生成
 *   `.thumb512.webp` / `.thumb1024.webp` 并随原图上传; 缩略图生成/上传失败
 *   非致命, 绝不拖垮原图上传。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import {
  PERSISTED_THUMB_SIZES,
  persistedThumbKey,
  type PicOperations,
  type PersistedThumbSize,
} from '../tencent/cosThumbRules'
import type { UploadStreamProgress } from '../tencent/cosClient'
import { COS_CN_BUCKET } from '../../../shared/assetStorageRegion'
import { getAssetStorageRegion } from '../assetStorageRegion'

export const R2_ASSETS_BUCKET = 'catimation-assets'
export const R2_ASSETS_HOST = 'assets.catimation.com'
export const R2_ASSETS_PUBLIC_BASE_URL = `https://${R2_ASSETS_HOST}`
export const R2_ASSETS_UPLOAD_BASE_URL = 'https://upload.catimation.com'

/**
 * 走 R2 资产桶的逻辑桶名集合。保留旧 COS 桶名 `image-master-1345773498` 是为了让
 * 全仓库既有调用点 (`main/index.ts`, `mediaRelay.ts`, `historyBucketTransfer.ts`,
 * `videoPoster.ts`) 在最小改动面下统一切流到 R2。
 */
export const R2_MIGRATED_BUCKETS: ReadonlySet<string> = new Set([
  'image-master-1345773498',
  R2_ASSETS_BUCKET,
])

/** 超过该阈值切换为 R2 分片上传 (单次 CF 请求上限 100 MB, 留足余量)。 */
export const R2_MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024
/** 分片大小: 16 MB (R2 要求非尾片 ≥ 5 MiB; Worker 单片上限 64 MB)。 */
export const R2_MULTIPART_PART_SIZE_BYTES = 16 * 1024 * 1024
/** 单次 HTTP 请求超时。 */
const REQUEST_TIMEOUT_MS = 120_000
/** 整个分片上传默认总时长保险丝。 */
const DEFAULT_HARD_TIMEOUT_MS = 10 * 60 * 1000
/** 持久化缩略图单张超时 (缩略图一般 20–100 KB, 不拖慢主流程)。 */
const THUMB_UPLOAD_TIMEOUT_MS = 30_000
/** 单张缩略图 WebP 质量 (与原数据万象规则 `quality/85` 一致)。 */
const THUMB_WEBP_QUALITY = 85

/**
 * 判断某次 `uploadBufferToBucket` / `uploadStreamToBucket` 是否改走 Cloudflare R2:
 * - 显式目标桶 `catimation-assets`(例如给已有 R2 视频生成封面)始终走 R2;
 * - 逻辑资产桶 `image-master-1345773498` 根据用户在设置页选择的存储线路分流:
 *   `'r2-global'` → 走 R2, `'cos-cn'`(默认) → 走腾讯云 COS;
 * - 环境变量 `CATIMATION_DISABLE_R2_ASSETS=1` 保留作应急强制回落开关。
 */
export function isR2MigratedBucket(bucket: string): boolean {
  if (process.env.CATIMATION_DISABLE_R2_ASSETS === '1') return false
  if (bucket === R2_ASSETS_BUCKET) return true
  if (bucket === COS_CN_BUCKET) return getAssetStorageRegion() === 'r2-global'
  return false
}

export function isR2AssetsUrl(raw: string | undefined): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return false
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && u.hostname.toLowerCase() === R2_ASSETS_HOST
  } catch {
    return false
  }
}

export function resolveR2UploadBaseUrl(): string {
  return (process.env.CATIMATION_R2_UPLOAD_BASE_URL || R2_ASSETS_UPLOAD_BASE_URL).replace(/\/+$/, '')
}

export function resolveR2PublicBaseUrl(): string {
  return (process.env.CATIMATION_R2_PUBLIC_BASE_URL || R2_ASSETS_PUBLIC_BASE_URL).replace(/\/+$/, '')
}

/**
 * 带 `statusCode` / `code` 的错误类, 兼容 `cosErrors.ts` 的 `describeCosError`
 * 与 `isRetryableCosError` (408/429/5xx 与网络错误自动重试, 400/403/413 终态)。
 */
export class R2UploadError extends Error {
  statusCode?: number
  code?: string
  override cause?: unknown

  constructor(message: string, opts?: { statusCode?: number; code?: string; cause?: unknown }) {
    super(message)
    this.name = 'R2UploadError'
    this.statusCode = opts?.statusCode
    this.code = opts?.code
    this.cause = opts?.cause
  }
}

export type FetchLike = typeof fetch

export type ThumbGenerator = (
  input: Buffer | string,
  size: PersistedThumbSize,
) => Promise<Buffer | null>

export interface R2UploadDeps {
  fetchImpl?: FetchLike
  uploadBaseUrl?: string
  publicBaseUrl?: string
  multipartThresholdBytes?: number
  partSizeBytes?: number
  requestTimeoutMs?: number
  generateThumb?: ThumbGenerator
}

let sharpLoaderPromise: Promise<any | null> | null = null

async function loadSharp(): Promise<any | null> {
  if (!sharpLoaderPromise) {
    sharpLoaderPromise = import('sharp')
      .then((m) => m.default ?? m)
      .catch(() => null)
  }
  return sharpLoaderPromise
}

/**
 * 用本机 `sharp` 把图片缩成 `edge x edge>` (fit: inside, 不放大) 的 WebP。
 * 与原数据万象规则 `imageMogr2/thumbnail/${edge}x${edge}>/format/webp/quality/85` 等价。
 */
export async function defaultGenerateThumb(
  input: Buffer | string,
  size: PersistedThumbSize,
): Promise<Buffer | null> {
  const sharp = await loadSharp()
  if (!sharp) return null
  return sharp(input, { animated: false, failOn: 'none' })
    .rotate()
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: THUMB_WEBP_QUALITY })
    .toBuffer()
}

function encodeKeyPath(key: string): string {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const ctrl = new AbortController()
  const onOuterAbort = (): void => ctrl.abort(outerSignal?.reason)
  if (outerSignal) {
    if (outerSignal.aborted) {
      throw new R2UploadError('upload aborted by hard timeout', { code: 'ETIMEDOUT' })
    }
    outerSignal.addEventListener('abort', onOuterAbort, { once: true })
  }
  const timer = setTimeout(() => ctrl.abort(new Error(`request timed out after ${timeoutMs}ms`)), timeoutMs)
  timer.unref?.()
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal })
  } catch (err: any) {
    if (err instanceof R2UploadError) throw err
    if (ctrl.signal.aborted) {
      throw new R2UploadError(`R2 upload timeout after ${timeoutMs}ms`, { code: 'ETIMEDOUT', cause: err })
    }
    const innerCode = err?.cause?.code ?? err?.code
    throw new R2UploadError(err?.message || 'R2 network request failed', {
      code: typeof innerCode === 'string' ? innerCode : 'NETWORK_ERROR',
      cause: err,
    })
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}

async function parseJsonOrThrow(res: Response, op: string): Promise<any> {
  const text = await res.text().catch(() => '')
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    const detail = data?.error || text.slice(0, 200) || res.statusText || `HTTP ${res.status}`
    throw new R2UploadError(`${op} failed: ${detail}`, {
      statusCode: res.status,
      code: `HTTP_${res.status}`,
    })
  }
  return data
}

async function putSingleBuffer(
  key: string,
  body: Buffer | Uint8Array,
  contentType: string,
  deps: {
    fetchImpl: FetchLike
    uploadBaseUrl: string
    publicBaseUrl: string
    timeoutMs: number
    signal?: AbortSignal
  },
): Promise<string> {
  const url = `${deps.uploadBaseUrl}/upload/${encodeKeyPath(key)}`
  const res = await fetchWithTimeout(
    deps.fetchImpl,
    url,
    {
      method: 'PUT',
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'Content-Length': String(body.byteLength),
      },
      body: new Uint8Array(body) as BodyInit,
    },
    deps.timeoutMs,
    deps.signal,
  )
  const data = await parseJsonOrThrow(res, 'R2 PUT')
  return typeof data?.url === 'string' && data.url ? data.url : `${deps.publicBaseUrl}/${key}`
}

/**
 * 生成并上传 512 / 1024 两档持久化 WebP 缩略图。
 * 任何一步失败仅打 warn, 绝不抛错影响原图上传结果。
 */
async function uploadPersistedThumbsBestEffort(
  key: string,
  input: Buffer | string,
  picOperations: PicOperations | undefined,
  deps: {
    fetchImpl: FetchLike
    uploadBaseUrl: string
    publicBaseUrl: string
    generateThumb: ThumbGenerator
    signal?: AbortSignal
  },
): Promise<void> {
  if (!picOperations || picOperations.rules.length === 0) return
  await Promise.all(
    PERSISTED_THUMB_SIZES.map(async (size) => {
      try {
        const thumbBuf = await deps.generateThumb(input, size)
        if (!thumbBuf || thumbBuf.byteLength === 0) return
        const thumbKey = persistedThumbKey(key, size)
        await putSingleBuffer(thumbKey, thumbBuf, 'image/webp', {
          fetchImpl: deps.fetchImpl,
          uploadBaseUrl: deps.uploadBaseUrl,
          publicBaseUrl: deps.publicBaseUrl,
          timeoutMs: THUMB_UPLOAD_TIMEOUT_MS,
          signal: deps.signal,
        })
      } catch (err) {
        console.warn(`[r2Assets] persisted thumb (${size}px) skipped for ${key}:`, err instanceof Error ? err.message : String(err))
      }
    }),
  )
}

export interface UploadBufferToR2Options {
  key: string
  body: Buffer
  contentType?: string
  picOperations?: PicOperations
}

export async function uploadBufferToR2Assets(
  opts: UploadBufferToR2Options,
  deps: R2UploadDeps = {},
): Promise<string> {
  const key = opts.key.replace(/^\/+/, '')
  const contentType = opts.contentType || 'application/octet-stream'
  const fetchImpl = deps.fetchImpl ?? fetch
  const uploadBaseUrl = (deps.uploadBaseUrl ?? resolveR2UploadBaseUrl()).replace(/\/+$/, '')
  const publicBaseUrl = (deps.publicBaseUrl ?? resolveR2PublicBaseUrl()).replace(/\/+$/, '')
  const timeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  const generateThumb = deps.generateThumb ?? defaultGenerateThumb

  const url = await putSingleBuffer(key, opts.body, contentType, {
    fetchImpl,
    uploadBaseUrl,
    publicBaseUrl,
    timeoutMs,
  })

  await uploadPersistedThumbsBestEffort(key, opts.body, opts.picOperations, {
    fetchImpl,
    uploadBaseUrl,
    publicBaseUrl,
    generateThumb,
  })

  return url
}

export interface UploadFileToR2Options {
  key: string
  filePath: string
  contentType?: string
  hardTimeoutMs?: number
  onProgress?: (info: UploadStreamProgress) => void
  picOperations?: PicOperations
}

async function readSlice(fd: fsp.FileHandle, offset: number, length: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length)
  let totalRead = 0
  while (totalRead < length) {
    const { bytesRead } = await fd.read(buf, totalRead, length - totalRead, offset + totalRead)
    if (bytesRead === 0) break
    totalRead += bytesRead
  }
  return totalRead === length ? buf : buf.subarray(0, totalRead)
}

export async function uploadFileToR2Assets(
  opts: UploadFileToR2Options,
  deps: R2UploadDeps = {},
): Promise<string> {
  const key = opts.key.replace(/^\/+/, '')
  const contentType = opts.contentType || 'application/octet-stream'
  const fetchImpl = deps.fetchImpl ?? fetch
  const uploadBaseUrl = (deps.uploadBaseUrl ?? resolveR2UploadBaseUrl()).replace(/\/+$/, '')
  const publicBaseUrl = (deps.publicBaseUrl ?? resolveR2PublicBaseUrl()).replace(/\/+$/, '')
  const threshold = deps.multipartThresholdBytes ?? R2_MULTIPART_THRESHOLD_BYTES
  const partSize = deps.partSizeBytes ?? R2_MULTIPART_PART_SIZE_BYTES
  const timeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  const hardTimeoutMs = opts.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS
  const generateThumb = deps.generateThumb ?? defaultGenerateThumb

  const stat = await fsp.stat(opts.filePath)
  const totalSize = stat.size

  const hardCtrl = new AbortController()
  const hardTimer = setTimeout(() => {
    hardCtrl.abort(new R2UploadError(`R2 file upload exceeded ${hardTimeoutMs}ms`, { code: 'ETIMEDOUT' }))
  }, hardTimeoutMs)
  hardTimer.unref?.()

  const startedAt = Date.now()
  const emitProgress = (loaded: number): void => {
    if (!opts.onProgress) return
    const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000)
    const clamped = Math.min(loaded, totalSize)
    try {
      opts.onProgress({
        loaded: clamped,
        total: totalSize,
        percent: totalSize > 0 ? clamped / totalSize : 1,
        speed: Math.round(clamped / elapsedSec),
      })
    } catch {
      // user callback errors must not break upload
    }
  }

  try {
    let url: string
    if (totalSize <= threshold) {
      // 小/中文件直接单次 PUT (避免分片 5 MiB 下限及多余往返)
      const body = await fsp.readFile(opts.filePath)
      url = await putSingleBuffer(key, body, contentType, {
        fetchImpl,
        uploadBaseUrl,
        publicBaseUrl,
        timeoutMs,
        signal: hardCtrl.signal,
      })
      emitProgress(totalSize)
    } else {
      // 大文件走 16 MB 分片上传, 内存峰值仅单片大小
      const createRes = await fetchWithTimeout(
        fetchImpl,
        `${uploadBaseUrl}/multipart/create`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, contentType }),
        },
        timeoutMs,
        hardCtrl.signal,
      )
      const created = await parseJsonOrThrow(createRes, 'R2 multipart create')
      const uploadId = String(created?.uploadId || '')
      if (!uploadId) {
        throw new R2UploadError('R2 multipart create returned empty uploadId', { statusCode: 500 })
      }

      const uploadedParts: Array<{ partNumber: number; etag: string }> = []
      const fd = await fsp.open(opts.filePath, 'r')
      let loaded = 0
      try {
        let offset = 0
        let partNumber = 1
        while (offset < totalSize) {
          const len = Math.min(partSize, totalSize - offset)
          const chunk = await readSlice(fd, offset, len)
          const partUrl =
            `${uploadBaseUrl}/multipart/part?key=${encodeURIComponent(key)}` +
            `&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`
          const partRes = await fetchWithTimeout(
            fetchImpl,
            partUrl,
            {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(chunk.byteLength),
              },
              body: new Uint8Array(chunk) as BodyInit,
            },
            timeoutMs,
            hardCtrl.signal,
          )
          const partData = await parseJsonOrThrow(partRes, `R2 multipart part ${partNumber}`)
          uploadedParts.push({ partNumber, etag: String(partData.etag) })
          offset += chunk.byteLength
          loaded += chunk.byteLength
          partNumber += 1
          emitProgress(loaded)
        }
      } catch (err) {
        // 清理未完成的分片, 避免残留账单
        void fetchWithTimeout(
          fetchImpl,
          `${uploadBaseUrl}/multipart/abort`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, uploadId }),
          },
          15_000,
        ).catch(() => {})
        throw err
      } finally {
        await fd.close().catch(() => {})
      }

      const completeRes = await fetchWithTimeout(
        fetchImpl,
        `${uploadBaseUrl}/multipart/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, uploadId, parts: uploadedParts }),
        },
        timeoutMs,
        hardCtrl.signal,
      )
      const completed = await parseJsonOrThrow(completeRes, 'R2 multipart complete')
      url = typeof completed?.url === 'string' && completed.url ? completed.url : `${publicBaseUrl}/${key}`
    }

    if (opts.picOperations && fs.existsSync(opts.filePath)) {
      await uploadPersistedThumbsBestEffort(key, opts.filePath, opts.picOperations, {
        fetchImpl,
        uploadBaseUrl,
        publicBaseUrl,
        generateThumb,
        signal: hardCtrl.signal,
      })
    }

    return url
  } finally {
    clearTimeout(hardTimer)
  }
}
