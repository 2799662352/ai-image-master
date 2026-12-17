/**
 * 「经 Miau 网关提交 Seedance」的请求组包 —— 与 vvdance 直连**平行**的第二条路。
 *
 * ## 与 vvdance 直连的差异只在信封
 *
 * 直连打 Ark 协议 `POST {base}/api/v3/contents/generations/ark/tasks`，body 是扁平的
 * （`content` / `ratio` / `resolution` / `duration` / `generate_audio` 全在顶层，
 * 且**没有顶层 `prompt`**）。网关要的是 `metadata` 包裹 + 一个与 `content[0].text`
 * 重复的顶层 `prompt`。
 *
 * `content[]` 的条目形状两边**逐字节相同**。所以这里刻意不做 `wan3/fromContent.ts`
 * 那样的拆解重组 —— 那 83 行存在的理由是万相的 `metadata.input.media[]` 与 Ark 的
 * `content[]` 结构不同；这条路没有这个问题，重组只会引入下面三条不变量的破坏机会。
 *
 * ## 三条必须活着的不变量（都属于「上游照单全收、结果却不对」）
 *
 * 1. **`role` 在 entry 顶层。** 嵌进 `image_url` 对象里 schema 照样接受，模型却忽略
 *    —— 首帧会静默降级成一张松散的参考图。
 * 2. **持 URL 的键名跟 `type` 走**（`image_url` / `video_url` / `audio_url`），
 *    不能合并成一个通用 `url`。
 * 3. **顺序即编号。** 提示词里的「图片1 / 视频1」按 `content[]` 下标解析，
 *    重排一次上游不报任何错，只是生成的东西不是用户要的。
 *
 * 三条都靠「原样透传那个数组」保住，而不是靠逐条校验 —— 不碰它就破坏不了它。
 *
 * ## 火山原生渠道：`asset://` 必须放行
 *
 * `wan3/request.ts` 花了一整节去拦 `asset://`（DashScope 不认人像库）。这条路正相反：
 * 平台人像库的 `asset://<id>` 引用**正是它存在的理由**。百度等渠道由 transport 在组包前拦截。
 */

import {
  SEEDANCE_DRAFT_RESOLUTION,
  coerceDraftFinalResolution,
  type SeedanceDraftFinalResolution,
  type VideoOutputFormat,
} from '../../../types/seedance'
import type { Kling45CreateBody } from '../kling45/request'
import type { SeedanceContentItem } from '../seedance/types'
import type { Wan3CreateTaskBody } from '../wan3/request'
import type { BaiduContentVideoBody } from './baidu'

export interface SeedanceGatewayGenerateBody {
  model: string
  /**
   * 与 `metadata.content[0].text` 重复的那一份。不是冗余：网关的 OpenAI 兼容层按顶层
   * `prompt` 做路由与日志，`content[]` 原样转给上游。缺了顶层这份会被当成空提示词。
   */
  prompt: string
  metadata: {
    content: SeedanceContentItem[]
    duration: number
    ratio: string
    resolution: string
    generate_audio: boolean
    output_format?: VideoOutputFormat
    /** Seedance 2.5 样片:网关原样透传给方舟。只在样片请求里出现。 */
    draft?: true
    /**
     * 随机种子。网关的方舟适配器把 `metadata` 整份解进上游请求体(`requestPayload.Seed`),
     * 所以放这里而不是顶层。没填就不出现。
     */
    seed?: number
    /** 联网搜索:`[{ type: 'web_search' }]`,同样由适配器的 `requestPayload.Tools` 接走。 */
    tools?: { type: 'web_search' }[]
  }
}

/**
 * 由样片生成成片。`metadata` **整份**只有这两样(new-api #111 / #113):
 * `content` 只含一条 `draft_task`(样片在网关的公开任务号),外加成片分辨率(1080p 或 4k,
 * 缺省 1080p;网关按这个值估价并原样透传)。
 * 提示词 / 素材 / 时长 / 比例 / seed / generate_audio 方舟沿用样片,再带任何一样都会被拒。
 */
export interface SeedanceGatewayFinalFromDraftBody {
  model: string
  /** 只给网关做日志 / 路由;适配器发往方舟前会丢掉,不会被当成重传的提示词。 */
  prompt: string
  metadata: {
    content: [{ type: 'draft_task'; draft_task: { id: string } }]
    resolution: SeedanceDraftFinalResolution
  }
}

export type SeedanceGatewayCreateTaskBody = SeedanceGatewayGenerateBody | SeedanceGatewayFinalFromDraftBody

/**
 * apihk 渠道的提交体:网关 doubao 任务插件的**方舟原生路由**收的是方舟扁平形状 —— 没有 `metadata`
 * 包裹、没有顶层 `prompt`,与文件头说的 vvdance 直连同形。插件自己从 `content[]` 的 text 拼提示词,
 * 再把整份当方舟请求体转给 apihk。`content[]` 同样原样透传,三条不变量的理由同上。
 * 联网搜索这条渠道不开(见能力表),所以这里没有 `tools`。
 *
 * apihk 官方文档(apihelp.chinarouter.net/zh/videos/seedance)里 2.5 才有的三个入参都在这里,
 * 且**只有能力表声明过的模型才会带**(`draft` / `omni_reference_task_type` / `output_format`):
 *  - `draft: true` = 样片,分辨率只能 480p;
 *  - `omni_reference_task_type` = `auto`(缺省,不带)/ `reference` / `edit` / `extend`;
 *  - `output_format` = `mp4`(缺省,不带)/ `mov`。
 */
export interface SeedanceApihkCreateBody {
  model: string
  content: SeedanceContentItem[]
  duration: number
  ratio: string
  resolution: string
  generate_audio: boolean
  seed?: number
  draft?: true
  omni_reference_task_type?: SeedanceApihkOmniTaskType
  output_format?: VideoOutputFormat
}

/** 文档里除 `auto` 之外的三种(`auto` 等于不带,所以不出现在请求体里)。 */
export type SeedanceApihkOmniTaskType = 'reference' | 'edit' | 'extend'

/**
 * apihk 的「样片出成片」:文档示例的 `content` 里放样片的 `draft_task`,外加 `resolution`(1080p / 4k)。
 * 提示词 / 参考素材 / 时长 / 比例 / seed / 音频开关方舟沿用样片,**一样都不再发** —— 与网关信封那条路同一条
 * 规则(重传会被拒);文档示例里的那句 text 只是示意,发了反而多一个被拒的可能,所以不带。
 */
export interface SeedanceApihkFinalFromDraftBody {
  model: string
  content: [{ type: 'draft_task'; draft_task: { id: string } }]
  resolution: SeedanceDraftFinalResolution
}

/** 网关视频客户端收的全部提交体。 */
export type SeedanceGatewayClientBody =
  | SeedanceGatewayCreateTaskBody
  | BaiduContentVideoBody
  | Wan3CreateTaskBody
  | SeedanceApihkCreateBody
  | SeedanceApihkFinalFromDraftBody
  | Kling45CreateBody

export interface SeedanceGatewayRequestInput {
  /** 已解析好的上游模型 id（如 `doubao-seedance-2-0-260128`），这里不做任何改写。 */
  model: string
  /** `seedance/runtime.ts` 的 `buildContent()` 产物，**原样透传**。 */
  content: SeedanceContentItem[]
  duration?: number
  ratio?: string
  resolution?: string
  generateAudio?: boolean
  /** 仅在 `content[]` 里一条 text 都没有时才用。正常链路走不到。 */
  promptFallback?: string
  /** Seedance 2.5 样片:带 `draft: true`,分辨率强制 480p(方舟只收这一档)。 */
  draft?: boolean
  /** 随机种子。有限数才带(取整);0 是合法种子,所以判据是「是不是有限数」而不是「真不真」。 */
  seed?: number
  /** 联网搜索增强。只有 `true` 才带 `tools`,`false` / 缺省一个字都不出现。 */
  webSearch?: boolean
  outputFormat?: VideoOutputFormat
}

/**
 * 默认值**跟随桌面端 vvdance 直连的现状**，不跟网关侧那份参考实现。
 *
 * 两边的 `ratio` 默认值不同（我们 `16:9`，参考实现 `9:16`）。跟错的后果不是报错，
 * 而是没显式选画幅的用户突然拿到竖屏 —— 同一个应用里两条路给出不同结果，
 * 而用户不知道自己切换过什么。
 */
export const SEEDANCE_GATEWAY_DEFAULTS = {
  ratio: '16:9',
  resolution: '720p',
  duration: 5,
  generateAudio: true,
} as const

/**
 * 顶层 `prompt` 从 `content[]` 里**取**而不是由调用方**另给**。
 *
 * 调用方手上那个 `input.prompt` 是解包之前的原文（`normalizeSeedancePromptReferences`
 * 会把工作台 chip 的 `【@图片N】` 解成 `@图片N`，其余原样）。两份各写各的就会漂移，
 * 而漂移的症状是顶层与 `content[0]` 说着两句不同的话，上游按哪句走完全看它心情。
 */
function promptFrom(content: SeedanceContentItem[], fallback: string): string {
  for (const item of content) {
    if (item.type === 'text') return item.text
  }
  return fallback
}

export function buildSeedanceGatewayCreateBody(
  input: SeedanceGatewayRequestInput,
): SeedanceGatewayGenerateBody {
  return {
    model: input.model,
    prompt: promptFrom(input.content, input.promptFallback ?? ''),
    metadata: {
      content: input.content,
      // `-1`（智能时长）是合法值，所以判据是「有没有给」而不是「真不真」。
      duration: input.duration ?? SEEDANCE_GATEWAY_DEFAULTS.duration,
      ratio: input.ratio ?? SEEDANCE_GATEWAY_DEFAULTS.ratio,
      resolution: input.draft
        ? SEEDANCE_DRAFT_RESOLUTION
        : (input.resolution ?? SEEDANCE_GATEWAY_DEFAULTS.resolution),
      generate_audio: input.generateAudio ?? SEEDANCE_GATEWAY_DEFAULTS.generateAudio,
      ...(input.draft ? { draft: true as const } : {}),
      ...(typeof input.seed === 'number' && Number.isFinite(input.seed)
        ? { seed: Math.round(input.seed) }
        : {}),
      ...(input.webSearch === true ? { tools: [{ type: 'web_search' as const }] } : {}),
      ...(input.outputFormat === 'mov' && !input.draft ? { output_format: 'mov' as const } : {}),
    },
  }
}

export interface SeedanceApihkRequestInput extends Omit<SeedanceGatewayRequestInput, 'webSearch'> {
  /**
   * `omni_reference_task_type`:只有能力表声明过 `omniTaskType` 的模型(apihk 的 2.5)才会由调用方给;
   * 缺省 = `auto`,请求体里不出现这个字段。
   */
  omniTaskType?: SeedanceApihkOmniTaskType
  /** `output_format`:只有 `mov` 才写进请求体(`mp4` 是缺省值,不带字段上游就是它)。 */
  outputFormat?: VideoOutputFormat
  /**
   * 比例锁成 `adaptive`。文档:2.5 的首帧 / 首尾帧 / 视频编辑 / 视频延长任务**不得指定具体比例**,
   * 传了会在任务创建后以 `InvalidParameter.TaskTypeConstraint` 失败 —— 一次白等加一张失败卡片。
   * 由调用方按能力表与素材角色判断(见 `apihkNeedsAdaptiveRatio`)。
   */
  adaptiveRatio?: boolean
}

/** `content[]` 里有没有首帧 / 尾帧(`role` 在条目顶层,见文件头第 1 条不变量)。 */
export function hasFrameRole(content: readonly SeedanceContentItem[]): boolean {
  return content.some((item) => {
    const role = (item as { role?: unknown }).role
    return role === 'first_frame' || role === 'last_frame'
  })
}

/**
 * 这次提交的比例是不是必须锁成 `adaptive`:带首帧 / 尾帧,或任务类型是编辑 / 延长。
 * 这个函数只看素材与任务类型,**不看模型**;「只对 2.5(能力表 `omniTaskType`)生效、2.0 的比例照用户选的发」
 * 这道闸在调用方(`createSeedanceApihkTransport`),文档只对 2.5 写了这条限制。
 */
export function apihkNeedsAdaptiveRatio(input: {
  omniTaskType?: SeedanceApihkOmniTaskType
  content: readonly SeedanceContentItem[]
}): boolean {
  return input.omniTaskType === 'edit' || input.omniTaskType === 'extend' || hasFrameRole(input.content)
}

export function buildSeedanceApihkCreateBody(input: SeedanceApihkRequestInput): SeedanceApihkCreateBody {
  // 没有顶层 `prompt` 可兜底:content 里一条 text 都没有时,把兜底提示词作为 text 放进去。
  const fallback = input.promptFallback ?? ''
  const hasText = input.content.some((item) => item.type === 'text')
  return {
    model: input.model,
    content: hasText || !fallback ? input.content : [{ type: 'text', text: fallback }, ...input.content],
    duration: input.duration ?? SEEDANCE_GATEWAY_DEFAULTS.duration,
    ratio: input.adaptiveRatio ? 'adaptive' : (input.ratio ?? SEEDANCE_GATEWAY_DEFAULTS.ratio),
    // 样片只收 480p(其余分辨率方舟直接报错),所以这里强制,不信调用方带来的值。
    resolution: input.draft
      ? SEEDANCE_DRAFT_RESOLUTION
      : (input.resolution ?? SEEDANCE_GATEWAY_DEFAULTS.resolution),
    generate_audio: input.generateAudio ?? SEEDANCE_GATEWAY_DEFAULTS.generateAudio,
    ...(typeof input.seed === 'number' && Number.isFinite(input.seed)
      ? { seed: Math.round(input.seed) }
      : {}),
    ...(input.draft ? { draft: true as const } : {}),
    ...(input.omniTaskType ? { omni_reference_task_type: input.omniTaskType } : {}),
    ...(input.outputFormat === 'mov' ? { output_format: 'mov' as const } : {}),
  }
}

/**
 * apihk 的样片出成片。`resolution` 只认 1080p / 4k(上游对 `draft_task` 的 720p 会报 400 InvalidParameter),
 * 其余一律回落 1080p,不把任意字符串或 720p 写进上游请求。
 */
export function buildSeedanceApihkFinalFromDraftBody(input: {
  model: string
  draftTaskId: string
  resolution?: SeedanceDraftFinalResolution
}): SeedanceApihkFinalFromDraftBody {
  return {
    model: input.model,
    content: [{ type: 'draft_task', draft_task: { id: input.draftTaskId } }],
    resolution: coerceDraftFinalResolution(input.resolution),
  }
}

export function buildSeedanceGatewayFinalFromDraftBody(input: {
  model: string
  draftTaskId: string
  prompt?: string
  /** 成片分辨率,缺省 1080p;不在 1080p / 4k 内的值回落 1080p(不把任意字符串写进上游请求)。 */
  resolution?: SeedanceDraftFinalResolution
}): SeedanceGatewayFinalFromDraftBody {
  return {
    model: input.model,
    prompt: input.prompt ?? '',
    metadata: {
      content: [{ type: 'draft_task', draft_task: { id: input.draftTaskId } }],
      resolution: coerceDraftFinalResolution(input.resolution),
    },
  }
}
