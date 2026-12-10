/**
 * 右键菜单图片原图解析与操作（复制图片 / 图片另存为 / 复制图片地址 / 在浏览器中打开）。
 *
 * 痛点：聊天卡片 / 历史网格 / 预览弹窗里的 <img> 展示的是缩略图（.thumb512.webp、
 * ?imageMogr2/thumbnail/... 或主进程 media:thumb 产出的 blob:）。原先右键「复制图片」
 * 直接调用 Electron `webContents.copyImageAt(x, y)`，复制的是 Blink 解码后的缩略图像素；
 * 「图片另存为…」和「复制图片地址」也只看 `params.srcURL`，拿到的是缩略图或 blob:。
 *
 * 约定：渲染层在展示缩略图的 <img> 或其外层容器上打 `data-original-src`（原始地址）、
 * 可选 `data-original-fallbacks`（JSON 字符串数组，例如本地原图副本）和
 * `data-original-name`（原文件名）。主进程 context-menu 读到这些元数据后：
 *   1. 复制/另存为优先用本地原图副本（零网络、原字节），不可用再拉远端原图 URL，
 *      全部失败再退回 Chromium 自身像素 / blob:；
 *   2. 「复制图片地址 / 在浏览器中打开」返回原图 http(s) URL，去掉 ?imageMogr2/... 参数。
 *
 * 纯逻辑与 `webContents` 拆开，便于单测直接覆盖各种组合。
 */
import {
  copyImageUri,
  parseImageUri,
  readRemoteOrInlineBytes,
  suggestImageFileName,
  type CopyImageDeps,
  type FetchLike,
  type OpResult,
} from './utils/imageUriSource'

export interface DomContextMenuImageInfo {
  originalSrc?: string | null
  fallbacksRaw?: string | null
  originalName?: string | null
  domImgSrc?: string | null
}

export interface ContextMenuImagePlan {
  /** 复制图片 / 另存为按优先级排序的非 blob 候选（本地原图优先于远端原图）。 */
  candidates: string[]
  /** 「复制图片地址 / 在浏览器中打开」用的原图 http(s) 地址（已去 COS 缩略参数）。 */
  httpUrl: string | null
  /** DOM 标明的原文件名（若有）。 */
  suggestedName: string | null
  /** 若原始渲染就是 blob:，保留给另存为作为最后兜底。 */
  blobFallbackUrl: string | null
}

const COS_HOST_RE = /\.cos\.[a-z0-9-]+\.myqcloud\.com$/i

/**
 * 去掉腾讯 COS URL 上由渲染层附加的 `?imageMogr2/...` 参数，还原原图地址。
 * 非 COS 地址或带其他参数（如预签名）时原样返回。
 */
export function stripCosThumbQuery(url: string): string {
  if (!url || !/^https?:\/\//i.test(url)) return url
  try {
    const u = new URL(url)
    if (!COS_HOST_RE.test(u.hostname)) return url
    if (/^\?imageMogr2\//i.test(u.search)) {
      return `${u.origin}${u.pathname}`
    }
    return url
  } catch {
    return url
  }
}

function parseFallbacks(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
  } catch {
    return []
  }
}

function normalizeCandidate(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^blob:/i.test(trimmed)) return null
  return stripCosThumbQuery(trimmed)
}

function isLocalCandidate(uri: string, platform: NodeJS.Platform): boolean {
  const parsed = parseImageUri(uri, platform)
  return parsed.ok && parsed.source.kind === 'path'
}

/**
 * 把 Electron context-menu 的 `params` 与 DOM 读到的 `data-original-*` 合并成执行计划。
 */
export function resolveContextMenuImagePlan(
  paramsSrcURL: string | null | undefined,
  dom: DomContextMenuImageInfo | null | undefined,
  platform: NodeJS.Platform = process.platform,
): ContextMenuImagePlan {
  const fallbacks = parseFallbacks(dom?.fallbacksRaw)
  const rawOriginal = dom?.originalSrc ?? null
  const rawParams = paramsSrcURL ?? null
  const rawDomImg = dom?.domImgSrc ?? null

  // 原始顺序：先收集显式原图元数据（originalSrc + fallbacks），再收 params/dom src 兜底。
  // 在显式原图元数据内部把本地副本排到远端 http 之前：本地读盘 0ms、不受代理/断网影响、
  // 并且保证就是原图字节；若本地副本已清理，调用方会继续尝试后面的远端原图 URL。
  const declared = [rawOriginal, ...fallbacks]
    .map(normalizeCandidate)
    .filter((v): v is string => Boolean(v))

  const declaredLocal: string[] = []
  const declaredNonLocal: string[] = []
  for (const uri of declared) {
    if (isLocalCandidate(uri, platform)) declaredLocal.push(uri)
    else declaredNonLocal.push(uri)
  }

  const fallbackSources = [rawParams, rawDomImg]
    .map(normalizeCandidate)
    .filter((v): v is string => Boolean(v))

  const candidates: string[] = []
  const seen = new Set<string>()
  for (const uri of [...declaredLocal, ...declaredNonLocal, ...fallbackSources]) {
    if (seen.has(uri)) continue
    seen.add(uri)
    candidates.push(uri)
  }

  // httpUrl 只看真正的 http(s) 地址，优先显式原图，再兜底 paramsSrcURL / domImgSrc。
  let httpUrl: string | null = null
  for (const uri of [
    ...declaredNonLocal,
    ...fallbackSources,
  ]) {
    if (/^https?:\/\//i.test(uri)) {
      httpUrl = uri
      break
    }
  }

  const suggestedName =
    typeof dom?.originalName === 'string' && dom.originalName.trim().length > 0
      ? dom.originalName.trim()
      : null

  let blobFallbackUrl: string | null = null
  for (const raw of [rawParams, rawDomImg]) {
    if (typeof raw === 'string' && /^blob:/i.test(raw.trim())) {
      blobFallbackUrl = raw.trim()
      break
    }
  }

  return { candidates, httpUrl, suggestedName, blobFallbackUrl }
}

/**
 * 依次尝试把原图候选写入系统剪贴板；全部不可用时退回 `fallbackCopyAt`（Chromium copyImageAt）。
 */
export async function copyContextMenuImage(
  candidates: readonly string[],
  deps: CopyImageDeps & { fallbackCopyAt: () => void },
): Promise<{ ok: boolean; usedFallback: boolean; source?: string }> {
  for (const uri of candidates) {
    const res = await copyImageUri(uri, deps)
    if (res.success) {
      return { ok: true, usedFallback: false, source: uri }
    }
  }
  deps.fallbackCopyAt()
  return { ok: false, usedFallback: true }
}

export interface SaveContextMenuImageDeps {
  fetch: FetchLike
  platform?: NodeJS.Platform
  fileExists(filePath: string): Promise<boolean>
  pickSavePath(defaultName: string): Promise<string | null>
  copyFile(from: string, to: string): Promise<void>
  writeFile(to: string, bytes: Buffer): Promise<void>
  basename(filePath: string): string
}

/**
 * 依次尝试读取原图候选并落盘（只弹一次保存框）。
 * 全部候选不可用时返回 `{ success: false }`，供调用方按需退回 blob: 渲染进程抓取。
 */
export async function saveContextMenuImage(
  candidates: readonly string[],
  suggestedName: string | null | undefined,
  deps: SaveContextMenuImageDeps,
): Promise<OpResult> {
  let lastError: string | undefined
  for (const uri of candidates) {
    const parsed = parseImageUri(uri, deps.platform)
    if (!parsed.ok) {
      lastError = parsed.error
      continue
    }

    if (parsed.source.kind === 'path') {
      let exists = false
      try {
        exists = await deps.fileExists(parsed.source.path)
      } catch {
        exists = false
      }
      if (!exists) {
        lastError = `本地原图不存在: ${parsed.source.path}`
        continue
      }
      const pathName = deps.basename(parsed.source.path)
      const extMatch = /(\.[A-Za-z0-9]{2,5})$/.exec(pathName)
      let defaultName = suggestedName ? suggestImageFileName(suggestedName) : pathName
      if (suggestedName && extMatch && !/\.[A-Za-z0-9]{2,5}$/.test(defaultName)) {
        defaultName += extMatch[1]
      }
      const target = await deps.pickSavePath(defaultName)
      if (!target) return { success: true, canceled: true }
      await deps.copyFile(parsed.source.path, target)
      return { success: true, path: target }
    }

    const bytes = await readRemoteOrInlineBytes(parsed.source, { fetch: deps.fetch })
    if (!bytes.ok) {
      lastError = bytes.error
      continue
    }
    const defaultName = suggestImageFileName(suggestedName || 'image', bytes.mime)
    const target = await deps.pickSavePath(defaultName)
    if (!target) return { success: true, canceled: true }
    await deps.writeFile(target, bytes.bytes)
    return { success: true, path: target }
  }

  return { success: false, error: lastError ?? '没有可用的图片地址' }
}
