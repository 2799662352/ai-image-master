import type {
  AgentGatewayRecord,
  AgentModelFamily,
  AgentModelRoute,
} from '../../types/agent'
import type {
  CodexProviderConfig,
  ProviderCompatibilityPolicy,
} from './codexLaunch'
import type { ProviderPreset } from './codexProviders'
import { MIAU_BASE_URL } from '../../shared/miau'
import { ASTRA_MODEL_ID, BAIDU_VOD_CHAT_MODELS, isUncensoredModel, UNCENSORED_MODEL_IDS } from '../../shared/modelSettings'

/** User-facing gateway card with its internal channel ids. */
export interface GatewayPreset extends AgentGatewayRecord {
  channelIds: string[]
}

/** Internal provider channel wired into Codex launch config. */
export interface ProviderChannelPreset extends CodexProviderConfig {
  id: string
  gatewayId: string
  /**
   * Fixed allow-list for single-family / pinned channels. When set, routing
   * rejects any model outside this list (e.g. grok / claude pools).
   */
  allowedModels?: readonly string[]
  /**
   * Additive catalog rows for open channels (no routing whitelist). Use when a
   * gateway sells a slug that Codex `model/list` never returns — e.g. Right.Codes
   * `gpt-5.5-openai-compact` — so the picker still offers it.
   */
  extraCatalogModels?: readonly string[]
  /**
   * 这个通道读哪一个凭据槽。缺省 = 所在网关那枚。
   *
   * qwen 是唯一的例外：它挂在 apiyi / rightcode 名下，用的却是
   * `apiKeys['qwen']`（Miau token，与图片生成共用那枚）。
   *
   * ⚠️ 这个字段此前**没有声明**，qwen 通道那句 `credentialId: 'qwen'` 是凭空
   * 多写进对象里的 —— 于是没有任何东西强制 `findInternalChannelProvider` 去
   * 尊重它，它也确实被一行 `credentialId: gatewayId` 覆盖了整整一个版本。
   * 声明出来，编译器才有立场。
   */
  credentialId?: string
  compatibilityPolicy: ProviderCompatibilityPolicy
}

export type AuthorizedGatewayRouteContext =
  | { source: 'builtin'; gatewayId: string }
  | { source: 'model-catalog'; gatewayId: string }

/**
 * Thrown when a model is not in the fixed `allowedModels` list of the
 * builtin Channel its inferred family would route it to (e.g. an
 * unrecognized Grok variant on a single-model Grok Channel). Callers that
 * aggregate many models from an untrusted list (dynamic `model/list` rows)
 * can catch this specific type to skip just the offending row instead of
 * failing the whole catalog.
 */
export class ModelUnavailableInGatewayError extends Error {
  constructor(readonly modelId: string, readonly gatewayId: string) {
    super(`Model "${modelId}" is unavailable in gateway "${gatewayId}"`)
    this.name = 'ModelUnavailableInGatewayError'
  }
}

/**
 * 通义千问在 Miau(new-api)网关上的可选模型。
 *
 * 这三个 slug 之前只作**后台**用途存在:`QWEN_UNDERSTAND_PROVIDER` 是一个不可选的
 * 额外 provider,给子代理(`modelProvider="qwen"`)和 MCP 理解工具用。现在同样的
 * 端点被登记成正式 Channel,于是它们出现在对话栏里、可以直接当主模型驱动。
 *
 * 协议:Miau 提供**完整的 OpenAI 兼容 Responses 转发**(含 reasoning/usage),
 * ⚠️ 下面这段结论**只对文本成立**,工具调用需要 namespace 桥(见 qwenChannel 里的
 * 说明)。保留原文是为了记住教训:「转发完整」这个判断当时只拿对话验过。
 *
 * 原文:所以 `compatibilityPolicy: 'none'` —— 既不需要 grok 那套 namespace 桥,也不需要
 * Claude 那套 Messages 翻译。依据是接入说明 2026-08-06「Responses:兼容模式
 * responses(网关已有完整转发)」与其测试服实测(返回含 reasoning + message +
 * usage,`x_billing_type: "response_api"`)。
 */
const QWEN_MIAU_MODELS = Object.freeze([
  'qwen3.7-plus-dashscope',
  'qwen3.7-max-dashscope',
  // 2026-09-20 对着生产网关 `/api/pricing` 实测存在(vendor 阿里巴巴,ratio 0.5 /
  // completion 3,比 3.7-plus 还便宜)。全模态:文本 / 图片 / 视频 / 音频输入,理解工具的
  // 默认档已换成它。上面两个 3.7 `-dashscope` 别名暂不撤 —— 用户拍板与 3.8 并行一段时间。
  'qwen3.8-omni-flash',
  'qwen3.8-max',
  // 2026-11-17 对着生产网关 `/api/pricing` 实测存在(vendor 5 阿里巴巴,model_ratio 5 /
  // completion 3 / cache 0.05,按「倍率 1 ≈ ¥2 每百万 token」折算正好是官方页的 ¥10 / ¥30 / ¥0.5;endpoint 只有
  // `openai`、57 个分组,与 3.8 Max 一样)。**只核对了价目表,没有拿 token 真发过一轮对话**。
  'qwen4-max',
  // 2026-08-31 对着网关 `/v1/models` 实测存在(74 个模型里有它)。这一步不能省 ——
  // 列进来的 slug 若上游没有,选择器里看得见、点下去每轮 404,而错误里不会有一个字
  // 提到是模型名写错了。同一条纪律见上面 grok-4.6 那段注释。
  'qwen3.8-flash',
])

/**
 * Miau 的 base URL 与 Key。
 *
 * `credentialId: 'qwen'` 是关键:Miau 用的**不是**所在网关(apiyi / rightcode)的
 * Key,而是早就存在 `apiKeys['qwen']` 里的那枚 Miau token —— 也就是理解工具和
 * qwen 子代理一直在用的同一枚。所以用户不必为此重新配置任何东西。
 *
 * ⚠️ 给后来维护的人:**同一个 Miau 端点在两个网关下各注册了一次**,这是过渡态。
 * 一个 Channel 只能属于一个 gatewayId(见 `ProviderChannelPreset`),而我们希望
 * 无论用户当前选 apiyi 还是 rightcode,都能在对话栏里看到 qwen —— 所以只能重复
 * 一份。后续把 apiyi / rightcode 都并入 Miau 之后,这两条应当合并成一条。
 */
function qwenChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-qwen`,
    gatewayId,
    name: '通义千问 (Miau)',
    // ⚠️ **这里必须是生产常量,不能在这个文件里做环境覆盖。**
    //
    // 本文件被**渲染层**直接 import(`agent-chat/ModelPicker.tsx`),所以顶层
    // 不能出现 `import { app } from 'electron'` —— 渲染进程拿不到 `app`,模块
    // 加载即失败,表现是「应用初始化超时」+ 整页空白(2026-08-29 撞过一次)。
    //
    // 开发期覆盖在主进程侧做:`CodexLocalBackend` 起兼容代理之前会把这条
    // baseUrl 过一遍 `resolveMiauBaseUrl`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: 'qwen3.7-max-dashscope',
    /**
     * 后台记忆任务钉死在最便宜的那一档,**不跟随选中的对话模型**。
     *
     * 不声明的话它回落到 `provider.model` —— 也就是 **codex 上次 spawn 那一刻选中
     * 的模型**,而 `memories.extract_model` 是启动时用 `-c` 写死的:此后在选择器里
     * 换模型只改对话那一路(同通道、同上下文窗口,不触发重启),这两条纹丝不动。
     *
     * 2026-08-31 真机撞到:用户切到 Flash 聊天,流水里却是 21 次 qwen3.8-max
     * 共 ¥2.14,而 Flash 只花了 ¥0.10。形状很好认 —— 对话请求输入 3~5 万 token
     * (带完整上下文),记忆请求只有 7 千上下,一次接一次。用户完全看不出这笔钱
     * 是哪来的,因为 UI 上他选的明明是 Flash。
     *
     * 钉 Flash 而不是「跟随选中模型」:后者要在每次换模型时重启 codex(几秒中断),
     * 而记忆抽取本来就是总结活,用不着 max。同一个网关同一枚 Key,不存在端点问题。
     */
    memoriesModel: 'qwen3.8-flash',
    allowedModels: QWEN_MIAU_MODELS,
    // ⚠️ 曾经是 'none',那是**只验了对话没验工具**得出的结论。
    //
    // 文本、reasoning、usage 确实都能完整转发回来 —— 但工具调用是另一回事:
    // codex 把每个 MCP 工具包进 `{"type":"namespace",...}`(Responses API 的
    // OpenAI 私有扩展,见 openai/codex#23186)。标准 OpenAI 兼容后端不认这个
    // 类型,反应分两种:明确报错(LM Studio / OpenRouter),或者**静默丢弃**
    // 后照常返回 200(llama.cpp / Ollama / 我们这条)。
    //
    // 静默那种最难查:没有任何报错,只是模型压根看不见工具。它于是发出一个
    // 认不出的调用,codex 的分发器(core/src/tools/router.rs)落到
    // `unsupported call: ` 丢弃,回合就此结束;模型再说一遍要读文件、再被丢掉
    // —— 实测一次会话刷出 59 条,用户看到的是 agent 反复宣布同一个计划却不动手。
    //
    // 上游那个逃生开关(`namespace_tools`)是坏的:false 分支把 namespace 工具
    // 整个过滤掉而不是展开(openai/codex#32318),关了照样用不了。所以只能自己
    // 垫桥 —— 而这座桥我们给 grok 早就写好了(`flattenNamespaceTools`),它做的
    // 正是社区 codex-ollama-proxy 那套:摊平成标准 function,回程按
    // `namespace__name` 映射回去。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const QWEN_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  qwenChannel('apiyi'),
  qwenChannel('rightcode'),
])

/**
 * Miau 上的 DeepSeek —— 现在是 DeepSeek 在桌面端**唯一**的通道。
 *
 * 曾经与 Right.Codes 自家的 `rightcode-deepseek`(自填 Key、`deepseek-v4-flash`)
 * 并存,靠 slug 精确命中区分(见 `channelForModel`)。那条通道和带日期的
 * `-0731` / `-0813` 两个模型一并撤下了;已保存的旧选择由
 * `successorForRetiredModel`(modelSettings.ts)在读文件时换成接替者。
 *
 * 六个 slug 同走这一条通道,**调用方法完全一致**(同 baseUrl、同 Miau token、
 * 同 Responses 协议垫桥、同思考档位策略、同 1M 窗口)——这是产品的明确要求:
 *   - `deepseek-v4-1-flash-261214` / `deepseek-v4-1-flash-economy-261214`:
 *     火山方舟 2026-12-17 首推的 V4.1 Flash 标准版 / 经济版。模型卡:上下文
 *     1024K、思考档位 none/low/high/max(菜单只露出互不别名的 low/high/max)。
 *   - `deepseek-v4-1-flash-261017` / `deepseek-v4-1-flash-economy-261017`:
 *     上一版,仍留在选择器里。
 *   - `deepseek-v4-pro` / `deepseek-flash`:Miau 上 DeepSeek 官方渠道(基准)。
 *
 * 数组次序与选择器里的次序一致(火山在前,官方在后;`v4-pro` 先于 `flash`)——
 * 选择器的真正次序由 `CANONICAL_MODEL_SETTINGS_ROWS` 决定,这里只是保持书写一致。
 *
 * 每个 slug 都应对着生产网关实测过才列进来 —— 列进来的 slug 若上游没有,选择器里
 * 看得见、点下去每轮 404,而错误里不会有一个字提到是模型名写错了(同一条纪律见
 * grok-4.6 与 qwen3.8-flash 那两段注释)。flash / v4-pro 是 2026-10-19 实测的
 * (Responses 流式、工具调用往返、reasoning 回放、low/high/max 三档思考都是 200,
 * 上下文上限 1048576)。⚠️ **火山方舟四个(1214 / 1017 的标准版与经济版)都还没
 * 对生产网关跑过 `/v1/responses`**:流式、工具往返、reasoning 回放、
 * `reasoning.effort` 是否被上游接受都还没验。2026-12-18 公开 `/api/pricing`
 * 上生产和测试都只有 1017,1214 两个 slug 还没进渠道模型列表。
 *
 * ⚠️ 上游还有三个 `vanchin/` 前缀的同族 slug(`vanchin/deepseek-v4-pro` 等),
 * 是另一路供应商,**刻意不列**:没有验过它们的计费与协议行为。
 */
const DEEPSEEK_MIAU_MODELS = Object.freeze([
  'deepseek-v4-1-flash-261214',
  'deepseek-v4-1-flash-economy-261214',
  'deepseek-v4-1-flash-261017',
  'deepseek-v4-1-flash-economy-261017',
  'deepseek-v4-pro',
  'deepseek-flash',
])

/**
 * 这一组六个 DeepSeek 模型共用的记忆 / 会话起标题模型(用户 2026-10-30 拍板):
 * 一律走火山标准版 `deepseek-v4-1-flash-261017`,不论对话选的是火山还是官方。
 *
 * 为什么是「一个值」而不是「按对话模型分路」:记忆模型是启动 Codex 时写死的 `-c`
 * 参数,而同通道内切换模型不会重启 Codex —— 分路会让记忆模型停在启动那一刻的值上
 * (切换后过期)。只有一个值就不存在过期问题,也不用多一张映射表。
 *
 * 取舍(都是知情的):
 * - 价格(2026-10-29 公开 `/api/pricing`):同一时段,标准版是 `deepseek-flash` 的
 *   6.7 倍(输入 1 vs 0.15、输出 4 vs 0.6);绝对值很小(一次记忆请求约 ¥0.0005 vs
 *   ¥0.00007)。官方两个模型的用户也要付这个价。
 * - ⚠️ **火山标准版还没有对生产网关跑过记忆请求**:记忆提取 / 合并要求输出符合
 *   Codex 规定的产物格式,`/v1/responses` 的流式、reasoning 回放也都没验过。记忆请求
 *   失败是非致命的(只是每次起会话多一笔白花的请求),但上线后应当看一眼
 *   `[thread-title] model=…` 日志与记忆产物,确认它真的能用。
 */
const DEEPSEEK_MEMORIES_MODEL = 'deepseek-v4-1-flash-261017'

/**
 * 与 `qwenChannel` 同构:同一个 Miau 端点在两个网关下各注册一次。
 *
 * 复用 `credentialId: 'qwen'` 不是笔误 —— 那个槽位里存的是**Miau token**,
 * 不是「通义千问专用 Key」。名字是历史包袱(它最早只服务 qwen),而 Miau 上所有
 * 模型共用这一枚,所以用户加 DeepSeek 不必重新配置任何东西。
 *
 * baseUrl 走 Miau 还带来一件事:平台余额**自动生效**。扣费判定在
 * `CodexLocalBackend.gatewayPlatformHeadersFor` 里是纯按 origin 的 —— 只要打的是
 * Miau 且已 arm 平台池,就会带上 Authorization 与计费归属头,无需在这里声明什么。
 */
function deepseekMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-deepseek-miau`,
    gatewayId,
    name: 'DeepSeek (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 本文件被渲染层直接
    // import,顶层出现 `import { app } from 'electron'` 会让渲染进程加载即失败。
    // 理由与开发期覆盖落在哪,见 `qwenChannel` 上那段。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    // 通道默认对话模型仍是 `deepseek-flash`(整组里最便宜、实测过的基准)。默认值只对
    // 「没选过具体模型」的人生效,换它不会挪动任何已有选择。
    model: 'deepseek-flash',
    // 记忆任务钉死在一个固定模型上,不跟随选中的对话模型。理由与代价见
    // `qwenChannel` 里那段长注释(2026-08-31 真机撞过:选 Flash 聊天,
    // 记忆却跑在 max 上,¥2.14 vs ¥0.10,而 UI 上完全看不出这笔钱哪来的)。
    //
    // 2026-10-30 起这个固定值是火山标准版 `deepseek-v4-1-flash-261017`(原为
    // `deepseek-flash`)。价差与「还没实测」的警告见 `DEEPSEEK_MEMORIES_MODEL`。
    // 2026-10-19 生产扣费日志留档:量级相同的请求,`deepseek-flash` 扣 35 额度,
    // 已撤下的 `deepseek-v4-flash-0731` 扣 354。
    memoriesModel: DEEPSEEK_MEMORIES_MODEL,
    allowedModels: DEEPSEEK_MIAU_MODELS,
    // DeepSeek 原生说 Responses,但 codex 把 MCP 工具包进 `{"type":"namespace"}`
    // (openai/codex#23186),而 DeepSeek 文档明说未知 tool 类型会被忽略 ——
    // 静默丢弃,不报错。所以仍要垫桥。火山方舟的两个模型同样经这座桥,不另开口子。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const DEEPSEEK_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  deepseekMiauChannel('apiyi'),
  deepseekMiauChannel('rightcode'),
])

/**
 * Miau 上的 Grok(目前只有 4.7)。与 `deepseekMiauChannel` 同构:同一个 Miau 端点在
 * 两个网关下各注册一次,复用 `credentialId: 'qwen'`(那个槽位存的是 **Miau token**),
 * baseUrl 指向 Miau 因此平台余额自动生效。
 *
 * 为什么 grok-4.7 不并进各网关自家的 grok 通道(`apiyi-grok` / `rightcode-grok`):
 * 那两条通道是 apiyi / Right.Codes 的端点,上面没人验过 4.7 这个 slug;而 4.7 是
 * 用户在 Miau 生产网关上开的渠道(`grok-4.7`,上游 apiyi 的 Responses 实测可用)。
 * 路由按 slug **精确命中优先**,所以 4.7 落这里、4.5 / 4.6 仍落原通道,互不影响。
 *
 * 只列 Miau **确认存在**的 slug:网关没配渠道时选择器里这一行会让每一轮 404,
 * 所以 PR 合并前要用公开的 `/api/pricing` 核对一次(与 `DEEPSEEK_MIAU_MODELS` 同一条纪律)。
 */
const GROK_MIAU_MODELS = Object.freeze(['grok-4.7'])

/**
 * Grok 通道的记忆 / 会话起标题模型。
 *
 * 不钉的话它回落到「上次 spawn 那一刻选中的模型」= grok-4.7(官方 $2 / $6 每百万
 * token)。记忆整合是个完整 agent(2026-10-30 生产日志:一遍约 100 万 input token),
 * 让它跑在旗舰模型上是一笔用户解释不了的消费。
 *
 * 取 Qwen 通道早就在生产上跑着的 `qwen3.8-flash`:同一个 Miau 端点、同一枚 token、
 * 同一座 namespace 桥,不引入任何新的调用路径。**还没对 Grok 通道实际跑过记忆请求**
 * (跑在桥后面这点与 Qwen 通道一致);记忆请求失败是非致命的。
 */
const GROK_MIAU_MEMORIES_MODEL = 'qwen3.8-flash'

function grokMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-grok-miau`,
    gatewayId,
    name: 'Grok (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 理由见 `qwenChannel`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: 'grok-4.7',
    memoriesModel: GROK_MIAU_MEMORIES_MODEL,
    allowedModels: GROK_MIAU_MODELS,
    // xAI 后端:codex 回放 reasoning 历史时带 `content: null`,xAI 的 ModelInput 会
    // 每隔一轮 422;MCP 工具被包成 `{"type":"namespace"}` 也会被上游静默丢弃。
    // 两者都要桥(`resolveCompatibilityBridge` 对 xai 族本来也会强制桥,这里写明)。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const GROK_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  grokMiauChannel('apiyi'),
  grokMiauChannel('rightcode'),
])

/**
 * Miau 上的 Gemini 4(Neon / Carbon / Argon)。与 `grokMiauChannel` 同构:同一个 Miau
 * 端点在两个网关下各注册一次,复用 `credentialId: 'qwen'`(那个槽位存的是 **Miau token**),
 * baseUrl 指向 Miau 因此平台余额自动生效。
 *
 * 三个 slug 2026-11-20 都在生产网关公开的 `/api/pricing` 里(ratio 7 / completion 5 /
 * cache 0.05,57 个分组)。数组次序与选择器里的次序一致(选择器的真正次序由
 * `CANONICAL_MODEL_SETTINGS_ROWS` 决定,这里只是保持书写一致)。
 *
 * ⚠️ **「slug 存在」不等于「Codex 能用」,这一组到写下这段话时还没跑通过一轮**:
 * Codex 只说 Responses(`wire_api = "chat"` 已被上游删除),而这三个模型在 Miau 上
 * 挂的是 OpenAI 型渠道(`supported_endpoint_types: ["openai"]`),`/v1/responses` 被原样
 * 转给上游 apiyi —— apiyi 的文档写明 Gemini 4 Argon「不支持 `/v1/responses`(会返回
 * `contents is required`)」,Carbon 的端点表里也只有原生与 `/v1/chat/completions`。
 * 同一条渠道上的 `gemini-3.7-flash` 当天实测正是这个 400。要让这里的三行真的能对话,
 * 得网关侧让这条渠道认 Responses(改成 Gemini 型走网关自带的 Responses⇄Gemini 转换,
 * 或用带 Responses→Chat 转换的渠道类型);桌面端这边不需要再改。
 *
 * 其它 Gemini slug(`gemini-3.7-flash` 等)**刻意不列**:没被点名的 Gemini 仍按老规矩
 * 落各网关自己的 standard 通道(见 `FAMILY_CHANNEL_SUFFIX.gemini`)。
 */
const GEMINI_MIAU_MODELS = Object.freeze([
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
])

/**
 * Gemini 通道的记忆 / 会话起标题模型:与 Grok 通道同一个选择、同一个理由(见
 * `GROK_MIAU_MEMORIES_MODEL`)—— 不钉就回落到「上次 spawn 时选中的模型」,也就是
 * 让约 100 万 input token 的记忆整合跑在 ¥14 / ¥70 每百万的旗舰上。
 * **还没对这条通道实际跑过记忆请求**;记忆请求失败是非致命的。
 */
const GEMINI_MIAU_MEMORIES_MODEL = 'qwen3.8-flash'

function geminiMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-gemini-miau`,
    gatewayId,
    name: 'Gemini (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 理由见 `qwenChannel`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    // 通道默认对话模型取 Argon:官方给它的定位是日常代码与知识工作(Carbon 是更慢的
    // 难题档)。默认值只对「没选过具体模型」的人生效。
    model: 'gemini-4-argon',
    memoriesModel: GEMINI_MIAU_MEMORIES_MODEL,
    allowedModels: GEMINI_MIAU_MODELS,
    // 网关的 Responses→Gemini 转换只留 `type=function` 的工具,codex 包成
    // `{"type":"namespace"}` 的 MCP 工具会被静默丢掉(读网关源码得出;同一转换在
    // `gemini-3-flash-preview` 上实测 namespace 工具时灵时不灵)。所以照旧摊平。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const GEMINI_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  geminiMiauChannel('apiyi'),
  geminiMiauChannel('rightcode'),
])

/**
 * Miau 上的智谱 GLM(目前为 GLM-5.4,经阿里云百炼渠道)。与 `geminiMiauChannel` 同构:
 * 同一个 Miau 端点在两个网关下各注册一次,复用 `credentialId: 'qwen'`(存的是 Miau token),
 * baseUrl 指向 Miau 因此平台余额自动生效。
 *
 * 2026-12-08 核对与实测:
 * - 生产网关 `/api/pricing` 已上架 `glm-5.4`(ratio 4 / completion 3.5 / cache 0.25,57 个分组)。
 * - 测试服阿里渠道实测 `POST /v1/responses`(非流式 + 流式函数工具调用)均返回 200,
 *   并正常返回 `function_call` / `response.completed` / `usage`。
 * - 其它未点名的 GLM slug 仍走 `FAMILY_CHANNEL_SUFFIX.glm` 回落到 `standard`。
 */
const GLM_MIAU_MODELS = Object.freeze(['glm-5.4'])

/**
 * GLM 通道的记忆 / 会话起标题模型:与 Grok / Gemini 通道同一个选择、同一个理由 ——
 * 钉在便宜的 `qwen3.8-flash`,避免后台记忆任务跑在旗舰 GLM-5.4 上。
 */
const GLM_MIAU_MEMORIES_MODEL = 'qwen3.8-flash'

function glmMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-glm-miau`,
    gatewayId,
    name: 'GLM (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 理由见 `qwenChannel`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: 'glm-5.4',
    memoriesModel: GLM_MIAU_MEMORIES_MODEL,
    allowedModels: GLM_MIAU_MODELS,
    // 阿里云百炼 Responses 端点不认 codex 的 `{"type":"namespace"}` MCP 工具包裹,
    // 与 `qwenChannel` 一致地经本机兼容桥摊平为标准 function 再还原。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const GLM_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  glmMiauChannel('apiyi'),
  glmMiauChannel('rightcode'),
])

/**
 * Miau 上的 MiniMax(目前为 MiniMax/MiniMax-M4,经阿里云百炼渠道)。与 `glmMiauChannel` 同构:
 * 同一个 Miau 端点在两个网关下各注册一次,复用 `credentialId: 'qwen'`(存的是 Miau token),
 * baseUrl 指向 Miau 因此平台余额自动生效。
 *
 * 百炼原生 `/v1/responses` 端点不支持 `MiniMax/MiniMax-M4`,由 Miau 网关侧(new-api PR #229)
 * 自动将 Responses 请求桥接至 `/compatible-mode/v1/chat/completions` 再转回 Responses 事件流。
 * 其它未点名的 MiniMax slug 仍走 `FAMILY_CHANNEL_SUFFIX.minimax` 回落到 `standard`。
 */
const MINIMAX_MIAU_MODELS = Object.freeze(['MiniMax/MiniMax-M4'])

/**
 * MiniMax 通道的记忆 / 会话起标题模型:与 GLM / Grok / Gemini 通道一致,
 * 钉在便宜的 `qwen3.8-flash`,避免后台记忆任务跑在旗舰模型上。
 */
const MINIMAX_MIAU_MEMORIES_MODEL = 'qwen3.8-flash'

function minimaxMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-minimax-miau`,
    gatewayId,
    name: 'MiniMax (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 理由见 `qwenChannel`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: 'MiniMax/MiniMax-M4',
    memoriesModel: MINIMAX_MIAU_MEMORIES_MODEL,
    allowedModels: MINIMAX_MIAU_MODELS,
    // 与 qwen / glm 通道保持一致,经本机兼容桥摊平 MCP namespace 工具与清洗空 reasoning。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const MINIMAX_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  minimaxMiauChannel('apiyi'),
  minimaxMiauChannel('rightcode'),
])

/**
 * Miau 上的去审查开放模型(2026-12-11 加入,2026-12-15 顶置补齐 deepseek1214版 3 款,2026-12-18 补齐 Uncensored 与 Cyber 共 5 款,OriginTensor 经 Miau 网关)。
 * 复用 `credentialId: 'qwen'`(存的是 Miau token),baseUrl 指向 Miau 因此平台余额自动生效。
 * 14 个 slug 已在测试服(ch#44)、生产(ch#47)与新加坡(ch#44)上架并核对公开 `/api/pricing`;
 * `hy-4.1-flash-abliterated`(2026-12-31)在测试服实测过文本 / 工具 / 流式 / 内联图与图片链接;生产(ch#47)只过了后台渠道测试(Responses)。
 * 默认在模型选择器隐藏,由「Codex 设置」里的 Uncensored 开关控制显示/隐藏。
 */
const UNCENSORED_MIAU_MODELS: readonly string[] = UNCENSORED_MODEL_IDS

const UNCENSORED_MIAU_MEMORIES_MODEL = 'qwen3.8-flash'

function uncensoredMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-uncensored-miau`,
    gatewayId,
    name: 'Uncensored (Miau)',
    // ⚠️ 必须是生产常量,不能在这个文件里做环境覆盖 —— 理由见 `qwenChannel`。
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: 'deepseek-v4.1-flash-abliterated-fast',
    memoriesModel: UNCENSORED_MIAU_MEMORIES_MODEL,
    allowedModels: UNCENSORED_MIAU_MODELS,
    // OriginTensor 是标准 OpenAI Responses 端点,需要本机兼容桥摊平 MCP namespace 工具。
    compatibilityPolicy: 'responses-namespace-bridge',
  })
}

const UNCENSORED_MIAU_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  uncensoredMiauChannel('apiyi'),
  uncensoredMiauChannel('rightcode'),
])

function baiduVodMiauChannel(gatewayId: 'apiyi' | 'rightcode'): ProviderChannelPreset {
  return Object.freeze({
    id: `${gatewayId}-baidu-vod-miau`,
    gatewayId,
    name: '百度 VOD (Miau)',
    baseUrl: MIAU_BASE_URL,
    envKey: 'MIAU_API_KEY',
    credentialId: 'qwen',
    model: ASTRA_MODEL_ID,
    memoriesModel: 'qwen3.8-flash',
    allowedModels: BAIDU_VOD_CHAT_MODELS,
    // Claude 也经 Miau 的 /responses，不是第三方原生 /messages 池。
    compatibilityPolicy: 'miau-responses-bridge',
  })
}

const BUILTIN_GATEWAYS: readonly GatewayPreset[] = Object.freeze([
  Object.freeze({
    id: 'apiyi',
    name: 'API Yi',
    description: 'API易 Responses 网关',
    credentialId: 'apiyi',
    defaultChannelId: 'apiyi-standard',
    channelIds: ['apiyi-standard', 'apiyi-grok', 'apiyi-claude', 'apiyi-qwen', 'apiyi-deepseek-miau', 'apiyi-grok-miau', 'apiyi-gemini-miau', 'apiyi-glm-miau', 'apiyi-minimax-miau', 'apiyi-uncensored-miau', 'apiyi-baidu-vod-miau'],
  }),
  Object.freeze({
    id: 'rightcode',
    name: 'Right.Codes',
    description: 'Right.Codes Codex 与 Grok 网关',
    credentialId: 'rightcode',
    defaultChannelId: 'rightcode-standard',
    channelIds: ['rightcode-standard', 'rightcode-grok', 'rightcode-deepseek-miau', 'rightcode-claude', 'rightcode-qwen', 'rightcode-grok-miau', 'rightcode-gemini-miau', 'rightcode-glm-miau', 'rightcode-minimax-miau', 'rightcode-uncensored-miau', 'rightcode-baidu-vod-miau'],
  }),
])

const BUILTIN_CHANNELS: readonly ProviderChannelPreset[] = Object.freeze([
  Object.freeze({
    id: 'apiyi-standard',
    gatewayId: 'apiyi',
    name: 'API Yi',
    baseUrl: 'https://api.apiyi.com/v1',
    envKey: 'OPENAI_API_KEY',
    // Full apiyi endpoint serves gpt-5.5 — run background memory
    // extraction/consolidation on it instead of codex's gpt-5.4 default.
    memoriesModel: 'gpt-5.5',
    compatibilityPolicy: 'none',
    // Measured: `scripts/smoke-subagents.ts --v2` against this endpoint spawns
    // a child that receives its task, replies, and is reported back by the
    // parent — so the encrypted-payload failure of upstream #34833 does not
    // reach here. V2 buys named agents (`/root/pong_agent`) over V1's bare ids.
    multiAgentV2: true,
  }),
  Object.freeze({
    id: 'apiyi-grok',
    gatewayId: 'apiyi',
    name: 'API Yi Grok',
    baseUrl: 'https://api.apiyi.com/v1',
    envKey: 'OPENAI_API_KEY',
    model: 'grok-4.5',
    allowedModels: Object.freeze(['grok-4.5']),
    // Same full apiyi endpoint as apiyi-standard (only the chat model is
    // pinned to grok) — memories can use the smarter gpt-5.5.
    memoriesModel: 'gpt-5.5',
    compatibilityPolicy: 'responses-namespace-bridge',
  }),
  Object.freeze({
    id: 'rightcode-standard',
    gatewayId: 'rightcode',
    name: 'Right.Codes',
    baseUrl: 'https://rightapi.ai/codex/v1',
    envKey: 'OPENAI_API_KEY',
    model: 'gpt-5.5',
    // 与 apiyi-standard 一致地钉死,而不是回落到「上次 spawn 那一刻选中的模型」。
    //
    // 这条通道不限 `allowedModels`,用户能选到 gpt-5.6-sol 那档 —— 价差是实打实的,
    // 而记忆任务跟着一个**已经过期的**选择跑,用户在 UI 上完全看不出来
    // (qwen 通道 2026-08-31 真机撞过同一个形状)。钉在本通道自己的默认模型上,
    // 行为与不声明时的「首次 spawn」一致,只是不再随选择漂移。
    memoriesModel: 'gpt-5.5',
    // Sold on /codex/v1 but absent from Codex's bundled model/list — without
    // this additive row the picker never offers it on a live catalog.
    extraCatalogModels: Object.freeze(['gpt-5.5-openai-compact']),
    requiresOpenaiAuth: true,
    compatibilityPolicy: 'none',
    // Same live check as apiyi-standard: a spawned child replied and the parent
    // relayed it. Both GPT pools verified; the Claude and Grok channels are
    // deliberately left on V1 until they get the same treatment behind their
    // compatibility bridges.
    multiAgentV2: true,
  }),
  Object.freeze({
    id: 'rightcode-grok',
    gatewayId: 'rightcode',
    name: 'Right.Codes Grok',
    baseUrl: 'https://rightapi.ai/grok/v1',
    envKey: 'OPENAI_API_KEY',
    model: 'grok-4.5',
    // 4.6 is sold on this same `/grok` endpoint at 4.5's price. Listing it here
    // is what makes it routable AND visible: the catalog builder seeds its rows
    // from `allowedModels`, and anything outside the list is rejected by
    // `ModelUnavailableInGatewayError` even when the endpoint would serve it.
    //
    // The channel default stays 4.5 — flipping it would silently move every
    // user who never picked a model explicitly. API Yi is deliberately NOT
    // given 4.6: we have only confirmed the slug on Right.Codes, and offering
    // it on a gateway that does not sell it produces a 404 per turn.
    allowedModels: Object.freeze(['grok-4.6', 'grok-4.5']),
    requiresOpenaiAuth: true,
    // xAI-backed channel: needs the proxy's input-null sanitize (codex replays
    // reasoning history with `content: null`, which xAI's ModelInput rejects
    // with 422 on every second turn) plus namespace flatten/restore so
    // subagent tools stay callable instead of being stripped upstream.
    compatibilityPolicy: 'responses-namespace-bridge',
  }),
  // (Right.Codes 自家的 `/deepseek` 通道 `rightcode-deepseek` 已撤下 ——
  // DeepSeek 只走 Miau,见 `DEEPSEEK_MIAU_MODELS`。)
  Object.freeze({
    id: 'rightcode-claude',
    gatewayId: 'rightcode',
    name: 'Right.Codes Claude',
    // Same host as the codex/grok channels, different path: this is the
    // vendor's Anthropic-native pool (Messages API, `x-api-key`), the only one
    // of the three that does NOT speak Responses. The `/claude` sibling
    // endpoint is unusable for us — it fingerprints clients and 400s anything
    // that isn't Claude Code.
    //
    // The pool used to live on `right.codes`, which the vendor has since
    // announced as blocked on mainland networks (path and behaviour unchanged
    // on the new host). Blocked here does not mean refused: connections hang
    // until they time out, so a user on a mainland network saw Claude turns sit
    // there with no error at all.
    //
    // Two quirks of this pool worth knowing before reading token numbers:
    // it prepends its own ~1140-token hidden system prompt (our instructions
    // land after it, and it shows up as cache-read input on every request),
    // and `claude-fable-5` is silently swapped for `claude-opus-4-8` under a
    // content-refusal policy, announced only through a non-standard
    // `{"type":"fallback"}` content block that no SDK — ours included — will
    // surface. Fable is therefore deliberately absent from `allowedModels`:
    // offering a model that never actually runs is worse than not offering it.
    // Date-suffixed slugs 404 here, so they stay out too.
    baseUrl: 'https://rightapi.ai/claude-sale/v1',
    envKey: 'OPENAI_API_KEY',
    model: 'claude-opus-5',
    allowedModels: Object.freeze(['claude-opus-5', 'claude-sonnet-5']),
    requiresOpenaiAuth: true,
    // Anthropic-native upstream: the bridge translates Responses ⇆ Messages
    // in-process because Codex has no Anthropic wire protocol.
    compatibilityPolicy: 'anthropic-messages-bridge',
    // Off because this pool inserts its own breakpoints, so ours are redundant
    // weight against Anthropic's 4-block cap. Measured directly on the
    // upstream's usage block (not the translated one, which under-reported
    // cache counters until `anthropicUsageRepair` landed): a never-before-sent
    // prefix carrying NO `cache_control` billed `cache_creation: 8762` and then
    // read all 8762 back on the repeat. Caching demonstrably works here — the
    // earlier "writes but never reads" reading was the usage bug, not the pool.
    promptCacheBreakpoints: false,
    // See `CodexProviderConfig.supportsMemories`: the memory pipeline's two
    // phases write malformed artifacts on Claude, and the usual escape hatch
    // (`memoriesModel` → a GPT slug) does not reach here. The gateway does sell
    // gpt-5.5, but on its `/codex/v1` sibling host, and `memoriesModel` renames
    // the model without moving the endpoint. On this host `/models` lists 8
    // slugs and none is a GPT, and gpt-5.5 is refused `503 Pricing
    // configuration is temporarily unavailable` on both `/messages` and
    // `/responses` across repeated attempts — while the same key gets 200 for
    // gpt-5.5 on `/codex/v1` and for claude-opus-5 here.
    supportsMemories: false,
  }),
  Object.freeze({
    id: 'apiyi-claude',
    gatewayId: 'apiyi',
    name: 'API Yi Claude',
    // Same host as the other apiyi channels, reached over the Anthropic-native
    // Messages path rather than Responses. `/v1/responses` does answer here for
    // Claude slugs, and choosing it would drop the bridge entirely — but it was
    // measured returning `cached_tokens: 0, cache_write_tokens: 0` on a repeated
    // prefix, matching the vendor's own warning that cache billing engages only
    // on the native format. Bridging costs a translation layer and buys back an
    // order of magnitude on input tokens, so the bridge wins.
    baseUrl: 'https://api.apiyi.com/v1',
    envKey: 'OPENAI_API_KEY',
    model: 'claude-opus-5',
    // All three slugs are genuinely routed, not aliased. The vendor's public
    // docs list only the 4-x line, so a 200 alone proves nothing — but
    // `/v1/models` advertises 26 Claude slugs including these three, each
    // answers echoing its own name, and a control slug that cannot exist
    // (`claude-opus-9`) is refused with 503 "no available channels for model
    // claude-opus-9". Per-slug routing is therefore real, which is why fable is
    // listed here while it stays out of `rightcode-claude`, where it is
    // silently swapped for opus-4-8.
    allowedModels: Object.freeze(['claude-opus-5', 'claude-sonnet-5', 'claude-fable-5']),
    compatibilityPolicy: 'anthropic-messages-bridge',
    // Left on: a repeated prefix billed `input_tokens: 2` +
    // `cache_read_input_tokens: 3972` here, against 3974 uncached.
    promptCacheBreakpoints: true,
    // Unlike the Claude-only rightcode pool, this endpoint also serves gpt-5.5,
    // so the memory pipeline keeps a model that produces well-formed artifacts
    // and the feature stays on. Worth stating because the side request is not
    // exempt from the bridge: it leaves as Responses, gets translated to
    // Messages like everything else on this channel, and lands on `/v1/messages`
    // carrying a GPT slug. That combination was verified to answer 200 here,
    // echoing `model: gpt-5.5-2026-04-23`.
    memoriesModel: 'gpt-5.5',
  }),
  ...QWEN_CHANNELS,
  ...DEEPSEEK_MIAU_CHANNELS,
  ...GROK_MIAU_CHANNELS,
  ...GEMINI_MIAU_CHANNELS,
  ...GLM_MIAU_CHANNELS,
  ...MINIMAX_MIAU_CHANNELS,
  ...UNCENSORED_MIAU_CHANNELS,
  baiduVodMiauChannel('apiyi'),
  baiduVodMiauChannel('rightcode'),
])

/** Maps a model slug to its provider family for channel routing. */
export function inferModelFamily(modelId: string): AgentModelFamily {
  if (isUncensoredModel(modelId)) return 'uncensored'
  const normalized = modelId.trim().toLowerCase()
  if (normalized.startsWith('grok')) return 'xai'
  if (normalized.startsWith('claude')) return 'anthropic'
  if (normalized.startsWith('gpt-') || /^o\d/.test(normalized)) return 'openai'
  // qwen / deepseek 必须早于 `other` 兜底：`other` 落 standard 渠道
  // （网关自家的端点），而这两族各有独立 host。
  if (normalized.startsWith('qwen')) return 'qwen'
  if (normalized.startsWith('deepseek')) return 'deepseek'
  // 只为选择器分组而单列一族:路由上它与 `other` 走同一条回落(standard),
  // 被 Miau 通道点名的 slug 由 `channelForModel` 的精确命中接走。
  if (normalized.startsWith('gemini')) return 'gemini'
  if (normalized.startsWith('glm')) return 'glm'
  if (normalized.startsWith('minimax')) return 'minimax'
  return 'other'
}

/**
 * Channel id suffix each family is served from within a builtin gateway.
 *
 * `other` (unrecognized slugs) deliberately falls back to the standard
 * channel: it is the OpenAI-compatible Responses endpoint, which is the only
 * safe guess for a model we cannot classify.
 *
 * `gemini` / `glm` / `minimax` / `uncensored` keep that same fallback on purpose. Those slugs were `other`
 * until their families were split out for picker grouping, and splitting them
 * must not change where an unlisted slug goes (pointing it at `*-miau` would
 * turn every such slug into "unavailable in gateway", because that channel only
 * admits the slugs it lists). The Miau channel is reached by exact slug match
 * in `channelForModel`, never by this suffix.
 */
const FAMILY_CHANNEL_SUFFIX: Readonly<Record<AgentModelFamily, string>> =
  Object.freeze({
    uncensored: 'standard',
    openai: 'standard',
    other: 'standard',
    gemini: 'standard',
    glm: 'standard',
    minimax: 'standard',
    xai: 'grok',
    anthropic: 'claude',
    qwen: 'qwen',
    deepseek: 'deepseek',
  })

/**
 * 选出该网关下能跑这个模型的通道。
 *
 * ## 为什么不能只靠 family → 后缀
 *
 * 那套映射的前提是「一个 family 在一个网关下只有一条通道」。Miau 上架 DeepSeek
 * 时这个前提曾经不成立:同一个 `deepseek` family 下有两条通道(Right.Codes 的
 * `/deepseek` 和 Miau),卖的是同一代模型的不同 slug。Right.Codes 那条后来撤下了,
 * 现在每个 family 又只剩一条 —— 但精确命中这一步仍保留:下次再让同一 family 出现
 * 第二个来源,不用回头改路由。
 *
 * 所以先按 slug **精确命中**:哪条通道明确列了这个 slug,就是哪条。命不中再回落到
 * 原来的 family 后缀 —— 那条路给的是不限 `allowedModels` 的通道(standard),以及
 * 「这个网关压根没这个 family」的判定(撤下的 DeepSeek slug 就是这样在两个内置网关
 * 上都得到 `ModelUnavailableInGatewayError`)。
 *
 * 两步得到的结果一致的前提是没有任何 slug 同时出现在同一网关的两条通道里
 * (`gatewayModelRouting.test.ts` 里有条守卫钉住这点,一旦有人让两条通道抢同一个
 * slug 就会红 —— 那时先命中谁将取决于数组顺序,是个没人会想到去查的静默故障)。
 *
 * 同一族模型的不同来源应留在**同一个** family:选择器按 family 分组,拆成两个
 * family 会让用户看到割裂的区块,而它们其实是同一族模型,并排列在一组里才对。
 */
function channelForModel(
  gatewayId: string,
  modelId: string,
  family: AgentModelFamily,
): ProviderChannelPreset | undefined {
  const exact = BUILTIN_CHANNELS.find(
    (entry) => entry.gatewayId === gatewayId && entry.allowedModels?.includes(modelId),
  )
  if (exact) return exact
  return BUILTIN_CHANNELS.find(
    (entry) => entry.id === `${gatewayId}-${FAMILY_CHANNEL_SUFFIX[family]}`,
  )
}

function customGatewayModelRoute(
  gatewayId: string,
  modelId: string,
): AgentModelRoute {
  const normalizedModel = modelId.trim()
  return {
    gatewayId,
    channelId: `custom:${gatewayId}`,
    modelId: normalizedModel,
    family: inferModelFamily(normalizedModel),
  }
}

/** Returns the shipped builtin gateway presets. */
export function builtinGateways(): readonly GatewayPreset[] {
  return BUILTIN_GATEWAYS
}

/** Lists internal channels registered for a gateway id. */
export function channelsForGateway(
  gatewayId: string,
): readonly ProviderChannelPreset[] {
  return BUILTIN_CHANNELS.filter((channel) => channel.gatewayId === gatewayId)
}

/** Resolves a channel id to its launch preset, including custom providers. */
export function resolveProviderChannel(
  channelId: string,
  customProviders: readonly ProviderPreset[] = [],
): ProviderChannelPreset {
  const builtin = BUILTIN_CHANNELS.find((channel) => channel.id === channelId)
  if (builtin) return builtin

  const customId = channelId.startsWith('custom:')
    ? channelId.slice('custom:'.length)
    : channelId
  const custom = customProviders.find((provider) => provider.id === customId)
  if (!custom) throw new Error(`Unknown provider channel "${channelId}"`)

  return {
    ...custom,
    id: `custom:${custom.id}`,
    gatewayId: custom.id,
    compatibilityPolicy: 'none',
  }
}

/** Routes a gateway + model pair to the correct internal channel. */
export function resolveGatewayModelRoute(
  gatewayId: string,
  modelId: string,
  customProviders: readonly ProviderPreset[] = [],
): AgentModelRoute {
  const normalizedModel = modelId.trim()
  const family = inferModelFamily(normalizedModel)
  const builtin = BUILTIN_GATEWAYS.find((gateway) => gateway.id === gatewayId)

  if (!builtin) {
    const custom = customProviders.find((provider) => provider.id === gatewayId)
    if (!custom) throw new Error(`Unknown Codex gateway "${gatewayId}"`)
    return customGatewayModelRoute(gatewayId, normalizedModel)
  }

  // Not every gateway serves every family (only rightcode has a Claude pool),
  // and the family→channel mapping is ours, not the caller's. A missing
  // channel is therefore "this gateway can't run this model", the same
  // skippable condition as an `allowedModels` miss — not the malformed-input
  // error `resolveProviderChannel` would raise.
  const channel = channelForModel(gatewayId, normalizedModel, family)
  if (
    !channel
    || (channel.allowedModels && !channel.allowedModels.includes(normalizedModel))
  ) {
    throw new ModelUnavailableInGatewayError(normalizedModel, gatewayId)
  }

  return { gatewayId, channelId: channel.id, modelId: normalizedModel, family }
}

/**
 * Resolves builtin routes normally and permits unknown gateway ids only when
 * their authority comes from a main-produced model catalog.
 */
export function resolveAuthorizedGatewayModelRoute(
  context: AuthorizedGatewayRouteContext,
  modelId: string,
): AgentModelRoute {
  switch (context.source) {
    case 'builtin':
      return resolveGatewayModelRoute(context.gatewayId, modelId)
    case 'model-catalog':
      if (BUILTIN_GATEWAYS.some((gateway) => gateway.id === context.gatewayId)) {
        return resolveGatewayModelRoute(context.gatewayId, modelId)
      }
      if (!context.gatewayId) {
        throw new Error('Catalog-authorized gateway id must be non-empty')
      }
      return customGatewayModelRoute(context.gatewayId, modelId)
    default: {
      const exhaustive: never = context
      throw new Error(`Unknown gateway route authority: ${String(exhaustive)}`)
    }
  }
}

export { BUILTIN_GATEWAYS, BUILTIN_CHANNELS }
