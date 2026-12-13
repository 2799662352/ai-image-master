/**
 * 出站淘汰旧的工具结果图片。
 *
 * **背景。** Codex 把工具产出的图(`view_image`、MCP 截图、出图结果…)以内联 base64
 * `input_image` 放进 `function_call_output`,之后每一轮都整段重放。官方只在两处处理:
 * 入口缩图,以及模型不支持图片时整体换占位文字;没有「按年龄淘汰旧图」。而 Codex 的
 * token 估算对每张图是固定值(约 1.8k token),与真实字节数无关——图一多,请求体涨到
 * 几十 MB 而估算纹丝不动,**依赖 token 的自动压缩永远等不到触发**,最终网关回
 * 413 / `Bad Request`,整条对话废掉。
 *
 * **这里的做法是社区做法,不是 Codex 官方机制**(Codex 官方没有对应项,查过 main 分支
 * `context_manager/{normalize,history}.rs` 与 PR 搜索)。只作用于经过兼容桥发往第三方
 * 网关(千问 / DeepSeek / xAI / Claude)的那一份请求,**不改 Codex 自己保存的历史**。
 *
 * **规则**
 * - 只动工具结果(`function_call_output` / `custom_tool_call_output`)里的内联
 *   `data:` 图。用户贴的图、远程 URL 图、文字结果一概不碰(用户贴的 `data:` 图计入
 *   字节预算,但自身绝不改写)。
 * - **高水位线 + 字节双阈值 + 整批淘汰**(平时不删):
 *   - 只要工具图数量 ≤ `maxKeep`(默认 20 张)且请求内联图总字符/字节 ≤ `maxBytes`
 *     (默认 50 MiB),**一张都不删**,请求体逐字节不变;
 *   - 任一阈值超出后,按 `pruneBlock`(默认 8 张)整批淘汰最老的一批,减少前缀边界移动
 *     频率以复用提示词缓存;
 *   - 常规淘汰最低保底留 `minKeep`(默认 3 张),除非仅靠这几张本身就已超出字节上限
 *     (极端大图场景下可继续淘汰至最新 1 张以防 413;无论如何最新 1 张永远保留)。
 * - **整段压缩收紧**:检测到 Codex 本地压缩请求(`CONTEXT CHECKPOINT COMPACTION`)时,
 *   仅对该次压缩请求将保留窗口收紧到 `compactKeep`(默认 3 张),给摘要腾出最大上下文。
 * - 被淘汰的图原位换成一段 `input_text` 占位,同条里的其它内容、`call_id` 都不变。
 *   占位带上这张图的**来源**(取配对 `function_call` 参数里的 `path` / `url` 等),并明确
 *   提示优先复用已有笔记、避免循环重开旧图把新图挤出窗口。
 * - 常规轮次中,淘汰集合随历史增长单调不减且永远是最老的一批(见测试),同一段历史重放
 *   多少次结果都一样。
 */

type JsonObject = Record<string, unknown>

/** 平时窗口内最多保留的工具图数量(高水位线)。 */
export const STALE_TOOL_IMAGE_MAX_KEEP = 20
/** 请求内联 data: 图总字节预算上限(50 MiB,低于常见 64 MB 网关请求体上限)。 */
export const STALE_TOOL_IMAGE_MAX_BYTES = 50 * 1024 * 1024
/** 触发淘汰时每次按整块淘汰的张数,保持前缀稳定以复用提示词缓存。 */
export const STALE_TOOL_IMAGE_PRUNE_BLOCK = 8
/** 常规批量淘汰时最低保底保留的工具图张数(除非仅这几张本身就超过字节上限)。 */
export const STALE_TOOL_IMAGE_MIN_KEEP = 3
/** 真正触发 Codex 本地整段压缩时,该次压缩请求收紧保留的工具图张数。 */
export const STALE_TOOL_IMAGE_COMPACT_KEEP = 3
/** Codex 本地压缩请求末尾用户消息的固定前缀(与内置 codex.exe 二进制核对一致)。 */
export const CODEX_COMPACTION_PROMPT_PREFIX =
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.'
/** 占位文字的固定开头;测试和日志按它识别「这是被淘汰的图」。 */
export const STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX =
  '[older tool image omitted from this request to keep it small'
/** 找不到来源时的占位。 */
export const STALE_TOOL_IMAGE_PLACEHOLDER =
  `${STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX}; re-opening old images may push current images out of the window—for multi-image tasks, record key details in text/notes or combine into a contact-sheet grid first]`
/** 来源(路径 / 地址)写进占位时的最大长度。 */
export const STALE_TOOL_IMAGE_SOURCE_MAX_CHARS = 300
/**
 * 配对的工具调用参数里,哪些键指向「这张图从哪来」。按顺序取第一个非空字符串。
 * `view_image` 用 `path`;其它读图 / 取图类工具常见的是文件路径或地址。
 */
const SOURCE_ARGUMENT_KEYS = ['path', 'file_path', 'filepath', 'image_path', 'url', 'image_url', 'src']

export interface StaleToolImageOptions {
  maxKeep?: number
  maxBytes?: number
  pruneBlock?: number
  minKeep?: number
  compactKeep?: number
}

export interface StaleToolImageResult {
  /** 这次被换成占位的图数量。 */
  evicted: number
  /** 这次之后还留着的工具图数量。 */
  retained: number
  /** 被丢掉的 data URL 字符数。 */
  freedBytes: number
}

const TOOL_OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output'])

interface ImageSlot {
  parts: unknown[]
  index: number
  bytes: number
  callId: string | undefined
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInt(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 1 ? Math.floor(value as number) : fallback
}

function resolveMaxBytes(value: number | undefined): number {
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  return positiveInt(value, STALE_TOOL_IMAGE_MAX_BYTES)
}

function isInlineImagePart(value: unknown): value is JsonObject & { image_url: string } {
  return (
    isJsonObject(value)
    && value.type === 'input_image'
    && typeof value.image_url === 'string'
    && value.image_url.startsWith('data:')
  )
}

/**
 * 按出现顺序(= 时间顺序)收集工具结果里的内联图,同时统计非工具项(如用户上传图)
 * 占用的内联字节数(这些图自身绝不改写,只计入总字节预算)。
 */
function collectImageBudget(input: unknown[]): { slots: ImageSlot[]; reservedBytes: number; toolBytes: number } {
  const slots: ImageSlot[] = []
  let reservedBytes = 0
  let toolBytes = 0

  for (const item of input) {
    if (!isJsonObject(item)) continue
    if (typeof item.type === 'string' && TOOL_OUTPUT_TYPES.has(item.type)) {
      const parts = item.output
      if (!Array.isArray(parts)) continue
      const callId = typeof item.call_id === 'string' ? item.call_id : undefined
      parts.forEach((part, index) => {
        if (!isInlineImagePart(part)) return
        const bytes = part.image_url.length
        slots.push({ parts, index, bytes, callId })
        toolBytes += bytes
      })
      continue
    }
    if (isInlineImagePart(item)) {
      reservedBytes += item.image_url.length
      continue
    }
    if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (isInlineImagePart(part)) reservedBytes += part.image_url.length
      }
    }
  }

  return { slots, reservedBytes, toolBytes }
}

/** 判断这次请求是否为 Codex 发起的本地整段压缩请求。 */
export function isCompactionRequest(input: unknown[]): boolean {
  if (input.length === 0) return false
  const last = input[input.length - 1]
  if (!isJsonObject(last) || last.role !== 'user') return false
  if (last.type !== undefined && last.type !== 'message') return false

  const content = last.content
  if (typeof content === 'string') {
    return content.trimStart().startsWith(CODEX_COMPACTION_PROMPT_PREFIX)
  }
  if (!Array.isArray(content)) return false
  return content.some(
    (part) =>
      isJsonObject(part)
      && (part.type === 'input_text' || part.type === 'text')
      && typeof part.text === 'string'
      && part.text.trimStart().startsWith(CODEX_COMPACTION_PROMPT_PREFIX),
  )
}

/** call_id → 该次调用的参数原文。只存字符串,真要用时才解析。 */
function collectCallArguments(input: unknown[]): Map<string, string> {
  const byCallId = new Map<string, string>()
  for (const item of input) {
    if (!isJsonObject(item) || item.type !== 'function_call') continue
    if (typeof item.call_id === 'string' && typeof item.arguments === 'string') {
      byCallId.set(item.call_id, item.arguments)
    }
  }
  return byCallId
}

/**
 * 这张图是从哪来的:取配对调用参数里的路径 / 地址。
 *
 * 这些文字本来就在历史里(同一条调用的参数),写进占位只是让模型不用翻。
 * 取不到就返回 undefined,占位退回通用文字。折叠空白并截断,避免超长或带换行撑大请求。
 */
function sourceOf(callArguments: string | undefined): string | undefined {
  if (!callArguments) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(callArguments)
  } catch {
    return undefined
  }
  if (!isJsonObject(parsed)) return undefined
  for (const key of SOURCE_ARGUMENT_KEYS) {
    const value = parsed[key]
    if (typeof value !== 'string') continue
    // 控制字符(含换行)统一折成空格再 trim:一条来源只占一行,也不让参数里的换行拆开占位。
    // eslint-disable-next-line no-control-regex
    const flat = value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()
    if (!flat) continue
    return flat.length > STALE_TOOL_IMAGE_SOURCE_MAX_CHARS
      ? `${flat.slice(0, STALE_TOOL_IMAGE_SOURCE_MAX_CHARS)}…`
      : flat
  }
  return undefined
}

function placeholderText(source: string | undefined): string {
  if (!source) return STALE_TOOL_IMAGE_PLACEHOLDER
  return `${STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX}; source: ${source}. Re-opening old images may push current images out of the window—for multi-image tasks, record key details in text/notes or combine into a contact-sheet grid first]`
}

/**
 * 就地改写 `body.input`。调用方传进来的必须是自己拥有的副本
 * (`flattenNamespaceTools` 已经深拷贝过)。
 */
export function evictStaleToolImages(
  body: JsonObject,
  options: StaleToolImageOptions = {},
): StaleToolImageResult {
  const none: StaleToolImageResult = { evicted: 0, retained: 0, freedBytes: 0 }
  if (!Array.isArray(body.input)) return none

  const { slots, reservedBytes, toolBytes } = collectImageBudget(body.input)
  const total = slots.length
  if (total === 0) return none

  const baseMaxKeep = positiveInt(options.maxKeep, STALE_TOOL_IMAGE_MAX_KEEP)
  const maxBytes = resolveMaxBytes(options.maxBytes)
  const basePruneBlock = positiveInt(options.pruneBlock, STALE_TOOL_IMAGE_PRUNE_BLOCK)
  const baseMinKeep = positiveInt(options.minKeep, STALE_TOOL_IMAGE_MIN_KEEP)
  const compactKeep = positiveInt(options.compactKeep, STALE_TOOL_IMAGE_COMPACT_KEEP)

  const compacting = isCompactionRequest(body.input)
  const maxKeep = compacting ? Math.min(baseMaxKeep, compactKeep) : baseMaxKeep
  const pruneBlock = compacting ? 1 : basePruneBlock
  const floor = Math.min(Math.min(baseMinKeep, maxKeep), total)

  // 快速路径:数量和字节都在预算内,整包原样透传、零改写。
  if (total <= maxKeep && reservedBytes + toolBytes <= maxBytes) {
    return { evicted: 0, retained: total, freedBytes: 0 }
  }

  // 1) 数量压力:超出 maxKeep 时按 pruneBlock 整批淘汰,最低保底留 floor 张。
  const maxEvictKeepingFloor = Math.max(0, total - floor)
  const countOverflow = total - maxKeep
  const countEvict = countOverflow > 0
    ? Math.min(Math.ceil(countOverflow / pruneBlock) * pruneBlock, maxEvictKeepingFloor)
    : 0

  // 2) 字节压力:寻找最小淘汰数 k 使剩余内联图字节 <= maxBytes。
  //    - 若保留 floor 张就能放进 maxBytes(k <= total - floor),把 k 向上对齐到 pruneBlock
  //      的倍数并封顶在 total - floor(兼顾整批缓存稳定性与最低保底留 floor 张);
  //    - 若连最新 floor 张本身都超过 maxBytes(极端大图防 413),允许突破 floor 至多留 1 张。
  let byteEvict = 0
  if (reservedBytes + toolBytes > maxBytes) {
    let remainingBytes = reservedBytes + toolBytes
    let minNeededEvict = 0
    while (minNeededEvict < total && remainingBytes > maxBytes) {
      remainingBytes -= slots[minNeededEvict].bytes
      minNeededEvict += 1
    }
    if (minNeededEvict <= maxEvictKeepingFloor) {
      byteEvict = Math.min(
        Math.ceil(minNeededEvict / pruneBlock) * pruneBlock,
        maxEvictKeepingFloor,
      )
    } else {
      byteEvict = Math.min(minNeededEvict, total - 1)
    }
  }

  const evictCount = Math.min(Math.max(countEvict, byteEvict), total - 1)
  if (evictCount <= 0) {
    return { evicted: 0, retained: total, freedBytes: 0 }
  }

  const callArguments = collectCallArguments(body.input)
  let freedBytes = 0
  for (let i = 0; i < evictCount; i += 1) {
    const slot = slots[i]
    const source = sourceOf(slot.callId ? callArguments.get(slot.callId) : undefined)
    slot.parts[slot.index] = { type: 'input_text', text: placeholderText(source) }
    freedBytes += slot.bytes
  }
  return { evicted: evictCount, retained: total - evictCount, freedBytes }
}
