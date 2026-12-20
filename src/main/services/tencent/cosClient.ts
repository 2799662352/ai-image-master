import COS from 'cos-nodejs-sdk-v5'
import { getCredentials, onCredentialsInvalidated } from './credentials'
import { getStsCredentials, getMediaStsCredentials } from './stsCredentials'
import { getMediaAuth } from './mediaAuth'
import { picOperationsHeader, type PicOperations } from './cosThumbRules'
import {
  rewriteCosCnIsolatedKey,
  rewriteCosCnPicOperations,
} from '../../../shared/assetStorageRegion'
import {
  isR2MigratedBucket,
  uploadBufferToR2Assets,
  uploadFileToR2Assets,
} from '../r2/assetsUploadClient'

type CosInstance = {
  putObject: (params: any, cb: any) => void
  sliceUploadFile: (params: any, cb: any) => void
  cancelTask: (id: string) => void
  getObjectUrl: (params: any, cb: any) => void
  deleteMultipleObject: (params: any, cb: any) => void
}

let cosInstance: CosInstance | null = null
let stsCosInstance: CosInstance | null = null
let stsAccelerateCosInstance: CosInstance | null = null
let mediaStsCosInstance: CosInstance | null = null

/**
 * 开了 COS「全球加速」的桶。往这些桶的 STS 上传**先走加速域名**
 * (`<桶>.cos.accelerate.myqcloud.com`:就近接入腾讯的接入层,再走内网专线到广州),
 * 失败再退回默认域名(见 `withAccelerateFallback`)。
 *
 * 为什么要:用户机器的出口不一定在境内 —— 挂着香港 / 新加坡出口的代理时,到广州桶的默认域名是一条
 * 又长又不稳的公网链路,而视频结果转存、参考素材上传都是「用户按了生成」之后的必经步骤。
 *
 * 只列**确实开了加速**的桶:没开的桶访问加速域名会回 400 `BucketAccelerateNotEnabled`。
 * 加速只影响「上传走哪个域名」,**返回 / 落库的链接永远是默认域名** —— 读的人多数在境内,走加速域名下载
 * 要多付一笔加速流量费却不会更快。
 */
const ACCELERATE_BUCKETS: ReadonlySet<string> = new Set(['image-master-1345773498'])

/**
 * 加速域名的熔断,两档:
 *
 * - **短歇**(2 分钟):加速域名只要失败一次就先歇着,不管原因。这样同一次上传的后续重试(mediaRelay 会重试 3 次)
 *   与同时在传的其它文件直接走默认域名 —— 断网 / 票据过期这类「两边都会失败」的场合,失败耗时不会因为加速翻倍。
 * - **记过**(10 分钟起、连续中招翻倍、封顶 6 小时):**加速域名失败、紧接着默认域名成功** = 问题确实在加速域名
 *   这一侧(桶上把加速关了、域名被本地网络拦了、接入层抖动)。被防火墙静默丢包的网络里一次加速尝试要等满
 *   SDK 的 120 秒超时,不能每 10 分钟罚一次;加速域名成功一次就清零。
 *
 * 顺带也是服务端的总开关:在 COS 控制台把桶的全球加速关掉,所有客户端各付一次失败后就自动退回默认域名。
 */
const ACCELERATE_PAUSE_MS = 2 * 60 * 1000
const ACCELERATE_COOLDOWN_BASE_MS = 10 * 60 * 1000
const ACCELERATE_COOLDOWN_MAX_MS = 6 * 60 * 60 * 1000
let accelerateStrikes = 0
let accelerateStrikeUntil = 0
let accelerateBlockedUntil = 0

function accelerateAllowed(bucket: string): boolean {
  return ACCELERATE_BUCKETS.has(bucket) && Date.now() >= accelerateBlockedUntil
}

onCredentialsInvalidated(() => {
  cosInstance = null
})

function getCosInstance(): CosInstance {
  if (!cosInstance) {
    const creds = getCredentials()
    cosInstance = new (COS as any)({
      SecretId: creds.secretId,
      SecretKey: creds.secretKey,
      Protocol: 'https:',
      Timeout: 120000,
    })
  }
  return cosInstance!
}

/**
 * A COS instance authorized with **temporary STS credentials** fetched from
 * the SCF endpoint (see ./stsCredentials). Unlike `getCosInstance`, this never
 * touches the permanent master/sub-account key on the client — the SDK calls
 * `getAuthorization` on every signed request and we hand back a short-lived
 * token scoped to `image-history/*` PutObject.
 *
 * This is what makes image-history uploads work for *all* end users in
 * production, where no permanent COS key is bundled. The callback always
 * settles (even on fetch failure) so a down endpoint surfaces as a normal
 * upload rejection instead of hanging the SDK.
 */
function createStsCos(extra: Record<string, unknown> = {}): CosInstance {
  return new (COS as any)({
    Protocol: 'https:',
    Timeout: 120000,
    ...extra,
    getAuthorization: (_options: any, callback: any) => {
      getStsCredentials()
        .then((c) => {
          callback({
            TmpSecretId: c.tmpSecretId,
            TmpSecretKey: c.tmpSecretKey,
            SecurityToken: c.sessionToken,
            StartTime: c.startTime,
            ExpiredTime: c.expiredTime,
          })
        })
        .catch((err) => {
          logCosError('sts-getAuthorization', err)
          // Hand back empty creds so the SDK fails signing and the putObject
          // callback rejects with an error — never leave the callback unfired
          // (that would wedge the upload).
          callback({ TmpSecretId: '', TmpSecretKey: '', SecurityToken: '', StartTime: 0, ExpiredTime: 0 })
        })
    },
  })
}

function getStsCosInstance(): CosInstance {
  if (!stsCosInstance) stsCosInstance = createStsCos()
  return stsCosInstance!
}

/**
 * 同一张 STS 票据、同一个桶,只是请求发往全球加速域名。SDK 的 `UseAccelerate` 是**实例级**开关
 * (putObject / sliceUploadFile 不认单次请求的同名参数),所以单独一个实例。
 */
function getStsAccelerateCosInstance(): CosInstance {
  if (!stsAccelerateCosInstance) stsAccelerateCosInstance = createStsCos({ UseAccelerate: true })
  return stsAccelerateCosInstance!
}

/**
 * 先走加速域名、失败退回默认域名(只对 `ACCELERATE_BUCKETS` 里的桶,且不在熔断期内)。
 *
 * **对外的失败语义与没有加速时逐字相同**:加速那一次失败从不直接抛给调用方,最后抛出来的一定是默认域名
 * 那一次的错 —— 上层(mediaRelay 的重试、票据失效重签、Pic-Operations 回落)看到的还是原来那些错。
 */
async function withAccelerateFallback(
  op: string,
  ctx: Record<string, unknown>,
  bucket: string,
  run: (cos: CosInstance) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!accelerateAllowed(bucket)) {
    await run(getStsCosInstance())
    return
  }
  try {
    await run(getStsAccelerateCosInstance())
    accelerateStrikes = 0
    return
  } catch (err) {
    signal?.throwIfAborted()
    console.warn(`[cosClient] ${op}: 加速域名上传失败,退回默认域名重传`, {
      ...ctx,
      code: (err as { code?: unknown })?.code,
      statusCode: (err as { statusCode?: unknown })?.statusCode,
      message: err instanceof Error ? err.message : (err as { message?: unknown })?.message,
    })
    accelerateBlockedUntil = Math.max(accelerateBlockedUntil, Date.now() + ACCELERATE_PAUSE_MS)
  }
  // 这一次抛错 = 两边都失败 → 不是加速域名的问题,只有上面的短歇、不记过。
  await run(getStsCosInstance())
  const now = Date.now()
  // 同时在传的几个文件会一起撞上同一次故障:已经在记过期内就不重复记,否则一次故障会被算成好几次。
  if (now >= accelerateStrikeUntil) {
    accelerateStrikes += 1
    accelerateStrikeUntil =
      now + Math.min(ACCELERATE_COOLDOWN_MAX_MS, ACCELERATE_COOLDOWN_BASE_MS * 2 ** (accelerateStrikes - 1))
  }
  accelerateBlockedUntil = Math.max(accelerateBlockedUntil, accelerateStrikeUntil)
}

/**
 * 上传前先把票据拿到手。
 *
 * getAuthorization 里那条"失败就交空票据"的兜底保证了回调一定会 settle(不然
 * SDK 会挂死),但代价是真实原因被吞掉:空票据签出来的请求在服务端只会换回一句
 * 403 AccessDenied,用户和日志都看不出到底是端点挂了、超时了还是 token 不对。
 * 提前取一次(命中缓存时零开销)就能让真实原因原样抛出来。
 */
async function ensureStsCredentials(): Promise<void> {
  await getStsCredentials()
}

/**
 * Media-scope STS COS instance (智能去字幕 / 分镜切图 免密钥通道)。与
 * getStsCosInstance 相同的 getAuthorization 结构,但票据是 scope=media
 * (smart-erase/* + storyboard-split/* 读写删)。
 */
function getMediaStsCosInstance(): CosInstance {
  if (!mediaStsCosInstance) {
    mediaStsCosInstance = new (COS as any)({
      Protocol: 'https:',
      Timeout: 120000,
      getAuthorization: (_options: any, callback: any) => {
        getMediaStsCredentials()
          .then((c) => {
            callback({
              TmpSecretId: c.tmpSecretId,
              TmpSecretKey: c.tmpSecretKey,
              SecurityToken: c.sessionToken,
              StartTime: c.startTime,
              ExpiredTime: c.expiredTime,
            })
          })
          .catch((err) => {
            logCosError('media-sts-getAuthorization', err)
            callback({ TmpSecretId: '', TmpSecretKey: '', SecurityToken: '', StartTime: 0, ExpiredTime: 0 })
          })
      },
    })
  }
  return mediaStsCosInstance!
}

/**
 * 媒体操作统一入口:永久密钥优先(实例/桶/区域与旧行为完全一致),
 * 未配置时回退到 media-scope STS 实例(桶/区域随票据下发)。
 */
async function resolveMediaCos(): Promise<{ cos: CosInstance; Bucket: string; Region: string }> {
  const auth = await getMediaAuth()
  if (auth.mode === 'permanent') {
    return { cos: getCosInstance(), Bucket: auth.bucket, Region: auth.region }
  }
  return { cos: getMediaStsCosInstance(), Bucket: auth.bucket, Region: auth.region }
}

// Keep all reject-path logging in one place so we can flip the verbosity
// switch in one spot once we're confident in the deployed network setup.
// Captures the COS SDK error envelope (err.code/statusCode/RequestId) AND
// the inner Node.js error chain (err.error?.code, err.error?.message,
// err.cause?.message) — TLS / DNS / proxy failures only show the real
// reason on the inner error.
function logCosError(op: string, err: any, ctx: Record<string, unknown> = {}) {
  console.error(`[cosClient] ${op} FAILED`, {
    ...ctx,
    code: err?.code,
    statusCode: err?.statusCode,
    requestId: err?.headers?.['x-cos-request-id'] ?? err?.RequestId,
    message: err?.message,
    innerCode: err?.error?.code ?? err?.cause?.code,
    innerMessage: err?.error?.message ?? err?.cause?.message,
    stack: typeof err?.stack === 'string' ? err.stack.split('\n').slice(0, 6).join('\n') : undefined,
  })
}

export interface UploadBufferOptions {
  key: string
  body: Buffer
  contentType?: string
}

export async function uploadBuffer(opts: UploadBufferOptions): Promise<void> {
  const { cos, Bucket, Region } = await resolveMediaCos()
  await new Promise<void>((resolve, reject) => {
    cos.putObject(
      { Bucket, Region, Key: opts.key, Body: opts.body, ContentType: opts.contentType },
      (err: any) => {
        if (err) {
          logCosError('uploadBuffer', err, { Bucket, Region, Key: opts.key })
          reject(err)
          return
        }
        resolve()
      },
    )
  })
}

export interface UploadBufferToBucketOptions {
  bucket: string
  region: string
  key: string
  body: Buffer
  contentType?: string
  /**
   * 数据万象「上传时处理」规则(见 cosThumbRules.ts):万象在存原图的同时把缩略图
   * 存成桶里的独立对象。处理失败**不能**拖垮上传 —— 带头的请求出错时会去掉头
   * 原样重传一次,原图照常落桶,只是没有持久化缩略图(读侧回落实时 imageMogr2)。
   */
  picOperations?: PicOperations
}

/**
 * 带 Pic-Operations 的请求失败时,去掉头再试一次。万象那边的错(原图超 32 MB、
 * 格式不认、CI 抖动)和网络错在 SDK 回调里长得一样,不值得分辨:重传一次成本
 * 是一次上传,而缩略图缺失读侧本来就有兜底。
 */
async function withPicOperationsFallback(
  op: string,
  ctx: Record<string, unknown>,
  picOperations: PicOperations | undefined,
  run: (headers: Record<string, string> | undefined) => Promise<void>,
): Promise<void> {
  if (!picOperations) {
    await run(undefined)
    return
  }
  try {
    await run({ 'Pic-Operations': picOperationsHeader(picOperations) })
  } catch (err) {
    console.warn(`[cosClient] ${op}: upload with Pic-Operations failed, retrying without persistent thumbnails`, {
      ...ctx,
      code: (err as { code?: unknown })?.code,
      message: err instanceof Error ? err.message : String(err),
    })
    await run(undefined)
  }
}

/**
 * Upload a buffer to a Tencent COS bucket *other than* the default one in
 * credentials. Use when the caller needs to target a specific bucket — e.g.
 * the image-history bucket — without disturbing storyboardSplit/smartErase
 * which still rely on `getBucketAndRegion()`.
 *
 * Returns the canonical public URL of the uploaded object so callers can
 * persist the link without a second `getObjectUrl` roundtrip. The leading
 * slash (if any) is stripped from the key both in the SDK call and the
 * URL — COS keys must not start with `/`.
 *
 * Authorized via **STS temporary credentials**, so this path works for every
 * end user without a bundled permanent key. That's the fix for "history images
 * vanish after reopen": the upload now actually succeeds in production, so the
 * stored link is a permanent COS URL instead of an expiring model URL.
 */
export async function uploadBufferToBucket(opts: UploadBufferToBucketOptions): Promise<string> {
  if (isR2MigratedBucket(opts.bucket)) {
    return uploadBufferToR2Assets({
      key: opts.key,
      body: opts.body,
      contentType: opts.contentType,
      picOperations: opts.picOperations,
    })
  }
  return uploadBufferToCos(opts)
}

/** Fixed COS destination for callers that already resolved their storage region. */
export async function uploadBufferToCos(opts: UploadBufferToBucketOptions, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  await ensureStsCredentials()
  signal?.throwIfAborted()
  const Key = rewriteCosCnIsolatedKey(opts.bucket, opts.key)
  const picOperations = rewriteCosCnPicOperations(opts.bucket, opts.picOperations)
  const ctx = { Bucket: opts.bucket, Region: opts.region, Key }
  await withPicOperationsFallback('uploadBufferToBucket', ctx, picOperations, (Headers) =>
    withAccelerateFallback('uploadBufferToBucket', ctx, opts.bucket, (cos) =>
      new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted()
        let taskId: string | undefined
        const abort = (): void => {
          reject(signal?.reason)
          if (taskId) {
            try { cos.cancelTask(taskId) } catch { /* already settled */ }
          }
        }
        signal?.addEventListener('abort', abort, { once: true })
        cos.putObject(
          {
            Bucket: opts.bucket,
            Region: opts.region,
            Key,
            Body: opts.body,
            ContentType: opts.contentType,
            ...(Headers ? { Headers } : {}),
            ...(signal && {
              onTaskReady: (id: string) => {
                taskId = id
                if (signal.aborted) abort()
              },
            }),
          },
          (err: any) => {
            signal?.removeEventListener('abort', abort)
            if (err) {
              logCosError('uploadBufferToBucket', err, ctx)
              reject(err)
              return
            }
            resolve()
          },
        )
      }),
      signal,
    ),
  )
  // 链接永远是默认域名,哪怕这次是经加速域名传上去的(见 ACCELERATE_BUCKETS 的注释)。
  return `https://${opts.bucket}.cos.${opts.region}.myqcloud.com/${Key}`
}

export interface UploadStreamProgress {
  loaded: number
  total: number
  percent: number
  speed: number
}

export interface UploadStreamToBucketOptions {
  bucket: string
  region: string
  key: string
  filePath: string
  contentType?: string
  /**
   * 总时长保险丝(覆盖多分片串联,不是单次 HTTP 超时)。大文件应按体积放大;
   * 调用方(mediaRelay.relayFileToCos)会按文件大小算一个保底值传进来。
   */
  hardTimeoutMs?: number
  onProgress?: (info: UploadStreamProgress) => void
  /** 同 {@link UploadBufferToBucketOptions.picOperations};SDK 把 Headers 传到 CompleteMultipartUpload,分块上传同样生效(实测)。 */
  picOperations?: PicOperations
}

/**
 * Slice/multipart upload a file **from disk** to an arbitrary COS bucket using
 * **STS temporary credentials** — the production-safe path that works for every
 * end user (no bundled permanent key). Mirrors {@link uploadBufferToBucket} but
 * streams from `filePath` via `sliceUploadFile`, so we never hold the whole file
 * in a Node Buffer (that's what capped understand uploads at 200MB). The STS
 * policy already authorizes the full multipart action set scoped to
 * `image-history/*` (see serverless/sts-cos/index.js), so the Key MUST stay
 * under that prefix.
 *
 * Returns the canonical public https URL of the uploaded object.
 */
export async function uploadStreamToBucket(opts: UploadStreamToBucketOptions): Promise<string> {
  if (isR2MigratedBucket(opts.bucket)) {
    return uploadFileToR2Assets({
      key: opts.key,
      filePath: opts.filePath,
      contentType: opts.contentType,
      hardTimeoutMs: opts.hardTimeoutMs,
      onProgress: opts.onProgress,
      picOperations: opts.picOperations,
    })
  }
  await ensureStsCredentials()
  const Key = rewriteCosCnIsolatedKey(opts.bucket, opts.key)
  const picOperations = rewriteCosCnPicOperations(opts.bucket, opts.picOperations)
  const hardTimeoutMs = opts.hardTimeoutMs ?? SLICE_UPLOAD_HARD_TIMEOUT_MS

  const ctx = { Bucket: opts.bucket, Region: opts.region, Key, filePath: opts.filePath }
  await withPicOperationsFallback('uploadStreamToBucket', ctx, picOperations, (Headers) =>
    withAccelerateFallback('uploadStreamToBucket', ctx, opts.bucket, (cos) =>
      new Promise<void>((resolve, reject) => {
        // round-5 加固(同 uploadStream): 抓 taskId 以便异常分支显式 cancelTask,
        // 强制 SDK evict 内部 TaskInfo Map 里的文件 fd。taskId 属于发起这一次上传的那个实例
        // (默认域名与加速域名是两个实例),所以 cancel 必须打在同一个 `cos` 上,且每次尝试各记各的。
        let taskId: string | undefined
        const safeCancel = (): void => {
          if (!taskId) return
          try { cos.cancelTask(taskId) } catch { /* SDK 内部可能已 cleanup */ }
        }
        const hardTimer = setTimeout(() => {
          logCosError(
            'uploadStreamToBucket-timeout',
            new Error(`sliceUploadFile 超过 ${hardTimeoutMs}ms 仍未完成`),
            { ...ctx, taskId },
          )
          safeCancel()
          reject(new Error('sliceUploadFile timeout'))
        }, hardTimeoutMs)
        hardTimer.unref?.()

        cos.sliceUploadFile(
          {
            Bucket: opts.bucket,
            Region: opts.region,
            Key,
            FilePath: opts.filePath,
            ContentType: opts.contentType,
            ...(Headers ? { Headers } : {}),
            onProgress: opts.onProgress,
            onTaskReady: (id: string) => {
              taskId = id
            },
          },
          (err: any) => {
            clearTimeout(hardTimer)
            if (err) {
              logCosError('uploadStreamToBucket', err, ctx)
              safeCancel()
              reject(err)
              return
            }
            resolve()
          },
        )
      }),
    ),
  )
  // 链接永远是默认域名,哪怕这次是经加速域名传上去的(见 ACCELERATE_BUCKETS 的注释)。
  return `https://${opts.bucket}.cos.${opts.region}.myqcloud.com/${Key}`
}

export interface UploadStreamOptions {
  key: string
  filePath: string
  contentType?: string
  onProgress?: (info: UploadStreamProgress) => void
  onTaskReady?: (taskId: string) => void
}

/**
 * sliceUploadFile 的硬超时。COS SDK 自带的 Timeout=120000ms 是单次 HTTP
 * 请求超时, 不覆盖多分片串联的总时长; 一个大文件分片重试场景下可能挂很久。
 * 我们这里加一个总时长上限, 触发后强行 cancelTask, 让 SDK 释放 TaskInfo
 * Map 里的 fd。
 */
const SLICE_UPLOAD_HARD_TIMEOUT_MS = 10 * 60 * 1000 // 10 分钟

export async function uploadStream(opts: UploadStreamOptions): Promise<void> {
  const { cos, Bucket, Region } = await resolveMediaCos()

  // round-5 加固: 透明拦截 onTaskReady 把 taskId 抓在闭包里, 这样异常分支
  // 也能调 cancelTask 做防御性清理 —— cos-nodejs-sdk-v5 的 sliceUploadFile
  // 在某些 abort 路径上不会自动从内部 TaskInfo Map 里 evict 文件 fd,
  // 显式 cancelTask 才会触发 finalizer。同时调用方原本绑的 onTaskReady
  // 还是要透传, 不要吞掉。
  let taskId: string | undefined
  const onTaskReadyProxy = (id: string): void => {
    taskId = id
    try { opts.onTaskReady?.(id) } catch { /* user cb error 不能阻塞上传 */ }
  }
  const safeCancel = (): void => {
    if (!taskId) return
    try { cancelUpload(taskId) } catch { /* SDK 内部状态可能已 cleanup */ }
  }

  await new Promise<void>((resolve, reject) => {
    // 总时长保险丝。注意: 触发时我们 cancelTask + reject; 之后 cos 回调
    // 也可能再来一次(成功完成或带 err), 但 Promise 已 settle, 后续 resolve/reject
    // 会被 v8 静默忽略 —— 安全。
    const hardTimer = setTimeout(() => {
      logCosError(
        'uploadStream-timeout',
        new Error(`sliceUploadFile 超过 ${SLICE_UPLOAD_HARD_TIMEOUT_MS}ms 仍未完成`),
        { Bucket, Region, Key: opts.key, filePath: opts.filePath, taskId },
      )
      safeCancel()
      reject(new Error('sliceUploadFile timeout'))
    }, SLICE_UPLOAD_HARD_TIMEOUT_MS)
    hardTimer.unref?.()

    cos.sliceUploadFile(
      {
        Bucket,
        Region,
        Key: opts.key,
        FilePath: opts.filePath,
        ContentType: opts.contentType,
        onProgress: opts.onProgress,
        onTaskReady: onTaskReadyProxy,
      },
      (err: any) => {
        clearTimeout(hardTimer)
        if (err) {
          logCosError('uploadStream', err, { Bucket, Region, Key: opts.key, filePath: opts.filePath })
          // 防御性 cancel: SDK 在 callback(err) 触发时**应该**已 cleanup,
          // 但实测某些版本里 multipart 的内部 TaskInfo Map 不释放文件流。
          // 这里再调一次 cancelTask 让 SDK 走 evictTask 分支, 强制释放 fd。
          // 已经 cleanup 的情况下 cancelTask 是 no-op, 没有副作用。
          safeCancel()
          reject(err)
          return
        }
        resolve()
      },
    )
  })
}

/**
 * Aborts an in-flight multipart upload identified by the TaskId surfaced via
 * `uploadStream`'s onTaskReady callback. Synchronous and non-throwing — safe
 * to call before any upload has started (cold-cancel no-ops cleanly).
 */
export function cancelUpload(taskId: string): void {
  // taskId 可能属于永久实例或 media-STS 实例;对不认识的 id, SDK 的
  // cancelTask 是 no-op,双发无副作用。
  try { cosInstance?.cancelTask(taskId) } catch { /* SDK 内部可能已 cleanup */ }
  try { mediaStsCosInstance?.cancelTask(taskId) } catch { /* 同上 */ }
}

export interface GetPresignedUrlOptions {
  key: string
  expireSeconds: number
  query?: Record<string, any>
  method?: 'GET' | 'PUT'
}

export async function getPresignedUrl(opts: GetPresignedUrlOptions): Promise<string> {
  const { cos, Bucket, Region } = await resolveMediaCos()
  return new Promise((resolve, reject) => {
    cos.getObjectUrl(
      {
        Bucket,
        Region,
        Key: opts.key,
        Sign: true,
        Method: opts.method || 'GET',
        Expires: opts.expireSeconds,
        Query: opts.query,
      },
      (err: any, data: any) => {
        if (err) {
          logCosError('getPresignedUrl', err, { Bucket, Region, Key: opts.key })
          reject(err)
          return
        }
        resolve(data.Url)
      },
    )
  })
}

export async function deleteObjects(keys: string[]): Promise<void> {
  if (!keys.length) return
  const { cos, Bucket, Region } = await resolveMediaCos()
  await new Promise<void>((resolve, reject) => {
    cos.deleteMultipleObject(
      {
        Bucket,
        Region,
        Objects: keys.map((k) => ({ Key: k.replace(/^\//, '') })),
        Quiet: true,
      },
      (err: any, data: any) => {
        if (err) return reject(err)
        if (data?.Error?.length) {
          const failed = data.Error.map((e: any) => e.Key).join(', ')
          console.warn('[tencent/cosClient] partial delete failures:', data.Error)
          return reject(new Error(`COS partial delete failed for keys: ${failed}`))
        }
        resolve()
      },
    )
  })
}
