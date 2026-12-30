// src/renderer/src/features/video-workbench/cardSpec.ts
/**
 * 工作台卡片的纯规格逻辑:输入归一化、素材封装、页内 order 压实。
 *
 * 从 store.ts 抽出来是为了打断循环依赖 —— 看板 IR(workbenchIR.ts)要复用
 * 这些归一化规则才能保证「IR 写进去的值」与「UI 填进去的值」经过同一道闸,
 * 而 store.ts 又要引 IR 的 plan 函数。两边都只依赖这里,谁也不依赖谁。
 *
 * 这里的函数全部无副作用、不碰 store、不碰 IndexedDB。
 */

import type {
  VideoWorkbenchBoard,
  VideoWorkbenchCard,
  VideoWorkbenchCardInput,
  VideoWorkbenchCardStatus,
  VideoWorkbenchMaterial,
  VideoWorkbenchMode,
  VideoWorkbenchSpec,
} from '../../../../types/videoWorkbench'
import { DEFAULT_PROJECT_ID } from '../../../../types/videoWorkbench'
import type { SeedanceModelAlias, VideoBillingSource, VideoResolution } from '../../../../types/seedance'
import { capabilitiesFor, coerceVideoOutputFormat, resolutionsFor } from '../../../../types/seedance'
import { WORKBENCH_MODES } from './modes'
import { normalizeSeedAudio15Language } from '../../../../shared/seedAudio15'
import { coerceDocumentOrLink, serializeDocumentOrLink } from '../../../../shared/wan3Document'
import type { KlingMultiShot } from '../../../../types/klingMultiShot'
import {
  coerceKlingMultiShot,
  fitKlingShotsToDuration,
  klingMultiShotEquals,
} from '../../../../types/klingMultiShot'

/**
 * 值不在这个模型的支持集里就退回默认值。
 *
 * 退回而不是报错：切模型是个随手动作，为此弹一个错误对话框太重；但**留着**
 * 一个必被上游拒的值更糟 —— 用户要等一次网络往返才看到失败，而且失败信息里
 * 不会提「因为你换了模型」。
 */
function clampToSupported<T extends string>(
  value: T | undefined,
  supported: readonly string[],
  fallback: T,
): T {
  return value && supported.includes(value) ? value : fallback
}

/**
 * 卡片没指定 / 指定的画幅不被支持时回落到哪个 —— 读能力表的 `defaultRatio`。
 *
 * 万相的官方默认是 `adaptive`（跟随素材）,Seedance 与可灵是 16:9。曾经靠「ratios 里有没有
 * adaptive」推,可灵也有 adaptive(给了首帧才有东西可跟随),推出来的默认值就错了。
 */
function defaultRatioFor(model: SeedanceModelAlias): VideoWorkbenchSpec['ratio'] {
  return capabilitiesFor(model).defaultRatio as VideoWorkbenchSpec['ratio']
}

/** 卡片时长的缺省秒数;智能时长(-1)在不收它的模型上也退回它。 */
const DEFAULT_FIXED_DURATION = 5

/**
 * 没指定模式时,这个模型默认用哪个。
 *
 * 绝大多数模型默认「全能参考」;可灵 4.0 没有它(带参考图 / 参考视频的角色网关会回「需要
 * Omni」),就按已有的参考图张数退到 文生 / 首帧 / 首尾帧。能力表 `modes` 为空的模型
 * (深度捕捉,不进工作台)原样返回全能参考,与改动前一致。
 */
export function defaultModeFor(model: SeedanceModelAlias, referenceImageCount = 0): VideoWorkbenchMode {
  const { modes } = capabilitiesFor(model)
  if (modes.length === 0 || modes.includes('multimodal_ref')) return 'multimodal_ref'
  // 海螺同时支持首尾帧和多参考图，未明确指定首尾帧时不要改变参考图的角色。
  // 可灵 4.5 与网页端同口径：1–2 张仍当首帧 / 首尾帧，超过 2 张才走图片参考。
  const minReferences = model === 'kling45' ? 3 : 1
  if (referenceImageCount >= minReferences && modes.includes('reference_images')) return 'reference_images'
  const wanted: VideoWorkbenchMode =
    referenceImageCount >= 2 ? 'first_last_frame' : referenceImageCount === 1 ? 'first_frame' : 'text2video'
  return modes.includes(wanted) ? wanted : (modes[0] as VideoWorkbenchMode)
}

/**
 * 换模型后,把**一定会被拒**的模式 / 时长就地收敛到新模型的合法值。
 *
 * 只管两件事,都是「不收敛就必然提交失败、且用户没做错任何事」的:
 *   - 模式不在新模型的 `modes` 里(全能参考切到可灵 4.0)→ {@link defaultModeFor};
 *   - 智能时长(-1)切到不收它的模型(可灵)→ 5 秒。「编辑视频」的锁定 -1 不算 —— 它是上游
 *     `taskMode=edit` 的固定值,不是用户选的。
 *
 * **不**收敛越界秒数(30 → 15):那条有 `canStart` 的明文提示,悄悄改比报错更糟。
 * 只在**换模型**时调用;用户在同一个模型上显式选的值,错了由 `canStart` 说明原因。
 */
export function conformToModel(spec: {
  model: SeedanceModelAlias
  mode: VideoWorkbenchMode
  duration: number
  referenceImages: readonly unknown[]
}): { mode: VideoWorkbenchMode; duration: number } {
  const caps = capabilitiesFor(spec.model)
  const mode =
    caps.modes.length === 0 || caps.modes.includes(spec.mode)
      ? spec.mode
      : defaultModeFor(spec.model, spec.referenceImages.length)
  const duration =
    spec.duration === -1 && !caps.smartDuration && mode !== 'edit_video'
      ? DEFAULT_FIXED_DURATION
      : spec.duration
  return { mode, duration }
}

/**
 * 分镜跟着模型 / 总时长走:
 *   - 模型不收分镜(Seedance / 万相)→ 丢掉 —— 留着只会让卡片显示一个不会发出去的分镜;
 *   - 自定义分镜 + 总时长是整数 → 把各镜头时长按比例对齐到总时长(描述保留),已对得上就原样返回同一个引用;
 *   - 智能分镜 / 总时长不是整数(-1)→ 原样。
 *
 * 只在**换模型 / 改总时长**时调用。提示词逐字符 updateCard 不能调它:用户正在手填镜头时长、
 * 合计暂时对不上,这时候悄悄改他的数,比 canStart 明说「差几秒」更糟。
 */
export function conformMultiShot(
  model: SeedanceModelAlias,
  duration: number,
  multiShot: KlingMultiShot | undefined,
): KlingMultiShot | undefined {
  if (!multiShot || !capabilitiesFor(model).multiShot) return undefined
  if (multiShot.type === 'intelligence') return multiShot
  if (!Number.isInteger(duration) || duration <= 0) return multiShot
  const fitted = fitKlingShotsToDuration(multiShot.shots, duration)
  return fitted === multiShot.shots ? multiShot : { type: 'customize', shots: fitted }
}

// 素材条数上限没有「与模型无关」的版本 —— 2.0 家族 9/3/3、2.5 是 30/10/10。
// 这里曾摆着一组 MAX_REFERENCE_* 常量「给不知道模型的旧调用点用」,结果 2.5 接进来
// 之后正是这些默认值在背地里把第 10 张图切掉:界面按能力表显示 9/30,落 state 那一刀
// 却按 9 切。上限只有一个来源 —— {@link materialLimitFor}，必须带模型。

export type MaterialKind = 'referenceImages' | 'referenceVideos' | 'referenceAudios'

export const MATERIAL_KINDS = [
  'referenceImages',
  'referenceVideos',
  'referenceAudios',
] as const satisfies readonly MaterialKind[]

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const ID_LENGTH = 10

/**
 * 卡片 / 分段 / 剧的 id:10 位 base36(约 52 bit)。
 *
 * 之前是 randomUUID —— 36 字符,而这些 id 会随每次 status / export 成批进模型上下文,
 * 一张卡的 id 比它截断后的提示词还长;Anthropic 实测长随机 id 还会拉低模型对 id 的
 * 复述精度。id 只是不透明句柄,老数据里的 UUID 照旧可用,不迁移。
 *
 * 52 bit 对单机工作台绝对够(一万张卡的碰撞概率 ~1e-8),但不要在跨用户的全局
 * 命名空间里复用这个函数。
 */
export function createId(): string {
  const bytes = new Uint8Array(ID_LENGTH)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < ID_LENGTH; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  // 36 不整除 256,取模会让 0–27 略多出现(概率偏 ~1/256),对唯一性无影响。
  let out = ''
  for (let i = 0; i < ID_LENGTH; i += 1) out += ID_ALPHABET[bytes[i] % 36]
  return out
}

/** 字符串源 → Material(展示名从路径/URL 猜)。 */
export function toMaterial(src: string | VideoWorkbenchMaterial): VideoWorkbenchMaterial {
  if (typeof src !== 'string') return src
  if (src.startsWith('data:')) return { name: '(内嵌素材)', src }
  if (src.startsWith('asset://')) return { name: `素材库 ${src.slice(8, 20)}…`, src }
  const clean = src.split(/[?#]/)[0]
  const base = clean.split(/[\\/]/).pop() || src.slice(0, 32)
  return { name: base, src }
}

/** 归一化 mode 输入(未知值回退全能参考)。 */
export function normalizeMode(mode: unknown): VideoWorkbenchMode {
  return (WORKBENCH_MODES.find((m) => m.value === mode)?.value ?? 'multimodal_ref') as VideoWorkbenchMode
}

/**
 * seed 归一化:非法/负数 → undefined(随机)。
 *
 * null 必须走 undefined 分支 —— `Number(null)` 是 0,不显式挡掉的话「清除种子」
 * 会变成「种子锁定为 0」,而 0 是合法种子,结果是每次生成都复现同一帧。
 */
export function normalizeSeed(seed: unknown): number | undefined {
  if (seed === null || seed === undefined) return undefined
  const n = Number(seed)
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.min(4294967295, Math.round(n))
}

/**
 * 时长归一化:-1 = 智能时长(模型自动决定,文档 8.1);其余按**该模型**的区间
 * 收敛(2.0 家族 4–15,2.5 4–30);非法回退 5。
 *
 * 区间必须跟模型走 —— 写死 15 会把用户在 2.5 上选的 30 秒在**建卡那一刻**就
 * 悄悄夹成 15,卡片显示 15、成片也 15,没有任何报错说明发生过什么。
 */
export function normalizeDuration(value: unknown, model: SeedanceModelAlias = '2.0'): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 5
  if (n === -1) return -1
  const { min, max } = capabilitiesFor(model).duration
  return Math.min(max, Math.max(min, Math.round(n)))
}

/**
 * 「编辑视频」锁死智能时长。
 *
 * 上游 `taskMode="edit"` 的时长固定为 -1,给任何固定秒数都会被
 * `validateSeedanceRequest` 拒(types/seedance.ts)。所以固定秒数在这个模式下
 * **不是一个可选项** —— 让它选得出来、只在提交时报错,等于摆一个必踩的坑。
 *
 * 只锁 edit:`extend`(延长视频)上游没有这条限制,它的秒数是真能指定的。
 */
export function lockDurationForMode(mode: VideoWorkbenchMode, duration: number): number {
  return mode === 'edit_video' ? -1 : duration
}

/** 该模型下某类素材的条数上限（2.5 是 30/10/10，2.0 家族 9/3/3）。 */
export function materialLimitFor(kind: MaterialKind, model: SeedanceModelAlias = '2.0'): number {
  const caps = capabilitiesFor(model)
  return kind === 'referenceImages'
    ? caps.maxImages
    : kind === 'referenceVideos'
      ? caps.maxVideos
      : caps.maxAudios
}

export function clampMaterials(
  list: VideoWorkbenchMaterial[],
  kind: MaterialKind,
  model: SeedanceModelAlias = '2.0',
): VideoWorkbenchMaterial[] {
  return list.slice(0, materialLimitFor(kind, model))
}

/**
 * CardInput → 完整规格,缺省补 Seedance 默认值。
 *
 * 「声明式」的关键:返回的一定是**完整**规格,缺省字段用默认值而不是留空。
 * 所以看板 IR 可以拿它的返回值整块替换旧规格 —— IR 里没写 seed 就等于「用
 * 随机种子」,而不是「沿用上次那个种子」。
 */
/**
 * 没写分辨率时的缺省档。大多数模型仍是 720p。
 * 可灵 4.5 没有 720p，缺省落到 1080p，否则新卡一建出来就不能生成。
 * 调用方显式写了的档位不经过这里。
 */
export function defaultResolutionFor(model: SeedanceModelAlias, billing?: VideoBillingSource): VideoResolution {
  const legal = resolutionsFor(model, billing)
  if (legal.includes('720p')) return '720p'
  if (legal.includes('768p')) return '768p'
  if (legal.includes('1080p')) return '1080p'
  return (legal[0] ?? '720p') as VideoResolution
}

export function normalizeSpec(input: VideoWorkbenchCardInput): VideoWorkbenchSpec {
  const seed = normalizeSeed(input.seed)
  const model = input.model ?? '2.0'
  // 没给模式才按模型能力选默认;给了就原样归一(给错的由 canStart 说明原因,别悄悄改成别的)。
  const mode =
    input.mode === undefined
      ? defaultModeFor(model, (input.referenceImages ?? []).length)
      : normalizeMode(input.mode)
  return {
    prompt: input.prompt ?? '',
    model,
    // 显式写了的档位不收敛：不支持的组合由 `canStart` 说明原因。
    // 没写时才用该模型的缺省档（可灵 4.5 没有 720p）。
    resolution: input.resolution ?? defaultResolutionFor(model),
    // 画幅则必须收敛，因为它没有那层 canStart 检查，而且 `<select>` 的 value
    // 落在选项之外时会渲染成**空白** —— 用户看到的是一个没有值的下拉框。
    ratio: clampToSupported(input.ratio, capabilitiesFor(model).ratios, defaultRatioFor(model)),
    duration: lockDurationForMode(mode, normalizeDuration(input.duration ?? DEFAULT_FIXED_DURATION, model)),
    generateAudio: input.generateAudio !== false,
    mode,
    ...(seed !== undefined ? { seed } : {}),
    webSearch: input.webSearch !== false,
    // 同 seed:只在开着时出现,关掉就是没有这个键(与「从未开过」不可区分才对)。
    ...(input.draft === true ? { draft: true } : {}),
    // 输出封装:只记非缺省的 mov(mp4 = 不带字段 = 缺省),这样「显式选了 mp4」与「没选」不会被当成两种规格。
    ...(coerceVideoOutputFormat(input.outputFormat) === 'mov' ? { outputFormat: 'mov' as const } : {}),
    // 归一成序列化形态:UI 写 JSON、MCP 写裸 URL,两种都认(coerce)。
    // 认不出的(坏数据/手改过的持久化)当没设置,而不是原样留着等提交时才炸。
    ...(() => {
      const doc = coerceDocumentOrLink(input.documentOrLink)
      return doc ? { documentOrLink: serializeDocumentOrLink(doc) } : {}
    })(),
    // 分镜:只有收它的模型(可灵)留;认不出 / off / 其它模型都当没设置。镜头时长之和对不上也**不**在这里
    // 修 —— IR 里写错了由 canStart 明说,悄悄改成别的数比报错更糟。
    ...(() => {
      const multiShot = capabilitiesFor(model).multiShot ? coerceKlingMultiShot(input.multiShot) : null
      return multiShot ? { multiShot } : {}
    })(),
    referenceImages: clampMaterials((input.referenceImages ?? []).map(toMaterial), 'referenceImages', model),
    referenceVideos: clampMaterials((input.referenceVideos ?? []).map(toMaterial), 'referenceVideos', model),
    referenceAudios: clampMaterials((input.referenceAudios ?? []).map(toMaterial), 'referenceAudios', model),
    // 翻配语言只在不是中文时留下。中文是缺省，和「没设过」是同一张卡。
    ...(normalizeSeedAudio15Language(input.seedAudioLanguage) !== 'zh'
      ? { seedAudioLanguage: normalizeSeedAudio15Language(input.seedAudioLanguage) }
      : {}),
    ...(input.seedAudioClarity === true ? { seedAudioClarity: true } : {}),
  }
}

/** CardInput → 新卡片(缺省用 Seedance 默认规格;boardId 缺省由 addCards 填当前页)。 */
export function buildCard(
  input: VideoWorkbenchCardInput,
  order: number,
  boardId?: string,
): VideoWorkbenchCard {
  const now = Date.now()
  return {
    id: createId(),
    ...(boardId ? { boardId } : {}),
    order,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    rev: 0,
    // 幂等键只在建卡时落下(见 VideoWorkbenchCard.clientRef);空白当作没给。
    ...(typeof input.clientRef === 'string' && input.clientRef.trim()
      ? { clientRef: input.clientRef.trim() }
      : {}),
    ...normalizeSpec(input),
  }
}

/**
 * 从已归一化的卡片里取出规格部分（丢掉运行时字段）。
 *
 * `seed` 只在有值时出现 —— 展开到旧卡片上时才能真正「清掉种子」,
 * 写成 `seed: undefined` 会在对象上留一个 undefined 键,落到 IndexedDB 后
 * 与「从未设过种子」不可区分。
 */
export function pickSpec(spec: VideoWorkbenchSpec): VideoWorkbenchSpec {
  return {
    prompt: spec.prompt,
    model: spec.model,
    resolution: spec.resolution,
    ratio: spec.ratio,
    duration: spec.duration,
    generateAudio: spec.generateAudio,
    mode: spec.mode,
    ...(spec.seed !== undefined ? { seed: spec.seed } : {}),
    webSearch: spec.webSearch,
    ...(spec.draft ? { draft: true } : {}),
    ...(spec.outputFormat === 'mov' ? { outputFormat: 'mov' as const } : {}),
    ...(spec.documentOrLink ? { documentOrLink: spec.documentOrLink } : {}),
    ...(spec.multiShot ? { multiShot: spec.multiShot } : {}),
    referenceImages: spec.referenceImages,
    referenceVideos: spec.referenceVideos,
    referenceAudios: spec.referenceAudios,
    ...(spec.seedAudioLanguage && spec.seedAudioLanguage !== 'zh'
      ? { seedAudioLanguage: spec.seedAudioLanguage }
      : {}),
    ...(spec.seedAudioClarity ? { seedAudioClarity: true } : {}),
  }
}

function materialsEqual(a: VideoWorkbenchMaterial[], b: VideoWorkbenchMaterial[]): boolean {
  if (a.length !== b.length) return false
  return a.every((m, i) => m.src === b[i].src && m.name === b[i].name)
}

/**
 * 规格等值比较 —— 看板 IR 与撤销栈共用。
 *
 * 两处都靠它判断「这张卡真的变了吗」来决定是否落盘,两份实现一旦漂移,
 * 就会出现「IR 认为没变、撤销认为变了」这类只在特定字段上复现的怪账。
 */
export function specEquals(a: VideoWorkbenchSpec, b: VideoWorkbenchSpec): boolean {
  return (
    a.prompt === b.prompt
    && a.model === b.model
    && a.resolution === b.resolution
    && a.ratio === b.ratio
    && a.duration === b.duration
    && a.generateAudio === b.generateAudio
    && a.mode === b.mode
    && a.seed === b.seed
    && a.webSearch === b.webSearch
    && (a.draft === true) === (b.draft === true)
    && (a.outputFormat === 'mov') === (b.outputFormat === 'mov')
    // 序列化字符串直接比:同一个槽位值序列化结果稳定(字段顺序由 serialize 固定)。
    && (a.documentOrLink ?? '') === (b.documentOrLink ?? '')
    && klingMultiShotEquals(a.multiShot, b.multiShot)
    && materialsEqual(a.referenceImages, b.referenceImages)
    && materialsEqual(a.referenceVideos, b.referenceVideos)
    && materialsEqual(a.referenceAudios, b.referenceAudios)
    && (a.seedAudioLanguage ?? 'zh') === (b.seedAudioLanguage ?? 'zh')
    && (a.seedAudioClarity === true) === (b.seedAudioClarity === true)
  )
}

/** 任务仍在飞（可取消、需要重启对账、规格定格不可改）的状态集合。 */
export function isActiveStatus(status: VideoWorkbenchCardStatus): boolean {
  return status === 'preparing' || status === 'queued' || status === 'running'
}

/** 页内 order 压实(只动指定页的卡,其他页原样)。 */
export function reorderBoard(
  cards: VideoWorkbenchCard[],
  boardId: string | undefined,
): VideoWorkbenchCard[] {
  let i = 0
  return cards.map((c) => {
    if (c.boardId !== boardId) return c
    const next = c.order === i ? c : { ...c, order: i }
    i += 1
    return next
  })
}

export function createDefaultBoard(order = 0, name?: string, projectId = DEFAULT_PROJECT_ID): VideoWorkbenchBoard {
  return { id: createId(), projectId, name: name ?? `页面 ${order + 1}`, order, createdAt: Date.now() }
}
