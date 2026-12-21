import { protocol, net, app, session, type Session } from 'electron'
import path from 'node:path'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { VOICE_MODEL_SCHEME_PRIVILEGES } from '../voice/voiceModelProtocol'

/** 媒体扩展名 → Content-Type。缺了它 Chromium 只能靠嗅探,mp4 经常猜不中。 */
const MEDIA_MIME: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.weba': 'audio/webm',
}

/**
 * `Range: bytes=a-b` → 闭区间 `[start, end]`。返回 null = 语法不认识(按整份发),
 * 返回 'unsatisfiable' = 语法对但越界(必须回 416,不能装作没看见)。
 */
export function parseByteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | null | 'unsatisfiable' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const [, rawStart, rawEnd] = m
  if (rawStart === '' && rawEnd === '') return null
  // `bytes=-500` = 最后 500 字节。播放器探测 moov 尾盒时会这么问。
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isFinite(start) || start >= size) return 'unsatisfiable'
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
  if (!Number.isFinite(end) || end < start) return 'unsatisfiable'
  return { start, end }
}

/**
 * 构造纯 ASCII 的 RFC 5987 `Content-Disposition: inline` 响应头。
 *
 * `inline` 保证 `<video>` 正常播放与 206 拖进度条,同时让 Chromium 原生「下载」
 * 菜单使用真实文件名(如工作台索引名),不再全部落成 `download.mp4`。
 */
export function buildInlineContentDisposition(filename: string): string {
  const cleaned = filename.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'media'
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 ? cleaned.slice(dot).replace(/[^\x20-\x7e]/g, '') : ''
  const stem = (dot > 0 ? cleaned.slice(0, dot) : cleaned)
    .replace(/[^\x20-\x7e]|["\\;]/g, '_')
    .replace(/^_+|_+$/g, '')
  const ascii = `${stem || 'media'}${ext}`
  const rfc5987 = encodeURIComponent(cleaned).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `inline; filename="${ascii}"; filename*=UTF-8''${rfc5987}`
}

/**
 * 从 `local-file://media/<可选文件名>?p=<绝对路径>` 取出下载建议名;
 * 路径段为空或不合法时退回磁盘文件本身的 basename。
 */
export function extractMediaDownloadName(url: string, osPath: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'media') {
      const seg = parsed.pathname.replace(/^\/+/, '')
      if (seg && !seg.includes('/')) {
        const decoded = decodeURIComponent(seg)
        if (decoded && decoded !== '.' && decoded !== '..' && !/[\\/\u0000-\u001f]/.test(decoded)) {
          return decoded
        }
      }
    }
  } catch {
    // 退回文件原名
  }
  return path.posix.basename(osPath.replace(/\\/g, '/'))
}

/**
 * 媒体文件按 Range 分段发。
 *
 * 为什么不能继续用 `net.fetch(pathToFileURL(...))`:它对 `file://` 不返回
 * `Accept-Ranges`,播放器于是认为这个源不可分段,只能整份拉 —— 大文件表现为
 * 卡顿、进度条拖不动(`video.seekable.end()` 恒为 0)。这是上游的已知行为,
 * electron#38749「video files not seekable with protocol.handle」正是它,
 * electron#51442 里也确认媒体播放要自己实现 206。
 *
 * 实现照 Electron 内部的 `makeStreamFromFileInfo`:`createReadStream` 带 start/end,
 * 经 `Readable.toWeb` 变成 WHATWG 流 —— 按需读盘,整份文件不进内存。
 */
export async function serveMedia(
  osPath: string,
  rangeHeader: string | null,
  downloadName?: string,
): Promise<Response> {
  const info = await stat(osPath)
  if (!info.isFile()) return new Response('Not a file', { status: 404 })
  const size = info.size
  const mime = MEDIA_MIME[path.extname(osPath).toLowerCase()] ?? 'application/octet-stream'
  const range = parseByteRange(rangeHeader, size)

  if (range === 'unsatisfiable') {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' },
    })
  }

  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  const stream = Readable.toWeb(createReadStream(osPath, { start, end })) as ReadableStream<Uint8Array>

  return new Response(stream, {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(end - start + 1),
      // 即便本次是整份发,也要声明可分段 —— 播放器据此才敢在拖进度条时发 Range。
      'Accept-Ranges': 'bytes',
      'Content-Disposition': buildInlineContentDisposition(downloadName || path.basename(osPath)),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    },
  })
}

export type ResolveResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'traversal' | 'invalid' }

export function resolveOsPathFromRequest(url: string, platform: NodeJS.Platform = process.platform): ResolveResult {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'invalid' }
  }

  // 媒体形态:`local-file://media/?p=<绝对路径>`(见 renderer 的 toStreamableUri)。
  // 路径整条放在查询串里,不参与路径规范化 —— Windows 盘符不会被折叠,也不需要
  // 那套 `D%3A` 的编码技巧。host 非空是关键:标准 scheme 的空 host 会让
  // `<video>` 的 IsSafeToLoadURL 直接判死,连请求都不发。
  if (parsed.hostname === 'media') {
    const raw = parsed.searchParams.get('p')
    if (!raw) return { ok: false, reason: 'invalid' }
    if (raw.split(/[\\/]/).some((seg) => seg === '..')) return { ok: false, reason: 'traversal' }
    const normalize = platform === 'win32' ? path.win32.normalize : path.posix.normalize
    return { ok: true, path: normalize(raw) }
  }

  const sep = platform === 'win32' ? /[\\/]/ : /\//
  if (decodeURIComponent(url).split(sep).some((seg) => seg === '..')) {
    return { ok: false, reason: 'traversal' }
  }
  let osPath = decodeURIComponent(parsed.pathname)
  if (platform === 'win32' && /^\/[A-Za-z]:/.test(osPath)) osPath = osPath.slice(1)
  if (platform === 'win32' && /^[A-Za-z]$/.test(parsed.hostname) && !/^[A-Za-z]:[\\/]/.test(osPath)) {
    osPath = `${parsed.hostname.toUpperCase()}:${osPath}`
  }
  const normalize = platform === 'win32' ? path.win32.normalize : path.posix.normalize
  const normalized = normalize(osPath)
  return { ok: true, path: normalized }
}

export function registerLocalFileScheme(): void {
  // DEV-only diagnostic: print the timing of this call vs app.isReady() so we
  // can prove whether the scheme registration is propagating to the renderer
  // process. `registerSchemesAsPrivileged` MUST be called before `app` emits
  // `ready` — once renderers spawn they snapshot the scheme registry and
  // late registrations are silently ignored (the renderer's URL parser then
  // treats `local-file://...` as a non-special scheme, which is exactly what
  // produces `TypeError: Failed to execute 'fetch' on 'Window': Failed to
  // parse URL from local-file:///...`).
  if (!app.isPackaged) {
    // eslint-disable-next-line no-console
    console.log('[local-file] registerSchemesAsPrivileged called', {
      appIsReady: app.isReady(),
      timestamp: Date.now(),
    })
  }
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'local-file',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: true,
        // CORS-mode loads. tldraw's image shape loads every png/webp/gif/avif a
        // SECOND time with `crossOrigin="anonymous"` (ImageAlphaCache.preloadAlphaData,
        // for click-through on transparent pixels) and puts `crossOrigin` on the
        // visible <img> of animated images; without this flag Chromium refuses
        // those requests outright ("Cross origin requests are only supported for
        // protocol schemes: chrome, …, http, https") — the plain <img> still shows,
        // but transparent hit-testing is dead and animated local gifs are broken.
        //
        // Measured on Electron 43 (file:// and http://127.0.0.1 page origins):
        // with this flag Chromium does NOT check Access-Control-Allow-Origin for
        // this scheme at all — every frame in the renderer, including a sandboxed
        // opaque-origin iframe, could `fetch()` and READ any local file. That is
        // why `installLocalFileHandler` also installs the frame guard below: only
        // a top-level frame of one of our windows may issue local-file requests.
        // Never enable this flag without that guard.
        corsEnabled: true,
        // `<video>` / `<audio>` **必须**要这一条。官方文档(docs/api/protocol.md)原话:
        // 媒体元素默认期待协议把整个响应**缓冲**下来,`stream` 才让它们按流式响应处理。
        // 不开它,net.fetch 那头明明是 createReadStream 流式吐字节,到了媒体元素这边
        // 仍按「等它缓冲完」处理 —— 大文件表现为一直转圈或直接失败,而且没有 Range,
        // 进度条拖不动。
        stream: true,
      },
    },
    // registerSchemesAsPrivileged 只认最后一次调用,所有自定义 scheme 都得在这一个数组里。
    { scheme: 'cat-preview', privileges: { standard: true, secure: true, stream: true } },
    VOICE_MODEL_SCHEME_PRIVILEGES,
  ])
}

/**
 * Gate on `Sec-Fetch-Site` to stop a hostile web page that somehow loads
 * inside the renderer from exfiltrating files, but **never** stop legitimate
 * no-CORS static resource loads. In Electron the renderer's page origin is
 * either `http://localhost:5173` (Vite dev) or `file://` (packaged), so an
 * `<img src="local-file://...">` is *always* labelled `Sec-Fetch-Site: cross-site`
 * by Chromium — naively blocking cross-site here turns the thumbnail pipeline
 * into a self-DoS (which is exactly the bug that hid this dead code path
 * until EvidenceStack started rendering MediaThumbnail).
 *
 * Chromium guarantees no-CORS image / video / audio responses are opaque to
 * JS, so a cross-site `<img>` load cannot exfiltrate file bytes; we follow
 * VSCode / Cursor's lead and allow those `Sec-Fetch-Dest` values even when
 * `Sec-Fetch-Site` is cross-site. For everything else (fetch, XHR, document
 * navigation, worker scripts) we keep the strict same-origin policy.
 */
export function isAllowedLocalFileFetchSite(
  site: string | null,
  dest: string | null = null,
): boolean {
  if (dest === 'image' || dest === 'video' || dest === 'audio') return true
  // tldraw's toImageDataUrl / dimension helpers `fetch()` asset src. Chromium
  // labels that dest as `empty`. The renderer is our own trusted page; the
  // protocol still rejects `..` traversal. Blocking this is what forced the
  // canvas to inline multi-MB data: URLs (the OOM / relaunch loop).
  if (dest === 'empty') return true
  return site == null || site === 'same-origin' || site === 'none'
}

/** What `session.webRequest` tells us about who issued a `local-file://` request. */
export interface LocalFileRequestInitiator {
  /** `details.frame === details.frame.top`; `null` when the request has no frame. */
  frameIsTop: boolean | null
  /** `details.resourceType` (`image`, `xhr`, `media`, `mainFrame`, `subFrame`, …). */
  resourceType: string
  /** `details.webContents?.getType()` — `'window'` for a BrowserWindow, `'webview'` for a guest. */
  webContentsType: string | null
}

/**
 * The trust boundary that makes `corsEnabled` safe. Because Chromium skips the
 * CORS header check for this privileged scheme (see `registerLocalFileScheme`),
 * the *initiator* is the only thing we can gate on: a `local-file://` request
 * is allowed only when it comes from the top-level frame of one of our own
 * BrowserWindows, as a sub-resource. Everything else is cancelled:
 *   - any iframe (sandboxed `srcdoc`, tldraw embeds, `UrlPreview`, `frame-src https:`
 *     content) — that is where untrusted JS runs in this renderer;
 *   - `<webview>` guests, workers, requests with no frame;
 *   - navigations (`mainFrame` / `subFrame`) — nothing may ever *navigate* to a
 *     local file through this scheme.
 * Keep this a pure function so the decision table stays unit-tested.
 */
export function isTrustedLocalFileInitiator(initiator: LocalFileRequestInitiator): boolean {
  if (initiator.resourceType === 'mainFrame' || initiator.resourceType === 'subFrame') return false
  if (initiator.frameIsTop !== true) return false
  if (initiator.webContentsType !== 'window') return false
  return true
}

/**
 * Cancel `local-file://` requests from anything but our own top-level frame.
 * Verified on Electron 43: `webRequest` sees `protocol.handle` requests
 * (the `local-file://` wildcard URL filter below works), `details.frame` distinguishes a sandboxed
 * `about:srcdoc` iframe from the top frame, and cancelling here stops both its
 * `fetch()` and its `<img>` while the top frame keeps working.
 *
 * Electron allows ONE `onBeforeRequest` listener per session — registering
 * another one anywhere else silently replaces this guard and reopens the
 * read-any-local-file hole. `protocolHandler.test.ts` pins that.
 */
export function installLocalFileFrameGuard(ses: Session): void {
  const dev = !app.isPackaged
  ses.webRequest.onBeforeRequest({ urls: ['local-file://*/*'] }, (details, callback) => {
    const frame = details.frame ?? null
    const allow = isTrustedLocalFileInitiator({
      frameIsTop: frame ? frame === frame.top : null,
      resourceType: details.resourceType,
      webContentsType: details.webContents?.getType() ?? null,
    })
    if (!allow && dev) {
      // eslint-disable-next-line no-console
      console.warn('[local-file] GUARD_CANCEL', {
        url: details.url,
        resourceType: details.resourceType,
        frameUrl: frame?.url ?? null,
        frameIsTop: frame ? frame === frame.top : null,
      })
    }
    callback({ cancel: !allow })
  })
}

/** Only dedicated, ephemeral document partitions may install this policy.
 * The application session must retain installLocalFileFrameGuard exclusively.
 */
export function guardPreviewPartition(ses: Session, pdf = false): void {
  if (ses === session.defaultSession) throw new Error('Local preview needs an isolated partition')
  ses.webRequest.onBeforeRequest((request, respond) => {
    // Chromium's built-in PDF reader runs as an extension in the PDF-only session.
    const pdfViewer = pdf && (request.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') ||
      request.url.startsWith('chrome://resources/'))
    respond({ cancel: !pdfViewer && !/^(cat-preview:|data:|blob:)/.test(request.url) })
  })
}

export function installLocalFileHandler(): void {
  // `protocol.handle` below registers on the default session; the frame guard
  // must live on that same session or `corsEnabled` becomes a local-file leak.
  installLocalFileFrameGuard(session.defaultSession)

  // DEV-only multi-layer diagnostic so when a local-file load fails the
  // main-process stdout shows the exact request shape Chromium delivered
  // (Sec-Fetch-Site / Sec-Fetch-Dest), the resolved OS path, and the final
  // status. Without this we can only see "image load failed" on the renderer
  // side with no clue whether the handler ran, blocked, or net.fetch errored.
  // Stays silent in packaged builds (`!app.isPackaged`).
  const dev = !app.isPackaged
  protocol.handle('local-file', async (request) => {
    const site = request.headers.get('Sec-Fetch-Site')
    const dest = request.headers.get('Sec-Fetch-Dest')
    if (!isAllowedLocalFileFetchSite(site, dest)) {
      if (dev) {
        // eslint-disable-next-line no-console
        console.warn('[local-file] BLOCKED', { url: request.url, site, dest })
      }
      return new Response('Forbidden: cross-origin', { status: 403 })
    }

    const r = resolveOsPathFromRequest(request.url)
    if (!r.ok) {
      if (dev) {
        // eslint-disable-next-line no-console
        console.warn('[local-file] BAD_URL', { url: request.url, reason: r.reason })
      }
      return new Response(`Forbidden: ${r.reason}`, { status: r.reason === 'traversal' ? 403 : 400 })
    }
    try {
      // 媒体走自己的分段实现(见 serveMedia)。只对 `media` 主机生效 —— 图片与聊天
      // 附件那条 net.fetch 一直好用,没有理由跟着一起动。
      if (new URL(request.url).hostname === 'media') {
        const downloadName = extractMediaDownloadName(request.url, r.path)
        const response = await serveMedia(r.path, request.headers.get('Range'), downloadName)
        if (dev) {
          // eslint-disable-next-line no-console
          console.log('[local-file] MEDIA', {
            osPath: r.path,
            range: request.headers.get('Range') ?? '(none)',
            status: response.status,
          })
        }
        return response
      }
      // `bypassCustomProtocolHandlers` 是 electron#49073 里给出的解法:不加的话
      // 这次内层 fetch 会再走一遍自定义协议派发,媒体元素上表现为「请求好像成功了
      // 但放不出来」。那条 issue 的报告者在 electron@38 上正是靠它 + 正确的
      // registerSchemesAsPrivileged 修好的,而我们这里的写法(protocol.handle 里
      // net.fetch(pathToFileURL(...)))与他一模一样。
      const response = await net.fetch(pathToFileURL(r.path).toString(), {
        bypassCustomProtocolHandlers: true,
      })
      if (dev && (response.status < 200 || response.status >= 300)) {
        // eslint-disable-next-line no-console
        console.warn('[local-file] FETCH_NON_2XX', {
          url: request.url,
          osPath: r.path,
          site,
          dest,
          status: response.status,
          statusText: response.statusText,
        })
      } else if (dev) {
        // eslint-disable-next-line no-console
        console.log('[local-file] OK', { url: request.url, osPath: r.path, site, dest, status: response.status })
      }
      return response
    } catch (err) {
      if (dev) {
        // eslint-disable-next-line no-console
        console.error('[local-file] FETCH_THREW', { url: request.url, osPath: r.path, site, dest, err: String(err) })
      }
      return new Response(`local-file fetch error: ${String(err)}`, { status: 500 })
    }
  })
}
