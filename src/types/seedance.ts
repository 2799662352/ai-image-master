// 视频生成 —— main / preload / renderer 三端共享类型。
//
// 文件名还叫 seedance 是历史原因（工作台最初只接 Seedance）；自 wan3 起这里是
// **多 provider** 的模型能力真源，见 `VideoModelAlias` / `VideoModelProvider`。
// 主进程实现细节见 src/main/services/seedance/。

import type { VideoWorkbenchMode } from './videoModes'
import { ALL_VIDEO_WORKBENCH_MODES } from './videoModes'
import type { KlingMultiShot } from './klingMultiShot'
import { validateKlingMultiShot } from './klingMultiShot'

/**
 * 上游任务状态（Ark 协议原样）。`cancelled` 由 DELETE 接口在 queued 阶段产生，
 * 我们也用它表示 running 阶段的本地放弃（上游不支持取消 running，见下）。
 */
export type SeedanceTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/**
 * 取消结果。`billed` 是这个类型存在的全部理由 —— 上游文档（「取消或删除视频
 * 生成任务」）规定 DELETE 只对 `queued` 生效（转 cancelled，不计费），对
 * `running` **不支持**。所以 running 阶段的取消只能是本地放弃：视频照样生成、
 * 照样扣余额。把这个差别一路带到 UI，按钮才能如实写「取消」还是「放弃结果
 * （仍会计费）」，而不是让用户误以为省了钱。
 */
export interface SeedanceCancelResult {
  /** 是否真的把这个任务停下了（本地层面）。未知 taskId / 已终态时为 false。 */
  ok: boolean
  /** 上游是否仍会为这次生成计费。running 阶段、或 DELETE 失败无法确认时为 true。 */
  billed: boolean
  /** 人话解释（no-op 原因、或上游 DELETE 的失败详情）。 */
  reason?: string
}

/** 落盘 bookkeeping 阶段 —— 与任务成功与否解耦。 */
export type SeedancePersistence = 'idle' | 'running' | 'done' | 'failed'

/** 百度别名就是网关 ID。键序也是工作台二级菜单顺序，标签不参与路由。 */
export const BAIDU_VIDEO_MODELS = {
  'bd-seedance-2.5': { family: 'Seedance', label: 'Seedance 2.5' },
  'bd-seedance-2.5-flash': { family: 'Seedance', label: 'Seedance 2.5 Flash' },
  'bd-seedance-2.0': { family: 'Seedance', label: 'Seedance 2.0' },
  'bd-seedance-2.0-fast': { family: 'Seedance', label: 'Seedance 2.0 Fast' },
  'bd-seedance-2.0-mini': { family: 'Seedance', label: 'Seedance 2.0 Mini' },
  'bd-wan3.0-video': { family: '万相', label: '万相 3.0' },
  'bd-wan3.0-video-prime': { family: '万相', label: '万相 3.0 Prime' },
  'bd-happywan': { family: '万相', label: 'HappyWan' },
  'bd-happywan-prime': { family: '万相', label: 'HappyWan Prime' },
  'bd-kling-4.0': { family: '可灵', label: '可灵 4.0' },
  'bd-kling-4.0-flash': { family: '可灵', label: '可灵 4.0 Flash' },
  'bd-kling-3.0-turbo': { family: '可灵', label: '可灵 3.0 Turbo' },
  'bd-minimax-h3': { family: '海螺 MiniMax', label: 'MiniMax H3' },
  'bd-minimax-h3-max': { family: '海螺 MiniMax', label: 'MiniMax H3 Max' },
  'bd-magi-2': { family: 'Magi', label: 'Magi-2' },
} as const

export type BaiduVideoModel = keyof typeof BAIDU_VIDEO_MODELS
export const BAIDU_VIDEO_ALIASES = Object.keys(BAIDU_VIDEO_MODELS) as BaiduVideoModel[]

export function isBaiduVideoModel(model: unknown): model is BaiduVideoModel {
  return typeof model === 'string' && Object.prototype.hasOwnProperty.call(BAIDU_VIDEO_MODELS, model)
}

export function isBaiduSeedanceModel(model: unknown): model is Extract<BaiduVideoModel, `bd-seedance-${string}`> {
  return isBaiduVideoModel(model) && model.startsWith('bd-seedance-')
}

export type BaiduContentVideoModel = Extract<BaiduVideoModel, `bd-${'kling' | 'minimax' | 'magi'}-${string}`>
export function isBaiduContentVideoModel(model: unknown): model is BaiduContentVideoModel {
  return isBaiduVideoModel(model) && /^bd-(kling|minimax|magi)-/.test(model)
}

/** 对外暴露的友好模型名（mini = 最便宜档,仅 480p/720p）。 */
/**
 * 工作台能选的全部视频模型。
 *
 * 名字里没有 "Seedance" 是有意的:`wan3` 走的是完全不同的上游(阿里万相 3.0,
 * 经 Miau 网关的 DashScope task),只是共用这张能力表、共用工作台 UI、共用任务
 * 轮询与落盘那一整套。真正按 provider 分派的只有四处 —— 请求组包、响应解析、
 * 计费公式、base URL,见各自的 `provider` 分支。
 *
 * `depth`(深度捕捉)是个**例外**:它不生成新内容,而是把一段源视频变成灰度深度视频
 * (近亮远暗,可作运动参考)。放进同一张表是因为它复用整条任务链(提交 → 轮询 → 落盘
 * → COS 转存 → 气泡),差别全部由能力表的 `sourceVideoTransform` 声明,而不是再长一个
 * 平行的 MCP 工具。它**不进工作台**(`modes` 为空)。
 */
export type VideoModelAlias =
  | BaiduVideoModel
  | '2.0'
  | '2.0-fast'
  | '2.0-mini'
  | '2.5'
  | '2.5-flash'
  | '2.6'
  | '2.6-flash'
  // Roneyun-cn 渠道的 Seedance(经 Miau 网关)。**别名就是网关上的模型名**,不另起短名:
  // 协作者 / 网关文档 / 价目表里叫的都是这几个字,少一层映射就少一处对不上。
  | 'cn-seedance-2.0'
  | 'cn-seedance-2.0-fast'
  | 'cn-seedance-2.0-mini'
  | 'cn-seedance-2.5'
  // apihk 渠道的 Seedance(经 Miau 网关的 doubao 任务插件)。同上:别名就是网关 / apihk 上的模型名。
  | 'dreamina-seedance-2-0'
  | 'dreamina-seedance-2-0-fast'
  | 'dreamina-seedance-2-0-mini'
  | 'dreamina-seedance-2-5'
  | 'dreamina-seedance-2-5-flash'
  | 'wan3'
  | 'wan3-prime'
  // 阿里万相 HappyWan 正式版（标准版 `happywan` + 高速版 `happywan-prime`），经 Miau 网关走 DashScope video-synthesis。
  | 'happywan'
  | 'happywan-prime'
  | 'kling4'
  | 'kling4-omni'
  // TokenHub 可灵 4.5 Preview。别名是短名，上游 id 在 `kling45/model.ts`。
  | 'kling45'
  // Seed Audio 1.5。别名是网关认的短名，上游 id 在 modelIds。
  | 'seed-audio-1.5'
  | 'depth'

/**
 * 工作台 / 提交载荷里分辨率字段的类型。能力表的 `resolutions` 是 `readonly string[]`
 * (各模型各列各的),而载荷需要一个收窄的联合:原先写死 `'480p' | '720p' | '1080p'`,
 * 与能力表早已分叉(2.0 有 4k、万相有 2k / 4k),靠到处 `as` 才编译得过。
 * 可灵 4.0 把 `2k` 也带进来,趁机把联合补全成各模型档位的并集。
 */
export type VideoResolution = '480p' | '720p' | '768p' | '1080p' | '2k' | '4k'

/**
 * @deprecated 用 `VideoModelAlias`。保留这个名字只是为了让既有的十几处引用不必
 * 在同一个 PR 里全改;新代码不要再用。
 */
export type SeedanceModelAlias = VideoModelAlias

/**
 * 上游归属。决定请求体形状、响应取值路径、计费公式与 base URL —— 除此之外的
 * 一切(能力校验、模式、素材管线、任务生命周期)都是共享的。
 */
export type VideoModelProvider = 'vvdance' | 'miau'

/**
 * 模型挂在哪条**渠道**下 —— 工作台「渠道 → 模型」两级选择器的第一级。
 *
 * 与 `provider` 不是一回事:`provider` 讲请求体长什么样(Seedance 家族 / 其它),渠道讲
 * 「网关之后那一跳是谁家」。同一个 Seedance 2.0 可以挂在火山方舟,也可以挂在 Roneyun-cn ——
 * 请求体同形,上游与素材规则不同。
 *
 * `other` 只给不进工作台的模型(深度捕捉)占位,选择器里不会出现。
 */
export type VideoModelChannel = 'volcengine' | 'roneyun-cn' | 'apihk' | 'baidu' | 'wan' | 'kling' | 'audio' | 'other'

export interface VideoModelChannelInfo {
  id: VideoModelChannel
  /** 选择器左栏、任务详情里的叫法。 */
  label: string
  /** 一句话说明,选择器右栏标题旁。 */
  caption: string
}

/** 选择器里渠道的顺序与叫法(`other` 不在其中)。 */
export const VIDEO_MODEL_CHANNELS: readonly VideoModelChannelInfo[] = [
  { id: 'volcengine', label: '火山方舟', caption: 'Seedance 官方线路，参考素材可走人像库' },
  { id: 'roneyun-cn', label: 'Roneyun-cn', caption: 'Seedance 的另一条线路，参考素材只发公网链接（不走人像库）' },
  { id: 'apihk', label: 'apihk', caption: 'Seedance 的 apihk 线路，审核相对宽松，参考素材只发公网链接（不走人像库）' },
  { id: 'baidu', label: '百度智能云', caption: '百度点播模型服务，参考素材只发公网链接（不走人像库）' },
  { id: 'wan', label: '阿里万相', caption: '万相 3.0，按秒计费' },
  { id: 'kling', label: '可灵', caption: '可灵 4.0 / 4.5，按秒计费' },
  { id: 'audio', label: '音频', caption: 'Seed Audio 1.5。视频参考 / 翻配出带声成片，其余模式出音频' },
]

/**
 * 这个模型怎么对待人像库(素材库)引用 `asset://<id>`。
 *
 *   - `library`:上游认素材库 id。平台余额下,提交前把参考素材登记进库并改写成 `asset://`
 *     (登记过的素材不走上游的真人检测),并核验卡上已有的 id 在当前计费池里。
 *   - `public-url`:上游**不认** id、只收公网链接,但库里的素材仍可以当「来源」用 —— 提交前把
 *     `asset://` 换回它的公网地址;不登记、不核验,**一个 id 都不发出去**。
 *   - `none`:不认,也不替换。各自的组包层见到 `asset://` 直接报错(万相 / 可灵 / 深度捕捉)。
 *
 * 曾经由 `provider === 'vvdance'` 推出来。Roneyun-cn 也是 Seedance 家族(同一种请求体),
 * 却不走人像库 —— 推不出来了,所以写成数据。
 */
export type AssetRefPolicy = 'library' | 'public-url' | 'none'

/**
 * 视频编辑与延长模式。两者都**必须带视频参考**、比例被上游强制
 * `adaptive`;`edit` 另外锁死 `durationSeconds: -1`。
 */
export type SeedanceTaskMode = 'edit' | 'extend'

export interface SeedanceModelCapabilities {
  /** 上游归属。见 `VideoModelProvider`。 */
  provider: VideoModelProvider
  /** 挂在哪条渠道下(工作台两级选择器的第一级)。见 `VideoModelChannel`。 */
  channel: VideoModelChannel
  /** 怎么对待人像库引用 `asset://`。见 `AssetRefPolicy`。 */
  assetRefs: AssetRefPolicy
  /**
   * 灰测中模型：工作台选择器行与触发按钮展示虚线灰框 +「灰测」徽标，仍可直接选中发起生成；
   * 测通转正后移除此标记即可，无需改动 UI 分支。
   */
  grayTest?: boolean
  /**
   * 是否支持样片(Seedance 2.5 Draft:先出 480p 预览,满意后用样片任务号出成片)。
   * 另外还看钱包:缺省只有平台余额,见 `draftBillings` 与 `seedanceDraftBillingAllowed`。
   */
  draft: boolean
  /**
   * 样片 / 成片允许用哪几个钱包;缺省 = 只有平台余额(网关按「本人 + 已成功」查样片、锁它的渠道,
   * 自填 Key 的直连没有这套能力)。apihk 的两个钱包都是经 Miau 网关(平台影子令牌 / 自填 Miau Key),
   * 样片与成片落在同一个网关账号下就查得到,所以两个都开 —— 但**成片必须用出样片的那个钱包**
   * (不同钱包是两个网关账号,换了就查不到样片),由 `draftFinalAvailability` 把关。
   * 读取一律走 `seedanceDraftBillingAllowed`,别直接读这个字段。
   */
  draftBillings?: readonly VideoBillingSource[]
  /**
   * 样片出成片可选的分辨率;缺省 = `SEEDANCE_DRAFT_FINAL_RESOLUTIONS`(1080p / 4k,火山 / cn / apihk 统一口径;
   * apihk 上游 `draft_task` 传 720p 会报 400 InvalidParameter,同样应出 1080p / 4k);可灵 4.5 仅 1080p。
   * 读取一律走 `draftFinalResolutionsFor`。
   */
  draftFinalResolutions?: readonly SeedanceDraftFinalResolution[]
  /** 样片转正片的有效期（天）。缺省 7 天（Seedance 2.5）；可灵 4.5 Preview 为 14 天。读取一律走 `draftTtlDaysFor`。 */
  draftTtlDays?: number
  /**
   * 是否收 `omni_reference_task_type`(auto / reference / edit / extend,仅 Seedance 2.5)。
   * 只有 apihk 的 2.5 一行声明过 —— 别的渠道没有证据收这个字段,多发一个未知字段只会换来一次 400。
   */
  omniTaskType?: boolean
  /**
   * 输出封装(`output_format`:mp4 / mov)。缺省 = 这个模型没有这个入参。
   * 数组第一项是缺省值(不带字段时上游的行为)。
   */
  outputFormats?: readonly VideoOutputFormat[]
  /**
   * 这个模型接受的画幅。
   *
   * 曾经是 `WorkbenchCard.tsx` 里一个写死的数组 —— 分辨率和时长早就改成按模型
   * 现算了，画幅漏了。后果是万相卡片上摆着一个 `21:9`（它不支持）、却没有
   * `adaptive`（它的默认值），选中即提交失败。
   */
  ratios: readonly string[]
  /**
   * 随机种子上限（含）。Seedance 是 uint32，万相官方写明 [0, 2147483647]。
   * 差这一位的后果是：用户填了个大数，界面收下了，上游拒了。
   *
   * `0` = 这个模型**没有 seed 参数**（深度捕捉、可灵）：UI 不画种子输入框。
   */
  seedMax: number
  /**
   * 卡片没指定 / 指定的画幅不被支持时回落到哪个。
   *
   * 曾经由「ratios 里有没有 adaptive」推出来 —— 可灵也有 adaptive,但它的文生视频
   * 没有素材可跟随,默认应当是确定的 16:9。写成数据,而不是再让一条启发式去猜。
   */
  defaultRatio: string
  /**
   * 是否接受 `duration: -1`（智能时长,模型自己决定输出长度）。
   *
   * Seedance 与万相都收;可灵只收 3–30 的整数,给 -1 会被网关当成「时长非法」拒掉。
   * UI 据此决定下拉里画不画「✨ 智能」,切到不收的模型时把 -1 换成默认秒数。
   */
  smartDuration: boolean
  /** 是否有「文档 / 网页链接」入参槽（仅万相 3.0）。曾经靠 `provider === 'miau'` 推,可灵也是 miau。 */
  documentSlot: boolean
  /**
   * 参考素材必须是**公网 http(s) 直链**:不收 base64 内联、不收 `asset://` 素材库引用。
   *
   * 满足时组包前的素材解析会走「先中转 COS、中转失败就报错」那一路（见
   * `withSourceVideoRelay`），而不是把中转失败降级成 data URL —— 降级之后上游只会回
   * 一句看不懂的 400,把「COS 不通」这个真实原因盖掉。
   */
  publicUrlMediaOnly: boolean
  /**
   * 上游是否消费「联网搜索」开关(请求体 `tools: [{type:'web_search'}]`)。
   *
   * 只有 Seedance 经 vvdance / 平台网关会把它发出去;万相、可灵、深度捕捉的请求构造里
   * 根本没有这个字段 —— 界面上摆着一个开关、打开了什么都不会发生,比没有更糟。
   * UI 据此决定画不画「🌐 联网」。
   */
  webSearch: boolean
  /**
   * 是否收「分镜」(多镜头):请求体 `metadata.multi_shot / shot_type / multi_prompt`。
   *
   * 只有可灵两款收;Seedance / 万相的请求构造里没有这组字段,摆一个分镜编辑器、写进去的镜头却
   * 一个都不会发出去,比没有更糟。规则(1~6 个镜头、每镜 ≤512 字、整数秒、时长之和 = 总时长)见
   * `klingMultiShot.ts`。
   */
  multiShot: boolean
  /**
   * 这个模型开放哪几种生成模式。
   *
   * ⚠️ 别把它和 `taskModes` 搞混（我第一版就搞混了）：
   *
   *   - `modes` 是**工作台 UI 模式**,决定这张卡收哪几类素材。「编辑视频 /
   *     延长视频」Seedance 全家都有 —— 在 2.5 之前它们只是素材组合预设
   *     (edit 带图+视频+音频、extend 只带视频),发出去是一次普通生成。
   *   - `taskModes` 是**上游 API 参数**,按模型声明,由
   *     `taskModeForCard` 按这张表派生,其余模型返回 undefined。
   *
   * 所以 Seedance 四个型号的 `modes` 都是全集;这个字段今天唯一真正收窄的是
   * 万相 3.0。
   */
  modes: readonly VideoWorkbenchMode[]
  /** 固定秒数区间；`-1`（智能时长）任何模型都额外允许。 */
  duration: { min: number; max: number }
  /**
   * 上游接受的 `resolution` 白名单。
   *
   * 内部一律小写(`'720p'`),UI 与校验都按这个口径;万相上行要的是大写 `'720P'`,
   * 由它的请求组包在最后一刻转换 —— 不把大小写差异漏进 UI。
   */
  resolutions: readonly string[]
  /**
   * 平台余额(Miau 网关 → 方舟)下的分辨率白名单;缺省 = 与 `resolutions` 相同。
   *
   * 存在是因为同一个别名两条路的上限不一样:自填 Key 直连 vvdance,文档 2.2.1 写明 2.5 只有
   * 480p / 720p;走网关则是方舟本身,2.5 支持 1080p,网关也已放开 4K(样片升 4K 与普通 4K 同一
   * 套计价)。不拆开的话,要么自填 Key 用户在下拉里选到上游会 400 的档位,要么平台用户永远选不到。
   * 读取一律走 `resolutionsFor(alias, billing)`,别直接读这个字段。
   */
  platformResolutions?: readonly string[]
  maxImages: number
  maxVideos: number
  maxAudios: number
  /** 三类素材加总的上限（文档只给了 2.5 的口径）。 */
  maxMaterialsTotal: number
  /** 空数组 = 该模型没有 edit/extend。 */
  taskModes: readonly SeedanceTaskMode[]
  /** 传 `subtitleEraseEnabled=true` 是否被接受（否则上游 400）。 */
  subtitleErase: boolean
  /** 是否允许「只有音频、没有图/视频」的参考组合。 */
  audioOnlyReference: boolean
  /**
   * 「源视频变换」型模型(目前只有深度捕捉)。
   *
   * 与生成模型的区别决定了它要绕开几条通用规则,所以单列一个字段而不是在各处写
   * `alias === 'depth'`(那样下一个同类模型进来要改一圈):
   *
   *   - 输入**恰好一段**源视频,不收图 / 音频、不读提示词;
   *   - 没有时长 / 画幅 / seed 这些参数 —— 输出时长随源视频,所以不按 `duration` 校验;
   *   - `modes` 为空:没有「工作台模式」可言,也就不进工作台下拉。
   */
  sourceVideoTransform: boolean
}

/** Seedance 全家的画幅集合。万相不一样（有 adaptive、没有 21:9），见它那行。 */
const SEEDANCE_RATIOS: readonly string[] = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'] as const

/**
 * apihk 的画幅:官方文档(apihelp.chinarouter.net/zh/videos/seedance)列的是
 * `16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 / adaptive`,比别的 Seedance 渠道多一个 `adaptive`
 * (跟随首帧 / 参考素材自动定;2.5 的首帧、首尾帧、编辑、延长任务只能用它)。
 */
const APIHK_RATIOS: readonly string[] = [...SEEDANCE_RATIOS, 'adaptive'] as const

/** 视频输出封装(`output_format`)。`mov` 适合专业后期,个别播放器可能不兼容。 */
export type VideoOutputFormat = 'mp4' | 'mov'
export const VIDEO_OUTPUT_FORMATS: readonly VideoOutputFormat[] = ['mp4', 'mov'] as const

/** 不可信值收成合法的输出封装;认不出的返回 undefined(= 不带这个字段,上游走缺省 mp4)。 */
export function coerceVideoOutputFormat(raw: unknown): VideoOutputFormat | undefined {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (VIDEO_OUTPUT_FORMATS as readonly string[]).includes(value) ? (value as VideoOutputFormat) : undefined
}

/**
 * 万相的画幅。`adaptive` 是官方默认值（跟随输入素材与意图自动定），
 * 且**没有** 21:9。
 */
const WAN3_RATIOS: readonly string[] = ['adaptive', '16:9', '9:16', '4:3', '3:4', '1:1'] as const

/** 万相 HappyWan 在万相 3.0 基础上新增 `21:9` 画幅。 */
const HAPPYWAN_RATIOS: readonly string[] = [...WAN3_RATIOS, '21:9'] as const

/** 万相 3.0：只开四种，理由见下面 `wan3` 那行的注释。 */
const WAN3_MODES: readonly VideoWorkbenchMode[] = [
  'text2video',
  'first_frame',
  'first_last_frame',
  'multimodal_ref',
] as const

/** 万相 HappyWan：在万相 3.0 四种模式之上，官方支持视频编辑（edit）与视频延长（extend）。 */
const HAPPYWAN_MODES: readonly VideoWorkbenchMode[] = [
  ...WAN3_MODES,
  'edit_video',
  'extend_video',
] as const

/**
 * 可灵 4.0 / 4.0 Omni 的画幅（new-api #183 `klingRatio`：21:9 / 16:9 / 9:16 / 1:1 /
 * adaptive,别的一律 400）。没有 4:3 / 3:4,与 Seedance 不同。
 */
const KLING_RATIOS: readonly string[] = ['16:9', '9:16', '1:1', '21:9', 'adaptive'] as const

/** 可灵 4.0 只有文生 / 首帧 / 首尾帧 —— 没有参考图、参考视频（网关会回「需要 Omni」）。 */
const KLING_MODES: readonly VideoWorkbenchMode[] = ['text2video', 'first_frame', 'first_last_frame'] as const

/** 可灵 4.5 文生画幅（TokenHub 官方 6 档）。没有 adaptive：图生不传画幅。 */
const KLING45_RATIOS: readonly string[] = ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'] as const

/**
 * Omni 在 4.0 之上多一个「全能参考」:参考图 + 参考视频。**没有**单独的「参考图」模式
 * (与全能参考重复,万相同理),也没有编辑 / 延长视频 —— 网关的 `base_video` 编辑角色
 * 桌面端还没接。
 */
const KLING_OMNI_MODES: readonly VideoWorkbenchMode[] = [...KLING_MODES, 'multimodal_ref'] as const

// 方舟 2.6 系列。分辨率、时长按 Miau new-api 080707958，参考素材和封装按
// sora-ui #371。两个钱包均走同一网关，无 480p 样片。编辑 / 延长沿用全能参考链路。
const SEEDANCE_26: SeedanceModelCapabilities = {
  provider: 'vvdance',
  channel: 'volcengine',
  assetRefs: 'library',
  draft: false,
  ratios: SEEDANCE_RATIOS,
  seedMax: 4_294_967_295,
  modes: ALL_VIDEO_WORKBENCH_MODES,
  duration: { min: 4, max: 30 },
  resolutions: ['720p', '1080p', '4k'],
  outputFormats: ['mp4', 'mov'],
  maxImages: 30,
  maxVideos: 10,
  maxAudios: 10,
  maxMaterialsTotal: 50,
  taskModes: ['edit', 'extend'],
  subtitleErase: false,
  audioOnlyReference: true,
  sourceVideoTransform: false,
  defaultRatio: '16:9',
  smartDuration: true,
  documentSlot: false,
  publicUrlMediaOnly: false,
  webSearch: true,
  multiShot: false,
}

/**
 * 各模型的上游约束 —— 「9/3/3」「4-15」这类数字的**唯一**出处。
 *
 * 此前它们散在 videoTools / videoWorkbenchTools / modes / cardSpec 至少五处,
 * 加一个模型就要同时改五处、漏一处就是运行时 400。数字出自 vvdance 开发文档
 * (版本 2026-08-08) 第 2.2.1（4k 归属）、2.3（时长区间）、2.4（擦字幕归属）、
 * 4.9（2.5 的素材上限与 taskMode）节。
 */
const BASE_VIDEO_CAPABILITIES: Record<
  Exclude<SeedanceModelAlias, BaiduVideoModel>,
  SeedanceModelCapabilities
> = {
  '2.0': {
    provider: 'vvdance',
    channel: 'volcengine',
    assetRefs: 'library',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p', '1080p', '4k'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: true,
    multiShot: false,
  },
  '2.0-fast': {
    provider: 'vvdance',
    channel: 'volcengine',
    assetRefs: 'library',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    // 1080p 只配 2.0 —— 这条不是文档写的（文档只点名 4k 归 2.0 独占），是
    // videoTools 早先就立着的实战规则，收编进表时原样保留，不擅自放宽。
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: true,
    multiShot: false,
  },
  '2.0-mini': {
    provider: 'vvdance',
    channel: 'volcengine',
    assetRefs: 'library',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: true,
    multiShot: false,
  },
  '2.5': {
    provider: 'vvdance',
    channel: 'volcengine',
    assetRefs: 'library',
    // 样片只有 2.5 有(Flash 没有,见下)。
    draft: true,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 30 },
    resolutions: ['480p', '720p'],
    // 自填 Key(vvdance)只有 480p / 720p;平台余额走网关 → 方舟,多开 1080p 与 4k。
    platformResolutions: ['480p', '720p', '1080p', '4k'],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
    maxMaterialsTotal: 50,
    taskModes: ['edit', 'extend'],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: true,
    multiShot: false,
  },
  /**
   * Seedance 2.5 Flash(`doubao-seedance-2-5-flash-261115`,方舟 2026-11-15 开放)。
   *
   * 数字出自 Miau 网关接入说明(2026-11-16)第 2.1 节,转述方舟「使用前必读」能力表:
   * 与 2.5 **只差四处** —— 分辨率只有 480p / 720p(传 1080p / 2k / 4k 上游直接报错)、
   * 不支持样片、参考素材上限 10 图 / 5 视频 / 5 音频、(单价更低,见 pricing.ts)。时长
   * 4–30 秒、任务类型(edit / extend)、纯音频参考都与 2.5 一致。
   *
   * 没有 `platformResolutions`:Flash 不分自填 Key / 平台余额两套口径,两条路都是 480p / 720p。
   *
   * ⚠️ 这几项**照 2.5 填、没有单独验证**:`webSearch`(接入说明的差异表没把它列为不同,
   * 网关也是整份透传 `metadata.tools`)、`smartDuration`(edit 任务要 -1,Flash 既然收 edit
   * 就得收 -1)、edit / extend 的 `taskMode` 在 Flash 上是否被上游接受(接入说明原话
   * 「Flash 本身没有单独验证」)。真机核实后若不同,只改这张表里对应的字段。
   * 总数 `maxMaterialsTotal` 取 20 = 10+5+5(三类各自打满;官方没有单独的总数上限)。
   */
  '2.5-flash': {
    provider: 'vvdance',
    channel: 'volcengine',
    assetRefs: 'library',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 30 },
    resolutions: ['480p', '720p'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxMaterialsTotal: 20,
    taskModes: ['edit', 'extend'],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: true,
    multiShot: false,
  },
  '2.6': SEEDANCE_26,
  '2.6-flash': {
    ...SEEDANCE_26,
    resolutions: ['720p', '1080p'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxMaterialsTotal: 20,
  },
  /**
   * Roneyun-cn 渠道的 Seedance(`cn-seedance-2.0` / `-2.0-fast` / `-2.0-mini` / `-2.5`),经 Miau 网关,
   * 平台余额与自填 Miau Key 两个钱包都能用(2026-11-17 接入,网关侧由协作者同步在做)。
   *
   * 起点是用户的话(2026-11-17):「这个渠道所有能力和我们自己的火山渠道一样」,所以四行先抄自
   * `2.0` / `2.0-fast` / `2.0-mini` / `2.5`(时长、分辨率、素材上限、edit / extend、智能时长、
   * 平台余额下 2.5 的 1080p / 4k)。
   *
   * ## 与火山渠道**不同**的一处(素材)
   *
   * **素材**(用户原话「不需要管人像库…切换的时候就别发人像库 id,只发公网 url」):
   *  - `assetRefs: 'public-url'` —— 不登记、不核验人像库;卡上已有的 `asset://` 在提交前换回公网地址
   *    (见 `main/services/seedance/assetPublicUrl.ts`),换不出来就拦下,一个 id 都不发;
   *  - `publicUrlMediaOnly: true` —— 本地文件一律先中转成公网链接,不走 ≤512KB 的 base64 内联。
   *
   * ## 样片与联网搜索:2026-11-17 网关拒、2026-11-18 起放开
   *
   * 11-17 网关适配器(new-api #203)在预扣前就拒掉 `draft` / `draft_task` / `tools`(实测都回 400),
   * 所以当时这几行是 `draft: false` / `webSearch: false`。11-18 网关侧改成原样透传
   * (new-api #205 放开 draft / tools;#206 / #207 / #209 让成片的 `draft_task.id` 换成上游那一层的
   * `cgt-…` 号 —— Roneyun 创建任务只回 `task_…`,`cgt-…` 要等轮询才有,网关把它单独存成
   * `metadata.provider_task_id`),随后落到生产。据此:
   *  - **样片只开 `cn-seedance-2.5`**(`draft: true`),与火山行一致 —— 样片是 2.5 独有的;
   *    `cn-seedance-2.0-mini` 带 draft 上游回 400「draft is not supported」(2026-11-18 实测,没有扣费),
   *    2.0 / 2.0-fast 照火山行不开。样片的桌面端规则不变:只在平台余额下可用(见 `seedanceDraft.ts`);
   *  - **联网搜索四行都开**(`webSearch: true`),与火山行一致。实测只有 `cn-seedance-2.0-mini` 带
   *    `tools:[{type:'web_search'}]` 网关 200、任务 `completed`;2.0 / 2.0-fast / 2.5 没有单独跑过。
   *    响应里没有工具调用 / 用量字段,所以「搜索真的执行了」没有证据,只证明不再被拒。
   *
   * ⚠️ 样片 → 成片的完整链路(样片 → 轮询到成功 → 1080p 成片)**我们没有真跑通过**:11-18 上午那次
   * 成片被上游拒(`draft task task_… not found for current user`,当时发的还是 `task_…`),
   * #207 / #209 修的就是这个;修好之后用户说「修复成功了」,但桌面端这边没有再花钱实测。
   *
   * ## 实测过的 / 没实测的(2026-11-17,自填 Miau Key)
   *
   * 实测:经 `POST /v1/video/generations` 提交 `cn-seedance-2.0-mini` / 480p / 4 秒 / 不带音频 / 一张公网
   * 参考图,`queued → running → succeeded`,109 秒出片,结算 = completion_tokens × model_ratio(11.5)。
   * 没实测:平台余额那个钱包、720p 及以上、cn-2.0 / Fast / 2.5 三个模型、edit / extend、音频参考。
   * 上游价目页只列了 cn-2.0 与 mini 的 480p / 720p、2.5 到 1080p,所以 cn-2.0 的 1080p / 4k、
   * cn-2.5 的 4k 是「照火山抄」而非实测。哪一项被上游拒,只改这里对应的字段,
   * 界面 / 校验 / MCP 说明都读这张表。
   */
  'cn-seedance-2.0': {
    provider: 'vvdance',
    channel: 'roneyun-cn',
    assetRefs: 'public-url',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p', '1080p', '4k'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: true,
    multiShot: false,
  },
  'cn-seedance-2.0-fast': {
    provider: 'vvdance',
    channel: 'roneyun-cn',
    assetRefs: 'public-url',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: true,
    multiShot: false,
  },
  'cn-seedance-2.0-mini': {
    provider: 'vvdance',
    channel: 'roneyun-cn',
    assetRefs: 'public-url',
    draft: false,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: true,
    multiShot: false,
  },
  'cn-seedance-2.5': {
    provider: 'vvdance',
    channel: 'roneyun-cn',
    assetRefs: 'public-url',
    // 样片:2026-11-18 起网关放开并修好成片换号(见上面「样片与联网搜索」)。只有 2.5 有。
    draft: true,
    ratios: SEEDANCE_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 30 },
    resolutions: ['480p', '720p'],
    platformResolutions: ['480p', '720p', '1080p', '4k'],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
    maxMaterialsTotal: 50,
    taskModes: ['edit', 'extend'],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: true,
    multiShot: false,
  },
  /**
   * apihk 渠道的 Seedance(`dreamina-seedance-2-0` / `-2-0-fast` / `-2-0-mini` / `-2-5` / `-2-5-flash`),
   * 经 Miau 网关的 doubao 任务插件(new-api #217 / #220 / #221,网关渠道:生产 44、测试 38)。
   * 别名就是 apihk 官网上的模型名,原样发。平台余额与自填 Miau Key 两个钱包都能用。
   *
   * ## 与另外两条 Seedance 渠道不同的地方
   *
   *  - **提交与轮询走插件的方舟原生路由** `/doubao/api/v3/contents/generations/tasks`,不是
   *    `/v1/video/generations`(网关的统一入口对这几个名字回 503,见 `videoTransport.createSeedanceApihkTransport`);
   *  - 素材同 Roneyun-cn:`assetRefs: 'public-url'` + `publicUrlMediaOnly: true`(apihk 不认我们的人像库 id);
   *  - **联网搜索不开**:apihk 文档没有这个参数;**样片只开 2.5 一行**(文档:「仅适用于 Seedance 2.5」,样片出成片的
   *    `draft_task` 同样),两个钱包都能用,成片可选 1080p / 4k(上游 `draft_task` 传 720p 会报错)。2.5 另有两个只属于它的入参:
   *    `omni_reference_task_type`(`omniTaskType`)与 `output_format`(`outputFormats`);画幅多一个 `adaptive`;
   *  - 能力数字(时长、分辨率、素材上限、edit / extend)照同名火山行抄;分辨率按插件的能力表收窄:
   *    2.0 到 4k、2.5 到 1080p(两个钱包同一套,没有 `platformResolutions`)、Fast / Mini / Flash 只到 720p。
   *
   * ## 实测过的 / 没实测的(2026-12-01)
   *
   * 实测:生产网关经插件路由提交 `dreamina-seedance-2-0-mini` / 480p / 4 秒 / 文生 / `generate_audio: false`,
   * 出片成功,按上游回报的 completion_tokens 结算(40594 × ¥24.5 / 百万);同一请求带音频那次被上游以
   * 「输出音频疑似版权」拒掉、全额退回。没实测:其余四个模型、参考素材、720p 及以上、智能时长 `-1`、
   * edit / extend、自填 Key 那个钱包。哪一项被上游拒,只改这里对应的字段。
   */
  'dreamina-seedance-2-0': {
    provider: 'vvdance',
    channel: 'apihk',
    assetRefs: 'public-url',
    draft: false,
    ratios: APIHK_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p', '1080p', '4k'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
  'dreamina-seedance-2-0-fast': {
    provider: 'vvdance',
    channel: 'apihk',
    assetRefs: 'public-url',
    draft: false,
    ratios: APIHK_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: true,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
  'dreamina-seedance-2-0-mini': {
    provider: 'vvdance',
    channel: 'apihk',
    assetRefs: 'public-url',
    draft: false,
    ratios: APIHK_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p'],
    maxImages: 9,
    maxVideos: 3,
    maxAudios: 3,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
  'dreamina-seedance-2-5': {
    provider: 'vvdance',
    channel: 'apihk',
    assetRefs: 'public-url',
    draft: true,
    draftBillings: ['platform', 'own-key'],
    omniTaskType: true,
    outputFormats: ['mp4', 'mov'],
    ratios: APIHK_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 30 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 30,
    maxVideos: 10,
    maxAudios: 10,
    maxMaterialsTotal: 50,
    taskModes: ['edit', 'extend'],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
  'dreamina-seedance-2-5-flash': {
    provider: 'vvdance',
    channel: 'apihk',
    assetRefs: 'public-url',
    draft: false,
    ratios: APIHK_RATIOS,
    seedMax: 4_294_967_295,
    modes: ALL_VIDEO_WORKBENCH_MODES,
    duration: { min: 4, max: 30 },
    resolutions: ['480p', '720p'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxMaterialsTotal: 20,
    taskModes: ['edit', 'extend'],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: '16:9',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
  /**
   * 阿里万相 3.0（`wan3.0-video`），经 Miau 网关打 DashScope。
   *
   * 数字出自官方《万相 3.0 视频生成 API 参考》：多模态上限 图 10 / 视频 5 /
   * 音频 5；时长 2–30 秒整数或 `-1`（智能时长）；分辨率 480P/720P/1080P。
   *
   * 模式按产品口径**只开四种**：文生、首帧、首尾帧、全能参考。刻意不开
   * 「参考图」（与全能参考重复）、「编辑视频 / 延长视频」（官方虽有视频延长，
   * 但不在本次范围内）。
   *
   * `maxMaterialsTotal` 取 20 = 10+5+5，即三类各自打满 —— 官方没有单独的总数
   * 上限，所以这里不额外收紧。
   */
  wan3: {
    provider: 'miau',
    channel: 'wan',
    assetRefs: 'none',
    draft: false,
    ratios: WAN3_RATIOS,
    // 官方写明 [0, 2147483647]，比 Seedance 的 uint32 小一半。
    seedMax: 2_147_483_647,
    modes: WAN3_MODES,
    duration: { min: 2, max: 30 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxMaterialsTotal: 20,
    taskModes: [],
    // 擦字幕是 Seedance 侧的开关，万相没有对应参数，传了会被上游拒。
    subtitleErase: false,
    // 官方允许「只给参考音频」的组合。
    audioOnlyReference: true,
    sourceVideoTransform: false,
    defaultRatio: 'adaptive',
    smartDuration: true,
    documentSlot: true,
    publicUrlMediaOnly: false,
    webSearch: false,
    multiShot: false,
  },
  /**
   * 万相 3.0 Prime（`wan3.0-video-prime`）—— 同一家、同一套协议、同一枚 Miau Key，
   * 只是上游 slug 与单价不同。
   *
   * **能力逐项与 wan3 相同**（2026-08-31 与用户确认）。这里写成展开的一份而不是
   * `{ ...wan3 }` 扩展：能力表是「这个档位的规格」的真源，两档将来完全可能分叉
   * （官方给 prime 单独放宽时长或分辨率都不奇怪），而扩展写法会让分叉那天的 diff
   * 看起来像是在“改 wan3”。多几行换一处清晰的归属。
   *
   * 价格不同 —— 见 `video-workbench/pricing.ts` 的 `CNY_PER_SECOND`：网关实测
   * `model_price` 为 0.6（wan3）与 0.8（prime），按次计费。
   */
  'wan3-prime': {
    provider: 'miau',
    channel: 'wan',
    assetRefs: 'none',
    draft: false,
    ratios: WAN3_RATIOS,
    seedMax: 2_147_483_647,
    modes: WAN3_MODES,
    duration: { min: 2, max: 30 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxMaterialsTotal: 20,
    subtitleErase: false,
    audioOnlyReference: true,
    taskModes: [],
    sourceVideoTransform: false,
    defaultRatio: 'adaptive',
    smartDuration: true,
    documentSlot: true,
    publicUrlMediaOnly: false,
    webSearch: false,
    multiShot: false,
  },
  /**
   * 阿里万相 HappyWan 正式版（`happywan`），经 Miau 网关打 DashScope。
   *
   * 相对 wan3 的差异（对齐 new-api #226 与 sora-ui #352）：
   * - 时长放宽到 2–45 秒整数或 -1（智能时长）；
   * - 画幅增加 21:9；
   * - 多模态上限放宽到 50 图 / 10 视频 / 10 音频（合计 70）；
   * - 不支持 documentOrLink、seed、prompt_extend，仍不走人像库（只收公网 URL）。
   */
  happywan: {
    provider: 'miau',
    channel: 'wan',
    assetRefs: 'none',
    draft: false,
    ratios: HAPPYWAN_RATIOS,
    seedMax: 0,
    modes: HAPPYWAN_MODES,
    duration: { min: 2, max: 45 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
    maxMaterialsTotal: 70,
    subtitleErase: false,
    audioOnlyReference: true,
    taskModes: ['edit', 'extend'],
    sourceVideoTransform: false,
    defaultRatio: 'adaptive',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: false,
    multiShot: false,
  },
  /**
   * 阿里万相 HappyWan 高速版（`happywan-prime`），能力与标准版对齐，默认 1.5 倍单价。
   */
  'happywan-prime': {
    provider: 'miau',
    channel: 'wan',
    assetRefs: 'none',
    draft: false,
    ratios: HAPPYWAN_RATIOS,
    seedMax: 0,
    modes: HAPPYWAN_MODES,
    duration: { min: 2, max: 45 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
    maxMaterialsTotal: 70,
    subtitleErase: false,
    audioOnlyReference: true,
    taskModes: ['edit', 'extend'],
    sourceVideoTransform: false,
    defaultRatio: 'adaptive',
    smartDuration: true,
    documentSlot: false,
    publicUrlMediaOnly: false,
    webSearch: false,
    multiShot: false,
  },
  /**
   * 可灵 4.0（`kling-v4-vod`）—— 腾讯云 VOD AIGC 的可灵,经 Miau 网关(渠道类型 76)。
   *
   * 数字出自网关契约(new-api #183 `relay/channel/task/tencentvod/kling.go`):
   * 时长 3–30 整数(**没有智能时长**,给 -1 会被拒)、分辨率 720p / 1080p / 2k / 4k、
   * 画幅 21:9 / 16:9 / 9:16 / 1:1 / adaptive。
   *
   * 4.0 只接 **文生 / 首帧 / 首尾帧**:没有参考图、参考视频(带 `reference_image` 角色会被
   * 网关回「需要 kling-v4-omni-vod」),所以 `maxImages: 2` 只够首帧 + 尾帧,视频 / 音频 0。
   * 没有 seed、联网搜索、擦字幕、样片;参考音频一律不收。
   */
  kling4: {
    provider: 'miau',
    channel: 'kling',
    assetRefs: 'none',
    draft: false,
    ratios: KLING_RATIOS,
    seedMax: 0,
    defaultRatio: '16:9',
    smartDuration: false,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: true,
    modes: KLING_MODES,
    duration: { min: 3, max: 30 },
    resolutions: ['720p', '1080p', '2k', '4k'],
    maxImages: 2,
    maxVideos: 0,
    maxAudios: 0,
    maxMaterialsTotal: 2,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
  },
  /**
   * 可灵 4.0 Omni（`kling-v4-omni-vod`）—— 同一家、同一套协议,多了参考素材。
   *
   * 网关限制:参考图 ≤ 10、参考视频 ≤ 5、**文件 + 主体 + 音色合计 ≤ 15**;没有音频参考。
   * `maxMaterialsTotal` 取 15 = 10 + 5 里能同时用上的最大值(即图视频合计 ≤ 15)。
   * 参考视频的**总时长 ≤ 30 秒**网关不预检(上游才判),所以在 SKILL / MCP 说明里写明。
   *
   * 主体(subjects)与音色(voices)要先在腾讯云 VOD 里建好 id,桌面端没有建主体的入口,
   * 这一版**不接**;首帧 / 首尾帧 Omni 也收。价格与 4.0 相同(网关 `ModelPrice` 同一行)。
   */
  'kling4-omni': {
    provider: 'miau',
    channel: 'kling',
    assetRefs: 'none',
    draft: false,
    ratios: KLING_RATIOS,
    seedMax: 0,
    defaultRatio: '16:9',
    smartDuration: false,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: true,
    modes: KLING_OMNI_MODES,
    duration: { min: 3, max: 30 },
    resolutions: ['720p', '1080p', '2k', '4k'],
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 0,
    maxMaterialsTotal: 15,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
  },
  /**
   * 可灵 4.5 Preview（`kling-video-v4.5-preview`）—— TokenHub，经 Miau 网关插件路由
   * `/kling-tokenhub/*`（渠道类型 66）。不是腾讯云 VOD 的可灵 4.0。
   *
   * 文生 / 首帧 / 首尾帧 / 参考图（1–9 张，不能和首尾帧混用）。分辨率只有 480p / 1080p。时长 3–45 秒整数。
   * 文生和参考图画幅 16:9 / 9:16 / 1:1 / 21:9 / 4:3 / 3:4；首帧 / 首尾帧不传画幅。
   * 样片模式：480p 样片生成后 14 天内可一键转 1080p 正片（`/kling-tokenhub/draft-to-video`，不支持 4K），
   * 两个钱包均开放（成片须与样片同一个钱包）。没有参考视频、音频、分镜、联网搜索。
   * 按秒计费：480p ¥0.40，1080p ¥1.50。
   */
  kling45: {
    provider: 'miau',
    channel: 'kling',
    assetRefs: 'none',
    draft: true,
    draftBillings: ['platform', 'own-key'],
    draftFinalResolutions: ['1080p'],
    draftTtlDays: 14,
    ratios: KLING45_RATIOS,
    seedMax: 0,
    defaultRatio: '16:9',
    smartDuration: false,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
    modes: [...KLING_MODES, 'reference_images'],
    duration: { min: 3, max: 45 },
    resolutions: ['480p', '1080p'],
    maxImages: 9,
    maxVideos: 0,
    maxAudios: 0,
    maxMaterialsTotal: 9,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: false,
  },
  /**
   * Seed Audio 1.5。同步 `/v1/audio/speech`，不走视频任务。
   *
   * 视频参考 / 音视频参考 / 视频翻配带 `include: ["video_url"]`，成品是能播放的视频。
   * 文生、音频参考、图片参考、分轨只出音频。分辨率和时长不发给上游，列在这里只是让
   * 从别的卡片带过来的档位能通过 `canStart`。默认模式是视频参考（`modes[0]`）。
   */
  'seed-audio-1.5': {
    provider: 'miau',
    channel: 'audio',
    assetRefs: 'none',
    draft: false,
    ratios: ['16:9'],
    seedMax: 0,
    defaultRatio: '16:9',
    smartDuration: false,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
    modes: ['audio_video', 'audio_av', 'audio_dub', 'audio_text', 'audio_ref', 'audio_image', 'audio_separate'],
    duration: { min: 4, max: 15 },
    resolutions: ['480p', '720p', '1080p', '2k', '4k'],
    maxImages: 1,
    maxVideos: 1,
    maxAudios: 6,
    maxMaterialsTotal: 7,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: true,
    sourceVideoTransform: false,
  },
  /**
   * 深度捕捉 —— 把一段视频转成**灰度深度视频**(近亮远暗,可作运动参考)。
   *
   * 上游是 Miau 网关的腾讯云点播渠道(渠道类型 76,「视频深度估计」),取代了已下线的
   * RunningHub;模型名仍是 `rh-video-depth-480p|720p|1080p`。腾讯这个接口**没有分辨率
   * 参数,三档产物一致、同价**,`resolutions` 保留三个只是为了沿用模型名(调用方不用改);
   * 按次计费(网关默认单价 ¥0.5,腾讯没公布价格,以账单为准),与源视频时长、体积无关。
   *
   * 限制 —— 详见 `depth/model.ts` 文件头:
   *   - 源视频必须是**公网 http(s) URL**(上游自己去拉,没有 base64 兜底),所以走 COS 中转;
   *   - 腾讯没公布源视频的时长 / 体积上限,只实测过 5 秒的短片;本地 100 MB 的拦截是桌面端
   *     自己设的保守上限,不是上游的。
   *
   * 其余字段是占位:`duration` 区间(1–180)不代表任何上游限制,实际也不参与校验
   * (`sourceVideoTransform` 跳过时长检查);`seedMax: 0` 表示没有 seed 这个参数;
   * `modes: []` 让它留在工作台之外。
   */
  depth: {
    provider: 'miau',
    // 不进工作台,选择器里没有它;`other` 只是占位。
    channel: 'other',
    assetRefs: 'none',
    draft: false,
    ratios: ['adaptive'],
    seedMax: 0,
    modes: [],
    duration: { min: 1, max: 180 },
    resolutions: ['480p', '720p', '1080p'],
    maxImages: 0,
    maxVideos: 1,
    maxAudios: 0,
    maxMaterialsTotal: 1,
    taskModes: [],
    subtitleErase: false,
    audioOnlyReference: false,
    sourceVideoTransform: true,
    defaultRatio: 'adaptive',
    smartDuration: false,
    documentSlot: false,
    publicUrlMediaOnly: true,
    webSearch: false,
    multiShot: false,
  },
}

// 同款模型沿用原生协议的素材上限和模式，但百度两种钱包都经网关，均只发公网 URL。
function baiduProxy(base: keyof typeof BASE_VIDEO_CAPABILITIES): SeedanceModelCapabilities {
  const { platformResolutions, ...caps } = BASE_VIDEO_CAPABILITIES[base]
  return {
    ...caps, channel: 'baidu', assetRefs: 'public-url', publicUrlMediaOnly: true,
    resolutions: platformResolutions ?? caps.resolutions,
    subtitleErase: false,
    ...(caps.draft ? { draftBillings: ['platform', 'own-key'] as const } : {}),
  }
}

// 百度可灵/海螺/Magi 走 content 数组，不是腾讯可灵的 metadata 协议。
function baiduContent(
  min: number, max: number, resolutions: readonly VideoResolution[], maxImages = 0,
  references = false, ratios: readonly string[] = SEEDANCE_RATIOS,
): SeedanceModelCapabilities {
  return {
    provider: 'vvdance', channel: 'baidu', assetRefs: 'public-url', publicUrlMediaOnly: true,
    defaultRatio: '16:9', ratios, resolutions, duration: { min, max }, smartDuration: false,
    modes: references ? [...KLING_MODES, 'reference_images'] : maxImages ? KLING_MODES : ['text2video'],
    maxImages, maxVideos: 0, maxAudios: 0, maxMaterialsTotal: maxImages,
    draft: false, seedMax: 0, taskModes: [], subtitleErase: false, audioOnlyReference: false,
    sourceVideoTransform: false, documentSlot: false, webSearch: false, multiShot: false,
  }
}

export const SEEDANCE_MODEL_CAPABILITIES: Record<SeedanceModelAlias, SeedanceModelCapabilities> = {
  ...BASE_VIDEO_CAPABILITIES,
  'bd-seedance-2.5': baiduProxy('2.5'),
  'bd-seedance-2.5-flash': baiduProxy('2.5-flash'),
  'bd-seedance-2.0': baiduProxy('2.0'),
  'bd-seedance-2.0-fast': baiduProxy('2.0-fast'),
  'bd-seedance-2.0-mini': baiduProxy('2.0-mini'),
  'bd-wan3.0-video': baiduProxy('wan3'),
  'bd-wan3.0-video-prime': baiduProxy('wan3-prime'),
  'bd-happywan': baiduProxy('happywan'),
  'bd-happywan-prime': baiduProxy('happywan-prime'),
  'bd-kling-4.0': baiduContent(3, 30, ['720p', '1080p', '4k'], 2),
  'bd-kling-4.0-flash': baiduContent(3, 30, ['720p'], 2),
  'bd-kling-3.0-turbo': baiduContent(3, 15, ['720p', '1080p'], 0, false, ['16:9', '9:16', '1:1']),
  'bd-minimax-h3': baiduContent(4, 15, ['768p', '2k'], 5, true),
  'bd-minimax-h3-max': baiduContent(5, 15, ['480p', '768p'], 2, true),
  'bd-magi-2': baiduContent(4, 30, ['1080p']),
}

export function capabilitiesFor(alias: SeedanceModelAlias): SeedanceModelCapabilities {
  return SEEDANCE_MODEL_CAPABILITIES[alias]
}

/** 该模型是否处于灰测中（UI 仅做灰测视觉标注，仍允许点击选中发起任务）。 */
export function isGrayTestVideoModel(alias: VideoModelAlias | undefined): boolean {
  return Boolean(alias && SEEDANCE_MODEL_CAPABILITIES[alias]?.grayTest)
}

/**
 * 这个模型所在渠道的叫法(「火山方舟」「Roneyun-cn」…)。不在选择器里的渠道(`other`)与认不出的
 * 别名返回 null —— 调用方自己决定不显示还是换一句话,这里不编一个名字出来。
 */
export function videoModelChannelLabel(alias: VideoModelAlias | undefined): string | null {
  const channel = alias ? SEEDANCE_MODEL_CAPABILITIES[alias]?.channel : undefined
  return VIDEO_MODEL_CHANNELS.find((info) => info.id === channel)?.label ?? null
}

/**
 * 这个模型在当前计费来源下可选的分辨率。
 *
 * `billing` 缺省 = 宽松口径(取平台余额那一份):MCP 的预检、IR 往返这类拿不到计费来源的地方
 * 不该误拦合法请求,真正按来源把关的是 `taskManager.submit`(它持有已落锤的 billing)。
 * 只有明确是自填 Key 才收窄到直连能出的那几档。
 */
export function resolutionsFor(
  alias: SeedanceModelAlias,
  billing: VideoBillingSource | undefined,
): readonly string[] {
  const caps = capabilitiesFor(alias)
  return billing === 'own-key' ? caps.resolutions : (caps.platformResolutions ?? caps.resolutions)
}

function unionOf(pick: (caps: SeedanceModelCapabilities) => readonly string[]): readonly string[] {
  return [...new Set(Object.values(SEEDANCE_MODEL_CAPABILITIES).flatMap(pick))]
}

/**
 * 全模型并集 —— 给 MCP 的 zod 枚举用，**逐模型收窄交给 `validateSeedanceRequest`**。
 *
 * 从能力表派生而不是手填。手填那版漏过 `2.5`，代价不只是「设不了 2.5」：导出一块
 * 含 2.5 卡片的板子再 apply，会被 zod 当场拒掉 —— 往返整条断，而卡片本身完全合法。
 * wan3 会以同样的方式漏第二次，所以改成派生：加模型时这里自动跟上。
 */
export const ALL_VIDEO_MODEL_ALIASES: readonly VideoModelAlias[] = Object.keys(
  SEEDANCE_MODEL_CAPABILITIES,
) as VideoModelAlias[]

/**
 * 能进「视频工作台」的模型 = 至少开放了一种工作台模式的。
 *
 * 深度捕捉(`depth`)这类「源视频变换」模型 `modes` 为空:它没有提示词 / 画幅 / 时长这些
 * 卡片字段,只能经 `generate_video` 提交。工作台的 MCP 工具与工程文件导入必须用这份
 * 而不是 `ALL_VIDEO_MODEL_ALIASES`,否则 agent 能往卡片里塞 `depth`,提交那一步
 * 再被 `isSeedanceModelAvailable` 悄悄改回 2.0 —— 用户拿到的是一条普通生成,而不是报错。
 */
export const WORKBENCH_VIDEO_MODEL_ALIASES: readonly VideoModelAlias[] = ALL_VIDEO_MODEL_ALIASES.filter(
  (alias) => SEEDANCE_MODEL_CAPABILITIES[alias].modes.length > 0,
)

/**
 * 这个别名能不能在「生成视频」工作台 / `generate_video` 里被选中。
 *
 * 以前按站点(海外 / 国内)和灰度开关算,是因为两个站点的模型目录不同;vvdance 直连
 * 删除后只剩 Miau 网关一份目录,答案就只取决于能力表里有没有开放工作台模式。
 * 对认不出的值(`undefined`、持久化里的旧别名)返回 false,而不是抛错。
 */
export function isSeedanceModelAvailable(alias: unknown): alias is VideoModelAlias {
  return typeof alias === 'string' && (WORKBENCH_VIDEO_MODEL_ALIASES as readonly string[]).includes(alias)
}

export const ALL_VIDEO_RESOLUTIONS: readonly string[] = unionOf((caps) => [
  ...caps.resolutions,
  ...(caps.platformResolutions ?? []),
])

/** 含万相的 `adaptive` 与 Seedance 的 `21:9` —— 谁支持谁由能力表 `ratios` 说了算。 */
export const ALL_VIDEO_RATIOS: readonly string[] = unionOf((caps) => caps.ratios)

export interface SeedanceRequestShape {
  duration?: number
  resolution?: string
  taskMode?: SeedanceTaskMode
  images?: number
  videos?: number
  audios?: number
  subtitleErase?: boolean
  /** 分镜(仅可灵)。校验规则见 `klingMultiShot.ts`。 */
  multiShot?: KlingMultiShot | null
  /** 卡片 / 请求的总提示词:智能分镜靠它切镜头,校验要判「是否为空」,所以随请求带上。 */
  prompt?: string
  /**
   * 这一次的钱从哪出。决定 2.5 的分辨率口径(见 `resolutionsFor`);不带 = 宽松口径,
   * 由持有真实计费来源的调用方(taskManager)带上才严格。
   */
  billing?: VideoBillingSource
}

/**
 * 提交前把请求按模型能力核一遍,返回人话错误（空数组 = 放行）。
 *
 * 存在的理由是「别等上游 400 才知道」：4k 配 2.5、30 秒配 2.0、edit 不带视频,
 * 这几种都会被上游拒,但错误回到用户面前时已经隔了一次网络往返和一张失败卡片。
 */
/**
 * Seedance 2.5 Draft 样片模式(与 sora-ui / new-api 的 seedanceDraftModeV1 同口径)。
 *
 * - 样片:请求带 `draft: true`,分辨率只能是 480p(按普通 480p 计费),用来便宜地看效果;
 * - 成片:满意后用样片的任务号生成 1080p 正式视频。方舟沿用样片的提示词、参考素材、
 *   时长、比例、seed 与音频开关,**成片请求里重传任何一样都会被拒**;
 * - 样片任务号从创建起 7 天内有效。
 *
 * 只有 2.5 支持。钱包:缺省只在平台余额(经网关)开放 —— 网关按「本人 + 已成功」
 * 查样片并锁它的渠道(new-api #111 / #113),自填 Key 的直连没有这套能力;apihk 的 2.5 例外,
 * 两个钱包都是经 Miau 网关,所以都开(能力表 draftBillings),但成片必须与样片同一个钱包。
 * 成片分辨率统一为 1080p / 4k(见 `SEEDANCE_DRAFT_FINAL_RESOLUTIONS`,apihk 上游对 720p 会报错)。
 */
export const SEEDANCE_DRAFT_RESOLUTION = '480p'
/** 成片缺省分辨率。老卡片 / 老载荷没有 `finalResolution` 时一律按它,行为与加 4K 之前完全一致。 */
export const SEEDANCE_DRAFT_FINAL_RESOLUTION = '1080p'
/**
 * 成片可选的分辨率:样片(480p)之后既可以出 1080p,也可以升 4K。
 *
 * 4K 是同一条「draft_task + resolution」请求,只是 `metadata.resolution` 换成 `4k` —— 网关按这个
 * 值估价并原样透传给方舟。4K 单价以网关价目为准(见 new-api #194),桌面端不估价。
 */
export const SEEDANCE_DRAFT_FINAL_RESOLUTIONS = ['1080p', '4k'] as const
/**
 * 成片分辨率的值域。保留 `'720p'` 仅作能力表扩展与入参识别(收窄函数 `coerceDraftFinalResolution`
 * 只认 1080p / 4k;`coerceDraftFinalResolutionLoose` 保留 `'720p'` 让上游校验证明并明说拒绝)。
 */
export type SeedanceDraftFinalResolution = '720p' | '1080p' | '4k'

/**
 * 把不可信的值收成合法的成片分辨率(渲染端载荷 / MCP 参数 / 旧存档)。
 * 大小写与首尾空白容错;认不出的一律回落 1080p,而不是把任意字符串写进上游请求。
 */
export function coerceDraftFinalResolution(raw: unknown): SeedanceDraftFinalResolution {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (SEEDANCE_DRAFT_FINAL_RESOLUTIONS as readonly string[]).includes(value)
    ? (value as SeedanceDraftFinalResolution)
    : SEEDANCE_DRAFT_FINAL_RESOLUTION
}
/**
 * agent(MCP)被拒绝提交 4K 时给它的话。4K 比 1080p 贵得多且不可撤销,所以「生成」要由用户本人在
 * 视频工作台里点、并在弹窗里二次确认 —— AI 没有这个权限,也没有任何参数能替用户确认。
 * 措辞是写给模型看的:让它转告用户,而不是自己改成 1080p 凑数或反复重试。
 */
export const AGENT_UHD_REFUSAL =
  '4K 生成需要用户本人在视频工作台里二次确认,AI 不能代为确认,所以这次没有提交。'
  + '请告诉用户:在视频工作台那张卡片上选 4K 并点「生成」(样片升 4K 点「生成 4K 成片」),在弹窗里确认两次。'
  + '你可以先用 video_workbench_add_tasks 把 4K 卡片填好(不要自动开始)。不要自己改成 1080p,也不要反复重试。'

/**
 * agent 这次请求是不是在要 4K(普通请求的 `resolution` 或成片的 `finalResolution`);是就返回
 * `AGENT_UHD_REFUSAL`,否则 null。大小写 / 空白容错 —— 否则 `"4K "` 就能绕过去。
 * 样片(`draft`)固定 480p,请求里残留的 4k 不算。只管 4K,别的分辨率是否合法仍由各自的校验负责。
 */
export function agentUhdRefusal(input: {
  resolution?: unknown
  finalResolution?: unknown
  draft?: unknown
}): string | null {
  const is4k = (v: unknown): boolean => typeof v === 'string' && v.trim().toLowerCase() === '4k'
  if (is4k(input.finalResolution)) return AGENT_UHD_REFUSAL
  if (input.draft !== true && is4k(input.resolution)) return AGENT_UHD_REFUSAL
  return null
}

export const SEEDANCE_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * 这个模型有没有样片模式。读能力表的 `draft`,不再写死 `alias === '2.5'` —— 同一个 2.5 挂在
 * 第二条渠道(Roneyun-cn)时这句就成了错话。认不出的别名(旧存档 / 手改的载荷)按没有处理。
 */
export function supportsSeedanceDraft(alias: VideoModelAlias | undefined): boolean {
  return alias !== undefined && SEEDANCE_MODEL_CAPABILITIES[alias]?.draft === true
}

/**
 * 这个模型的样片 / 成片能不能用这个钱包。缺省只有平台余额;apihk 的 2.5 两个钱包都行(见 draftBillings)。
 * 只回答「钱包行不行」,模型有没有样片模式另看 supportsSeedanceDraft。
 */
export function seedanceDraftBillingAllowed(
  alias: VideoModelAlias | undefined,
  billing: VideoBillingSource | undefined,
): boolean {
  if (alias === undefined || billing === undefined) return false
  const wallets = SEEDANCE_MODEL_CAPABILITIES[alias]?.draftBillings ?? ['platform']
  return wallets.includes(billing)
}

/** 这个模型样片出成片可选的分辨率(缺省 1080p / 4k,火山 / Roneyun-cn / apihk 2.5 均走此口径)。 */
export function draftFinalResolutionsFor(alias: VideoModelAlias | undefined): readonly SeedanceDraftFinalResolution[] {
  return (alias !== undefined ? SEEDANCE_MODEL_CAPABILITIES[alias]?.draftFinalResolutions : undefined) ?? SEEDANCE_DRAFT_FINAL_RESOLUTIONS
}

/**
 * 把不可信的成片分辨率收成值域内的一个(720p / 1080p / 4k),认不出的回落 1080p。
 *
 * **不按模型收窄**:模型不开放的档位(如 720p)原样放过,由调用方用
 * `draftFinalResolutionsFor(model).includes(...)` 判断并**明说拒绝** —— 用户或旧载荷显式点名了不开放的档位,
 * 悄悄改成 1080p 出片计费比报错更糟(`taskManager.submit` 与工作台 `finalizeDrafts` 都是这么做的)。
 */
export function coerceDraftFinalResolutionLoose(raw: unknown): SeedanceDraftFinalResolution {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (['720p', '1080p', '4k'] as readonly string[]).includes(value)
    ? (value as SeedanceDraftFinalResolution)
    : SEEDANCE_DRAFT_FINAL_RESOLUTION
}

/** 这个模型的样片有效期（天）：Seedance 2.5 为 7 天，可灵 4.5 Preview 为 14 天。 */
export function draftTtlDaysFor(alias: VideoModelAlias | undefined): number {
  return (alias !== undefined ? SEEDANCE_MODEL_CAPABILITIES[alias]?.draftTtlDays : undefined) ?? 7
}

export function draftTtlMsFor(alias: VideoModelAlias | undefined): number {
  return draftTtlDaysFor(alias) * 24 * 60 * 60 * 1000
}

/** 样片还能不能生成成片:从样片创建起在有效期内（Seedance 7 天 / 可灵 4.5 14 天）。缺创建时间时按可用处理(让网关来判)。 */
export function seedanceDraftExpired(
  createdAt: number | undefined,
  now = Date.now(),
  alias?: VideoModelAlias,
): boolean {
  return typeof createdAt === 'number' && now - createdAt > draftTtlMsFor(alias)
}

export function validateSeedanceRequest(
  alias: SeedanceModelAlias,
  request: SeedanceRequestShape,
): string[] {
  const caps = capabilitiesFor(alias)
  const errors: string[] = []
  const { duration, resolution, taskMode } = request
  const images = request.images ?? 0
  const videos = request.videos ?? 0
  const audios = request.audios ?? 0

  if (taskMode && !caps.taskModes.includes(taskMode)) {
    // 「谁支持」从能力表派生:这句话曾写死「仅 Seedance 2.5」,加 Flash 时就成了错话。
    const taskModeAliases = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as SeedanceModelAlias[])
      .filter((candidate) => SEEDANCE_MODEL_CAPABILITIES[candidate].taskModes.length > 0)
      .join(' / ')
    errors.push(`模型 ${alias} 不支持 taskMode="${taskMode}"，仅 ${taskModeAliases} 支持 edit / extend`)
  } else if (taskMode) {
    // 两个模式都以视频为编辑对象，没有视频就无从编辑/延长。
    if (videos < 1) errors.push(`taskMode="${taskMode}" 必须至少带一段视频参考`)
    if (taskMode === 'edit' && duration !== undefined && duration !== -1) {
      errors.push('taskMode="edit" 的时长固定为 -1（智能时长），不能指定固定秒数')
    }
    if (
      taskMode === 'extend' &&
      (alias === 'happywan' || alias === 'happywan-prime' || alias === 'bd-happywan' || alias === 'bd-happywan-prime') &&
      (images > 0 || audios > 0)
    ) {
      errors.push(`模型 ${alias} 的 taskMode="extend" 仅支持参考视频，不支持图片或音频`)
    }
  }

  // 源视频变换型(深度捕捉)没有时长参数 —— 输出时长随源视频,调用方带不带都不该被拦。
  if (duration !== undefined && duration !== -1 && !caps.sourceVideoTransform) {
    const { min, max } = caps.duration
    if (!Number.isInteger(duration) || duration < min || duration > max) {
      errors.push(
        caps.smartDuration
          ? `模型 ${alias} 的时长支持 ${min}-${max} 秒或 -1，收到 ${duration}`
          : `模型 ${alias} 的时长支持 ${min}-${max} 秒（不支持智能时长 -1），收到 ${duration}`,
      )
    }
  }
  // -1 只对收它的模型放行。可灵给 -1 网关会回「时长非法」,而那一句里没有「这个模型没有
  // 智能时长」的意思 —— 在本地说清楚。深度捕捉没有时长参数,不在此列。
  if (duration === -1 && !caps.smartDuration && !caps.sourceVideoTransform) {
    errors.push(`模型 ${alias} 不支持智能时长（-1），请指定 ${caps.duration.min}-${caps.duration.max} 秒`)
  }

  if (request.multiShot) {
    if (!caps.multiShot) {
      errors.push(`模型 ${alias} 不支持分镜（仅可灵 4.0 / 4.0 Omni 支持）`)
    } else {
      const multiShotError = validateKlingMultiShot(request.multiShot, duration ?? Number.NaN, request.prompt)
      if (multiShotError) errors.push(multiShotError)
    }
  }

  const allowedResolutions = resolutionsFor(alias, request.billing)
  if (resolution && !allowedResolutions.includes(resolution)) {
    errors.push(
      `模型 ${alias} 不支持分辨率 ${resolution}，可用：${allowedResolutions.join(' / ')}`,
    )
  }

  if (request.subtitleErase && !caps.subtitleErase) {
    // 「谁支持」同样从能力表派生(原先写死「仅 2.0 与 2.0-fast」,Roneyun-cn 的同名两档进来就不全了)。
    const eraseAliases = (Object.keys(SEEDANCE_MODEL_CAPABILITIES) as SeedanceModelAlias[])
      .filter((candidate) => SEEDANCE_MODEL_CAPABILITIES[candidate].subtitleErase)
      .join(' / ')
    errors.push(`模型 ${alias} 不支持擦除字幕（仅 ${eraseAliases} 支持）`)
  }

  if (caps.sourceVideoTransform) {
    // 变换型走自己的话术:通用那三条会说成「参考图最多 0 张」,读起来像素材配额问题,
    // 而真相是「这个模型根本不是生成模型,只要一段源视频」。
    if (videos !== 1) {
      errors.push(
        `模型 ${alias} 需要恰好一段源视频（referenceVideos 传 1 个），收到 ${videos} 段`,
      )
    }
    if (images > 0 || audios > 0) {
      errors.push(`模型 ${alias} 只接受一段源视频，不能再带图片 / 音频`)
    }
    return errors
  }

  // 上限为 0 的类别说「不接受」而不是「最多 0 个」:可灵 4.0 没有参考视频、两款可灵都没有
  // 参考音频,「参考音频最多 0 段」读起来像配额问题,而真相是这个模型根本没有这类入参。
  if (images > caps.maxImages) {
    errors.push(
      caps.maxImages === 0
        ? `模型 ${alias} 不接受参考图`
        : `参考图最多 ${caps.maxImages} 张，收到 ${images}`,
    )
  }
  if (videos > caps.maxVideos) {
    errors.push(
      caps.maxVideos === 0
        ? `模型 ${alias} 不接受参考视频${alias === 'kling4' ? '（需要可灵 4.0 Omni）' : ''}`
        : `参考视频最多 ${caps.maxVideos} 段，收到 ${videos}`,
    )
  }
  if (audios > caps.maxAudios) {
    errors.push(
      caps.maxAudios === 0
        ? `模型 ${alias} 不接受参考音频`
        : `参考音频最多 ${caps.maxAudios} 段，收到 ${audios}`,
    )
  }
  if (images + videos + audios > caps.maxMaterialsTotal) {
    errors.push(`素材总数最多 ${caps.maxMaterialsTotal} 个`)
  }

  return errors
}

/**
 * 这一次生成的钱从哪出。
 *
 * 放在三端共享类型里而不是主进程内部,是因为**真相源在渲染层**
 * (`useQuotaStore.billingSource`):意向要经 IPC 载荷一路带到主进程的
 * `transportFor`,途中每一层都要能说出这个类型。
 *
 * 主进程内部同一个联合叫 `GatewayBillingSource`（`seedanceGateway/credentials.ts`）,
 * 那边是「取哪枚 token」的视角、这边是「走哪条上游」的视角,值域刻意保持一致 ——
 * 两个视角必须给出同一个结论,否则就是「按平台余额提交、拿自填 Key 去查」。
 */
export type VideoBillingSource = 'platform' | 'own-key'

/**
 * 一次提交**实际递给上游**的素材地址,按类分列、与提交顺序一致。到这里的都已经是
 * 上游能拉到的 https(本地文件 / data: 图在主进程转存 COS 之后的地址;人像库
 * asset:// 解析后的地址)。给「任务详情」把素材写成地址而不是本机路径 ——
 * 本机路径贴给别人毫无意义,地址才对得上供应商那边的记录。
 */
export interface SeedanceReferenceUrls {
  images: string[]
  videos: string[]
  audios: string[]
}

/** 任务快照（也是 `seedance:task-update` IPC 的载荷）。 */
export interface SeedanceTaskState {
  taskId: string
  /** 发起请求的 db thread id（气泡路由 / 落盘目录），可缺省。 */
  threadId?: string
  prompt: string
  model: SeedanceModelAlias
  resolution: string
  ratio: string
  duration: number
  status: SeedanceTaskStatus
  createdAt: number
  updatedAt: number
  /** succeeded 时上游返回的结果代理地址（有效期未知，仅作兜底）。 */
  videoUrl?: string
  /** 落盘后的本地 mp4 绝对路径（权威结果位置）。 */
  localPath?: string
  /**
   * 转存到历史桶（COS）后的永久 https URL。这是聊天气泡 / 历史记录的
   * 持久来源 —— 不会因上游代理地址过期、也不会因本地文件被清理而失效。
   */
  remoteUrl?: string
  persistence: SeedancePersistence
  /** failed 时的上游错误（code: message）。 */
  error?: string
  /** succeeded 时上游回传的**实际使用**种子（含随机 seed 的最终值,可复现）。 */
  actualSeed?: number
  /**
   * 网关**之后那一跳**的任务号（火山 Ark `cgt-…` / DashScope uuid）。只在走网关时
   * 出现:`taskId` 是网关签发的,找供应商对账他们不认它,认的是这个。第一轮轮询
   * 学到就随广播带出,此后每条广播都带着(状态对象上一直挂着)。
   */
  upstreamTaskId?: string
  /**
   * 再往下一层的外部任务号:Roneyun-cn 渠道的火山 `cgt-…`(网关 `metadata.provider_task_id`)。
   * 那条渠道的 `upstreamTaskId` 是 Roneyun 自己的 `task_…`,找火山对账用这个。创建时没有,
   * 轮询到某一轮才学到,此后每条广播都带着;其它渠道没有。
   */
  providerTaskId?: string
  /**
   * 见 `SeedanceReferenceUrls`。提交时从最终 content[] 抽出,一条素材都没有就不给
   * (纯文生视频不摆三个空数组)。合成的预备 / 失败卡片不带。
   */
  referenceUrls?: SeedanceReferenceUrls
  /** 这是一条 Seedance 2.5 样片(480p)。成功后 7 天内可用它的 taskId 生成 1080p 成片。 */
  draft?: boolean
  /** 这是由样片生成的成片:来源样片的任务号。 */
  fromDraftTaskId?: string
  /** 这条任务请求的输出封装;只有请求了非缺省的 `mov` 才会有(缺省 = mp4),落盘按它定扩展名。 */
  outputFormat?: VideoOutputFormat
  /** succeeded 时上游回传的 usage.completion_tokens（计费口径,文档 9.1）。 */
  completionTokens?: number
  /**
   * succeeded 时上游回传的**实际出片秒数**（万相 `usage.output_video_duration`）。
   *
   * 与 `completionTokens` 互斥：按 token 计费的模型给前者，按秒计费的给后者。
   * 不合成一个字段，是因为两者单位与单价表都不同 —— 合了之后必须再带一个
   * 「这个数是什么」的标记，等于把类型信息塞进值里。
   */
  billedSeconds?: number
  /**
   * 渲染端用的「气泡身份」。generate_video 在真正 createTask 之前先用一个临时
   * clientId 广播一张「准备中」卡片；createTask 成功后真实任务的每条广播都带
   * 同一个 clientId，渲染端据此复用同一张卡片（见 SeedanceTaskListener）。
   * 缺省时（手动 MCP 调用等）渲染端回退用 taskId。
   */
  clientId?: string
  /**
   * 客户端合成相位（仅 `announcePreparing` 的预备卡片设置；上游真实任务的
   * 每条广播都不带）。用来把「createTask 之前的素材准备阶段」与上游 `queued`
   * 区分开：渲染端见到 `preparing` 显示「正在准备素材…」，而真实 `queued`
   * 仍显示「排队中」。不进入 `SeedanceTaskStatus`（那是 Ark 上游状态原样）。
   */
  phase?: 'preparing'
  /**
   * 任务来源。`workbench` = 「生成视频」工作台页提交（渲染端工作台卡片自行
   * 消费 `seedance:task-update`，SeedanceTaskListener 跳过它们，不产生聊天
   * 气泡/聊天历史）。缺省 = 聊天/MCP `generate_video` 链路，行为不变。
   */
  source?: 'workbench'
  /**
   * 这条任务是**用哪种计费模式建的**。提交时定下,此后轮询、取消、重取过期地址
   * 都必须照它走。
   *
   * 不是装饰字段:平台余额那条路用的是按计费池签发的影子 token,拿用户自填的
   * vvdance key 去查同一个 taskId,上游只会回一句「任务不存在」—— 而卡片会把它
   * 报成「生成失败」,用户以为片子没出来,其实它正在跑、钱也已经花了。
   *
   * 缺省 = 自填 Key（接入网关之前的全部历史任务都是这样）。
   */
  billing?: VideoBillingSource
}

export type SeedanceTaskUpdate = SeedanceTaskState

/**
 * 人像库「本地叠加层」—— 上游素材接口只有 列表/导入,没有改名/删除/分组。
 * 这层在主进程持久化(单一真相源),按 assetId 索引,渲染端 UI 与 MCP agent
 * 共享同一份。删除=隐藏(软删除,可恢复)。
 */
export interface AssetOverlayEntry {
  /** 自定义显示名(覆盖上游 name)。 */
  name?: string
  /** 所属用户自定义分组名;未分组为 undefined。 */
  group?: string
  /** 软删除/隐藏标记。 */
  hidden?: boolean
  /**
   * 本地记住的缩略图地址(导入时我们自己传给上游的那份 COS https 地址)。
   *
   * 上游只对**带字节**导入(data: URL)生成 `previewUrl`;走远程 URL 导入的素材
   * 它不去下载,`sizeBytes` 恒为 0、`previewUrl` 恒为 null(2026-08-03 实测)。
   * 而 >512KB 的文件必须走 COS —— 否则撞 `400 url is too long`。所以大图在
   * 人像库里永远没有上游预览图,只能靠这份自留地址显示。
   */
  thumbUrl?: string
}

export interface PortraitOverlayState {
  /** assetId → 叠加项。 */
  entries: Record<string, AssetOverlayEntry>
  /** 已知的用户自定义分组名(有序,含空分组)。 */
  groups: string[]
}

/** 叠加层变更指令(IPC / MCP 共用)。 */
export type PortraitOverlayMutation =
  | { op: 'rename'; assetId: string; name: string }
  | { op: 'moveToGroup'; assetIds: string[]; group?: string }
  | { op: 'setHidden'; assetIds: string[]; hidden: boolean }
  | { op: 'addGroup'; name: string }
  | { op: 'removeGroup'; name: string }
  /**
   * 记住素材的本地缩略图地址。`assetIds` 通常同时带上游的行 id(`dla-…`)与
   * 真 assetId(`asset-…`):导入是异步的,返回那一刻往往只有行 id,而列表里
   * 两者都在 —— 两个键都存,页面按哪个查都命中。
   */
  | { op: 'setThumb'; assetIds: string[]; thumbUrl: string }
