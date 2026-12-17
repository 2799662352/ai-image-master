// src/renderer/src/features/video-workbench/workbenchIR.ts
/**
 * 看板 JSON IR 的导出与 apply 计划 —— 全部是纯函数,不碰 store 也不碰 IndexedDB。
 *
 * store 的 applyIR action 只做两件事:调 planApplyIR 拿计划,把计划里的
 * next/persist 落下去。所有判断逻辑(冲突、id 校验、渲染中定格、merge/replace
 * 语义、order 压实)都在这里,因此可以用普通对象当输入直接测。
 *
 * ## 素材体积:wbref:// 占位
 *
 * 卡片素材的 src 可能是几 MB 的 data: URL。导出时原样吐出去会把 agent 的上下文
 * 瞬间打爆(Codex #5544/#6426 的教训),所以 data: URL 一律换成
 * `wbref://<cardId>/<kind>/<index>` 占位 —— 语义是「当前在这个槽位上的那份素材」。
 * apply 时按占位反查原始字节。
 *
 * 附带的好处是这个占位可以被搬:agent 把 A 卡的 wbref 抄到 B 卡上,就等于把那张
 * 内嵌图复用过去,不需要重新上传,也不需要 agent 见到字节。
 *
 * 短 src(本地路径 / https / asset://)原样导出 —— 它们既可读又可写,agent 能直接
 * 编辑,没必要藏。
 */

import type {
  VideoWorkbenchBoard,
  VideoWorkbenchCard,
  VideoWorkbenchCardInput,
  VideoWorkbenchMaterial,
  VideoWorkbenchSpec,
  WorkbenchApplyOptions,
  WorkbenchApplyResult,
  WorkbenchApplySkip,
  WorkbenchIR,
  WorkbenchIRBoard,
  WorkbenchIRCard,
  WorkbenchIRMaterial,
} from '../../../../types/videoWorkbench'
import { WORKBENCH_IR_VERSION } from '../../../../types/videoWorkbench'
import {
  MATERIAL_KINDS,
  type MaterialKind,
  createId,
  isActiveStatus,
  normalizeSpec,
  specEquals,
} from './cardSpec'
import { parseDocumentOrLink } from '../../../../shared/wan3Document'
import { klingMultiShotEquals, klingMultiShotLabel } from '../../../../types/klingMultiShot'
/** IR 导出/apply 只需要 store 的这几个字段,方便测试直接喂普通对象。 */
export interface WorkbenchIRSource {
  cards: VideoWorkbenchCard[]
  boards: VideoWorkbenchBoard[]
  /** 当前剧;apply 新建的段归它。 */
  activeProjectId: string
  activeBoardId: string
  /** 「有任何编排改动」计数器,驱动撤销栈入栈。 */
  revision: number
  /** 结构版本(卡片集合/位置/页),IR 的整份并发令牌。 */
  structureRevision: number
}

const WBREF_PREFIX = 'wbref://'

/** 内嵌素材占位:`wbref://<cardId>/<kind>/<index>`。 */
function makeWbref(cardId: string, kind: MaterialKind, index: number): string {
  return `${WBREF_PREFIX}${cardId}/${kind}/${index}`
}

export interface ParsedWbref {
  cardId: string
  kind: MaterialKind
  index: number
}

export function parseWbref(src: string): ParsedWbref | null {
  if (!src.startsWith(WBREF_PREFIX)) return null
  const parts = src.slice(WBREF_PREFIX.length).split('/')
  if (parts.length !== 3) return null
  const [cardId, kind, rawIndex] = parts
  if (!cardId || !MATERIAL_KINDS.includes(kind as MaterialKind)) return null
  const index = Number(rawIndex)
  if (!Number.isInteger(index) || index < 0) return null
  return { cardId, kind: kind as MaterialKind, index }
}

/** 导出单条素材:data: URL 换占位,其余原样。 */
function exportMaterial(
  material: VideoWorkbenchMaterial,
  cardId: string,
  kind: MaterialKind,
  index: number,
): WorkbenchIRMaterial {
  return {
    name: material.name,
    src: material.src.startsWith('data:') ? makeWbref(cardId, kind, index) : material.src,
  }
}

function exportCard(card: VideoWorkbenchCard): WorkbenchIRCard {
  return {
    id: card.id,
    rev: card.rev ?? 0,
    prompt: card.prompt,
    model: card.model,
    resolution: card.resolution,
    ratio: card.ratio,
    duration: card.duration,
    generateAudio: card.generateAudio,
    mode: card.mode,
    ...(card.seed !== undefined ? { seed: card.seed } : {}),
    webSearch: card.webSearch,
    ...(card.draft ? { draft: true } : {}),
    ...(card.outputFormat === 'mov' ? { outputFormat: 'mov' as const } : {}),
    ...(card.documentOrLink ? { documentOrLink: card.documentOrLink } : {}),
    ...(card.multiShot ? { multiShot: card.multiShot } : {}),
    referenceImages: card.referenceImages.map((m, i) => exportMaterial(m, card.id, 'referenceImages', i)),
    referenceVideos: card.referenceVideos.map((m, i) => exportMaterial(m, card.id, 'referenceVideos', i)),
    referenceAudios: card.referenceAudios.map((m, i) => exportMaterial(m, card.id, 'referenceAudios', i)),
    ...(card.seedAudioLanguage && card.seedAudioLanguage !== 'zh'
      ? { seedAudioLanguage: card.seedAudioLanguage }
      : {}),
    ...(card.seedAudioClarity ? { seedAudioClarity: true } : {}),
    result: {
      status: card.status,
      ...(card.taskId ? { taskId: card.taskId } : {}),
      ...(card.upstreamTaskId ? { upstreamTaskId: card.upstreamTaskId } : {}),
      ...(card.error ? { error: card.error } : {}),
      ...(card.localPath ? { localPath: card.localPath } : {}),
      ...(card.remoteUrl ? { remoteUrl: card.remoteUrl } : {}),
      // 版本是结果不是意图:只作只读注解导出,planApplyIR 整块忽略 result,
      // 所以不会被回灌 —— 无需在 apply 侧写任何防御。
      ...(card.versions && card.versions.length > 0
        ? {
            versions: card.versions.map((v) => ({
              seq: v.seq,
              ...(v.localPath ? { localPath: v.localPath } : {}),
              ...(v.remoteUrl ? { remoteUrl: v.remoteUrl } : {}),
              prompt: v.spec.prompt,
            })),
          }
        : {}),
    },
  }
}

/**
 * 一部剧的结构指纹:页(id + 名字)按顺序、每页卡片 id 按顺序,FNV-1a 32 位哈希。
 *
 * 只描述 IR 用数组下标表达的那部分结构,**与别的剧完全无关**;卡片规格不进来
 * (规格冲突由每张卡的 `rev` 负责)。见 `WorkbenchIR.structureSignature`。
 */
export function projectStructureSignature(
  source: Pick<WorkbenchIRSource, 'boards' | 'cards'>,
  projectId: string,
): string {
  let hash = 0x811c9dc5
  const feed = (text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    // 分隔符:防止 ['ab','c'] 与 ['a','bc'] 喂出同一串。
    hash ^= 0x1f
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  const boards = source.boards
    .filter((b) => b.projectId === projectId)
    .sort((a, b) => a.order - b.order)
  for (const board of boards) {
    feed(`b:${board.id}:${board.name}`)
    const cards = source.cards
      .filter((c) => c.boardId === board.id)
      .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
    for (const card of cards) feed(`c:${card.id}`)
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * 导出整个工作台。页与卡都按 order 升序,数组顺序即最终顺序 —— IR 里没有
 * order 字段,重排就是重排数组。
 */
export function exportWorkbenchIR(source: WorkbenchIRSource): WorkbenchIR {
  // 一份 IR 只描述当前剧:别的剧的分段既不导出,也不会被 replace 模式顺手删掉
  const boards = source.boards
    .filter((b) => b.projectId === source.activeProjectId)
    .sort((a, b) => a.order - b.order)
  const irBoards: WorkbenchIRBoard[] = boards.map((board) => ({
    id: board.id,
    name: board.name,
    cards: source.cards
      .filter((c) => c.boardId === board.id)
      .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
      .map(exportCard),
  }))
  return {
    irVersion: WORKBENCH_IR_VERSION,
    structureRevision: source.structureRevision,
    structureSignature: projectStructureSignature(source, source.activeProjectId),
    projectId: source.activeProjectId,
    activeBoardId: source.activeBoardId,
    boards: irBoards,
  }
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

export interface ApplyPlan {
  result: WorkbenchApplyResult
  /** 只有 result.ok 为 true 才有:要写进 store 的下一份状态。 */
  next?: {
    boards: VideoWorkbenchBoard[]
    cards: VideoWorkbenchCard[]
    activeBoardId: string
    revision: number
    structureRevision: number
  }
  /** 只有 result.ok 为 true 才有:要落 IndexedDB 的增量。 */
  persist?: {
    cards: VideoWorkbenchCard[]
    removeCardIds: string[]
    boards: VideoWorkbenchBoard[]
    removeBoardIds: string[]
  }
}

/**
 * 列出「卡片现值」与「agent 带回的规格」对不上的字段，喂到跳过理由里。
 *
 * **只报差异，不做归因。** 没有导出时的基线快照，就分不清某个字段是用户改的还是 agent
 * 要改的 —— 硬猜会把「用户把时长改成 30 秒」说成「你要改时长」，比不说更误导。所以这里
 * 只把线索摆出来（哪几个字段、现值是什么），判断留给能读懂提示词内容的 agent。
 *
 * 长文本只报「变了」不贴全文：提示词动辄几百字，两份都塞进 reason 会把回包撑爆，而
 * `current.prompt` 里本来就有现值。
 */
function describeSpecDrift(cur: VideoWorkbenchSpec, next: VideoWorkbenchSpec): string {
  const parts: string[] = []
  if (cur.prompt !== next.prompt) parts.push('prompt(内容不同,现值见 current.prompt)')
  if (cur.model !== next.model) parts.push(`model(现 ${cur.model} / 你写 ${next.model})`)
  if (cur.resolution !== next.resolution) {
    parts.push(`resolution(现 ${cur.resolution} / 你写 ${next.resolution})`)
  }
  if (cur.ratio !== next.ratio) parts.push(`ratio(现 ${cur.ratio} / 你写 ${next.ratio})`)
  if (cur.duration !== next.duration) {
    parts.push(`duration(现 ${cur.duration}s / 你写 ${next.duration}s)`)
  }
  if (cur.generateAudio !== next.generateAudio) {
    parts.push(`generateAudio(现 ${cur.generateAudio} / 你写 ${next.generateAudio})`)
  }
  if (cur.mode !== next.mode) parts.push(`mode(现 ${cur.mode} / 你写 ${next.mode})`)
  if (cur.seed !== next.seed) parts.push(`seed(现 ${cur.seed ?? '随机'} / 你写 ${next.seed ?? '随机'})`)
  if (cur.webSearch !== next.webSearch) {
    parts.push(`webSearch(现 ${cur.webSearch} / 你写 ${next.webSearch})`)
  }
  if ((cur.draft === true) !== (next.draft === true)) {
    parts.push(`draft(现 ${cur.draft === true} / 你写 ${next.draft === true})`)
  }
  if ((cur.outputFormat === 'mov') !== (next.outputFormat === 'mov')) {
    parts.push(`outputFormat(现 ${cur.outputFormat ?? 'mp4'} / 你写 ${next.outputFormat ?? 'mp4'})`)
  }
  if ((cur.documentOrLink ?? '') !== (next.documentOrLink ?? '')) {
    // 只报「有/无」与展示名 —— 序列化 JSON 原样打进冲突提示没人读得懂。
    const label = (raw: string | undefined): string =>
      parseDocumentOrLink(raw)?.displayName ?? (raw ? '已设置' : '无')
    parts.push(`documentOrLink(现 ${label(cur.documentOrLink)} / 你写 ${label(next.documentOrLink)})`)
  }
  if (!klingMultiShotEquals(cur.multiShot, next.multiShot)) {
    parts.push(`multiShot(现 ${klingMultiShotLabel(cur.multiShot)} / 你写 ${klingMultiShotLabel(next.multiShot)})`)
  }
  for (const [key, label] of [
    ['referenceImages', '参考图'],
    ['referenceVideos', '参考视频'],
    ['referenceAudios', '参考音频'],
  ] as const) {
    const a = cur[key]?.length ?? 0
    const b = next[key]?.length ?? 0
    if (a !== b) parts.push(`${label}(现 ${a} 份 / 你写 ${b} 份)`)
  }
  return parts.join('、')
}

function reject(
  source: WorkbenchIRSource,
  skipped: WorkbenchApplySkip[],
  conflict?: WorkbenchApplyResult['conflict'],
): ApplyPlan {
  return {
    result: {
      ok: false,
      ...(conflict ? { conflict } : {}),
      boards: { created: [], renamed: [], removed: [] },
      cards: { created: [], updated: [], moved: [], removed: [] },
      skipped,
      structureRevision: source.structureRevision,
    },
  }
}

/**
 * 把 IR 素材还原成可提交的 Material:wbref:// 占位反查原始素材(通常是
 * data: URL 字节),查不到就丢掉并记一条 skip —— 静默留一个死链更糟。
 */
function resolveMaterials(
  list: WorkbenchIRMaterial[] | undefined,
  cardById: Map<string, VideoWorkbenchCard>,
  skipped: WorkbenchApplySkip[],
  ownerCardId: string | undefined,
): Array<string | VideoWorkbenchMaterial> {
  const out: Array<string | VideoWorkbenchMaterial> = []
  for (const item of list ?? []) {
    if (!item || typeof item.src !== 'string' || item.src.length === 0) continue
    const ref = parseWbref(item.src)
    if (!ref) {
      out.push({ name: item.name || item.src, src: item.src })
      continue
    }
    const original = cardById.get(ref.cardId)?.[ref.kind]?.[ref.index]
    if (!original) {
      skipped.push({
        ...(ownerCardId ? { cardId: ownerCardId } : {}),
        reason: `素材占位无法解析,已丢弃: ${item.src}`,
      })
      continue
    }
    out.push(original)
  }
  return out
}

/**
 * IR 卡片里算「内容」的字段。`id` 和 `rev` 不在其中 —— 前者是身份，后者是并发令牌，
 * 两个都不表达「这张卡应该长什么样」。
 */
const IR_CARD_CONTENT_KEYS = [
  'prompt', 'model', 'resolution', 'ratio', 'duration',
  'generateAudio', 'mode', 'seed', 'webSearch', 'draft', 'outputFormat', 'documentOrLink', 'multiShot',
  'referenceImages', 'referenceVideos', 'referenceAudios',
  'seedAudioLanguage', 'seedAudioClarity',
] as const satisfies readonly (keyof WorkbenchIRCard)[]

/**
 * 「只占位」条目：给了 id、但一个内容字段都没给。语义是**「这张卡放在这个位置，
 * 内容一个字别动」**。
 *
 * 为什么需要它：IR 是声明式的，省略字段回默认值。于是为了给二十张卡重排个序，
 * 调用方必须把二十段完整提示词和素材数组原样搬一遍 —— 而它真正想表达的只有顺序。
 * 有了占位条目，重排的 payload 只剩一串 id。
 *
 * 与「省略字段 = 回默认值」不矛盾，两者按**有没有任何内容字段**分界：
 * 带了内容却漏了几个字段 → 照旧回默认（调用方在声明这张卡的完整形态）；
 * 一个字段都没带 → 占位（调用方没有在声明形态，只是在排位置）。
 *
 * 用 `in` 而不是判 undefined：显式写 `{prompt: undefined}` 也算「带了内容字段」，
 * 那是调用方在明确表达「清空提示词」，不该被静默当成占位。
 */
function isPositionOnlyCard(card: WorkbenchIRCard): boolean {
  return IR_CARD_CONTENT_KEYS.every((key) => !(key in card))
}

function irCardToInput(
  card: WorkbenchIRCard,
  cardById: Map<string, VideoWorkbenchCard>,
  skipped: WorkbenchApplySkip[],
): VideoWorkbenchCardInput {
  return {
    prompt: card.prompt,
    model: card.model,
    resolution: card.resolution,
    ratio: card.ratio,
    duration: card.duration,
    generateAudio: card.generateAudio,
    mode: card.mode,
    // IR 是声明式的:没写 seed 就是「随机」,而不是「沿用旧值」。
    seed: card.seed ?? null,
    webSearch: card.webSearch,
    draft: card.draft === true,
    // 声明式:没写 = 缺省 mp4,而不是「沿用旧值」。updateCard 里 undefined 表示不动、null 才是清掉,
    // 所以没写要落成 null(normalizeSpec 只留 mov)。
    outputFormat: card.outputFormat ?? null,
    // 同样是声明式:没写就是「清掉」,不沿用旧值。
    documentOrLink: card.documentOrLink ?? '',
    // 同样是声明式:没写分镜 = 单镜头。
    multiShot: card.multiShot ?? null,
    referenceImages: resolveMaterials(card.referenceImages, cardById, skipped, card.id),
    referenceVideos: resolveMaterials(card.referenceVideos, cardById, skipped, card.id),
    referenceAudios: resolveMaterials(card.referenceAudios, cardById, skipped, card.id),
    seedAudioLanguage: card.seedAudioLanguage,
    seedAudioClarity: card.seedAudioClarity === true,
  }
}

/** IR 里被认领的一张卡:目标页 + 页内位置 + 新规格。 */
interface CardClaim {
  boardId: string
  index: number
  spec: VideoWorkbenchSpec
  /** IR 带回的按卡并发令牌(缺省表示 IR 没带)。 */
  rev?: number
}

interface BoardSlot {
  board: VideoWorkbenchBoard
  created: boolean
  renamed: boolean
  /** 该页在 IR 里列出的卡,按顺序。`rev` = IR 带回的按卡并发令牌。 */
  claims: Array<{ cardId?: string; spec: VideoWorkbenchSpec; rev?: number }>
}

/**
 * 计算 apply 的完整计划。纯函数:不改 source,不产生副作用。
 *
 * 判定顺序刻意如此 —— 格式 → 版本冲突 → 内容,让 agent 先看到最根本的问题,
 * 而不是在一堆 skip 里翻找「其实是你的 IR 版本不对」。
 */
export function planApplyIR(
  source: WorkbenchIRSource,
  ir: WorkbenchIR,
  opts: WorkbenchApplyOptions = {},
): ApplyPlan {
  const mode = opts.mode ?? 'merge'
  const skipped: WorkbenchApplySkip[] = []
  const now = Date.now()

  if (!ir || typeof ir !== 'object') {
    return reject(source, [{ reason: 'IR 不是对象' }])
  }
  if (ir.irVersion !== WORKBENCH_IR_VERSION) {
    return reject(source, [
      { reason: `不认识的 irVersion: ${String(ir.irVersion)}(当前 ${WORKBENCH_IR_VERSION});请重新 export` },
    ])
  }
  if (!Array.isArray(ir.boards) || ir.boards.length === 0) {
    return reject(source, [{ reason: 'boards 为空:工作台至少要有一页' }])
  }
  // 剧对不上整份拒绝,且不受 force 影响:force 是「明知会盖掉用户改动」的逃生门,
  // 而这里是「写到另一部剧里去了」—— 没有任何一种意图是它。
  if (ir.projectId && ir.projectId !== source.activeProjectId) {
    return reject(
      source,
      [
        {
          reason:
            `这份 IR 属于剧 ${ir.projectId},当前剧是 ${source.activeProjectId}(用户切了剧)。`
            + '请重新 export;若确要改那部剧,先 video_workbench_switch_project。',
        },
      ],
      { reason: 'project-mismatch', expected: ir.projectId, actual: source.activeProjectId },
    )
  }
  // 令牌对不上先看指纹:全工作台一个计数器,隔壁剧里加一张卡它也会 +1。指纹只算
  // 这部剧自己,一致就说明变的是别的剧 —— 这份 IR 的下标位置依然成立,放行。
  const tokenStale = ir.structureRevision !== source.structureRevision
  const signatureHolds =
    typeof ir.structureSignature === 'string'
    && ir.structureSignature === projectStructureSignature(source, source.activeProjectId)
  if (!opts.force && tokenStale && !signatureHolds) {
    return reject(source, [
      {
        reason:
          '卡片集合或位置在你导出之后变过(新增/删除/排序/页操作)。IR 用数组下标表达位置,'
          + '这时候写下去会错位。请重新 export、把改动重做一遍再 apply。',
      },
    ], { expected: ir.structureRevision, actual: source.structureRevision })
  }

  const boardById = new Map(source.boards.map((b) => [b.id, b]))
  const cardById = new Map(source.cards.map((c) => [c.id, c]))

  // ---- 第一遍:解析页,并认领卡片 id ----
  const slots: BoardSlot[] = []
  const claimedBoardIds = new Set<string>()
  const claims = new Map<string, CardClaim>()

  for (const irBoard of ir.boards) {
    const name = (irBoard?.name ?? '').trim()
    if (!name) {
      skipped.push({ ...(irBoard?.id ? { boardId: irBoard.id } : {}), reason: '页名为空,已跳过该页' })
      continue
    }
    let board: VideoWorkbenchBoard
    let created = false
    let renamed = false
    if (irBoard.id) {
      const cur = boardById.get(irBoard.id)
      if (!cur) {
        skipped.push({ boardId: irBoard.id, reason: `页不存在: ${irBoard.id}(想新建就别给 id)` })
        continue
      }
      if (cur.projectId !== source.activeProjectId) {
        skipped.push({ boardId: cur.id, reason: `页 ${cur.id} 属于另一部剧,当前 IR 只作用于当前剧` })
        continue
      }
      if (claimedBoardIds.has(cur.id)) {
        skipped.push({ boardId: cur.id, reason: `IR 里同一个页 id 出现多次: ${cur.id}` })
        continue
      }
      claimedBoardIds.add(cur.id)
      renamed = cur.name !== name
      board = renamed ? { ...cur, name } : cur
    } else {
      // 新建的段归当前剧 —— 一份 IR 永远只描述当前剧的看板(Task 8 再补 projectId 令牌校验)
      board = { id: createId(), projectId: source.activeProjectId, name, order: 0, createdAt: now }
      created = true
    }

    const slot: BoardSlot = { board, created, renamed, claims: [] }
    for (const irCard of Array.isArray(irBoard.cards) ? irBoard.cards : []) {
      if (!irCard || typeof irCard !== 'object') continue
      // 占位条目沿用现卡规格 —— 这样下游 specEquals 判定「没变」，只走重排那条路。
      // 必须在 irCardToInput 之前拦：那个函数会把缺失字段填成默认值，一旦填了就
      // 与「用户真的想清空」无法区分了。
      const positionOnly = Boolean(irCard.id) && isPositionOnlyCard(irCard)
      const current = irCard.id ? cardById.get(irCard.id) : undefined
      const spec = positionOnly && current
        ? normalizeSpec(current)
        : normalizeSpec(irCardToInput(irCard, cardById, skipped))
      if (!irCard.id) {
        slot.claims.push({ spec })
        continue
      }
      if (!cardById.has(irCard.id)) {
        skipped.push({ cardId: irCard.id, reason: `卡片不存在: ${irCard.id}(想新建就别给 id)` })
        continue
      }
      if (claims.has(irCard.id)) {
        skipped.push({ cardId: irCard.id, reason: `IR 里同一张卡出现多次: ${irCard.id}` })
        continue
      }
      claims.set(irCard.id, {
        boardId: board.id,
        index: slot.claims.length,
        spec,
        ...(typeof irCard.rev === 'number' ? { rev: irCard.rev } : {}),
      })
      slot.claims.push({
        cardId: irCard.id,
        spec,
        ...(typeof irCard.rev === 'number' ? { rev: irCard.rev } : {}),
      })
    }
    slots.push(slot)
  }

  if (slots.length === 0) {
    return reject(source, [...skipped, { reason: 'IR 里没有一页可用,拒绝执行(否则会清空工作台)' }])
  }

  // 硬禁「用 apply 批量改提示词」。描述里劝过一轮没用 —— apply 是声明式的,模型很容易
  // 顺手把整板提示词都带上,而那正是最慢、最容易中途崩掉的一条路(整板往返一次,
  // 用户看到的就是右边一直 RUNNING)。新建卡不受限(没有提示词就建不出来);
  // 提示词与现状一致也放行(重排常常原样带上)。force 是并发逃生口,不是绕过工具选择
  // 的后门,所以这条闸不看 force。
  const promptEdits = [...claims.entries()].filter(([id, claim]) => {
    const cur = cardById.get(id)
    // `?? ''`:类型上 prompt 必填,但 IndexedDB 里的老卡可能没这个字段。
    // 不归一化的话 undefined !== '' 会让一次纯重排被误判成「改提示词」而整份拒绝。
    if (cur === undefined || (cur.prompt ?? '') === claim.spec.prompt) return false
    // rev 对不上 = 这份 IR 是旧的,提示词的差异多半是「用户在你导出之后改了」,
    // 而不是「你想改」。那条路已经有按卡 rev 校验兜着(跳过该卡、不覆盖用户的字),
    // 升级成整份拒绝反而会让用户打一个字就废掉一次纯重排 —— 两级令牌当初就是
    // 为了避免这个。force 例外:它跳过 rev 校验,提示词会真的被写下去。
    if (!opts.force && claim.rev !== undefined && (cur.rev ?? 0) !== claim.rev) return false
    return true
  })
  if (promptEdits.length > 0) {
    const ids = promptEdits.map(([id]) => id).join(', ')
    return reject(source, [...skipped, {
      reason:
        `video_workbench_apply 不能改已有卡片的提示词(${promptEdits.length} 张:${ids})。`
        + '改几个词用 video_workbench_patch_prompt;整段重写用 video_workbench_update_task。'
        + 'apply 只负责结构:新建、重排、删除。零写入,看板未改动。',
    }])
  }

  // ---- 页的最终顺序 ----
  // merge:IR 列出的页按 IR 顺序在前,未列出的页保持相对顺序跟在后面。
  // replace:未列出的页连带删除。
  // 只有当前剧的分段参与重排/删除;别的剧的分段(与它们的卡)原样带过,replace 也删不到。
  const slotByBoardId = new Map(slots.map((s) => [s.board.id, s]))
  const foreignBoards = source.boards.filter((b) => b.projectId !== source.activeProjectId)
  const untouchedBoards = source.boards
    .filter((b) => b.projectId === source.activeProjectId && !claimedBoardIds.has(b.id))
    .sort((a, b) => a.order - b.order)
  const orderedOwn = mode === 'replace'
    ? slots.map((s) => s.board)
    : [...slots.map((s) => s.board), ...untouchedBoards]
  const ownBoards = orderedOwn.map((b, i) => (b.order === i ? b : { ...b, order: i }))
  const finalBoards = [...ownBoards, ...foreignBoards]
  const removedBoardIds = mode === 'replace' ? untouchedBoards.map((b) => b.id) : []

  // ---- 第二遍:逐页装卡 ----
  const nextCards: VideoWorkbenchCard[] = []
  const persistCards: VideoWorkbenchCard[] = []
  const createdCards: string[] = []
  const updatedCards: string[] = []
  const movedCards: string[] = []

  /** 位置变了就要重写 order/boardId,顺带记账。 */
  const placeExisting = (cur: VideoWorkbenchCard, boardId: string, index: number): VideoWorkbenchCard => {
    if (cur.boardId === boardId && cur.order === index) return cur
    movedCards.push(cur.id)
    const next = { ...cur, boardId, order: index }
    persistCards.push(next)
    return next
  }

  for (const board of finalBoards) {
    const slot = slotByBoardId.get(board.id)
    let index = 0

    if (slot) {
      for (const claim of slot.claims) {
        if (!claim.cardId) {
          const next: VideoWorkbenchCard = {
            id: createId(),
            boardId: board.id,
            order: index,
            status: 'draft',
            createdAt: now,
            updatedAt: now,
            rev: 0,
            ...claim.spec,
          }
          createdCards.push(next.id)
          persistCards.push(next)
          nextCards.push(next)
          index += 1
          continue
        }
        const cur = cardById.get(claim.cardId)!
        const specChanged = !specEquals(cur, claim.spec)
        if (specChanged && isActiveStatus(cur.status)) {
          // 提交上去的参数已经定格,改了也不会影响正在渲染的这一轮 —— 静默改掉
          // 反而会让卡片显示的规格和实际产出的视频对不上。位置照样能动。
          skipped.push({
            cardId: cur.id,
            reason: '卡片正在生成,规格已定格不可改(位置改动已生效)',
          })
          nextCards.push(placeExisting(cur, board.id, index))
          index += 1
          continue
        }
        if (!specChanged) {
          nextCards.push(placeExisting(cur, board.id, index))
          index += 1
          continue
        }
        // 按卡并发校验:只有这张卡被改过才跳过这张,其余卡照写。整份拒绝留给
        // 结构变动 —— 用户在一张卡里打字不该让 agent 对另外四十九张的回写作废。
        if (!opts.force && claim.rev !== undefined && (cur.rev ?? 0) !== claim.rev) {
          const drifted = describeSpecDrift(cur, claim.spec)
          skipped.push({
            cardId: cur.id,
            reason:
              `这张卡在你导出之后被用户改过(当前 rev=${cur.rev ?? 0},你带回的是 ${claim.rev});`
              + '规格改动已跳过,位置改动已生效。'
              + (drifted ? `对不上的字段:${drifted}。` : '规格字段本身一致,差的只是版本号。')
              + '注意这里只说「哪几个对不上」,分不清是你改的还是用户改的——那要你自己对照'
              + '`current` 判断:时长/模型这类变了就按新值重写你那份再发一次;提示词被整个'
              + '换过就先问用户,别把人家刚写的覆盖掉。'
              + '确认要覆盖时,把 `current.rev` 抄进这张卡的 `rev` 重发即可(不必重新 export 整板)。',
            // 带上现场值,省掉「为了看用户改了什么再 export 一次」那趟往返。
            current: {
              prompt: cur.prompt,
              model: cur.model,
              resolution: cur.resolution,
              ratio: cur.ratio,
              duration: cur.duration,
              rev: cur.rev ?? 0,
            },
          })
          nextCards.push(placeExisting(cur, board.id, index))
          index += 1
          continue
        }
        // seed / multiShot 是「没有就不出现键」的规格字段:先摘掉再铺新规格,IR 没写 seed
        // 才能真的清成随机、没写 multiShot(或写 off)才能真的退回单镜头,而不是被 cur 的旧值顶回来。
        // outputFormat 同理:没写 = 回到缺省 mp4,不能被 cur 的 mov 顶回来。
        const {
          seed: _dropped,
          multiShot: _droppedMultiShot,
          outputFormat: _droppedOutputFormat,
          ...rest
        } = cur
        const next: VideoWorkbenchCard = {
          ...rest,
          ...claim.spec,
          boardId: board.id,
          order: index,
          updatedAt: now,
          // 规格变了就 bump —— 让任何还攥着旧 rev 的 IR 后续撞上这一张。
          rev: (cur.rev ?? 0) + 1,
        }
        updatedCards.push(cur.id)
        if (cur.boardId !== board.id || cur.order !== index) movedCards.push(cur.id)
        persistCards.push(next)
        nextCards.push(next)
        index += 1
      }
    }

    // 该页里 IR 没提到的卡:merge 保留(跟在列出的卡后面,保持相对顺序);
    // replace 下这些卡要被删,除外情况在下面统一处理。
    const keepLeftovers = mode === 'merge' || !slot
    if (keepLeftovers) {
      const leftovers = source.cards
        .filter((c) => c.boardId === board.id && !claims.has(c.id))
        .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
      for (const cur of leftovers) {
        nextCards.push(placeExisting(cur, board.id, index))
        index += 1
      }
    }
  }

  // ---- 被丢下的卡 ----
  const keptIds = new Set(nextCards.map((c) => c.id))
  const removedCardIds: string[] = []
  const orphanInFlight: VideoWorkbenchCard[] = []
  for (const cur of source.cards) {
    if (keptIds.has(cur.id)) continue
    if (isActiveStatus(cur.status)) {
      // 正在跑的任务绝不因为一次 apply 消失 —— 上游还在扣费,用户得看得见它。
      skipped.push({ cardId: cur.id, reason: '卡片正在生成,拒绝删除(已保留在页面上)' })
      orphanInFlight.push(cur)
      continue
    }
    // 走到这里只有两种情况:IR 没列这张卡(replace 模式)、或它的页被删了。
    // 两者都是删。
    removedCardIds.push(cur.id)
  }
  // 在飞的孤儿卡归到当前剧第一段末尾(它原来的段可能已经被删掉了)。
  if (orphanInFlight.length > 0) {
    const host = ownBoards[0].id
    let index = nextCards.filter((c) => c.boardId === host).length
    for (const cur of orphanInFlight) {
      nextCards.push(placeExisting(cur, host, index))
      index += 1
    }
  }

  // ---- activeBoardId(只在当前剧的分段里选) ----
  const ownBoardIds = new Set(ownBoards.map((b) => b.id))
  const activeBoardId =
    ir.activeBoardId && ownBoardIds.has(ir.activeBoardId)
      ? ir.activeBoardId
      : ownBoardIds.has(source.activeBoardId)
        ? source.activeBoardId
        : ownBoards[0].id

  const createdBoards = slots.filter((s) => s.created).map((s) => s.board.id)
  const renamedBoards = slots.filter((s) => s.renamed).map((s) => s.board.id)
  const boardsToPersist = finalBoards.filter((b) => {
    const prev = boardById.get(b.id)
    return !prev || prev.name !== b.name || prev.order !== b.order
  })

  // 结构变动 = 卡片集合/位置/页本身变了 —— 只有这些会让 IR 里「数组下标即位置」
  // 的表达失效,所以只有这些 bump 整份令牌。改一张卡的规格不算。
  //
  // 改页名严格说不影响位置计划,但仍算结构变动:页操作很稀少(用户不会像敲提示词
  // 那样一边改页名一边让 agent 干活),这点悲观换来「不会静默把用户刚改的页名
  // 覆盖回去」,划得来。
  const structureChanged =
    createdBoards.length > 0
    || renamedBoards.length > 0
    || removedBoardIds.length > 0
    || boardsToPersist.length > 0
    || createdCards.length > 0
    || movedCards.length > 0
    || removedCardIds.length > 0

  // 什么都没变就不 bump 版本号 —— 重复 apply 同一份 IR 不该让 agent 手里的
  // 令牌失效。
  const changed = structureChanged || updatedCards.length > 0 || activeBoardId !== source.activeBoardId
  const revision = changed ? source.revision + 1 : source.revision
  const structureRevision = structureChanged
    ? source.structureRevision + 1
    : source.structureRevision

  return {
    result: {
      ok: true,
      boards: { created: createdBoards, renamed: renamedBoards, removed: removedBoardIds },
      cards: {
        created: createdCards,
        updated: updatedCards,
        moved: [...new Set(movedCards)],
        removed: removedCardIds,
      },
      skipped,
      structureRevision,
    },
    next: { boards: finalBoards, cards: nextCards, activeBoardId, revision, structureRevision },
    persist: {
      cards: persistCards,
      removeCardIds: removedCardIds,
      boards: boardsToPersist,
      removeBoardIds: removedBoardIds,
    },
  }
}
