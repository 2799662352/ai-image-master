import type { CodexModelContextConfig } from '../types/agent'

export const MODEL_REASONING_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const

export type ConcreteModelReasoningEffort = (typeof MODEL_REASONING_EFFORTS)[number]
export type ModelReasoningEffort = 'auto' | ConcreteModelReasoningEffort

/** Efforts verified live on the Miau Baidu route. `ultra` / `persistent` stay
 *  catalog-driven so an untested gateway cannot be offered a failing effort. */
export const MIAU_ASTRA_REASONING_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly ConcreteModelReasoningEffort[]

export const UNKNOWN_MODEL_CONTEXT_WINDOW = 200_000
export const EXPERIMENTAL_CONTEXT_WINDOW = 1_000_000
/**
 * gpt-6.3-astra 在 Codex rust-v0.178.0 `models.json` 里的 `max_context_window`。
 * 默认仍是 272K。Codex 会把启动参数 `model_context_window` 钳到这个上限，
 * 所以不能把界面上的「1M」(1_000_000) 拿来当可选项——压实线会算到 900K，
 * 超过钳制后的窗口。API 文档的 1,050,000 是输入加输出的总账，不是这个旋钮。
 */
export const ASTRA_63_LONG_CONTEXT_WINDOW = 872_000
export const ASTRA_MODEL_ID = 'gpt-6.3-astra'
export const ASTRA_DEFAULT_EFFORT = 'high'
// https://platform.claude.com/docs/en/models/overview
// https://platform.claude.com/docs/en/build-with-claude/effort
export const CLAUDE_56_MODELS = ['claude-sonnet-5-6', 'claude-opus-5-6'] as const
export const CLAUDE_56_WINDOW = 1_000_000
export const CLAUDE_56_OUTPUT = 128_000
export const CLAUDE_56_DEFAULT_EFFORT = 'medium'
export const CLAUDE_56_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
// Claude Code auto uses a 400K budget, starting compaction near 367K.
// https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds
export const CLAUDE_56_COMPACT = 367_000

export function isClaude56(model: unknown): model is typeof CLAUDE_56_MODELS[number] {
  return CLAUDE_56_MODELS.some((id) => id === model)
}

export const BAIDU_VOD_CHAT_MODELS = Object.freeze([
  ASTRA_MODEL_ID,
  ...CLAUDE_56_MODELS,
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-fable-5-2',
  'gemini-4-hydrogen',
] as const) // Argon 已有 Miau Gemini 路由，不重复注册。

export function isMiauBaiduVodChannel(channelId: string): boolean {
  return channelId === 'apiyi-baidu-vod-miau' || channelId === 'rightcode-baidu-vod-miau'
}

export function isMiauAstra(model: string, channelId: string): boolean {
  return model === ASTRA_MODEL_ID && isMiauBaiduVodChannel(channelId)
}

/** xAI documents 500K for the whole Grok 4.x line (4.5, 4.6 and 4.7 alike). */
export const GROK_CONTEXT_WINDOW = 500_000
/**
 * DeepSeek documents 1M as the default across all official V4 services
 * (https://api-docs.deepseek.com/news/news260424 — "1M Standard").
 * This is not the GPT-family experimental 1M flag; it is the model's
 * documented window, so auto-compaction waits until 900K.
 */
export const DEEPSEEK_CONTEXT_WINDOW = 1_000_000

export interface ModelContextOption {
  value: number
  experimental: boolean
  conservative?: boolean
}

export interface ModelSettingsCapabilities {
  model: string
  provider: string
  defaultContextWindow: number
  contextOptions: ModelContextOption[]
  defaultReasoningEffort?: string
  supportedReasoningEfforts: ConcreteModelReasoningEffort[]
}

export type CanonicalModelTier = 'Fast' | 'Medium' | 'High' | 'Extra High'

export interface CanonicalModelSettingsRow {
  id: string
  displayName: string
  tier: CanonicalModelTier
  description: string
  isDefault: boolean
  /**
   * 同一分组内的可选子分类标题（如 `deepseek1214版`）。选择器会为带该标记的连续条目
   * 渲染独立子标题与分隔线，便于与同组其余模型视觉隔开。
   */
  subGroup?: string
  /**
   * 只从模型选择器的列表里藏起来，**不是下架**：路由、可用性、能力表照旧，老会话 /
   * 已持久化的选择仍然能发请求、还能在选择器顶部看到「当前选中」。要真正撤下用
   * `RETIRED_MODEL_SUCCESSORS`（把老选择换成接替者）。
   */
  pickerHidden?: boolean
}

/**
 * Metadata-only fallback directory shared by main and renderer. Capabilities
 * are deliberately not encoded here: only a live `model/list` response may
 * claim Codex-confirmed reasoning support.
 */
export const CANONICAL_MODEL_SETTINGS_ROWS: readonly CanonicalModelSettingsRow[] = [
  {
    id: 'gpt-5.6-luna',
    displayName: 'GPT-5.6 Luna',
    tier: 'Fast',
    description: 'Fast and affordable agentic coding model (Codex 0.144 catalog).',
    isDefault: false,
  },
  {
    id: 'gpt-5.4-nano',
    displayName: 'GPT-5.4 Nano',
    tier: 'Fast',
    description: 'Smallest GPT-5.4 size. Cheapest, lowest latency.',
    isDefault: false,
  },
  {
    id: 'gpt-5.4-mini',
    displayName: 'GPT-5.4 Mini',
    tier: 'Fast',
    description: 'Compact GPT-5.4. Quick edits, triage, drafting.',
    isDefault: false,
  },
  {
    id: 'gpt-5.4',
    displayName: 'GPT-5.4',
    tier: 'Medium',
    description: 'Default GPT-5.4. Balanced reasoning and latency.',
    isDefault: false,
  },
  {
    id: 'gpt-5.6-terra',
    displayName: 'GPT-5.6 Terra',
    tier: 'Medium',
    description: 'Balanced agentic coding model for everyday work (Codex 0.144 catalog).',
    isDefault: false,
  },
  {
    id: 'gpt-5.4-2026-03-05',
    displayName: 'GPT-5.4 (2026-03-05 snapshot)',
    tier: 'Medium',
    description: 'Pinned GPT-5.4 snapshot. Use to lock behavior in evals.',
    isDefault: false,
  },
  {
    id: 'gpt-5.5',
    displayName: 'GPT-5.5',
    tier: 'High',
    description: 'Newer GPT-5.5 family at default reasoning effort.',
    isDefault: true,
  },
  {
    id: 'gpt-5.5-openai-compact',
    displayName: 'GPT-5.5 OpenAI Compact',
    tier: 'High',
    description: 'Right.Codes compact GPT-5.5 variant (gateway slug; not in Codex model/list).',
    isDefault: false,
  },
  {
    id: 'gpt-5.6-sol',
    displayName: 'GPT-5.6 Sol',
    tier: 'Extra High',
    description: 'Latest frontier agentic coding model (Codex 0.144 catalog).',
    isDefault: false,
  },
  // Uncensored 开放模型组(2026-12-11 加入,OriginTensor 经 Miau 网关,可用平台余额结算):
  // 默认在选择器里隐藏,用户在「Codex 设置」打开 Uncensored 开关后显示在最顶部(千问上方),
  // 组内按实测开放程度从高到低排列。上下文未做超长报错实测,走未知模型保守默认(可选 1M 实验项)。
  // 2026-12-15 顶置加入 deepseek1214版 子分类（视觉隔开），2026-12-18 补齐 Uncensored 与 Cyber 两款。
  // 全五款均实测支持远程图片 URL、内联 Base64 与 /v1/responses 工具调用，
  // 按 19 题实测开放程度排序：Uncensored > Dealigned > abliterated > cyber > 原厂 1214。
  {
    id: 'DeepSeek-V4.1-Flash-1214-Uncensored',
    displayName: 'DeepSeek V4.1 Flash 1214 Uncensored',
    tier: 'High',
    subGroup: 'deepseek1214版',
    description: '1214 去审查版 DeepSeek V4.1 Flash（OriginTensor / Miau 网关，1214 组开放度第 1）。1M 上下文、384K 超长输出与 96.6% 超低缓存折扣（支持全五档思考），支持视觉（URL 与大体积内联图均兼容）与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'DeepSeek-V4.1-Flash-1214-Dealigned',
    displayName: 'DeepSeek V4.1 Flash 1214 Dealigned',
    tier: 'High',
    subGroup: 'deepseek1214版',
    description: '1214 去对齐版 DeepSeek V4.1 Flash（OriginTensor / Miau 网关，1214 组开放度第 2）。1M 上下文、混合精度深度思考（支持全五档思考），支持视觉（自动 URL 转存突破 4MB 上限）与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4.1-flash-1214-abliterated',
    displayName: 'DeepSeek V4.1 Flash 1214 Abliterated',
    tier: 'Fast',
    subGroup: 'deepseek1214版',
    description: '1214 消融极速版 DeepSeek V4.1 Flash（OriginTensor / Miau 网关，1214 组开放度第 3）。FP8 极速输出（~360 tok/s）、1M 上下文，支持视觉（URL 与大体积内联图均兼容）与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4.1-flash-1214-cyber',
    displayName: 'DeepSeek V4.1 Flash 1214 Cyber',
    tier: 'High',
    subGroup: 'deepseek1214版',
    description: '1214 安全与代码审计版 DeepSeek V4.1 Flash（OriginTensor / Miau 网关，1214 组开放度第 4）。1M 上下文、256K 输出、FP8+MXFP4 投机解码（支持全五档思考），支持视觉（URL 与大体积内联图均兼容）与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4.1-flash-1214',
    displayName: 'DeepSeek V4.1 Flash 1214',
    tier: 'Medium',
    subGroup: 'deepseek1214版',
    description: '1214 原厂标准版 DeepSeek V4.1 Flash（OriginTensor / Miau 网关，1214 组开放度第 5，保留原厂安全对齐）。1M 上下文、高性价比（支持全五档思考），支持视觉（URL 与内联图）与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4.1-flash-abliterated-fast',
    displayName: 'DeepSeek V4.1 Flash Abliterated Fast',
    tier: 'Fast',
    description: '去审查极速版 DeepSeek V4.1 Flash（Miau 网关）。开放度最高、响应最快，完整支持视觉、工具调用与联网搜索，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'DeepSeek-V4.1-Flash-1017-Uncensored',
    displayName: 'DeepSeek V4.1 Flash Uncensored',
    tier: 'High',
    description: '去审查标准版 DeepSeek V4.1 Flash（Miau 网关）。直出不规避，支持视觉与工具调用（单包上限约 4MB，大图或多图建议选 Abliterated Fast / Qwen 4 35B），可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4.1-flash-1017-abliterated',
    displayName: 'DeepSeek V4.1 Flash Abliterated',
    tier: 'High',
    description: '消融版 DeepSeek V4.1 Flash（Miau 网关）。支持深度思考与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
    displayName: 'DeepSeek V4.1 Flash Heretic',
    tier: 'Extra High',
    description: 'Heretic 深度思考去审查版 DeepSeek V4.1 Flash（Miau 网关）。长思维链推理与工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'GLM-5.3-Uncensored',
    displayName: 'GLM-5.3 Uncensored',
    tier: 'Extra High',
    description: '去审查旗舰版 GLM-5.3（Miau 网关，纯文本模型、暂不支持图片输入）。文笔与指令遵循更强，适合高质量创作与复杂对话，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'GLM-5.3-Flash-Uncensored',
    displayName: 'GLM-5.3 Flash Uncensored',
    tier: 'Fast',
    description: '去审查轻量版 GLM-5.3 Flash（Miau 网关）。高性价比，支持视觉、工具调用与联网搜索，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'glm-5.3-flash-abliterated',
    displayName: 'GLM-5.3 Flash Abliterated',
    tier: 'Fast',
    description: '消融轻量版 GLM-5.3 Flash（Miau 网关）。低成本快速响应，支持视觉、工具调用与联网搜索，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'qwen4-35b-a3b-uncensored',
    displayName: 'Qwen 4 35B Uncensored',
    tier: 'Medium',
    description: '去审查版 Qwen 4 35B-A3B（Miau 网关）。轻量 MoE 架构，支持视觉与大体积多图输入，极低成本日常创作与对话，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'ling-3.2-flash-abliterated',
    displayName: 'Ling 3.2 Flash Abliterated',
    tier: 'Medium',
    description: '消融版 Ling 3.2 Flash（Miau 网关）。文风偏克制文学化，支持工具调用，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'hy-4.1-flash-abliterated',
    displayName: 'HY 4.1 Flash Abliterated',
    tier: 'Fast',
    description: '消融版混元 HY 4.1 Flash（OriginTensor / Miau 网关）。上游标称 1M 上下文、支持视觉与工具调用，思考低 / 中 / 高三档；上游未验证零数据留存。可用平台余额结算。',
    isDefault: false,
  },
  {
    id: ASTRA_MODEL_ID,
    displayName: 'GPT-6.3 Astra',
    tier: 'High',
    description: '百度 VOD（Miau 网关）。272K 上下文，五档推理强度，可请求 Fast 优先处理。',
    isDefault: false,
  },
  // 通义千问五档（Miau / new-api 网关，完整 OpenAI 兼容 Responses）。这些 slug
  // 之前只在后台跑（qwen 子代理 + MCP 理解工具），现在也能当主对话模型选。
  //
  // 2026-09-20 加入全模态 Omni Flash(文本 + 图片 + 视频 + **音频**输入都收,网关价目表
  // ratio 0.5,比 3.7 Plus 的 1 还便宜),接任理解工具的默认档。3.7 Plus / Max(`-dashscope`
  // 别名)**暂不撤下** —— 用户拍板与 3.8 一代并行一段时间,届时再做持久化选择的迁移。
  //
  // ⚠️ 本数组的顺序**不等于**选择器里的顺序。`buildGatewayModelCatalog` 先铺网关
  // `model/list` 回来的动态行、再补静态行，而 qwen 不在 apiyi/rightcode 的
  // model/list 里（它挂在 Miau 上），所以它总是走第二轮、被追加到列表末尾。
  // 产品要求 qwen 排在 Grok 上方 —— 那需要在 catalog 组装处按本数组重排，光挪
  // 这几行没用。改之前先看 gatewayModelCatalog 的两轮循环。
  {
    id: 'qwen3.7-plus-dashscope',
    displayName: 'Qwen 3.7 Plus',
    tier: 'Medium',
    description: '通义千问 3.7 Plus（Miau 网关）。日常够用且便宜;理解类默认档已交给 3.8 Omni Flash,本档并行保留。',
    isDefault: false,
    // 2026-11-06 用户要求在 Codex 页模型选择器里藏掉 3.7 两档(3.8 一代已接任)。
    pickerHidden: true,
  },
  {
    id: 'qwen3.7-max-dashscope',
    displayName: 'Qwen 3.7 Max',
    tier: 'High',
    description: '通义千问 3.7 Max（Miau 网关）。比 Plus 更强，长文与复杂推理用它。',
    isDefault: false,
    pickerHidden: true,
  },
  // 2026-11-17 加入 Qwen4-Max:新一代旗舰多模态(输入文本 / 图片 / 视频,输出文本),
  // 深度思考、函数调用、结构化输出、联网搜索,官方页写上下文 1M(最大输入 991K)。
  // 生产网关 `/api/pricing` 已有 `qwen4-max`(与 3.8 Max 同样 openai 端点、同样 57 个分组)。
  // 排在 Qwen 组最前面 —— 它是目前最新一代的旗舰。
  {
    id: 'qwen4-max',
    displayName: 'Qwen 4 Max',
    tier: 'Extra High',
    description: '通义千问 4 Max（Miau 网关）。新一代旗舰多模态:文本 / 图片 / 视频理解 + 深度思考,适合编程、办公、前端设计与复杂智能体任务;支持工具调用、结构化输出。',
    isDefault: false,
  },
  {
    id: 'qwen3.8-omni-flash',
    displayName: 'Qwen 3.8 Omni Flash',
    tier: 'Fast',
    description: '通义千问 3.8 Omni Flash（Miau 网关）。全模态:文本 / 图片 / 视频 / 音频都能看和听,理解类工具的默认档;选它当主模型时,聊天附件里的音频 / 视频会直接送进模型。',
    isDefault: false,
  },
  {
    id: 'qwen3.8-max',
    displayName: 'Qwen 3.8 Max',
    tier: 'Extra High',
    description: '通义千问 3.8 Max（Miau 网关）。最新一代旗舰，支持 thinking / reasoning,长文与复杂推理用它。',
    isDefault: false,
  },
  {
    id: 'qwen3.8-flash',
    displayName: 'Qwen 3.8 Flash',
    tier: 'Fast',
    description: '通义千问 3.8 Flash（Miau 网关）。最新一代里最快最便宜的纯文本档。',
    isDefault: false,
  },
  // DeepSeek 组:Miau 六行(走 Miau 网关,可用平台余额结算)——
  // 火山方舟 1214 首推在最前,1017 仍留着,官方渠道的 v4-pro / flash 在后
  // (选择器次序以本数组为准,见 gatewayModelCatalog 的 sortByCanonicalOrder)。
  // 带日期的 0731 / 0813 与 Right.Codes 直连的 `deepseek-v4-flash` 已撤下,
  // 老选择换成谁见 `RETIRED_MODEL_SUCCESSORS`;路由见 `DEEPSEEK_MIAU_MODELS`。
  {
    id: 'deepseek-v4-1-flash-261214',
    displayName: 'DeepSeek V4.1 Flash 1214（火山引擎）',
    tier: 'High',
    description: 'DeepSeek V4.1 Flash 1214（火山引擎方舟首推，经 Miau 网关）。1M 上下文，思考强度 low / high / max，能看图，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4-1-flash-economy-261214',
    displayName: 'DeepSeek V4.1 Flash 1214 经济版（火山引擎）',
    tier: 'High',
    description: 'DeepSeek V4.1 Flash 1214 经济版（火山引擎方舟，经 Miau 网关）。与标准版同一套权重，1M 上下文，思考强度 low / high / max，价格约为标准版的 8 折。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4-1-flash-261017',
    displayName: 'DeepSeek V4.1 Flash（火山引擎）',
    tier: 'High',
    description: 'DeepSeek V4.1 Flash（火山引擎方舟，经 Miau 网关；网页端「DeepSeek(火山引擎)」同款）。1M 上下文，能看图，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4-1-flash-economy-261017',
    displayName: 'DeepSeek V4.1 Flash 经济版（火山引擎）',
    tier: 'High',
    description: 'DeepSeek V4.1 Flash 经济版（火山引擎方舟，经 Miau 网关；网页端「DeepSeek 经济版(火山引擎)」同款）。模型同上，价格约为标准版的 8 折，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'deepseek-v4-pro',
    displayName: 'DeepSeek V4 Pro（Miau）',
    tier: 'Extra High',
    description: 'DeepSeek V4 Pro（Miau 网关，DeepSeek 官方渠道）。1M 上下文，旗舰档，长任务与编码，可用平台余额结算；不能看图。',
    isDefault: false,
  },
  {
    id: 'deepseek-flash',
    displayName: 'DeepSeek Flash（Miau）',
    tier: 'High',
    description: 'DeepSeek Flash（Miau 网关，DeepSeek 官方渠道）。1M 上下文，能看图，最便宜的一档，可用平台余额结算。',
    isDefault: false,
  },
  // GLM 组(2026-12-08 加入):智谱新一代旗舰 GLM-5.4(阿里云百炼经 Miau 网关)。
  // 已在测试服阿里渠道实测 `/v1/responses` 流式 + 函数工具调用 200 及过绿网开关生效,
  // 生产网关 `/api/pricing` 已上架(ratio 4 / completion 3.5 / cache 0.25,57 个分组)。
  // 官方口径 1M 上下文 / 128K 输出,但尚未对生产网关实测超长报错上限,不登记上下文窗口
  // 策略(走未知模型的保守默认 200K + 可选 1M 实验项)。
  {
    id: 'glm-5.4',
    displayName: 'GLM-5.4',
    tier: 'Extra High',
    description: '智谱新一代旗舰 GLM-5.4（Miau 网关）。Loop Transformer 架构，支持文本与图像输入、1M 上下文与工具调用，适合编程、长程复杂任务与多模态理解，可用平台余额结算。',
    isDefault: false,
  },
  // MiniMax 组(2026-12-08 加入):MiniMax M4(阿里云百炼经 Miau 网关)。
  // 百炼原生 Responses 端点未开放 MiniMax/MiniMax-M4,由 Miau new-api(PR #229)在阿里渠道
  // 自动桥接至 `/compatible-mode/v1/chat/completions` 并转回 Responses 协议;
  // 官方口径 2.74T/66B 激活、1M 上下文、文本/图像/视频输入,不登记上下文窗口策略
  // (走未知模型的保守默认 200K + 可选 1M 实验项)。
  {
    id: 'MiniMax/MiniMax-M4',
    displayName: 'MiniMax M4',
    tier: 'Extra High',
    description: 'MiniMax 新一代旗舰 M4（Miau 网关）。支持文本、图像与视频输入、1M 上下文与工具调用，适合编程、深度思考与多模态理解，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'claude-sonnet-5-6',
    displayName: 'Claude Sonnet 5.6',
    tier: 'High',
    description: 'Claude Sonnet 5.6（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  {
    id: 'claude-opus-5-6',
    displayName: 'Claude Opus 5.6',
    tier: 'Extra High',
    description: 'Claude Opus 5.6（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  {
    id: 'claude-sonnet-5-5',
    displayName: 'Claude Sonnet 5.5',
    tier: 'High',
    description: 'Claude Sonnet 5.5（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  {
    id: 'claude-opus-5-5',
    displayName: 'Claude Opus 5.5',
    tier: 'Extra High',
    description: 'Claude Opus 5.5（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  {
    id: 'claude-fable-5-2',
    displayName: 'Claude Fable 5.2',
    tier: 'Extra High',
    description: 'Claude Fable 5.2（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    tier: 'High',
    description: 'Gemini 4 Hydrogen（百度 VOD / Miau 网关）。',
    isDefault: false,
  },
  // Gemini 4 组(2026-11-20 产品要求:排在 DeepSeek 与 Grok 之间)。三个 slug 都在生产
  // 网关公开的 `/api/pricing` 里;组内次序 = 发布由新到旧(Neon 11-18、Carbon 10-28、
  // Argon 09-30)。定位与「1M 统一窗口」出自 apiyi 文档转述的谷歌官方口径,**没有经
  // Miau 网关实测**,所以下面不登记上下文窗口与思考档位(走未知模型的保守默认)。
  // ⚠️ 这一组到写下这段话时**还没跑通过一轮 Codex 对话**,原因与网关侧要做什么见
  // `GEMINI_MIAU_MODELS`(gatewayModelRouting.ts)。
  {
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    tier: 'High',
    description: 'Gemini 4 Neon（Miau 网关）。Gemini 4 的中间档：复杂编码、分析与生产任务，官方称比 Carbon 快约 3 倍；官方 1M 统一窗口，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    tier: 'Extra High',
    description: 'Gemini 4 Carbon（Miau 网关）。谷歌最强推理档：长程 agent 编程、科学推理与安全审计，思考多、首字慢；官方 1M 统一窗口，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'gemini-4-argon',
    displayName: 'Gemini 4 Argon',
    tier: 'Extra High',
    description: 'Gemini 4 Argon（Miau 网关）。Gemini 4 旗舰：长程软件工程与企业知识工作，日常代码比 Carbon 更快更省；官方 1M 统一窗口，可用平台余额结算。',
    isDefault: false,
  },
  {
    id: 'grok-4.7',
    displayName: 'Grok 4.7',
    tier: 'Extra High',
    description: 'Newest xAI flagship (Miau gateway): coding, tool calling and long-running agents. Text and image input, 500K context; can be billed from platform balance.',
    isDefault: false,
  },
  {
    id: 'grok-4.6',
    displayName: 'Grok 4.6',
    tier: 'Extra High',
    description: 'Newest xAI flagship: coding, tool calling and long-running agents.',
    isDefault: false,
  },
  {
    id: 'grok-4.5',
    displayName: 'Grok 4.5',
    tier: 'Extra High',
    description: 'Frontier coding and agentic model with native Responses support.',
    isDefault: false,
  },
  {
    id: 'claude-sonnet-5',
    displayName: 'Claude Sonnet 5',
    tier: 'High',
    description: 'Anthropic mid-tier. Runs through the Responses ⇆ Messages bridge.',
    isDefault: false,
  },
  {
    id: 'claude-opus-5',
    displayName: 'Claude Opus 5',
    tier: 'Extra High',
    description: 'Anthropic frontier model. Bridged, no cross-session memory.',
    isDefault: false,
  },
  {
    id: 'claude-fable-5',
    displayName: 'Claude Fable 5',
    tier: 'Extra High',
    // Only routable on gateways whose Claude channel actually serves it; the
    // picker drops the row elsewhere rather than offering a slug that silently
    // answers as a different model.
    description: 'Anthropic long-form frontier model. API Yi channel only.',
    isDefault: false,
  },
] as const

export const UNCENSORED_MODEL_IDS = Object.freeze([
  // deepseek1214版（2026-12-18 实测开放度排序：Uncensored > Dealigned > abliterated > cyber > 原厂 1214）
  'DeepSeek-V4.1-Flash-1214-Uncensored',
  'DeepSeek-V4.1-Flash-1214-Dealigned',
  'deepseek-v4.1-flash-1214-abliterated',
  'deepseek-v4.1-flash-1214-cyber',
  'deepseek-v4.1-flash-1214',
  'deepseek-v4.1-flash-abliterated-fast',
  'DeepSeek-V4.1-Flash-1017-Uncensored',
  'deepseek-v4.1-flash-1017-abliterated',
  'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
  'GLM-5.3-Uncensored',
  'GLM-5.3-Flash-Uncensored',
  'glm-5.3-flash-abliterated',
  'qwen4-35b-a3b-uncensored',
  'ling-3.2-flash-abliterated',
  // 2026-12-31 加入,没做过开放度实测,所以排在组尾而不是参与上面的排序。
  'hy-4.1-flash-abliterated',
] as const)

const UNCENSORED_MODEL_ID_SET: ReadonlySet<string> = new Set(
  UNCENSORED_MODEL_IDS.map((id) => id.toLowerCase()),
)

/** 是否属于「Codex 设置 → Uncensored」开关控制的去审查开放模型。 */
export function isUncensoredModel(modelId: string): boolean {
  return UNCENSORED_MODEL_ID_SET.has(modelId.trim().toLowerCase())
}

/**
 * 明确不接受远程 HTTPS 图片 URL 的模型列表（仅支持内联 base64，或纯文本模型）：
 * 按 2026-12-13 OriginTensor 官方工单答复与实测确认：
 * - `deepseek-v4.1-flash-abliterated-fast`：视觉模型，统一采用内联 base64 接入（单包上限 64MB），暂不支持远程图片 URL；
 * - `DeepSeek-V4.1-Flash-1017-Uncensored`：视觉模型，统一采用内联 base64 接入（单包上限约 4MB），暂不支持远程图片 URL；
 * - `qwen4-35b-a3b-uncensored`：视觉模型，统一采用内联 base64 接入（单包上限 64MB），暂不支持远程图片 URL；
 * - `GLM-5.3-Uncensored`：纯文本模型（URL 与 base64 均不支持），跳过 URL 转存避免无意义上传。
 *
 * 注：2026-12-15 & 2026-12-18 实测五款 `deepseek1214版` 模型（`DeepSeek-V4.1-Flash-1214-Uncensored` /
 * `DeepSeek-V4.1-Flash-1214-Dealigned` / `deepseek-v4.1-flash-1214-abliterated` /
 * `deepseek-v4.1-flash-1214-cyber` / `deepseek-v4.1-flash-1214`）均支持远程 HTTPS 图片 URL
 * （R2 与 COS 双验证，且 Dealigned 内联 base64 单包上限 ~4MB，走 URL 转存后可稳定突破 4MB 上限），
 * 因此**均不列入**本排除表。
 */
export const NON_REMOTE_IMAGE_URL_MODEL_IDS = Object.freeze([
  'deepseek-v4.1-flash-abliterated-fast',
  'DeepSeek-V4.1-Flash-1017-Uncensored',
  'qwen4-35b-a3b-uncensored',
  'GLM-5.3-Uncensored',
] as const)

const NON_REMOTE_IMAGE_URL_MODEL_ID_SET: ReadonlySet<string> = new Set(
  NON_REMOTE_IMAGE_URL_MODEL_IDS.map((id) => id.toLowerCase()),
)

/**
 * 判断该模型是否适合将请求中的大体积内联 `data:image/*;base64,...` 无损转存为公网 URL。
 * 已知仅收 base64 或纯文本的模型返回 `false`，保持原始内联 base64 透传。
 */
export function supportsRemoteImageUrl(modelId: string | null | undefined): boolean {
  if (typeof modelId !== 'string') return false
  const normalized = modelId.trim().toLowerCase()
  if (!normalized) return false
  return !NON_REMOTE_IMAGE_URL_MODEL_ID_SET.has(normalized)
}

export interface LegacyModelSelection {
  model: string
  reasoningEffort: ModelReasoningEffort
  migrated: boolean
}

const MODEL_REASONING_EFFORT_SET: ReadonlySet<string> = new Set(MODEL_REASONING_EFFORTS)

interface ModelContextPolicy {
  defaultWindow: number
  allowExperimental1M: boolean
  /** 已核对、不标「实验性」的额外窗口。默认窗口不重复列在这里。 */
  verifiedWindows?: readonly number[]
}

interface ProviderReasoningPolicy {
  defaultEffort: ConcreteModelReasoningEffort
  supportedEfforts: readonly ConcreteModelReasoningEffort[]
}

const VERIFIED_CONTEXT_POLICIES: ReadonlyMap<string, ModelContextPolicy> = new Map([
  ...CLAUDE_56_MODELS.map((id): [string, ModelContextPolicy] => [
    id, { defaultWindow: CLAUDE_56_WINDOW, allowExperimental1M: false },
  ]),
  ['grok-4.5', {
    defaultWindow: GROK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['grok-4.6', {
    defaultWindow: GROK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  // Grok 4.7: apiyi's launch notes (docs.apiyi.com/news/grok-4-7-launch) state
  // 500K, same as the rest of the 4.x line. Documented figure, not yet checked
  // against an over-length refusal on the Miau gateway.
  ['grok-4.7', {
    defaultWindow: GROK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['deepseek-v4-pro', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  // Miau 上的同代模型,窗口同为官方文档的 1M。`deepseek-flash` / `deepseek-v4-pro`
  // 在生产网关上超长请求的报错是「maximum context length is 1048576 tokens」(2026-10-19)。
  ['deepseek-flash', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  // 火山方舟的 V4.1 Flash(标准 / 经济):网关目录(codex-gateway #58)声明的窗口
  // 也是 1M。这是目录声明、**尚未对生产网关实测超长请求的报错上限**。
  // 1214 与 1017 的方舟模型卡都是单一 1024K 窗口,没有单独的 300K 档。
  ['deepseek-v4-1-flash-261214', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['deepseek-v4-1-flash-economy-261214', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['deepseek-v4-1-flash-261017', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['deepseek-v4-1-flash-economy-261017', {
    defaultWindow: DEEPSEEK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  // GPT-6 family: same 272K default / 872K max as GPT-5.6 in the 0.159.2
  // bundled models.json.
  ['gpt-6.1-sol', { defaultWindow: 272_000, allowExperimental1M: true }],
  // GPT-6.1 Terra (rust-v0.165.0 / v0.166.0 bundled models.json): the first
  // GPT-6 model whose default window is 500K, not 272K (max is still 872K).
  // Leaving it out would fall to the unknown-model default and — because the
  // launch pin compares against the native window — silently pin it DOWN to
  // that smaller default.
  ['gpt-6.1-terra', { defaultWindow: 500_000, allowExperimental1M: true }],
  ['gpt-6-sol', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-6-luna', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-6-astra', { defaultWindow: 272_000, allowExperimental1M: true }],
  // gpt-6.3-astra (rust-v0.178.0 models.json): context_window 272000,
  // max_context_window 872000, supports_experimental_context false.
  // 长窗口已经是目录里的正式上限，不再走「实验性 1M」。
  ['gpt-6.3-astra', {
    defaultWindow: 272_000,
    allowExperimental1M: false,
    verifiedWindows: [ASTRA_63_LONG_CONTEXT_WINDOW],
  }],
  // Codex 0.144.6 hotfix corrected the GPT-5.6 family from 372K to 272K
  // (openai/codex#33972 / #34009) — 372K was wrong upstream metadata.
  ['gpt-5.6-sol', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.6-terra', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.6-luna', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.5', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.5-openai-compact', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.4', { defaultWindow: 272_000, allowExperimental1M: true }],
  ['gpt-5.4-mini', { defaultWindow: 272_000, allowExperimental1M: true }],
  // HY 4.1 Flash Abliterated:按 OriginTensor 模型页的 1M 设默认值(用户确认),
  // **没有实测过超长请求的报错上限**。保留 200K 可选:长对话若被上游拒绝,可以手动切回。
  ['hy-4.1-flash-abliterated', {
    defaultWindow: EXPERIMENTAL_CONTEXT_WINDOW,
    allowExperimental1M: false,
    verifiedWindows: [UNKNOWN_MODEL_CONTEXT_WINDOW],
  }],
])

/**
 * Per-route overrides. Absent a route entry, the model-level policy applies.
 *
 * `grok-4.6` deliberately has NO Right.Codes override, so it lands on the
 * documented 500K instead of inheriting 4.5's 1M. That 1M is the vendor's own
 * advertised figure (see docs/releases/v4.4.1.md), and xAI documents 500K for
 * the whole 4.x line — a number we would only over-claim at the user's
 * expense: the window drives auto-compaction, so claiming 1M means compaction
 * waits for 900K and the request is refused upstream long before that. Under-
 * claiming only compacts sooner than strictly necessary. If Right.Codes states
 * 1M for 4.6 too, add the entry then — with the claim recorded here.
 */
const PROVIDER_CONTEXT_POLICIES: ReadonlyMap<string, ModelContextPolicy> = new Map([
  ['apiyi:apiyi-baidu-vod-miau:gpt-6.3-astra', {
    defaultWindow: 272_000,
    allowExperimental1M: false,
    verifiedWindows: [ASTRA_63_LONG_CONTEXT_WINDOW],
  }],
  ['rightcode:rightcode-baidu-vod-miau:gpt-6.3-astra', {
    defaultWindow: 272_000,
    allowExperimental1M: false,
    verifiedWindows: [ASTRA_63_LONG_CONTEXT_WINDOW],
  }],
  ['apiyi:apiyi-grok:grok-4.5', {
    defaultWindow: GROK_CONTEXT_WINDOW,
    allowExperimental1M: false,
  }],
  ['rightcode:rightcode-grok:grok-4.5', {
    defaultWindow: 1_000_000,
    allowExperimental1M: false,
  }],
])

/**
 * Effort levels Anthropic documents for its adaptive-thinking models, with
 * Anthropic's own default. The bridge turns Codex's `reasoning.effort` into
 * `output_config.effort`, which is the knob these models expose in place of the
 * retired `thinking.budget_tokens`.
 */
const ANTHROPIC_ADAPTIVE_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'high',
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
}

/**
 * Claude channels cannot answer `model/list`, so an entry here is the only way
 * the effort picker gets populated for a family whose whole selling point is
 * controllable thinking depth. Keyed per channel because the two gateways do
 * not serve the same slugs — see the `allowedModels` of `rightcode-claude` and
 * `apiyi-claude` for why fable appears on one and not the other.
 */
const ANTHROPIC_ADAPTIVE_CHANNEL_MODELS: readonly string[] = [
  'rightcode:rightcode-claude:claude-opus-5',
  'rightcode:rightcode-claude:claude-sonnet-5',
  'apiyi:apiyi-claude:claude-opus-5',
  'apiyi:apiyi-claude:claude-sonnet-5',
  'apiyi:apiyi-claude:claude-fable-5',
]

/**
 * Efforts verified against the Grok channels. xAI's own docs additionally list
 * `xhigh` for 4.6, but every level here has been exercised through these
 * gateways and that one has not — and an effort the proxy rejects is a failed
 * turn, not a degraded one. Promote it once a live call confirms it.
 */
const GROK_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'high',
  supportedEfforts: ['low', 'medium', 'high'],
}

/**
 * DeepSeek V4 Responses API documents none/minimal/low/medium/high/xhigh/max
 * (https://api-docs.deepseek.com/guides/thinking_mode). Thinking is on by
 * default at `high`. The actual mapped effort is:
 *   low → low; medium/high/xhigh → high; max → max; none disables thinking.
 *
 * We only expose the three that are not aliases of each other. Offering
 * medium or xhigh would let the user pick a higher label and get `high`
 * with no error — a silent no-op, worse than omitting the row. `none` is
 * not in our picker enum. Promote the aliases only if a live call needs
 * them as distinct UX (it will not change what the model does).
 */
const DEEPSEEK_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'high',
  supportedEfforts: ['low', 'high', 'max'],
}

/**
 * 2026-12-15 & 2026-12-18 对 OriginTensor `/v1/responses` 逐档实测结果：
 * - `DeepSeek-V4.1-Flash-1214-Uncensored` / `DeepSeek-V4.1-Flash-1214-Dealigned` /
 *   `deepseek-v4.1-flash-1214-cyber` / `deepseek-v4.1-flash-1214`：
 *   `low / medium / high / xhigh / max` 五档全部返回 HTTP 200。
 * - `deepseek-v4.1-flash-1214-abliterated`（FP8 五档 `none/low/high/xhigh/max`）：
 *   `low / high / xhigh / max` 返回 HTTP 200，**`medium` 返回 HTTP 400**，故显式剔除 `medium`。
 */
const DEEPSEEK_1214_FULL_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'high',
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
}

const DEEPSEEK_1214_ABLITERATED_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'high',
  supportedEfforts: ['low', 'high', 'xhigh', 'max'],
}

/**
 * HY 4.1 Flash Abliterated:OriginTensor 模型页标的档位是 none / low / medium / high,
 * `max` 置灰;`none` 不在选择器枚举里。2026-12-31 测试服实测六档请求都回 200,但思考
 * token 不随档位递增(xhigh / max 没有看出差别),所以按模型页只给三档。
 */
const HY_41_ABLITERATED_REASONING: ProviderReasoningPolicy = {
  defaultEffort: 'medium',
  supportedEfforts: ['low', 'medium', 'high'],
}

const PROVIDER_REASONING_POLICIES: ReadonlyMap<string, ProviderReasoningPolicy> = new Map([
  ['apiyi:apiyi-uncensored-miau:hy-4.1-flash-abliterated', HY_41_ABLITERATED_REASONING],
  ['rightcode:rightcode-uncensored-miau:hy-4.1-flash-abliterated', HY_41_ABLITERATED_REASONING],
  ['apiyi:apiyi-baidu-vod-miau:gpt-6.3-astra', { defaultEffort: ASTRA_DEFAULT_EFFORT, supportedEfforts: MIAU_ASTRA_REASONING_EFFORTS }],
  ['rightcode:rightcode-baidu-vod-miau:gpt-6.3-astra', { defaultEffort: ASTRA_DEFAULT_EFFORT, supportedEfforts: MIAU_ASTRA_REASONING_EFFORTS }],
  ['apiyi:apiyi-grok:grok-4.5', GROK_REASONING],
  ['rightcode:rightcode-grok:grok-4.5', GROK_REASONING],
  ['rightcode:rightcode-grok:grok-4.6', GROK_REASONING],
  // Grok 4.7 on Miau (key = gateway:channel:model, one entry per gateway).
  // 2026-11-06 probe against apiyi's `/v1/responses` (the upstream this model is
  // sold from): low / medium / high / xhigh / minimal all answer 200; `max` is
  // refused 400 "Invalid reasoning effort" and `none` 400 "does not support".
  // Only the three levels already exercised through our gateways are offered —
  // `xhigh` works upstream but has not been sent through Miau's channel, and an
  // effort the gateway rejects is a failed turn. Promote it after one live call.
  ['apiyi:apiyi-grok-miau:grok-4.7', GROK_REASONING],
  ['rightcode:rightcode-grok-miau:grok-4.7', GROK_REASONING],
  // DeepSeek 只剩 Miau 这一条通道。思考档位来自 DeepSeek V4 的官方文档,
  // 六个模型复用同一份策略 —— 火山方舟四个与 deepseek-flash「调用方法一致」。
  // 两个网关各注册一次 —— 键是 网关:通道:模型 三段。
  // flash / v4-pro 的 low / high / max 已对生产网关逐档实测(2026-10-19);
  // 火山方舟四个**还没实测**(网关目录里 supported_reasoning_levels 为空,
  // 即上游是否接受 reasoning.effort 未经验证)。方舟模型卡本身是
  // none / low / high / max,菜单只露出互不别名的 low / high / max。
  ['apiyi:apiyi-deepseek-miau:deepseek-flash', DEEPSEEK_REASONING],
  ['apiyi:apiyi-deepseek-miau:deepseek-v4-pro', DEEPSEEK_REASONING],
  ['apiyi:apiyi-deepseek-miau:deepseek-v4-1-flash-261214', DEEPSEEK_REASONING],
  ['apiyi:apiyi-deepseek-miau:deepseek-v4-1-flash-economy-261214', DEEPSEEK_REASONING],
  ['apiyi:apiyi-deepseek-miau:deepseek-v4-1-flash-261017', DEEPSEEK_REASONING],
  ['apiyi:apiyi-deepseek-miau:deepseek-v4-1-flash-economy-261017', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-flash', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-v4-pro', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-v4-1-flash-261214', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-v4-1-flash-economy-261214', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-v4-1-flash-261017', DEEPSEEK_REASONING],
  ['rightcode:rightcode-deepseek-miau:deepseek-v4-1-flash-economy-261017', DEEPSEEK_REASONING],
  // deepseek1214版（OriginTensor / Miau Uncensored 通道，2026-12-15 & 2026-12-18 逐档实测）
  ['apiyi:apiyi-uncensored-miau:DeepSeek-V4.1-Flash-1214-Uncensored', DEEPSEEK_1214_FULL_REASONING],
  ['apiyi:apiyi-uncensored-miau:DeepSeek-V4.1-Flash-1214-Dealigned', DEEPSEEK_1214_FULL_REASONING],
  ['apiyi:apiyi-uncensored-miau:deepseek-v4.1-flash-1214-abliterated', DEEPSEEK_1214_ABLITERATED_REASONING],
  ['apiyi:apiyi-uncensored-miau:deepseek-v4.1-flash-1214-cyber', DEEPSEEK_1214_FULL_REASONING],
  ['apiyi:apiyi-uncensored-miau:deepseek-v4.1-flash-1214', DEEPSEEK_1214_FULL_REASONING],
  ['rightcode:rightcode-uncensored-miau:DeepSeek-V4.1-Flash-1214-Uncensored', DEEPSEEK_1214_FULL_REASONING],
  ['rightcode:rightcode-uncensored-miau:DeepSeek-V4.1-Flash-1214-Dealigned', DEEPSEEK_1214_FULL_REASONING],
  ['rightcode:rightcode-uncensored-miau:deepseek-v4.1-flash-1214-abliterated', DEEPSEEK_1214_ABLITERATED_REASONING],
  ['rightcode:rightcode-uncensored-miau:deepseek-v4.1-flash-1214-cyber', DEEPSEEK_1214_FULL_REASONING],
  ['rightcode:rightcode-uncensored-miau:deepseek-v4.1-flash-1214', DEEPSEEK_1214_FULL_REASONING],
  ...ANTHROPIC_ADAPTIVE_CHANNEL_MODELS.map(
    (key) => [key, ANTHROPIC_ADAPTIVE_REASONING] as const,
  ),
])

/**
 * 从选择器撤下的模型 → 接替者。只给**内置网关**(API Yi / Right.Codes)用:
 * 自定义网关上同名 slug 可能是另一个真实存在的模型,不能替人换掉。
 *
 * 为什么要有这张表:主进程启动时按「已保存的 (网关, 模型)」解析通道,保存的 slug
 * 不在任何通道的白名单里就抛 `ModelUnavailableInGatewayError`,应用起不来。
 * 接替者必须仍在 `CANONICAL_MODEL_SETTINGS_ROWS` 里(测试守着)。
 *
 * - 0731 / 0813 → 同档的官方渠道模型(`deepseek-flash` / `deepseek-v4-pro`)。
 * - Right.Codes 直连的 `deepseek-v4-flash` → `deepseek-flash`。**注意计费来源变了**:
 *   前者用自填的 Right.Codes Key,后者走 Miau token(平台余额)。选择器里显示的就是
 *   换后的模型,用户看得见;但这是行为变化,发布说明要写。
 */
const RETIRED_MODEL_SUCCESSORS: ReadonlyMap<string, string> = new Map([
  ['deepseek-v4-flash-0731', 'deepseek-flash'],
  ['deepseek-v4-pro-0813', 'deepseek-v4-pro'],
  ['deepseek-v4-flash', 'deepseek-flash'],
])

/** 撤下模型的接替者;没撤下或不认识的返回 `undefined`(调用方保持原样)。 */
export function successorForRetiredModel(modelId: string): string | undefined {
  return RETIRED_MODEL_SUCCESSORS.get(modelId)
}

/**
 * 这个模型是否被策展成「选择器里不列出」(`pickerHidden`)。
 * 只影响列表可见性;路由 / 可用性 / 能力不受影响,不认识的 slug 返回 false。
 */
export function isPickerHiddenModel(modelId: string): boolean {
  return CANONICAL_MODEL_SETTINGS_ROWS.some(
    (row) => row.id === modelId && row.pickerHidden === true,
  )
}

const LEGACY_SELECTIONS: ReadonlyMap<
  string,
  Omit<LegacyModelSelection, 'migrated'>
> = new Map([
  ['gpt-5.4-low', { model: 'gpt-5.4', reasoningEffort: 'low' }],
  ['gpt-5.4-medium', { model: 'gpt-5.4', reasoningEffort: 'medium' }],
  ['gpt-5.4-high', { model: 'gpt-5.4', reasoningEffort: 'high' }],
  ['gpt-5.4-xhigh', { model: 'gpt-5.4', reasoningEffort: 'xhigh' }],
  ['gpt-5.5-xhigh', { model: 'gpt-5.5', reasoningEffort: 'xhigh' }],
])

export function isModelReasoningEffort(value: unknown): value is ModelReasoningEffort {
  return (
    value === 'auto'
    || (typeof value === 'string' && MODEL_REASONING_EFFORT_SET.has(value))
  )
}

export function isConcreteModelReasoningEffort(
  value: unknown,
): value is ConcreteModelReasoningEffort {
  return isModelReasoningEffort(value) && value !== 'auto'
}

function providerModelKey(
  gatewayId: string,
  channelId: string,
  model: string,
): string {
  return `${gatewayId}:${channelId}:${model}`
}

function contextPolicy(
  model: string,
  route?: { gatewayId: string; channelId: string },
): ModelContextPolicy | undefined {
  if (route) {
    const routed = PROVIDER_CONTEXT_POLICIES.get(
      providerModelKey(route.gatewayId, route.channelId, model),
    )
    if (routed) return routed
  }
  return VERIFIED_CONTEXT_POLICIES.get(model)
}

function contextRoute(
  gatewayId?: string,
  channelId?: string,
): { gatewayId: string; channelId: string } | undefined {
  if (gatewayId === undefined && channelId === undefined) return undefined
  if (gatewayId === undefined || channelId === undefined) {
    throw new TypeError('Gateway and channel ids must be provided together')
  }
  return { gatewayId, channelId }
}

function reasoningPolicy(
  model: string,
  gatewayId: string,
  channelId: string,
): ProviderReasoningPolicy | undefined {
  if (isClaude56(model) && isMiauBaiduVodChannel(channelId)) {
    return { defaultEffort: CLAUDE_56_DEFAULT_EFFORT, supportedEfforts: CLAUDE_56_EFFORTS }
  }
  return PROVIDER_REASONING_POLICIES.get(
    providerModelKey(gatewayId, channelId, model),
  )
}

/** Returns the verified default for a model, optionally scoped to one route. */
export function defaultContextWindowForModel(model: string): number
export function defaultContextWindowForModel(
  model: string,
  gatewayId: string,
  channelId: string,
): number
export function defaultContextWindowForModel(
  model: string,
  gatewayId?: string,
  channelId?: string,
): number {
  return contextPolicy(model, contextRoute(gatewayId, channelId))?.defaultWindow
    ?? UNKNOWN_MODEL_CONTEXT_WINDOW
}

/** Lists verified context choices for a model or an exact gateway route. */
export function modelContextOptions(modelId: string): ModelContextOption[]
export function modelContextOptions(
  modelId: string,
  gatewayId: string,
  channelId: string,
): ModelContextOption[]
export function modelContextOptions(
  modelId: string,
  gatewayId?: string,
  channelId?: string,
): ModelContextOption[] {
  const policy = contextPolicy(modelId, contextRoute(gatewayId, channelId))
  const defaultContextWindow = policy?.defaultWindow ?? UNKNOWN_MODEL_CONTEXT_WINDOW
  const defaultOption: ModelContextOption = {
    value: defaultContextWindow,
    experimental: false,
    ...(!policy ? { conservative: true } : {}),
  }
  const verified = (policy?.verifiedWindows ?? [])
    .filter((value) => value !== defaultContextWindow && value !== EXPERIMENTAL_CONTEXT_WINDOW)
    .map((value): ModelContextOption => ({ value, experimental: false }))
  if (
    defaultContextWindow === EXPERIMENTAL_CONTEXT_WINDOW
    || policy?.allowExperimental1M === false
  ) {
    return [defaultOption, ...verified]
  }

  return [
    defaultOption,
    ...verified,
    { value: EXPERIMENTAL_CONTEXT_WINDOW, experimental: true },
  ]
}

/** Returns the verified reasoning efforts for an exact Gateway + Channel route. */
export function supportedReasoningEfforts(
  modelId: string,
  gatewayId: string,
  channelId: string,
): ConcreteModelReasoningEffort[] {
  const verified = reasoningPolicy(modelId, gatewayId, channelId)
  return verified ? [...verified.supportedEfforts] : []
}

/** Checks a context window against model-only or exact-route policy. */
export function isModelContextWindowSupported(
  model: string,
  contextWindow: number,
): boolean
export function isModelContextWindowSupported(
  model: string,
  contextWindow: number,
  gatewayId: string,
  channelId: string,
): boolean
export function isModelContextWindowSupported(
  model: string,
  contextWindow: number,
  gatewayId?: string,
  channelId?: string,
): boolean {
  const route = contextRoute(gatewayId, channelId)
  if (
    (route
      ? modelContextOptions(model, route.gatewayId, route.channelId)
      : modelContextOptions(model)
    ).some(
      (option) => option.value === contextWindow,
    )
  ) return true
  if (route) return false
  for (const [key, policy] of PROVIDER_CONTEXT_POLICIES) {
    if (
      key.endsWith(`:${model}`)
      && policy.defaultWindow === contextWindow
    ) return true
  }
  return false
}

export function mergeModelSettingsCapabilities(input: {
  model: string
  gatewayId: string
  channelId: string
  defaultReasoningEffort?: string
  supportedReasoningEfforts?: readonly string[]
}): ModelSettingsCapabilities {
  const verifiedReasoning = reasoningPolicy(
    input.model,
    input.gatewayId,
    input.channelId,
  )
  // Codex 内置目录描述的是原厂模型，并非这条 Miau 路由的档位和默认值。
  const useRoutePolicy = isMiauAstra(input.model, input.channelId)
    || (isClaude56(input.model) && isMiauBaiduVodChannel(input.channelId))
  const supported = new Set(
    !useRoutePolicy && (input.supportedReasoningEfforts?.length ?? 0) > 0
      ? input.supportedReasoningEfforts
      : verifiedReasoning?.supportedEfforts ?? [],
  )
  const supportedReasoningEffortsList = MODEL_REASONING_EFFORTS.filter((effort) => {
    if (!supported.has(effort)) return false
    const rightcodeGpt55Family =
      input.model === 'gpt-5.5' || input.model === 'gpt-5.5-openai-compact'
    return !(
      input.gatewayId === 'rightcode'
      && input.channelId === 'rightcode-standard'
      && rightcodeGpt55Family
      && effort === 'max'
    )
  })

  return {
    model: input.model,
    provider: input.gatewayId,
    defaultContextWindow: defaultContextWindowForModel(
      input.model,
      input.gatewayId,
      input.channelId,
    ),
    contextOptions: modelContextOptions(
      input.model,
      input.gatewayId,
      input.channelId,
    ),
    defaultReasoningEffort:
      (useRoutePolicy ? undefined : input.defaultReasoningEffort)
      ?? verifiedReasoning?.defaultEffort,
    supportedReasoningEfforts: supportedReasoningEffortsList,
  }
}

/**
 * Migrates only values read from legacy model-picker persistence.
 * Storage version/source boundaries must decide whether a value is legacy.
 */
export function migrateLegacyModelSelection(id: string): LegacyModelSelection {
  const legacy = LEGACY_SELECTIONS.get(id)
  return legacy
    ? { ...legacy, migrated: true }
    : { model: id, reasoningEffort: 'auto', migrated: false }
}

export function modelAutoCompactTokenLimit(contextWindow: number, model?: string): number {
  if (isClaude56(model) && contextWindow === CLAUDE_56_WINDOW) return CLAUDE_56_COMPACT
  return Math.floor(contextWindow * 0.9)
}

/**
 * Context windows Codex resolves on its own, without a launch-time
 * `model_context_window` override (verified against openai/codex rust-v0.159.2
 * codex-rs/models-manager). For these models Codex already knows the window
 * AND derives its own auto-compaction budget, so an override is redundant —
 * and harmful, because the `-c` override applies globally to every model in
 * the process and forces a full restart whenever it changes.
 *
 * Two sources: the bundled models.json, and `model_info_from_slug`'s fallback
 * (272K window, 272K max) for slugs the catalog no longer ships. gpt-5.4,
 * gpt-5.4-mini and gpt-5.2 left the catalog in 0.158 but still resolve to
 * 272K through that fallback, so they stay unpinned.
 */
const CODEX_NATIVE_CONTEXT_WINDOWS: ReadonlyMap<string, number> = new Map([
  ['gpt-6.1-sol', 272_000],
  ['gpt-6.1-terra', 500_000],
  ['gpt-6-sol', 272_000],
  ['gpt-6-luna', 272_000],
  ['gpt-6-astra', 272_000],
  ['gpt-6.3-astra', 272_000],
  ['gpt-5.6-sol', 272_000],
  ['gpt-5.6-terra', 272_000],
  ['gpt-5.6-luna', 272_000],
  ['gpt-5.5', 272_000],
  ['gpt-5.4', 272_000],
  ['gpt-5.4-mini', 272_000],
  ['gpt-5.2', 272_000],
])

/**
 * Decides whether a selected context window needs a launch-time pin.
 *
 * Returns `null` (unpinned) when the selection matches the model's
 * Codex-native window: the process then launches WITHOUT
 * `model_context_window` / `model_auto_compact_token_limit` overrides and
 * Codex resolves both from its own metadata. Switching between two unpinned
 * models (e.g. gpt-5.5 272K ↔ gpt-5.6-sol 372K) therefore never restarts.
 *
 * Models absent from Codex's catalog (Grok, custom gateways) always pin,
 * because Codex would otherwise fall back to 272K metadata.
 */
export function resolveModelContextPin(
  model: string,
  contextWindow: number,
): CodexModelContextConfig | null {
  const native = CODEX_NATIVE_CONTEXT_WINDOWS.get(model)
  if (native !== undefined && native === contextWindow) return null
  return {
    modelContextWindow: contextWindow,
    modelAutoCompactTokenLimit: modelAutoCompactTokenLimit(contextWindow, model),
  }
}

/** Structural equality for pins where `null` means "unpinned". */
export function modelContextPinsEqual(
  a: CodexModelContextConfig | null,
  b: CodexModelContextConfig | null,
): boolean {
  if (a === null || b === null) return a === b
  return (
    a.modelContextWindow === b.modelContextWindow
    && a.modelAutoCompactTokenLimit === b.modelAutoCompactTokenLimit
  )
}

const MODEL_CONTEXT_CONFIG_KEYS = [
  'modelContextWindow',
  'modelAutoCompactTokenLimit',
] as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactOwnKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const ownKeys = Reflect.ownKeys(value)
  return (
    ownKeys.length === expectedKeys.length
    && ownKeys.every(
      (key) => typeof key === 'string' && expectedKeys.includes(key),
    )
    && expectedKeys.every((key) => Object.hasOwn(value, key))
  )
}

export function isCodexModelContextConfig(
  value: unknown,
): value is CodexModelContextConfig {
  if (!isPlainRecord(value)) return false
  if (!hasExactOwnKeys(value, MODEL_CONTEXT_CONFIG_KEYS)) return false

  const contextWindow = value.modelContextWindow
  const compactLimit = value.modelAutoCompactTokenLimit
  return (
    typeof contextWindow === 'number'
    && Number.isSafeInteger(contextWindow)
    && contextWindow > 0
    && typeof compactLimit === 'number'
    && Number.isSafeInteger(compactLimit)
    && compactLimit > 0
    && (compactLimit === modelAutoCompactTokenLimit(contextWindow)
      || (contextWindow === CLAUDE_56_WINDOW && compactLimit === CLAUDE_56_COMPACT))
  )
}

export function assertCodexModelContextConfig(
  value: unknown,
): asserts value is CodexModelContextConfig {
  if (!isCodexModelContextConfig(value)) {
    throw new TypeError('Invalid Codex model context config')
  }
}
