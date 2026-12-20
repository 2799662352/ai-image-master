// 「生成视频」工作台 —— 单张任务卡片。
//
// 交互移植自 soraui 旧版工作台(VideoGenerator/JimengStyleEditor/TaskCard):
// - 卡片头拖拽手柄排序(原生 HTML5 DnD,自定义 mime 与文件投放区分);
// - 整卡文件拖放上传(dragCounter 计数防抖,按 MIME 分流图/视频/音频);
// - 素材区在提示词上方,素材扑克牌堆叠(MaterialStack)+ 人像库入口;
// - 富文本提示词输入(内嵌缩略图 chip + @ 建议,RichPromptInput);
// - 规格参数胶囊排(模式/模型/分辨率/比例/时长/配音/seed/联网);
// - 状态机 UI:draft(生成按钮) → preparing/queued/running(进度条+耗时) →
//   succeeded(内联 <video> 播放) / failed(错误+重试)。

import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import type { SeedanceModelAlias, VideoResolution } from '../../../../types/seedance'
import type { PortraitAssetItem } from '../../features/portrait-library/portraitLibraryShared'
import {
  capabilitiesFor,
  draftFinalResolutionsFor,
  draftTtlDaysFor,
  isBaiduContentVideoModel,
  resolutionsFor,
  supportsSeedanceDraft,
} from '../../../../types/seedance'
import { askUhdConfirmIfHeld } from '../../features/video-workbench/uhdConfirm'
import { useEffectiveBillingSource } from '../../stores/effectiveBilling'
import {
  draftFinalAvailability,
  draftFinalLabel,
  draftToggleAvailability,
  effectiveDraft,
  runResolution,
  submitResolution,
} from '../../features/video-workbench/seedanceDraft'
import {
  classifyWan3DocumentOrLink,
  documentOrLinkFromUrl,
  parseDocumentOrLink,
  serializeDocumentOrLink,
} from '../../../../shared/wan3Document'
import type {
  VideoWorkbenchBoard,
  VideoWorkbenchCard,
  VideoWorkbenchMaterial,
  VideoWorkbenchMode,
  VideoWorkbenchProject,
} from '../../../../types/videoWorkbench'
import { WORKBENCH_MODES, getModeSpec, modeLimit } from '../../features/video-workbench/modes'
import {
  SEED_AUDIO_15_LANGUAGES,
  seedAudio15FollowUpCard,
  seedAudio15LanguageLabel,
  seedAudio15SourceVideoUrl,
} from '../../../../shared/seedAudio15'
import {
  estimateCostCny,
  estimateCostUsd,
  estimateKlingCostCny,
  formatCostCny,
  formatCostUsd,
  isKlingModel,
} from '../../features/video-workbench/pricing'
import {
  mediaToken,
  normalizeSeedAudioAtTokens,
  remapTokensForMove,
  removeTokenAndReindex,
  type MediaTokenKind,
} from '../../features/video-workbench/promptTokens'
import { frameAnnotationLabel } from '../../features/video-workbench/advancedVideoEdit'
import { useResolvedMediaSrc } from '../../components/shared/media/useResolvedMediaSrc'
import { useToastStore } from '../../stores/useToastStore'
import {
  externalImageMaterialFromText,
  pasteTargetAcceptsMaterial,
} from '../../features/video-workbench/externalImageUrl'
import { KlingMultiShotEditor } from './KlingMultiShotEditor'
import { MaterialStack, type MaterialStackDragContext } from './MaterialStack'
import { useMaterialThumbSrcs, type MaterialThumbEntry } from './MaterialThumb'
import { AdvancedVideoEditModal, type AdvancedEditFrame } from './AdvancedVideoEditModal'
import { PortraitPickerModal } from './PortraitPickerModal'
import { toStreamableUri } from '../../features/file-explorer/uri'
import { ResultVideoPlayer, hasPlaybackSource, type PlaybackSource } from './ResultVideoPlayer'
import { RichPromptInput, type PageMaterialRef, type PromptMediaRef } from './RichPromptInput'
import { TaskDetailDialog } from './TaskDetailDialog'
import { VersionSwitcher } from './VersionSwitcher'
import { defaultResolutionFor, isActiveStatus } from '../../features/video-workbench/cardSpec'
import { cardHasVideoInput, canStart, useVideoWorkbenchStore } from '../../features/video-workbench/store'
import {
  dragCarriesChatMedia,
  parseChatMediaDrop,
  parseFileDrop,
  serializeWorkbenchCardDrag,
  type WorkbenchCardDragItem,
  type WorkbenchCardDragVersion,
} from '../../features/file-explorer/dragHelpers'
import { stripCosThumb } from '../../utils/cosThumb'
import { saveImageAs } from '../../features/agent-chat/ImageHoverActions'
import {
  buildWorkbenchVideoFileName,
  inferVideoExt,
} from '../../features/video-workbench/videoFileName'
import { materialsFromPaths } from '../../features/video-workbench/pathMaterials'
import { useSeedanceModels } from '../../features/video-workbench/useSeedanceModels'
import { MODEL_LABELS } from '../../features/video-workbench/modelChannels'
import { VideoModelPicker } from './VideoModelPicker'

const CARD_DRAG_MIME = 'application/x-vw-card'
/** 拖进聊天栏的载荷里,每一版产物带的提示词最多多少字(整份提示词在卡自己的 spec 里)。 */
const DRAG_VERSION_PROMPT_MAX = 300

/**
 * 历次产物 → 拖拽载荷里的版本摘要。只带地址与够认出「这一版怎么出的」的几个字段,
 * **不带素材、不带整份规格**(同 spec.referenceBrief 的纪律)。
 */
function dragVersionsOf(card: VideoWorkbenchCard): { versions?: WorkbenchCardDragVersion[] } {
  if (!card.versions || card.versions.length === 0) return {}
  return {
    versions: card.versions.map((v) => ({
      seq: v.seq,
      createdAt: v.createdAt,
      ...(v.localPath ? { localPath: v.localPath } : {}),
      ...(v.remoteUrl ? { remoteUrl: v.remoteUrl } : {}),
      ...(v.videoUrl ? { videoUrl: v.videoUrl } : {}),
      prompt:
        v.spec.prompt.length > DRAG_VERSION_PROMPT_MAX
          ? `${v.spec.prompt.slice(0, DRAG_VERSION_PROMPT_MAX)}…`
          : v.spec.prompt,
      model: v.spec.model,
      resolution: v.spec.resolution,
      duration: v.spec.duration,
    })),
  }
}

/**
 * 卡片的「现状」字段:所在项目 / 分段、任务号、实际种子、时间。全是**结果不是意图**
 * (与 spec 分开),都直接取自卡片和当前 store,不用新查询。缺的字段不写(不写 `undefined`
 * 键,载荷更小,聊天栏也按缺席降级)。
 *
 * 卡片本身没有 completedAt:已完成卡当前这一版的出片时间 = `versions` 末项的 createdAt。
 */
function dragStateOf(
  card: VideoWorkbenchCard,
  ctx: { boards: VideoWorkbenchBoard[]; projects: VideoWorkbenchProject[]; activeBoardId: string },
): Partial<WorkbenchCardDragItem> {
  const board = ctx.boards.find((b) => b.id === (card.boardId ?? ctx.activeBoardId))
  const project = board ? ctx.projects.find((p) => p.id === board.projectId) : undefined
  const latest =
    card.status === 'succeeded' && card.versions && card.versions.length > 0
      ? card.versions[card.versions.length - 1]
      : undefined
  return {
    ...(project?.name ? { projectName: project.name } : {}),
    ...(board?.name ? { boardName: board.name } : {}),
    ...(card.taskId ? { taskId: card.taskId } : {}),
    ...(card.upstreamTaskId ? { upstreamTaskId: card.upstreamTaskId } : {}),
    ...(typeof card.actualSeed === 'number' ? { actualSeed: card.actualSeed } : {}),
    createdAt: card.createdAt,
    ...(latest ? { completedAt: latest.createdAt } : {}),
  }
}
/** 文件栏(FileExplorerPanel)内部拖拽的词表 —— 只有路径,没有 dataTransfer.files。 */
const FILE_PATHS_MIME = 'application/x-catimation-file-paths'

// 模型的叫法搬去了 features/video-workbench/modelChannels(两级选择器与它同源);
// 这里保留同名导出,别处(UhdConfirmDialog)的 import 不用改。
export { MODEL_LABELS }
/** 站点未报可用档位时的兜底(旧主进程 / IPC 尚未返回)——保守只给 2.0 家族。 */
const FALLBACK_MODELS: readonly SeedanceModelAlias[] = ['2.0', '2.0-fast', '2.0-mini']
/** 画幅按模型现算（`capabilitiesFor(model).ratios`），这里不再留写死的数组。 */

/**
 * 分辨率与时长都**按所选模型现算**,不再写死一张 2.0 的表。
 *
 * 2.5 接进来时能力表已经改对了(它没有 1080p / 4k,时长到 30 秒),但这里的常量
 * 数组没跟上,于是界面照旧只肯给到 15 秒、还摆着一个提交必被拒的 1080p。
 *
 * -1 = 智能时长(模型自动决定,文档 8.1);其余按秒连续 —— 上游本来就连续接受,
 * 早先只列偶数与 5 是我们自己漏的,不是上游限制。
 *
 * 「编辑视频」只给智能一个选项:上游 `taskMode="edit"` 的时长固定为 -1,列出来的
 * 每一个秒数都是提交必被拒的(见 cardSpec.lockDurationForMode)。
 */
function durationOptionsFor(model: SeedanceModelAlias, mode: VideoWorkbenchMode): number[] {
  if (mode === 'edit_video') return [-1]
  const caps = capabilitiesFor(model)
  const { min, max } = caps.duration
  const secs: number[] = []
  for (let s = min; s <= max; s += 1) secs.push(s)
  // 可灵没有智能时长(-1 会被网关当「时长非法」拒),不画这个选项。
  return caps.smartDuration ? [-1, ...secs] : secs
}

function getFilePathSafe(file: File): string {
  try {
    const api = (window as unknown as { electronAPI?: { getFilePath?: (f: File) => string } }).electronAPI
    return api?.getFilePath?.(file) ?? ''
  } catch {
    return ''
  }
}

/**
 * 内联(无磁盘路径)素材的体积上限。**只管走内存那条路的**,本地文件不受限 ——
 * 那条从磁盘流式上传,压根没有体积闸门。
 *
 * 取 64MB 而不是聊天栏那条内存路的 100MB(MentionInput 的
 * MAX_BUFFER_ATTACHMENT_BYTES),是因为下游不同:工作台素材要靠
 * `cos:enqueue-upload-bytes` 换成 https,而那条 IPC 自己的闸门就是 64MB。
 * 超过它的素材进来了也永远换不成 https,只会以 base64 跟着卡片一遍遍写进
 * IndexedDB —— 救不回来的东西,别让它进门。
 */
const MAX_INLINE_MATERIAL_BYTES = 64 * 1024 * 1024

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/**
 * File → 素材:优先取真实本地路径(零字节过 IPC,主进程直接读文件/中转 COS);
 * 合成 File(粘贴等)才读 dataURL 兜底。
 *
 * 兜底这条路不设体积上限 —— 体积该由上游裁决,我们猜的数字只会误伤。系统拖拽
 * 和文件选择器给的 File 都带真实路径,走不到这儿;能落到 dataURL 的只有剪贴板
 * 粘贴、网页拖拽这类本来就在内存里的小文件。读失败(超大导致 OOM 等)由
 * FileReader 自己抛,照旧返回 null。
 *
 * `allowInline: false` 关掉兜底(视频用)—— 见 addFiles 里的说明。
 */
async function fileToMaterial(
  file: File,
  allowInline = true,
): Promise<VideoWorkbenchMaterial | null> {
  const path = getFilePathSafe(file)
  if (path) return { name: file.name, src: path }
  if (!allowInline) return null
  if (file.size > MAX_INLINE_MATERIAL_BYTES) return null
  try {
    return { name: file.name, src: await readAsDataUrl(file) }
  } catch {
    return null
  }
}

function classifyFiles(files: File[]): { images: File[]; videos: File[]; audios: File[] } {
  const images: File[] = []
  const videos: File[] = []
  const audios: File[] = []
  for (const f of files) {
    if (f.type.startsWith('image/')) images.push(f)
    else if (f.type.startsWith('video/')) videos.push(f)
    else if (f.type.startsWith('audio/')) audios.push(f)
  }
  return { images, videos, audios }
}

/** 人像库素材项 → 工作台素材(展示名 + asset:// 源 + 预览地址)。 */
function assetToMaterial(asset: PortraitAssetItem): VideoWorkbenchMaterial {
  return {
    name: asset.name || asset.assetId,
    src: asset.assetUrl || `asset://${asset.assetId}`,
    ...(asset.previewUrl ? { previewUrl: asset.previewUrl } : {}),
  }
}

function assetKind(asset: PortraitAssetItem): MediaTokenKind {
  const k = String(asset.kind)
  return k === 'video' ? 'video' : k === 'audio' ? 'audio' : 'image'
}

const KIND_TO_FIELD = {
  image: 'referenceImages',
  video: 'referenceVideos',
  audio: 'referenceAudios',
} as const

function statusLabel(card: VideoWorkbenchCard, elapsed: number): string {
  switch (card.status) {
    case 'preparing':
      return '正在准备素材…'
    case 'queued':
      return `排队中 · ${elapsed}s`
    case 'running':
      return `渲染中 · ${elapsed}s(通常 1–3 分钟)`
    default:
      return ''
  }
}


/**
 * 万相的「文档 / 网页链接」槽。
 *
 * 一个输入框，粘什么就是什么：`.pdf` 地址 → 文档，文章地址 → 链接。分类逻辑在
 * `shared/wan3Document`（判 pathname 的扩展名，不看 query/hash），与主进程组包
 * 共用同一份，避免界面上标着「文档」而发出去被当成链接。
 *
 * 用本地 state 缓输入中的原文而不是每次按键都写卡片：地址打到一半必然不是合法
 * URL，边打边写会让卡片在「已设置/未设置」之间反复横跳，还会污染撤销栈。
 */
function DocumentOrLinkSlot({
  value,
  busy,
  onChange,
}: {
  value: string | undefined
  busy: boolean
  onChange: (next: string) => void
}) {
  const parsed = parseDocumentOrLink(value)
  // 有值时收成 chip，空着时是一条虚线添加位，只有真正在输入时才展开成输入框。
  // 这个槽位是可选的，常驻一个空输入框会让每张卡都显得比实际复杂。
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  // 卡片被外部改动（agent 写 IR / 撤销）时跟随，但不打断正在输入的人。
  useEffect(() => {
    if (!editing) setDraft(parseDocumentOrLink(value)?.url ?? '')
  }, [value, editing])

  const commit = (raw: string): void => {
    const trimmed = raw.trim()
    setEditing(false)
    if (!trimmed) {
      onChange('')
      return
    }
    const next = documentOrLinkFromUrl(trimmed)
    // 不是 http(s) 就不写入 —— 万相只认公网直链，存下来只会在提交时才炸。
    if (next) onChange(serializeDocumentOrLink(next))
  }

  const invalid = editing && draft.trim().length > 0 && classifyWan3DocumentOrLink(draft) === null

  if (parsed && !editing) {
    return (
      <div className="flex items-center gap-1.5 text-xs">
        <button
          type="button"
          disabled={busy}
          title={`${parsed.url}\n点击修改`}
          className="flex items-center gap-1.5 min-w-0 max-w-full border border-[#3F3F46] bg-[#18181B] px-2 py-1 text-white/75 hover:border-[#FCE300] hover:text-[#FCE300] transition-colors disabled:opacity-60"
          onClick={() => { setDraft(parsed.url); setEditing(true) }}
        >
          {/* 判定结果必须看得见 —— 用户没有手动开关，得知道系统认成了什么 */}
          <span className="shrink-0">{parsed.type === 'file' ? '📄' : '🔗'}</span>
          <span className="truncate">{parsed.displayName ?? parsed.url}</span>
        </button>
        <button
          type="button"
          aria-label="移除文档或链接"
          disabled={busy}
          className="text-white/40 hover:text-red-400 px-1 shrink-0 disabled:opacity-60"
          onClick={() => onChange('')}
        >
          ✕
        </button>
      </div>
    )
  }

  if (!editing) {
    return (
      <button
        type="button"
        disabled={busy}
        title="万相 3.0 可以附带一份文档或一个网页链接作为参考（各限 1 个，二选一）"
        className="flex items-center gap-1.5 border border-dashed border-[#3F3F46] px-2 py-1 text-xs text-white/40 hover:border-[#FCE300] hover:text-[#FCE300] transition-colors disabled:opacity-60"
        onClick={() => setEditing(true)}
      >
        <span aria-hidden="true">＋</span> 文档 / 网页链接
      </button>
    )
  }

  return (
    <div className="space-y-1">
      <input
        type="url"
        autoFocus
        value={draft}
        disabled={busy}
        placeholder="粘贴 PDF / Word 等文档地址，或一个网页链接"
        aria-label="文档或网页链接"
        className={`w-full bg-[#18181B] border px-2 py-1.5 text-xs text-white/80 focus:outline-none focus:border-[#FCE300] disabled:opacity-60 ${
          invalid ? 'border-orange-400/60' : 'border-[#3F3F46]'
        }`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit((e.target as HTMLInputElement).value)
          // Esc 放弃这次编辑，回到原值 —— 不写入任何东西。
          if (e.key === 'Escape') { setEditing(false); setDraft(parsed?.url ?? '') }
        }}
      />
      <p className={`text-[10px] ${invalid ? 'text-orange-300' : 'text-white/35'}`}>
        {invalid
          ? '需要 http(s) 开头的公网地址'
          : '按后缀自动判定文档还是链接；回车确认，Esc 取消'}
      </p>
    </div>
  )
}

interface WorkbenchCardProps {
  card: VideoWorkbenchCard
  index: number
  onDragStateChange: (dragging: boolean) => void
}

export const WorkbenchCard = memo(function WorkbenchCard({ card, index, onDragStateChange }: WorkbenchCardProps) {
  const updateCard = useVideoWorkbenchStore((s) => s.updateCard)
  const removeCard = useVideoWorkbenchStore((s) => s.removeCard)
const resaveCard = useVideoWorkbenchStore((s) => s.resaveCard)
  const moveCard = useVideoWorkbenchStore((s) => s.moveCard)
  const addMaterials = useVideoWorkbenchStore((s) => s.addMaterials)
  const removeMaterial = useVideoWorkbenchStore((s) => s.removeMaterial)
  const moveMaterial = useVideoWorkbenchStore((s) => s.moveMaterial)
  const startCards = useVideoWorkbenchStore((s) => s.startCards)
  const addCards = useVideoWorkbenchStore((s) => s.addCards)
  const finalizeDrafts = useVideoWorkbenchStore((s) => s.finalizeDrafts)
  const cancelCards = useVideoWorkbenchStore((s) => s.cancelCards)
  const billingSource = useEffectiveBillingSource()
  const selected = useVideoWorkbenchStore((s) => s.selectedCardIds.includes(card.id))
  const selectCard = useVideoWorkbenchStore((s) => s.selectCard)
  // 索引命名用的剧名 / 分段名:只订阅对应字符串,避免其它卡片变更触发本卡重渲染。
  const boardName = useVideoWorkbenchStore((s) => {
    const bid = card.boardId ?? s.activeBoardId
    return s.boards.find((b) => b.id === bid)?.name
  })
  const projectId = useVideoWorkbenchStore((s) => {
    const bid = card.boardId ?? s.activeBoardId
    return s.boards.find((b) => b.id === bid)?.projectId ?? s.activeProjectId
  })
  const projectName = useVideoWorkbenchStore((s) => {
    const bid = card.boardId ?? s.activeBoardId
    const pid = s.boards.find((b) => b.id === bid)?.projectId ?? s.activeProjectId
    return s.projects.find((p) => p.id === pid)?.name
  })

  const busy = card.status === 'preparing' || card.status === 'queued' || card.status === 'running'

  // 可选档位 = 能力表里开放了工作台模式的模型(见 useSeedanceModels),不在渲染端自己枚举能力表。
  const availableModels = useSeedanceModels()
  const modelCaps = capabilitiesFor(card.model)
  const isAudioChannel = modelCaps.channel === 'audio'
  useEffect(() => {
    const next = normalizeSeedAudioAtTokens(card.prompt)
    if (next !== card.prompt) updateCard(card.id, { prompt: next })
  }, [card.prompt, card.id, updateCard])
  // 可选分辨率按计费来源算:2.5 自填 Key 只有 480p/720p,平台余额还有 1080p / 4k。
  const modelResolutions = resolutionsFor(card.model, billingSource)
  // 样片:开关只在 2.5 + 平台余额下生效;不满足时开关置灰并说明原因,提交也照常出正片。
  const draftToggle = draftToggleAvailability(card.model, billingSource)
  const draftOn = effectiveDraft(card) && draftToggle.available
  const draftFinal = draftFinalAvailability(card, billingSource)
  // 成片档位按模型能力表(目前 2.5 全渠道均为 1080P / 4K)。
  const draftFinalOptions = draftFinalResolutionsFor(card.model)
  const durationLocked = card.mode === 'edit_video'
  const durationOptions = useMemo(
    () => durationOptionsFor(card.model, card.mode),
    [card.model, card.mode],
  )

  const [cancelling, setCancelling] = useState(false)
  // running 档的「放弃」要二次确认（不可逆且照样计费）；任务一离开进行中就复位
  const [confirmAbandon, setConfirmAbandon] = useState(false)
  useEffect(() => {
    if (!busy) setConfirmAbandon(false)
  }, [busy])

  // 生成耗时 ticker(仅活跃时跑)。起点必须是 startedAt:每条进度广播都会 bump
  // updatedAt,用它做起点秒表会被广播打回 0(老卡没有 startedAt,退回旧行为)。
  const startedAt = card.startedAt ?? card.updatedAt
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!busy) return
    const tick = (): void => setElapsed(Math.max(0, Math.round((Date.now() - startedAt) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [busy, startedAt])

  // ---- 卡片排序拖拽(手柄触发)与文件投放(整卡)----
  const [dragging, setDragging] = useState(false)
  const [dropEdge, setDropEdge] = useState<'above' | 'below' | null>(null)
  const [fileOver, setFileOver] = useState(false)
  const dragCounter = useRef(0)
  const cardRef = useRef<HTMLDivElement>(null)

  const carriesDropMedia = (dt: DataTransfer): boolean =>
    dt.types.includes('Files')
    || dt.types.includes(FILE_PATHS_MIME)
    || dragCarriesChatMedia(dt)
    || dt.types.includes('text/uri-list')

  const handleDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(CARD_DRAG_MIME)) {
      e.preventDefault()
      const rect = cardRef.current?.getBoundingClientRect()
      if (rect) setDropEdge(e.clientY < rect.top + rect.height / 2 ? 'above' : 'below')
    } else if (carriesDropMedia(e.dataTransfer)) {
      // 文件栏 / 聊天媒体 / 浏览器外链图片没有 dataTransfer.files ——
      // 不在这里 preventDefault,浏览器压根不会派发 drop,表现为「拖过去没反应」。
      e.preventDefault()
    }
  }

  const handleDrop = (e: DragEvent) => {
    const draggedId = e.dataTransfer.getData(CARD_DRAG_MIME)
    dragCounter.current = 0
    setFileOver(false)
    if (draggedId) {
      e.preventDefault()
      const rect = cardRef.current?.getBoundingClientRect()
      const before = rect ? e.clientY < rect.top + rect.height / 2 : true
      setDropEdge(null)
      if (draggedId !== card.id) {
        // index / moveCard 都是「本页内」下标:同页卡片按 order 排序后计算来源位。
        const boardCards = useVideoWorkbenchStore
          .getState()
          .cards.filter((c) => c.boardId === card.boardId)
          .sort((a, b) => a.order - b.order)
        const fromIndex = boardCards.findIndex((c) => c.id === draggedId)
        let target = before ? index : index + 1
        if (fromIndex >= 0 && fromIndex < target) target -= 1
        if (fromIndex >= 0) moveCard(draggedId, target)
      }
      return
    }
    // Codex 聊天气泡拖过来的媒体优先于 dataTransfer.files:
    // 在真实 Chromium 里拖拽带图片的元素时，浏览器往往会往 dataTransfer.files 塞入
    // 一份当前渲染的 512px 缩略图合成 File；若先检查 files 就会吃进缩略图而丢掉原图。
    const chatMedia = parseChatMediaDrop(e.dataTransfer)
    if (chatMedia) {
      if (busy) return
      e.preventDefault()
      if (chatMedia.kind === 'image') {
        const cleanUri = stripCosThumb(chatMedia.uri)
        if (/^https?:\/\//i.test(cleanUri)) {
          addExternalImage({ name: chatMedia.name, src: cleanUri })
        } else if (chatMedia.localPath) {
          const grouped = materialsFromPaths([chatMedia.localPath])
          if (grouped.image.length > 0) {
            addPathMaterials([chatMedia.localPath])
          } else {
            // 某些内容寻址或无标准扩展名的本地原图文件也应直接作为参考图收下
            addExternalImage({ name: chatMedia.name, src: chatMedia.localPath })
          }
        } else if (/^data:image\//i.test(chatMedia.uri)) {
          addExternalImage({ name: chatMedia.name, src: chatMedia.uri })
        }
      } else if (chatMedia.localPath) {
        addPathMaterials([chatMedia.localPath])
      } else if (/^https?:\/\//i.test(chatMedia.uri)) {
        const field = KIND_TO_FIELD[chatMedia.kind]
        const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
        const remaining = modeLimit(card.mode, chatMedia.kind, card.model) - (current?.[field].length ?? 0)
        if (remaining > 0) {
          addMaterials(card.id, field, [{ name: chatMedia.name, src: chatMedia.uri }])
        }
      }
      return
    }
    // 文件栏(FileExplorerPanel)拖过来的:只有路径,没有 File。它与工作台同屏
    // (文件栏挂在 AgentChatPanel 上,是全局坞),所以这是个日常动作,此前却整类
    // 被忽略 —— 用户只能先在系统资源管理器里找到同一个文件再拖一次。
    const droppedPaths = parseFileDrop(e.dataTransfer)
    if (droppedPaths.length > 0) {
      if (busy) return
      e.preventDefault()
      addPathMaterials(droppedPaths)
      return
    }
    const files = [...(e.dataTransfer.files ?? [])]
    if (files.length > 0) {
      if (busy) return
      e.preventDefault()
      void addFiles(files)
      return
    }
    // 从浏览器直接拖一张图过来:没有 File,只有一条地址(text/uri-list)。
    // 此前这一整类拖放被静默忽略,用户只能先另存到本地再拖进来。
    if (busy) return
    const dropped = externalImageMaterialFromText(
      e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'),
    )
    if (!dropped) return
    e.preventDefault()
    addExternalImage(dropped)
  }

  /**
   * 一串本地路径入素材(文件栏拖放)。按扩展名归类,各类都尊重当前模式的上限,
   * 与人像库确认那条路同一套「剩余额度」算法。
   */
  const addPathMaterials = (paths: string[]): void => {
    const grouped = materialsFromPaths(paths)
    const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
    for (const kind of ['image', 'video', 'audio'] as const) {
      if (grouped[kind].length === 0) continue
      const remaining = modeLimit(card.mode, kind, card.model) - (current?.[KIND_TO_FIELD[kind]].length ?? 0)
      if (remaining <= 0) continue
      addMaterials(card.id, KIND_TO_FIELD[kind], grouped[kind].slice(0, remaining))
    }
  }

  /** 外链图片入素材(拖放/粘贴共用)。超出该模式的图片上限时不入。 */
  const addExternalImage = (material: VideoWorkbenchMaterial): void => {
    const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
    const limit = modeLimit(card.mode, 'image', card.model)
    if (!current || limit <= 0 || current.referenceImages.length >= limit) return
    if (current.referenceImages.some((m) => m.src === material.src)) return
    addMaterials(card.id, 'referenceImages', [material])
  }

  /** 粘贴一条图片地址即入素材;粘贴文件由浏览器走 files 分支,这里只管文本。 */
  const handlePaste = (e: React.ClipboardEvent): void => {
    if (busy) return
    // 提示词里贴网址是正常写作动作,不能被劫走(事件从输入框冒泡上来)。
    if (!pasteTargetAcceptsMaterial(e.target)) return
    if (e.clipboardData.files.length > 0) return
    const pasted = externalImageMaterialFromText(e.clipboardData.getData('text/plain'))
    if (!pasted) return
    e.preventDefault()
    addExternalImage(pasted)
  }

  const addFiles = async (files: File[]) => {
    const { images, videos, audios } = classifyFiles(files)
    const toMaterials = async (list: File[], allowInline = true) =>
      (await Promise.all(list.map((f) => fileToMaterial(f, allowInline))))
        .filter((m): m is VideoWorkbenchMaterial => m !== null)
    // 体积闸只拦「走内存那条路」的:没有磁盘路径、又超过内联上限。视频不在此列,
    // 它下面有自己那条更明确的提示(无论多大都不收内联)。静默丢掉是最坏的选择 ——
    // 用户只会以为拖拽失灵。
    const tooBig = files.filter(
      (f) =>
        !f.type.startsWith('video/')
        && !getFilePathSafe(f)
        && f.size > MAX_INLINE_MATERIAL_BYTES,
    )
    if (tooBig.length) {
      useToastStore.getState().addToast({
        type: 'warning',
        message: `${tooBig.length > 1 ? `${tooBig.length} 份素材` : `「${tooBig[0].name}」`}没有本地文件且超过 64MB,进来了也无法上传。先保存到本地再拖进来 —— 本地文件走磁盘流式上传,没有体积限制。`,
      })
    }
    // 只进卡片素材区;人像库入库改由生成时兜底(工具栏总闸),上传不再顺带。
    if (images.length && modeLimit(card.mode, 'image', card.model) > 0) {
      addMaterials(card.id, 'referenceImages', await toMaterials(images))
    }
    if (videos.length && modeLimit(card.mode, 'video', card.model) > 0) {
      // 视频不走 dataURL 兜底。分界不在「图片 vs 视频」,在**字节走不走内存**:
      // 有路径的视频由主进程从磁盘流式传 COS,不进渲染堆也不进 IPC,没有体积上限;
      // 没路径就只能整个读进内存再过一次 IPC,而 Electron 的 IPC 对二进制没有零拷贝
      // (所有 IPC 方法都经 v8::ValueSerializer 深拷贝,transfer list 只认 MessagePort),
      // 一条载荷同时存在两份副本。之后它还会以 base64 常驻 IndexedDB、每次提交再过一遍。
      //
      // 图片认这个代价(剪贴板截图没有别的路);视频不认 —— 用户右键存到本地就能换来
      // 流式上传,所以拒收并指路,比默默扛着一坨 base64 诚实。
      const accepted = await toMaterials(videos, false)
      if (accepted.length < videos.length) {
        useToastStore.getState().addToast({
          type: 'warning',
          message: '这个视频没有本地文件(多半是从网页拖来的)。先保存到本地再拖进来 —— 那样会走流式上传,也没有体积限制。',
        })
      }
      if (accepted.length) addMaterials(card.id, 'referenceVideos', accepted)
    }
    if (audios.length && modeLimit(card.mode, 'audio', card.model) > 0) {
      addMaterials(card.id, 'referenceAudios', await toMaterials(audios))
    }
  }

  // ---- 富文本输入的媒体引用(chip 缩略图 / @ 建议数据源)----
  // chip 是 HTML 字符串渲染,跑不了 hook,缩略图地址必须先在这里统一解析:
  // 本地路径经 useMaterialThumbSrcs(IPC → blob:)转可渲染地址(直接塞
  // local-file:// 会裂图,见 MaterialThumb 注释),解析完成前回落 emoji。
  const thumbEntries = useMemo<MaterialThumbEntry[]>(() => {
    const entries: MaterialThumbEntry[] = []
    card.referenceImages.forEach((m) => entries.push({ kind: 'image', material: m }))
    card.referenceVideos.forEach((m) => entries.push({ kind: 'video', material: m }))
    card.referenceAudios.forEach((m) => entries.push({ kind: 'audio', material: m }))
    return entries
  }, [card.referenceImages, card.referenceVideos, card.referenceAudios])
  const thumbSrcs = useMaterialThumbSrcs(thumbEntries)
  const mediaRefs = useMemo<PromptMediaRef[]>(() => {
    const refs: PromptMediaRef[] = []
    const imageCount = card.referenceImages.length
    const videoCount = card.referenceVideos.length
    card.referenceImages.forEach((m, i) =>
      refs.push({ kind: 'image', index1: i + 1, name: m.name, thumbSrc: thumbSrcs[i] }),
    )
    card.referenceVideos.forEach((m, i) =>
      refs.push({ kind: 'video', index1: i + 1, name: m.name, thumbSrc: thumbSrcs[imageCount + i] }),
    )
    card.referenceAudios.forEach((m, i) =>
      refs.push({ kind: 'audio', index1: i + 1, name: m.name, thumbSrc: thumbSrcs[imageCount + videoCount + i] }),
    )
    return refs
  }, [card.referenceImages, card.referenceVideos, card.referenceAudios, thumbSrcs])

  /** 删除素材:同步删掉提示词里的 token 并把同类后续序号 -1(soraui removeMedia)。 */
  const handleRemoveMaterial = useCallback(
    (kind: MediaTokenKind, index: number) => {
      removeMaterial(card.id, KIND_TO_FIELD[kind], index)
      const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
      if (!current) return
      const nextPrompt = removeTokenAndReindex(current.prompt, kind, index + 1)
      if (nextPrompt !== current.prompt) updateCard(card.id, { prompt: nextPrompt })
    },
    [card.id, removeMaterial, updateCard],
  )

  /** 素材拖拽换位:同步重映射提示词 token 序号,chip 引用不受顺序调整影响。 */
  const handleReorderMaterial = useCallback(
    (kind: MediaTokenKind, fromIndex: number, toIndex: number) => {
      moveMaterial(card.id, KIND_TO_FIELD[kind], fromIndex, toIndex)
      const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
      if (!current) return
      const nextPrompt = remapTokensForMove(current.prompt, kind, fromIndex + 1, toIndex + 1)
      if (nextPrompt !== current.prompt) updateCard(card.id, { prompt: nextPrompt })
    },
    [card.id, moveMaterial, updateCard],
  )

  /** @ 建议「本页其他卡片素材」分组:当前页其他卡片素材(按页内序号 #01/#02 排序,去重排除本卡已有,且过滤掉本卡模式不接受的媒体类型)。 */
  const getPageMaterials = useCallback((): PageMaterialRef[] => {
    const state = useVideoWorkbenchStore.getState()
    const current = state.cards.find((c) => c.id === card.id)
    const own = new Set(
      [
        ...(current?.referenceImages ?? []),
        ...(current?.referenceVideos ?? []),
        ...(current?.referenceAudios ?? []),
      ].map((m) => m.src),
    )
    const boardCards = state.cards
      .filter((c) => c.boardId === card.boardId)
      .sort((a, b) => a.order - b.order)
    const seen = new Set<string>()
    const out: PageMaterialRef[] = []
    const mode = current?.mode ?? card.mode
    const model = current?.model ?? card.model
    const allowedKinds: Record<MediaTokenKind, boolean> = {
      image: modeLimit(mode, 'image', model) > 0,
      video: modeLimit(mode, 'video', model) > 0,
      audio: modeLimit(mode, 'audio', model) > 0,
    }
    boardCards.forEach((c, boardIdx) => {
      // 「本页其他卡片素材」只收当前页的其他卡片(页与页之间素材隔离)
      if (c.id === card.id) return
      const cardNumber = boardIdx + 1
      const rawSummary = c.summary?.trim() || c.prompt.replace(/【@[^】]+】/g, '').replace(/\s+/g, ' ').trim()
      const cardSummary = rawSummary.length > 18 ? `${rawSummary.slice(0, 18)}…` : rawSummary
      const collect = (kind: MediaTokenKind, list: VideoWorkbenchMaterial[]) => {
        if (!allowedKinds[kind]) return
        list.forEach((m, slotIdx) => {
          if (own.has(m.src) || seen.has(m.src)) return
          seen.add(m.src)
          // 可直连地址(previewUrl / data: / https)首帧即出图;本地路径 / asset:// / 视频帧由
          // RichPromptInput 内 useMaterialThumbSrcs 惰性解析(复用共享 blob 缓存)
          const direct =
            m.previewUrl ?? (m.src.startsWith('data:') || m.src.startsWith('http') ? m.src : undefined)
          out.push({
            kind,
            material: m,
            sourceCardNumber: cardNumber,
            sourceIndex1: slotIdx + 1,
            ...(cardSummary ? { sourceCardSummary: cardSummary } : {}),
            ...(direct ? { thumbSrc: direct } : {}),
          })
        })
      }
      collect('image', c.referenceImages)
      collect('video', c.referenceVideos)
      collect('audio', c.referenceAudios)
    })
    return out
  }, [card.id, card.boardId, card.mode, card.model])

  /** @ 建议选中其他卡片素材:入本卡素材并返回 token 序号(超限时弹提示并返回 null)。 */
  const handlePickMaterial = useCallback(
    (ref: PageMaterialRef): { kind: MediaTokenKind; index1: number } | null => {
      const field = KIND_TO_FIELD[ref.kind]
      const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
      if (!current) return null
      const list = current[field]
      const existing = list.findIndex((m) => m.src === ref.material.src)
      if (existing >= 0) return { kind: ref.kind, index1: existing + 1 }
      const limit = modeLimit(current.mode, ref.kind, current.model)
      if (list.length >= limit) {
        const kindLabel = ref.kind === 'image' ? '参考图' : ref.kind === 'video' ? '参考视频' : '参考音频'
        useToastStore.getState().addToast({
          type: 'warning',
          message: limit <= 0
            ? `当前模式不支持添加${kindLabel}，请先切换为全能参考等支持该素材的模式`
            : `本卡${kindLabel}已达上限（${limit} 个），无法继续加入`,
        })
        return null
      }
      addMaterials(card.id, field, [ref.material])
      return { kind: ref.kind, index1: list.length + 1 }
    },
    [card.id, addMaterials],
  )

  // 人像库选择器
  const [pickerOpen, setPickerOpen] = useState(false)
  // 「任务详情」面板(任务号 / 上游任务号 / 请求参数 / 结果地址,可整份复制)
  const [detailOpen, setDetailOpen] = useState(false)
  // 「图片链接」输入行(拖放/粘贴之外的显式入口)
  const [urlInputOpen, setUrlInputOpen] = useState(false)
  const [urlDraft, setUrlDraft] = useState('')
  const handlePortraitConfirm = useCallback(
    (assets: PortraitAssetItem[]) => {
      const grouped: Record<MediaTokenKind, VideoWorkbenchMaterial[]> = { image: [], video: [], audio: [] }
      for (const asset of assets) grouped[assetKind(asset)].push(assetToMaterial(asset))
      const current = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
      for (const kind of ['image', 'video', 'audio'] as const) {
        if (grouped[kind].length === 0) continue
        const remaining = modeLimit(card.mode, kind, card.model) - (current?.[KIND_TO_FIELD[kind]].length ?? 0)
        if (remaining <= 0) continue
        addMaterials(card.id, KIND_TO_FIELD[kind], grouped[kind].slice(0, remaining))
      }
    },
    [card.id, card.mode, addMaterials],
  )

  // ---- 高级编辑(仅收 `edit` taskMode 的模型:2.5 / 2.5 Flash 的「编辑视频」)----
  // 它解决的是「改哪儿说不清楚」:在参考视频的某一帧上圈一下、标个号,把这张带
  // 标注的图当参考图发出去,比任何措辞都准。入口只在**真能用**时出现:换模型/
  // 换模式/没视频素材时按钮消失,而不是点了才报错。
  const [aveOpen, setAveOpen] = useState(false)
  const editableVideo = card.referenceVideos[0]
  // 按能力表判而不是写死 `=== '2.5'`:Flash 与 2.5 同样收 `edit`,写死就会让 Flash 卡片平白少一个入口。
  const canAdvancedEdit =
    capabilitiesFor(card.model).taskModes.includes('edit') && card.mode === 'edit_video' && editableVideo !== undefined
  /**
   * 抽帧源**刻意保留 blob:**,不要跟着播放那几处改成 `toStreamableUri`。
   *
   * 播放类表面(ResultVideoPlayer / MaterialPreviewModal)已经迁到流式协议,省内存
   * 又能拖进度条。这里不能跟：高级编辑要把 `<video>` 画到 canvas 上再 `toDataURL`
   * 取像素,而 canvas 一旦画进**跨源**内容就会被污染,`toDataURL` 直接抛 SecurityError。
   * `blob:` 是同源的,`local-file://` 不是。
   *
   * 真要迁,前置条件是给协议加 `corsEnabled` + 响应带 `Access-Control-Allow-Origin`,
   * 再给 `<video>` 设 `crossOrigin="anonymous"` —— 那是独立一笔,而且会动到刚验证通过
   * 的协议配置,不该顺手做。
   *
   * `fullFidelity` 同样不能去掉:抽帧要原始像素,缩略图那条路出来的是 256px JPEG。
   */
  const aveVideoSrc = useResolvedMediaSrc(
    canAdvancedEdit && aveOpen ? editableVideo.src : '',
    'video',
    { fullFidelity: true },
  )

  /**
   * 高级编辑保存:拍平帧进参考图,并在提示词末尾补上对应的 `@ImageN` + 备注。
   *
   * 序号按**加入后**的位置算,所以要在 addMaterials 之后重新读一次卡片 —— 中途
   * 可能被模式上限截断,拿加入前的长度去推会指到不存在的素材上。
   */
  const handleAdvancedEditApply = useCallback(
    (frames: AdvancedEditFrame[], note: string) => {
      if (frames.length === 0) return
      const state = useVideoWorkbenchStore.getState()
      const before = state.cards.find((c) => c.id === card.id)?.referenceImages.length ?? 0
      const remaining = modeLimit(card.mode, 'image', card.model) - before
      if (remaining <= 0) {
        useToastStore.getState().addToast({ type: 'error', message: '参考图已达该模式上限,先删几张再添加' })
        return
      }
      const accepted = frames.slice(0, remaining)
      // 就当一张普通参考图加进去:内联字节的转存由 materialTransfer 统一接管
      // (与粘贴图同路),回来会把 src 换成 COS 的 https 地址。
      addMaterials(
        card.id,
        'referenceImages',
        accepted.map((f) => ({ name: `${frameAnnotationLabel(f.timeSec)}.jpg`, src: f.dataUrl })),
      )
      const after = useVideoWorkbenchStore.getState().cards.find((c) => c.id === card.id)
      if (!after) return
      const tokens = accepted.map((_, i) => mediaToken('image', before + i + 1)).join(' ')
      const nextPrompt = [after.prompt, tokens, note].filter((s) => s && s.trim()).join(' ').trim()
      if (nextPrompt !== after.prompt) updateCard(card.id, { prompt: nextPrompt })
      if (accepted.length < frames.length) {
        useToastStore.getState().addToast({
          type: 'warning',
          message: `参考图上限,只加入了 ${accepted.length}/${frames.length} 帧`,
        })
      }
    },
    [card.id, card.mode, card.model, addMaterials, updateCard],
  )

  const modeSpec = getModeSpec(card.mode)
  const hasResultVideo = hasPlaybackSource(card)
  const versions = card.versions ?? []
  // 预览下标:纯 UI 状态,不持久化。新版本到达时自动跳过去 —— 那正是用户在等的东西。
  const [versionIdx, setVersionIdx] = useState(versions.length > 0 ? versions.length - 1 : 0)
  useEffect(() => {
    setVersionIdx(versions.length > 0 ? versions.length - 1 : 0)
  }, [versions.length])
  // 渲染中显示历史版本;没有版本记录(老数据)时退回卡片自身的结果字段。
  //
  // 最新那一版 = 卡片当前的结果,以卡片字段为准、版本记录兜底。不能只看版本记录:
  // 早于「持久地址回填」那批老卡,版本条目里没有 localPath,只看它就会跳过本地副本
  // 直接去播那条早已过期的上游地址,而卡片底部却拿 card.localPath 写着「已保存」。
  const showingLatest = versions.length === 0 || versionIdx === versions.length - 1
  const shownVersion = versions[versionIdx]
  const footerTaskId = showingLatest ? card.taskId : shownVersion?.taskId
  const playbackSource: PlaybackSource = showingLatest
    ? {
        localPath: card.localPath ?? shownVersion?.localPath,
        remoteUrl: card.remoteUrl ?? shownVersion?.remoteUrl,
        videoUrl: card.videoUrl ?? shownVersion?.videoUrl,
      }
    : shownVersion ?? card
  // 播放器报「本地副本读不出」:persistence 仍是 done,但文件已不在(被清理/被挪)。
  // 这时要把免费的「重新保存」亮出来,不然用户只看得见花钱的「重新生成」。
  // 重新保存成功会换 localPath,key 变化让这个标记自然归零。
  const [localGone, setLocalGone] = useState(false)
  useEffect(() => { setLocalGone(false) }, [card.localPath])
  const [savingVideo, setSavingVideo] = useState(false)

  const shownDraft = showingLatest
    ? Boolean(card.draftRun || shownVersion?.spec.draft)
    : Boolean(shownVersion?.spec.draft)
  const downloadName = buildWorkbenchVideoFileName({
    projectName,
    boardName,
    cardNumber: index + 1,
    versionSeq: shownVersion?.seq,
    versionCount: versions.length,
    isDraft: shownDraft,
    ext: inferVideoExt(playbackSource.localPath, card.outputFormat),
  })
  const downloadSourceUri = (!localGone && playbackSource.localPath)
    ? playbackSource.localPath
    : (playbackSource.remoteUrl ?? playbackSource.videoUrl)
  const shownAudioUrl = showingLatest ? card.resultAudioUrl : shownVersion?.resultAudioUrl
  const audioOnly = !playbackSource.videoUrl && Boolean(
    shownAudioUrl || (card.model === 'seed-audio-1.5' && (playbackSource.localPath || playbackSource.remoteUrl)),
  )
  const audioSrc = audioOnly
    ? (
      (!localGone && playbackSource.localPath)
        ? toStreamableUri(playbackSource.localPath)
        : (playbackSource.remoteUrl || shownAudioUrl)
    )
    : undefined
  const canResave = Boolean(
    card.taskId
    || card.videoUrl
    || (shownAudioUrl && (/^https?:\/\//i.test(shownAudioUrl) || shownAudioUrl.startsWith('data:audio/'))),
  )

  const handleDownloadVideo = async (): Promise<void> => {
    if (!downloadSourceUri || savingVideo) return
    setSavingVideo(true)
    try {
      const outcome = await saveImageAs(downloadSourceUri, downloadName)
      if (outcome === 'ok') {
        useToastStore.getState().addToast({ type: 'success', message: `已保存: ${downloadName}`, duration: 2200 })
      } else if (outcome !== 'canceled') {
        useToastStore.getState().addToast({ type: 'error', message: `保存失败: ${outcome.error}` })
      }
    } finally {
      setSavingVideo(false)
    }
  }

  return (
    <div
      ref={cardRef}
      data-testid={`vw-card-${card.id}`}
      className={[
        'vw-card border bg-[#111113] relative',
        // 选中只换边框色:加投影/填充会遮挡内容,而卡片主体全是可读信息
        selected ? 'border-[#FCE300]' : 'border-[#3F3F46]',
        dragging ? 'vw-dragging' : '',
        dropEdge === 'above' ? 'vw-drop-above' : dropEdge === 'below' ? 'vw-drop-below' : '',
        fileOver ? 'vw-file-over' : '',
      ].join(' ')}
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (e.dataTransfer.types.includes(CARD_DRAG_MIME)) setDropEdge(null)
        if (carriesDropMedia(e.dataTransfer)) {
          dragCounter.current -= 1
          if (dragCounter.current <= 0) setFileOver(false)
        }
      }}
      onDragEnter={(e) => {
        if (carriesDropMedia(e.dataTransfer) && !busy) {
          dragCounter.current += 1
          setFileOver(true)
        }
      }}
      onDrop={handleDrop}
      onPaste={handlePaste}
    >
      {/* 头部:序号 + 拖拽手柄 + 状态徽标 + 删除。
          这一行是**唯一**的选中命中区,也是**整条可拖区** —— 卡片主体密布输入框与
          药丸,整卡点选/整卡可拖都会和它们打架。
          `select-none` 不是装饰:没有它,按住这一行往外拖会变成「选中 #02 这几个字」,
          拖拽压根不启动(用户报的就是这个)。 */}
      <div
        data-testid="vw-card-header"
        // py-3 而不是 pt-3:这一行既是选中命中区又是拖拽抓手,原来只有上内边距,
        // 实际可点高度只有文字那么高(约 18px),要「瞄准」才点得中。加下内边距把
        // 它撑到约 40px —— 仍然只占卡片顶部一条,不侵占主体的输入框与药丸。
        // cursor-grab 让「这里能拖」不必靠猜。
        className={[
          'flex items-center gap-2 px-4 py-3 select-none cursor-grab active:cursor-grabbing',
          // 悬停给一点底色:命中区看不见时,用户不知道该往哪儿按
          'hover:bg-white/[0.04] transition-colors',
          selected ? 'bg-[#FCE300]/[0.07]' : '',
        ].join(' ')}
        title="拖动:页内排序 / 拖进聊天栏交给模型(卡片清单 + 产物);单击选中(Ctrl 加选 · Shift 选区间)"
        draggable
        onDragStart={(e) => {
          // 从行内按钮(删除等)起手不该变成拖卡
          if ((e.target as HTMLElement).closest('button')) {
            e.preventDefault()
            return
          }
          // 页内排序只认被拖那一张,即便当时选中了好几张 —— 换位语义不变。
          e.dataTransfer.setData(CARD_DRAG_MIME, card.id)

          // 拖未选中的卡 → 先把选区换成它(FileTreeNode 同款):这样「拖出去的」
          // 恒等于「选中的」,而选中态本身会随每次工作台工具调用带给 agent。
          const before = useVideoWorkbenchStore.getState()
          if (!before.selectedCardIds.includes(card.id)) before.selectCard(card.id)
          // 同步选区之后再读一次,别把「换选区前」的快照和「换之后」的混着用
          const { cards, selectedCardIds, boards, projects, activeBoardId } =
            useVideoWorkbenchStore.getState()
          const dragged = selectedCardIds
            .map((id) => cards.find((c) => c.id === id))
            .filter((c): c is VideoWorkbenchCard => Boolean(c))
          // 专用 MIME,**不是**文件树那个 x-catimation-file-paths:后者的含义是
          // 「可以被移动的工作区文件」,而文件栏与工作台同屏,复用会让卡片被拖过
          // 文件树时真的 fs.move 掉 mp4(详见 dragHelpers 里 WORKBENCH_CARD_TYPE 的注释)。
          //
          // 三级地址全带上(localPath → remoteUrl → videoUrl),和播放器的降级顺序
          // 一致:只带 localPath 会把「本地被 7 天清理扫掉、云端还在」的卡误报成
          // 「还没有生成结果」。**每张卡都带规格摘要 + 历次版本 + 现状(任务号 / 实际
          // 种子 / 时间 / 所在项目)**,聊天栏据此把所选的卡合成一份「卡片清单」(任何
          // 状态都有),先挂清单、再挂产物 —— 素材只记名字,data: URL 不进载荷。
          serializeWorkbenchCardDrag(
            e.dataTransfer,
            dragged.map((c) => ({
              cardId: c.id,
              ...(c.localPath ? { localPath: c.localPath } : {}),
              ...(c.remoteUrl ? { remoteUrl: c.remoteUrl } : {}),
              ...(c.videoUrl ? { videoUrl: c.videoUrl } : {}),
              status: c.status,
              ...(c.error ? { error: c.error } : {}),
              spec: {
                prompt: c.prompt,
                model: c.model,
                resolution: c.resolution,
                ratio: c.ratio,
                duration: c.duration,
                generateAudio: c.generateAudio,
                mode: c.mode,
                ...(c.seed !== undefined ? { seed: c.seed } : {}),
                webSearch: c.webSearch,
                referenceBrief: {
                  images: c.referenceImages.map((m) => m.name),
                  videos: c.referenceVideos.map((m) => m.name),
                  audios: c.referenceAudios.map((m) => m.name),
                },
              },
              ...dragVersionsOf(c),
              ...dragStateOf(c, { boards, projects, activeBoardId }),
            })),
          )

          // 'move' 会让聊天栏那侧拿不到 copy 效果 —— 双目标必须 copyMove。
          e.dataTransfer.effectAllowed = 'copyMove'
          setDragging(true)
          onDragStateChange(true)
        }}
        onDragEnd={() => {
          setDragging(false)
          setDropEdge(null)
          onDragStateChange(false)
        }}
        onClick={(e) => {
          // 行内那几个控件(删除等)各自 stopPropagation 不现实,统一按标签放行
          if ((e.target as HTMLElement).closest('button')) return
          selectCard(card.id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'replace')
        }}
      >
        {/* 纯视觉抓手 —— 可拖的是整条头部行,这个只是告诉用户「这里能拖」 */}
        <span
          className="vw-drag-handle text-white/40 text-sm leading-none px-1"
          aria-hidden="true"
        >
          ⣿
        </span>
        <span className="text-[#FCE300] text-xs font-bold tracking-widest">#{String(index + 1).padStart(2, '0')}</span>
        <span
          className={[
            'text-[10px] uppercase tracking-wider px-1.5 py-0.5',
            card.status === 'succeeded'
              ? 'bg-green-600 text-white'
              : card.status === 'failed'
                ? 'bg-red-600 text-white'
                : busy
                  ? 'bg-[#FCE300] text-black'
                  : 'bg-[#27272A] text-white/60',
          ].join(' ')}
        >
          {card.status === 'draft'
            ? '草稿'
            : card.status === 'preparing'
              ? '准备中'
              : card.status === 'queued'
                ? '排队中'
                : card.status === 'running'
                  ? '渲染中'
                  : card.status === 'succeeded'
                    ? '已完成'
                    : card.status === 'cancelled'
                      ? '已取消'
                      : '失败'}
        </span>
        <span className="text-white/30 text-[10px] ml-auto">
          {modeSpec.label} · {card.model}
          {isAudioChannel
            ? card.mode === 'audio_dub'
              ? ` · ${seedAudio15LanguageLabel(card.seedAudioLanguage)}${card.seedAudioClarity ? ' · 人声更清晰' : ''}`
              : ''
            : (
              <>
                {' · '}
                {draftOn ? `${submitResolution(card)} 样片` : card.resolution} · {card.ratio} ·{' '}
                {card.duration === -1 ? '智能时长' : `${card.duration}s`}
                {card.generateAudio ? ' · 有声' : ''}
                {card.seed !== undefined ? ` · seed ${card.seed}` : ''}
                {card.webSearch && modelCaps.webSearch ? ' · 联网' : ''}
              </>
            )}
        </span>
        {/* 任务详情:只有提交过的卡才有东西可看 —— 草稿上这个入口只会打开一页空白。
            脚注那行 `task: …` 露的是网关号,用户找供应商对账要的「上游任务号」在这里。 */}
        {card.status !== 'draft' && (
          <button
            type="button"
            aria-label="任务详情"
            title="任务详情:任务号 / 上游任务号 / 请求参数 / 结果地址"
            className="text-white/40 hover:text-[#FCE300] px-1 leading-none"
            onClick={() => setDetailOpen(true)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <path d="M12 16v-4" />
              <path d="M12 8h.01" />
            </svg>
          </button>
        )}
        <button
          type="button"
          aria-label="删除卡片"
          className="text-white/40 hover:text-red-400 text-sm px-1"
          onClick={() => removeCard(card.id)}
        >
          ✕
        </button>
      </div>

      <div className="p-4 space-y-3">
        {/* 参考素材(soraui 布局:素材区在提示词上方) */}
        {(modeLimit(card.mode, 'image', card.model) > 0 ||
          modeLimit(card.mode, 'video', card.model) > 0 ||
          modeLimit(card.mode, 'audio', card.model) > 0) && (
          <div className="space-y-2 border border-dashed border-[#27272A] px-3 py-2">
            <MaterialStackRow
              card={card}
              busy={busy}
              addFiles={addFiles}
              onRemove={handleRemoveMaterial}
              onReorder={handleReorderMaterial}
              thumbSrcs={thumbSrcs}
              dragContext={{
                cardId: card.id,
                cardNumber: index + 1,
                projectId,
                projectName,
                boardId: card.boardId,
                boardName,
                cardStatus: card.status,
                cardPrompt: card.prompt,
              }}
            />
            <div className="flex items-center gap-3">
              <p className="text-white/25 text-[10px] flex-1">
                {card.mode === 'first_frame'
                  ? '第 1 张图 = 视频首帧(图生视频)'
                  : card.mode === 'first_last_frame'
                    ? '第 1 张图 = 首帧,第 2 张 = 尾帧'
                    : card.mode === 'extend_video'
                      ? `上传要延长的视频(≤${modeLimit(card.mode, 'video', card.model)})`
                      : `拖放文件到卡片任意位置即可按类型自动归入(图≤${modeLimit(card.mode, 'image', card.model)} / 视频≤${modeLimit(card.mode, 'video', card.model)} / 音频≤${modeLimit(card.mode, 'audio', card.model)})`}
              </p>
              {!busy && (
                <button
                  type="button"
                  className="text-[10px] border border-[#3F3F46] text-white/60 px-2 py-1 hover:border-[#FCE300] hover:text-[#FCE300] shrink-0"
                  onClick={() => setUrlInputOpen((v) => !v)}
                >
                  ◎ 图片链接
                </button>
              )}
              {!busy && (
                <button
                  type="button"
                  className="text-[10px] border border-[#3F3F46] text-white/60 px-2 py-1 hover:border-[#FCE300] hover:text-[#FCE300] shrink-0"
                  onClick={() => setPickerOpen(true)}
                >
                  ◈ 人像库
                </button>
              )}
            </div>
            {urlInputOpen && !busy && (
              // 拖放与粘贴是给熟手的手势,这里是给「我手上就有一条地址」的人的入口。
              <input
                autoFocus
                type="url"
                aria-label="图片链接"
                value={urlDraft}
                placeholder="粘贴图片地址后回车(支持没有扩展名的图床地址)"
                className="w-full bg-[#18181B] border border-[#3F3F46] text-white/80 text-[11px] px-2 py-1.5 focus:outline-none focus:border-[#FCE300]"
                onChange={(e) => setUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { setUrlInputOpen(false); setUrlDraft(''); return }
                  if (e.key !== 'Enter') return
                  const material = externalImageMaterialFromText(urlDraft)
                  if (!material) return
                  addExternalImage(material)
                  setUrlDraft('')
                  setUrlInputOpen(false)
                }}
              />
            )}
          </div>
        )}

        {/* 提示词(富文本:素材 token 渲染为缩略图 chip,@ 呼出建议) */}
        <RichPromptInput
          value={card.prompt}
          disabled={busy}
          placeholder={
            isAudioChannel
              ? card.mode === 'audio_dub'
                ? '视频翻配不使用提示词。选好目标语言后直接生成。'
                : card.mode === 'audio_av' || card.mode === 'audio_ref'
                  ? '写怎么用这些声音。没点名参考音频时，发送会自动补上 @Audio1。'
                  : '写台词、表演、音乐和环境声。输入 @ 插入 @Audio1、@Video1、@Image1。'
              : '描述你想要的视频:镜头语言 / 台词 / 风格;输入 @ 插入 @Image1、@Video1、@Audio1。'
          }
          mediaRefs={mediaRefs}
          onChange={(v) => updateCard(card.id, { prompt: v })}
          getPageMaterials={getPageMaterials}
          onPickMaterial={handlePickMaterial}
        />

        {/* 规格胶囊排 */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="生成模式"
            value={card.mode}
            disabled={busy}
            title={modeSpec.description}
            className="bg-[#18181B] border border-[#3F3F46] text-[#FCE300] px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
            onChange={(e) => updateCard(card.id, { mode: e.target.value as VideoWorkbenchMode })}
          >
            {/* 只列这个模型开放的模式(可灵 4.0 没有全能参考);当前值即使不在表里也保留,
                否则 `<select>` 会渲染成空白、用户看不到卡上实际是什么。 */}
            {WORKBENCH_MODES.filter(
              (m) => modelCaps.modes.length === 0 || modelCaps.modes.includes(m.value) || m.value === card.mode,
            ).map((m) => (
              <option key={m.value} value={m.value} title={m.description}>{m.label}</option>
            ))}
          </select>
          {canAdvancedEdit && (
            <button
              type="button"
              data-testid="vw-advanced-edit-open"
              disabled={busy}
              title="在参考视频的某一帧上标注(圈选/箭头/文字/定位钉),拍平成参考图带回本卡"
              className="border border-[#FCE300]/60 text-[#FCE300] px-2 py-1.5 hover:bg-[#FCE300]/10 disabled:opacity-40"
              onClick={() => setAveOpen(true)}
            >
              ✎ 高级编辑
            </button>
          )}
          {/* 模型:渠道 → 模型两级面板(原来是把所有模型排成一列的 <select>)。
              换模型后的收敛逻辑原样保留,只是触发点从 onChange 换成了面板的 onSelect。 */}
          <VideoModelPicker
            value={card.model}
            models={availableModels}
            billing={billingSource}
            disabled={busy}
            onSelect={(model) => {
              const caps = capabilitiesFor(model)
              // 换档可能让当前分辨率/时长越界(1080p 只有 2.0 满血有;2.5 上限 30s
              // 而 2.0 家族 15s)。就地收敛到新模型的合法值,别把越界值留到提交时
              // 才被上游或 validateSeedanceRequest 拒。
              const legalResolutions = resolutionsFor(model, billingSource)
              // 非法档不能一律落到 720p：可灵 4.5 没有 720p，卡片默认又是 720p，
              // 换过去会把非法档再写回去，canStart 一直拦着。有 720p 的模型仍用 720p。
              const resolution = legalResolutions.includes(card.resolution)
                ? undefined
                : defaultResolutionFor(model, billingSource)
              const duration =
                card.duration !== -1 &&
                (card.duration < caps.duration.min || card.duration > caps.duration.max)
                  ? Math.min(caps.duration.max, Math.max(caps.duration.min, card.duration))
                  : undefined
              // 画幅同理:`<select>` 的 value 落在选项之外会渲染成空白(万相没有 21:9、可灵没有
              // 4:3 / 3:4)。模式与智能时长的收敛由 store 的 updateCard 在换模型时统一做。
              const ratio = caps.ratios.includes(card.ratio)
                ? undefined
                : (caps.defaultRatio as VideoWorkbenchCard['ratio'])
              updateCard(card.id, {
                model,
                ...(resolution ? { resolution } : {}),
                ...(duration !== undefined ? { duration } : {}),
                ...(ratio ? { ratio } : {}),
              })
            }}
          />
          {card.mode === 'audio_dub' && (
            <>
              <select
                aria-label="目标语言"
                value={card.seedAudioLanguage ?? 'zh'}
                disabled={busy}
                title="视频翻配的目标语言。源语音官方只保证中文或英文。"
                className="bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
                onChange={(e) => updateCard(card.id, { seedAudioLanguage: e.target.value })}
              >
                {SEED_AUDIO_15_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>{lang.label}</option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-white/70 cursor-pointer select-none" title="打开后人声更清晰。默认关闭。">
                <input
                  type="checkbox"
                  checked={card.seedAudioClarity === true}
                  disabled={busy}
                  className="accent-[#FCE300]"
                  onChange={(e) => updateCard(card.id, { seedAudioClarity: e.target.checked })}
                />
                人声更清晰
              </label>
            </>
          )}
          {!isAudioChannel && (
          <>
          <select
            aria-label="分辨率"
            // 样片固定 480p:显示实际要发的那一档并锁住;关掉样片后回到卡片原来的设置。
            value={draftOn ? submitResolution(card) : card.resolution}
            disabled={busy || draftOn}
            title={draftOn ? `样片固定 480p;满意后在结果下方生成 ${draftFinalOptions.map(draftFinalLabel).join(' 或 ')} 成片` : undefined}
            className="bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
            onChange={(e) =>
              updateCard(card.id, { resolution: e.target.value as VideoResolution })
            }
          >
            {modelResolutions.map((r) => (
              <option key={r} value={r}>{r === '4k' ? '4k(需二次确认)' : r}</option>
            ))}
          </select>
          <select
            aria-label="画面比例"
            value={card.ratio}
            disabled={busy}
            className="bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
            onChange={(e) => updateCard(card.id, { ratio: e.target.value as VideoWorkbenchCard['ratio'] })}
          >
            {modelCaps.ratios.map((r) => (
              <option key={r} value={r}>{r === 'adaptive' ? '✨ 自适应' : r}</option>
            ))}
          </select>
          <select
            aria-label="时长"
            value={card.duration}
            disabled={busy || durationLocked}
            title={durationLocked
              ? '编辑视频固定为智能时长 —— 上游不接受固定秒数,输出长度跟随被编辑的视频'
              : '智能时长 = 模型按内容自动决定输出时长'}
            className="bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
            onChange={(e) => updateCard(card.id, { duration: Number(e.target.value) })}
          >
            {durationOptions.map((d) => (
              <option key={d} value={d}>{d === -1 ? '✨ 智能' : `${d}s`}</option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-white/70 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={card.generateAudio}
              disabled={busy}
              className="accent-[#FCE300]"
              onChange={(e) => updateCard(card.id, { generateAudio: e.target.checked })}
            />
            配音/音效
          </label>
          </>
          )}
          {/* seed:留空=随机(soraui 🎲 pill 的 InputNumber)。`seedMax: 0` = 这个模型没有 seed 参数(可灵) */}
          {modelCaps.seedMax > 0 && (
            <label className="flex items-center gap-1 text-white/70 select-none" title="随机种子:留空=随机,固定后同参数可复现">
              <span>🎲</span>
              <input
                type="number"
                min={0}
                max={modelCaps.seedMax}
                step={1}
                value={card.seed ?? ''}
                disabled={busy}
                placeholder="随机"
                aria-label="随机种子"
                className="w-24 bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60 [appearance:textfield]"
                onChange={(e) => {
                  const raw = e.target.value.trim()
                  updateCard(card.id, { seed: raw === '' ? null : Number(raw) })
                }}
              />
            </label>
          )}
          {/* 联网搜索(soraui 🌐 Switch → 上游 tools: web_search)。只有 Seedance 会把它发出去,
              万相 / 可灵的请求里没有这个字段,画一个不起作用的开关只会误导。 */}
          {modelCaps.webSearch && (
            <label className="flex items-center gap-1.5 text-white/70 cursor-pointer select-none" title="联网搜索增强:生成时允许上游检索网络信息">
              <input
                type="checkbox"
                checked={card.webSearch}
                disabled={busy}
                className="accent-[#FCE300]"
                onChange={(e) => updateCard(card.id, { webSearch: e.target.checked })}
              />
              🌐 联网
            </label>
          )}
          {/* 样片(Seedance 2.5 Draft):先出 480p 便宜看效果,满意再一键出 1080p 成片 */}
          {supportsSeedanceDraft(card.model) && (
            <label
              className={`flex items-center gap-1.5 select-none ${draftToggle.available ? 'text-white/70 cursor-pointer' : 'text-white/30 cursor-not-allowed'}`}
              title={draftToggle.available
                ? `样片:先出 480p 预览(按 480p 计费),满意后在结果下方一键生成 ${draftFinalOptions.map(draftFinalLabel).join(' 或 ')} 成片;沿用样片的提示词、素材、时长、比例、seed 与音频,${draftTtlDaysFor(card.model)} 天内有效`
                : draftToggle.reason}
            >
              <input
                type="checkbox"
                data-testid="vw-draft-toggle"
                checked={card.draft === true && draftToggle.available}
                disabled={busy || !draftToggle.available}
                className="accent-[#FCE300]"
                onChange={(e) => updateCard(card.id, { draft: e.target.checked })}
              />
              🎞 样片
            </label>
          )}
          {/* 输出封装(mp4 / mov)—— 仅能力表声明了 outputFormats 的模型(apihk 的 2.5)。
              样片固定 mp4:它只是 480p 预览,「样片出成片」请求里也不带这个字段。 */}
          {modelCaps.outputFormats && (
            <label
              className="flex items-center gap-1 text-white/70 select-none"
              title={draftOn
                ? '样片固定 mp4(它只是 480p 预览);样片出成片沿用 mp4'
                : '输出封装:mp4 兼容性最好;mov 适合专业后期处理,个别播放器可能不兼容'}
            >
              <span>🎬</span>
              <select
                data-testid="vw-output-format"
                aria-label="输出封装"
                value={card.outputFormat === 'mov' && !draftOn ? 'mov' : 'mp4'}
                disabled={busy || draftOn}
                className="bg-[#18181B] border border-[#3F3F46] text-white/80 px-2 py-1.5 focus:outline-none focus:border-[#FCE300] disabled:opacity-60"
                onChange={(e) => updateCard(card.id, { outputFormat: e.target.value === 'mov' ? 'mov' : null })}
              >
                {modelCaps.outputFormats.map((format) => (
                  <option key={format} value={format}>{format}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* 文档 / 网页链接槽 —— 仅万相 3.0 有这个入参。
            没有 file/link 单选框:后缀判得比人准,多一个选择只会让人停下来想
            「我该选哪个」(判据见 shared/wan3Document)。 */}
        {modelCaps.documentSlot && (
          <DocumentOrLinkSlot
            value={card.documentOrLink}
            busy={busy}
            onChange={(next) => updateCard(card.id, { documentOrLink: next })}
          />
        )}

        {/* 分镜 —— 仅可灵(能力表 multiShot)。单镜头时只是一个下拉,不占地方;
            自定义分镜展开成镜头列表,规则与主进程组包层共用 types/klingMultiShot。 */}
        {modelCaps.multiShot && (
          <KlingMultiShotEditor
            multiShot={card.multiShot}
            duration={card.duration}
            busy={busy}
            onChange={(next) => updateCard(card.id, { multiShot: next })}
          />
        )}

        {/* 状态区 */}
        {busy && (
          <div className="space-y-1.5">
            <div className="vw-progress-track"><div className="vw-progress-bar" /></div>
            <p className="text-white/60 text-xs">{statusLabel(card, elapsed)}</p>
          </div>
        )}

        {card.status === 'failed' && (
          <p className="text-red-400 text-xs break-all border border-red-500/40 px-2 py-1.5">{card.error ?? '生成失败'}</p>
        )}

        {/* 取消的原因值得原样显示 —— 它会说明这次到底计不计费 */}
        {card.status === 'cancelled' && (
          <p className="text-orange-300 text-xs break-all border border-orange-400/40 px-2 py-1.5">
            {card.error ?? '已取消'}
          </p>
        )}

        {/* 有历史版本时,渲染中也要保持结果区可见 —— 「重新生成不该隐藏之前的视频」。 */}
        {audioSrc && (
          <audio
            data-testid="vw-seed-audio-result"
            className="w-full"
            controls
            src={audioSrc}
          />
        )}

        {(hasResultVideo || versions.length > 0 || audioOnly) && (
          <div className="space-y-2">
            {/* 本地字节经 IPC 转 blob: 播放(local-file:// 直塞 <video> 会空白,
                见 ResultVideoPlayer 注释);失败自动降级远程源/错误兜底。
                纯音频用上面的 <audio>，不要再塞进 video 播放器。 */}
            {!audioOnly && (
              <ResultVideoPlayer
                source={playbackSource}
                downloadName={downloadName}
                onLocalUnavailable={showingLatest ? () => setLocalGone(true) : undefined}
              />
            )}
            {isActiveStatus(card.status) && versions.length > 0 && (
              <p className="text-[10px] text-white/40">新版本生成中,当前显示历史版本</p>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-white/40">
              <VersionSwitcher versions={versions} index={versionIdx} onChange={setVersionIdx} />
              {downloadSourceUri && (
                <button
                  type="button"
                  data-testid="vw-download-video"
                  disabled={savingVideo}
                  title={`另存为 ${downloadName}`}
                  className="shrink-0 border border-white/20 px-1.5 py-0.5 text-[10px] text-white/70 hover:border-[#FCE300] hover:text-[#FCE300] transition-colors disabled:opacity-40"
                  onClick={() => { void handleDownloadVideo() }}
                >
                  {savingVideo ? '保存中…' : '⬇ 下载'}
                </button>
              )}
              {showingLatest && card.draftRun && (
                <span
                  data-testid="vw-draft-badge"
                  className="border border-[#FCE300]/50 text-[#FCE300] px-1.5 py-0.5"
                  title="这是 480p 样片;满意后点「生成 1080P 成片」"
                >
                  样片 480P
                </span>
              )}
              {showingLatest && card.fromDraftTaskId && (
                <span
                  className="border border-emerald-400/50 text-emerald-300 px-1.5 py-0.5"
                  title={`由样片 ${card.fromDraftTaskId} 生成的 1080p 成片;样片那一版仍在版本记录里`}
                >
                  成片 1080P
                </span>
              )}
              {card.persistence === 'done' && card.localPath ? (
                <span className="flex items-center gap-1.5 min-w-0 max-w-[60%]">
                  <span className={localGone ? 'truncate text-orange-400' : 'truncate'} title={card.localPath}>
                    {localGone ? '本地副本已丢失: ' : '已保存: '}{card.localPath}
                  </span>
                  {localGone && canResave && (
                    <button
                      type="button"
                      title="重新下载并保存到本地和存储桶，不重新生成、不花钱"
                      className="shrink-0 border border-orange-400/50 px-1.5 py-0.5 text-[10px] text-orange-400 hover:border-[#FCE300] hover:text-[#FCE300] transition-colors"
                      onClick={() => { void resaveCard(card.id) }}
                    >
                      ↻ 重新保存
                    </button>
                  )}
                </span>
              ) : card.persistence === 'failed' || (audioOnly && card.persistence === 'done' && !card.localPath) ? (
                <span className="flex items-center gap-1.5 text-orange-400">
                  {/* 不能写「视频仍可播放/下载」—— 本地和 COS 都没副本时只剩上游那条会
                      过期的地址，等用户回来点播放它多半已经不通，那句话就成了假话。 */}
                  <span title="上游地址通常一天后过期；后台已在 1/5/15 分钟各重试过一次">
                    未保存到本地(仅剩上游临时地址)
                  </span>
                  {canResave && (
                    // 免费的补救。有任务号就一定值得点:主进程会拿它向上游重查出一条
                    // 新签发的地址，不受那条旧地址 24 小时过期的限制。
                    <button
                      type="button"
                      title="重新下载并保存到本地和存储桶，不重新生成、不花钱"
                      className="border border-orange-400/50 px-1.5 py-0.5 text-[10px] hover:border-[#FCE300] hover:text-[#FCE300] transition-colors"
                      onClick={() => { void resaveCard(card.id) }}
                    >
                      ↻ 重新保存
                    </button>
                  )}
                </span>
              ) : (
                <span>正在后台保存…</span>
              )}
              {/* 上游回传的实际 seed:点击回填,可复现同画面(文档 3.1) */}
              {card.actualSeed !== undefined && (
                <button
                  type="button"
                  className="text-white/40 hover:text-[#FCE300] underline decoration-dotted underline-offset-2"
                  title="上游实际使用的种子;点击回填到 seed 输入框,同参数重跑可复现"
                  onClick={() => updateCard(card.id, { seed: card.actualSeed })}
                >
                  🎲 seed {card.actualSeed}
                </button>
              )}
              {/* usage.completion_tokens + 按官方价目估算(文档 9) */}
              {card.completionTokens !== undefined && (
                <span title="上游 usage.completion_tokens(计费口径)">
                  {Math.round(card.completionTokens / 1000)}k tokens
                  {(() => {
                    const cost = estimateCostUsd(
                      card.model,
                      runResolution(card),
                      cardHasVideoInput(card),
                      card.completionTokens,
                    )
                    return cost != null ? ` ≈ ${formatCostUsd(cost)}` : ''
                  })()}
                </span>
              )}
              {/* 按秒计费(万相):口径是上游回传的**实际出片秒数**,不是用户选的
                  时长 —— 智能时长下两者不是一回事。 */}
              {card.billedSeconds !== undefined && (
                <span title="上游回传的实际出片秒数(按秒计费口径)">
                  {card.billedSeconds}s
                  {(() => {
                    const cost = estimateCostCny(card.model, runResolution(card), card.billedSeconds)
                    return cost != null ? ` ≈ ${formatCostCny(cost)}` : ''
                  })()}
                </span>
              )}
              {/* 可灵:网关不回传出片秒数,只能按所选时长 × 刊例价估(带参考视频的计价秒数含输入时长,
                  估不出,如实说明)。失败 / 取消的任务网关会退款,不显示。 */}
              {isBaiduContentVideoModel(card.model) && card.status === 'succeeded' && card.billedSeconds === undefined && (
                <span title="百度智能云按所选时长和分辨率估算，不含分组倍率，以账单为准">
                  {card.duration}s
                  {(() => {
                    const cost = estimateCostCny(card.model, runResolution(card), card.duration)
                    return cost != null ? ` ≈ ${formatCostCny(cost)}` : ''
                  })()}
                </span>
              )}
              {isKlingModel(card.model) && card.status === 'succeeded' && (
                <span title="可灵按秒计费,按所选时长 × 单价估算,不含分组倍率,以账单为准">
                  {card.duration}s
                  {(() => {
                    const cost = estimateKlingCostCny(card.model, runResolution(card), card.duration, cardHasVideoInput(card))
                    return cost != null ? ` ≈ ${formatCostCny(cost)}` : ' · 含参考视频,按输入+输出秒数计费'
                  })()}
                </span>
              )}
            </div>
          </div>
        )}

        {/* 操作行(启动约束与 store.canStart 同源:空提示词/音频单独作参考/1080p 档位) */}
        <div className="flex items-center gap-2">
          {!busy && (() => {
            const gate = canStart(card, billingSource)
            return (
              <>
                <button
                  type="button"
                  className={`${card.status === 'draft' ? 'vw-generate-btn' : ''} bg-[#FCE300] text-black text-sm font-bold px-4 py-2 hover:opacity-85 active:scale-95 transition-all disabled:opacity-40 disabled:animate-none`}
                  disabled={!gate.ok}
                  title={gate.ok ? undefined : gate.reason}
                  onClick={() => {
                    // 4K 卡会被 store 的闸拦下(skipped + UHD_CONFIRM_REQUIRED),这里接着弹二次确认;
                    // 1080p 及以下照旧一键提交。
                    void startCards([card.id]).then((res) => {
                      if (askUhdConfirmIfHeld('start', res)) return
                      const skip = res.skipped[0]
                      if (skip) useToastStore.getState().addToast({ type: 'warning', message: skip.reason })
                    })
                  }}
                >
                  {card.status === 'failed'
                    ? '↻ 重试'
                    : card.status === 'succeeded' || card.status === 'cancelled'
                      ? '↻ 重新生成'
                      : '▶ 生成'}
                </button>
                {hasResultVideo && (
                  <details className="relative">
                    <summary
                      data-testid="vw-seed-audio-menu"
                      className="list-none cursor-pointer border border-[#FCE300]/60 text-[#FCE300] text-sm font-bold px-3 py-2 hover:bg-[#FCE300]/10"
                      title="在这张视频下面新建一张 Seed Audio 1.5 卡片。视频参考出带声成片；翻配换语言。上游同步请求可能要几分钟，边缘超时是 10 分钟。"
                    >
                      视频配音/配乐
                    </summary>
                    <div className="absolute left-0 top-full z-20 mt-1 min-w-[11rem] border border-[#3F3F46] bg-[#18181B] py-1 shadow-lg">
                      <button
                        type="button"
                        className="block w-full px-3 py-2 text-left text-sm text-white/80 hover:bg-[#FCE300]/10 hover:text-[#FCE300]"
                        onClick={(event) => {
                          const root = (event.currentTarget.parentElement?.parentElement as HTMLDetailsElement | null)
                          if (root) root.open = false
                          const src = seedAudio15SourceVideoUrl(playbackSource)
                            ?? playbackSource.localPath
                            ?? ''
                          addCards(
                            [seedAudio15FollowUpCard('score', { src, name: '参考视频' })],
                            { afterCardId: card.id },
                          )
                        }}
                      >
                        视频配音
                      </button>
                      <button
                        type="button"
                        className="block w-full px-3 py-2 text-left text-sm text-white/80 hover:bg-[#FCE300]/10 hover:text-[#FCE300]"
                        onClick={(event) => {
                          const root = (event.currentTarget.parentElement?.parentElement as HTMLDetailsElement | null)
                          if (root) root.open = false
                          const src = seedAudio15SourceVideoUrl(playbackSource)
                            ?? playbackSource.localPath
                            ?? ''
                          addCards(
                            [seedAudio15FollowUpCard('dub', { src, name: '参考视频' })],
                            { afterCardId: card.id },
                          )
                        }}
                      >
                        视频翻配
                      </button>
                    </div>
                  </details>
                )}
                {!gate.ok && gate.reason !== '提示词为空' && (
                  <span className="text-orange-400 text-[10px]">⚠ {gate.reason}</span>
                )}
                {/* 样片满意 → 1080p 成片。沿用样片的一切,作为本卡的新一轮;样片那版留在版本里 */}
                {draftFinal.show && draftFinalOptions.includes('720p') && (
                  <button
                    type="button"
                    data-testid="vw-draft-finalize-720"
                    className="border border-[#FCE300]/60 text-[#FCE300] text-sm font-bold px-3 py-2 hover:bg-[#FCE300]/10 disabled:opacity-40 disabled:cursor-not-allowed"
                    disabled={!draftFinal.enabled}
                    title={draftFinal.enabled
                      ? '用这条样片生成 720P 成片:沿用样片的提示词、素材、时长、比例、seed 与音频,按 720p 计费'
                      : draftFinal.reason}
                    onClick={() => {
                      void finalizeDrafts([card.id], '720p').then((res) => {
                        const skip = res.skipped[0]
                        if (skip) useToastStore.getState().addToast({ type: 'warning', message: skip.reason })
                      })
                    }}
                  >
                    ⤴ 生成 720P 成片
                  </button>
                )}
                {draftFinal.show && (
                  <button
                    type="button"
                    data-testid="vw-draft-finalize"
                    className="border border-[#FCE300] text-[#FCE300] text-sm font-bold px-3 py-2 hover:bg-[#FCE300]/10 disabled:opacity-40 disabled:cursor-not-allowed"
                    disabled={!draftFinal.enabled}
                    title={draftFinal.enabled
                      ? '用这条样片生成 1080P 成片:沿用样片的提示词、素材、时长、比例、seed 与音频,按 1080p 计费'
                      : draftFinal.reason}
                    onClick={() => {
                      void finalizeDrafts([card.id], '1080p').then((res) => {
                        const skip = res.skipped[0]
                        if (skip) useToastStore.getState().addToast({ type: 'warning', message: skip.reason })
                      })
                    }}
                  >
                    ⤴ 生成 1080P 成片
                  </button>
                )}
                {/* 样片升 4K:同一条样片,只是成片分辨率换成 4K。贵得多且不可撤销 →
                    store 先拦下,这里弹两步确认,用户走完才真提交。 */}
                {draftFinal.show && draftFinalOptions.includes('4k') && (
                  <button
                    type="button"
                    data-testid="vw-draft-finalize-4k"
                    className="border border-[#FCE300]/60 text-[#FCE300] text-sm font-bold px-3 py-2 hover:bg-[#FCE300]/10 disabled:opacity-40 disabled:cursor-not-allowed"
                    disabled={!draftFinal.enabled}
                    title={draftFinal.enabled
                      ? '用这条样片生成 4K 成片:沿用样片的一切,只升到 4K。4K 贵得多、提交后无法撤销,需要二次确认'
                      : draftFinal.reason}
                    onClick={() => {
                      void finalizeDrafts([card.id], '4k').then((res) => {
                        if (askUhdConfirmIfHeld('finalize', res)) return
                        const skip = res.skipped[0]
                        if (skip) useToastStore.getState().addToast({ type: 'warning', message: skip.reason })
                      })
                    }}
                  >
                    ⤴ 生成 4K 成片
                  </button>
                )}
              </>
            )
          })()}
          {/* 取消。计费口径按上游分档如实写在按钮上:排队中能真取消(不计费),
              生成中上游不支持取消 —— 视频照样出、照样扣钱,这里只是停止等待,
              所以那一档要二次确认,别让人以为点一下就省了钱。 */}
          {busy && (() => {
            const running = card.status === 'running'
            return (
              <button
                type="button"
                className="border border-white/20 text-white/70 text-sm px-3 py-2 hover:border-red-400 hover:text-red-300 transition-colors disabled:opacity-40"
                disabled={cancelling}
                title={
                  running
                    ? '上游不支持取消生成中的任务:视频仍会生成并计费,这里只是停止等待结果'
                    : '排队阶段可以真取消,不会产生费用'
                }
                onClick={() => {
                  if (running && !confirmAbandon) {
                    setConfirmAbandon(true)
                    return
                  }
                  setCancelling(true)
                  void cancelCards([card.id]).finally(() => setCancelling(false))
                }}
              >
                {cancelling
                  ? '处理中…'
                  : running
                    ? confirmAbandon
                      ? '确认放弃?(仍计费)'
                      : '⏹ 放弃结果'
                    : '⏹ 取消'}
              </button>
            )
          })()}
          {/* 脚注任务号跟着上面正在播的那一版走:切到 v1 就写 v1 的号,老存档没记号就不写。 */}
          {footerTaskId && (
            <span className="text-white/25 text-[10px] truncate" title={footerTaskId}>task: {footerTaskId}</span>
          )}
        </div>
      </div>

      {/* 人像库选择器(asset:// 回填) */}
      <PortraitPickerModal open={pickerOpen} onClose={() => setPickerOpen(false)} onConfirm={handlePortraitConfirm} />
      {/* 面板展示的版本 = 卡片上切到的版本(单一真源在这里);面板里「查看」某版也切的是同一份状态 */}
      {detailOpen && (
        <TaskDetailDialog
          card={card}
          index={index}
          versionIdx={versionIdx}
          onSelectVersion={setVersionIdx}
          onClose={() => setDetailOpen(false)}
        />
      )}
      {/* 地址解析完才挂:<video src=""> 会立刻报一个没有意义的加载错误 */}
      {aveOpen && aveVideoSrc && (
        <AdvancedVideoEditModal
          open
          videoSrc={aveVideoSrc}
          onClose={() => setAveOpen(false)}
          onApply={handleAdvancedEditApply}
        />
      )}
    </div>
  )
})

function MaterialStackRow({
  card,
  busy,
  addFiles,
  onRemove,
  onReorder,
  thumbSrcs,
  dragContext,
}: {
  card: VideoWorkbenchCard
  busy: boolean
  addFiles: (files: File[]) => Promise<void>
  onRemove: (kind: MediaTokenKind, index: number) => void
  onReorder: (kind: MediaTokenKind, fromIndex: number, toIndex: number) => void
  /** 卡片层已解析的缩略图地址,顺序为 图片→视频→音频(见 thumbEntries)。 */
  thumbSrcs: Array<string | undefined>
  dragContext: MaterialStackDragContext
}) {
  // MaterialStack 的 onAdd 直接复用整卡 addFiles(自动按 MIME 分流),
  // 这样点「+」和拖放走同一条入库路径。素材上限跟随生成模式。
  const onAdd = (files: File[]) => void addFiles(files)
  const imageLimit = modeLimit(card.mode, 'image', card.model)
  const videoLimit = modeLimit(card.mode, 'video', card.model)
  const audioLimit = modeLimit(card.mode, 'audio', card.model)
  const imageLabel =
    card.mode === 'first_frame' ? '首帧图' : card.mode === 'first_last_frame' ? '首/尾帧' : '参考图'
  // thumbSrcs 是三类素材首尾相接的一条数组,按各自长度切回来。
  const imageCount = card.referenceImages.length
  const videoCount = card.referenceVideos.length
  const imageThumbs = thumbSrcs.slice(0, imageCount)
  const videoThumbs = thumbSrcs.slice(imageCount, imageCount + videoCount)
  const audioThumbs = thumbSrcs.slice(imageCount + videoCount)
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-1">
      {imageLimit > 0 && (
        <MaterialStack
          kind="image"
          label={imageLabel}
          accept="image/*"
          materials={card.referenceImages}
          thumbSrcs={imageThumbs}
          limit={imageLimit}
          disabled={busy}
          dragContext={dragContext}
          onAdd={onAdd}
          onRemove={(i) => onRemove('image', i)}
          onReorder={(f, t) => onReorder('image', f, t)}
        />
      )}
      {videoLimit > 0 && (
        <MaterialStack
          kind="video"
          label="视频素材"
          accept="video/*"
          materials={card.referenceVideos}
          thumbSrcs={videoThumbs}
          limit={videoLimit}
          disabled={busy}
          dragContext={dragContext}
          onAdd={onAdd}
          onRemove={(i) => onRemove('video', i)}
          onReorder={(f, t) => onReorder('video', f, t)}
        />
      )}
      {audioLimit > 0 && (
        <MaterialStack
          kind="audio"
          label="音频素材"
          accept="audio/*"
          materials={card.referenceAudios}
          thumbSrcs={audioThumbs}
          limit={audioLimit}
          disabled={busy}
          dragContext={dragContext}
          onAdd={onAdd}
          onRemove={(i) => onRemove('audio', i)}
          onReorder={(f, t) => onReorder('audio', f, t)}
        />
      )}
    </div>
  )
}
