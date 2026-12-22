// Seedance 视频生成计费估算 —— 文档 9.2 官方价格表(2026-07-22 口径)。
// 费用 = completion_tokens / 1_000_000 × 单价;单价按 模型 × 分辨率档 × 是否含视频输入。

import {
  isBaiduContentVideoModel, isBaiduVideoModel,
  type BaiduContentVideoModel, type BaiduVideoModel, type SeedanceDraftFinalResolution, type SeedanceModelAlias, type VideoResolution,
} from '../../../../types/seedance'
import { runResolution } from './seedanceDraft'

/**
 * 按 token 计费的模型不适用时的标记。
 *
 * 万相 3.0 是**按秒**计费的（官方刊例 480P/720P/1080P = ¥0.3/0.6/1.2 每秒），
 * 它的 task 压根不回传 `completion_tokens`，套不进这张表。这里不填一个假数字
 * 蒙混 —— 那会让界面显示一个凭空捏造的价格，比不显示糟得多。
 *
 * 用显式标记而不是把表改成 `Partial`，是为了保住穷尽性：下一个按 token 计费的
 * 模型漏填时仍然编译报错，而不是悄悄拿不到价。
 */
const NOT_TOKEN_BILLED = 'not-token-billed' as const

type TokenPriceTier = { noVideo: number; withVideo: number }
type TokenPriceEntry =
  | { standard: TokenPriceTier; fhd?: TokenPriceTier }
  | { cny: Partial<Record<VideoResolution, TokenPriceTier>> }
  | typeof NOT_TOKEN_BILLED

/** 每百万 token 刊例。旧表用美元，2.6 按网关人民币原价分档，汇总时保留币种。 */
const PRICE_TABLE: Record<Exclude<SeedanceModelAlias, BaiduVideoModel>, TokenPriceEntry> = {
  '2.0': {
    standard: { noVideo: 7.0, withVideo: 4.3 },
    fhd: { noVideo: 7.7, withVideo: 4.7 },
  },
  '2.0-fast': {
    standard: { noVideo: 5.6, withVideo: 3.3 },
  },
  '2.0-mini': {
    standard: { noVideo: 3.5, withVideo: 2.1 },
  },
  // 2.5 没有 fhd 档（自填 Key 直连只支持 480p/720p，文档 2.2.1；平台余额新开的 1080p / 4k
  // 价目表里没有，估价一律返回 null、汇总记「估不出」），所以只填 standard。
  // 注意它的价差方向和 2.0 家族不同：不含视频比 2.0 更贵、含视频反而更便宜
  // （文档 9.2：$10.70 / $6.40，对 2.0 的 $7.0 / $4.3）。
  '2.5': {
    standard: { noVideo: 10.7, withVideo: 6.4 },
  },
  // 2.5 Flash:官方单价 ¥46 / 百万 token(不含视频输入)、¥28(含视频输入),480p / 720p 同价
  // (Miau 网关接入说明 2026-11-16 §2.3),恰好与 2.0 满血同价 —— 所以这里照 2.0 的美元口径填
  // (¥46 ≈ $7.0、¥28 ≈ $4.3)。没有 fhd 档:Flash 没有 1080p。
  // 这和上面各行一样是**估算**,不是账单:网关按 `ModelRatio` 结算,以网关扣费为准。
  '2.5-flash': {
    standard: { noVideo: 7.0, withVideo: 4.3 },
  },
  // new-api 080707958, relay/channel/task/doubao/constants.go。Flash 1080p 含视频为 13。
  '2.6': {
    cny: {
      '720p': { noVideo: 70, withVideo: 42 },
      '1080p': { noVideo: 77, withVideo: 46 },
      '4k': { noVideo: 31, withVideo: 19 },
    },
  },
  '2.6-flash': {
    cny: {
      '720p': { noVideo: 49, withVideo: 30 },
      '1080p': { noVideo: 55, withVideo: 13 },
    },
  },
  // Roneyun-cn 渠道:按 token 计费,单价与方舟刊例相同,所以逐行照同名火山模型填。
  // 出处(2026-11-17):
  //   - 生产 `/api/pricing`:cn-seedance-2.0 / -fast / -mini / 2.5 的 model_ratio = 23 / 18.5 / 11.5 / 35,
  //     即 ¥46 / 37 / 23 / 70 每百万 token(不含视频输入),与上面火山各行的美元口径是同一档;
  //   - 网关价目表(new-api #203 `doubao/constants.go`):含视频输入 28 / 22 / 14 / 42,1080p 档 2.0 为 51 / 31。
  //   - 实测结算:一次 cn-seedance-2.0-mini / 480p / 4 秒任务,completion_tokens 40594 × 11.5 × 分组倍率 1
  //     = 466831 额度,与日志里的 quota 逐位相等。
  // 同样是**估算**,以网关扣费为准。cn-2.0 的 1080p 价目页没列(网关沿用方舟刊例作保守估计),
  // cn-2.5 的 1080p / 4k 同火山 2.5 一样不在这里出价。
  'cn-seedance-2.0': {
    standard: { noVideo: 7.0, withVideo: 4.3 },
    fhd: { noVideo: 7.7, withVideo: 4.7 },
  },
  'cn-seedance-2.0-fast': {
    standard: { noVideo: 5.6, withVideo: 3.3 },
  },
  'cn-seedance-2.0-mini': {
    standard: { noVideo: 3.5, withVideo: 2.1 },
  },
  'cn-seedance-2.5': {
    standard: { noVideo: 10.7, withVideo: 6.4 },
  },
  // apihk 渠道:按 token 计费,美元口径取 apihk 价目(2026-11-30 用 apihk 账号只读读到)。网关按这份成本
  // ×7 折人民币结算(`tiered_expr`,生产 / 测试同一份表达式),所以这里同样只是**估算**,以网关扣费为准。
  // 2.5 有 1080p 档(11.7 / 7.0);2.0 的 4k apihk 只写了 4 / 2.4,疑似配错,网关按 1080p 价收,这里不出价。
  'dreamina-seedance-2-0': {
    standard: { noVideo: 7.0, withVideo: 4.3 },
    fhd: { noVideo: 7.7, withVideo: 4.7 },
  },
  'dreamina-seedance-2-0-fast': {
    standard: { noVideo: 5.6, withVideo: 3.3 },
  },
  'dreamina-seedance-2-0-mini': {
    standard: { noVideo: 3.5, withVideo: 2.1 },
  },
  'dreamina-seedance-2-5': {
    standard: { noVideo: 10.7, withVideo: 6.4 },
    fhd: { noVideo: 11.7, withVideo: 7.0 },
  },
  'dreamina-seedance-2-5-flash': {
    standard: { noVideo: 7.0, withVideo: 4.3 },
  },
  // 按秒计费，走 CNY_PER_SECOND 那条路，不在这张表里出价。
  wan3: NOT_TOKEN_BILLED,
  'wan3-prime': NOT_TOKEN_BILLED,
  happywan: NOT_TOKEN_BILLED,
  'happywan-prime': NOT_TOKEN_BILLED,
  // 深度捕捉:网关按次收费(每次一个固定价,各分辨率同价),既没有 completion_tokens,
  // 也没有「秒」可乘 —— 所以既不在这张表出价,也**不走**下面的每秒单价(见
  // `unitPriceCnyPerSecond` 的显式白名单)。不显示一个编出来的价,比显示错价好。
  depth: NOT_TOKEN_BILLED,
  // 可灵:按秒计费(见下面 `klingCnyPerSecond`),不回传 token。
  kling4: NOT_TOKEN_BILLED,
  'kling4-omni': NOT_TOKEN_BILLED,
  // 可灵 4.5 Preview：按秒，但不是上面那张 4.0 倍率表（480p ¥0.40 / 1080p ¥1.50）。
  kling45: NOT_TOKEN_BILLED,
  // Seed Audio 按分钟计费，单价随模式变。这里不编一个数。
  'seed-audio-1.5': NOT_TOKEN_BILLED,
}

/**
 * ¥ / 秒。万相 3.0 官方刊例（480P / 720P / 1080P）。
 *
 * **刻意不换算成美元。** 汇率是会变的外部量，写死一个就是把「今天的汇率」冻进
 * 代码，而没有任何东西会提醒我们它已经过时；用户看到的会是一个既不是账单、
 * 也说不清哪天口径的数。所以两种货币各算各的、各显示各的 —— 界面上多一个符号，
 * 好过一个看起来精确的错数。
 */
const CNY_PER_SECOND: Record<string, number> = {
  '480p': 0.3,
  '720p': 0.6,
  '1080p': 1.2,
}

/**
 * Prime 相对标准档的倍率。
 *
 * **不是刊例价,是网关实测比值。** 2026-08-31 拉 `/api/pricing`:`wan3.0-video`
 * 的 `model_price` 为 0.6、`wan3.0-video-prime` 为 0.8,两者 `quota_type` 都是 1
 * (按次)。0.8 / 0.6 = 4/3,乘到上面三档正好得到 0.4 / 0.8 / 1.6 三个整数
 * —— 档位是同比例缩放的,这一点让这个倍率不只是巧合。
 *
 * 为什么用倍率而不是另写一张表:阿里官方刊例里**没有** prime 这一档的每秒价
 * (我们查到的只有网关的按次价)。另写一张表就得凭空造三个数,而这个文件开头
 * 已经立过规矩 ——「不填一个假数字蒙混,那会让界面显示一个凭空捏造的价格」。
 * 倍率则是可追溯的:分子分母都是实测值,推导写在这里。
 *
 * ⚠️ 已知不精确(**两档同等程度地不精确,不是 prime 独有**):万相始终走 Miau
 * 网关,而网关是**按次**收费的,与这里的「按秒」并不是同一个计费基。所以这一栏
 * 给的是官方刊例口径的估算,不等于账单。要真正对齐账单,得把万相改成读网关的
 * 按次价 —— 那是另一件事,不在本次范围内。
 */
const WAN3_PRIME_MULTIPLIER = 0.8 / 0.6

/** HappyWan Prime（高速版）默认按标准版 1.5 倍计价（480P ¥0.45 / 720P ¥0.9 / 1080P ¥1.8），对齐 new-api #226。 */
const HAPPYWAN_PRIME_MULTIPLIER = 1.5

// 百度 VOD：网关基准价 × baiduaigc/profiles.go 分辨率倍率，不套用腾讯可灵价格。
const BAIDU_PER_SECOND: Record<BaiduContentVideoModel, Record<string, number>> = {
  'bd-kling-4.0': { '720p': 1, '1080p': 1.5, '4k': 3.5 },
  'bd-kling-4.0-flash': { '720p': 0.6 },
  'bd-kling-3.0-turbo': { '720p': 0.8, '1080p': 1 },
  'bd-minimax-h3': { '768p': 0.5, '2k': 0.8 },
  'bd-minimax-h3-max': { '480p': 0.33, '768p': 0.5 },
  'bd-magi-2': { '1080p': 0.5 },
}

/** ¥/秒 单价。非按秒计费的模型、或未知分辨率返回 null。 */
export function unitPriceCnyPerSecond(model: SeedanceModelAlias, resolution: string): number | null {
  if (isBaiduContentVideoModel(model)) return BAIDU_PER_SECOND[model][resolution.toLowerCase()] ?? null
  if (model === 'bd-wan3.0-video' || model === 'bd-happywan') return CNY_PER_SECOND[resolution.toLowerCase()] ?? null
  if (model === 'bd-wan3.0-video-prime' || model === 'bd-happywan-prime') {
    const base = CNY_PER_SECOND[resolution.toLowerCase()]
    return base === undefined ? null : base * 1.5
  }
  // 白名单而不是「凡是非 token 计费的都按秒」:深度捕捉同样不按 token,但它是按次收费,
  // 套万相的每秒价会得出一个看似精确的错数。
  if (model !== 'wan3' && model !== 'wan3-prime' && model !== 'happywan' && model !== 'happywan-prime') return null
  const base = CNY_PER_SECOND[resolution.toLowerCase()]
  if (base === undefined) return null
  if (model === 'wan3-prime') return base * WAN3_PRIME_MULTIPLIER
  if (model === 'happywan-prime') return base * HAPPYWAN_PRIME_MULTIPLIER
  return base
}

/**
 * 可灵 4.0 / 4.0 Omni 的基础单价:「无参考视频 720P」每秒 ¥1.2。
 *
 * **出处与口径**:生产 `/api/pricing`(2026-10-28 实拉)两个模型都是 `quota_type: 1`、
 * `model_price: 1.20`;new-api #183 的计价是 `model_price × 档位倍数 × 计价秒数 × 分组倍率`。
 * 这里不含分组倍率(用户所在分组可能不是 1),所以和万相那条一样是**估算,不等于账单**。
 * 两档(4.0 / Omni)网关按同一张表计价,所以不分开写。
 */
const KLING_BASE_CNY_PER_SECOND = 1.2

/** 无参考视频时各档位相对 720P 的倍数(#183 `klingResolutionRatios`)。480p 不是可灵的档。 */
const KLING_RESOLUTION_MULTIPLIER: Record<string, number> = {
  '720p': 1,
  '1080p': 1.5,
  '2k': 1.8,
  '4k': 3,
}

export function isKlingModel(model: SeedanceModelAlias): boolean {
  return model === 'kling4' || model === 'kling4-omni' || model === 'kling45'
}

/** 可灵 4.5 的 ¥/秒。只有 480p / 1080p，不是 4.0 那张倍率表。 */
function kling45CnyPerSecond(resolution: string): number | null {
  const key = resolution.toLowerCase()
  if (key === '480p') return 0.4
  if (key === '1080p') return 1.5
  return null
}

/** 可灵「无参考视频」的 ¥/秒。未知档位返回 null。 */
export function klingCnyPerSecond(resolution: string): number | null {
  const ratio = KLING_RESOLUTION_MULTIPLIER[resolution.toLowerCase()]
  return ratio === undefined ? null : KLING_BASE_CNY_PER_SECOND * ratio
}

/**
 * 按**所选时长**估一次可灵生成的费用(CNY)。算不出返回 null。
 *
 * 与万相不同:网关不回传实际出片秒数(`billed_seconds` 只在网关内部结算),只能拿所选时长当
 * 出片秒数。可灵没有智能时长,所选时长就是请求里的 `duration`,出片通常与之相同。
 *
 * **带参考视频一律返回 null**:计价秒数 = max(输入 + 输出, 2×输出),而参考视频的时长这边
 * 没有 —— 只算 2×输出会得出一个偏低的数却当总额显示。返回 null 让汇总把它记进「估不出」,
 * 界面据此提示合计是下限。
 */
export function estimateKlingCostCny(
  model: SeedanceModelAlias,
  resolution: string,
  durationSeconds: number | undefined,
  hasVideoInput: boolean,
): number | null {
  if (!isKlingModel(model) || hasVideoInput) return null
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null
  const perSecond = model === 'kling45' ? kling45CnyPerSecond(resolution) : klingCnyPerSecond(resolution)
  return perSecond === null ? null : perSecond * durationSeconds
}

/**
 * 单价($/1M tokens)。未知组合返回 null —— 如 fast/mini 配 1080p、2.5 配 1080p / 4k、2.0 配 4k:
 * 价目表(文档 9.2)只有「480p/720p 标准」与「1080p(仅 2.0)」两档,**别的档位一律不拿标准档顶替**。
 * (4K 之前这里是 `resolution === '1080p' ? fhd : standard`,4k 会悄悄按 720p 的价估,偏低且看起来很精确。)
 */
export function unitPriceUsd(
  model: SeedanceModelAlias,
  resolution: string,
  hasVideoInput: boolean,
): number | null {
  // 百度 Seedance 的网关价格不是美元 token 刊例，不能套用火山估价。
  if (isBaiduVideoModel(model)) return null
  const entry = PRICE_TABLE[model]
  if (!entry || entry === NOT_TOKEN_BILLED || 'cny' in entry) return null
  const res = resolution.toLowerCase()
  const tier = res === '480p' || res === '720p' ? entry.standard : res === '1080p' ? entry.fhd : undefined
  if (!tier) return null
  return hasVideoInput ? tier.withVideo : tier.noVideo
}

/**
 * 这张卡有没有可用于估价的 token 数。没有就一定算不出价 —— 是 summarizeCostUsd
 * 得以跳过 hasVideoInput 的前提,所以单独提出来,避免两处判定漂移。
 */
function hasUsableTokens(completionTokens: number | undefined): completionTokens is number {
  return typeof completionTokens === 'number' && Number.isFinite(completionTokens) && completionTokens > 0
}

/** 同上，按秒计费那条路的对应判据。 */
function hasUsableSeconds(billedSeconds: number | undefined): billedSeconds is number {
  return typeof billedSeconds === 'number' && Number.isFinite(billedSeconds) && billedSeconds > 0
}

/** 按上游回传的 completion_tokens 估算本次费用(USD)。无法估算返回 null。 */
export function estimateCostUsd(
  model: SeedanceModelAlias,
  resolution: string,
  hasVideoInput: boolean,
  completionTokens: number | undefined,
): number | null {
  if (!hasUsableTokens(completionTokens)) return null
  const price = unitPriceUsd(model, resolution, hasVideoInput)
  if (price == null) return null
  return (completionTokens / 1_000_000) * price
}

// 单卡和工作台汇总共用同一口径。按分辨率精确匹配，缺档时不借用其他档位。
export function estimateTokenCost(
  model: SeedanceModelAlias,
  resolution: string,
  hasVideoInput: boolean,
  completionTokens: number | undefined,
): { currency: 'usd' | 'cny'; amount: number } | null {
  if (!hasUsableTokens(completionTokens) || isBaiduVideoModel(model)) return null
  const entry = PRICE_TABLE[model]
  if (!entry || entry === NOT_TOKEN_BILLED) return null
  if ('cny' in entry) {
    const tier = entry.cny[resolution.toLowerCase() as VideoResolution]
    const price = hasVideoInput ? tier?.withVideo : tier?.noVideo
    return price == null ? null : { currency: 'cny', amount: (completionTokens / 1_000_000) * price }
  }
  const amount = estimateCostUsd(model, resolution, hasVideoInput, completionTokens)
  return amount == null ? null : { currency: 'usd', amount }
}

/** 按实际出片秒数估算本次费用(CNY)。无法估算返回 null。 */
export function estimateCostCny(
  model: SeedanceModelAlias,
  resolution: string,
  billedSeconds: number | undefined,
): number | null {
  if (!hasUsableSeconds(billedSeconds)) return null
  const price = unitPriceCnyPerSecond(model, resolution)
  if (price == null) return null
  return billedSeconds * price
}

/** 展示格式:$0.056(3 位小数,<0.001 显示 <$0.001)。 */
export function formatCostUsd(cost: number): string {
  if (cost > 0 && cost < 0.001) return '<$0.001'
  return `$${cost.toFixed(3)}`
}

/** 展示格式:¥1.50。两位小数 —— 按秒计费的最小档是 ¥0.3/秒,不会小到看不见。 */
export function formatCostCny(cost: number): string {
  return `¥${cost.toFixed(2)}`
}

/**
 * 两种货币的合计怎么显示成一句话。都为 0 时返回 null（调用方据此整块不渲染）。
 * 有两种时并列，**不相加** —— 理由见 CNY_PER_SECOND。
 */
export function formatCostParts(usd: number, cny: number): string | null {
  const parts = [usd > 0 ? formatCostUsd(usd) : null, cny > 0 ? formatCostCny(cny) : null].filter(
    (p): p is string => p !== null,
  )
  return parts.length > 0 ? parts.join(' + ') : null
}

/** summarizeCostUsd 需要的最小卡片形状(不依赖 store,便于直接喂普通对象测)。 */
export interface CostCardLike {
  model: SeedanceModelAlias
  resolution: string
  completionTokens?: number
  /** 按秒计费的模型（万相）用它。与 completionTokens 互斥。 */
  billedSeconds?: number
  /** 所选时长(秒)。只有可灵用得上:网关不回传实际出片秒数,只能按它估。 */
  duration?: number
  status: string
  /**
   * 样片 / 成片标记(与 `VideoWorkbenchCard` 同名同义)。估价看的是**这一轮实际出片的分辨率**
   * (样片 480p、成片 1080p / 4k),不是卡片上设置的那一档 —— 见 `runResolution`。
   */
  draftRun?: boolean
  fromDraftTaskId?: string
  draftFinalResolution?: SeedanceDraftFinalResolution
}

export interface WorkbenchCostSummary {
  /** 能算出单价的卡片费用合计(USD)。 */
  usd: number
  /**
   * 人民币合计(按秒计费与 2.6 token 估价)。**与 `usd` 并列，不相加** —— 换算要写死汇率，
   * 那等于把今天的汇率冻进代码，而没有任何东西会提醒它过期。
   */
  cny: number
  /** 计入合计的卡片数。 */
  counted: number
  /**
   * **已经花了钱但算不出来**的卡片数。两种来源:上游没回传
   * completion_tokens(succeeded 但字段缺失,多为老数据),以及价目表里没有的组合
   * (如 fast/mini 配 1080p,unitPriceUsd 返回 null)。
   *
   * 这个数必须显示出来 —— 有它时 `usd` 是**下限**而不是总额,把它藏掉就是在报一个
   * 偏低的数字给用户看。
   */
  unpriced: number
}

/**
 * 跨卡费用汇总。
 *
 * **只能事后算,算不了预算。** 费用 = completion_tokens × 单价,而 completion_tokens
 * 是上游生成完才回传的 —— 生成前无从得知,除非自己造一个「分辨率 × 时长 × 帧率
 * → token」的近似模型,那是发明数据。所以这里只回答「已经花了多少」,不做超额拦截。
 *
 * `hasVideoInput` 由调用方注入(生产里是 `cardHasVideoInput`,与提交拆分同源) ——
 * 含视频输入的单价明显更低(文档 9.2),两处若各算一次必然对不上。
 */
export function summarizeCostUsd<T extends CostCardLike>(
  cards: readonly T[],
  hasVideoInput: (card: T) => boolean,
): WorkbenchCostSummary {
  let usd = 0
  let cny = 0
  let counted = 0
  let unpriced = 0
  for (const card of cards) {
    // 按秒计费那条路(万相)先走完 —— 它压根不回传 token,落到下面必然被记成
    // 「已出片但估不出价」,而它其实是算得出来的。
    const seconds = isBaiduContentVideoModel(card.model) && card.status === 'succeeded'
      ? card.billedSeconds ?? card.duration
      : card.billedSeconds
    if (hasUsableSeconds(seconds)) {
      const cost = estimateCostCny(card.model, card.resolution, seconds)
      if (cost != null) {
        cny += cost
        counted += 1
      } else {
        unpriced += 1
      }
      continue
    }
    // 可灵:网关既不回传 token 也不回传出片秒数,只能按所选时长估。只算**出片成功**的 ——
    // 失败任务网关会退款,草稿 / 进行中更没花钱。放在 token 判定之前,否则它必然落进下面
    // 「出了片但估不出价」。
    if (isKlingModel(card.model)) {
      if (card.status !== 'succeeded') continue
      // 先判模型再问 hasVideoInput,理由同下:草稿是热路径。
      const cost = estimateKlingCostCny(card.model, card.resolution, card.duration, hasVideoInput(card))
      if (cost != null) {
        cny += cost
        counted += 1
      } else {
        unpriced += 1
      }
      continue
    }
    // 先判 token 再问 hasVideoInput:看板上绝大多数是草稿,算不出价,问了白烧。
    // 生产侧的判定本身已经是 O(1) 布尔(`cardHasVideoInput`),这条顺序纪律仍留着
    // —— 万一以后又有人塞回重型推导,草稿热路径不该为此买单。
    if (!hasUsableTokens(card.completionTokens)) {
      // 出了片但估不出价 —— 钱是真花了的,只是我们算不出来。
      if (card.status === 'succeeded' || typeof card.completionTokens === 'number') unpriced += 1
      continue
    }
    const cost = estimateTokenCost(card.model, runResolution(card), hasVideoInput(card), card.completionTokens)
    if (cost != null) {
      if (cost.currency === 'cny') cny += cost.amount
      else usd += cost.amount
      counted += 1
      continue
    }
    // token 可用却仍算不出 —— 价目表里没有这个 模型 × 分辨率 组合。
    unpriced += 1
  }
  return { usd, cny, counted, unpriced }
}
