// src/renderer/src/features/video-workbench/store.ts
/**
 * 「生成视频」工作台 —— 卡片状态单一真相源(zustand)。
 *
 * 人机协同的关键设计:页面 UI 与 MCP 工具(video_workbench_*,经
 * AgentToolExecutor)操作**同一个 store**,任何一方的改动双方立即可见。
 *
 * 生成链路:startCards() → 渲染端生成 clientId → `video-workbench:submit`
 * IPC(主进程复用 generate_video 的 buildContent/人像库导入/SeedanceTaskManager
 * 提交与后台轮询)→ 进度经既有 `seedance:task-update` 广播回流(source:
 * 'workbench'),applyTaskUpdate() 按 clientId 对齐卡片。
 *
 * 持久化:每次卡片变更 500ms 防抖写 IndexedDB(WorkbenchDb);视频结果本身由
 * 主进程落本地 mp4 + COS 永久 URL,卡片只背地址(与音频页「本地文件 + COS +
 * IndexedDB 元数据」同款三级持久化)。
 */

import { create } from 'zustand'
import type {
  SeedanceCancelResult,
  SeedanceTaskMode,
  SeedanceTaskUpdate,
  VideoBillingSource,
} from '../../../../types/seedance'
import {
  capabilitiesFor,
  coerceDraftFinalResolutionLoose,
  draftFinalResolutionsFor,
  resolutionsFor,
  seedanceDraftBillingAllowed,
} from '../../../../types/seedance'
import type { SeedanceDraftFinalResolution } from '../../../../types/seedance'
import {
  draftFinalAvailability,
  draftFinalLabel,
  draftFinalResolutionOf,
  effectiveDraft,
  runResolution,
  submitResolution,
} from './seedanceDraft'
import type { KlingMultiShot } from '../../../../types/klingMultiShot'
import { coerceKlingMultiShot, validateKlingMultiShot } from '../../../../types/klingMultiShot'
import { buildSeedAudio15SpeechBody } from '../../../../shared/seedAudio15'
import { abortSeedAudio15, requestSeedAudio15 } from './seedAudio15Run'
import { DEFAULT_PROJECT_ID, WORKBENCH_BOARD_SUMMARY_MAX } from '../../../../types/videoWorkbench'
import type {
  VideoWorkbenchBoard,
  VideoWorkbenchCard,
  VideoWorkbenchCardInput,
  VideoWorkbenchInsertAnchor,
  VideoWorkbenchVersion,
  VideoWorkbenchVersionSpec,
  VideoWorkbenchCardStatus,
  VideoWorkbenchMaterial,
  VideoWorkbenchMode,
  VideoWorkbenchProject,
  VideoWorkbenchReconcileItem,
  VideoWorkbenchReconcileResult,
  VideoWorkbenchSubmitPayload,
  VideoWorkbenchSubmitResult,
  WorkbenchApplyOptions,
  WorkbenchApplyResult,
  WorkbenchIR,
} from '../../../../types/videoWorkbench'
import type { HistoryDataService } from '../history'
import { ServiceRegistry, SERVICE_KEYS } from '../../services/ServiceBridge'
import { MODE_LABELS, modeLimit } from './modes'
import {
  ACTIVE_BOARD_KEY,
  ACTIVE_PROJECT_KEY,
  createProjectsSlice,
  firstBoardOf,
  nextSegmentName,
  COLLAPSED_GROUPS_KEY,
  EMPTY_GROUPS_KEY,
  readGroupNames,
  readPins,
  writeActiveBoard,
  writeActiveProject,
  type ProjectsSlice,
} from './projects'
import { partitionTrash, pruneTrash, softenRemovals, type WorkbenchTrashEntry } from './trash'
import { cancelPendingPersist, persistTimers } from './persistQueue'
import { assignDefaultProject, defaultProject, getWorkbenchDb } from './WorkbenchDb'
import { useToastStore } from '../../stores/useToastStore'
import { getEffectiveBillingSource } from '../../stores/effectiveBilling'
import {
  type MaterialKind,
  buildCard,
  clampMaterials,
  conformMultiShot,
  conformToModel,
  defaultResolutionFor,
  createDefaultBoard,
  createId,
  isActiveStatus,
  lockDurationForMode,
  normalizeDuration,
  normalizeMode,
  normalizeSeed,
  reorderBoard,
  specEquals,
  toMaterial,
} from './cardSpec'
import { cardSummaryState, promptFingerprint } from './cardSummary'
import { mountMaterialTransferHandler, startMaterialTransfer } from './materialTransfer'
import { mountMaterialPreuploadHandler, startMaterialPreupload } from './materialPreupload'
import {
  collectUploadEntries,
  forgetUploadAlive,
  isUploadAlive,
  markUploadAlive,
  resetUploadCacheForTest,
  verifyUploadEntries,
  type UploadEntry,
  type UploadVerdict,
} from './materialUploadCache'
import { exportWorkbenchIR, parseWbref, planApplyIR } from './workbenchIR'
import { scopedView } from './threadScope'
import { resetThreadObservationsForTest } from './threadObservation'
import {
  type HistoryCursor,
  type WorkbenchIntent,
  type WorkbenchRestoreResult,
  captureIntent,
  coalesceKeyFor,
  planRestore,
  pushHistory,
  refusedRestore,
  shouldCoalesce,
} from './workbenchHistory'

export { buildCard, toMaterial } from './cardSpec'

/**
 * 解析同页/同工作台跨卡素材引用 `wbref://<cardId>/<kind>/<index>`（用于 addCards / updateCard）。
 * 非 wbref 条目原样透传；解析失败或槽位类型不匹配时直接抛错，避免把死占位字符串写进卡片。
 */
function resolveMaterialEntry(
  entry: string | VideoWorkbenchMaterial,
  expectedKind: MaterialKind,
  cardById: ReadonlyMap<string, VideoWorkbenchCard>,
): string | VideoWorkbenchMaterial {
  const rawSrc = typeof entry === 'string' ? entry : entry?.src
  if (typeof rawSrc !== 'string' || !rawSrc.startsWith('wbref://')) return entry
  const parsed = parseWbref(rawSrc)
  const original = parsed && parsed.kind === expectedKind
    ? cardById.get(parsed.cardId)?.[parsed.kind]?.[parsed.index]
    : undefined
  if (!original) {
    throw new Error(`无法解析跨卡素材引用: ${rawSrc}（来源卡片不存在、槽位类型不匹配或下标越界）`)
  }
  return { ...original }
}

/** 卡片持久化防抖窗口(打字高频更新不打爆 IndexedDB)。 */
const PERSIST_DEBOUNCE_MS = 500

interface WorkbenchElectronApi {
  videoWorkbench?: {
    submit: (payload: VideoWorkbenchSubmitPayload) => Promise<VideoWorkbenchSubmitResult>
    // 可选:preload 桥可能是旧版（热更新时序），调用点一律用 `?.` 并有降级分支
    cancel?: (taskId: string) => Promise<SeedanceCancelResult>
    reconcile?: (items: VideoWorkbenchReconcileItem[]) => Promise<VideoWorkbenchReconcileResult[]>
    setAutoImportPortrait?: (enabled: boolean) => void
  }
  seedance?: {
    onTaskUpdate: (cb: (update: SeedanceTaskUpdate) => void) => () => void
  }
}

function getApi(): WorkbenchElectronApi | undefined {
  return (window as Window & { electronAPI?: WorkbenchElectronApi }).electronAPI
}

/** 快照里素材展示名的截断上限(防长文件名撑上下文)。 */
const SNAPSHOT_MATERIAL_NAME_MAX = 40

/** 快照素材条目:只带展示名,绝不携带 URL/base64 全文(Codex #5544/#6426 教训)。 */
export interface WorkbenchMaterialBrief {
  name: string
}

/**
 * Material → 紧凑清单条目:名字截 40 字符;asset:// 来源补简短 assetId 尾缀
 * (人像库可反查),名字里已含 id(toMaterial 占位名)则不重复加。
 */
function materialBrief(material: VideoWorkbenchMaterial): WorkbenchMaterialBrief {
  let name =
    material.name.length > SNAPSHOT_MATERIAL_NAME_MAX
      ? `${material.name.slice(0, SNAPSHOT_MATERIAL_NAME_MAX)}…`
      : material.name
  if (material.src.startsWith('asset://')) {
    const shortId = material.src.slice(8, 20)
    if (shortId && !name.includes(shortId)) name = `${name}@${shortId}`
  }
  return { name }
}

/** MCP status 工具返回的单卡快照(截断 prompt,别撑爆模型上下文)。 */
export interface WorkbenchCardSnapshot {
  cardId: string
  /** 规格版本号:单卡写入带上它(`expectedRev`)就是「我基于这一版改的」。 */
  rev: number
  /** 调用方起的镜号(add_tasks 的幂等键);没起过就没有这个字段。 */
  clientRef?: string
  /** 所属「页」id(页名从 status 顶层 boards 表查,卡上不重复带,省 token)。 */
  boardId?: string
  order: number
  /**
   * agent 写的一行摘要,**只在它仍对应当前提示词时出现**。提示词改过就不给 ——
   * 一条过期摘要比截断的提示词更危险:截断看得出残缺,过期摘要看起来是权威的。
   */
  summary?: string
  /** 写过摘要但提示词已经变了。给 agent 一个明确的「该刷新了」信号。 */
  summaryStale?: boolean
  prompt: string
  model: string
  resolution: string
  ratio: string
  duration: number
  generateAudio: boolean
  mode: string
  seed?: number
  webSearch: boolean
  /** 样片模式开关(只在开着时出现)。 */
  draft?: boolean
  /** 输出封装(只在选了 mov 时出现;缺省 mp4 不出现)。 */
  outputFormat?: 'mov'
  /** 可灵分镜(只在设了时出现;各镜头描述同样截到 120 字,要原文走 export)。 */
  multiShot?: KlingMultiShot
  /**
   * 当前结果是一条成功的 480p 样片 —— agent 据此知道可以调 video_workbench_finalize_draft
   * 出 1080p / 4K 成片,而不是从头再生成一次。
   */
  draftRun?: boolean
  /** 当前结果是由样片生成的成片:来源样片任务号。 */
  fromDraftTaskId?: string
  /** 成片的分辨率(1080p 或 4k;只在 fromDraftTaskId 存在时出现,旧成片没有 = 1080p)。 */
  draftFinalResolution?: SeedanceDraftFinalResolution
  referenceCounts: { images: number; videos: number; audios: number }
  /** 紧凑素材清单(每类本就有 9/3/3 上限,只列名字)。 */
  references: {
    images: WorkbenchMaterialBrief[]
    videos: WorkbenchMaterialBrief[]
    audios: WorkbenchMaterialBrief[]
  }
  status: string
  taskId?: string
  /** 网关之后那一跳的任务号(火山 `cgt-…`),用户找供应商对账要的是它;直连时没有。 */
  upstreamTaskId?: string
  error?: string
  localPath?: string
  remoteUrl?: string
  /**
   * 历次成功产物的摘要(每版只给 seq + 地址 + 当时的提示词)。给 agent 一个能引用
   * 具体某一版的抓手,同时不把整份规格塞进回包。
   */
  versions?: Array<{ seq: number; localPath?: string; remoteUrl?: string; prompt: string }>
}

/** 快照里的分镜:镜头描述截 120 字(同总提示词的口径),不然 6 个镜头 × 512 字撑大每张卡的回包。 */
function briefMultiShot(multiShot: KlingMultiShot): KlingMultiShot {
  if (multiShot.type === 'intelligence') return multiShot
  return {
    type: 'customize',
    shots: multiShot.shots.map((s) => ({
      prompt: s.prompt.length > 120 ? `${s.prompt.slice(0, 120)}…` : s.prompt,
      duration: s.duration,
    })),
  }
}

export function snapshotCard(card: VideoWorkbenchCard): WorkbenchCardSnapshot {
  const summaryState = cardSummaryState(card)
  return {
    cardId: card.id,
    rev: card.rev ?? 0,
    ...(card.clientRef ? { clientRef: card.clientRef } : {}),
    ...(card.boardId ? { boardId: card.boardId } : {}),
    order: card.order,
    ...(summaryState === 'fresh' ? { summary: card.summary } : {}),
    ...(summaryState === 'stale' ? { summaryStale: true } : {}),
    prompt: card.prompt.length > 120 ? `${card.prompt.slice(0, 120)}…` : card.prompt,
    model: card.model,
    resolution: card.resolution,
    ratio: card.ratio,
    duration: card.duration,
    generateAudio: card.generateAudio,
    mode: card.mode,
    ...(card.seed !== undefined ? { seed: card.seed } : {}),
    webSearch: card.webSearch === true,
    ...(card.draft ? { draft: true } : {}),
    ...(card.outputFormat === 'mov' ? { outputFormat: 'mov' as const } : {}),
    ...(card.multiShot ? { multiShot: briefMultiShot(card.multiShot) } : {}),
    ...(card.draftRun ? { draftRun: true } : {}),
    ...(card.fromDraftTaskId
      ? {
          fromDraftTaskId: card.fromDraftTaskId,
          draftFinalResolution: draftFinalResolutionOf(card),
        }
      : {}),
    referenceCounts: {
      images: card.referenceImages.length,
      videos: card.referenceVideos.length,
      audios: card.referenceAudios.length,
    },
    references: {
      images: card.referenceImages.map(materialBrief),
      videos: card.referenceVideos.map(materialBrief),
      audios: card.referenceAudios.map(materialBrief),
    },
    status: card.status,
    ...(card.taskId ? { taskId: card.taskId } : {}),
    ...(card.upstreamTaskId ? { upstreamTaskId: card.upstreamTaskId } : {}),
    ...(card.error ? { error: card.error } : {}),
    ...(card.localPath ? { localPath: card.localPath } : {}),
    ...(card.remoteUrl ? { remoteUrl: card.remoteUrl } : {}),
    ...(card.versions && card.versions.length > 0
      ? { versions: card.versions.map(versionBrief) }
      : {}),
  }
}

/** status `fields:'concise'` 下的单卡:只回「这是哪一镜、什么状态」,规格与素材留给 detailed。 */
export interface WorkbenchCardSnapshotConcise {
  cardId: string
  /** 规格版本号:单卡写入带上它(`expectedRev`)就是「我基于这一版改的」。 */
  rev: number
  /** 调用方起的镜号(add_tasks 的幂等键);没起过就没有这个字段。 */
  clientRef?: string
  boardId?: string
  order: number
  summary?: string
  summaryStale?: boolean
  /** 截到 60 字(detailed 是 120)。 */
  prompt: string
  status: string
  error?: string
}

const CONCISE_PROMPT_MAX = 60

/**
 * 精简快照:约为完整快照三分之一的体积。给「进展怎样了 / 挑几张下手」这类只需要
 * 知道存在与状态的巡视用;要改规格、要报地址,再拿 detailed 或 export。
 * error 保留 —— 它是 failed 状态下唯一有信息量的字段,截掉就得再来一趟。
 */
export function snapshotCardConcise(card: VideoWorkbenchCard): WorkbenchCardSnapshotConcise {
  const summaryState = cardSummaryState(card)
  return {
    cardId: card.id,
    rev: card.rev ?? 0,
    ...(card.clientRef ? { clientRef: card.clientRef } : {}),
    ...(card.boardId ? { boardId: card.boardId } : {}),
    order: card.order,
    ...(summaryState === 'fresh' ? { summary: card.summary } : {}),
    ...(summaryState === 'stale' ? { summaryStale: true } : {}),
    prompt: card.prompt.length > CONCISE_PROMPT_MAX ? `${card.prompt.slice(0, CONCISE_PROMPT_MAX)}…` : card.prompt,
    status: card.status,
    ...(card.error ? { error: card.error } : {}),
  }
}

/** 版本摘要:只给 seq + 地址 + 当时的提示词,不把整份规格塞进回包。 */
function versionBrief(v: VideoWorkbenchVersion): {
  seq: number
  localPath?: string
  remoteUrl?: string
  prompt: string
} {
  return {
    seq: v.seq,
    ...(v.localPath ? { localPath: v.localPath } : {}),
    ...(v.remoteUrl ? { remoteUrl: v.remoteUrl } : {}),
    prompt: v.spec.prompt,
  }
}

/** 全局摘要里的单页概览。 */
export interface WorkbenchBoardBrief {
  id: string
  name: string
  cardCount: number
  /** 这一页装的是什么（agent 自己写的一句话）。没写过就没有这个字段。 */
  summary?: string
  /** 另一个对话把自己钉在这一段上、最近还在干活。只在有人占着时出现。 */
  inUseByOtherChat?: true
}

/** 全局状态计数(跨页聚合)。 */
export interface WorkbenchStatusCounts {
  draft: number
  preparing: number
  queued: number
  running: number
  succeeded: number
  failed: number
}

/**
 * 工作台全局摘要:写操作(add/update/start/remove)统一回带,等于每次
 * 写操作强制观测一次全局现状(Codex prompting 指南:工具输出是 agent
 * 最强的事实来源,大结果压缩成紧凑 schema)。体积 O(页数),极小。
 */
export interface WorkbenchSummary {
  /**
   * 当前剧(project)。所有 video_workbench_* 工具都作用于它;boards / statusCounts
   * 也只统计它 —— 别的剧对 agent 不可见,和用户在界面上看到的一致。
   */
  project: {
    id: string
    name: string
    segments: number
    cards: number
    /** agent 写的一行剧摘要(video_workbench_set_project_summary);没写过就没有这个字段。 */
    summary?: string
  }
  activeBoardId: string
  boards: WorkbenchBoardBrief[]
  statusCounts: WorkbenchStatusCounts
  /**
   * 用户此刻在 UI 里选中的卡。**按需回读,不主动推送** —— 选中是高频操作,
   * 推送等于刷屏(画布的先例也是只在「用户主动打开画布」这种明确交接手势时
   * 推一次)。任何一次工作台工具调用都顺带带出它。
   *
   * 别把它当成「该对哪些卡动手」的指令:agent 的目标卡永远由参数显式给出。
   * 它的用途是让「生成选中的那几张」「这几张重做」这类指代能落到具体 id 上。
   *
   * 拖卡进聊天栏时选区会跟着被拖的卡走,所以这里也恰好是「用户刚递过来的那几张」。
   */
  selectedCardIds: string[]
}

export function snapshotWorkbench(
  state: Pick<
    VideoWorkbenchState,
    'cards' | 'boards' | 'activeBoardId' | 'selectedCardIds' | 'projects' | 'activeProjectId'
  >,
): WorkbenchSummary {
  const statusCounts: WorkbenchStatusCounts = {
    draft: 0,
    preparing: 0,
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
  }
  // 只看当前剧:别的剧的分段和卡片对 agent 不存在
  const ownBoards = state.boards.filter((b) => b.projectId === state.activeProjectId)
  const ownBoardIds = new Set(ownBoards.map((b) => b.id))
  const cardCountByBoard = new Map<string, number>()
  let ownCardCount = 0
  for (const card of state.cards) {
    if (!card.boardId || !ownBoardIds.has(card.boardId)) continue
    ownCardCount += 1
    if (card.status in statusCounts) {
      statusCounts[card.status as keyof WorkbenchStatusCounts] += 1
    }
    cardCountByBoard.set(card.boardId, (cardCountByBoard.get(card.boardId) ?? 0) + 1)
  }
  const project = state.projects.find((p) => p.id === state.activeProjectId)
  return {
    project: {
      id: state.activeProjectId,
      name: project?.name ?? '',
      segments: ownBoards.length,
      cards: ownCardCount,
      ...(project?.summary ? { summary: project.summary } : {}),
    },
    activeBoardId: state.activeBoardId,
    boards: [...ownBoards]
      .sort((a, b) => a.order - b.order)
      // 摘要一起带上：这是别页在「只读当前页」下唯一的判据 —— 光看「第 3 页 20 张卡」
      // 决定不了要不要翻过去，而页名常常只是「页面 3」。没写摘要的页不带这个字段。
      .map((b) => ({
        id: b.id,
        name: b.name,
        cardCount: cardCountByBoard.get(b.id) ?? 0,
        ...(b.summary ? { summary: b.summary } : {}),
      })),
    statusCounts,
    selectedCardIds: [...state.selectedCardIds],
  }
}

/**
 * 不点名 cardIds 时「整页启动」作用的页。agent 对话绑在一部**不在屏幕上**的剧里时,
 * 隐式的「屏幕当前页」和「用户选中的卡」都是别人的语境,必须显式指定页并忽略选中。
 */
export interface StartScopeOptions {
  boardId?: string
  /**
   * 整页启动(没点名 cardIds、也没有用户选中)时,跳过「已经出过片、且出片后没改过」的卡。
   * agent 那条路默认开:整页 start 被重复调用(重试 / 两个对话撞同一页)时不会把整页再花一遍钱。
   * 界面上用户自己点「全部生成」不传它,行为不变。
   */
  skipUpToDate?: boolean
  /**
   * 用户已经在「4K 二次确认」弹窗里走完两步。**只有界面弹窗的最后一步会传 true。**
   * 没有它,store 一律不提交 4K(见 `UHD_CONFIRM_REQUIRED`);agent 入口会无视这个字段。
   */
  uhdConfirmed?: boolean
}

/** 因为 4K 还没经用户二次确认而被拦下的 skipped.code —— 界面据此接着弹确认窗。 */
export const UHD_CONFIRM_REQUIRED = 'UHD_CONFIRM_REQUIRED'

/**
 * 4K 比 1080p 贵得多且不可撤销,所以「生成」必须由用户本人在工作台里点两次确认。
 * 这句话也是 agent 看到的原因,措辞要让它转告用户、而不是自己想办法绕。
 */
export const UHD_CONFIRM_REASON =
  '4K 生成需要用户本人在视频工作台里二次确认(AI 不能代为确认):请在这张卡片上点「生成」,并在弹窗里确认两次'

export interface StartResult {
  started: string[]
  skipped: Array<{
    cardId: string
    reason: string
    /** 机器可读的原因(目前只有 `UHD_CONFIRM_REQUIRED`);没有就是普通原因,只看 reason。 */
    code?: string
  }>
  /** 因为「已出片且没改过」被整页启动跳过的张数(只在 > 0 时出现;不逐张列进 skipped,免得一整页灌进回包)。 */
  skippedSucceeded?: number
  /**
   * 整批被「允许 AI 自动生成」总闸拦下,一次提交都没发。只会出现在 agent 那条路
   * (startCardsFromAgent);用户自己点的生成永远不过这道闸。
   */
  blocked?: boolean
  /** blocked 时给 agent 的一句话,让它照原样转告用户下一步怎么做。 */
  hint?: string
}

/** 单张卡片的取消结果（`billed` 直接来自上游分档，见 SeedanceCancelResult）。 */
export interface CancelResult {
  cardId: string
  /** 上游是否仍会为这次生成计费（running 阶段的取消只是本地放弃）。 */
  billed: boolean
  reason?: string
}

export interface VideoWorkbenchState extends ProjectsSlice {
  /** 全部页的卡片扁平存放(跨页任务回流仍能按 clientId/taskId 对齐);页面按 boardId 过滤展示。 */
  cards: VideoWorkbenchCard[]
  /** 全部剧的「分段」(board)列表,按 order 排;界面按 activeProjectId 过滤。 */
  boards: VideoWorkbenchBoard[]
  activeBoardId: string
  hydrated: boolean
  /**
   * 「有任何编排改动」计数器,唯一职责是驱动撤销栈入栈。
   *
   * **新增会改动 boards/cards 内容的 action 时,记得在返回里带上
   * `revision: state.revision + 1`** —— 漏了那一步就撤销不了。
   *
   * 反过来,生成状态的回流(applyTaskUpdate / startCards 的状态写入 / 取消)
   * 刻意**不**递增:那些不是编排意图,撤销不该把跑着的任务从卡片上抹掉。
   */
  revision: number
  /**
   * 结构版本:**卡片集合 / 页内位置 / 页本身**变了才递增。看板 IR 的整份并发令牌。
   *
   * 与 revision 分开是因为两者要的粒度相反。IR 用数组下标表达位置,所以卡片被
   * 增删或挪过位之后整份 IR 就失效了 —— 那必须整份拒绝。但改一张卡的规格不影响
   * 别的卡,若也算进来,用户在提示词框里打一个字(逐字符 updateCard)就会让
   * agent 手里的 IR 立刻作废,「人与 AI 同改一份看板」这个卖点等于废掉。
   *
   * 单张卡的规格冲突由卡片自己的 `rev` 管,只跳过那一张。
   */
  structureRevision: number

  /**
   * 当前选中的卡片 id。**纯 UI 状态**:不落库、不进 IR、不进撤销栈,
   * 也刻意不递增 revision / structureRevision —— 那两个计数器表达
   * 「编排意图变了」,选中不是编排意图。切页清空。
   */
  selectedCardIds: string[]
  /**
   * Shift 区间选的锚点(上一次 replace/toggle 命中的那张)。与 selectedCardIds
   * 同样是 UI 状态。锚点卡被删掉后置空,区间选退化成单击。
   */
  selectionAnchorId?: string

  /**
   * 撤销/重做栈,存的是「那一刻的编排意图」快照(见 workbenchHistory.ts)。
   *
   * 入栈完全由 revision 变化驱动 —— 不需要在 action 里逐个埋点,也因此天然
   * 只覆盖编排改动,跑着的任务不会因为一次撤销从卡片上消失。不持久化:
   * 重启后从零开始,和所有编辑器一样。
   */
  undoStack: WorkbenchIntent[]
  redoStack: WorkbenchIntent[]

  /** 首次进入页面 / 首个 MCP 调用时从 IndexedDB 恢复(幂等)。 */
  ensureHydrated: () => Promise<void>
  /** 新建页并切换过去(缺省自动命名「页面 N」)。返回新页 id。 */
  addBoard: (name?: string) => string
  switchBoard: (id: string) => void
  /** 重命名页(trim 后为空拒绝)。 */
  renameBoard: (id: string, name: string) => boolean
  /**
   * 写这一页的一句话摘要（传空串 = 清除）。页不存在返回 false。
   *
   * 刻意**不动** revision / structureRevision：摘要是路标不是编排意图，
   * 让它作废 agent 手里的 IR 令牌得不偿失。
   */
  /**
   * 手动「重新保存」:拿卡片上还留着的上游地址再抓一次字节落盘。
   *
   * **不重新生成、不花钱。** 自动重试只覆盖到 21 分钟（任务之后从主进程内存表
   * 清掉），而上游地址有效期约一天 —— 中间那段只能靠用户点一下。没有这条路，
   * 断网超过半小时视频就真的没了，唯一补救是花钱重生成。
   */
  resaveCard: (id: string) => Promise<{ ok: boolean; error?: string }>
  setBoardSummary: (id: string, summary: string) => boolean
  /** 删除页(连带删卡)。仅剩一页时拒绝;删的是当前页则切到相邻页。 */
  removeBoard: (id: string) => boolean
  /**
   * 批量新建卡片,返回新卡 id 列表。
   * - 不传 anchor:追加到当前页末尾(UI 的「+」= addCards([{}]))。
   * - 传 anchor:插到锚点卡前/后,并落在**锚点所在的页**(不是 activeBoardId),
   *   否则在非活动页插卡会跑到别的页去。
   * - 锚点不存在:抛错、零写入。调用方明确要求了位置,静默退化成追加等于
   *   给它一个错误的成功。
   * - `opts.boardId`:不传 anchor 时追加到**这一页**而不是屏幕上的当前页 —— 多个对话
   *   各管一部剧时,各自的页都不是屏幕上那一页。页不存在 = 抛错、零写入。
   */
  addCards: (
    inputs: VideoWorkbenchCardInput[],
    anchor?: VideoWorkbenchInsertAnchor,
    opts?: { boardId?: string },
  ) => string[]
  /** 更新卡片可编辑字段(生成中的卡片拒绝编辑)。 */
  updateCard: (id: string, patch: VideoWorkbenchCardInput) => boolean
  /**
   * 写/清一行卡片摘要(空串=清除)。返回卡片是否存在。
   *
   * 连同当前提示词的指纹一起存,提示词一变摘要即判过期。**不涨 `rev`、不涨
   * `structureRevision`** —— 它是给卡片贴的注解,不是规格改动;涨了就等于给卡
   * 写条注解顺手作废了 agent 手里那份 IR。生成中的卡也允许写:摘要不进提交参数。
   */
  setCardSummary: (id: string, summary: string) => boolean
  removeCard: (id: string) => void
  /** 拖拽排序:把卡片移到目标下标。 */
  moveCard: (id: string, toIndex: number) => void
  /**
   * 把卡片挪到另一分段末尾(拖到页签上)。目标不存在 / 已在该段 / 生成中 → false。
   * 源段 order 压实。
   */
  moveCardToBoard: (cardId: string, boardId: string) => boolean
  /**
   * 整页重排:一次给出该页**完整**的 id 顺序。返回是否生效。
   *
   * 要求完整而不是接受子集 —— IR apply 的老坑就是「只列 4 张,那 4 张跳到页首」,
   * 静默且难查。要求全集,「没列出的怎么办」这个问题就不存在。
   * 顺序与现状一致时不改任何东西也不涨版本(同「值没变的 updateCard 是无操作」)。
   */
  reorderCards: (cardIds: string[]) => boolean
  /**
   * 选中卡片。
   * - `'replace'`(缺省):只选这张。
   * - `'toggle'`:Ctrl/Cmd 加选,已选则取消。
   * - `'range'`:Shift 区间选,从锚点到该卡(同页内,按当前显示序)。无锚点时等同单击。
   */
  selectCard: (id: string, mode?: 'replace' | 'toggle' | 'range') => void
  clearSelection: () => void
  /** 批量删卡:一次事务,structureRevision 只走一格(逐张调 removeCard 会走 N 格 + N 条撤销)。 */
  removeCards: (ids: string[]) => void
  /** 追加参考素材(拖放/文件选择,自动截断到上限)。 */
  addMaterials: (id: string, kind: MaterialKind, materials: VideoWorkbenchMaterial[]) => void
  removeMaterial: (id: string, kind: MaterialKind, index: number) => void
  /** 素材拖拽换位:同类列表内把 fromIndex 挪到 toIndex(0 起,越界收敛)。 */
  moveMaterial: (id: string, kind: MaterialKind, fromIndex: number, toIndex: number) => void
  /** 「默认上传人像库」全局开关(localStorage 持久化,默认关)。 */
  autoImportPortrait: boolean
  setAutoImportPortrait: (enabled: boolean) => void
  /** 「允许 AI 自动生成」总闸(localStorage 持久化,默认开)。 */
  agentAutoStart: boolean
  setAgentAutoStart: (enabled: boolean) => void
  /** 启动生成:缺省=全部可启动卡片;可指定 id 列表。并发提交。 */
  startCards: (ids?: string[], opts?: StartScopeOptions) => Promise<StartResult>
  /**
   * agent(MCP)专用的启动入口。总闸关着时一张都不提交,返回 blocked 让 agent
   * 转告用户去工作台自己点。
   *
   * 单独开一个方法而不是在 startCards 里按调用方分支:MCP 有两条自动启动入口
   * (video_workbench_start / add_tasks 的 autoStart),把闸门收在这一个函数里,
   * 将来加第三条也漏不掉;而用户点的 startCards 永远不受影响。
   */
  startCardsFromAgent: (ids?: string[], opts?: StartScopeOptions) => Promise<StartResult>
  /**
   * 由样片生成 1080p 成片(Seedance 2.5 Draft)。只接受当前结果是成功样片、7 天内、
   * 平台余额的卡;成片作为同一张卡的新一轮,样片那一版留在 versions 里。
   */
  /** 样片 → 成片。`resolution` 缺省 = 1080p;`'4k'` = 样片升 4K(同一个样片任务号,只换分辨率)。 */
  finalizeDrafts: (
    ids: string[],
    resolution?: SeedanceDraftFinalResolution,
    opts?: { uhdConfirmed?: boolean },
  ) => Promise<StartResult>
  /**
   * 取消/放弃进行中的卡片。返回每张卡的计费口径 —— 上游只允许取消 queued
   * (不计费),running 无法取消(照样扣费),UI 据此写文案。
   */
  cancelCards: (ids: string[]) => Promise<CancelResult[]>
  /**
   * 启动时对账:主进程任务表是纯内存的,重启后就空了,但上游任务还在跑。
   * 把进行中的卡片交回主进程重新接管并恢复轮询;上游查不到的落 failed。
   */
  reconcileInFlight: () => Promise<void>
  /** seedance:task-update 广播入口(仅消费 source==='workbench')。 */
  applyTaskUpdate: (update: SeedanceTaskUpdate) => void

  /**
   * 导出一部剧为声明式 IR(带 revision 令牌)。`scopeProjectId` 省略 = 屏幕上的当前剧;
   * 给了就导那部剧,屏幕不动。
   */
  exportIR: (scopeProjectId?: string) => WorkbenchIR
  /**
   * 声明式回写整个工作台。revision 对不上直接拒绝(除非 force),渲染中的卡片
   * 规格定格、在飞的卡片拒绝删除,逐项结果都在返回里。
   */
  applyIR: (ir: WorkbenchIR, opts?: WorkbenchApplyOptions) => Promise<WorkbenchApplyResult>

  /** 撤销上一步编排改动(含 agent 的整板 applyIR)。栈空则返回 ok:false。 */
  undo: () => Promise<WorkbenchRestoreResult>
  /** 重做被撤销的一步。任何新编辑都会清空重做栈。 */
  redo: () => Promise<WorkbenchRestoreResult>
}

/**
 * 按生成模式把卡片素材拆成提交载荷的媒体字段:
 * - text2video 不携带任何素材;
 * - first_frame / first_last_frame 把参考图第 1/2 张拆成 firstFrame/lastFrame
 *   (主进程 buildContent 据此打 first_frame/last_frame role);
 * - extend_video 只带视频;reference_images 只带图;其余模式全量。
 */
export function buildModeMedia(card: VideoWorkbenchCard): Pick<
  VideoWorkbenchSubmitPayload,
  'firstFrame' | 'lastFrame' | 'referenceImages' | 'referenceVideos' | 'referenceAudios'
> {
  // 预传好的 COS 地址优先(见 materialPreupload):有就省掉主进程提交时的那次上传,
  // 没有就照旧交本地路径过去,由 buildContent → resolveMediaUrl 现传。
  //
  // **同一次提交里不让两个素材共用一个地址。** 上游按下标解析 `@参考N`(Seedance
  // OpenAPI §2.3),两个下标指向同一个地址有可能被折叠成一个参考,后面的编号全体前移
  // 且不报错。正常拖入时每个槽位各传各的、地址天然不同;但复制素材 / 撤销恢复之类的
  // 路径可能把同一个地址带进同一张卡的两个槽位 —— 后出现的退回 `src`,由主进程现传
  // 一份新的。`seen` 横跨三类素材:一个地址在整次提交里只出现一次。
  const seen = new Set<string>()
  const submitSrc = (m: VideoWorkbenchMaterial): string => {
    if (!m.uploadedUrl) return m.src
    if (seen.has(m.uploadedUrl)) return m.src
    seen.add(m.uploadedUrl)
    return m.uploadedUrl
  }
  const images = card.referenceImages.map(submitSrc)
  const videos = card.referenceVideos.map(submitSrc)
  const audios = card.referenceAudios.map(submitSrc)
  switch (card.mode) {
    case 'text2video':
      return { referenceImages: [], referenceVideos: [], referenceAudios: [] }
    case 'first_frame':
      return {
        ...(images[0] ? { firstFrame: images[0] } : {}),
        referenceImages: [],
        referenceVideos: [],
        referenceAudios: [],
      }
    case 'first_last_frame':
      return {
        ...(images[0] ? { firstFrame: images[0] } : {}),
        ...(images[1] ? { lastFrame: images[1] } : {}),
        referenceImages: [],
        referenceVideos: [],
        referenceAudios: [],
      }
    case 'reference_images':
      return { referenceImages: images, referenceVideos: [], referenceAudios: [] }
    case 'extend_video':
      return { referenceImages: [], referenceVideos: videos, referenceAudios: [] }
    case 'multimodal_ref':
    case 'edit_video':
      return { referenceImages: images, referenceVideos: videos, referenceAudios: audios }
    case 'audio_text':
      return { referenceImages: [], referenceVideos: [], referenceAudios: [] }
    case 'audio_ref':
    case 'audio_separate':
      return { referenceImages: [], referenceVideos: [], referenceAudios: audios }
    case 'audio_image':
      return { referenceImages: images, referenceVideos: [], referenceAudios: [] }
    case 'audio_video':
    case 'audio_dub':
      return { referenceImages: [], referenceVideos: videos, referenceAudios: [] }
    case 'audio_av':
      return { referenceImages: [], referenceVideos: videos, referenceAudios: audios }
    default: {
      const exhaustive: never = card.mode
      void exhaustive
      return { referenceImages: images, referenceVideos: videos, referenceAudios: audios }
    }
  }
}

/**
 * 这张卡提交时会不会带参考视频 —— 与 `buildModeMedia(...).referenceVideos.length > 0`
 * 同口径,但不分配数组。
 *
 * 费用估算(含视频输入单价更低)必须跟提交拆分同源:卡上可能还挂着换模式前留下
 * 的视频槽,`referenceVideos.length > 0` 会误判。热路径是工具条跨卡汇总,所以
 * 单独提出来,别为了一句布尔去跑三趟 `.map`。
 */
export function cardHasVideoInput(
  card: Pick<VideoWorkbenchCard, 'mode' | 'referenceVideos'>,
): boolean {
  switch (card.mode) {
    case 'text2video':
    case 'first_frame':
    case 'first_last_frame':
    case 'reference_images':
      return false
    case 'extend_video':
    case 'multimodal_ref':
    case 'edit_video':
    case 'audio_video':
    case 'audio_av':
    case 'audio_dub':
      return card.referenceVideos.length > 0
    case 'audio_text':
    case 'audio_ref':
    case 'audio_image':
    case 'audio_separate':
      return false
    default: {
      const exhaustive: never = card.mode
      void exhaustive
      return card.referenceVideos.length > 0
    }
  }
}

/**
 * 卡片模式 → 上游 taskMode。
 *
 * 「编辑视频 / 延长视频」这两个模式工作台早就有了，但在 2.5 之前它们只决定带哪些
 * 素材、**从不往上游发 taskMode** —— 选了「编辑视频」发出去的其实是一次普通生成。
 * 2.5 才真正有这两个模式，所以只有它派生；其余模型返回 undefined，行为不变。
 */
export function taskModeForCard(card: VideoWorkbenchCard): SeedanceTaskMode | undefined {
  const modes = capabilitiesFor(card.model).taskModes
  const wanted: SeedanceTaskMode | undefined =
    card.mode === 'edit_video' ? 'edit' : card.mode === 'extend_video' ? 'extend' : undefined
  return wanted && modes.includes(wanted) ? wanted : undefined
}

/**
 * 卡片当前是否允许(重新)提交生成。
 *
 * `billing`:这一次的钱从哪出。有的档位只在平台余额下开放(2.5 的 1080p / 4K,自填 Key 直连只到 720p),
 * 不传 = 按平台口径放宽,让主进程 `validateSeedanceRequest` 用真实来源再把一道关。
 */
export function canStart(
  card: VideoWorkbenchCard,
  billing?: VideoBillingSource,
): { ok: boolean; reason?: string } {
  if (card.model === 'seed-audio-1.5') {
    if (card.status === 'preparing' || card.status === 'queued' || card.status === 'running') {
      return { ok: false, reason: '任务进行中' }
    }
    const built = buildSeedAudio15SpeechBody(card)
    return built.ok ? { ok: true } : { ok: false, reason: built.error }
  }
  // 自定义分镜以各镜头的描述为准,总提示词可以留空(组包时拼一份);智能分镜靠总提示词切镜头,所以仍要它。
  if (!card.prompt.trim() && card.multiShot?.type !== 'customize') return { ok: false, reason: '提示词为空' }
  if (card.status === 'preparing' || card.status === 'queued' || card.status === 'running') {
    return { ok: false, reason: '任务进行中' }
  }
  const caps = capabilitiesFor(card.model)
  const media = buildModeMedia(card)
  const hasAudio = (media.referenceAudios?.length ?? 0) > 0
  const hasVisual =
    !!media.firstFrame || (media.referenceImages?.length ?? 0) > 0 || (media.referenceVideos?.length ?? 0) > 0
  // 音频不能单独作唯一参考 —— 但 2.5 放开了这条（文档 4.9）。
  if (hasAudio && !hasVisual && !caps.audioOnlyReference) {
    return { ok: false, reason: '音频不能单独作参考,请再加至少一张图片或一段视频' }
  }
  const taskMode = taskModeForCard(card)
  if (taskMode && (media.referenceVideos?.length ?? 0) === 0) {
    return { ok: false, reason: `${card.mode === 'edit_video' ? '编辑' : '延长'}视频必须带至少一段参考视频` }
  }
  // 分辨率/时长按该模型的能力表判 —— 2.5 自填 Key 只到 720p(能到 30 秒),平台余额另有 1080p / 4K。
  const resolutions = resolutionsFor(card.model, billing)
  if (!resolutions.includes(card.resolution)) {
    return {
      ok: false,
      reason: `${card.model} ${billing === 'own-key' ? '自填 Key 下' : ''}不支持 ${card.resolution}，可用：${resolutions.join(' / ')}`,
    }
  }
  // 模式按能力表判:可灵 4.0 没有「全能参考」(带参考图 / 参考视频的角色网关会回「需要 Omni」),
  // 万相也只开四种。`modes` 为空的模型(深度捕捉)不进工作台,不在这里判。
  if (caps.modes.length > 0 && !caps.modes.includes(card.mode)) {
    return {
      ok: false,
      reason: `${card.model} 不支持「${MODE_LABELS[card.mode]}」模式，可用：${caps.modes.map((m) => MODE_LABELS[m]).join(' / ')}`,
    }
  }
  if (card.duration === -1) {
    // 「编辑视频」的 -1 是上游 taskMode=edit 的固定值,不是用户选的智能时长。
    if (!caps.smartDuration && card.mode !== 'edit_video') {
      return { ok: false, reason: `${card.model} 不支持智能时长，请选择 ${caps.duration.min}-${caps.duration.max} 秒` }
    }
  } else if (card.duration < caps.duration.min || card.duration > caps.duration.max) {
    const smart = caps.smartDuration ? '或智能时长' : ''
    return { ok: false, reason: `${card.model} 的时长支持 ${caps.duration.min}-${caps.duration.max} 秒${smart}` }
  }
  // 分镜:镜头数 / 描述 / 时长之和等规则与主进程组包层是同一份(types/klingMultiShot),
  // 在卡片上先说清楚,别等素材中转完再被拒。
  if (card.multiShot) {
    if (!caps.multiShot) return { ok: false, reason: `${card.model} 不支持分镜` }
    const invalid = validateKlingMultiShot(card.multiShot, card.duration, card.prompt)
    if (invalid) return { ok: false, reason: invalid }
  }
  return { ok: true }
}

/** 写回分镜:`undefined` = 清除,且清除时不在卡上留一个值为 undefined 的键。 */
function withMultiShot(card: VideoWorkbenchCard, multiShot: KlingMultiShot | undefined): VideoWorkbenchCard {
  if (multiShot) return { ...card, multiShot }
  if (!('multiShot' in card)) return card
  const { multiShot: _cleared, ...rest } = card
  return rest
}

type SetState = (
  fn: (state: VideoWorkbenchState) => Partial<VideoWorkbenchState>,
) => void

/**
 * 重启一轮时要清掉的上一轮产物。残留 localPath 会让播放器继续显示旧视频;残留
 * historyRecorded 会把第二轮及以后的结果永久挡在历史页之外(applyTaskUpdate 的
 * 写历史门是 !card.historyRecorded)。上一轮的成功产物已经在 versions 里存了档。
 */
const CLEARED_RUN_RESULT = {
  taskId: undefined,
  upstreamTaskId: undefined,
  providerTaskId: undefined,
  submittedReferences: undefined,
  videoUrl: undefined,
  error: undefined,
  persistence: undefined,
  localPath: undefined,
  remoteUrl: undefined,
  actualSeed: undefined,
  completionTokens: undefined,
  billedSeconds: undefined,
  historyRecorded: undefined,
  cancelRequested: undefined,
  // 上一轮是 4K 成片的话,这一轮(普通生成 / 再出一次成片)不能继承它。
  draftFinalResolution: undefined,
} as const

/**
 * 提交发出之后的回写:成功记 taskId 并推到 queued(preparing 期间点过取消的,立刻补发
 * 取消);失败落 failed。只认 clientId 对得上的那一轮 —— 用户中途又点了一次生成,
 * 旧一轮的回包不该覆盖新一轮。
 */
function trackSubmission(
  set: SetState,
  api: { cancel?: (taskId: string) => Promise<unknown> },
  cardId: string,
  clientId: string,
  submission: Promise<VideoWorkbenchSubmitResult>,
): Promise<void> {
  return submission
    .then((res) => {
      let after: VideoWorkbenchCard | null = null
      let lateCancelTaskId: string | undefined
      set((state) => ({
        cards: state.cards.map((c) => {
          if (c.id !== cardId || c.clientId !== clientId) return c
          if (!res.success) {
            after = { ...c, status: 'failed', error: res.error, updatedAt: Date.now() }
            return after
          }
          // preparing 期间用户点了取消:直到现在才拿到 taskId,而此刻任务
          // 几乎必然还在 queued —— 上游唯一允许真取消(不计费)的窗口,
          // 立刻补发。状态保持 cancelled,绝不因提交成功而推回 queued。
          if (c.cancelRequested) {
            lateCancelTaskId = res.taskId
            after = {
              ...c,
              taskId: res.taskId,
              status: 'cancelled',
              cancelRequested: undefined,
              updatedAt: Date.now(),
            }
            return after
          }
          after =
            // 广播可能先一步把状态推到 queued/running/succeeded,别倒回去
            c.status === 'preparing'
              ? { ...c, taskId: res.taskId, status: 'queued', updatedAt: Date.now() }
              : { ...c, taskId: res.taskId, updatedAt: Date.now() }
          return after
        }),
      }))
      if (after) persistNow(after)
      if (lateCancelTaskId) void api.cancel?.(lateCancelTaskId)
    })
    .catch((e) => {
      let after: VideoWorkbenchCard | null = null
      set((state) => ({
        cards: state.cards.map((c) => {
          if (c.id !== cardId || c.clientId !== clientId) return c
          after = {
            ...c,
            status: 'failed',
            error: e instanceof Error ? e.message : String(e),
            updatedAt: Date.now(),
          }
          return after
        }),
      }))
      if (after) persistNow(after)
    })
}

/**
 * 把卡片写成 cancelled。**只在卡片仍在飞时写** —— 取消请求往返期间上游结果可能
 * 刚好到达（applyTaskUpdate 已落 succeeded），此时绝不能用 cancelled 覆盖掉一个
 * 已经拿到手的好结果。
 */
function writeCancelled(
  set: SetState,
  cardId: string,
  patch: Partial<VideoWorkbenchCard>,
): void {
  let after: VideoWorkbenchCard | null = null
  set((state) => ({
    cards: state.cards.map((c) => {
      if (c.id !== cardId || !isActiveStatus(c.status)) return c
      after = { ...c, status: 'cancelled', cancelRequested: undefined, ...patch, updatedAt: Date.now() }
      return after
    }),
  }))
  if (after) persistNow(after)
}

/** 同上语义的 failed 写入（仅对仍在飞的卡片生效）。 */
function writeFailed(set: SetState, cardId: string, error: string): void {
  let after: VideoWorkbenchCard | null = null
  set((state) => ({
    cards: state.cards.map((c) => {
      if (c.id !== cardId || !isActiveStatus(c.status)) return c
      after = { ...c, status: 'failed', error, updatedAt: Date.now() }
      return after
    }),
  }))
  if (after) persistNow(after)
}

// 恢复轮询和重新保存都要沿用实际出片封装。样片、由样片生成的成片和不支持 MOV 的模型均为 mp4。
function runOutputFormat(card: VideoWorkbenchCard): { outputFormat?: 'mov' } {
  return card.outputFormat === 'mov' && !card.draftRun && !card.fromDraftTaskId
    && capabilitiesFor(card.model).outputFormats?.includes('mov')
    ? { outputFormat: 'mov' }
    : {}
}

function toReconcileItem(card: VideoWorkbenchCard): VideoWorkbenchReconcileItem {
  return {
    taskId: card.taskId!,
    ...runOutputFormat(card),
    ...(card.clientId ? { clientId: card.clientId } : {}),
    prompt: card.prompt,
    model: card.model,
    resolution: card.resolution,
    ratio: card.ratio,
    duration: card.duration,
    ...(card.startedAt ? { createdAt: card.startedAt } : {}),
    // 送回提交那一轮用的计费模式:主进程要拿它打回同一条上游。少了它,一条
    // 平台余额的任务会被拿自填 Key 去探,回一句「任务不存在」,而对账把那当成
    // 「任务没了」—— 一条还在跑、已经付过钱的任务当场被判成失败卡片。
    ...(card.billing ? { billing: card.billing } : {}),
  }
}

/** 素材只取展示名 —— 字节留在卡片上,版本记录不复制(见 VideoWorkbenchVersionSpec)。 */
export function versionSpecOf(card: VideoWorkbenchCard): VideoWorkbenchVersionSpec {
  return {
    prompt: card.prompt,
    model: card.model,
    // 样片 / 成片的分辨率不看卡片设置:前者固定 480p,后者是所选档位(1080p 或 4k,旧成片 = 1080p)。
    resolution: runResolution(card),
    ...(card.draftRun ? { draft: true } : {}),
    ...(card.fromDraftTaskId ? { fromDraftTaskId: card.fromDraftTaskId } : {}),
    ratio: card.ratio,
    duration: card.duration,
    generateAudio: card.generateAudio,
    mode: card.mode,
    ...(card.seed !== undefined ? { seed: card.seed } : {}),
    webSearch: card.webSearch,
    referenceBrief: {
      images: card.referenceImages.map((m) => m.name),
      videos: card.referenceVideos.map((m) => m.name),
      audios: card.referenceAudios.map((m) => m.name),
    },
  }
}

/**
 * 把刚成功的这一轮存档。
 *
 * 抓取时机是「成功那一刻」而非「重生那一刻」:重生的典型动机就是改了提示词,
 * 那一刻卡上的规格已经是新的,和旧视频存在一起就是张冠李戴。而渲染中的卡片改不了
 * 规格(updateCard 对 preparing/queued/running 直接返回原卡),所以成功这一刻卡上的
 * 规格必然就是产出该视频的规格。
 */
function archiveVersion(card: VideoWorkbenchCard): VideoWorkbenchVersion[] {
  const prev = card.versions ?? []
  return [
    ...prev,
    {
      id: createId(),
      seq: (prev.at(-1)?.seq ?? 0) + 1,
      createdAt: Date.now(),
      ...(card.taskId ? { taskId: card.taskId } : {}),
      ...(card.upstreamTaskId ? { upstreamTaskId: card.upstreamTaskId } : {}),
      ...(card.providerTaskId ? { providerTaskId: card.providerTaskId } : {}),
      ...(card.submittedReferences ? { submittedReferences: card.submittedReferences } : {}),
      ...(card.localPath ? { localPath: card.localPath } : {}),
      ...(card.remoteUrl ? { remoteUrl: card.remoteUrl } : {}),
      ...(card.videoUrl ? { videoUrl: card.videoUrl } : {}),
      ...(card.resultAudioUrl ? { resultAudioUrl: card.resultAudioUrl } : {}),
      ...(card.actualSeed !== undefined ? { actualSeed: card.actualSeed } : {}),
      ...(card.completionTokens !== undefined ? { completionTokens: card.completionTokens } : {}),
      ...(card.billedSeconds !== undefined ? { billedSeconds: card.billedSeconds } : {}),
      spec: versionSpecOf(card),
    },
  ]
}

/**
 * 这张卡当前的结果,是不是用「现在这份规格」出的。整页启动据此决定要不要再花一次钱:
 * 出过片且之后没动过 → 重跑只会得到同样的东西;出片之后改过提示词 / 参数 / 素材 → 该重跑。
 *
 * 对照的是最新一版存档里的规格(版本在成功那一刻抓取,见 archiveVersion)。样片 / 成片的
 * 分辨率由模式决定而不是卡上的设置,所以那两种结果不比分辨率。
 *
 * 没有存档的老数据查不出改没改过:按「没改过」算 —— 宁可少跑一次让人点名重做,
 * 也不在人不知情时再花一遍钱。
 */
export function isResultUpToDate(card: VideoWorkbenchCard): boolean {
  if (card.status !== 'succeeded') return false
  const last = card.versions && card.versions.length > 0 ? card.versions[card.versions.length - 1] : undefined
  if (!last) return true
  const was = last.spec
  const now = versionSpecOf(card)
  const briefKey = (b: VideoWorkbenchVersionSpec['referenceBrief']): string =>
    [b.images, b.videos, b.audios].map((x) => x.join('\u0000')).join('\u0001')
  const comparesResolution = !was.draft && !was.fromDraftTaskId
  return (
    was.prompt === now.prompt
    && was.model === now.model
    && was.ratio === now.ratio
    && was.duration === now.duration
    && was.generateAudio === now.generateAudio
    && was.mode === now.mode
    && was.seed === now.seed
    && was.webSearch === now.webSearch
    && (!comparesResolution || was.resolution === now.resolution)
    && briefKey(was.referenceBrief) === briefKey(now.referenceBrief)
  )
}

/**
 * 持久地址后到 —— 把最新那一版的地址原地升级。必须整体替换而不是原地改:
 * workbenchHistory.captureIntent 与 store 共享卡片对象,原地 push/改会污染撤销快照。
 */
function upgradeLatestVersion(card: VideoWorkbenchCard): VideoWorkbenchVersion[] {
  const prev = card.versions ?? []
  const last = prev.at(-1)
  if (!last) return prev
  return [
    ...prev.slice(0, -1),
    {
      ...last,
      ...(card.localPath ? { localPath: card.localPath } : {}),
      ...(card.remoteUrl ? { remoteUrl: card.remoteUrl } : {}),
      ...(card.resultAudioUrl ? { resultAudioUrl: card.resultAudioUrl } : {}),
      ...(card.actualSeed !== undefined ? { actualSeed: card.actualSeed } : {}),
      ...(card.completionTokens !== undefined ? { completionTokens: card.completionTokens } : {}),
      ...(card.billedSeconds !== undefined ? { billedSeconds: card.billedSeconds } : {}),
    },
  ]
}

function schedulePersist(card: VideoWorkbenchCard): void {
  const prev = persistTimers.get(card.id)
  if (prev) clearTimeout(prev)
  persistTimers.set(
    card.id,
    setTimeout(() => {
      persistTimers.delete(card.id)
      void getWorkbenchDb().put(card).catch((e) => {
        console.warn('[VideoWorkbench] 卡片持久化失败(忽略):', e)
      })
    }, PERSIST_DEBOUNCE_MS),
  )
}

function persistNow(card: VideoWorkbenchCard): void {
  cancelPendingPersist(card.id)
  void getWorkbenchDb().put(card).catch((e) => {
    console.warn('[VideoWorkbench] 卡片持久化失败(忽略):', e)
  })
}

let hydrationPromise: Promise<void> | null = null

/** 「默认上传人像库」开关的 localStorage 键。 */
export const AUTO_IMPORT_PORTRAIT_KEY = 'vw-auto-import-portrait'

/** 「允许 AI 自动生成」总闸的 localStorage 键。 */
export const AGENT_AUTO_START_KEY = 'vw-agent-auto-start'

// 当前激活「页」的 localStorage 键 + 写入口住在 projects.ts(回收站的删段要用),这里转出。
export { ACTIVE_BOARD_KEY }

function readActiveProjectId(projectIds: ReadonlySet<string>, fallback: string): string {
  try {
    const saved = globalThis.localStorage?.getItem(ACTIVE_PROJECT_KEY)
    if (saved && projectIds.has(saved)) return saved
  } catch {
    // localStorage 不可用则回第一部剧
  }
  return fallback
}

function toFileUrl(filePath: string): string {
  return `file:///${filePath.replace(/\\/g, '/')}`
}

/**
 * 外链图后台转存成我们自己的地址(fire-and-forget)。素材当场就能用,换地址是
 * 后来的事 —— 缩略图与提交都不必再依赖第三方图床。
 *
 * 三条写入路径共用:人手加素材(addMaterials)、agent 加卡(addCards)、agent 改卡
 * 与整板回写(updateCard / applyIR)。此前只有第一条接了,于是同一张外链图,人贴
 * 进去会被接管、agent 挂进去就一直指着别人的服务器 —— 差别要等对方挂掉才暴露。
 */
function startTransfersFor(
  cardId: string,
  kind: MaterialKind,
  materials: readonly VideoWorkbenchMaterial[],
): void {
  for (const material of materials) {
    startMaterialTransfer({ cardId, kind, originalSrc: material.src }, material.name)
  }
}

/** 一张卡上所有可转存的素材(目前只有图片走转存)。 */
function startTransfersForCard(card: VideoWorkbenchCard): void {
  startTransfersFor(card.id, 'referenceImages', card.referenceImages)
}

/**
 * 水合后补转存:把库里残留的 `data:image/*` 素材重新发起一次 COS 转存。
 *
 * 转存本来在素材挂上时就发,但离线粘贴、转存失败、老版本存下的卡,都会让 base64
 * 一直躺在 IndexedDB 里(每次写卡都整段重写,导出工程时还得先上传)。这里只补图片
 * —— 字节通道只认 image/*,内联视频/音频没有诚实 mime 的入口。幂等:换成 https 后
 * 下次水合自然扫不到;失败保持原样,下次再试。空闲时跑,不抢首屏。
 */
export function sweepInlineMaterials(cards: readonly VideoWorkbenchCard[]): number {
  let count = 0
  for (const card of cards) {
    const inline = card.referenceImages.filter((m) => /^data:image\//i.test(m.src))
    if (inline.length === 0) continue
    count += inline.length
    startTransfersFor(card.id, 'referenceImages', inline)
  }
  return count
}

function scheduleIdle(fn: () => void): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
  if (typeof ric === 'function') ric(fn, { timeout: 5_000 })
  else setTimeout(fn, 0)
}

/**
 * 本地素材预传(materialPreupload):把上传从「点了生成之后」挪到用户还在写提示词
 * 的那段时间。与转存互斥 —— 一个源不可能既是第三方外链又是本地路径。
 *
 * **图片 / 视频 / 音频三类都走**(底层是 `media:resolve-ref-media`,白名单比生图那条
 * `resolve-ref-image` 宽)。视频素材体积最大,提交前省下的等待也最多 —— 转存那边
 * 只接图片是因为第三方外链基本都是图,与这里的取舍无关。
 *
 * 发起点要挑:凡是**素材真的换了新的**都该发,凡是**只是把同一批素材重新写一遍**
 * 都不该发。四条写入路径的取舍见各自调用处,总结在这里:
 *
 * | 路径 | 发不发 | 为什么 |
 * |---|---|---|
 * | `addMaterials` | 发 | 人手拖进来的新素材,本功能的主场 |
 * | `addCards` | 发 | agent 经 MCP 加卡时素材随卡一起来,不走 addMaterials |
 * | `updateCard` | 按 kind 发 | agent 换素材走这条;但只改提示词/分辨率时不能发 —— 那是逐字符调用的 |
 * | `applyIR` | **只对新建的卡发** | 写计划里含「仅位置变了」的卡(workbenchIR 的 placeExisting),整份扫一遍等于挪一次卡就把整板重传 |
 *
 * `undo`/`redo`/`hydrate` 都不经这些 action(自建写计划直接 set),天然不受影响:
 * 撤销恢复的是整份快照、连 uploadedUrl 一起回来;hydrate 读到的则是落库的
 * `uploadedUrl` + `uploadedFrom`(`uploadState` 不落库),由 `reconcilePersistedUploads`
 * 验过本地指纹后才重新打勾。
 */
function startPreuploadsFor(
  cardId: string,
  kind: MaterialKind,
  materials: readonly VideoWorkbenchMaterial[],
): void {
  for (const material of materials) {
    // 已经带着缓存地址的(重启后读回来的 / 撤销恢复的)不再重传 —— 地址对不对由
    // 提交前的体检把关,不对就丢掉回落本地路径;这里再传一遍只是白白多一份对象。
    if (material.uploadedUrl) continue
    startMaterialPreupload({ cardId, kind, originalSrc: material.src })
  }
}

/** 一张卡上三类参考素材全部发起预传。 */
function startPreuploadsForCard(card: VideoWorkbenchCard): void {
  startPreuploadsFor(card.id, 'referenceImages', card.referenceImages)
  startPreuploadsFor(card.id, 'referenceVideos', card.referenceVideos)
  startPreuploadsFor(card.id, 'referenceAudios', card.referenceAudios)
}

/**
 * 卡片 id → 它写下的历史条目 id。只在「先入库、后升级地址」这段窗口里有值,
 * 升级完即删。刻意不持久化:重启后落盘结论早已尘埃落定,没有可升级的窗口。
 */
const historyIdByCard = new Map<string, number | string>()

/** 历史条目 model 字段:带上分辨率/时长,历史页徽章一眼可见规格。 */
function workbenchHistoryModel(card: VideoWorkbenchCard): string {
  const dur = card.duration === -1 ? '智能时长' : `${card.duration}s`
  const model = capabilitiesFor(card.model)?.channel === 'baidu' ? card.model : `seedance-${card.model}`
  return `${model} · ${card.resolution} · ${dur}`
}

/**
 * 生成成功(persistence=done)→ 写一条「历史记录」(type codex-video,与聊天
 * generate_video 的 SeedanceTaskListener 同口径)。优先 COS 永久 URL,本地
 * file:// 兜底。防重由卡片上的 historyRecorded 标记保证(applyTaskUpdate 里
 * 与状态更新同步落下并持久化),这里只管写。best-effort:失败不影响卡片。
 */
/** 当下能给历史记录的最好地址:COS 永久 → 本地副本 → 上游临时。 */
function bestHistoryUrl(card: VideoWorkbenchCard): string | undefined {
  return card.remoteUrl ?? (card.localPath ? toFileUrl(card.localPath) : undefined) ?? card.videoUrl ?? card.resultAudioUrl
}

async function recordCardHistory(card: VideoWorkbenchCard): Promise<void> {
  const url = bestHistoryUrl(card)
  if (!url) return
  try {
    const history = ServiceRegistry.get<HistoryDataService>(SERVICE_KEYS.HISTORY_DATA)
    if (!history) return
    await history.init()
    const item = await history.addToHistory(
      'codex-video', card.prompt, [url], card.ratio, workbenchHistoryModel(card),
    )
    // 记下条目 id:入库时用的多半还是会过期的上游地址,等落盘拿到持久地址要
    // 回来把它换掉(见 upgradeCardHistoryUrl)。
    if (item?.id !== undefined) historyIdByCard.set(card.id, item.id)
  } catch (error) {
    console.error('[VideoWorkbench] 写入历史记录失败(忽略):', error)
  }
}

/**
 * 落盘结束后把历史条目的地址换成持久的那个。
 *
 * 入库不等落盘结论(落盘最坏要十几分钟,期间关掉应用就什么都没留下),代价是
 * 先写进去的往往是会过期的上游地址。这一步负责补上:拿到 COS / 本地副本后
 * 原地替换,历史页因此既不会空窗,也不会长期停在一条明天就失效的链接上。
 */
async function upgradeCardHistoryUrl(card: VideoWorkbenchCard): Promise<void> {
  const historyId = historyIdByCard.get(card.id)
  if (historyId === undefined) return
  const durable = card.remoteUrl ?? (card.localPath ? toFileUrl(card.localPath) : undefined)
  if (!durable) return
  try {
    const history = ServiceRegistry.get<HistoryDataService>(SERVICE_KEYS.HISTORY_DATA)
    if (!history?.replaceUrls) return
    await history.replaceUrls(historyId, [durable])
    historyIdByCard.delete(card.id)
  } catch (error) {
    console.error('[VideoWorkbench] 升级历史记录地址失败(忽略):', error)
  }
}

/** 未写过键默认开;显式 `'0'` 才关。 */
function readAutoImportPortrait(): boolean {
  try {
    const v = globalThis.localStorage?.getItem(AUTO_IMPORT_PORTRAIT_KEY)
    if (v == null) return true
    return v !== '0'
  } catch {
    return true
  }
}

/**
 * 未写过键默认**开** —— 这是既有行为,升级不该让人发现 agent 突然不干活了。
 * 要挡住 agent 花钱是显式选择,所以只有显式 `'0'` 才关。
 */
function readAgentAutoStart(): boolean {
  try {
    const v = globalThis.localStorage?.getItem(AGENT_AUTO_START_KEY)
    if (v == null) return true
    return v !== '0'
  } catch {
    return true
  }
}

/**
 * 一次整板写入的计划:内存里的新状态 + 只列真正变了的落盘增量。
 * 看板 IR 的 apply 与撤销/重做共用同一套提交路径。
 */
interface WorkbenchWritePlan {
  next: {
    /** 撤销/重做会带;看板 IR 的 apply 只描述当前剧,不带。 */
    projects?: VideoWorkbenchProject[]
    activeProjectId?: string
    boards: VideoWorkbenchBoard[]
    cards: VideoWorkbenchCard[]
    activeBoardId: string
    revision: number
    structureRevision: number
  }
  persist: {
    cards: VideoWorkbenchCard[]
    removeCardIds: string[]
    boards: VideoWorkbenchBoard[]
    removeBoardIds: string[]
    projects?: VideoWorkbenchProject[]
    removeProjectIds?: string[]
  }
  /** 这次写把哪些分段 / 剧移进了回收站(由 softenPlan 填)。 */
  trashed?: WorkbenchTrashEntry[]
}

type WorkbenchSetter = (partial: Partial<VideoWorkbenchState>) => void

/**
 * 计划的同步部分:掐掉待落盘的防抖写、换上新状态、记住当前页。
 *
 * 与落盘拆成两半是因为调用方要在「订阅者别把这次写当成新编辑」的闸内执行同步
 * 部分,而闸绝不能跨 await —— 否则数据库写的那几毫秒里用户的编辑会漏进撤销栈。
 */
function applyPlanToState(
  set: WorkbenchSetter,
  plan: WorkbenchWritePlan,
  prev: VideoWorkbenchState,
): void {
  // 一条 500ms 前排好的旧内容写入会在整板写之后落地,把刚写好的卡片打回旧值。
  for (const id of [...plan.persist.cards.map((c) => c.id), ...plan.persist.removeCardIds]) {
    cancelPendingPersist(id)
  }
  // 剧被撤销掉/复活时,把每部剧记住的视图裁到仍存在的剧;当前剧的视图跟着
  // 快照的 activeBoardId 落到分段页 —— 撤销要看得见效果。
  const projectPatch: Partial<VideoWorkbenchState> = {}
  if (plan.next.projects && plan.next.activeProjectId) {
    const alive = new Set(plan.next.projects.map((p) => p.id))
    const viewByProject = Object.fromEntries(
      Object.entries(prev.viewByProject).filter(([id]) => alive.has(id)),
    )
    viewByProject[plan.next.activeProjectId] = { mode: 'board', boardId: plan.next.activeBoardId }
    projectPatch.viewByProject = viewByProject
  }
  // 回收站:新进来的排前;id 已经重新出现在活数据里的(撤销「删除」把它救回来了)摘掉。
  const liveProjectIds = new Set((plan.next.projects ?? prev.projects).map((p) => p.id))
  const liveBoardIds = new Set(plan.next.boards.map((b) => b.id))
  const incoming = plan.trashed ?? []
  const incomingIds = new Set(incoming.map((e) => e.id))
  const trash: WorkbenchTrashEntry[] = [
    ...incoming,
    ...pruneTrash(prev.trash, liveProjectIds, liveBoardIds).filter((e) => !incomingIds.has(e.id)),
  ]
  const trashPatch: Partial<VideoWorkbenchState> =
    trash.length === prev.trash.length && trash.every((e, i) => e === prev.trash[i]) ? {} : { trash }
  set({ ...plan.next, ...projectPatch, ...trashPatch, ...pruneSelection(prev, plan.next.cards) })
  writeActiveBoard(plan.next.activeBoardId)
  if (plan.next.activeProjectId) writeActiveProject(plan.next.activeProjectId)
}

/**
 * 把计划里的「物理删除」改成「移入回收站」(见 trash.ts softenRemovals)。
 * agent 的 applyIR 与撤销/重做共用:重做一次「删除」、agent 手写 IR 删页,都不该把
 * 有内容的分段 / 剧永久抹掉。
 */
function softenPlan(
  prev: VideoWorkbenchState,
  plan: { next: WorkbenchWritePlan['next']; persist: WorkbenchWritePlan['persist'] },
): WorkbenchWritePlan {
  const softened = softenRemovals(prev, plan.persist)
  return { next: plan.next, persist: softened.persist, trashed: softened.entries }
}

/**
 * 整板写(agent 的 applyIR、撤销/重做)之后把选中态里已经不存在的卡剔掉。
 *
 * 逐张删卡那条路径各自剔过了,但整板写是另一条路:它直接换掉整个 cards 数组,
 * 不经过 removeCard(s)。留下悬空 id 的后果不是显示错乱(渲染按卡片查选中,查不到
 * 就不高亮),而是 ⚡ 无参会拿着一串不存在的 id 空跑,以及 agent 从 status 里读到
 * 一份指向已删卡的选中列表。
 */
function pruneSelection(
  prev: VideoWorkbenchState,
  cards: VideoWorkbenchCard[],
): Partial<VideoWorkbenchState> {
  if (prev.selectedCardIds.length === 0 && !prev.selectionAnchorId) return {}
  const alive = new Set(cards.map((c) => c.id))
  const selectedCardIds = prev.selectedCardIds.filter((id) => alive.has(id))
  const anchorAlive = prev.selectionAnchorId ? alive.has(prev.selectionAnchorId) : false
  return {
    selectedCardIds,
    selectionAnchorId: anchorAlive ? prev.selectionAnchorId : undefined,
  }
}

/**
 * 计划的落盘部分:逐张 put/remove,但只写真正变了的 —— 不复用 removeCard/moveCard
 * 那套「顺手重写整页」的路径,一次整板写改 50 张卡不该产生 50 倍写放大。
 */
async function flushPlanToDb(plan: WorkbenchWritePlan): Promise<void> {
  const db = getWorkbenchDb()
  await Promise.all([
    ...plan.persist.cards.map((card) =>
      db.put(card).catch((e) => {
        console.warn('[VideoWorkbench] 整板写卡片持久化失败(忽略):', e)
      }),
    ),
    ...plan.persist.removeCardIds.map((id) => db.remove(id).catch(() => {})),
    ...plan.persist.boards.map((board) => db.putBoard(board).catch(() => {})),
    ...plan.persist.removeBoardIds.map((id) => db.removeBoard(id).catch(() => {})),
    ...(plan.persist.projects ?? []).map((project) => db.putProject(project).catch(() => {})),
    ...(plan.persist.removeProjectIds ?? []).map((id) => db.removeProject(id).catch(() => {})),
  ])
}

/**
 * 撤销/重做自己也会 bump revision。这个闸让入栈订阅者别把「还原」当成一次新
 * 编辑记账,否则撤销一次就压进一条新历史,重做永远轮不到。
 */
let restoringHistory = false

/** 上一次入栈的合并标记(见 workbenchHistory.shouldCoalesce)。 */
let historyCursor: HistoryCursor | null = null

/**
 * 把「默认上传人像库」总闸镜像给主进程。
 *
 * 只有 agent 那条 generate_video 需要它 —— 工作台自己的提交把开关值写在载荷里,
 * 不依赖这次推送到没到。桥缺失(旧 preload / 非 Electron 宿主)静默跳过,此时
 * 主进程留在它自己的默认值(开,与 UI 默认同);只有「用户显式关掉 + preload 还是
 * 旧版」这个窄窗口会不一致,热更新一轮就消失。
 */
function mirrorAutoImportPortraitToMain(enabled: boolean): void {
  try {
    getApi()?.videoWorkbench?.setAutoImportPortrait?.(enabled)
  } catch {
    // 推送失败不影响开关本身 —— 它的真相源在 localStorage
  }
}

const initialBoard = createDefaultBoard()

export const useVideoWorkbenchStore = create<VideoWorkbenchState>()((set, get, api) => ({
  // 剧 slice 先展开,再用下面的初值覆盖它的空默认(默认项目 + 初始段归它)。
  ...createProjectsSlice(set, get, api),
  projects: [defaultProject()],
  activeProjectId: DEFAULT_PROJECT_ID,
  viewByProject: { [DEFAULT_PROJECT_ID]: { mode: 'board', boardId: initialBoard.id } },
  cards: [],
  boards: [initialBoard],
  activeBoardId: initialBoard.id,
  hydrated: false,
  revision: 0,
  structureRevision: 0,
  selectedCardIds: [],
  selectionAnchorId: undefined,
  undoStack: [],
  redoStack: [],
  autoImportPortrait: readAutoImportPortrait(),
  agentAutoStart: readAgentAutoStart(),

  setAutoImportPortrait: (enabled) => {
    set({ autoImportPortrait: enabled })
    try {
      globalThis.localStorage?.setItem(AUTO_IMPORT_PORTRAIT_KEY, enabled ? '1' : '0')
    } catch {
      // localStorage 不可用(隐私模式等)时仅内存生效
    }
    mirrorAutoImportPortraitToMain(enabled)
  },

  setAgentAutoStart: (enabled) => {
    set({ agentAutoStart: enabled })
    try {
      globalThis.localStorage?.setItem(AGENT_AUTO_START_KEY, enabled ? '1' : '0')
    } catch {
      // localStorage 不可用(隐私模式等)时仅内存生效
    }
  },

  ensureHydrated: async () => {
    if (get().hydrated) return
    hydrationPromise ??= (async () => {
      try {
        const db = getWorkbenchDb()
        const [storedAll, storedBoardsAll, storedProjectsAll] = await Promise.all([
          db.list(),
          db.listBoards(),
          db.listProjects(),
        ])
        // 回收站分流:被标记删除的剧 / 分段(及其卡片)不进活数据。必须在下面「孤儿卡
        // 迁入第一页」的归一化之前做,否则回收站里的卡会被当成孤儿塞回活着的第一页。
        const part = partitionTrash(storedProjectsAll, storedBoardsAll, storedAll)
        const stored = part.cards
        const storedBoardsRaw = part.boards
        const storedProjects = part.projects

        // 剧:库里有则以库为准;listProjects 在全新/内存降级时已保证至少有默认项目。
        let projects = storedProjects.length > 0 ? storedProjects : [defaultProject()]
        if (storedProjects.length === 0) void db.putProject(projects[0]).catch(() => {})
        const projectIds = new Set(projects.map((p) => p.id))

        // 分段列表:db 有则以 db 为准;没有(全新用户 / v1 老库)则把内存默认段
        // 落库 —— 老用户的单页草稿数据由下面的 boardId 迁移进这第一段。
        // 缺 projectId 或指向不存在的剧 → 归默认项目并写回(升级迁移的兜底,幂等)。
        let boards = storedBoardsRaw
        if (boards.length === 0) {
          boards = get().boards
        }
        boards = assignDefaultProject(boards).boards.map((b) =>
          projectIds.has(b.projectId) ? b : { ...b, projectId: DEFAULT_PROJECT_ID },
        )
        if (!projectIds.has(DEFAULT_PROJECT_ID) && boards.some((b) => b.projectId === DEFAULT_PROJECT_ID)) {
          const dp = defaultProject()
          projects = [dp, ...projects]
          projectIds.add(dp.id)
          void db.putProject(dp).catch(() => {})
        }
        // 每部剧至少一段:库里空着的剧补一段(activeBoardId 这个硬不变量要有落点)
        for (const p of projects) {
          if (!boards.some((b) => b.projectId === p.id)) {
            boards = [...boards, { id: createId(), projectId: p.id, name: '分段 1', order: 0, createdAt: Date.now() }]
          }
        }
        const storedById = new Map(storedBoardsRaw.map((b) => [b.id, b]))
        for (const b of boards) {
          const prev = storedById.get(b.id)
          if (!prev || prev.projectId !== b.projectId) void db.putBoard(b).catch(() => {})
        }

        const activeProjectId = readActiveProjectId(projectIds, projects[0].id)
        const firstBoardId = firstBoardOf(boards, activeProjectId)!.id
        const boardIds = new Set(boards.map((b) => b.id))

        // 重启后「进行中」的卡片是否还活着,只有对账问过上游才知道 —— 主进程
        // 的任务表是内存的,重启即空,但上游任务往往还在跑(钱也已经付了)。
        // 所以水合期一律不下死活判定,原样读回来交给 reconcileInFlight:它拿
        // taskId 回主进程 adopt(),恢复轮询,结果照旧走落盘 + 写历史。
        // (曾经在这里把在飞卡片直接判成 failed,于是对账永远拿到空集、adopt()
        //  从不执行,重启接管整条链形同不存在。)
        //
        // 唯一例外是没有 taskId 的:上游从没收到过这个任务,无从对账,只能判死。
        // 旧库卡片没有 mode/webSearch/boardId 字段(渐进新增),读出时补默认值;
        // boardId 缺失/失效 → 迁入第一页(单页老数据自动迁移,不丢卡)。
        const normalized = stored.map((raw) => {
          const boardId = raw.boardId && boardIds.has(raw.boardId) ? raw.boardId : firstBoardId
          const mode = normalizeMode(raw.mode)
          // 编辑视频锁死智能时长。这道锁是后加的,库里躺着的老卡可能是「编辑视频 +
          // 25 秒」那种提交必被拒的组合 —— 恢复时就地纠正,别让它一直等到用户
          // 按下生成才暴露。
          const card = {
            ...raw,
            boardId,
            mode,
            duration: lockDurationForMode(mode, raw.duration),
            webSearch: raw.webSearch === true,
          }
          const next =
            isActiveStatus(card.status) && !card.taskId
              ? { ...card, status: 'failed' as const, error: card.error ?? '应用重启前任务未提交成功,请重新生成' }
              : card
          if (
            next.boardId !== raw.boardId
            || next.status !== raw.status
            || next.duration !== raw.duration
          ) {
            void db.put(next).catch(() => {})
          }
          return next
        })

        // 当前段:localStorage 记忆,且必须属于当前剧;失效则回当前剧第一段
        let activeBoardId = firstBoardId
        try {
          const saved = globalThis.localStorage?.getItem(ACTIVE_BOARD_KEY)
          if (saved && boards.some((b) => b.id === saved && b.projectId === activeProjectId)) activeBoardId = saved
        } catch {
          // localStorage 不可用则回第一段
        }

        set((state) => {
          // hydrate 与首个 addCards 竞态时,保留内存中已有的新卡(排在恢复卡之后);
          // 其 boardId 若指向被替换掉的临时默认页,归并到当前剧第一段。
          const extras = state.cards
            .filter((c) => !normalized.some((n) => n.id === c.id))
            .map((c) => (c.boardId && boardIds.has(c.boardId) ? c : { ...c, boardId: firstBoardId }))
          let cards = [...normalized, ...extras]
          for (const b of boards) cards = reorderBoard(cards, b.id)
          return {
            cards,
            boards,
            projects,
            // 水合期间用户已经删过东西的话,内存里的条目在前、库里读到的在后(同 id 以内存为准)
            trash: [
              ...state.trash,
              ...part.trash.filter((e) => !state.trash.some((t) => t.id === e.id)),
            ],
            activeProjectId,
            activeBoardId,
            viewByProject: {
              ...state.viewByProject,
              [activeProjectId]: state.viewByProject[activeProjectId] ?? { mode: 'board', boardId: activeBoardId },
            },
            hydrated: true,
          }
        })
        writeActiveProject(activeProjectId)
        // 读回来的预传地址验一遍本地指纹:通过的打勾继续用,不通过的丢掉回落本地路径。
        // 不等它 —— 水合要尽快返回;验完才打勾,期间素材照常显示、照常可提交(提交前
        // 还会再验一次)。
        void reconcilePersistedUploads().catch((e) => {
          console.warn('[VideoWorkbench] 预传地址体检失败(忽略,提交前会再验):', e)
        })
        scheduleIdle(() => {
          const n = sweepInlineMaterials(get().cards)
          if (n > 0) console.info(`[VideoWorkbench] 补转存 ${n} 个内联图片素材`)
        })
      } catch (e) {
        console.warn('[VideoWorkbench] 历史卡片恢复失败(忽略):', e)
        set({ hydrated: true })
      }
    })()
    await hydrationPromise
  },

  addBoard: (name) => {
    const { boards, activeProjectId } = get()
    const own = boards.filter((b) => b.projectId === activeProjectId)
    const trimmed = name?.trim()
    const board: VideoWorkbenchBoard = {
      id: createId(),
      projectId: activeProjectId,
      name: trimmed || nextSegmentName(own),
      order: own.length,
      createdAt: Date.now(),
    }
    set((state) => ({
      boards: [...state.boards, board],
      activeBoardId: board.id,
      viewByProject: { ...state.viewByProject, [activeProjectId]: { mode: 'board', boardId: board.id } },
      selectedCardIds: [],
      selectionAnchorId: undefined,
      revision: state.revision + 1,
      structureRevision: state.structureRevision + 1,
    }))
    writeActiveBoard(board.id)
    void getWorkbenchDb().putBoard(board).catch((e) => {
      console.warn('[VideoWorkbench] 分段持久化失败(忽略):', e)
    })
    return board.id
  },

  switchBoard: (id) => {
    const board = get().boards.find((b) => b.id === id)
    if (!board) return
    // 选中是当前段的语境,切段必须清 —— 否则 ⚡ 会去生成另一段上看不见的卡。
    // 段属于别的剧时连剧一起切:切段永远是「进入那一段」,不该留下剧/段不一致。
    set((state) => ({
      activeBoardId: id,
      activeProjectId: board.projectId,
      viewByProject: { ...state.viewByProject, [board.projectId]: { mode: 'board', boardId: id } },
      selectedCardIds: [],
      selectionAnchorId: undefined,
    }))
    writeActiveBoard(id)
    writeActiveProject(board.projectId)
  },

  renameBoard: (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return false
    const exists = get().boards.some((b) => b.id === id)
    if (!exists) return false
    // 名字没变就是无操作:不 bump revision,也不重写库 —— 输入框失焦提交同名
    // 很常见,白让 agent 手里的 IR 令牌失效不值。
    let renamed: VideoWorkbenchBoard | null = null
    set((state) => {
      const boards = state.boards.map((b) => {
        if (b.id !== id || b.name === trimmed) return b
        renamed = { ...b, name: trimmed }
        return renamed
      })
      return renamed
        ? { boards, revision: state.revision + 1, structureRevision: state.structureRevision + 1 }
        : {}
    })
    if (!renamed) return true
    void getWorkbenchDb().putBoard(renamed).catch(() => {})
    return true
  },

  resaveCard: async (id) => {
    const card = get().cards.find((c) => c.id === id)
    // taskId 才是持久句柄:主进程会拿它重查出一条新签发的地址（预签名地址 24 小时
    // 就过期，重查不受此限）。所以只要有任务号就值得一试，卡片上那条旧地址只是兜底。
    // 纯音频没有任务号，卡片上的 https / data URL 就是还能再下一次的那份。
    const audioSaveUrl = card && !card.videoUrl && card.resultAudioUrl
      && (/^https?:\/\//i.test(card.resultAudioUrl) || card.resultAudioUrl.startsWith('data:audio/'))
      ? card.resultAudioUrl
      : undefined
    if (!card || (!card.taskId && !card.videoUrl && !audioSaveUrl)) {
      return { ok: false, error: '这张卡既没有任务号也没有视频地址，只能重新生成' }
    }
    const api = (window as unknown as {
      electronAPI?: { videoWorkbench?: { repersist?: (p: unknown) => Promise<{
        ok: boolean; localPath?: string; remoteUrl?: string; error?: string
      }> } }
    }).electronAPI?.videoWorkbench?.repersist
    if (!api) return { ok: false, error: '当前环境不支持重新保存' }

    set((s) => ({ cards: s.cards.map((c) => (c.id === id ? { ...c, persistence: 'running' } : c)) }))
    type Resaved = { ok: boolean; localPath?: string; remoteUrl?: string; error?: string }
    const r: Resaved = await api({
      model: card.model,
      ...(card.videoUrl ? { videoUrl: card.videoUrl } : {}),
      ...(!card.videoUrl && audioSaveUrl ? { audioUrl: audioSaveUrl } : {}),
      ...(card.taskId ? { taskId: card.taskId } : {}),
      // 重查地址得打回签发 taskId 的那条通道 —— 拿错通道只会回「任务不存在」,
      // 而这条路正是上游地址过期后唯一不用花钱的补救。
      ...(card.billing ? { billing: card.billing } : {}),
      // 请求过 mov 的普通任务:落盘按 mov 命名(样片 / 样片出成片不带这个字段,所以不传)。
      ...runOutputFormat(card),
    }).catch((e: unknown): Resaved => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))

    set((s) => ({
      cards: s.cards.map((c) => (c.id === id
        ? {
            ...c,
            persistence: r.ok ? 'done' as const : 'failed' as const,
            ...(r.ok && r.localPath ? { localPath: r.localPath } : {}),
            ...(r.ok && r.remoteUrl ? { remoteUrl: r.remoteUrl } : {}),
            ...(r.ok && r.remoteUrl && !c.videoUrl ? { resultAudioUrl: r.remoteUrl } : {}),
            updatedAt: Date.now(),
          }
        : c)),
    }))
    // 立刻落库而不是等防抖:重新保存成功后的 localPath 是这张卡唯一的持久副本，
    // 用户此刻关掉应用就白救了。
    const saved = get().cards.find((c) => c.id === id)
    if (saved) persistNow(saved)
    return r
  },

  setBoardSummary: (id, summary) => {
    // 工具层用 zod 硬拒超长(报错比截断诚实),但这条路也被渲染端直调 —— UI 那边
    // 已有 maxLength,这里只是最后一道兜底,不该因为多了几个字就整个失败。
    const trimmed = summary.trim().slice(0, WORKBENCH_BOARD_SUMMARY_MAX)
    if (!get().boards.some((b) => b.id === id)) return false
    let updated: VideoWorkbenchBoard | null = null
    set((state) => {
      const boards = state.boards.map((b) => {
        if (b.id !== id || (b.summary ?? '') === trimmed) return b
        // 空串 = 清除摘要，不留一个空字段占位。
        updated = trimmed ? { ...b, summary: trimmed } : (({ summary: _drop, ...rest }) => rest)(b)
        return updated
      })
      // **两个令牌都不动。** 摘要是给人和 agent 看的路标，不是编排意图：
      // 它不改卡片、不改页的集合与顺序，让它 bump structureRevision 等于
      // 「agent 写了一句备注，自己手里的整份 IR 就作废了」。撤销栈同理不该记它。
      return updated ? { boards } : {}
    })
    if (!updated) return true
    void getWorkbenchDb().putBoard(updated).catch(() => {})
    return true
  },

  removeBoard: (id) => {
    const state = get()
    const target = state.boards.find((b) => b.id === id)
    if (!target) return false
    // 每部剧至少一段:本剧仅剩一段时拒绝(别的剧的段数不作数)
    const own = state.boards.filter((b) => b.projectId === target.projectId)
    if (own.length <= 1) return false
    const removedCards = state.cards.filter((c) => c.boardId === id)
    // 只压实同剧内的 order,别的剧原样
    const ownRest = own.filter((b) => b.id !== id).sort((a, b) => a.order - b.order)
    const compacted = new Map(ownRest.map((b, i) => [b.id, b.order === i ? b : { ...b, order: i }]))
    const boards = state.boards.filter((b) => b.id !== id).map((b) => compacted.get(b.id) ?? b)
    const removedActive = state.activeBoardId === id
    const activeBoardId = removedActive ? ownRest[0].id : state.activeBoardId
    set({
      boards,
      activeBoardId,
      // 删的是当前段 → 回这部剧的总览,别把用户扔进一个他没选的段
      ...(removedActive
        ? { viewByProject: { ...state.viewByProject, [target.projectId]: { mode: 'overview' } } }
        : {}),
      cards: state.cards.filter((c) => c.boardId !== id),
      selectedCardIds: [],
      selectionAnchorId: undefined,
      revision: state.revision + 1,
      structureRevision: state.structureRevision + 1,
    })
    writeActiveBoard(activeBoardId)
    const db = getWorkbenchDb()
    void db.removeBoard(id).catch(() => {})
    for (const b of compacted.values()) void db.putBoard(b).catch(() => {})
    for (const card of removedCards) {
      cancelPendingPersist(card.id)
      void db.remove(card.id).catch(() => {})
    }
    return true
  },

  addCards: (inputs, anchor, opts) => {
    const created: VideoWorkbenchCard[] = []
    let targetBoardId: string | undefined
    let missingAnchor: string | null = null

    // 显式指定的页必须存在 —— 静默退回屏幕当前页等于把卡写进另一部剧。
    if (!anchor && opts?.boardId && !get().boards.some((b) => b.id === opts.boardId)) {
      throw new Error(`board not found: ${opts.boardId}`)
    }

    const cardById = new Map(get().cards.map((c) => [c.id, c]))
    const resolvedInputs = inputs.map((input) => ({
      ...input,
      ...(input.referenceImages !== undefined
        ? { referenceImages: input.referenceImages.map((m) => resolveMaterialEntry(m, 'referenceImages', cardById)) }
        : {}),
      ...(input.referenceVideos !== undefined
        ? { referenceVideos: input.referenceVideos.map((m) => resolveMaterialEntry(m, 'referenceVideos', cardById)) }
        : {}),
      ...(input.referenceAudios !== undefined
        ? { referenceAudios: input.referenceAudios.map((m) => resolveMaterialEntry(m, 'referenceAudios', cardById)) }
        : {}),
    }))

    set((state) => {
      if (!anchor) {
        const boardId = opts?.boardId ?? state.activeBoardId
        targetBoardId = boardId
        const base = state.cards.filter((c) => c.boardId === boardId).length
        resolvedInputs.forEach((input, i) => created.push(buildCard(input, base + i, boardId)))
        return {
          cards: [...state.cards, ...created],
          revision: state.revision + 1,
          structureRevision: state.structureRevision + 1,
        }
      }

      const anchorId = anchor.afterCardId ?? anchor.beforeCardId
      const at = state.cards.findIndex((c) => c.id === anchorId)
      if (at < 0) {
        missingAnchor = anchorId
        return {}
      }
      const anchorCard = state.cards[at]
      targetBoardId = anchorCard.boardId
      // order 交给紧随其后的 reorderBoard 压实,这里的 0 只是占位。
      resolvedInputs.forEach((input) => created.push(buildCard(input, 0, anchorCard.boardId)))
      const next = [...state.cards]
      next.splice(anchor.afterCardId ? at + 1 : at, 0, ...created)
      return {
        cards: reorderBoard(next, anchorCard.boardId),
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })

    if (missingAnchor !== null) throw new Error(`anchor card not found: ${missingAnchor}`)

    const createdIds = new Set(created.map((c) => c.id))
    // reorderBoard 会替换卡片对象(order 被压实),所以必须从 store 取压实后的版本再落库,
    // 否则插入路径会把占位 order 0 写进 IndexedDB,重载后顺序就错了。
    const fresh = get().cards.filter((c) => createdIds.has(c.id))
    for (const card of fresh) persistNow(card)
    // agent 经 MCP 加卡时素材是随卡一起来的,不走 addMaterials —— 转存与预传都要在
    // 这里接。界面上的「＋ 添加卡片」一律传 [{}],不带素材,所以这里只会为 agent 的
    // 卡片干活。
    for (const card of fresh) startTransfersForCard(card)
    for (const card of fresh) startPreuploadsForCard(card)
    if (anchor) {
      // 插入让同页兄弟卡的 order 变了,补写 —— 只这一页,别把整个工作台重写一遍。
      for (const card of get().cards) {
        if (card.boardId === targetBoardId && !createdIds.has(card.id)) schedulePersist(card)
      }
    }
    return created.map((c) => c.id)
  },

  updateCard: (id, patch) => {
    const cardById =
      patch.referenceImages !== undefined ||
      patch.referenceVideos !== undefined ||
      patch.referenceAudios !== undefined
        ? new Map(get().cards.map((c) => [c.id, c]))
        : null
    const resolvedImages =
      patch.referenceImages !== undefined && cardById
        ? patch.referenceImages.map((m) => toMaterial(resolveMaterialEntry(m, 'referenceImages', cardById)))
        : undefined
    const resolvedVideos =
      patch.referenceVideos !== undefined && cardById
        ? patch.referenceVideos.map((m) => toMaterial(resolveMaterialEntry(m, 'referenceVideos', cardById)))
        : undefined
    const resolvedAudios =
      patch.referenceAudios !== undefined && cardById
        ? patch.referenceAudios.map((m) => toMaterial(resolveMaterialEntry(m, 'referenceAudios', cardById)))
        : undefined

    let updated: VideoWorkbenchCard | null = null
    set((state) => {
      const cards = state.cards.map((card) => {
        if (card.id !== id) return card
        // 进行中的任务参数已定格提交,不允许改(与音频页任务快照语义一致)
        if (card.status === 'preparing' || card.status === 'queued' || card.status === 'running') return card
        // 这一轮改完之后的模型。所有「按模型收敛」的字段都得用它而不是 card.model,
        // 否则同一个 patch 里「升到 2.5 + 给 30 张图 / 给 30 秒」会被旧模型的
        // 9 张 / 15 秒当场切掉,用户看到的是设置静默失效。
        const nextModel = patch.model ?? card.model
        updated = {
          ...card,
          ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.resolution !== undefined ? { resolution: patch.resolution } : {}),
          ...(patch.ratio !== undefined ? { ratio: patch.ratio } : {}),
          ...(patch.duration !== undefined ? { duration: normalizeDuration(patch.duration, nextModel) } : {}),
          ...(patch.generateAudio !== undefined ? { generateAudio: patch.generateAudio } : {}),
          ...(patch.mode !== undefined ? { mode: normalizeMode(patch.mode) } : {}),
          // seed: null=清除(恢复随机);undefined=不动
          ...(patch.seed === null
            ? { seed: undefined }
            : patch.seed !== undefined
              ? { seed: normalizeSeed(patch.seed) }
              : {}),
          ...(patch.webSearch !== undefined ? { webSearch: patch.webSearch === true } : {}),
          // 与 seed 的清除同一写法:关掉 = 键上是 undefined。
          ...(patch.draft !== undefined ? { draft: patch.draft === true ? true : undefined } : {}),
          // 输出封装:只有 mov 是有意义的值;mp4 / null = 清除(缺省就是 mp4)。
          ...(patch.outputFormat !== undefined
            ? { outputFormat: patch.outputFormat === 'mov' ? ('mov' as const) : undefined }
            : {}),
          // 分镜:给了就按宽松解析写入(认不出 / off / null = 清除),没给不动。是否留下 /
          // 要不要对齐总时长在下面统一收敛。
          ...(patch.multiShot !== undefined
            ? { multiShot: coerceKlingMultiShot(patch.multiShot) ?? undefined }
            : {}),
          // 按**这次改完之后**的模型截断:同一个 patch 里可能既换模型又换素材,
          // 用 card.model(旧值)会把升到 2.5 后本该收下的图当场切掉。
          ...(resolvedImages !== undefined
            ? { referenceImages: clampMaterials(resolvedImages, 'referenceImages', nextModel) }
            : {}),
          ...(resolvedVideos !== undefined
            ? { referenceVideos: clampMaterials(resolvedVideos, 'referenceVideos', nextModel) }
            : {}),
          ...(resolvedAudios !== undefined
            ? { referenceAudios: clampMaterials(resolvedAudios, 'referenceAudios', nextModel) }
            : {}),
          ...(patch.seedAudioLanguage !== undefined
            ? {
                seedAudioLanguage:
                  patch.seedAudioLanguage === 'zh' || patch.seedAudioLanguage === ''
                    ? undefined
                    : patch.seedAudioLanguage,
              }
            : {}),
          ...(patch.seedAudioClarity !== undefined
            ? { seedAudioClarity: patch.seedAudioClarity === true ? true : undefined }
            : {}),
          updatedAt: Date.now(),
          // 规格版本 +1:agent 手里那份带旧 rev 的 IR 后续就写不进这张卡了。
          // 只影响这一张 —— structureRevision 不动,别的卡照样可写。
          rev: (card.rev ?? 0) + 1,
        }
        // 换了模型:把新模型一定会拒的模式 / 智能时长就地收敛(见 conformToModel)。
        // 同一个 patch 里显式给了的字段不动 —— 那是用户 / agent 的明确意图,错了由 canStart 说明。
        if (patch.model !== undefined && patch.model !== card.model) {
          const fit = conformToModel(updated)
          const legal = resolutionsFor(nextModel, undefined)
          const caps = capabilitiesFor(nextModel)
          updated = {
            ...updated,
            ...(patch.mode === undefined ? { mode: fit.mode } : {}),
            ...(patch.duration === undefined ? { duration: fit.duration } : {}),
            ...(patch.ratio === undefined && !caps.ratios.includes(updated.ratio)
              ? { ratio: caps.defaultRatio as VideoWorkbenchCard['ratio'] }
              : {}),
            // 换模型没另写分辨率、而旧档对新模型非法（可灵 4.5 没有 720p）时落到缺省档。
            // 同一个 patch 里显式给了分辨率的，仍原样留下，由 canStart 说明。
            ...(patch.resolution === undefined && !legal.includes(updated.resolution)
              ? { resolution: defaultResolutionFor(nextModel) }
              : {}),
          }
        }
        // 编辑视频锁死智能时长(见 lockDurationForMode)。收敛点放在合并之后、而不是
        // 塞进上面那个 `patch.duration` 分支:切模式时改的是 mode,固定秒数原封不动
        // 留在卡上,只看 duration 分支就漏了这条最常见的路径。
        //
        // 无条件跑:对合法卡片是恒等变换,只有历史遗留的非法组合会被就地纠正 ——
        // 那种卡在提交前是看不出问题的,越早纠正越好。
        updated = { ...updated, duration: lockDurationForMode(updated.mode, updated.duration) }
        // 分镜跟着模型 / 总时长走。只在这一笔动了模型或总时长、且没显式给分镜时才对齐 ——
        // 提示词逐字符 updateCard 不能碰它(用户正在手填镜头时长,合计暂时对不上是正常的);
        // 显式给了分镜(用户 / agent 的明确意图)则原样,错了由 canStart 说明。
        // 不收分镜的模型一律丢掉(切到 Seedance / 万相时)。
        updated = withMultiShot(
          updated,
          patch.multiShot === undefined && (patch.model !== undefined || patch.duration !== undefined)
            ? conformMultiShot(updated.model, updated.duration, updated.multiShot)
            : capabilitiesFor(updated.model).multiShot
              ? updated.multiShot
              : undefined,
        )
        // 模式或模型切换后按新上限截断超限素材(soraui 是清空,这里保守只截断)。
        // 模型也要管:2.5 收 30 张图,降回 2.0 只收 9 张——不截断的话卡片看着正常,
        // 一提交就被 validateSeedanceRequest 拒,用户还得自己去数哪几张多余。
        if (patch.mode !== undefined || patch.model !== undefined) {
          const m = updated.model
          updated = {
            ...updated,
            referenceImages: updated.referenceImages.slice(0, modeLimit(updated.mode, 'image', m)),
            referenceVideos: updated.referenceVideos.slice(0, modeLimit(updated.mode, 'video', m)),
            referenceAudios: updated.referenceAudios.slice(0, modeLimit(updated.mode, 'audio', m)),
          }
        }
        // 值没变就是无操作:不 bump rev、不 bump revision、不落库。
        //
        // updateCard 被输入框**逐字符**调用,也被失焦 / 重渲染用同一份值重复调用。
        // 无条件 bump 的代价全落在 agent 身上:它手里那份 IR 的 rev 会因为一次
        // 「什么都没改」的调用而作废,下次回写整张卡被跳过。改页名早就是这么处理的
        // (「名字没变就是无操作……白让 agent 手里的 IR 令牌失效不值」),这里对齐同一条口径。
        //
        // 注意这**不能**缓解「用户真的在打字」那种过期 —— 冲突看的是 rev 变没变,
        // 不是变了几次;打一个字和打十个字对 agent 一样致命。那个要靠三方合并
        // (导出时留基线、写入时按字段判断谁碰了什么)才治得了,不在这一笔里。
        if (specEquals(card, updated)) {
          updated = null
          return card
        }
        return updated
      })
      return updated ? { cards, revision: state.revision + 1 } : {}
    })
    // agent 换素材走这条路(patch.referenceImages),同样要转存。转存自己会跳过
    // 已是持久地址的项,所以按整份新素材扫一遍即可,不必比对差异。
    if (updated && patch.referenceImages !== undefined) startTransfersForCard(updated)
    // 预传同理,但**必须逐类判断 patch 里有没有给这一类** —— updateCard 是提示词
    // 输入框逐字符调的,无条件发起等于每敲一个字就把整卡素材重传一遍。
    //
    // 扫的是 `updated.*` 而不是 `patch.*`:clampMaterials 与切模式后的截断都在
    // 落state 时发生,传 patch 会给已经被截掉的素材白发一次上传。
    //
    // 这里不怕重复上传浪费:updateCard 是整份**替换**素材数组,patch 里给字符串的
    // 项经过 toMaterial 重建,旧的 uploadedUrl 本来就已经没了,不重传就只能等提交时
    // 再传;patch 里给整条素材对象、且带着缓存地址的,`startPreuploadsFor` 会直接跳过。
    //
    // 从 state 重新取而不是读 `updated`:后者在 `set` 回调里赋值,TS 的控制流分析
    // 看不见,在这里已被收窄成 `never`(同文件其余地方只把它整个当参数传出去,所以
    // 没暴露)。顺带这也确实是落 state 之后的那一份。同款写法见 addCards。
    const changed = get().cards.find((c) => c.id === id)
    if (changed) {
      if (patch.referenceImages !== undefined) {
        startPreuploadsFor(changed.id, 'referenceImages', changed.referenceImages)
      }
      if (patch.referenceVideos !== undefined) {
        startPreuploadsFor(changed.id, 'referenceVideos', changed.referenceVideos)
      }
      if (patch.referenceAudios !== undefined) {
        startPreuploadsFor(changed.id, 'referenceAudios', changed.referenceAudios)
      }
    }
    if (updated) schedulePersist(updated)
    return updated !== null
  },

  removeCard: (id) => {
    let boardId: string | undefined
    let found = false
    set((state) => {
      const removed = state.cards.find((c) => c.id === id)
      if (!removed) return {}
      found = true
      boardId = removed.boardId
      return {
        cards: reorderBoard(state.cards.filter((c) => c.id !== id), removed.boardId),
        selectedCardIds: state.selectedCardIds.filter((x) => x !== id),
        selectionAnchorId: state.selectionAnchorId === id ? undefined : state.selectionAnchorId,
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })
    if (!found) return
    const timer = persistTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      persistTimers.delete(id)
    }
    void getWorkbenchDb().remove(id).catch(() => {})
    // 兄弟卡 order 变了,补写 —— 只是这一页的兄弟,别把整个工作台重写一遍。
    for (const card of get().cards) {
      if (card.boardId === boardId) schedulePersist(card)
    }
  },

  moveCardToBoard: (cardId, boardId) => {
    const { cards, boards } = get()
    const card = cards.find((c) => c.id === cardId)
    if (!card || !boards.some((b) => b.id === boardId) || card.boardId === boardId) return false
    // 生成中不挪段:任务回流按 clientId 对齐卡片,不看 boardId,挪了也不丢进度 ——
    // 但用户会在另一段看到一张突然出现的进行中卡,与「生成不被导航打断」的直觉相悖。
    if (isActiveStatus(card.status)) return false
    const from = card.boardId
    const targetCount = cards.filter((c) => c.boardId === boardId).length
    set((state) => {
      let next = state.cards.map((c) =>
        c.id === cardId ? { ...c, boardId, order: targetCount, updatedAt: Date.now() } : c,
      )
      if (from) next = reorderBoard(next, from)
      return {
        cards: next,
        selectedCardIds: [],
        selectionAnchorId: undefined,
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })
    const db = getWorkbenchDb()
    for (const c of get().cards) {
      if (c.id === cardId || c.boardId === from) void db.put(c).catch(() => {})
    }
    return true
  },

  moveCard: (id, toIndex) => {
    // toIndex 为卡片所属页内的目标下标;只重排该页,其他页原样。
    let boardId: string | undefined
    set((state) => {
      const moved = state.cards.find((c) => c.id === id)
      if (!moved) return {}
      const positions: number[] = []
      const boardCards: VideoWorkbenchCard[] = []
      state.cards.forEach((c, idx) => {
        if (c.boardId === moved.boardId) {
          positions.push(idx)
          boardCards.push(c)
        }
      })
      const from = boardCards.findIndex((c) => c.id === id)
      const clamped = Math.max(0, Math.min(boardCards.length - 1, toIndex))
      if (from === clamped) return {}
      boardId = moved.boardId
      const reordered = [...boardCards]
      const [item] = reordered.splice(from, 1)
      reordered.splice(clamped, 0, item)
      const next = [...state.cards]
      positions.forEach((pos, i) => {
        next[pos] = reordered[i]
      })
      return {
        cards: reorderBoard(next, moved.boardId),
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })
    // 只补写这一页 —— 别的页 order 没动。
    for (const card of get().cards) {
      if (card.boardId === boardId) schedulePersist(card)
    }
  },

  setCardSummary: (id, summary) => {
    let updated: VideoWorkbenchCard | null = null
    set((state) => {
      const cards = state.cards.map((card) => {
        if (card.id !== id) return card
        const trimmed = summary.trim()
        updated = trimmed
          ? { ...card, summary: trimmed, summaryFor: promptFingerprint(card.prompt ?? ''), updatedAt: Date.now() }
          // 清除要把指纹一起去掉,否则残留的 summaryFor 会让后续判定读到半个状态。
          : { ...card, summary: undefined, summaryFor: undefined, updatedAt: Date.now() }
        return updated
      })
      // 不动 rev / structureRevision:摘要是注解不是规格,见接口上的说明。
      return updated ? { cards } : {}
    })
    if (updated) schedulePersist(updated)
    return updated !== null
  },

  reorderCards: (cardIds) => {
    let ok = false
    let changedBoardId: string | undefined
    set((state) => {
      if (cardIds.length === 0) return {}
      const byId = new Map(state.cards.map((c) => [c.id, c]))
      const first = byId.get(cardIds[0])
      if (!first) return {}
      const targetBoardId = first.boardId

      // 位置(在全局 cards 数组里的下标)与该页现有顺序,一次遍历取齐。
      const positions: number[] = []
      const current: string[] = []
      state.cards.forEach((c, idx) => {
        if (c.boardId === targetBoardId) {
          positions.push(idx)
          current.push(c.id)
        }
      })

      // 必须是这一页的**全集**且无重复。任一不满足就整份不动 —— 校验与可读的
      // 错误由调用方(工具执行器)负责,这里只保证不写出半个顺序。
      const wanted = new Set(cardIds)
      if (wanted.size !== cardIds.length) return {}
      if (cardIds.length !== current.length) return {}
      if (!current.every((id) => wanted.has(id))) return {}

      ok = true
      // 顺序没变 = 无操作。白涨 structureRevision 会平白作废 agent 手里的令牌。
      if (current.every((id, i) => id === cardIds[i])) return {}

      changedBoardId = targetBoardId
      const next = [...state.cards]
      cardIds.forEach((id, i) => {
        next[positions[i]] = byId.get(id)!
      })
      return {
        cards: reorderBoard(next, targetBoardId),
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })
    if (changedBoardId) {
      for (const card of get().cards) {
        if (card.boardId === changedBoardId) schedulePersist(card)
      }
    }
    return ok
  },

  selectCard: (id, mode = 'replace') => {
    const state = get()
    if (!state.cards.some((c) => c.id === id)) return

    if (mode === 'replace') {
      set({ selectedCardIds: [id], selectionAnchorId: id })
      return
    }
    if (mode === 'toggle') {
      const has = state.selectedCardIds.includes(id)
      if (has) {
        const next = state.selectedCardIds.filter((x) => x !== id)
        set({
          selectedCardIds: next,
          // 只卸锚点卡本身才清锚点;卸别的加选卡不动锚点,否则 Shift 区间会丢 replace 那头
          selectionAnchorId:
            id === state.selectionAnchorId || next.length === 0
              ? undefined
              : state.selectionAnchorId,
        })
      } else {
        set({
          selectedCardIds: [...state.selectedCardIds, id],
          selectionAnchorId: state.selectionAnchorId ?? id,
        })
      }
      return
    }

    const anchor = state.selectionAnchorId
    if (!anchor) {
      set({ selectedCardIds: [id], selectionAnchorId: id })
      return
    }
    // 区间限定在目标卡所在页内。跨页区间没有意义:页与页在 UI 上根本不同屏。
    const target = state.cards.find((c) => c.id === id)!
    const boardCards = state.cards.filter((c) => c.boardId === target.boardId)
    const from = boardCards.findIndex((c) => c.id === anchor)
    const to = boardCards.findIndex((c) => c.id === id)
    if (from < 0) {
      set({ selectedCardIds: [id], selectionAnchorId: id })
      return
    }
    const [lo, hi] = from <= to ? [from, to] : [to, from]
    set({
      selectedCardIds: boardCards.slice(lo, hi + 1).map((c) => c.id),
      // 锚点保持不动:连续 Shift 点击要能反复从同一头拉伸区间
      selectionAnchorId: anchor,
    })
  },

  clearSelection: () => {
    if (get().selectedCardIds.length === 0 && !get().selectionAnchorId) return
    set({ selectedCardIds: [], selectionAnchorId: undefined })
  },

  removeCards: (ids) => {
    const gone = new Set(ids)
    const boardIds = new Set<string>()
    let removed: VideoWorkbenchCard[] = []
    set((state) => {
      removed = state.cards.filter((c) => gone.has(c.id))
      if (removed.length === 0) return {}
      for (const c of removed) if (c.boardId) boardIds.add(c.boardId)
      let cards = state.cards.filter((c) => !gone.has(c.id))
      for (const boardId of boardIds) cards = reorderBoard(cards, boardId)
      return {
        cards,
        selectedCardIds: state.selectedCardIds.filter((x) => !gone.has(x)),
        selectionAnchorId: gone.has(state.selectionAnchorId ?? '')
          ? undefined
          : state.selectionAnchorId,
        revision: state.revision + 1,
        structureRevision: state.structureRevision + 1,
      }
    })
    if (removed.length === 0) return
    const db = getWorkbenchDb()
    for (const card of removed) {
      const timer = persistTimers.get(card.id)
      if (timer) {
        clearTimeout(timer)
        persistTimers.delete(card.id)
      }
      void db.remove(card.id).catch(() => {})
    }
    // 兄弟卡 order 变了,补写受影响的那几页 —— 别把整个工作台重写一遍。
    for (const card of get().cards) {
      if (card.boardId && boardIds.has(card.boardId)) schedulePersist(card)
    }
  },

  addMaterials: (id, kind, materials) => {
    let updated: VideoWorkbenchCard | null = null
    set((state) => {
      const cards = state.cards.map((card) => {
        if (card.id !== id) return card
        updated = {
          ...card,
          [kind]: clampMaterials([...card[kind], ...materials], kind, card.model),
          updatedAt: Date.now(),
          rev: (card.rev ?? 0) + 1,
        }
        return updated
      })
      return updated ? { cards, revision: state.revision + 1 } : {}
    })
    if (updated) startTransfersFor(id, kind, materials)
    if (updated) startPreuploadsFor(id, kind, materials)
    if (updated) schedulePersist(updated)
  },

  moveMaterial: (id, kind, fromIndex, toIndex) => {
    let updated: VideoWorkbenchCard | null = null
    set((state) => {
      const cards = state.cards.map((card) => {
        if (card.id !== id) return card
        const list = card[kind]
        if (fromIndex < 0 || fromIndex >= list.length) return card
        const clamped = Math.max(0, Math.min(list.length - 1, toIndex))
        if (fromIndex === clamped) return card
        const next = [...list]
        const [moved] = next.splice(fromIndex, 1)
        next.splice(clamped, 0, moved)
        updated = { ...card, [kind]: next, updatedAt: Date.now(), rev: (card.rev ?? 0) + 1 }
        return updated
      })
      return updated ? { cards, revision: state.revision + 1 } : {}
    })
    if (updated) schedulePersist(updated)
  },

  removeMaterial: (id, kind, index) => {
    let updated: VideoWorkbenchCard | null = null
    set((state) => {
      const cards = state.cards.map((card) => {
        if (card.id !== id) return card
        if (index < 0 || index >= card[kind].length) return card
        updated = {
          ...card,
          [kind]: card[kind].filter((_, i) => i !== index),
          updatedAt: Date.now(),
          rev: (card.rev ?? 0) + 1,
        }
        return updated
      })
      return updated ? { cards, revision: state.revision + 1 } : {}
    })
    if (updated) schedulePersist(updated)
  },

  startCardsFromAgent: async (ids, opts) => {
    if (get().agentAutoStart) {
      // 4K 的二次确认只有用户本人能做:无论调用方在 opts 里塞了什么,这里一律抹成 false。
      const result = await get().startCards(ids, { ...opts, uhdConfirmed: false })
      const uhdHeld = result.skipped.filter((s) => s.code === UHD_CONFIRM_REQUIRED).length
      if (uhdHeld === 0) return result
      return {
        ...result,
        hint:
          `${uhdHeld} 张 4K 卡没有提交:4K 比 1080p 贵得多,必须由用户本人在视频工作台里点「生成」并确认两次,AI 不能代为确认。`
          + '卡片已经填好了 —— 请告诉用户去工作台点那几张卡的「生成」。不要反复重试,也不要改成 1080p 凑数。',
      }
    }
    // 拦下时**不碰卡片状态** —— 留一张假的 preparing 比不启动更糟:用户会等一个
    // 永远不来的结果。卡片保持原样,agent 拿着 hint 去请用户自己按。
    return {
      started: [],
      skipped: (ids ?? []).map((cardId) => ({
        cardId,
        reason: '用户关闭了「允许 AI 自动生成」',
      })),
      blocked: true,
      hint:
        '用户在视频工作台关闭了「允许 AI 自动生成」,所以这批卡片没有提交。'
        + '卡片已经填好了 —— 请告诉用户去工作台点「全部生成」,'
        + '或者让他把那个开关打开后你再重试。不要反复重试。',
    }
  },

  startCards: async (ids, startOpts) => {
    const api = getApi()?.videoWorkbench
    const result: StartResult = { started: [], skipped: [] }

    // 优先级:显式 ids > 用户选中 > 当前整页。
    //
    // 「有选中就只作用于选中」是 UI 侧的期待;MCP 走的是显式 ids 分支,不受影响 ——
    // agent 不该因为用户碰巧选了几张卡就改变行为。
    // 指定了 boardId = 调用方在屏幕之外的剧里干活:选中态是屏幕上那部剧的,不能算。
    const selected = startOpts?.boardId ? [] : get().selectedCardIds
    const scope: string[] | undefined = ids ?? (selected.length > 0 ? selected : undefined)
    const wholeBoardId = startOpts?.boardId ?? get().activeBoardId
    const pickTargets = (): VideoWorkbenchCard[] =>
      get().cards.filter((c) => (scope ? scope.includes(c.id) : c.boardId === wholeBoardId))
    let targets = pickTargets()

    // 提交前体检:素材上缓存的预传地址(重启后读回来的尤其)**用之前再确认一遍** ——
    // 本地文件没被改过、云端对象还在;不通过就丢掉缓存、回落本地路径(由主进程现传)。
    //
    // **只有真带着缓存地址的卡才会走到这个 await。** 其余(绝大多数:https / 没预传 /
    // 纯文本)不引入任何额外等待,卡片仍在本次调用的同步段里落 `preparing` —— 工作台
    // 按钮的即时反馈、以及 MCP 那边的时序都与以前一致。走到这里时卡片还是 draft,
    // 体检期间连点两次不会双提交:await 之后重新取目标、重新过 canStart 门,先到的那次
    // 把卡落成 preparing,后到的会被「任务进行中」挡下。
    const uploadCheckIds = targets
      .filter((c) => canStart(c, getEffectiveBillingSource()).ok)
      .map((c) => c.id)
    if (collectUploadEntries(targets.filter((c) => uploadCheckIds.includes(c.id))).length > 0) {
      await verifyUploadsBeforeSubmit(uploadCheckIds)
      targets = pickTargets()
    }
    if (scope) {
      for (const id of scope) {
        if (!targets.some((c) => c.id === id)) result.skipped.push({ cardId: id, reason: '卡片不存在' })
      }
    }

    const submissions: Array<Promise<void>> = []
    let skippedSucceeded = 0
    for (const card of targets) {
      // 整页启动(没点名、没选中)才跳:点名 / 选中就是「我要这几张」,照常重跑。
      if (startOpts?.skipUpToDate && !scope && isResultUpToDate(card)) {
        skippedSucceeded += 1
        continue
      }
      // 带上计费来源:2.5 的 1080p / 4K 只在平台余额下开放,选了又切回自填 Key 要在这里说清楚,
      // 别等素材中转完才被主进程拒。
      const gate = canStart(card, getEffectiveBillingSource())
      if (!gate.ok) {
        // 整页全量启动时 draft 空卡静默跳过;显式指名(id / 选中)才报原因
        if (scope || gate.reason !== '提示词为空') {
          result.skipped.push({ cardId: card.id, reason: gate.reason! })
        }
        continue
      }

      if (card.model === 'seed-audio-1.5') {
        const startedAt = Date.now()
        const cardId = card.id
        let submitted: VideoWorkbenchCard | null = null
        set((state) => ({
          cards: state.cards.map((c) => {
            if (c.id !== cardId) return c
            submitted = {
              ...c,
              status: 'running',
              startedAt,
              error: undefined,
              videoUrl: undefined,
              localPath: undefined,
              remoteUrl: undefined,
              resultAudioUrl: undefined,
              persistence: undefined,
              historyRecorded: undefined,
              taskId: undefined,
              updatedAt: startedAt,
            }
            return submitted
          }),
        }))
        if (submitted) persistNow(submitted)
        result.started.push(cardId)
        submissions.push((async () => {
          const live = get().cards.find((c) => c.id === cardId) ?? card
          const audioResult = await requestSeedAudio15(live)
          const latest = get().cards.find((c) => c.id === cardId)
          if (!latest || latest.startedAt !== startedAt || !isActiveStatus(latest.status)) return
          if (audioResult.cancelled) {
            writeCancelled(set, cardId, {
              error: '已停止等待。请求可能已经在上游计费，停止等待不会退款。',
            })
            return
          }
          if (!audioResult.success || (!audioResult.videoUrl && !audioResult.audioUrl && !audioResult.audioBase64)) {
            writeFailed(set, cardId, audioResult.error || '音频生成失败')
            return
          }
          const audioPlayback = audioResult.audioUrl
            || (audioResult.audioBase64 ? `data:audio/mpeg;base64,${audioResult.audioBase64}` : undefined)
          let done: VideoWorkbenchCard | null = null
          set((state) => ({
            cards: state.cards.map((c) => {
              if (c.id !== cardId || c.startedAt !== startedAt || !isActiveStatus(c.status)) return c
              const merged: VideoWorkbenchCard = {
                ...c,
                status: 'succeeded',
                error: undefined,
                ...(audioResult.videoUrl
                  ? { videoUrl: audioResult.videoUrl }
                  : { resultAudioUrl: audioPlayback }),
                persistence: 'running' as const,
                updatedAt: Date.now(),
              }
              done = { ...merged, historyRecorded: true, versions: archiveVersion(merged) }
              return done
            }),
          }))
          if (!done) return
          persistNow(done)
          void recordCardHistory(done)
          const repersist = (window as unknown as {
            electronAPI?: { videoWorkbench?: { repersist?: (p: unknown) => Promise<{
              ok: boolean; localPath?: string; remoteUrl?: string; error?: string
            }> } }
          }).electronAPI?.videoWorkbench?.repersist
          if (!repersist) {
            set((state) => ({
              cards: state.cards.map((c) => (
                c.id === cardId && c.startedAt === startedAt
                  ? { ...c, persistence: 'failed' as const, updatedAt: Date.now() }
                  : c
              )),
            }))
            return
          }
          const saved = await repersist(audioResult.videoUrl
            ? { model: 'seed-audio-1.5', videoUrl: audioResult.videoUrl }
            : {
                model: 'seed-audio-1.5',
                ...(audioResult.audioUrl ? { audioUrl: audioResult.audioUrl } : {}),
                ...(!audioResult.audioUrl && audioResult.audioBase64
                  ? { audioBase64: audioResult.audioBase64 }
                  : {}),
              })
          const durableAudio = !audioResult.videoUrl && saved.ok && saved.remoteUrl
            ? saved.remoteUrl
            : undefined
          let upgraded: VideoWorkbenchCard | null = null
          set((state) => ({
            cards: state.cards.map((c) => {
              if (c.id !== cardId || c.startedAt !== startedAt || c.status !== 'succeeded') return c
              const kept: VideoWorkbenchCard = {
                ...c,
                ...(saved.ok && saved.localPath ? { localPath: saved.localPath } : {}),
                ...(saved.ok && saved.remoteUrl ? { remoteUrl: saved.remoteUrl } : {}),
                ...(durableAudio ? { resultAudioUrl: durableAudio } : {}),
              }
              upgraded = {
                ...kept,
                persistence: saved.ok ? 'done' : 'failed',
                versions: upgradeLatestVersion(kept),
                updatedAt: Date.now(),
              }
              return upgraded
            }),
          }))
          if (upgraded) {
            persistNow(upgraded)
            if (saved.ok) void upgradeCardHistoryUrl(upgraded)
          }
        })().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : '音频生成失败'
          writeFailed(set, cardId, message)
        }))
        continue
      }

      if (!api?.submit) {
        result.skipped.push({ cardId: card.id, reason: '视频服务未就绪(preload 桥缺失)' })
        continue
      }

      // 4K 闸:这一轮真正发出去的是 4k,就必须有用户在弹窗里走完两步的标记。
      // 放在 canStart 之后(别的原因优先报)、任何状态改动之前 —— 被拦的卡原样不动,
      // 不留一张假的 preparing;样片固定 480p,不算 4K。
      const sendsDraft = effectiveDraft(card) && getEffectiveBillingSource() === 'platform'
      if (!startOpts?.uhdConfirmed && (sendsDraft ? submitResolution(card) : card.resolution) === '4k') {
        result.skipped.push({ cardId: card.id, reason: UHD_CONFIRM_REASON, code: UHD_CONFIRM_REQUIRED })
        continue
      }

      const clientId = `wb-${card.id}-${Date.now()}`
      // 🚨 提交那一刻现读,而且**必须由这里给出** —— 主进程刻意不猜。
      //
      // 它手上那份 activePool 只是本 store 的镜像:`setBillingSource('own-key')`
      // 先落本地状态、再尽力调 `clearBillingPool()`,那一步失败时被吞掉。于是
      // 存在一个窗口 —— 渲染层已经是自填 Key,主进程仍握着 activePool。此刻让
      // 主进程猜,猜出来的是平台余额,用户在不知情的情况下花掉组织的钱。
      // 完整论证见 seedanceGateway/credentials.ts 的「已知缺口」。
      //
      // 取**有效值**:选中设置页「自定义网关」时一律是自填 Key —— 平台钱包只在官方网关上有效,
      // 不能花到用户自己的地址上(主进程那边另有一道同样的兜底,见 `video-workbench:submit`)。
      const billing = getEffectiveBillingSource()
      let submitted: VideoWorkbenchCard | null = null
      set((state) => ({
        cards: state.cards.map((c) => {
          if (c.id !== card.id) return c
          // 重启必须把上一轮的产物清干净:残留 localPath 会让播放器继续显示
          // 旧视频;残留 historyRecorded 会把第二轮及以后的结果永久挡在
          // 历史页之外(applyTaskUpdate 的写历史门是 !card.historyRecorded)。
          submitted = {
            ...c,
            status: 'preparing',
            clientId,
            // 每轮刷新:上一轮可能是平台余额、这一轮是自填 Key,而对账与
            // 「重新保存」都靠它决定去问谁。
            billing,
            // 这一轮出不出样片,由提交那一刻的开关 + 模型 + 计费定下(见 seedanceDraft)。
            draftRun: effectiveDraft(c) && seedanceDraftBillingAllowed(c.model, billing) ? true : undefined,
            fromDraftTaskId: undefined,
            draftFinalResolution: undefined,
            taskId: undefined,
            upstreamTaskId: undefined,
            providerTaskId: undefined,
            submittedReferences: undefined,
            videoUrl: undefined,
            error: undefined,
            persistence: undefined,
            localPath: undefined,
            remoteUrl: undefined,
            actualSeed: undefined,
            completionTokens: undefined,
            billedSeconds: undefined,
            historyRecorded: undefined,
            cancelRequested: undefined,
            // 秒表起点。不能用 updatedAt —— 每条进度广播都会 bump 它，秒表会归零。
            startedAt: Date.now(),
            updatedAt: Date.now(),
          }
          return submitted
        }),
      }))
      if (submitted) persistNow(submitted)
      result.started.push(card.id)

      const draft = effectiveDraft(card) && seedanceDraftBillingAllowed(card.model, billing)
      const payload: VideoWorkbenchSubmitPayload = {
        clientId,
        prompt: card.prompt.trim(),
        model: card.model,
        resolution: draft ? submitResolution(card) : card.resolution,
        ...(draft ? { draft: true } : {}),
        // 输出封装:样片不带;只有能力表声明了 mov 的模型才发,别的模型保留卡片值但不发。
        ...(!draft && card.outputFormat === 'mov' && capabilitiesFor(card.model).outputFormats?.includes('mov')
          ? { outputFormat: 'mov' as const }
          : {}),
        ratio: card.ratio,
        duration: card.duration,
        generateAudio: card.generateAudio,
        ...(card.seed !== undefined ? { seed: card.seed } : {}),
        ...(card.webSearch ? { webSearch: true } : {}),
        ...(taskModeForCard(card) ? { taskMode: taskModeForCard(card) } : {}),
        // 原始模式。Seedance 用不上(已被 buildModeMedia 摊平),万相的组包要按它
        // 选分支并核对能力表 —— 反推会把「编辑视频」悄悄变成普通生成。
        mode: card.mode,
        ...(card.documentOrLink ? { documentOrLink: card.documentOrLink } : {}),
        ...(card.multiShot ? { multiShot: card.multiShot } : {}),
        // 总闸随每次提交带过去 —— 关着时主进程不把这批参考图登记进人像库。
        autoImportPortrait: get().autoImportPortrait,
        billing,
        ...buildModeMedia(card),
      }

      submissions.push(trackSubmission(set, api, card.id, clientId, api.submit(payload)))
    }

    // 刻意不 await submissions —— 这个 await 曾让 agent 整个 turn 卡死。
    // startCards 是 video_workbench_start 的渲染端实现,而 MCP 工具调用在飞的
    // 时候模型不推理、用户排队的 turn/steer 也进不来(上限是 ToolRouter 的
    // RENDERER_TOOL_TIMEOUT_MS = 2_000_000ms ≈ 33 分钟)。每条 submit 在主进程
    // 里要跑 buildContent(读本地文件/下载 URL/转 base64)→ 人像库 COS 导入 →
    // 逐个 asset 的存在性校验(每个一次上游 HTTP)→ createTask,批量十几张卡
    // 时轻易堆到几分钟,用户视角就是「启动后卡住,没法说话」。
    //
    // 去掉是安全的:result 在提交前就已经完整(started/skipped 都是同步 push
    // 的),这个 await 对返回值零贡献;每条 submission 自带 .then/.catch 回写
    // 卡片状态,不会有悬空 rejection;卡片在提交前已同步落 'preparing' 并持久化,
    // 之后的进度由 seedance:task-update 广播流回 applyTaskUpdate —— 工作台页面
    // 本身就是交付通道,跟 agent 等不等完全无关。
    void Promise.all(submissions)
    if (skippedSucceeded > 0) result.skippedSucceeded = skippedSucceeded
    return result
  },

  finalizeDrafts: async (ids, resolution, finalizeOpts) => {
    // 入口收窄到值域(720p / 1080p / 4k;缺省与不认识的一律 1080p)。选 4K 或 720p 是显式指定的,不能被默认值悄悄吞掉;
    // 这个模型开不开放那一档,下面逐卡按能力表判断并明说拒绝。
    const finalResolution = coerceDraftFinalResolutionLoose(resolution)
    // 4K 成片与普通 4K 同一道闸:只有界面弹窗走完两步才带 uhdConfirmed。agent 的入口
    // (AgentToolExecutor)既不传分辨率也不传这个标记,所以它永远只能出 1080p。
    const needsUhdConfirm = finalResolution === '4k' && !finalizeOpts?.uhdConfirmed
    const api = getApi()?.videoWorkbench
    const result: StartResult = { started: [], skipped: [] }
    if (!api?.submit) {
      for (const id of ids) result.skipped.push({ cardId: id, reason: '视频服务未就绪(preload 桥缺失)' })
      return result
    }
    // 同 startCards:提交那一刻现读,主进程不猜。成片必须与样片同一个计费池 ——
    // 网关按「本人 + 已成功」查样片,换了池就查不到。
    const billing = getEffectiveBillingSource()
    const submissions: Array<Promise<void>> = []
    for (const id of ids) {
      const card = get().cards.find((c) => c.id === id)
      if (!card) {
        result.skipped.push({ cardId: id, reason: '卡片不存在' })
        continue
      }
      const gate = draftFinalAvailability(card, billing)
      if (!gate.show) {
        result.skipped.push({ cardId: id, reason: '这张卡当前结果不是一条成功的样片' })
        continue
      }
      if (!gate.enabled) {
        result.skipped.push({ cardId: id, reason: gate.reason })
        continue
      }
      const allowedFinal = draftFinalResolutionsFor(card.model)
      if (!allowedFinal.includes(finalResolution)) {
        result.skipped.push({
          cardId: id,
          reason: `这个模型的成片只能是 ${allowedFinal.map(draftFinalLabel).join(' / ')},不能出 ${draftFinalLabel(finalResolution)}`,
        })
        continue
      }
      if (needsUhdConfirm) {
        result.skipped.push({ cardId: id, reason: UHD_CONFIRM_REASON, code: UHD_CONFIRM_REQUIRED })
        continue
      }
      const draftTaskId = card.taskId!
      const clientId = `wb-${card.id}-${Date.now()}`
      let submitted: VideoWorkbenchCard | null = null
      set((state) => ({
        cards: state.cards.map((c) => {
          if (c.id !== card.id) return c
          // 样片那一版已在成功时存档进 versions,这里清掉的只是卡上的「当前结果」。
          submitted = {
            ...c,
            ...CLEARED_RUN_RESULT,
            status: 'preparing',
            clientId,
            billing,
            draftRun: undefined,
            fromDraftTaskId: draftTaskId,
            draftFinalResolution: finalResolution,
            startedAt: Date.now(),
            updatedAt: Date.now(),
          }
          return submitted
        }),
      }))
      if (submitted) persistNow(submitted)
      result.started.push(card.id)

      const payload: VideoWorkbenchSubmitPayload = {
        clientId,
        // 只进网关日志;方舟沿用样片的提示词,不会拿它重新生成。
        prompt: card.prompt.trim(),
        model: card.model,
        resolution: finalResolution,
        finalResolution,
        ratio: card.ratio,
        duration: card.duration,
        generateAudio: card.generateAudio,
        billing,
        fromDraftTaskId: draftTaskId,
        referenceImages: [],
        referenceVideos: [],
        referenceAudios: [],
      }
      submissions.push(trackSubmission(set, api, card.id, clientId, api.submit(payload)))
    }
    // 同 startCards:不 await,进度由 seedance:task-update 广播流回。
    void Promise.all(submissions)
    return result
  },

  cancelCards: async (ids) => {
    const api = getApi()?.videoWorkbench
    const results: CancelResult[] = []
    const targets = get().cards.filter((c) => ids.includes(c.id) && isActiveStatus(c.status))

    for (const card of targets) {
      if (card.model === 'seed-audio-1.5') {
        abortSeedAudio15(card.id)
        writeCancelled(set, card.id, {
          error: '已停止等待。请求可能已经在上游计费，停止等待不会退款。',
        })
        results.push({ cardId: card.id, billed: true, reason: '已停止等待，上游可能仍会计费' })
        continue
      }
      // 还没 taskId(createTask 未返回):无从取消,先记意图。submit 一 resolve
      // 就补发 —— 见 startCards 的 cancelRequested 分支。
      if (!card.taskId) {
        writeCancelled(set, card.id, {
          cancelRequested: true,
          error: '已请求取消,等任务提交到上游后立即取消',
        })
        results.push({ cardId: card.id, billed: false, reason: '任务尚未提交到上游' })
        continue
      }

      let res: SeedanceCancelResult
      try {
        res = (await api?.cancel?.(card.taskId)) ?? {
          ok: false,
          billed: true,
          reason: '视频服务未就绪(preload 桥缺失)',
        }
      } catch (e) {
        res = { ok: false, billed: true, reason: e instanceof Error ? e.message : String(e) }
      }

      // 主进程说「已完成/不在跟踪表」时也照样在本地停下:要么结果广播已经把卡片
      // 推到终态(writeCancelled 会让路,不覆盖好结果),要么主进程重启过、这张卡
      // 再等下去也没人喂它。
      writeCancelled(set, card.id, { ...(res.reason ? { error: res.reason } : {}) })
      results.push({ cardId: card.id, billed: res.billed, ...(res.reason ? { reason: res.reason } : {}) })
    }
    return results
  },

  reconcileInFlight: async () => {
    const api = getApi()?.videoWorkbench
    const active = get().cards.filter((c) => isActiveStatus(c.status))
    if (active.length === 0) return

    // 只管带 taskId 的。没 taskId 的在飞卡片有两种,本函数分不清:一种是重启前
    // createTask 没成功(已由水合期判死),另一种是本次会话里刚点生成、submit 还
    // 没回来 —— 后者正常得很,一律判死会把用户正在提交的卡当场杀掉。
    const items = active.filter((c) => c.taskId)
    if (items.length === 0) return

    // 对账是这些卡片在本次会话里唯一的推进机会:没被 adopt() 就没人轮询它们,
    // 结果永远不会到。所以「无从对账」必须落终态给用户一个交代 —— 让它顶着
    // 转圈的计时器空转是在说谎。上游那侧的分寸(5xx/超时不等于任务没了,照旧
    // 接管别错杀已付费的任务)由主进程 adoption.ts 把握,不在这一层。
    const giveUp = (reason: string): void => {
      for (const card of items) writeFailed(set, card.id, reason)
    }

    if (!api?.reconcile) {
      giveUp('视频服务未就绪(preload 桥缺失),无法确认任务状态')
      return
    }

    let results: VideoWorkbenchReconcileResult[] = []
    try {
      results = (await api.reconcile(items.map(toReconcileItem))) ?? []
    } catch (e) {
      console.warn('[workbench] reconcile failed:', e)
      giveUp(`重启后无法确认任务状态:${e instanceof Error ? e.message : String(e)}`)
      return
    }

    const unknown = new Map(
      results.filter((r) => r.outcome === 'unknown').map((r) => [r.taskId, r.reason]),
    )
    for (const card of items) {
      const reason = unknown.has(card.taskId!) ? unknown.get(card.taskId!) : undefined
      if (!unknown.has(card.taskId!)) continue
      writeFailed(set, card.id, `重启后无法查询该任务${reason ? `:${reason}` : '(可能已过期)'}`)
    }
  },

  // 见文件内 versionSpecOf / archiveVersion / upgradeLatestVersion 的说明。
  applyTaskUpdate: (update) => {
    if (update.source !== 'workbench') return
    let after: VideoWorkbenchCard | null = null
    let shouldRecordHistory = false
    let shouldUpgradeHistory = false
    set((state) => ({
      cards: state.cards.map((card) => {
        const match =
          (update.clientId && card.clientId === update.clientId) ||
          (card.taskId && card.taskId === update.taskId)
        if (!match) return card
        let next: VideoWorkbenchCard = {
          ...card,
          status: update.status,
          taskId: update.taskId,
          // 主进程一学到就每条广播都带;这里仍按「有才写」,一条不带它的迟到广播
          // 不该把已经记下的号抹掉。
          ...(update.upstreamTaskId ? { upstreamTaskId: update.upstreamTaskId } : {}),
          // Roneyun-cn 的火山 cgt- 号:同样只在带了才写,晚一轮才到、之后缺字段的广播也不抹它。
          ...(update.providerTaskId ? { providerTaskId: update.providerTaskId } : {}),
          ...(update.referenceUrls ? { submittedReferences: update.referenceUrls } : {}),
          ...(update.videoUrl ? { videoUrl: update.videoUrl } : {}),
          ...(update.localPath ? { localPath: update.localPath } : {}),
          ...(update.remoteUrl ? { remoteUrl: update.remoteUrl } : {}),
          ...(typeof update.actualSeed === 'number' ? { actualSeed: update.actualSeed } : {}),
          ...(typeof update.completionTokens === 'number' ? { completionTokens: update.completionTokens } : {}),
          ...(typeof update.billedSeconds === 'number' ? { billedSeconds: update.billedSeconds } : {}),
          persistence: update.persistence,
          ...(update.error ? { error: update.error } : {}),
          updatedAt: Date.now(),
        }
        // 生成成功就写历史,**不等落盘结论**。落盘要先下载 mp4 再转存 COS,最坏
        // 十几分钟;等它出结论意味着这段时间历史一片空白,用户此时关掉应用,这次
        // 生成就只剩一张卡片,而卡片上那条上游地址同样会过期。先用当下最好的地址
        // 入库,拿到持久地址后再原地升级(upgradeCardHistoryUrl)。
        // 防重标记与状态更新同一次 set 落下(并随 persistNow 持久化),重复广播 /
        // 重载后再广播都不重写。
        if (
          next.status === 'succeeded' &&
          !card.historyRecorded &&
          (next.remoteUrl || next.localPath || next.videoUrl)
        ) {
          next = { ...next, historyRecorded: true, versions: archiveVersion(next) }
          shouldRecordHistory = true
        } else if (
          next.status === 'succeeded' &&
          card.historyRecorded &&
          (next.remoteUrl || next.localPath)
        ) {
          // 已入库,而这一条广播带来了持久地址 → 把历史里的临时地址换掉。
          // 版本记录同样要升级,否则老版本手里只剩会过期的上游临时地址。
          next = { ...next, versions: upgradeLatestVersion(next) }
          shouldUpgradeHistory = true
        }
        after = next
        return next
      }),
    }))
    if (after) persistNow(after)
    if (after && shouldRecordHistory) void recordCardHistory(after)
    if (after && shouldUpgradeHistory) void upgradeCardHistoryUrl(after)
  },

  exportIR: (scopeProjectId) =>
    exportWorkbenchIR(scopeProjectId ? scopedView(get(), scopeProjectId) : get()),

  applyIR: async (ir, opts) => {
    const prev = get()
    // 对话绑在屏幕之外的剧里:整份 IR 在那部剧的语境里校验与落地。`next.activeBoardId`
    // 是「那部剧的当前页」,写回去会把用户正在看的页挪走 —— 屏幕上的当前页保持不动。
    const offScreen = !!opts?.scopeProjectId && opts.scopeProjectId !== prev.activeProjectId
    const source = opts?.scopeProjectId ? scopedView(prev, opts.scopeProjectId) : prev
    const plan = planApplyIR(source, ir, opts)
    if (!plan.next || !plan.persist) return plan.result
    if (offScreen) plan.next.activeBoardId = prev.activeBoardId
    const write = softenPlan(prev, { next: plan.next, persist: plan.persist })
    applyPlanToState(set, write, prev)
    await flushPlanToDb(write)
    // 整板回写同样可能带进新的外链图(agent 手写 IR 时最常见)。
    for (const card of write.persist.cards) startTransfersForCard(card)
    // 预传**只对新建的卡**发起。write.persist.cards 里还含「仅位置变了」的卡
    // (workbenchIR 的 placeExisting,merge 模式下每张因下标偏移的卡都在内),
    // 整份扫一遍等于挪一张卡就把整板本地素材重传一遍,而它们的字节一个都没变。
    // 被改过素材的既有卡因此享受不到预传,回落提交时现传 —— 少一次优化而已。
    const preuploadIds = new Set(plan.result.cards.created)
    for (const card of write.persist.cards) {
      if (preuploadIds.has(card.id)) startPreuploadsForCard(card)
    }
    return plan.result
  },

  undo: () => restoreStep(set, get(), 'undo'),
  redo: () => restoreStep(set, get(), 'redo'),
}))

// 开机先把总闸的持久值推给主进程一次。不能只在用户手点开关时推 —— 那样重启后
// 到用户下次点之前,主进程用的还是它自己的默认值,agent 那条路的行为就可能和
// 药丸显示的不一致。放在模块级是因为 agent 也 import 这个 store,不依赖工作台
// 页被打开。
mirrorAutoImportPortraitToMain(useVideoWorkbenchStore.getState().autoImportPortrait)

/**
 * 撤销与重做是同一段逻辑的镜像:从一个栈弹出目标快照,把「当前」压进另一个栈。
 *
 * 计划被拒(例如快照为空、还原会清空工作台)时**保留栈顶**,条件变了还能再试 ——
 * 弹掉会让那一步永久消失。
 */
function restoreStep(
  set: WorkbenchSetter,
  state: VideoWorkbenchState,
  direction: 'undo' | 'redo',
): Promise<WorkbenchRestoreResult> {
  const from = direction === 'undo' ? state.undoStack : state.redoStack
  const target = from.at(-1)
  if (!target) {
    return Promise.resolve(
      refusedRestore(state.revision, direction === 'undo' ? '没有可撤销的步骤' : '没有可重做的步骤'),
    )
  }

  const plan = planRestore(state, target)
  if (!plan.result.ok) return Promise.resolve(plan.result)

  // 断开合并游标:还原之后接着打字,不该并进被撤销掉的那一次编辑里。
  historyCursor = null

  const rest = from.slice(0, -1)
  const other = pushHistory(
    direction === 'undo' ? state.redoStack : state.undoStack,
    captureIntent(state),
  )
  const stacks: Partial<VideoWorkbenchState> =
    direction === 'undo' ? { undoStack: rest, redoStack: other } : { redoStack: rest, undoStack: other }

  // no-op 在实践中够不到(每个 action 只在真的改了东西时才 bump revision),但真
  // 撞上了也得把这一步弹掉,否则按撤销像是卡住了。
  if (!plan.next || !plan.persist) {
    set(stacks)
    return Promise.resolve(plan.result)
  }

  const write = softenPlan(state, { next: plan.next, persist: plan.persist })
  restoringHistory = true
  try {
    applyPlanToState(set, write, state)
    set(stacks)
  } finally {
    restoringHistory = false
  }
  return flushPlanToDb(write).then(() => plan.result)
}

/**
 * 入栈钩子:revision 变了就说明编排意图变了,把变更**之前**的那份意图压进撤销栈。
 *
 * 挂在订阅上而不是逐个 action 里埋点 —— revision 的递增条件已经精确等于「这是一次
 * 编排改动」(生成状态回流刻意不递增),而埋点在十几个 action 里必然会漏,新加的
 * action 更会忘。代价是这里的 setState 是重入的:它不动 revision,所以下一轮
 * 订阅回调会在第二行直接返回,不会递归。
 *
 * 但「一次编排改动」不等于「一步撤销」:提示词框逐字符调 updateCard,revision 必须
 * 跟着涨(它是 IR 的并发令牌,粗了就会让 agent 拿过期 IR 盖掉击键),而撤销的步
 * 边界得比它粗。所以步边界单独由合并键决定 —— 这也是 tldraw 的分工:store 记录
 * 一切,history 自己判断哪些相邻变更算同一步。
 */
useVideoWorkbenchStore.subscribe((state, prev) => {
  if (restoringHistory || state.revision === prev.revision) return

  const key = coalesceKeyFor(prev, state)
  const now = Date.now()
  const coalesce = shouldCoalesce(historyCursor, key, now)
  // 续上一步:刷新 at,让连续打字一直并进同一步,停手才断。
  historyCursor = { key, at: now }
  // 并入栈顶那份快照即可 —— 快照记的是「这次逻辑编辑之前」的状态,编辑还在进行中,
  // 已有的快照就已经是对的。(tldraw 靠 squash 累加 diff;快照是绝对值,压制就够了。)
  if (coalesce) return

  useVideoWorkbenchStore.setState({
    undoStack: pushHistory(prev.undoStack, captureIntent(prev)),
    // 有了新编辑,原来那条重做分支已经不可能接回去了。
    redoStack: [],
  })
})

/**
 * 订阅 seedance:task-update 广播(source==='workbench' 的进度/结果回流)。
 *
 * 引用计数是必需的,不是防御性设计:AppLayout 挂一份常驻,工作台页再挂一份。
 * 页面被 `<Activity mode="hidden">` 隐藏时 React 会销毁 effect,其 cleanup 只把
 * 计数减 1,底层订阅由 AppLayout 那份撑住。若订阅生命周期跟着页面走,切走标签页
 * 期间完成的任务广播就无人接收(全局 SeedanceTaskListener 对 source==='workbench'
 * 直接 return,没有兜底),卡片会永久停在「渲染中」且不写历史。
 *
 * 计数归零才真正退订。返回的句柄幂等,重复调用只减一次。
 */
/**
 * 外链素材转存的回填口。按**原始地址**匹配而不是下标 —— 转存是异步的,期间
 * 用户可能又加删了素材,下标早就不是当初那个了。同一张卡里挂了同一条外链两次
 * 时两条一起换,它们本来就是同一份字节。
 */
mountMaterialTransferHandler(({ cardId, kind, originalSrc }, cosUrl) => {
  let updated: VideoWorkbenchCard | null = null
  useVideoWorkbenchStore.setState((state) => {
    const cards = state.cards.map((card) => {
      if (card.id !== cardId) return card
      const list = card[kind]
      if (!list.some((m) => m.src === originalSrc)) return card
      updated = {
        ...card,
        [kind]: list.map((m) => (m.src === originalSrc ? { ...m, src: cosUrl } : m)),
        updatedAt: Date.now(),
        rev: (card.rev ?? 0) + 1,
      }
      return updated
    })
    return updated ? { cards, revision: state.revision + 1 } : {}
  })
  if (updated) persistNow(updated)
})

/**
 * 本地素材预传的回填口。挂 `uploadedUrl` + `uploadState`,**不动 src**。
 *
 * 三处刻意与转存不同:
 *
 * 1. **只补第一条还没有结论的同路径素材。** 同一张图拖两次会发两次预传、拿回两个
 *    不同地址,两条各归各的。转存那边可以「两条一起换」因为外链本来就是同一个
 *    地址;这边共用一个地址就会踩上游按下标折叠 `@参考N` 的坑。哪个 URL 落到哪个
 *    槽位无所谓 —— 两份字节完全相同,换过来看不出区别。
 *
 *    「还没有结论」= `uploadState` 未定或仍是 `uploading`。用它而不是
 *    `uploadedUrl === undefined` 判断,是因为 `uploading` 那一拍已经写过一次状态,
 *    再按 URL 判空会让成功那一拍落到**另一条**同路径素材上。
 * 2. **不递增 rev,也不递增 revision。** 它是缓存不是编排意图:bump rev 会让 agent
 *    手里的整板 IR 无谓地撞冲突(拖 9 张图就是 9 次),bump revision 会往撤销栈里
 *    塞一步「撤销一次后台上传」这种用户根本不认识的操作。`materialsEqual` 只比
 *    src+name,所以不带上它也不会让规格等值判断出错。
 * 3. **成功那一拍落库(`uploadedUrl` + `uploadedFrom` 一起),进行态不落库。**
 *    `uploadedUrl` 带着上传开始时的文件指纹(路径 + 大小 + 修改时间)存下来,重启后
 *    素材不用退回「只剩本地路径、提交时再传一遍」;`uploadState` 是界面进行态,
 *    `WorkbenchDb.put` 会剥掉,否则 `uploading` 落库后重启会永远转圈。
 *    `uploading` / `failed` 两拍没有要存的东西,不写库。
 *
 * 匹配「还没有结论」时还要求 `uploadedUrl` 为空:库里读回来的素材已经带着地址,
 * 用户再拖同一个文件进来,新那条才是该被标成「在传」的。
 */
mountMaterialPreuploadHandler(({ cardId, kind, originalSrc }, outcome) => {
  let persisted: VideoWorkbenchCard | undefined
  useVideoWorkbenchStore.setState((state) => {
    let hit = false
    const cards = state.cards.map((card) => {
      if (card.id !== cardId || hit) return card
      const list = card[kind]
      const index = list.findIndex(
        (m) => m.src === originalSrc
          && (outcome.state === 'uploading'
            ? m.uploadState === undefined && m.uploadedUrl === undefined
            : m.uploadState === 'uploading'),
      )
      if (index < 0) return card
      hit = true
      const next = [...list]
      next[index] = outcome.state === 'uploaded'
        ? {
            ...next[index],
            uploadState: 'uploaded',
            uploadedUrl: outcome.url,
            // 指纹绑的是预传开始那一刻的路径;主进程没取到 size / mtime 时只记路径,
            // 体检会因此判「验证不了」并丢掉这个缓存(宁可重传也不信一个没指纹的地址)。
            uploadedFrom: {
              src: originalSrc,
              ...(outcome.fingerprint
                ? { size: outcome.fingerprint.size, mtimeMs: outcome.fingerprint.mtimeMs }
                : {}),
              at: Date.now(),
            },
          }
        : { ...next[index], uploadState: outcome.state }
      const updated = { ...card, [kind]: next }
      if (outcome.state === 'uploaded') persisted = updated
      return updated
    })
    return hit ? { cards } : {}
  })
  if (outcome.state === 'uploaded' && persisted) {
    // 刚传完 = 云端一定有,本会话内提交前不必再探。
    markUploadAlive(outcome.url)
    schedulePersist(persisted)
  }
})

/**
 * 重启后读回来的缓存地址,在水合完成后验一遍**本地指纹**(不探云端 —— 一板几百条素材
 * 逐个 HEAD 太贵,云端留到提交前再探)。
 *
 * - 通过 → 打上 `uploaded`(界面才有那个勾),地址继续用;
 * - 没通过 / 验不了(桥缺失、抛错、超时)→ 丢掉缓存地址与指纹,回到本地路径,并落库
 *   (否则每次重启都要重判同一个已知作废的地址)。
 *
 * 只处理 `uploadState` 还没定的条目(= 刚读回来、还没有结论的);本会话刚预传的、
 * 水合竞态里已经被别处处理过的都不碰。**不 bump rev / revision**:这是缓存状态不是
 * 编排意图,理由同预传回填口。
 */
async function reconcilePersistedUploads(): Promise<void> {
  const entries = collectUploadEntries(useVideoWorkbenchStore.getState().cards).filter(
    (e) => e.uploadState === undefined,
  )
  if (entries.length === 0) return
  const verdicts = await verifyUploadEntries(entries, { checkRemote: false })
  applyUploadVerdicts(entries, verdicts, { markVerified: true })
}

/**
 * 把体检结论写回 store。`verdicts` 为 `null`(验不了)时:
 * - `unverifiedMeansDrop` 为真(缺省):一律丢弃;
 * - 否则保留(提交前对「已知云端活着」的地址复核本地时用不到,留作显式开关)。
 *
 * 回写按「卡 id + 类别 + 下标 + 当时的地址」对号入座:体检是异步的,期间用户可能删 /
 * 换了素材,对不上就静默跳过,绝不误改别的条目。
 */
function applyUploadVerdicts(
  entries: readonly UploadEntry[],
  verdicts: readonly UploadVerdict[] | null,
  opts: { markVerified: boolean; unverifiedMeansDrop?: boolean },
): void {
  const dropUnverified = opts.unverifiedMeansDrop !== false
  const decisions = entries.map((e, i) => ({
    entry: e,
    keep: verdicts ? verdicts[i].keep : !dropUnverified,
  }))
  const changedIds = new Set<string>()
  useVideoWorkbenchStore.setState((state) => {
    let touched = false
    const cards = state.cards.map((card) => {
      const mine = decisions.filter((d) => d.entry.cardId === card.id)
      if (mine.length === 0) return card
      let next: VideoWorkbenchCard = card
      for (const { entry, keep } of mine) {
        const list = next[entry.kind]
        const cur = list[entry.index]
        if (!cur || cur.src !== entry.src || cur.uploadedUrl !== entry.uploadedUrl) continue
        if (keep) {
          if (opts.markVerified && cur.uploadState === undefined) {
            const copy = [...list]
            copy[entry.index] = { ...cur, uploadState: 'uploaded' }
            next = { ...next, [entry.kind]: copy }
            touched = true
          }
          continue
        }
        const { uploadedUrl: _url, uploadedFrom: _from, uploadState: _state, ...rest } = cur
        const copy = [...list]
        copy[entry.index] = rest
        next = { ...next, [entry.kind]: copy }
        forgetUploadAlive(entry.uploadedUrl)
        changedIds.add(card.id)
        touched = true
      }
      return next
    })
    return touched ? { cards } : {}
  })
  // 丢弃要落库。(打勾不落库,不必写。)
  if (changedIds.size > 0) {
    for (const card of useVideoWorkbenchStore.getState().cards) {
      if (changedIds.has(card.id)) schedulePersist(card)
    }
  }
}

/**
 * 提交前体检:对要提交的卡上所有带缓存地址的素材,**用之前再确认一遍**。
 *
 * - 本会话还没确认过云端的(重启后读回来的):本地指纹 + HEAD 云端;
 * - 本会话已确认云端活着的(刚预传好 / 上次提交探过):只复核本地指纹 ——
 *   预传之后用户完全可能又改了那个文件,拿旧地址提交会静默带上旧内容;
 * - 探到活着的记进本会话「已确认」,下次不再探。
 *
 * 验不了(桥缺失 / 抛错 / 超时):未确认云端的缓存丢掉(回落本地路径,慢但对),
 * 已确认过的保留(那是本会话内亲眼验过的)。**无论如何都不拦提交。**
 */
async function verifyUploadsBeforeSubmit(cardIds: readonly string[]): Promise<void> {
  const ids = new Set(cardIds)
  const entries = collectUploadEntries(
    useVideoWorkbenchStore.getState().cards.filter((c) => ids.has(c.id)),
  )
  if (entries.length === 0) return

  const needRemote = entries.filter((e) => !isUploadAlive(e.uploadedUrl))
  const localOnly = entries.filter((e) => isUploadAlive(e.uploadedUrl))
  const [remoteVerdicts, localVerdicts] = await Promise.all([
    verifyUploadEntries(needRemote, { checkRemote: true }),
    verifyUploadEntries(localOnly, { checkRemote: false }),
  ])

  remoteVerdicts?.forEach((v, i) => {
    if (v.keep && v.remote === 'alive') markUploadAlive(needRemote[i].uploadedUrl)
  })
  applyUploadVerdicts(needRemote, remoteVerdicts, { markVerified: true, unverifiedMeansDrop: true })
  applyUploadVerdicts(localOnly, localVerdicts, { markVerified: false, unverifiedMeansDrop: false })
}

let taskUnsubscribe: (() => void) | null = null
let taskMountCount = 0

export function mountWorkbenchTaskListener(): () => void {
  const api = getApi()?.seedance
  if (!api?.onTaskUpdate) return () => {}

  if (!taskUnsubscribe) {
    taskUnsubscribe = api.onTaskUpdate((update) => {
      useVideoWorkbenchStore.getState().applyTaskUpdate(update)
    })
  }
  taskMountCount += 1

  let released = false
  return () => {
    if (released) return
    released = true
    taskMountCount = Math.max(0, taskMountCount - 1)
    if (taskMountCount === 0 && taskUnsubscribe) {
      taskUnsubscribe()
      taskUnsubscribe = null
    }
  }
}

/** 测试用:重置模块级订阅/水合状态。 */
export function resetWorkbenchStoreForTest(): void {
  resetThreadObservationsForTest()
  resetUploadCacheForTest()
  hydrationPromise = null
  taskUnsubscribe = null
  taskMountCount = 0
  restoringHistory = false
  historyCursor = null
  for (const t of persistTimers.values()) clearTimeout(t)
  persistTimers.clear()
  const board = createDefaultBoard()
  // 归零 revision 本身就是一次 revision 变化 —— 不关闸的话入栈订阅者会在这次
  // setState 之后把上一个用例的状态压回撤销栈,清栈等于没清。
  restoringHistory = true
  try {
    useVideoWorkbenchStore.setState({
      cards: [],
      boards: [board],
      activeBoardId: board.id,
      projects: [defaultProject()],
      activeProjectId: DEFAULT_PROJECT_ID,
      viewByProject: { [DEFAULT_PROJECT_ID]: { mode: 'board', boardId: board.id } },
      railCollapsed: false,
      trash: [],
      pinnedProjectIds: readPins().projects,
      pinnedBoardIds: readPins().boards,
      emptyGroups: readGroupNames(EMPTY_GROUPS_KEY),
      collapsedGroups: readGroupNames(COLLAPSED_GROUPS_KEY),
      hydrated: false,
      revision: 0,
      structureRevision: 0,
      selectedCardIds: [],
      selectionAnchorId: undefined,
      undoStack: [],
      redoStack: [],
      autoImportPortrait: readAutoImportPortrait(),
      agentAutoStart: readAgentAutoStart(),
    })
  } finally {
    restoringHistory = false
  }
}
