import type { CodexUserMessageReconcile, TimelineItem } from './agent-timeline'
import type { AgentReference } from './agent-reference'
import type { ThreadGoal } from './codexGoals'
import type { PlanReasoningEffort } from '../shared/collaborationMode'
import type {
  ConcreteModelReasoningEffort,
  ModelSettingsCapabilities,
} from '../shared/modelSettings'

// Canonical home is agent-timeline.ts (BaseItem.codexReconcile persists the
// same shape); re-exported here because stream-event consumers import all
// event payload types from types/agent.
export type { CodexReconcileTextElement, CodexUserMessageReconcile } from './agent-timeline'

export type AgentRole = 'user' | 'assistant' | 'system' | 'tool'
export type AgentToolStatus = 'pending' | 'running' | 'success' | 'error' | 'cancelled'
export type AgentArtifactType = 'image' | 'file' | 'link'

export interface AgentAttachmentInput {
  /**
   * Renderer-only stable identity for composer chips. Filenames are not unique
   * (clipboard screenshots commonly all arrive as `image.png`), so UI list
   * reconciliation and removal must not use `name` as identity.
   */
  composerId?: string
  name: string
  mime: string
  size: number
  path?: string
  buffer?: ArrayBuffer
}

export interface AgentSkillRef {
  name: string
  path: string
}

/**
 * Plugin / app invocation resolved from an `@token` in `content`. Mirrors the
 * codex app-server `mention` input item: `path` is the exact
 * `plugin://<plugin-name>@<marketplace-name>` returned by `plugin/installed`
 * (or `app://<connector-id>` for ChatGPT apps). Per the README, sending the
 * mention item alongside the text token is what makes codex use the exact
 * target "rather than guessing by name".
 */
export interface AgentMentionRef {
  name: string
  path: string
}

export interface AgentCollaborationCapabilities {
  /** Internal Channel id owning the resolution (e.g. `apiyi-standard`). */
  providerId: string
  /**
   * User-facing Gateway id (e.g. `apiyi`). Renderer callers pass Gateway ids
   * when requesting capabilities, so ownership reconciliation must compare
   * this field — `providerId` is the internal Channel id since v4.4.2.
   */
  gatewayId?: string
  backendEpoch?: number
  planDefaultEffort: string | null
  supportedPlanEfforts: string[]
  source: 'codex' | 'fallback'
}

/** Confirmed applied Codex Provider state returned by Provider write IPCs. */
export interface AgentProviderMutationResult {
  activeId: string
  /** Backend generation that owns activeId; absent for non-generational backends. */
  providerGeneration?: number
}

export type AgentCollaborationCapabilitiesResult =
  | { ok: true; data: AgentCollaborationCapabilities }
  | { ok: false; error: string }

export interface AgentCollaborationModeUpdatePayload {
  threadId: string
  mode: 'default' | 'plan'
  model: string
  defaultReasoningEffort?: ConcreteModelReasoningEffort
  planReasoningEffort: PlanReasoningEffort
  requestVersion: number
}

export type AgentCollaborationModeUpdateResult =
  | {
      ok: true
      data: {
        compatibility: 'immediate' | 'next-turn'
        requestVersion: number
      }
    }
  | { ok: false; error: string; requestVersion: number }

export interface AgentSendMessagePayload {
  threadId?: string
  content: string
  attachments: AgentAttachmentInput[]
  references?: AgentReference[]
  currentPage?: string
  /**
   * Caller-selected model id (e.g. `gpt-4.1`, `o4-mini`). When omitted the
   * main process falls back to its default. Forwarded to Codex's `turn/start`
   * via `AgentManager.sendMessage`.
   */
  model?: string
  /**
   * Renderer-confirmed Gateway/model/context intent. The main process verifies
   * this route before accepting a turn so a model can never be sent through a
   * stale Provider Channel.
   */
  modelSelection?: AgentModelSelectionIntent
  /**
   * Native Codex reasoning-effort override for the selected model. This is
   * independent from the model slug and is forwarded as `turn/start.effort`.
   */
  reasoningEffort?: ConcreteModelReasoningEffort
  /** Request priority processing only for this Miau GPT-6.3 Astra turn. */
  astraFast?: boolean
  /**
   * Skills explicitly invoked via `$skill-name` tokens in `content`. When the
   * renderer can resolve the path locally (e.g. via `getSkillsSummary`) it
   * forwards `{ name, path }` here so the main process can attach a `skill`
   * input item to the codex turn — per the codex app-server README this is
   * what makes Codex inject full skill instructions instead of letting the
   * model resolve `$name` itself (which adds latency).
   */
  skills?: AgentSkillRef[]
  /**
   * Plugins/apps explicitly invoked via `@token` in `content`, resolved by the
   * renderer against `plugin/installed`. The main process attaches one
   * `mention` input item per unique path so codex activates the exact plugin.
   */
  mentions?: AgentMentionRef[]
  /**
   * EXPERIMENTAL collaboration-mode preset KIND selected in the composer
   * ('plan' = codex's built-in Plan mode). The main process expands an
   * explicitly supplied Plan or Default into the full codex
   * `CollaborationMode` for `turn/start`; only a genuinely absent field keeps
   * legacy callers' wire behavior unchanged.
   */
  collaborationModeKind?: 'plan' | 'default'
  /** Plan-only effort preference; Auto resolves against Codex's Plan preset. */
  planReasoningEffort?: PlanReasoningEffort
  /**
   * Renderer-generated id of the optimistic user bubble for this send. A
   * brand-new chat has no thread id until main creates it, so the renderer has
   * nothing else to recognise "its own" `thread_created` by — main stamps this
   * id onto that event (`thread_created.clientMessageId`) and the renderer
   * adopts the new thread only when the id matches a bubble in its active view.
   * Optional: absent for legacy callers, which keep the old adoption rule.
   */
  clientMessageId?: string
}

/**
 * Return shape of `agent:send-message`.
 *
 * The optional `userMessageItems` carries the *canonicalized* user-turn
 * timeline items (post-attachment-ingest URIs that point at
 * `<userData>/agent/uploads/<hash>.ext`). The renderer's optimistic
 * `send()` initially pushes the user message with the **raw OS path**
 * each attachment was picked from (e.g. `D:\360MoveData\...\foo.png`).
 * Those paths sit outside the fs IPC's allowed-roots gate, so:
 *
 *   - clicking the attachment chip → AttachmentCard.handleClick →
 *     openReference → file-explorer openTab → `fs:stat` REJECTS → tab
 *     silently never opens → ImageViewer never mounts → `useFileUrl`
 *     never runs.
 *
 * After we patch the optimistic message in place with these canonical
 * items, the attachment chip references the uploads-cache path, which
 * IS in allowed-roots, so the tab opens immediately without the
 * "refresh to view" workaround the user previously had to use.
 */
export interface AgentSendMessageResult {
  threadId: string
  userMessageItems?: TimelineItem[]
  /**
   * Persisted AgentMessage row id of THIS turn's user message (the same value
   * sent to codex as `clientUserMessageId`). The renderer stores it on the
   * optimistic bubble (`Message.dbRowId`) so a later edit-and-resend can hand
   * the main process a real DB row id — live-session bubbles otherwise only
   * have renderer-local ids that the branch API could never locate.
   */
  userMessageId?: string
}

/**
 * Result of `agent:thread-branch-before-message` (edit-and-resend server-side
 * context branch). `branched: false` = degraded to legacy same-thread resend;
 * the renderer proceeds unchanged and main has already emitted an
 * `editBranchDegraded` warning notice where appropriate.
 */
export interface AgentThreadBranchResult {
  branched: boolean
  /**
   * `fork` = codex thread forked through the previous turn (context now
   * matches the truncated UI); `fresh` = codex mapping dropped, the next send
   * starts a brand-new codex thread (first-message edit / mapping-less thread).
   */
  mode?: 'fork' | 'fresh'
  reason?: string
}

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
/**
 * `untrusted` was RETIRED by openai/codex#39630 (shipped in 0.149.0): an
 * explicit `approval_policy = "untrusted"` now fails config load, which takes
 * the whole `app-server` down rather than degrading. Snapshots written by older
 * builds are rewritten to `on-request` at the persistence boundary
 * (`SessionConfigStore.loadSync`).
 */
export type CodexApprovalPolicy = 'on-request' | 'never'
export type CodexWebSearchMode = 'cached' | 'live' | 'indexed' | 'disabled'
/**
 * Codex assistant personality (`-c personality` / per-thread config overlay).
 * `'default'` means "don't send the key" — codex resolves its own built-in
 * default, which keeps today's behavior byte-identical until the user opts in.
 */
export type CodexPersonality = 'default' | 'none' | 'friendly' | 'pragmatic'
/** Mirrors upstream `model_reasoning_summary` (config-advanced docs). */
export type CodexReasoningSummaryMode = 'auto' | 'concise' | 'detailed' | 'none'
/**
 * Mirrors upstream `model_verbosity` (GPT-5 Responses API output length).
 * `'default'` = don't send the key (codex resolves its own default, currently
 * `medium`), keeping the wire shape identical until the user opts in.
 */
export type CodexModelVerbosity = 'default' | 'low' | 'medium' | 'high'

export interface CodexModelContextConfig {
  modelContextWindow: number
  modelAutoCompactTokenLimit: number
}

/**
 * 决定一个模型走网关内的哪条 Channel。`qwen` / `deepseek` 都是独立一族而不是
 * 并进 `other`：`other` 会落到 standard 渠道（各网关自己的 OpenAI 兼容端点）。
 * qwen 挂在 Miau（new-api）上，baseUrl 与 Key 都不同；deepseek 挂在
 * Right.Codes 的 `/deepseek` 端点上，standard 的 `/codex` 不卖这两个 slug。
 *
 * `gemini` / `glm` / `minimax` 独立成族是为了选择器分组（避免落进固定垫底的 `other`）。
 * 它们**不改变**没被任何通道点名的同前缀 slug 的去向：那些仍落 standard，
 * 与归在 `other` 时一样（见 `FAMILY_CHANNEL_SUFFIX`）。
 */
export type AgentModelFamily =
  | 'uncensored'
  | 'openai'
  | 'xai'
  | 'anthropic'
  | 'qwen'
  | 'glm'
  | 'minimax'
  | 'deepseek'
  | 'gemini'
  | 'other'

export interface AgentModelRoute {
  gatewayId: string
  channelId: string
  modelId: string
  family: AgentModelFamily
}

export type AgentModelAvailability =
  | { status: 'available' }
  | { status: 'needs-key'; reason: string }
  | { status: 'unauthorized'; reason: string }

export interface AgentGatewayRecord {
  id: string
  name: string
  description?: string
  credentialId: string
  defaultChannelId: string
  channelIds: string[]
  isCustom?: boolean
}

export interface AgentModelSettingsEntry {
  id: string
  displayName: string
  description: string
  hidden: boolean
  isDefault: boolean
  /** 同一分组内的可选置顶子分类标题（如 `deepseek1214版`），用于选择器内视觉分区展示。 */
  subGroup?: string
  family: AgentModelFamily
  route: AgentModelRoute
  availability: AgentModelAvailability
  capabilities: ModelSettingsCapabilities
}

export interface AgentModelSettingsCatalog {
  gatewayId: string
  revision: string
  source: 'codex' | 'mixed' | 'fallback'
  models: AgentModelSettingsEntry[]
}

export type AgentModelSettingsCatalogResult =
  | { ok: true; data: AgentModelSettingsCatalog }
  | { ok: false; error: string }

/** One Gateway/model/context choice asserted by the renderer. */
export interface AgentModelSelectionIntent {
  gatewayId: string
  modelId: string
  contextWindow: number
  catalogRevision: string
  /**
   * `context-only` is reserved for the explicit Context control. Model and turn
   * selection preserve the active Context whenever the target model supports it.
   */
  contextSource?: 'model-selection' | 'context-only'
}

/** A versioned model-selection request that may be tied to a persisted thread. */
export interface AgentModelSelectionApplyPayload
  extends AgentModelSelectionIntent {
  threadId?: string
  /**
   * Renderer-owned correlation version. It is not the cross-origin ordering
   * clock; the main process reserves a separate internal intent sequence.
   */
  requestVersion: number
}

/**
 * Thread-scoped model state, preserving missing-vs-unset identity. The
 * optional routing fields carry the thread's Plan B provider binding when the
 * snapshot source knows it; absent/null = unbound (legacy row or global-only
 * snapshot), which callers resolve against the active gateway.
 */
export type AgentThreadModelSnapshot =
  | { exists: false }
  | {
    exists: true
    model: string | null
    gatewayId?: string | null
    modelProvider?: string | null
  }

/**
 * Thread-scoped routing binding (Plan B per-thread provider routing). Null
 * gatewayId/modelProvider mark a pre-migration row — callers must derive a
 * fallback from the active gateway + the thread's persisted model instead of
 * treating the thread as broken.
 */
export type AgentThreadRoutingSnapshot =
  | { exists: false }
  | {
    exists: true
    model: string | null
    gatewayId: string | null
    modelProvider: string | null
  }

/** Fully confirmed Gateway, Channel, model, and context state. */
export interface AgentModelSelectionSnapshot {
  gatewayId: string
  channelId: string
  modelId: string
  /** Target thread state used for validation and thread-scoped rollback. */
  thread?: AgentThreadModelSnapshot
  contextWindow: number
  autoCompactTokenLimit: number
  catalogRevision: string
  backendEpoch?: number
  threadRestored: boolean
}

/** Stable classification for selection failures exposed across IPC. */
export type AgentModelSelectionErrorKind =
  | 'configuration'
  | 'transient'
  | 'transaction'

/** Last transaction stage reached before a selection failed. */
export type AgentModelSelectionStage =
  | 'validate'
  | 'busy'
  | 'persist'
  | 'restart'
  | 'catalog'
  | 'resume'
  | 'verify'
  | 'rollback'

/** Atomic selection outcome, including compensation and recovery state. */
export type AgentModelSelectionApplyResult =
  | {
      ok: true
      data: AgentModelSelectionSnapshot & { requestVersion: number }
    }
  | {
      ok: false
      error: string
      kind: AgentModelSelectionErrorKind
      stage: AgentModelSelectionStage
      retryable: boolean
      /** Runtime identity is unprovable until an explicit recovery succeeds. */
      recoveryRequired: boolean
      requestVersion: number
      previous: AgentModelSelectionSnapshot
      rollback:
        | { ok: true; snapshot: AgentModelSelectionSnapshot }
        | { ok: false; error: string; effectiveSnapshot: null }
    }

/** Explicit recovery outcome for a poisoned model-selection runtime. */
export type AgentModelSelectionRecoveryResult =
  | {
      ok: true
      recoveryRequired: false
      snapshot: AgentModelSelectionSnapshot | null
    }
  | {
      ok: false
      error: string
      stage: 'busy' | 'recovery'
      retryable: boolean
      recoveryRequired: boolean
    }

export type AgentModelContextSnapshot = CodexModelContextConfig & {
  recoveryRequired: boolean
  recoveryError?: string
}

export type AgentModelContextSnapshotResult =
  | { ok: true; data: AgentModelContextSnapshot }
  | { ok: false; error: string }

export interface AgentModelContextApplyPayload {
  threadId?: string
  model: string
  contextWindow: number
  requestVersion: number
}

export type AgentModelContextApplyStage =
  | 'validate'
  | 'busy'
  | 'persist'
  | 'restart'
  | 'catalog'
  | 'resume'
  | 'verify'
  | 'rollback'

export type AgentModelContextRollbackResult =
  | {
      ok: true
      activeConfig: CodexModelContextConfig
    }
  | {
      ok: false
      error: string
      effectiveConfig: null
    }

export type AgentModelContextApplyResult =
  | {
      ok: true
      data: {
        model: string
        contextWindow: number
        autoCompactTokenLimit: number
        threadRestored: boolean
        requestVersion: number
      }
    }
  | {
      ok: false
      error: string
      stage: AgentModelContextApplyStage
      previousConfig: CodexModelContextConfig
      attemptedConfig: CodexModelContextConfig
      requestVersion: number
      rollback: AgentModelContextRollbackResult
    }

export interface CodexSessionConfig {
  sandboxMode: CodexSandboxMode
  approvalPolicy: CodexApprovalPolicy
  webSearch: CodexWebSearchMode
  /**
   * Session tuning knobs (2026-07): defaults preserve the previous hardcoded
   * behavior (`personality: 'default'` → key omitted, `reasoningSummary:
   * 'auto'`, `showRawReasoning: true`). Applied to NEW threads via the
   * `thread/start.config` overlay (smoke-verified) and to the launch `-c`
   * args on the next codex restart.
   */
  personality: CodexPersonality
  reasoningSummary: CodexReasoningSummaryMode
  showRawReasoning: boolean
  /**
   * Batch-2 tuning knob (2026-07): `'default'` means "send nothing",
   * reproducing pre-setting behavior. Rides launch `-c` +
   * `thread/start.config` overlay (smoke-batch2-overlay.ts).
   * (Plan reasoning effort deliberately does NOT live here — it is a
   * per-thread composer preference handled by CollabModeControl.)
   */
  modelVerbosity: CodexModelVerbosity
  /**
   * Client-side toast when a turn reaches a terminal state while the window
   * is unfocused (batch 3-A). Mirrors the official Codex desktop app's own
   * notification mechanism (openai/codex#13019) — never forwarded to codex
   * (thread/start overlay and launch args read keys explicitly).
   */
  notifyOnTurnComplete: boolean
  /**
   * Cross-session memory (Codex native memories subsystem, 2026-07). Rides
   * the launch `-c features.memories=<bool>` arg ONLY — always emitted
   * explicitly (never omitted) so a future upstream default flip can't
   * override the user's choice. Default `true` preserves the previously
   * hardcoded `features.memories=true` behavior; changes take effect on the
   * next codex restart (the feature is evaluated at engine session start).
   */
  memoriesEnabled: boolean
  /**
   * xAI(Grok)服务端托管工具(2026-11-26,依据 docs.apiyi.com 的 Grok「联网搜索与 X 搜索」
   * 与「代码执行与 Remote MCP」两页)。三项都**只经本机兼容桥**注入到 xAI 族模型的
   * `/responses` 请求里,不进 codex 的 `-c` / `thread/start.config`,所以**每条消息按当前值
   * 生效**(不需要新开会话、不需要重启)。默认全关 = 与旧版逐字节一致。
   * 细节与护栏见 `main/agent/xaiServerTools.ts`。
   */
  /** `x_search`:检索 X(推特)帖子 / 账号动态。只在联网搜索不是 `disabled` 时才会被注入。 */
  grokXSearch: boolean
  /** `code_interpreter`:xAI 服务端 Python 沙箱(精确计算 / 数据处理;看不到本机文件)。 */
  grokCodeInterpreter: boolean
  /** Remote MCP:由 xAI 服务端直连的公网 https MCP 服务器(最多 5 个,自动审批)。 */
  grokRemoteMcp: GrokRemoteMcpServer[]
  /** 是否在 Codex 模型选择器顶部(千问上方)显示去审查开放模型(OriginTensor via Miau)。默认关闭。 */
  uncensoredModelsEnabled: boolean
  writableRoots: string[]
}

/** 一个 xAI 服务端直连的远程 MCP 服务器。`label` 对应上游的 `server_label`。 */
export interface GrokRemoteMcpServer {
  label: string
  url: string
}

export interface CodexSessionStatus {
  model: string
  sandboxMode: CodexSandboxMode
  approvalPolicy: CodexApprovalPolicy
  webSearch: CodexWebSearchMode
  /**
   * Session tuning snapshot. Optional on the wire so status objects produced
   * by older builds (or slim test fixtures) stay assignable; consumers fall
   * back to the historical hardcoded defaults ('default' / 'auto' / true).
   */
  personality?: CodexPersonality
  reasoningSummary?: CodexReasoningSummaryMode
  showRawReasoning?: boolean
  modelVerbosity?: CodexModelVerbosity
  notifyOnTurnComplete?: boolean
  memoriesEnabled?: boolean
  /** xAI 服务端工具(见 {@link CodexSessionConfig.grokXSearch});旧主进程不带这三项,渲染层按「全关」处理。 */
  grokXSearch?: boolean
  grokCodeInterpreter?: boolean
  grokRemoteMcp?: GrokRemoteMcpServer[]
  /** 是否显示 Uncensored 开放模型分组(见 {@link CodexSessionConfig.uncensoredModelsEnabled});旧主进程不带时按关闭处理。 */
  uncensoredModelsEnabled?: boolean
  /**
   * True when the CURRENT defaults come from a user-saved snapshot
   * (electron-store persistence). Lets the settings panel show a
   * "defaults come from your saved settings" hint + the reset action.
   */
  persistedDefaults?: boolean
  writableRoots: string[]
}

export interface CodexApprovalRequest {
  id: string
  threadId?: string
  method: string
  params: Record<string, unknown>
  createdAt: string
}

export interface CodexApprovalResponse {
  id: string
  approved: boolean
  message?: string
  /**
   * 仅 `item/tool/requestUserInput` 用：questionId → 用户给出的答案列表（选项的
   * label 或自由输入的文本）。存在时主进程按 `{ answers }` 回包，忽略 approved /
   * message；空对象 = 用户跳过。形状照 app-server-protocol v2
   * `ToolRequestUserInputResponse`（`HashMap<String, { answers: Vec<String> }>`）。
   */
  answers?: Record<string, { answers: string[] }>
}

/** `item/tool/requestUserInput` 的服务端请求方法名。 */
export const CODEX_REQUEST_USER_INPUT_METHOD = 'item/tool/requestUserInput'

/** 一个 `request_user_input` 选项（协议里没有 id，只有 label + description）。 */
export interface CodexUserInputOption {
  label: string
  description: string
}

/**
 * 一条 `request_user_input` 问题（app-server-protocol v2 `ToolRequestUserInputQuestion`）。
 * `isOther` = 允许自由输入；`isSecret` = 输入要遮掩；`options` 为 null 时纯文本作答。
 */
export interface CodexUserInputQuestion {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: CodexUserInputOption[] | null
}

/**
 * `serverRequest/resolved` —— 服务端自行解决或清理了某个待决审批请求。上游会在
 * turn 开始、完成或被打断时清掉未回答的请求并发这条通知，渲染层据此撤下卡片。
 */
export interface AgentApprovalResolved {
  id: string
  threadId?: string
}

export interface CodexThreadSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  cwd?: string
  model?: string
}

export interface CodexThreadDetail extends CodexThreadSummary {}

/**
 * Identity upstream assigns to a spawned sub-agent, readable only from the
 * child's own thread record.
 *
 * Deliberately narrow: measured against codex-cli 0.145.0, a sub-agent thread
 * carries no model slug and no item holding the task it was given, so those
 * cannot be surfaced this way.
 */
export interface CodexSubagentInfo {
  /** Human label upstream picks per spawn ("Newton"), shown instead of the agent path. */
  nickname?: string
}

export type DoctorStatus = 'ok' | 'warn' | 'fail' | (string & {})

/** One diagnostic check from `codex doctor --json` (rust-v0.137.0 schema). */
export interface DoctorCheck {
  id: string
  category: string
  status: DoctorStatus
  summary: string
  details: Record<string, unknown>
  remediation: string | null
  durationMs: number
}

/** Parsed `codex doctor --json` report; `checks` is flattened to an array. */
export interface DoctorReport {
  schemaVersion: number
  generatedAt: string
  overallStatus: DoctorStatus
  codexVersion: string
  checks: DoctorCheck[]
}

export interface CodexMcpServerSummary {
  name: string
  transport: string
  enabled: boolean
  required: boolean
  command?: string
  url?: string
}

export interface CodexMcpSummary {
  servers: CodexMcpServerSummary[]
  warnings: string[]
}

/**
 * Codex skill scope for the chat `$skill` popup. Matches Codex official docs:
 * - `repo`    → `<projectRoot>/.agents/skills` (Codex REPO)
 * - `user`    → `$HOME/.agents/skills`        (Codex USER)
 * - `system`  → `<resourcesPath>/.agents/skills` shipped read-only with the app (Codex SYSTEM)
 *
 * (Codex ADMIN scope is not yet implemented client-side.)
 */
export type CodexSkillScope = 'repo' | 'user' | 'system'

export interface CodexSkillSummary {
  name: string
  scope: CodexSkillScope
  description: string
  path: string
}

export interface CodexSkillsSummary {
  skills: CodexSkillSummary[]
  warnings: string[]
}

export interface AgentCancelPayload {
  threadId: string
}

export interface AgentThreadSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  /**
   * ISO timestamp of the most recent persisted message in the thread.
   * Drives sidebar grouping ("Today" / "Yesterday" / etc). Optional because
   * a brand-new empty thread has none yet.
   */
  lastMessageAt?: string | null
  /**
   * `true` once the user manually renamed the thread. Sidebar uses this to
   * skip auto-title summarization side-effects and to show a small "✎" hint.
   */
  manualTitle?: boolean
  /**
   * The thread's cross-session memory choice, or null/absent when the user
   * never chose (codex default applies). Rides the thread list so the sidebar
   * menu can render its current state without a second round trip.
   */
  memoryMode?: 'enabled' | 'disabled' | null
  /**
   * ISO timestamp of when the user pinned the thread; null/absent = not
   * pinned. The DB row is authoritative (works offline and before the first
   * message); codex's own `thread/metadata/update { isPinned }` is mirrored
   * best-effort when a codex thread id exists. Sidebar puts pinned threads in
   * a leading "Pinned" group ordered by this value.
   *
   * Typed as the ISO string the renderer writes optimistically, but rows that
   * come straight from `listThreads` carry a `Date` (structured clone keeps
   * Prisma DateTimes) — read it through `pinnedAtMs()`, never `typeof`.
   */
  pinnedAt?: string | Date | null
  /** Persisted messages in the thread (user + assistant rows). Sidebar subline「N 条消息」. */
  messageCount?: number
}

export interface AgentArtifact {
  id: string
  type: AgentArtifactType
  uri: string
  metadata: Record<string, unknown>
  createdAt: string
}

export interface AgentToolEvent {
  id: string
  name: string
  status: AgentToolStatus
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: string
}

export type ItemDeltaPatch =
  /**
   * `diff` 追加到 fileEdit 的 changes[0].diff 上。用追加而不是 mergeFields
   * 整块重发,是因为 diff 会长到几十 KB —— 每个增量都带上全文就是 O(n²) 的
   * IPC 流量。
   */
  | { kind: 'appendText'; field: 'content' | 'stdout' | 'stderr' | 'diff'; text: string }
  | { kind: 'mergeFields'; fields: Record<string, unknown> }

export interface AgentTokenUsageDelta {
  /** Per-turn input tokens. */
  inputTokens: number
  /** Per-turn output tokens. */
  outputTokens: number
  /** Per-turn reasoning tokens (subset of output). */
  reasoningTokens?: number
  /** Per-turn cached input tokens. */
  cachedInputTokens?: number
}

export interface AgentTokenUsage {
  /** Cumulative input tokens consumed in this thread. */
  inputTokens: number
  /** Cumulative output tokens emitted in this thread. */
  outputTokens: number
  /** Cumulative reasoning tokens (subset of output for reasoning-capable models). */
  reasoningTokens?: number
  /** Cached input tokens for this turn (provider-side prompt caching). */
  cachedInputTokens?: number
  /** Hard context window for the active model, in tokens. Optional because some gateways omit it. */
  contextWindow?: number
  /**
   * Tokens currently considered "in the prompt" — the live context-window
   * occupancy that drives the usage meter and signals when Codex will compact.
   * Sourced (in order): the gateway's explicit `contextUsage`, else synthesized
   * from codex `last_token_usage` (`last.inputTokens + last.outputTokens` — the
   * last request's absolute size), and only as a last resort the cumulative
   * `inputTokens + outputTokens`. NOT the cumulative total, which sums every
   * request's prompt across the thread and would pin the meter at 100%.
   */
  contextUsage?: number
  /**
   * Per-turn delta from Codex's `tokenUsage.last` slice. Cumulative fields
   * above describe the whole thread; `last` describes only the most-recent
   * turn so the popover can render "Last turn: +1.3K / +234". Omitted when
   * the gateway didn't send a `last` slice or when the slice carried only
   * zeroes (treated as "no signal" — we never fabricate per-turn data).
   */
  last?: AgentTokenUsageDelta
}

export interface AgentStreamEventBase {
  threadId: string
  turnId?: string
}

/**
 * Lightweight notice surfaced by the chat panel. Used for:
 *   - `configWarning` (codex emits when config has invalid keys, etc.)
 *   - `deprecationNotice` (warns about removed/renamed RPCs)
 *   - `modelRerouted` (codex routed gpt-5 → gpt-4-turbo behind the scenes)
 *   - `hookStarted` / `hookCompleted` (extension hooks lifecycle pulse)
 *   - `autoApprovalReview` (auto-approver inspecting an action; informational)
 *   - `contextHighWatermark` (renderer-detected: context window crossed the
 *     70% mark — Codex auto-compacts at 90% but if we reach ~95% there is no
 *     room left to emit a summary; see openai/codex#10823 community thread)
 */
export type AgentNoticeKind =
  | 'configWarning'
  | 'deprecation'
  | 'modelRerouted'
  | 'hookStarted'
  | 'hookCompleted'
  | 'autoApprovalReview'
  | 'autoApprovalReviewCompleted'
  | 'contextHighWatermark'
  /**
   * A poisoned codex thread (replayed history rejected by the gateway —
   * request_too_large / 413) was abandoned and the current message re-sent on
   * a fresh codex thread. The chat keeps working but codex-side memory of
   * earlier turns is gone; the user should re-state key context.
   */
  | 'threadContextReset'
  | 'attachmentSkipped'
  /**
   * A `turn/steer` interjection lost the race against turn completion ("no
   * active turn"), so the already-persisted message was delivered as a fresh
   * turn instead. Informational — the conversation keeps flowing.
   */
  | 'steerFallback'
  /** The interjection failed while the original reply was still streaming. */
  | 'steerFailed'
  /**
   * Edit-and-resend could NOT branch the server-side context (missing turn
   * mapping / fork failure / unsupported backend), so the edit was resent on
   * the SAME codex thread — the model may still remember the dropped turns.
   */
  | 'editBranchDegraded'
  /**
   * The user turn reached the model but could NOT be written to the local DB
   * (typically PGlite dropping its socket → Prisma `P1017 Server has closed the
   * connection`). The conversation keeps flowing — what's lost is this message's
   * history row: after a restart it won't be in the thread, and edit-and-resend
   * has no row id to branch from. Surfaced rather than swallowed because a
   * silently missing history row is worse than a warning.
   */
  | 'historyPersistDegraded'
  /**
   * Auto-recovery from PGlite NODEFS abort (upstream PGlite #884 / #794):
   * the local pgdata couldn't be reopened (crash, force-quit, dual instance,
   * installer overwrite) so we either moved the corrupt dir aside and rebuilt,
   * or fell back to an ephemeral non-persistent dir if the circuit breaker
   * tripped. Surfaces with `details.backupPath` or `details.ephemeralDir`.
   */
  | 'pgliteReset'
  /**
   * A tool produced output (image / audio / video) for a caller no chat owns —
   * e.g. a codex thread this app has no record of. The output is kept (history
   * page + on disk) but shown in NO chat: putting it into the chat the user
   * happens to have open is how one conversation's images used to turn up in
   * another. Renderer-raised, global (no `threadId`), at most one notice per
   * ten minutes however many outputs there are.
   */
  | 'toolOutputDetached'
  /**
   * An MCP / Codex plugin finished (or failed) its OAuth login. The chat is
   * where the user is looking; the MCP settings page alone is not enough.
   */
  | 'pluginLogin'

export interface AgentNotice {
  /** Stable id so the renderer can dedupe identical notices. */
  id: string
  kind: AgentNoticeKind
  level: 'info' | 'warning'
  message: string
  /** Optional thread scope; thread-less notices apply globally. */
  threadId?: string
  /** Source-specific structured details for the UI to render extras (e.g. fromModel/toModel). */
  details?: Record<string, unknown>
}

export type AgentStreamEvent =
  | (AgentStreamEventBase & {
      type: 'thread_created'
      /**
       * Echo of `AgentSendMessagePayload.clientMessageId` of the send that
       * created this thread, so the renderer can bind the thread to the right
       * unsaved chat even when several are in flight. Absent when the send
       * carried none (and for any thread_created not produced by a send).
       */
      clientMessageId?: string
    })
  | (AgentStreamEventBase & { type: 'item_started'; itemId: string; itemType: TimelineItem['type']; payload: Record<string, unknown> })
  | (AgentStreamEventBase & { type: 'item_delta'; itemId: string; itemType: TimelineItem['type']; patch: ItemDeltaPatch })
  | (AgentStreamEventBase & { type: 'item_completed'; itemId: string; itemType: TimelineItem['type']; final: Record<string, unknown> })
  | (AgentStreamEventBase & { type: 'turn_completed' })
  | (AgentStreamEventBase & { type: 'token_usage_updated'; usage: AgentTokenUsage })
  /**
   * `willRetry: true` mirrors codex's stream-error notification: the backend
   * will retry the SAME model request and re-stream the full response under
   * NEW item ids. Clients must drop the failed attempt's partial text or
   * reasoning output and keep the turn running instead of terminating.
   */
  | (AgentStreamEventBase & { type: 'error'; error: string; willRetry?: boolean })
  | (AgentStreamEventBase & { type: 'cancelled' })
  /**
   * Internal (main-process only): the turn's canonical `userMessage` echo.
   * AgentManager consumes this to reconcile rollout data onto our DB row and
   * never forwards it to the renderer — the user bubble was already rendered
   * locally by `store.send()`, so surfacing it would duplicate the message.
   */
  | (AgentStreamEventBase & { type: 'user_message_reconciled'; reconcile: CodexUserMessageReconcile })
  /**
   * Internal confirmation of persisted Codex thread settings. Thread-scoped
   * but turn-independent, so it bypasses the per-turn lifecycle queue.
   */
  | {
      type: 'thread_settings_updated'
      threadId: string
      mode: 'default' | 'plan'
      model: string
      effort: string | null
    }
  | (AgentStreamEventBase & { type: 'attachment_error'; name: string; error: string })
  | { type: 'mcp_status_updated'; name: string; status: string; error: string | null; durationMs?: number | null }
  | { type: 'mcp_oauth_completed'; name: string; success: boolean; error: string | null }
  | { type: 'skills_changed' }
  /**
   * Authoritative main-process model catalog push (e.g. after `qwen` key,
   * custom gateway, platform login/logout, provider switch, or live Codex
   * `model/list` refresh). Keeps renderer's `catalogRevision` and availability
   * synchronized without polling or renderer-only invalidation relays.
   */
  | { type: 'model_catalog_updated'; catalog: AgentModelSettingsCatalog }
  // Native `/goal`: thread-scoped, turn-independent objective updates. Routed
  // out-of-band (like the mcp_* events) to a dedicated side channel, not the
  // per-turn queue, so goal status stays live even between turns.
  | { type: 'goal_updated'; threadId: string; goal: ThreadGoal }
  | { type: 'goal_cleared'; threadId: string }
  | { type: 'notice'; notice: AgentNotice }

export interface AgentToolRequest {
  id: string
  toolName: string
  params: Record<string, unknown>
  /**
   * DB thread id of the chat that requested this tool, mapped from the Codex
   * `_meta` thread id (or one of its ancestors) by the main process. Lets the
   * renderer attribute a tool's UI (e.g. a generated image) to the requesting
   * chat even when the user has switched to another chat.
   *
   * Absent = the main process could not tie the call to ANY chat. The tool
   * still runs, but DETACHED: no bubble, no thread attachment, no persisted
   * anchor in any chat. It is never a cue to use the chat that is currently
   * open — that guess is what delivered one chat's images to another.
   */
  threadId?: string
}

export interface AgentToolResponse {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

/**
 * Terminal status broadcast from the renderer to the main process for an
 * asynchronous image task (generate_image / generate_images).
 *
 * The image render runs in the RENDERER (it owns the API client, history,
 * R2, file-panel save). To make image generation "truly async" — matching the
 * Seedance video task model — main no longer holds the long `router.call`
 * IPC open for the whole render. Instead main pre-registers a task, kicks the
 * renderer off (which acks immediately), and the renderer pushes ONE terminal
 * update back over `image:task-update` when the background render settles. The
 * main `ImageTaskManager` mirrors that state so `generate_image` /
 * `check_image_task` can long-poll it exactly like `check_video_task`.
 *
 * Only terminal transitions are broadcast — intermediate "generating" progress
 * is driven directly in the renderer chat bubble, so it never needs to round-
 * trip through main.
 */
export interface ImageTaskUpdate {
  /** Task id assigned by main (passed to the renderer as `params.__taskId`). */
  taskId: string
  /** 'single' = generate_image, 'batch' = generate_images. */
  kind: 'single' | 'batch'
  status: 'succeeded' | 'failed'
  /**
   * single: the renderer generate result `{ ok, count, model, historyId, paths, persistencePending? }`.
   * batch:  `{ successes, failures, savedPaths }`.
   */
  result?: unknown
  error?: string
}

/**
 * Shape returned by the renderer-facing agent IPC calls that don't have a
 * domain-specific payload (`agent:set-api-key`, `agent:test-connection`).
 * Kept narrow on purpose — main and preload both import this so their
 * signatures stay in lock-step.
 */
export interface AgentApiResult {
  ok: boolean
  error?: string
}

/** Writable scopes for MCP config & user-authored skills (Codex `personal` ≈ user, `workspace` ≈ repo). */
export type CodexConfigScope = 'personal' | 'workspace'

/**
 * Listing scope for skills, matching Codex official documentation naming:
 *   - `repo`    → workspace-local skills (writable; alias of CodexConfigScope 'workspace')
 *   - `user`    → home-directory skills (writable; alias of CodexConfigScope 'personal')
 *   - `system`  → bundled-with-installer skills (read-only, packaged mode only)
 *
 * (Codex ADMIN scope not yet implemented.)
 */
export type CodexSkillListScope = 'user' | 'repo' | 'system'

export interface CodexMcpServerInput {
  id?: string
  name: string
  scope: CodexConfigScope
  enabled: boolean
  command: string
  args: string[]
  env: Array<{ key: string; value: string }>
  description?: string
}

export interface CodexMcpServerListItem {
  id: string
  name: string
  scope: CodexConfigScope
  enabled: boolean
  command: string
  argsSummary: string
  envKeysRedacted: string[]
  description?: string
  lastModifiedIso: string
  provenance: 'manual' | 'clipboard' | 'imported'
  warnings: string[]
}

export interface CodexSkillInput {
  id?: string
  name: string
  scope: CodexConfigScope
  description: string
  whenToUse: string
  instructions: string
}

export interface CodexSkillListItem {
  id: string
  name: string
  scope: CodexSkillListScope
  path: string
  description?: string
  warnings: string[]
  /** True for read-only bundled skills shipped with the installer. */
  readOnly?: boolean
}

export interface CodexAuditLogEntry {
  tsIso: string
  action: 'mcp.save' | 'mcp.delete' | 'mcp.set-enabled' | 'skill.save' | 'skill.delete' | 'codex.restart'
  scope?: CodexConfigScope
  name?: string
  provenance?: 'manual' | 'clipboard' | 'imported'
  ok: boolean
  error?: string
}

export interface CodexWorkspacePaths {
  personalConfigToml: string
  personalSkillsRoot: string
  workspaceConfigToml: string
  workspaceSkillsRoot: string
  /**
   * Optional read-only root for `system` scope — skills shipped inside the
   * installer (`<resourcesPath>/.agents/skills` in packaged mode; undefined in
   * dev). Matches Codex official SYSTEM scope.
   */
  systemSkillsRoot?: string
  /**
   * Additional legacy USER-scope skill roots discovered alongside
   * `personalSkillsRoot`. Entries surface as `user` scope and are de-duplicated
   * by skill directory name, with the official `personalSkillsRoot` winning on
   * collision. Used to surface skills written by:
   *   - this app's pre-codex `save-skill` IPC (`<userData>/skills`),
   *   - the Codex CLI legacy USER path (`$HOME/.codex/skills`), still loaded by
   *     the official CLI per openai/codex#14337 but slated for deprecation.
   */
  legacyUserSkillsRoots?: string[]
  runtimeConfigToml: string
  auditLogPath: string
}
