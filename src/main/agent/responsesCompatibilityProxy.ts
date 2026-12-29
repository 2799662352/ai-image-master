import { createResponsesFetch } from '@codeproxy/core'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import type { AgentModelFamily } from '../../types/agent'
import {
  createAnthropicUsageSink,
  observeAnthropicUsage,
  repairResponsesUsage,
} from './anthropicUsageRepair'
import type { CodexProviderConfig } from './codexLaunch'
import { notePlatformSpend } from '../services/auth/platformSpend'
import {
  ASTRA_MODEL_ID,
  CLAUDE_56_DEFAULT_EFFORT,
  CLAUDE_56_OUTPUT,
  isClaude56,
  isMiauBaiduVodChannel,
  supportsRemoteImageUrl,
} from '../../shared/modelSettings'
import { inferModelFamily } from './gatewayModelRouting'
import { rewriteOmniMediaInput } from './omniMediaInput'
import { evictStaleToolImages, STALE_TOOL_IMAGE_MAX_BYTES, type StaleToolImageOptions } from './staleToolImages'
import type { InlineImageOffloadResult } from './inlineImageOffload'
import {
  hasInjectedXaiServerTools,
  injectXaiServerTools,
  stripInjectedXaiServerTools,
  type XaiServerToolsSettings,
} from './xaiServerTools'

type JsonObject = Record<string, unknown>

export interface NamespaceToolBinding {
  flatName: string
  namespace: string
  name: string
}

export interface FlattenedResponsesRequest<T extends JsonObject> {
  body: T
  bindings: NamespaceToolBinding[]
}

export interface ResponsesCompatibilityProxy {
  baseUrl: string
  /** Effective idle keep-alive window applied to the loopback server. */
  keepAliveTimeoutMs: number
  /** Effective headers timeout applied to the loopback server. */
  headersTimeoutMs: number
  close: () => Promise<void>
}

/**
 * codex-rs (reqwest/hyper) keeps pooled connections idle for ~90s. Node's
 * http.Server default keepAliveTimeout is 5s, so the proxy would close the
 * idle socket first and the client's next turn on the reused connection dies
 * with ECONNRESET. Keep the server side open well past the client pool window
 * so the client always closes first; headersTimeout must stay strictly above
 * keepAliveTimeout so a request racing the idle close isn't cut off while its
 * headers are in flight (and both stay below Node's 300s requestTimeout).
 */
export const PROXY_KEEP_ALIVE_TIMEOUT_MS = 120_000
export const PROXY_HEADERS_TIMEOUT_MS = 125_000

/**
 * 桥接代理的可选行为。
 *
 * - `platformHeaders`:平台余额组头。**Anthropic 桥不接它** —— 那条路的上游是 Claude,
 *   不在 Miau 网关上,平台凭据发过去既没用也不该发。
 * - `xaiServerTools`:xAI(Grok)服务端工具的当前设置(`x_search` / `code_interpreter` /
 *   远程 MCP),**每条请求读一次**,所以设置面板里改了下一条消息就生效。只有 Responses 桥接它,
 *   且只改 xAI 族的请求,见 `xaiServerTools.ts`。缺省 / 返回 `null` = 逐字节的旧行为。
 * - `offloadInlineImages`:出网前把支持远程 URL 模型的大体积内联 base64 图片无损转存到
 *   所选存储桶（内容寻址去重、fail-open 失败保留原 base64）。只有 Responses 桥接它。
 */
export interface CompatibilityProxyOptions {
  platformHeaders?: (target: URL) => Record<string, string> | null
  isFastAstraTurn?: (threadId: string, turnId?: string) => boolean
  xaiServerTools?: () => XaiServerToolsSettings | null
  offloadInlineImages?: (body: JsonObject, signal: AbortSignal) =>
    Promise<InlineImageOffloadResult | void> | InlineImageOffloadResult | void
}

/**
 * 上游认不得注入的 xAI 服务端工具时(400 / 422),剥掉注入内容重发一次;重发成功后,
 * 在这个窗口内对同一份设置不再注入,免得每一轮都白白多一次失败往返。
 * 15 分钟:够覆盖一个工作段,又不至于网关修好后要重启应用才能恢复。
 */
export const XAI_SERVER_TOOLS_REJECT_TTL_MS = 15 * 60 * 1000

type InlineBody = () => string | undefined
type BridgeFetch = (target: URL, init: RequestInit, inlineBody?: InlineBody) => Promise<Response>

// Only inspect explicit input rejections, never a success stream. The original
// response must remain readable for unrelated failures and oversized requests.
async function isImageDownloadRejection(response: Response): Promise<boolean> {
  if (response.headers.get('content-type')?.includes('text/event-stream')) return false
  if (Number(response.headers.get('content-length')) > 64 * 1024) return false
  try {
    const payload: unknown = await response.clone().json()
    if (!isJsonObject(payload) || !isJsonObject(payload.error)) return false
    const { type, code, param, message } = payload.error
    if (type !== 'invalid_request_error' || code !== 'invalid_value' || param !== 'url'
      || typeof message !== 'string') return false

    // The nested 403 is from the file host. The Responses request itself
    // must still be a 400/422 validation error, never an HTTP 403.
    const reason = message.trim()
    return /^Unable to download content from the provided URL before the timeout\b/i.test(reason)
      || /^Failed to download file\b/i.test(reason)
      || /^Error while downloading file\.\s+Upstream status code:\s*403\.?$/i.test(reason)
  } catch {
    return false
  }
}

/** A rejected request gets at most one retry. Image errors do not invalidate xAI tools. */
function createResponsesFallbackFetch(
  baseFetch: typeof fetch,
  currentSettings: CompatibilityProxyOptions['xaiServerTools'],
  rejection: { signature: string | null; until: number },
): BridgeFetch {
  return async (input, init, inlineBody) => {
    const response = await baseFetch(input, init)
    if (response.status !== 400 && response.status !== 422) return response
    if (typeof init.body !== 'string' || init.signal?.aborted) return response

    if (inlineBody && await isImageDownloadRejection(response)) {
      if (init.signal?.aborted) return response
      const body = inlineBody()
      if (!body) return response
      await response.body?.cancel().catch(() => undefined)
      console.warn('[bridge] 上游无法下载转存的图片，改用本次请求的内嵌原图重试一次')
      return baseFetch(input, { ...init, body })
    }
    if (!currentSettings || init.signal?.aborted) return response

    let parsed: JsonObject
    try {
      const candidate: unknown = JSON.parse(init.body)
      if (!isJsonObject(candidate)) return response
      parsed = candidate
    } catch {
      return response
    }
    // 请求里没有我们注入的东西 = 这个 400 与我们无关,原样交还。
    if (!hasInjectedXaiServerTools(parsed)) return response

    const retried = await baseFetch(input, {
      ...init,
      body: JSON.stringify(stripInjectedXaiServerTools(parsed)),
    })
    // 第一次的响应体没人读了,及时放掉连接。
    await response.body?.cancel().catch(() => undefined)
    if (retried.ok) {
      rejection.signature = JSON.stringify(currentSettings())
      rejection.until = Date.now() + XAI_SERVER_TOOLS_REJECT_TTL_MS
      console.warn(
        `[bridge] 上游拒绝了注入的 xAI 服务端工具(HTTP ${response.status}),已剥掉后重发成功;${Math.round(XAI_SERVER_TOOLS_REJECT_TTL_MS / 60000)} 分钟内不再对这份设置注入`,
      )
    }
    return retried
  }
}

export interface ProviderCompatibilityProxyGroup {
  providers: CodexProviderConfig[]
  close: () => Promise<void>
}

/**
 * Never-regress guard for xAI-backed channels. Upstream codex serializes
 * replayed reasoning history with `content: null` and closed the report as
 * "provider's problem" (openai/codex#11834), so xAI's untagged ModelInput
 * enum 422s every second turn unless our bridge strips the nulls. Any channel
 * that can serve a grok-family model therefore MUST run through the bridge —
 * even when its preset (or a user-defined custom provider) forgot to declare
 * `compatibilityPolicy: 'responses-namespace-bridge'`.
 */
function providerServesFamily(
  provider: BridgeCandidateProvider,
  family: AgentModelFamily,
): boolean {
  const models = [provider.model, ...(provider.allowedModels ?? [])]
  return models.some(
    (model) => typeof model === 'string' && inferModelFamily(model) === family,
  )
}

/**
 * Channel shape the bridge decision understands. `allowedModels` comes from
 * `ProviderChannelPreset` (multi-model channels); plain custom providers only
 * carry `model`.
 */
export type BridgeCandidateProvider = CodexProviderConfig & {
  allowedModels?: readonly string[]
}

/** Which loopback adapter (if any) a provider channel must be launched behind. */
export type CompatibilityBridgeKind =
  | 'none'
  | 'responses-namespace'
  | 'anthropic-messages'

/**
 * Decides which loopback adapter a provider channel needs.
 *
 * Both never-regress guards below fire even when a preset (or a user-defined
 * custom provider) forgot to declare the matching `compatibilityPolicy`,
 * because in both cases an unbridged launch fails outright rather than
 * degrading: xAI 422s every second turn, and an Anthropic endpoint has no
 * `/responses` route at all.
 */
export function resolveCompatibilityBridge(
  provider: BridgeCandidateProvider | undefined,
): CompatibilityBridgeKind {
  if (!provider) return 'none'
  const policy = provider.compatibilityPolicy ?? 'none'
  switch (policy) {
    case 'miau-responses-bridge':
      // Miau also accepts Claude through Responses; retain platform billing.
      return 'responses-namespace'
    case 'anthropic-messages-bridge':
      return 'anthropic-messages'
    case 'responses-namespace-bridge':
      return providerServesFamily(provider, 'anthropic')
        ? 'anthropic-messages'
        : 'responses-namespace'
    case 'none':
      if (providerServesFamily(provider, 'anthropic')) return 'anthropic-messages'
      return providerServesFamily(provider, 'xai') ? 'responses-namespace' : 'none'
    default: {
      const exhaustive: never = policy
      throw new Error(`Unsupported compatibility policy: ${String(exhaustive)}`)
    }
  }
}

/** Returns whether a provider channel needs any loopback adapter. */
export function shouldStartResponsesCompatibilityProxy(
  provider: BridgeCandidateProvider | undefined,
): boolean {
  return resolveCompatibilityBridge(provider) !== 'none'
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJson(item)) as T
  }
  if (!isJsonObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, cloneJson(item)]),
  ) as T
}

function bindingKey(namespace: string, name: string): string {
  return `${namespace}\u0000${name}`
}

function rewriteRequestCalls(
  value: unknown,
  bindingByIdentity: Map<string, NamespaceToolBinding>,
  bindings: NamespaceToolBinding[],
): void {
  if (Array.isArray(value)) {
    for (const item of value) rewriteRequestCalls(item, bindingByIdentity, bindings)
    return
  }
  if (!isJsonObject(value)) return

  if (
    value.type === 'function_call'
    && typeof value.namespace === 'string'
    && typeof value.name === 'string'
  ) {
    const key = bindingKey(value.namespace, value.name)
    let binding = bindingByIdentity.get(key)
    if (!binding) {
      binding = {
        flatName: `${value.namespace}__${value.name}`,
        namespace: value.namespace,
        name: value.name,
      }
      bindingByIdentity.set(key, binding)
      bindings.push(binding)
    }
    value.name = binding.flatName
    delete value.namespace
  }
  for (const item of Object.values(value)) {
    rewriteRequestCalls(item, bindingByIdentity, bindings)
  }
}

/**
 * Removes null-valued fields from every replayed `input` item.
 *
 * Codex serializes reasoning history it plays back on later turns as
 * `"content": null` / `"encrypted_content": null`. xAI's Responses `input`
 * is a Rust untagged enum (`ModelInput`); an explicit `content: null` makes
 * the WHOLE request fail to deserialize with HTTP 422, while omitting the
 * field is accepted (verified live against rightapi.ai/grok — turn 1 passed,
 * every turn 2 failed). Omission and null are semantically identical for a
 * request payload, so stripping nulls is safe for every Responses server.
 */
function stripNullInputItemFields(body: JsonObject): void {
  if (!Array.isArray(body.input)) return
  for (const item of body.input) {
    if (!isJsonObject(item)) continue
    for (const [key, value] of Object.entries(item)) {
      if (value === null) delete item[key]
    }
  }
}

const ENCRYPTED_REPLAY_ITEM_TYPES = new Set(['reasoning', 'compaction'])

/**
 * True when a replayed `reasoning` item carries plaintext chain-of-thought.
 *
 * Codex puts raw reasoning in `content[]` as `reasoning_text` parts (older
 * builds serialized plain `text` parts, openai/codex #42249). OpenAI's own
 * reasoning items never have it: they are opaque `encrypted_content` only.
 */
function hasReplayableReasoningText(item: JsonObject): boolean {
  if (!Array.isArray(item.content)) return false
  return item.content.some(
    (part) =>
      isJsonObject(part)
      && (part.type === 'reasoning_text' || part.type === 'text')
      && typeof part.text === 'string'
      && part.text.length > 0,
  )
}

/**
 * Removes provider-bound `encrypted_content` from replayed reasoning/compaction
 * items, dropping an item only when nothing else in it is replayable.
 *
 * Cross-channel continuation (a GPT thread switched to grok) replays history
 * containing OpenAI-encrypted reasoning blobs; xAI cannot decrypt them and
 * fails the whole turn with "Could not decrypt the provided encrypted_content"
 * (openai/codex #17541). Upstream guidance (#25290) is to remove the WHOLE
 * item — blanking only the field turns the error into "Missing required
 * parameter: input[N].encrypted_content". Such items are blob-only
 * (`content: null`), so they are still dropped.
 *
 * What must NOT be dropped: a reasoning item that also carries plaintext
 * `content`. DeepSeek's Responses API is stateless and replays reasoning as
 * plaintext — "Plain-text `content` is merged into the adjacent assistant
 * message; `summary` and `encrypted_content` are not supported" — and in
 * thinking mode with tool calls a missing reasoning is a hard 400:
 * "The `reasoning_text` in the thinking mode must be passed back to the API".
 * DeepSeek stamps its own reasoning items with a 38-byte
 * `encrypted_content: "<response_id>-<n>"` handle that is meaningless to every
 * upstream, so "non-empty `encrypted_content` ⇒ foreign" does not hold there;
 * dropping the whole item threw away the plaintext DeepSeek actually needs
 * (Miau deepseek-flash, intermittent 400 on tool-call continuations). Keep
 * the item and strip only the unusable handle. `compaction` has no plaintext
 * form and is always dropped when encrypted.
 */
function dropForeignEncryptedReplayItems(body: JsonObject): void {
  if (!Array.isArray(body.input)) return
  const kept: unknown[] = []
  for (const item of body.input) {
    if (
      !isJsonObject(item)
      || typeof item.type !== 'string'
      || !ENCRYPTED_REPLAY_ITEM_TYPES.has(item.type)
      || typeof item.encrypted_content !== 'string'
      || item.encrypted_content.length === 0
    ) {
      kept.push(item)
      continue
    }
    if (item.type === 'reasoning' && hasReplayableReasoningText(item)) {
      delete item.encrypted_content
      kept.push(item)
    }
  }
  body.input = kept
}

/**
 * Converts Codex namespace wrappers into standard Responses function tools.
 */
export function flattenNamespaceTools<T extends JsonObject>(
  request: T,
): FlattenedResponsesRequest<T> {
  const body = cloneJson(request)
  const mutableBody: JsonObject = body
  dropForeignEncryptedReplayItems(mutableBody)
  stripNullInputItemFields(mutableBody)
  const bindings: NamespaceToolBinding[] = []
  const bindingByIdentity = new Map<string, NamespaceToolBinding>()
  if (Array.isArray(mutableBody.tools)) {
    const flattenedTools: unknown[] = []
    for (const tool of mutableBody.tools) {
      if (isJsonObject(tool) && tool.type === 'web_search') {
        const {
          external_web_access: _externalWebAccess,
          indexed_web_access: _indexedWebAccess,
          ...compatibleWebSearch
        } = tool
        flattenedTools.push(compatibleWebSearch)
        continue
      }
      if (
        !isJsonObject(tool)
        || tool.type !== 'namespace'
        || typeof tool.name !== 'string'
        || !Array.isArray(tool.tools)
      ) {
        flattenedTools.push(tool)
        continue
      }

      for (const nestedTool of tool.tools) {
        if (
          !isJsonObject(nestedTool)
          || nestedTool.type !== 'function'
          || typeof nestedTool.name !== 'string'
        ) {
          continue
        }
        const binding = {
          flatName: `${tool.name}__${nestedTool.name}`,
          namespace: tool.name,
          name: nestedTool.name,
        }
        bindings.push(binding)
        bindingByIdentity.set(bindingKey(binding.namespace, binding.name), binding)
        flattenedTools.push({
          ...nestedTool,
          name: binding.flatName,
        })
      }
    }
    mutableBody.tools = flattenedTools
  }

  rewriteRequestCalls(body, bindingByIdentity, bindings)
  return { body, bindings }
}

function rewriteResponseCalls(
  value: unknown,
  bindingByFlatName: ReadonlyMap<string, NamespaceToolBinding>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) rewriteResponseCalls(item, bindingByFlatName)
    return
  }
  if (!isJsonObject(value)) return

  if (value.type === 'function_call' && typeof value.name === 'string') {
    const binding = bindingByFlatName.get(value.name)
    if (binding) {
      value.namespace = binding.namespace
      value.name = binding.name
    }
  }
  for (const item of Object.values(value)) rewriteResponseCalls(item, bindingByFlatName)
}

/**
 * Restores Codex namespace identity on standard Responses function calls.
 */
export function restoreNamespaceToolCalls<T>(
  response: T,
  bindings: readonly NamespaceToolBinding[],
): T {
  const restored = cloneJson(response)
  const bindingByFlatName = new Map(
    bindings.map((binding) => [binding.flatName, binding]),
  )
  rewriteResponseCalls(restored, bindingByFlatName)
  return restored
}

function requestHeaders(headers: IncomingHttpHeaders): Headers {
  const forwarded = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    if (
      value === undefined
      || ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding']
        .includes(name.toLowerCase())
    ) {
      continue
    }
    forwarded.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  return forwarded
}

/**
 * 把桥接失败翻译成能定位的一句话。
 *
 * undici 的 `fetch` 对**一切**传输层失败都只给一句 `fetch failed` —— DNS 没解出来、
 * 端口拒绝、证书不过、代理挡了,全长一个样,真实原因埋在 `error.cause` 里。原来的
 * 502 只回 `error.message`,于是用户看到的就是「unexpected status 502 Bad Gateway:
 * fetch failed」,既不知道打的哪个地址,也不知道为什么。
 *
 * 补上 origin 而不是整条 URL:路径可能带查询串,而定位只需要知道打的是哪一家。
 */
function describeBridgeFailure(error: unknown, target: URL | undefined): string {
  const base = error instanceof Error ? error.message : String(error)
  const causes: string[] = []
  let cause: unknown = error instanceof Error ? error.cause : undefined
  // 链式展开:undici 常见形状是 TypeError('fetch failed') → AggregateError → 逐个 Error。
  for (let depth = 0; depth < 4 && cause; depth += 1) {
    if (cause instanceof AggregateError && cause.errors.length > 0) {
      causes.push(cause.errors.map((e) => describeCauseNode(e)).join('; '))
      cause = cause.errors[0] instanceof Error ? cause.errors[0].cause : undefined
      continue
    }
    causes.push(describeCauseNode(cause))
    cause = cause instanceof Error ? cause.cause : undefined
  }
  const where = target ? ` (upstream ${target.origin})` : ''
  const why = causes.length > 0 ? `: ${causes.join(' <- ')}` : ''
  return `${base}${where}${why}`
}

function describeCauseNode(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause)
  const code = (cause as NodeJS.ErrnoException).code
  return code ? `${code} ${cause.message}` : cause.message
}

function upstreamUrl(baseUrl: URL, requestUrl: string): URL {
  const incoming = new URL(requestUrl, 'http://127.0.0.1')
  const basePath = baseUrl.pathname.replace(/\/+$/, '')
  const suffix = incoming.pathname === basePath
    ? ''
    : incoming.pathname.startsWith(`${basePath}/`)
      ? incoming.pathname.slice(basePath.length)
      : incoming.pathname
  const target = new URL(baseUrl)
  target.pathname = `${basePath}${suffix}`
  target.search = incoming.search
  return target
}

function copyResponseHeaders(source: Headers, target: ServerResponse): void {
  for (const [name, value] of source.entries()) {
    if (
      ['connection', 'content-length', 'content-encoding', 'transfer-encoding']
        .includes(name.toLowerCase())
    ) {
      continue
    }
    target.setHeader(name, value)
  }
}

function rewriteSseFrame(
  frame: string,
  bindings: readonly NamespaceToolBinding[],
): string {
  return frame
    .split(/\r?\n/)
    .map((line) => {
      if (!line.startsWith('data:')) return line
      const payload = line.slice('data:'.length).trimStart()
      if (!payload || payload === '[DONE]') return line
      try {
        return `data: ${JSON.stringify(
          restoreNamespaceToolCalls(JSON.parse(payload), bindings),
        )}`
      } catch {
        return line
      }
    })
    .join('\n')
}

function createSseTransform(
  bindings: readonly NamespaceToolBinding[],
): Transform {
  let buffer = ''
  const decoder = new StringDecoder('utf8')
  return new Transform({
    transform(chunk, _encoding, callback) {
      buffer += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      let separator = /\r?\n\r?\n/.exec(buffer)
      while (separator?.index !== undefined) {
        const frame = buffer.slice(0, separator.index)
        buffer = buffer.slice(separator.index + separator[0].length)
        this.push(`${rewriteSseFrame(frame, bindings)}\n\n`)
        separator = /\r?\n\r?\n/.exec(buffer)
      }
      callback()
    },
    flush(callback) {
      buffer += decoder.end()
      if (buffer) this.push(rewriteSseFrame(buffer, bindings))
      callback()
    },
  })
}

async function readRequestBody(
  request: IncomingMessage,
): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** How a bridge reaches its upstream, and what it exposes on loopback. */
interface CompatibilityBridgeTransport {
  /** Path prefix appended to the loopback origin so Codex's `base_url` matches. */
  basePath: string
  /**
   * Maps an incoming loopback request to the URL handed to {@link fetch}.
   * Returning `undefined` answers 404 instead of forwarding — used by bridges
   * that can only serve `/responses`.
   */
  resolveTarget: (requestUrl: string) => URL | undefined
  fetch: BridgeFetch
  /**
   * 平台余额组头。给定这次请求的**上游** URL,回一整份要覆盖上去的头
   * (`Authorization` + 计费归属),或 `null` 表示这条不走平台余额。
   *
   * **注入而不是 import**:真实实现要读 `auth/gatewayToken`,那个模块顶层 import
   * electron —— 本文件刻意保持在 Electron 之外可加载(同 wan3/seedanceGateway 的纪律),
   * 直接 import 会让这里二十多条现成测试全部需要 mock electron。
   *
   * 缺省不传 = 逐字节的旧行为:原样转发 codex 自己带的 `Authorization`
   * (那是用户自填的 Miau Key)。
   */
  platformHeaders?: (target: URL) => Record<string, string> | null
  /** Optional per-request options for outbound stale tool image eviction. */
  staleToolImageOptions?: (body: JsonObject) => StaleToolImageOptions | undefined
  /** Optional in-place tweak applied to a `/responses` body after flattening. */
  transformBody?: (body: JsonObject, signal: AbortSignal, headers: IncomingHttpHeaders) =>
    void | Promise<InlineBody | void>
}

/**
 * Starts the loopback server shared by every compatibility bridge.
 *
 * Both bridges need the same envelope — read the body, flatten Codex's
 * namespace tools into plain Responses function tools, forward, then restore
 * namespace identity on the way back (streaming or not) — plus the same
 * abort-on-client-close and keep-alive tuning. They differ only in the
 * transport: the namespace bridge forwards to a Responses endpoint verbatim,
 * while the Anthropic bridge hands the already-flattened body to a translating
 * fetch. Keeping one server means a fix to the stream/abort handling can never
 * land on only one of them.
 */
async function startCompatibilityBridgeServer(
  transport: CompatibilityBridgeTransport,
): Promise<ResponsesCompatibilityProxy> {
  const server = createServer(async (request, response) => {
    const abortController = new AbortController()
    const abortUpstream = (): void => abortController.abort()
    const abortOnEarlyClose = (): void => {
      if (!response.writableEnded) abortUpstream()
    }
    request.once('aborted', abortUpstream)
    response.once('close', abortOnEarlyClose)
    // 提到 try 外面,只为让 502 分支能报出「打的是哪个上游」。
    let target: URL | undefined
    /**
     * 这次是否花了平台的钱 —— 两个条件都要成立,`finally` 里据此刷余额。
     *
     * `upstreamAnswered` 单独记一笔而不是只看头表:502 那一支是**连都没连上**
     * (undici 传输层失败),上游不可能计费,报上去只是白查一次余额。反过来,只要
     * 上游回过话就算,哪怕是 4xx/5xx —— 那时钱可能已经扣了。
     */
    let usedPlatformCredentials = false
    let upstreamAnswered = false
    try {
      const method = request.method ?? 'GET'
      const rawBody = await readRequestBody(request)
      target = transport.resolveTarget(request.url ?? '/')
      if (!target) {
        response.statusCode = 404
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({
          error: { message: `Bridge serves only /responses, not ${request.url ?? '/'}` },
        }))
        return
      }
      let body = rawBody
      let inlineBody: InlineBody | void = undefined
      let bindings: NamespaceToolBinding[] = []
      if (
        rawBody
        && request.url?.split('?', 1)[0].endsWith('/responses')
        && request.headers['content-type']?.includes('application/json')
      ) {
        const parsed = JSON.parse(rawBody) as JsonObject
        const flattened = flattenNamespaceTools(parsed)
        // 旧的工具结果图只留最近一小撮(社区做法,Codex 官方没有)。放在 transformBody
        // 之前:两条桥共用这段信封,Claude / 千问 / DeepSeek / xAI 都受益。
        // 失败放行:这只是瘦身,出任何岔子都不能把用户的请求打成 502。
        try {
          const eviction = evictStaleToolImages(
            flattened.body,
            transport.staleToolImageOptions?.(flattened.body),
          )
          if (eviction.evicted > 0) {
            console.info(
              `[bridge] 淘汰旧工具图 ${eviction.evicted} 张(释放 ${Math.round(eviction.freedBytes / 1024)} KB),保留 ${eviction.retained} 张`,
            )
          }
        } catch (error) {
          console.warn('[bridge] 淘汰旧工具图失败,原样转发:', error)
        }
        inlineBody = await transport.transformBody?.(flattened.body, abortController.signal, request.headers)
        body = JSON.stringify(flattened.body)
        bindings = flattened.bindings
      }

      // 平台余额:把 codex 带来的自填 Key 换成影子 token + 计费归属。
      //
      // **判据是上游 target 的 origin,不是「有没有 token」。** rightcode-claude /
      // grok / deepseek 打的是别家的本地代理,把平台凭据发过去就是凭据外泄 ——
      // 这与出网注入器的 host 白名单是同一条纪律。
      const forwarded = requestHeaders(request.headers)
      const platform = transport.platformHeaders?.(target)
      usedPlatformCredentials = Boolean(platform)
      if (platform) {
        for (const [name, value] of Object.entries(platform)) forwarded.set(name, value)
      }

      const upstreamResponse = await transport.fetch(
        target,
        {
          method,
          headers: forwarded,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          signal: abortController.signal,
        },
        method === 'POST' && inlineBody ? inlineBody : undefined,
      )
      inlineBody = undefined
      upstreamAnswered = true
      response.statusCode = upstreamResponse.status
      copyResponseHeaders(upstreamResponse.headers, response)
      if (!upstreamResponse.body) {
        response.end()
        return
      }

      const contentType = upstreamResponse.headers.get('content-type') ?? ''
      if (contentType.includes('text/event-stream') && bindings.length > 0) {
        await pipeline(
          Readable.fromWeb(upstreamResponse.body as never),
          createSseTransform(bindings),
          response,
        )
        return
      }

      if (contentType.includes('application/json') && bindings.length > 0) {
        const restored = restoreNamespaceToolCalls(
          JSON.parse(await upstreamResponse.text()),
          bindings,
        )
        response.end(JSON.stringify(restored))
        return
      }

      await pipeline(Readable.fromWeb(upstreamResponse.body as never), response)
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error instanceof Error ? error : undefined)
        return
      }
      response.statusCode = 502
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({
        error: {
          message: describeBridgeFailure(error, target),
        },
      }))
    } finally {
      // 放在 `finally` 而不是某个成功分支里:出口有五个(无 body / SSE / JSON /
      // 裸转发 / 502),挑其中几个贴一定会漏,而漏掉的那条就是「这类聊天扣了钱
      // 余额不动」。流式那两支在这里已经 `await pipeline` 完,时机也对。
      if (usedPlatformCredentials && upstreamAnswered) notePlatformSpend()
      request.off('aborted', abortUpstream)
      response.off('close', abortOnEarlyClose)
    }
  })

  server.keepAliveTimeout = PROXY_KEEP_ALIVE_TIMEOUT_MS
  server.headersTimeout = PROXY_HEADERS_TIMEOUT_MS

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  let closed = false
  return {
    baseUrl: `http://127.0.0.1:${address.port}${transport.basePath}`,
    keepAliveTimeoutMs: server.keepAliveTimeout,
    headersTimeoutMs: server.headersTimeout,
    close: () => new Promise<void>((resolve, reject) => {
      if (closed) {
        resolve()
        return
      }
      closed = true
      server.close((error) => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
}

function parseUpstreamBase(upstreamBaseUrl: string, label: string): URL {
  const upstreamBase = new URL(upstreamBaseUrl)
  if (!['http:', 'https:'].includes(upstreamBase.protocol)) {
    throw new Error(`Unsupported ${label} upstream protocol: ${upstreamBase.protocol}`)
  }
  return upstreamBase
}

// Only Codex's own thread identity can opt a turn into priority pricing.
// Never infer it from the active UI conversation, a cache key or the prompt.
function applyAstraTier(
  body: JsonObject,
  headers: IncomingHttpHeaders,
  isFast: NonNullable<CompatibilityProxyOptions['isFastAstraTurn']>,
): void {
  if (body.model !== ASTRA_MODEL_ID) return
  delete body.service_tier
  const raw = isJsonObject(body.client_metadata)
    ? body.client_metadata['x-codex-turn-metadata']
    : undefined
  let metadata: unknown
  if (typeof raw === 'string') {
    try { metadata = JSON.parse(raw) } catch { return }
  }
  const threadId = isJsonObject(metadata) ? metadata.thread_id : headers.thread_id
  const turnId = isJsonObject(metadata) ? metadata.turn_id : undefined
  if (typeof threadId === 'string' && isFast(threadId, typeof turnId === 'string' ? turnId : undefined)) {
    body.service_tier = 'priority'
  }
}

function isInlineImageOffloadDisabledByEnv(): boolean {
  return (
    process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD === '1'
    || process.env.CATIMATION_DISABLE_R2_ASSETS === '1'
  )
}

/**
 * Starts a loopback proxy that adapts Codex namespace tools to standard Responses calls.
 *
 * Besides the namespace flattening, the Responses bridge is where omni media
 * sentinels (see omniMediaInput) become real `input_audio` / `input_video` parts.
 * The rewrite gates itself on `body.model`, so non-omni channels behind the same
 * bridge (grok, qwen 3.7 / 3.8-max) forward the sentinel as the plain text it is.
 */
export async function startResponsesCompatibilityProxy(
  upstreamBaseUrl: string,
  options: CompatibilityProxyOptions & { channelId?: string } = {},
): Promise<ResponsesCompatibilityProxy> {
  const upstreamBase = parseUpstreamBase(upstreamBaseUrl, 'Responses')
  const xaiServerTools = options.xaiServerTools
  const offloadInlineImages = options.offloadInlineImages
  // 这座桥(= 这个上游)上一次「上游拒绝注入工具」的记录;不同上游各记各的。
  const rejection: { signature: string | null; until: number } = { signature: null, until: 0 }
  return startCompatibilityBridgeServer({
    basePath: upstreamBase.pathname.replace(/\/+$/, ''),
    resolveTarget: (requestUrl) => upstreamUrl(upstreamBase, requestUrl),
    fetch: createResponsesFallbackFetch(fetch, xaiServerTools, rejection),
    // 走图片 URL 转存的模型（千问 / DeepSeek 火山与官方 / Gemini / Grok 等）出网时只发短 URL，
    // 不受 64 MB 原图 base64 请求体上限约束：放开 MB 限制，只按 20 张高水位 / 整批 8 张 / 压缩 3 张控制。
    // 仅收内联 base64 的模型（如 OriginTensor）或禁用/未挂图片转存时，仍严格执行 50 MiB 防 413 上限。
    staleToolImageOptions: (body) => {
      if (!offloadInlineImages || isInlineImageOffloadDisabledByEnv()) return undefined
      const model = typeof body.model === 'string' ? body.model : ''
      return supportsRemoteImageUrl(model) ? { maxBytes: Number.POSITIVE_INFINITY } : undefined
    },
    transformBody: async (body, signal, headers) => {
      if (options.isFastAstraTurn) applyAstraTier(body, headers, options.isFastAstraTurn)
      // Thinking and tool arguments share the Messages output budget. Keep
      // explicit client limits and let Miau translate Responses reasoning.
      if (isMiauBaiduVodChannel(options.channelId ?? '') && isClaude56(body.model)) {
        body.max_output_tokens ??= CLAUDE_56_OUTPUT
        body.reasoning ??= {}
        if (isJsonObject(body.reasoning)) body.reasoning.effort ??= CLAUDE_56_DEFAULT_EFFORT
      }
      rewriteOmniMediaInput(body)
      if (xaiServerTools) {
        try {
          const settings = xaiServerTools()
          const stillRejected = rejection.signature === JSON.stringify(settings)
            && Date.now() < rejection.until
          if (settings && !stillRejected) injectXaiServerTools(body, settings)
        } catch (error) {
          console.warn('[bridge] 注入 xAI 服务端工具失败,原样转发:', error)
        }
      }
      if (!offloadInlineImages) return
      try {
        const result = await offloadInlineImages(body, signal)
        if (!result?.restoreInlineImages || result.freedBytes > STALE_TOOL_IMAGE_MAX_BYTES) return
        const restore = result.restoreInlineImages
        return () => {
          restore()
          // Count the whole restored request, including tools, text and JSON overhead.
          const retry = JSON.stringify(body)
          return Buffer.byteLength(retry) <= STALE_TOOL_IMAGE_MAX_BYTES ? retry : undefined
        }
      } catch (error) {
        console.warn('[bridge] 内联图片转存异常，保留原 base64 转发:', error)
      }
    },
    ...(options.platformHeaders ? { platformHeaders: options.platformHeaders } : {}),
  })
}

/**
 * Loopback path Codex is pointed at on Anthropic channels.
 *
 * The translating fetch decides whether to translate by regex-matching
 * `/v1/responses$` on the URL it is handed, so we hand it this canonical
 * placeholder rather than a URL derived from the channel's `base_url` — an
 * upstream whose base lacks the `/v1` segment would otherwise silently fall
 * through to raw passthrough and 404 against the Messages API. The host is
 * never contacted: the real endpoint comes from `baseUrl` in the options.
 */
const ANTHROPIC_BRIDGE_TRANSLATE_URL = new URL(
  'http://anthropic-messages-bridge.invalid/v1/responses',
)

/**
 * Drops the Responses-side cache key so no Anthropic `cache_control`
 * breakpoints are emitted.
 *
 * `prompt_cache_key` is Codex's per-conversation cache hint and is transparent
 * on native Responses endpoints, but the translator reads its mere presence as
 * consent to stamp `cache_control: {type:'ephemeral'}` onto up to three system
 * blocks plus the last message block — it is the library's only opt-in for
 * Anthropic prompt caching (`translateRequest` gates `markBlocksForCache` and
 * `markCacheBreakpoint` on this one field). Deleting it therefore does not just
 * hide a hint, it turns caching off.
 *
 * That is worth doing only where reads never land, because Anthropic bills a
 * marked prefix at 1.25x on write and 0.1x on read. Where reads do land the
 * saving is an order of magnitude, so this is opt-in per channel rather than
 * unconditional — see {@link CodexProviderConfig.promptCacheBreakpoints}.
 */
function stripPromptCacheKey(body: JsonObject): void {
  delete body.prompt_cache_key
}

/** Content type that marks a translated stream we can repair usage on. */
const SSE_CONTENT_TYPE = 'text/event-stream'

/**
 * Wraps the library's translating fetch so the usage it reports is the usage
 * the upstream actually billed — see {@link ./anthropicUsageRepair} for the two
 * bugs this corrects and the measurements behind them.
 *
 * The translating fetch is rebuilt per call rather than once per channel. It is
 * a pure closure factory (no sockets, no shared state), and a fresh one per
 * request is what keeps each turn's observation bound to its own response:
 * concurrent turns on the same channel would otherwise write into one sink and
 * report each other's token counts.
 */
function createAnthropicTranslatingFetch(baseUrl: string): typeof fetch {
  return async (input, init) => {
    const sink = createAnthropicUsageSink()
    const translate = createResponsesFetch({
      upstreamFormat: 'anthropic',
      baseUrl,
      fetch: async (upstreamInput, upstreamInit) => {
        const upstream = await fetch(upstreamInput, upstreamInit)
        if (!upstream.body) return upstream
        return new Response(observeAnthropicUsage(upstream.body, sink), {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: upstream.headers,
        })
      },
    })
    const translated = await translate(input, init)
    if (
      !translated.body
      || !translated.headers.get('content-type')?.includes(SSE_CONTENT_TYPE)
    ) {
      return translated
    }
    return new Response(repairResponsesUsage(translated.body, sink), {
      status: translated.status,
      statusText: translated.statusText,
      headers: translated.headers,
    })
  }
}

/**
 * Starts a loopback bridge that speaks Responses to Codex and Anthropic
 * Messages to the upstream.
 *
 * Codex has no Anthropic wire protocol — `wire_api` only accepts `"responses"`
 * (`"chat"` was removed in openai/codex#7782) — so a Claude channel is only
 * reachable by translating both directions in-process. `@codeproxy/core` does
 * the protocol mapping (including `Authorization: Bearer` → `x-api-key`, the
 * `anthropic-version` header, and `thinking: {type:'adaptive'}` for the
 * Sonnet 5 / Opus 4.6+ / Fable 5 generation that rejects the legacy
 * `budget_tokens` shape), and the shared server keeps subagent namespace tools
 * intact around it.
 *
 * Deliberately no `timeoutMs`: the option exists in the library's types but is
 * unimplemented in 0.1.22, so setting it would read as protection while doing
 * nothing. Cancellation instead rides the `AbortSignal` the shared server
 * already wires to client disconnects, which the library does forward upstream.
 */
export async function startAnthropicMessagesBridge(
  upstreamBaseUrl: string,
  options: { promptCacheBreakpoints?: boolean } = {},
): Promise<ResponsesCompatibilityProxy> {
  const upstreamBase = parseUpstreamBase(upstreamBaseUrl, 'Anthropic Messages')
  const translatingFetch = createAnthropicTranslatingFetch(
    upstreamBase.toString().replace(/\/+$/, ''),
  )
  return startCompatibilityBridgeServer({
    basePath: upstreamBase.pathname.replace(/\/+$/, ''),
    resolveTarget: (requestUrl) => (
      requestUrl.split('?', 1)[0].endsWith('/responses')
        ? ANTHROPIC_BRIDGE_TRANSLATE_URL
        : undefined
    ),
    fetch: translatingFetch,
    transformBody: options.promptCacheBreakpoints === false
      ? stripPromptCacheKey
      : undefined,
  })
}

/**
 * Starts one compatibility proxy per bridged Provider and returns rewritten configs.
 */
export async function startProviderCompatibilityProxies(
  providers: readonly CodexProviderConfig[],
  options: CompatibilityProxyOptions = {},
): Promise<ProviderCompatibilityProxyGroup> {
  const proxies: ResponsesCompatibilityProxy[] = []
  try {
    const rewritten: CodexProviderConfig[] = []
    for (const provider of providers) {
      const bridge = resolveCompatibilityBridge(provider)
      if (bridge === 'none') {
        rewritten.push({ ...provider })
        continue
      }
      const proxy = bridge === 'anthropic-messages'
        ? await startAnthropicMessagesBridge(provider.baseUrl, {
          promptCacheBreakpoints: provider.promptCacheBreakpoints,
        })
        // 只有 Responses 这条给平台组头:Anthropic 桥的上游是 Claude,
        // 不在 Miau 网关上,平台凭据发过去既没用也不该发。
        : await startResponsesCompatibilityProxy(provider.baseUrl, {
            ...options,
            channelId: provider.id,
            isFastAstraTurn: isMiauBaiduVodChannel(provider.id) ? options.isFastAstraTurn : undefined,
          })
      proxies.push(proxy)
      rewritten.push({ ...provider, baseUrl: proxy.baseUrl })
    }
    return {
      providers: rewritten,
      close: async () => {
        await Promise.all(proxies.map((proxy) => proxy.close()))
      },
    }
  } catch (error) {
    await Promise.allSettled(proxies.map((proxy) => proxy.close()))
    throw error
  }
}
