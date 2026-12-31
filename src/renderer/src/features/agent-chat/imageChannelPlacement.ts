/**
 * 出图渠道选择器的「摆放表」+ 分层排布 —— Codex 页输入框下面那个两栏面板的数据层。
 *
 * 与 sora-ui 网页版的 ModelPanel 同一套结构(最近使用 / 常用 / 备用渠道 / 全部模型·按系列),
 * 但**摆放表是桌面端自己的**:网页版的表挂在后端清单上,桌面端的渠道清单是
 * `shared/imageChannels` 里写死的精选子集,所以摆放也写在这边。
 *
 * - 摆放只管「放哪一层」,不影响可用性、不改 `IMAGE_CHANNELS` 的顺序(MCP 枚举、默认渠道回落都不看这里);
 * - **「按系列」是完整的**:每个渠道(不论常用 / 备用 / 更多)都归属一个系列,都出现在该系列里;
 *   常用、备用只是额外的快捷入口,不会把渠道从它的系列里拿走(用户 2026-11-09 明确要求;
 *   `imageChannelPlacement.test.ts` 有守卫);
 * - 清单里有、摆放表里没有的渠道一律进「其他」系列、「更多」层 —— 新接入的渠道不会自己挤进常用
 *   (`imageChannelPlacement.test.ts` 里有条守卫:每个渠道都必须显式摆放,漏了会红);
 * - 纯函数、无 React / 存储依赖,方便单测。
 */
import { IMAGE_CHANNELS, type ImageChannel } from './imageChannels'

export type ChannelTier = 'featured' | 'backup' | 'more'

export interface ChannelPlacement {
  tier: ChannelTier
  /** 常用里的固定顺序(升序)。 */
  order?: number
  /** 备用渠道:它是哪个常用渠道的同款(渠道 id)。 */
  backupOf?: string
  /** 线路短名,备用渠道行上显示成小标签(如「官转」)。 */
  channelLabel?: string
  /** 所属系列(「按系列」里的分组名)。所有层的渠道都要写,常用 / 备用也不例外。 */
  group?: string
  /** 一句话用途,显示在名称下面。 */
  hint?: string
  /** 价格量级。只给确认过口径的渠道填;别的不显示,不拿别家的均价凑数。 */
  priceHint?: string
}

/** 系列名。「按系列」里的顺序见 `SERIES_ORDER`。 */
const GPT_SERIES = 'GPT Image 系列'
const GEMINI_SERIES = 'Gemini 系列'
const DOUBAO_SERIES = '火山豆包'
const ALIBABA_SERIES = '阿里百炼'
const STYLE_SERIES = '风格化'
/** apihk 是线路名(上游聚合站),用户 2026-12-01 要求单开一级、就叫 apihk;紧跟火山豆包(同一个模型家族)。 */
const APIHK_SERIES = 'apihk'
const BAIDU_SERIES = '百度智能云'

/** 「按系列」左栏的固定顺序;表外的新系列排在这些后面(按首次出现),「其他」永远垫底。 */
export const SERIES_ORDER: readonly string[] = [
  GPT_SERIES,
  GEMINI_SERIES,
  DOUBAO_SERIES,
  APIHK_SERIES,
  BAIDU_SERIES,
  ALIBABA_SERIES,
  STYLE_SERIES,
]

const featured = (order: number, group: string, hint: string): ChannelPlacement => ({
  tier: 'featured',
  order,
  group,
  hint,
})

const backup = (backupOf: string, channelLabel: string, group: string, hint: string): ChannelPlacement => ({
  tier: 'backup',
  backupOf,
  channelLabel,
  group,
  hint,
})

const more = (group: string, hint: string, priceHint?: string): ChannelPlacement => ({
  tier: 'more',
  group,
  hint,
  ...(priceHint ? { priceHint } : {}),
})

/** NovelAI 按张计费,约 ¥0.6–0.65(1K / 2K 同价),取下沿作量级。 */
const NOVELAI_PRICE_HINT = '≈¥0.6/张'

/**
 * 常用 = 用户 2026-10-30 点名的六个(顺序也照他的)+ 2026-11-06 起的默认渠道腾讯 2.6 Sunburst
 * (占第二位,即原默认 image2 的位置;image2 顺延);备用渠道 = 常用里腾讯 2.5 两条的官转同款;
 * 其余渠道只在「按系列」里,NovelAI 与悠船一起放「风格化」。
 *
 * 注意「层」(tier)和「系列」(group)是两件事:常用 / 备用是快捷入口,系列是渠道自己的归属 ——
 * 常用里的 Nano Banana 2.1 同时也在 Gemini 系列,腾讯 2.6 / 2.5 与官转 2.5 同时也在 GPT Image 系列。
 */
export const IMAGE_CHANNEL_PLACEMENT: Readonly<Record<string, ChannelPlacement>> = {
  'doubao-seedream-5-0-pro-260628': featured(1, DOUBAO_SERIES, '火山豆包，多图融合，最多 10 张参考图'),
  'custom-model-og-v2.6-s': featured(2, GPT_SERIES, '未手动选择时的默认渠道，画质 / 改图精度优先，一次 1–4 张'),
  'custom-imagemodel-gt': featured(3, GPT_SERIES, '约 30 秒，稳定'),
  'custom-model-og-v2.5-f': featured(4, GPT_SERIES, '速度优先，文生图主力，一次 1–4 张'),
  'custom-model-og-v2.5-s': featured(5, GPT_SERIES, '画质 / 改图精度优先，一次 1–4 张'),
  'gemini-nano-banana-2.1': featured(6, GEMINI_SERIES, '图中文字、多轮改图一致性更好'),
  'gemini-nano-banana-3': featured(7, GEMINI_SERIES, 'Nano Banana 3，1K–8K、透明底、放大、分层拆解、分层 SVG 与蒙版编辑'),
  'wan2.7-image-pro': featured(8, ALIBABA_SERIES, '阿里万相，超清 / 组图'),

  // 2.6 官转:Sunburst 是常用里默认渠道(腾讯 2.6 Sunburst)的官转同款,进备用;Flare 的腾讯同款
  // (og-v2.6-f)不在常用里,没有可指的 backupOf,只在「按系列」里。
  'gpt-image-2.6-sunburst': backup('custom-model-og-v2.6-s', '官转', GPT_SERIES, 'OpenAI 官转同款，画质 / 改图精度优先，可出透明底'),
  'gpt-image-2.5-flare': backup('custom-model-og-v2.5-f', '官转', GPT_SERIES, 'OpenAI 官转同款，按 token 计费，可出透明底'),
  'gpt-image-2.5-sunburst': backup('custom-model-og-v2.5-s', '官转', GPT_SERIES, 'OpenAI 官转同款，更锐、改图更稳，可出透明底'),

  'custom-model-og-v2': more(GPT_SERIES, '约 20 秒，比 image2 便宜近 6 倍，可出多张'),
  // 2.6(含上面常用里的 Sunburst)不写 priceHint:low 档 token 约为 2.5 的 4.16 倍(high 档接近),
  // 不能照抄 2.5 的价格口径(只有确认过的才给量级)。用户 2026-11-06 明确要求界面里「不用提示贵」,
  // 所以 hint 里也不写价格警示 —— 有测试守着,别又加回来。
  'custom-model-og-v2.6-f': more(GPT_SERIES, '腾讯 2.6 Flare，速度优先，一次 1–4 张'),
  'gpt-image-2.6-flare': more(GPT_SERIES, 'OpenAI 官转 2.6 Flare，速度优先，一次 1–4 张，可出透明底'),
  'gpt-image-2.5-all': more(GPT_SERIES, 'ChatGPT 网页逆向，约 60 秒，尺寸写进提示词'),
  'gpt-image-2': more(GPT_SERIES, '上一代官转，已被 2.5 同价取代'),
  'gpt-image-2-vip': more(GPT_SERIES, '官逆稳定，仅点名 VIP 时用'),
  'gemini-3.1-flash-image': more(GEMINI_SERIES, 'Nano Banana 2，快，多比例 4K'),
  // 5.5 先放「更多」:新渠道不自己挤进常用(见文件头);不写 priceHint —— 分档计费(1K ¥0.13 / 2K ¥0.23)
  // 生产服还没确认上线,「只给确认过口径的渠道填」。
  'doubao-seedream-5-5-261028': more(DOUBAO_SERIES, '火山豆包 Seedream 5.5，1K/2K 单图，支持参考图'),
  // apihk 线路的 5.5:单开「apihk」系列。价格是确认过的(生产逐请求对账:1K ¥0.14 / 2K ¥0.245,
  // 每张参考图另加 ¥0.056),所以给量级;取 1K 的价作下沿。
  'dola-seedream-5-5-261028': more(APIHK_SERIES, 'Seedream 5.5 的 apihk 线路，审核相对宽松，1K/2K 单图，参考图最多 10 张', '≈¥0.14/张起'),
  'bd-seedream-5.5': more(BAIDU_SERIES, '百度智能云 Seedream 5.5，1K/1.5K/2K 单图，参考图最多 10 张'),
  'qwen-image-3.5': more(ALIBABA_SERIES, '通义千问 3.5，一次 1–6 张，参考图最多 10 张，可透明底'),
  'qwen-image-3.0-pro': more(ALIBABA_SERIES, '通义千问同步出图，一次 1–6 张，参考图最多 3 张'),
  'youchuan-v8.2': more(STYLE_SERIES, '悠船 Midjourney V8.2 快速，一次 4 张，支持参考图'),
  'youchuan-v8.2-turbo': more(STYLE_SERIES, '悠船 Midjourney V8.2 极速，出图更快，价格更高'),
  'nai-diffusion-5-full': more(STYLE_SERIES, 'NovelAI 动漫插画，角色提示词 ≤22 个，可透明底', NOVELAI_PRICE_HINT),
  'nai-diffusion-5-curated': more(STYLE_SERIES, 'NovelAI V5 精选数据集，能力同 Full', NOVELAI_PRICE_HINT),
  'nai-diffusion-4-5-full': more(STYLE_SERIES, 'NovelAI V4.5 动漫插画，角色提示词 ≤6 个，无透明底', NOVELAI_PRICE_HINT),
  'nai-diffusion-4-5-curated': more(STYLE_SERIES, 'NovelAI V4.5 精选数据集，能力同 Full', NOVELAI_PRICE_HINT),
}

/** 摆放表里没有的渠道落到这里。 */
export const FALLBACK_PLACEMENT: Readonly<ChannelPlacement> = Object.freeze({ tier: 'more', group: '其他' })

export interface PlacedImageChannel extends ImageChannel {
  placement: ChannelPlacement
}

export function resolveChannelPlacement(id: string): ChannelPlacement {
  return IMAGE_CHANNEL_PLACEMENT[id] ?? FALLBACK_PLACEMENT
}

/** 给每个渠道挂上 placement,顺序保持不变。返回新数组,不改入参。 */
export function placeImageChannels(channels: readonly ImageChannel[] = IMAGE_CHANNELS): PlacedImageChannel[] {
  return channels.map((channel) => ({ ...channel, placement: resolveChannelPlacement(channel.id) }))
}

// ─── 分层排布 ─────────────────────────────────────────────────────────

export const MAX_RECENT_SHOWN = 3
/** 常用区(团队常用 + 用户钉的)总数上限:再多就失去「一眼扫完」的意义。 */
export const MAX_FEATURED_TOTAL = 10
const FALLBACK_GROUP = '其他'

export interface ChannelMenuGroup {
  key: string
  label: string
  options: PlacedImageChannel[]
}

export interface ChannelMenuLayout {
  recent: PlacedImageChannel[]
  featured: PlacedImageChannel[]
  /** featured 里属于「用户自己钉的」那部分 id(可取消钉)。 */
  pinnedIds: string[]
  backup: PlacedImageChannel[]
  /** 「按系列」:**全部**渠道按所属系列分组,常用 / 备用 / 被钉的渠道在这里也有,组内保持注册表顺序。 */
  seriesGroups: ChannelMenuGroup[]
  /** 常用区还没满,还能再钉。 */
  canPinMore: boolean
}

export interface ArrangeChannelMenuInput {
  pinnedIds?: readonly string[]
  recentIds?: readonly string[]
  maxRecent?: number
}

const orderOf = (placement: ChannelPlacement | undefined): number => placement?.order ?? Number.POSITIVE_INFINITY

/**
 * 排成「最近使用 / 常用 / 备用渠道 / 全部模型(按系列)」。
 *
 *   - 常用 = 摆放表里的常用(按 order)+ 用户自己钉上来的(按钉的先后),总数 ≤ MAX_FEATURED_TOTAL;
 *   - 备用渠道跟随各自对应的常用渠道排序;被钉到常用的不再重复出现在备用;
 *   - **按系列是完整的**:每个渠道都出现在自己的系列里,不管它在不在常用 / 备用 / 被钉 ——
 *     常用、备用只是多一个入口,不会把渠道从系列里拿走;系列顺序见 `SERIES_ORDER`,「其他」垫底;
 *   - 最近使用:最新在前、去重、不含已在常用里的、最多 MAX_RECENT_SHOWN 个;
 *   - 钉过 / 用过、但当前清单里已不存在的 id 直接忽略,不报错(渠道下架后本地存的 id 会过期)。
 */
export function arrangeChannelMenu(
  options: readonly PlacedImageChannel[],
  input: ArrangeChannelMenuInput = {},
): ChannelMenuLayout {
  const { pinnedIds = [], recentIds = [], maxRecent = MAX_RECENT_SHOWN } = input

  const byId = new Map<string, { option: PlacedImageChannel; index: number }>()
  options.forEach((option, index) => {
    if (!byId.has(option.id)) byId.set(option.id, { option, index })
  })
  const indexOf = (option: PlacedImageChannel) => byId.get(option.id)?.index ?? 0

  const teamFeatured: PlacedImageChannel[] = []
  const backupAll: PlacedImageChannel[] = []
  for (const { option } of byId.values()) {
    const tier = option.placement.tier
    if (tier === 'featured') teamFeatured.push(option)
    else if (tier === 'backup') backupAll.push(option)
  }
  teamFeatured.sort((a, b) => orderOf(a.placement) - orderOf(b.placement) || indexOf(a) - indexOf(b))

  const teamFeaturedIds = new Set(teamFeatured.map((option) => option.id))
  const pinned: PlacedImageChannel[] = []
  for (const id of pinnedIds) {
    if (teamFeaturedIds.has(id) || pinned.some((option) => option.id === id)) continue
    const entry = byId.get(id)
    if (!entry) continue
    if (teamFeatured.length + pinned.length >= MAX_FEATURED_TOTAL) break
    pinned.push(entry.option)
  }
  const pinnedSet = new Set(pinned.map((option) => option.id))
  const featuredList = [...teamFeatured, ...pinned]

  const featuredOrderById = new Map(teamFeatured.map((option) => [option.id, orderOf(option.placement)]))
  const backupOrder = (option: PlacedImageChannel) =>
    featuredOrderById.get(option.placement.backupOf ?? '') ?? Number.POSITIVE_INFINITY
  const backupList = backupAll
    .filter((option) => !pinnedSet.has(option.id))
    .sort((a, b) => backupOrder(a) - backupOrder(b) || indexOf(a) - indexOf(b))

  // 按系列:所有层的渠道都进(byId 的插入顺序就是注册表顺序),不因为在常用 / 备用 / 被钉就拿走。
  const groups = new Map<string, PlacedImageChannel[]>()
  for (const { option } of byId.values()) {
    const label = option.placement.group ?? FALLBACK_GROUP
    const bucket = groups.get(label)
    if (bucket) bucket.push(option)
    else groups.set(label, [option])
  }
  const seriesRank = (label: string) => {
    if (label === FALLBACK_GROUP) return Number.POSITIVE_INFINITY
    const at = SERIES_ORDER.indexOf(label)
    return at === -1 ? SERIES_ORDER.length : at
  }
  const seriesGroups: ChannelMenuGroup[] = [...groups.entries()]
    .map(([label, bucket]) => ({ key: label, label, options: bucket }))
    .sort((a, b) => seriesRank(a.label) - seriesRank(b.label))

  const featuredIds = new Set(featuredList.map((option) => option.id))
  const recent: PlacedImageChannel[] = []
  for (const id of recentIds) {
    if (recent.length >= maxRecent) break
    const entry = byId.get(id)
    if (!entry || featuredIds.has(id) || recent.some((option) => option.id === id)) continue
    recent.push(entry.option)
  }

  return {
    recent,
    featured: featuredList,
    pinnedIds: pinned.map((option) => option.id),
    backup: backupList,
    seriesGroups,
    canPinMore: featuredList.length < MAX_FEATURED_TOTAL,
  }
}

/**
 * 触发按钮上的小标签:选中了「备用渠道 / 更多」里的渠道时提示一下,避免误触后不自知。
 * 常用渠道返回 null。
 */
export function channelTriggerBadge(channel: Pick<PlacedImageChannel, 'placement'> | undefined): string | null {
  const placement = channel?.placement
  if (!placement || placement.tier === 'featured') return null
  return placement.channelLabel ?? '更多'
}
