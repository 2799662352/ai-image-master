const FILE_TYPE = 'application/x-catimation-file-paths'
const QUOTE_TYPE = 'application/x-catimation-quote'
/**
 * 视频工作台卡片 → 聊天栏。**刻意不复用 {@link FILE_TYPE}**。
 *
 * 那个 MIME 在本仓库里的既定含义是「可以被**移动**的工作区文件」——
 * `FileTreeNode.onDrop` 见到它就调 `moveByDnd` → `fs.move`。而文件树是
 * `AgentChatPanel` 的一部分(全局固定坞),和视频工作台**同屏**;卡片产物躺在
 * `<userData>/agent/uploads` 里,那个目录又在 fs IPC 的 allowedRoots 内。
 * 于是复用会让「把卡片拖过文件树」真的把 mp4 移走,卡片的 localPath 与整份版本
 * 历史一起哑掉 —— 静默的数据丢失。
 *
 * 分开之后,文件树只认自己那个 MIME,天然忽略卡片;聊天栏显式认领这一个。
 */
const WORKBENCH_CARD_TYPE = 'application/x-catimation-workbench-cards'
/**
 * 聊天栏缩略图(生成图气泡 / 附件卡 / 正文内嵌图)→ 生图页 / 视频工作台 / 聊天输入框。
 *
 * 同样**刻意不复用 {@link FILE_TYPE}**,避免把聊天气泡里的图片拖过左侧文件树时触发
 * `fs.move` 把 uploads 里的本地副本移走。拖出侧会把原始 `ref.uri`(而非 512px 缩略图或
 * `blob:`)装进这个载荷,并同步覆写 `text/uri-list` / `text/plain`,让只读标准 MIME 的目标
 * 也能拿到原图。
 */
const CHAT_MEDIA_TYPE = 'application/x-catimation-chat-media'
/**
 * 视频工作台单条参考素材(参考图 / 首尾帧 / 视频素材 / 音频素材)→ 聊天栏。
 *
 * 同样**刻意不复用 {@link FILE_TYPE} / {@link CHAT_MEDIA_TYPE}**,也不写 `text/uri-list`:
 *  - 不写 `FILE_TYPE`:拖过文件树时绝不触发 `fs.move` 把用户的本地参考图移走;
 *  - 不写 `CHAT_MEDIA_TYPE` / `text/uri-list`:卡内拖拽换位时不会把同一张卡片的外部拖入高亮
 *    (`WorkbenchCard.carriesDropMedia`)误激活,也不会被当成外部拖入重复加图;
 *  - 随单条素材一并携带项目/分段/卡片/槽位/序号等来源元数据,供聊天栏同步附带索引 `.md`。
 */
const WORKBENCH_MATERIAL_TYPE = 'application/x-catimation-workbench-material'

/**
 * Serialize one or more file paths into the drag DataTransfer.
 *
 * - Internal MIME (`application/x-catimation-file-paths`) carries a JSON
 *   string array; lets `parseFileDrop` recover N paths losslessly.
 * - `text/plain` is a newline-joined fallback so external targets (chat input,
 *   editors, terminal) still see something useful when N>=1.
 */
export function serializeFileDrag(dt: DataTransfer, paths: string[]): void {
  if (paths.length === 0) return
  dt.setData(FILE_TYPE, JSON.stringify(paths))
  dt.setData('text/plain', paths.join('\n'))
}

/**
 * Returns the dragged paths in original order. Always an array (possibly empty)
 * so callers can iterate uniformly without null checks.
 */
export function parseFileDrop(dt: DataTransfer): string[] {
  const raw = dt.getData(FILE_TYPE)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((s) => typeof s === 'string')) {
      return parsed as string[]
    }
  } catch {
    // Older payload format (single path) — graceful fallback
    return [raw]
  }
  return []
}

/**
 * True when a drag carries something our drop targets can actually act on:
 * internal file paths, a quote, or OS files.
 *
 * Exists so drop targets can light up a "you can drop here" affordance without
 * re-hardcoding the MIME literals — this module owns the vocabulary. Deliberately
 * does NOT decide whether a given target accepts the payload (FileTreeNode still
 * refuses rows that have no destination dir); it only answers "is this one of ours".
 */
export function dragCarriesDroppablePayload(dt: DataTransfer): boolean {
  const types = dt.types
  return types.includes(FILE_TYPE) || types.includes(QUOTE_TYPE) || types.includes('Files')
}

/**
 * 工作台卡片单独一个判据,**刻意不并进 {@link dragCarriesDroppablePayload}**。
 *
 * 那个函数是「我们家的通用载荷」,谁都能拿去点亮自己;卡片却只有聊天栏接得住 ——
 * 文件树对卡片 MIME 是故意不响应的(响应就会 fs.move 掉 mp4)。混进去等于给所有
 * 现在和将来的投放目标发一张「这里能放卡片」的假许可,而拖到文件树上松手会毫无
 * 反应。所以让接得住的那一方显式认领,与 MentionInput.onDrop 的做法一致。
 */
export function dragCarriesWorkbenchCards(dt: DataTransfer): boolean {
  return dt.types.includes(WORKBENCH_CARD_TYPE)
}

/**
 * 一张被拖出来的工作台卡片。
 *
 * **`localPath` 缺席不等于没出片。** 本地 mp4 会被 7 天清理扫掉(AttachmentService
 * .cleanup 判断「仍被引用」时只扫聊天记录,工作台卡片对它隐形),`remoteUrl` 才是
 * 耐久源;播放器本来就按 localPath → remoteUrl → videoUrl 逐级降级。所以这三级必须
 * 带齐,否则聊天栏会把「本地已清理、云端还在」的卡误报成「还没有生成结果」——
 * 播放器还放得出来,拖进聊天栏却说没产物。
 */
export interface WorkbenchCardDragItem {
  cardId: string
  /** 本地 mp4 绝对路径(最快,可能已被清理)。 */
  localPath?: string
  /** COS 永久 https URL(跨设备/清理后仍可播)。 */
  remoteUrl?: string
  /** 上游临时结果地址(有效期未知,最后兜底)。 */
  videoUrl?: string
  /** 卡片状态机当前值 —— 说明书据此写清卡现在在哪一步,还没有产物时说明「为什么还没有」。 */
  status?: string
  /** 终态失败时上游/本地的错误原文。 */
  error?: string
  /** 意图快照。聊天栏据此为**每张卡**合成一份说明书(任何状态都有,不只是没产物的卡)。 */
  spec?: WorkbenchCardDragSpec
  /**
   * 历次成功产物(追加序,末项 = 当前结果)。清单的「历史版本」段据此列版本。
   * 只带地址和够认出「这一版是怎么出的」的几个字段,**不带素材、不带整份规格**。
   */
  versions?: WorkbenchCardDragVersion[]
  /** 所属项目 / 分段的名字(当前工作台里这张卡所在的那一页)。清单里让模型知道这张卡属于哪部剧。 */
  projectName?: string
  boardName?: string
  /** 网关签发的任务号,对账和续查用。**结果不是意图**,与 spec 分开。 */
  taskId?: string
  /** 网关之后那一跳的任务号(火山 `cgt-…` 等),找供应商对账认的是它。 */
  upstreamTaskId?: string
  /** 上游回传的实际种子。与 `spec.seed`(请求种子,undefined = 随机)分开写:随机请求时它才是复现的钥匙。 */
  actualSeed?: number
  /** 卡片创建时间(ms)。 */
  createdAt?: number
  /**
   * 当前这一版的出片时间(ms)。卡片本身没有 completedAt 字段 —— 取已完成卡当前版本的
   * `versions[末项].createdAt`;没有版本存档的老卡缺席。
   */
  completedAt?: number
}

/** 一版产物的摘要。字段都来自 `VideoWorkbenchVersion`,但用裸 string,理由同 {@link WorkbenchCardDragSpec}。 */
export interface WorkbenchCardDragVersion {
  /** 卡内序号,从 1 起。 */
  seq: number
  createdAt?: number
  localPath?: string
  remoteUrl?: string
  videoUrl?: string
  /** 产出这一版时的提示词(载荷里已截断,说明书里再截一次)。 */
  prompt?: string
  model?: string
  resolution?: string
  duration?: number
}

/**
 * 卡片规格摘要。字段与 `VideoWorkbenchSpec` 一一对应,但**素材只记名字不记字节** ——
 * 与 `VideoWorkbenchVersionSpec.referenceBrief` 同一条纪律:referenceImages 里可能是
 * data: URL,原样塞进 dataTransfer 会让一次拖拽拖着几十 MB base64 走,还会照原样落进
 * 附件。类型用裸 string 而不是 workbench 的联合类型,是为了不让这个 MIME 词汇表模块
 * 反过来依赖视频工作台。
 */
export interface WorkbenchCardDragSpec {
  prompt: string
  model: string
  resolution: string
  ratio: string
  /** 秒;-1 = 智能时长(模型自动决定)。 */
  duration: number
  generateAudio: boolean
  mode: string
  /** undefined = 随机。 */
  seed?: number
  webSearch: boolean
  referenceBrief: { images: string[]; videos: string[]; audios: string[] }
}

/**
 * 卡片 → 聊天栏。同一次 dragStart 里另写一个裸 id 到页内排序用的 MIME 是调用方的
 * 事;这里只管聊天栏这一路。
 *
 * `text/plain` 兜底让外部目标(编辑器/终端)也能看到点东西。
 */
export function serializeWorkbenchCardDrag(dt: DataTransfer, items: WorkbenchCardDragItem[]): void {
  if (items.length === 0) return
  dt.setData(WORKBENCH_CARD_TYPE, JSON.stringify(items))
  // 兜底按播放器同款降级取「最能指向这张卡产物的那个地址」,只有真没产物才退回 id。
  dt.setData(
    'text/plain',
    items.map((i) => i.localPath ?? i.remoteUrl ?? i.videoUrl ?? i.cardId).join('\n'),
  )
}

/** 总是返回数组(可能为空)。载荷损坏按「没有卡片」处理,不抛。 */
export function parseWorkbenchCardDrop(dt: DataTransfer): WorkbenchCardDragItem[] {
  const raw = dt.getData(WORKBENCH_CARD_TYPE)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((x) => x && typeof (x as WorkbenchCardDragItem).cardId === 'string')) {
      return parsed as WorkbenchCardDragItem[]
    }
    console.warn('[dragHelpers] workbench card payload has unexpected shape — drop ignored')
  } catch {
    console.warn('[dragHelpers] workbench card payload is not valid JSON — drop ignored')
  }
  return []
}

export function serializeQuoteDrag(dt: DataTransfer, quote: string): void {
  dt.setData(QUOTE_TYPE, quote)
}

export function parseQuoteDrop(dt: DataTransfer): string | null {
  return dt.getData(QUOTE_TYPE) || null
}

/**
 * 聊天栏缩略图(生成图气泡 / 附件卡 / 正文内嵌图)的拖拽载荷。
 *
 * 聊天气泡为了省内存会把 `<img>` 的 `src` 指到 512px 缩略图(`.thumb512.webp` 或
 * `?imageMogr2/...`)或本地解码出的 `blob:`。不自定义 `onDragStart` 时,浏览器默认
 * 把缩略图 `src` 写进 `text/uri-list`,拖到生图页 / 视频工作台就成了缩略图。
 * 这里始终携带**原始地址**与(如有)**本地原图路径**。
 */
export interface ChatMediaDragItem {
  /** 原始媒体地址(优先 https 原图或规范 local-file:/// 原图,绝非缩略图/blob:)。 */
  uri: string
  /** 本地原图绝对路径(从 ref.uri 或 fallbackUris 拆出,供本地附件/无网回落)。 */
  localPath?: string
  kind: 'image' | 'video' | 'audio'
  name: string
  mime?: string
}

export function extractLocalPathCandidate(uri: string | undefined): string | undefined {
  if (typeof uri !== 'string' || uri.length === 0) return undefined
  if (/^local-file:\/\//i.test(uri)) {
    const prefix = 'local-file:///'
    if (!uri.toLowerCase().startsWith(prefix)) return undefined
    let decoded: string
    try {
      decoded = decodeURIComponent(uri.slice(prefix.length))
    } catch {
      return undefined
    }
    if (decoded.split(/[\\/]/).some((seg) => seg === '..')) return undefined
    if (/^[A-Za-z]:[\\/]/.test(decoded)) return decoded
    return decoded.startsWith('/') ? decoded : '/' + decoded
  }
  if (/^file:\/\//i.test(uri)) {
    let rest = uri.replace(/^file:\/\//i, '')
    if (!rest.startsWith('/')) {
      const slash = rest.indexOf('/')
      rest = slash >= 0 ? rest.slice(slash) : '/' + rest
    }
    let decoded: string
    try {
      decoded = decodeURIComponent(rest)
    } catch {
      return undefined
    }
    if (decoded.split(/[\\/]/).some((seg) => seg === '..')) return undefined
    const win = /^\/([A-Za-z]:[\\/].*)$/.exec(decoded)
    return win ? win[1] : decoded
  }
  if (/^(https?|blob|data):/i.test(uri)) return undefined
  if (uri.split(/[\\/]/).some((seg) => seg === '..')) return undefined
  if (/^[A-Za-z]:[\\/]/.test(uri) || (uri.startsWith('/') && !uri.startsWith('//'))) return uri
  return undefined
}

/** 从 AttachmentRef 形状的条目组装原图拖拽载荷(忽略 thumbnailUri,只取原图 uri 与本地原图路径)。 */
export function buildChatMediaDragItem(input: {
  uri: string
  fallbackUris?: readonly string[]
  kind: 'image' | 'video' | 'audio'
  name: string
  mime?: string
}): ChatMediaDragItem {
  const localPath =
    extractLocalPathCandidate(input.uri)
    ?? (input.fallbackUris ?? []).map(extractLocalPathCandidate).find((p): p is string => Boolean(p))
  return {
    uri: input.uri,
    ...(localPath ? { localPath } : {}),
    kind: input.kind,
    name: input.name,
    ...(input.mime ? { mime: input.mime } : {}),
  }
}

export function serializeChatMediaDrag(dt: DataTransfer, item: ChatMediaDragItem): void {
  if (!item.uri && !item.localPath) return
  try {
    dt.effectAllowed = 'copy'
  } catch {
    // 某些测试桩 DataTransfer 的 effectAllowed 是只读的
  }
  dt.setData(CHAT_MEDIA_TYPE, JSON.stringify(item))
  // 显式覆写 text/uri-list 与 text/plain:避免 Chromium 把 <img> 上的 512px 缩略图
  // 或 blob: 写进标准 MIME。外链原图优先;纯本地图写本地路径,不往外露 blob:。
  if (/^https?:\/\//i.test(item.uri)) {
    dt.setData('text/uri-list', item.uri)
    dt.setData('text/plain', item.uri)
  } else {
    try {
      dt.clearData?.('text/uri-list')
    } catch {
      // 忽略不支持 clearData 的测试桩
    }
    if (item.localPath) {
      dt.setData('text/plain', item.localPath)
    } else if (item.uri) {
      dt.setData('text/plain', item.uri)
    }
  }
}

export function parseChatMediaDrop(dt: DataTransfer): ChatMediaDragItem | null {
  const raw = dt.getData(CHAT_MEDIA_TYPE)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed
      && typeof parsed === 'object'
      && typeof (parsed as ChatMediaDragItem).uri === 'string'
      && ((parsed as ChatMediaDragItem).kind === 'image'
        || (parsed as ChatMediaDragItem).kind === 'video'
        || (parsed as ChatMediaDragItem).kind === 'audio')
      && typeof (parsed as ChatMediaDragItem).name === 'string'
    ) {
      return parsed as ChatMediaDragItem
    }
  } catch {
    // 损坏载荷直接忽略
  }
  return null
}

export function dragCarriesChatMedia(dt: DataTransfer): boolean {
  return dt.types.includes(CHAT_MEDIA_TYPE)
}

/** 视频工作台单条参考素材拖入聊天栏的载荷。 */
export interface WorkbenchMaterialDragItem {
  cardId: string
  /** 1-based 卡片序号(在所属分段内的编号,如 #01 → 1)。 */
  cardNumber?: number
  projectId?: string
  projectName?: string
  boardId?: string
  boardName?: string
  kind: 'image' | 'video' | 'audio'
  /** 槽位展示名(如「参考图」「首帧图」「首/尾帧」「视频素材」「音频素材」)。 */
  slotLabel?: string
  /** 1-based 素材在该槽位中的序号(对应卡片提示词里的 【@图片N】/【@视频N】/【@音频N】)。 */
  index1: number
  /** 该槽位当前素材总数。 */
  totalCount?: number
  name: string
  /** 素材原 `src`(本地路径 / https / asset:// / 仅在无其他原图来源时才保留的 data:)。 */
  src: string
  /** 若源是本地文件,规整后的绝对路径。 */
  localPath?: string
  /** 已上传到公网存储桶的永久 URL。 */
  uploadedUrl?: string
  /** 人像库或预览解析到的原图公网 URL(优先于缩略图 previewUrl)。 */
  resolvedSourceUrl?: string
  /** 预览 URL(兜底)。 */
  previewUrl?: string
  /** 卡片当前状态(idle / submitting / queued / running / succeeded / failed)。 */
  cardStatus?: string
  /** 卡片提示词首行摘要(已截断)。 */
  cardPromptHead?: string
}

export function serializeWorkbenchMaterialDrag(dt: DataTransfer, item: WorkbenchMaterialDragItem): void {
  if (!item.cardId || !item.name) return
  // 若已有本地路径或公网 URL,就不把可能数 MB 的 data: base64 塞进 DataTransfer。
  const hasDurableSource =
    Boolean(item.localPath)
    || Boolean(item.uploadedUrl)
    || Boolean(item.resolvedSourceUrl)
    || /^https?:\/\//i.test(item.src)
  const payload: WorkbenchMaterialDragItem =
    hasDurableSource && /^data:/i.test(item.src)
      ? { ...item, src: item.uploadedUrl ?? item.resolvedSourceUrl ?? item.localPath ?? '' }
      : item
  dt.setData(WORKBENCH_MATERIAL_TYPE, JSON.stringify(payload))
  // text/plain 只放可读路径 / URL / 名称,绝不放 data: base64。
  const plain =
    payload.localPath
    ?? payload.uploadedUrl
    ?? payload.resolvedSourceUrl
    ?? (/^https?:\/\//i.test(payload.src) ? payload.src : undefined)
    ?? payload.name
  if (plain) dt.setData('text/plain', plain)
}

export function parseWorkbenchMaterialDrop(dt: DataTransfer): WorkbenchMaterialDragItem | null {
  const raw = dt.getData(WORKBENCH_MATERIAL_TYPE)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed
      && typeof parsed === 'object'
      && typeof (parsed as WorkbenchMaterialDragItem).cardId === 'string'
      && (parsed as WorkbenchMaterialDragItem).cardId.length > 0
      && ((parsed as WorkbenchMaterialDragItem).kind === 'image'
        || (parsed as WorkbenchMaterialDragItem).kind === 'video'
        || (parsed as WorkbenchMaterialDragItem).kind === 'audio')
      && typeof (parsed as WorkbenchMaterialDragItem).index1 === 'number'
      && Number.isFinite((parsed as WorkbenchMaterialDragItem).index1)
      && (parsed as WorkbenchMaterialDragItem).index1 >= 1
      && typeof (parsed as WorkbenchMaterialDragItem).name === 'string'
      && typeof (parsed as WorkbenchMaterialDragItem).src === 'string'
    ) {
      return parsed as WorkbenchMaterialDragItem
    }
  } catch {
    // 损坏载荷直接忽略
  }
  return null
}

export function dragCarriesWorkbenchMaterial(dt: DataTransfer): boolean {
  return dt.types.includes(WORKBENCH_MATERIAL_TYPE)
}

/**
 * Resolve a `FileList` from an external OS drag-drop into absolute file paths
 * via Electron's `webUtils.getPathForFile` (exposed at electronAPI.getFilePath).
 *
 * Returns [] when:
 *   - The renderer is running on a build without the bridge (Electron < 32 or
 *     a stripped preload), in which case we log a warning so future debugging
 *     isn't a guessing game.
 *   - Every File is synthetic (clipboard paste with no on-disk path → '').
 *
 * Callers should always check `paths.length === 0` and bail rather than
 * dispatching an IPC with no work to do.
 */
export function resolveExternalPaths(files: FileList): string[] {
  const getFilePath = (window as Window & {
    electronAPI?: { getFilePath?: (f: File) => string }
  }).electronAPI?.getFilePath
  if (!getFilePath) {
    console.warn(
      '[file-explorer] electronAPI.getFilePath unavailable — external OS file drop ignored. ' +
        'Renderer may be running on Electron < 32 or a stripped preload.',
    )
    return []
  }
  return Array.from(files)
    .map((f) => getFilePath(f))
    .filter((p): p is string => Boolean(p))
}
