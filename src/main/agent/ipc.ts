import { ipcMain } from 'electron'
import { isPlanReasoningEffort } from '../../shared/collaborationMode'
import {
  isConcreteModelReasoningEffort,
  isModelContextWindowSupported,
} from '../../shared/modelSettings'
import type {
  AgentCollaborationModeUpdatePayload,
  AgentCollaborationModeUpdateResult,
  AgentModelContextApplyPayload,
  AgentModelSelectionApplyPayload,
  AgentSendMessagePayload,
  AgentToolResponse,
  CodexApprovalResponse,
  ImageTaskUpdate,
} from '../../types/agent'
import type { ToolRouter } from '../mcp/ToolRouter'
import type { AgentManager } from './AgentManager'
import { imageTaskManager } from '../mcp/tools/imageTaskRegistry'
import { editRequestRegistry } from '../mcp/canvas/EditRequestRegistry'

const AGENT_HANDLE_CHANNELS = [
  'agent:send-message',
  'agent:turn-steer',
  'agent:cancel',
  'agent:list-threads',
  'agent:load-thread',
  'agent:open-thread',
  'agent:rename-thread',
  'agent:set-thread-pinned',
  'agent:fork-thread',
  'agent:delete-thread',
  'agent:set-api-key',
  'agent:test-connection',
  'agent:get-session-status',
  'agent:set-session-config',
  'agent:reset-session-config',
  'agent:set-allowed-roots',
  'agent:respond-approval',
  'agent:get-mcp-summary',
  'agent:get-skills-summary',
  'agent:list-skills',
  'agent:get-skill-detail',
  'agent:save-skill',
  'agent:delete-skill',
  'agent:open-skills-root',
  'agent:get-workspace-logs',
  'agent:restart-codex',
  'agent:list-codex-threads',
  'agent:read-codex-thread',
  'agent:fork-codex-thread',
  'agent:thread-branch-before-message',
  'agent:archive-codex-thread',
  'agent:unarchive-codex-thread',
  'agent:codex-doctor',
  'agent:mcp-list-servers',
  'agent:mcp-batch-write',
  'agent:mcp-write-value',
  'agent:mcp-reload',
  'agent:mcp-oauth-login',
  'agent:mcp-read-config',
  'agent:mcp-read-raw-config',
  'agent:mcp-status-snapshot',
  'agent:goal-set',
  'agent:goal-get',
  'agent:goal-clear',
  'agent:compact-start',
  'agent:memory-mode-set',
  'agent:memory-mode-declare',
  'agent:memory-reset',
  'agent:collaboration-capabilities',
  'agent:collaboration-update',
  'agent:model-settings-catalog',
  'agent:model-context-get',
  'agent:model-context-apply',
  'agent:model-selection-apply',
  'agent:model-selection-recover',
  'agent:plugin-list',
  'agent:plugin-installed',
  'agent:plugin-read',
  'agent:plugin-install',
  'agent:plugin-uninstall',
  'agent:marketplace-add',
  'agent:marketplace-remove',
  'agent:marketplace-upgrade',
  'agent:apps-list',
  'agent:ext-agent-detect',
  'agent:ext-agent-import',
  'agent:docker-gw-check',
  'agent:docker-gw-fix',
  'agent:docker-gw-status',
  'agent:docker-gw-stop',
  'agent:get-providers',
  'agent:set-active-provider',
  'agent:set-provider-api-key',
  'agent:set-custom-gateway',
  'agent:get-gateways',
  'agent:set-active-gateway',
  'agent:set-gateway-api-key',
  'agent:add-custom-provider',
  'agent:update-custom-provider',
  'agent:remove-custom-provider',
  // Canvas edit-queue status is an `ipcMain.handle` too, so it must be torn down
  // before re-registering on an Electron dev reload (otherwise the duplicate
  // `handle()` throws "Attempted to register a second handler").
  'canvas:edit-queue-status',
]

// `ipcMain.on` listeners registered by `registerAgentIpc`. Unlike `handle`,
// duplicate `on` calls don't throw — they silently stack, so each dev reload
// would add another listener (double tool-response routing / double task or
// edit-request enqueues). Cleared up-front on every (re)registration.
const AGENT_ON_CHANNELS = [
  'agent:tool-response',
  'image:task-update',
  'canvas:submit-edit-request',
]

export type GetAgentManager = () => Promise<AgentManager>
export type GetToolRouter = () => ToolRouter | null

/** Coerce a Prisma `DateTime` (Date | ISO string | epoch number) to epoch ms. */
function toEpochMs(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? ms : undefined
  }
  return undefined
}

/**
 * Normalize each message's `createdAt` to a plain epoch number before the
 * result crosses the IPC/contextBridge boundary.
 *
 * The renderer orders the timeline (and now renders per-message timestamps) by
 * `createdAt`. Prisma hands us `Date` objects, but a `Date` does not reliably
 * survive structured-clone through `contextBridge` as a usable value — when it
 * arrives unrecognized the renderer used to fall back to `Date.now()`, which
 * stamped every reloaded message with the reopen time and shoved older
 * codex image bubbles to the very top of the conversation. Emitting a stable
 * number here removes that ambiguity for both ordering and display.
 */
function normalizeThreadMessages<T>(thread: T): T {
  if (!thread || typeof thread !== 'object') return thread
  const messages = (thread as { messages?: unknown }).messages
  if (!Array.isArray(messages)) return thread
  return {
    ...(thread as Record<string, unknown>),
    messages: messages.map((m) => {
      if (!m || typeof m !== 'object') return m
      const ms = toEpochMs((m as { createdAt?: unknown }).createdAt)
      return ms === undefined ? m : { ...(m as Record<string, unknown>), createdAt: ms }
    }),
  } as T
}

// Registers all agent IPC handlers eagerly at app start. Each handler awaits
// `getManager()` so renderer-side calls that fire before the AgentManager has
// finished initializing (e.g. the chat sidebar's mount-time `agent:list-threads`)
// block on the manager-ready promise instead of failing with "No handler
// registered for ..." — which is the first-launch race users hit.
export function registerAgentIpc(getManager: GetAgentManager, getRouter: GetToolRouter): void {
  for (const channel of AGENT_HANDLE_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  for (const channel of AGENT_ON_CHANNELS) {
    ipcMain.removeAllListeners(channel)
  }

  ipcMain.handle('agent:send-message', async (_event, payload: unknown) => {
    const validated = validateAgentTurnPayload(payload, 'Send message')
    return (await getManager()).sendMessage(validated)
  })
  ipcMain.handle('agent:turn-steer', async (_event, payload: unknown) => {
    const validated = validateAgentTurnPayload(payload, 'Turn steer')
    return (await getManager()).steer(validated)
  })
  ipcMain.handle('agent:cancel', async (_event, payload) => {
    const data = await (await getManager()).cancel(payload.threadId)
    return { success: true, data }
  })
  ipcMain.handle('agent:list-threads', async () => (await getManager()).listThreads())
  ipcMain.handle('agent:load-thread', async (_event, threadId: string) =>
    (await getManager()).loadThread(threadId),
  )
  ipcMain.handle('agent:open-thread', async (_event, threadId: string) =>
    normalizeThreadMessages(await (await getManager()).openThread(threadId)),
  )
  ipcMain.handle('agent:rename-thread', async (_event, threadId: string, title: string) =>
    (await getManager()).renameThread(threadId, title),
  )
  ipcMain.handle('agent:set-thread-pinned', async (_event, threadId: unknown, pinned: unknown) => {
    if (typeof threadId !== 'string' || threadId.length === 0) {
      throw new Error('agent:set-thread-pinned: threadId must be a non-empty string')
    }
    if (typeof pinned !== 'boolean') {
      throw new Error('agent:set-thread-pinned: pinned must be a boolean')
    }
    return (await getManager()).setThreadPinned(threadId, pinned)
  })
  ipcMain.handle('agent:fork-thread', async (_event, threadId: unknown) => {
    try {
      const thread = await (await getManager()).forkThread(
        validateWorkspaceId(threadId, 'Thread id'),
      )
      return { ok: true as const, thread }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:delete-thread', async (_event, threadId: string) =>
    (await getManager()).deleteThread(threadId),
  )
  ipcMain.handle('agent:set-api-key', async (_event, key: unknown) => {
    try {
      await (await getManager()).setCodexApiKey(typeof key === 'string' ? key : '')
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:test-connection', async () => (await getManager()).testConnection())
  ipcMain.handle('agent:get-session-status', async () => (await getManager()).getSessionStatus())
  ipcMain.handle('agent:set-session-config', async (_event, patch: unknown, options?: unknown) =>
    (await getManager()).setSessionConfigPatch(
      patch,
      // `persist` must be an explicit boolean true; anything else is treated
      // as the historical in-memory Apply.
      options && typeof options === 'object' && (options as { persist?: unknown }).persist === true
        ? { persist: true }
        : undefined,
    ),
  )
  ipcMain.handle('agent:reset-session-config', async () =>
    (await getManager()).resetSessionConfigToFactory(),
  )
  ipcMain.handle('agent:set-allowed-roots', async (_event, roots: unknown) =>
    (await getManager()).setAllowedRoots(roots),
  )
  ipcMain.handle('agent:respond-approval', async (_event, payload: unknown) =>
    (await getManager()).respondToApprovalResponse(validateApprovalResponse(payload)),
  )
  ipcMain.handle('agent:get-mcp-summary', async () => (await getManager()).getMcpSummary())
  ipcMain.handle('agent:get-skills-summary', async () => (await getManager()).getSkillsSummary())
  ipcMain.handle('agent:list-skills', async () =>
    handleWorkspaceRequest(async () => (await getManager()).listSkills()),
  )
  ipcMain.handle('agent:get-skill-detail', async (_event, id: unknown) =>
    handleWorkspaceRequest(async () =>
      (await getManager()).getSkillDetail(validateWorkspaceId(id, 'Skill id')),
    ),
  )
  ipcMain.handle('agent:save-skill', async (_event, input: unknown) =>
    handleWorkspaceRequest(async () =>
      (await getManager()).saveSkill(input as Parameters<AgentManager['saveSkill']>[0]),
    ),
  )
  ipcMain.handle('agent:delete-skill', async (_event, id: unknown) =>
    handleWorkspaceRequest(async () =>
      (await getManager()).deleteSkill(validateWorkspaceId(id, 'Skill id')),
    ),
  )
  ipcMain.handle('agent:open-skills-root', async (_event, scope: unknown) => {
    if (scope !== 'repo' && scope !== 'user' && scope !== 'system') {
      return { ok: false as const, error: `Unknown scope: ${String(scope)}` }
    }
    return (await getManager()).openSkillsRoot(scope)
  })
  ipcMain.handle('agent:get-workspace-logs', async (_event, opts: unknown) =>
    handleWorkspaceRequest(async () =>
      (await getManager()).getWorkspaceLogs(opts as Parameters<AgentManager['getWorkspaceLogs']>[0]),
    ),
  )
  ipcMain.handle('agent:restart-codex', async () => {
    try {
      await (await getManager()).restartCodex()
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:list-codex-threads', async (_event, params?: unknown) =>
    (await getManager()).listCodexThreads(validateListThreadsParams(params)),
  )
  ipcMain.handle('agent:read-codex-thread', async (_event, threadId: unknown) =>
    (await getManager()).readCodexThread(validateThreadId(threadId)),
  )
  ipcMain.handle('agent:fork-codex-thread', async (_event, threadId: unknown) =>
    (await getManager()).forkCodexThread(validateThreadId(threadId)),
  )
  // Edit-and-resend server-side context branch: fork the codex thread before
  // the edited message's turn + truncate DB rows at/after the edit point.
  // Failures inside the manager come back as `{ branched:false }` data (with
  // a warning notice already emitted); this envelope's `ok:false` is only for
  // arg-validation and transport-level errors.
  ipcMain.handle(
    'agent:thread-branch-before-message',
    async (_event, threadId: unknown, messageId: unknown) => {
      try {
        const data = await (await getManager()).branchThreadBeforeMessage(
          validateWorkspaceId(threadId, 'Thread id'),
          validateWorkspaceId(messageId, 'Message id'),
        )
        return { ok: true as const, data }
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle('agent:archive-codex-thread', async (_event, threadId: unknown) => {
    try {
      await (await getManager()).archiveCodexThread(validateThreadId(threadId))
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:unarchive-codex-thread', async (_event, threadId: unknown) => {
    try {
      const thread = await (await getManager()).unarchiveCodexThread(validateThreadId(threadId))
      return { ok: true as const, thread }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:codex-doctor', async () => {
    try {
      const report = await (await getManager()).runDoctor()
      return { ok: true as const, report }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:mcp-list-servers', async (_event, params?: unknown) =>
    (await getManager()).listMcpServersRpc(params),
  )
  ipcMain.handle('agent:mcp-batch-write', async (_event, edits: unknown[], reload?: boolean) =>
    (await getManager()).batchWriteConfigRpc(edits, reload),
  )
  ipcMain.handle('agent:mcp-write-value', async (_event, keyPath: string, value: unknown) =>
    (await getManager()).writeConfigValueRpc(keyPath, value),
  )
  ipcMain.handle('agent:mcp-reload', async () => (await getManager()).reloadMcpServersRpc())
  ipcMain.handle('agent:mcp-oauth-login', async (_event, name: string) =>
    (await getManager()).mcpOAuthLoginRpc(name),
  )
  ipcMain.handle('agent:mcp-read-config', async () => (await getManager()).readConfigRpc())
  ipcMain.handle('agent:mcp-read-raw-config', async () => (await getManager()).readRawConfigRpc())
  ipcMain.handle('agent:mcp-status-snapshot', async () =>
    (await getManager()).getMcpStatusSnapshotRpc(),
  )

  // ----- Native `/goal` (thread/goal/*) -----
  ipcMain.handle('agent:goal-set', async (_event, threadId: string, params: unknown) =>
    (await getManager()).setThreadGoalRpc(
      threadId,
      (params ?? {}) as Parameters<AgentManager['setThreadGoalRpc']>[1],
    ),
  )
  ipcMain.handle('agent:goal-get', async (_event, threadId: string) =>
    (await getManager()).getThreadGoalRpc(threadId),
  )
  ipcMain.handle('agent:goal-clear', async (_event, threadId: string) =>
    (await getManager()).clearThreadGoalRpc(threadId),
  )

  // ----- Native `/compact` (thread/compact/start) -----
  ipcMain.handle('agent:compact-start', async (_event, threadId: string) =>
    (await getManager()).compactThreadRpc(threadId),
  )

  // ----- Cross-session memory (thread/memoryMode/set + memory/reset) -----
  ipcMain.handle('agent:memory-mode-set', async (_event, threadId: string, mode: unknown) =>
    (await getManager()).setThreadMemoryModeRpc(
      threadId,
      mode as Parameters<AgentManager['setThreadMemoryModeRpc']>[1],
    ),
  )
  // Persist-then-push variant used by the thread menu: unlike `-set` it accepts
  // a thread with no codex thread yet, which is when users usually decide.
  ipcMain.handle('agent:memory-mode-declare', async (_event, threadId: string, mode: unknown) =>
    (await getManager()).declareThreadMemoryModeRpc(
      threadId,
      mode as Parameters<AgentManager['declareThreadMemoryModeRpc']>[1],
    ),
  )
  ipcMain.handle('agent:memory-reset', async () =>
    (await getManager()).resetMemoryRpc(),
  )

  // ----- Codex collaboration mode settings -----
  ipcMain.handle('agent:collaboration-capabilities', async (_event, model: unknown) => {
    try {
      if (typeof model !== 'string' || model.trim().length === 0) {
        throw new Error('Collaboration capabilities model must be a non-empty string')
      }
      return await (await getManager()).getCollaborationCapabilitiesRpc(model)
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:collaboration-update', async (_event, payload: unknown) => {
    const requestVersion = safeCollaborationRequestVersion(payload)
    try {
      const validated = validateCollaborationModeUpdate(payload)
      return await (await getManager()).updateCollaborationModeRpc(validated)
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
        requestVersion,
      } satisfies AgentCollaborationModeUpdateResult
    }
  })
  ipcMain.handle('agent:model-settings-catalog', async () =>
    (await getManager()).getModelSettingsCatalogRpc(),
  )
  ipcMain.handle('agent:model-context-get', async () =>
    (await getManager()).getModelContextConfigRpc(),
  )
  ipcMain.handle('agent:model-context-apply', async (_event, payload: unknown) =>
    (await getManager()).applyModelContextRpc(validateModelContextApplyPayload(payload)),
  )
  ipcMain.handle('agent:model-selection-apply', async (_event, payload: unknown) => {
    try {
      return await (await getManager()).applyModelSelectionRpc(
        validateModelSelectionApplyPayload(payload),
      )
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:model-selection-recover', async () =>
    (await getManager()).recoverModelSelectionRpc(),
  )

  // ----- Codex native plugin / marketplace / apps / external-agent-import -----
  ipcMain.handle('agent:plugin-list', async (_event, params?: unknown) =>
    (await getManager()).listPluginsRpc(params as never),
  )
  ipcMain.handle('agent:plugin-installed', async (_event, params?: unknown) =>
    (await getManager()).listInstalledPluginsRpc(params as never),
  )
  ipcMain.handle('agent:plugin-read', async (_event, params: unknown) =>
    (await getManager()).readPluginRpc(params as never),
  )
  ipcMain.handle('agent:plugin-install', async (_event, params: unknown) =>
    (await getManager()).installPluginRpc(params as never),
  )
  ipcMain.handle('agent:plugin-uninstall', async (_event, pluginId: string) =>
    (await getManager()).uninstallPluginRpc(pluginId),
  )
  ipcMain.handle('agent:marketplace-add', async (_event, params: unknown) =>
    (await getManager()).addMarketplaceRpc(params as never),
  )
  ipcMain.handle('agent:marketplace-remove', async (_event, marketplaceName: string) =>
    (await getManager()).removeMarketplaceRpc(marketplaceName),
  )
  ipcMain.handle('agent:marketplace-upgrade', async (_event, marketplaceName?: string) =>
    (await getManager()).upgradeMarketplacesRpc(marketplaceName),
  )
  ipcMain.handle('agent:apps-list', async (_event, params?: unknown) =>
    (await getManager()).listAppsRpc(params as never),
  )
  ipcMain.handle('agent:ext-agent-detect', async (_event, params?: unknown) =>
    (await getManager()).detectExternalAgentConfigRpc(params as never),
  )
  ipcMain.handle('agent:ext-agent-import', async (_event, migrationItems: unknown) =>
    (await getManager()).importExternalAgentConfigRpc(migrationItems as never),
  )

  ipcMain.handle('agent:docker-gw-check', async () => (await getManager()).dockerGatewayCheckRpc())
  ipcMain.handle('agent:docker-gw-fix', async (_event, opts?: { port?: number }) =>
    (await getManager()).dockerGatewayFixRpc(opts),
  )
  ipcMain.handle('agent:docker-gw-status', async () => (await getManager()).dockerGatewayStatusRpc())
  ipcMain.handle('agent:docker-gw-stop', async () => (await getManager()).dockerGatewayStopRpc())

  // ----- Codex provider management (v4.3+) -----
  ipcMain.handle('agent:get-providers', async () => {
    try {
      const snapshot = await (await getManager()).getProvidersSnapshot()
      return { ok: true as const, ...snapshot }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:get-gateways', async () => {
    try {
      const snapshot = await (await getManager()).getGatewaysSnapshotRpc()
      return { ok: true as const, ...snapshot }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:set-active-gateway', async (_event, id: unknown) => {
    try {
      return await (await getManager()).setActiveGatewayRpc(validateWorkspaceId(id, 'Gateway id'))
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:set-gateway-api-key', async (_event, id: unknown, key: unknown) => {
    try {
      if (typeof key !== 'string') throw new Error('Gateway API key must be a string')
      return await (await getManager()).setGatewayApiKeyRpc(
        validateWorkspaceId(id, 'Gateway id'),
        key,
      )
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:set-active-provider', async (_event, id: unknown) => {
    try {
      const validated = validateWorkspaceId(id, 'Provider id')
      const result = await (await getManager()).setActiveProvider(validated)
      return result
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(
    'agent:set-provider-api-key',
    async (_event, id: unknown, key: unknown) => {
      try {
        const validated = validateWorkspaceId(id, 'Provider id')
        const result = await (await getManager()).setProviderApiKey(
          validated,
          typeof key === 'string' ? key : '',
        )
        return result
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  // 设置页「自定义网关」:渲染端把 `{ active, url }` 推过来,主进程重新校验、落盘,
  // 变了就重启 Codex。参数整体当不可信输入处理(见 `services/customGateway.ts`)。
  ipcMain.handle('agent:set-custom-gateway', async (_event, state: unknown) => {
    try {
      return (await getManager()).setCustomGateway(state)
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:add-custom-provider', async (_event, input: unknown) => {
    try {
      const created = await (await getManager()).addCustomProvider(
        validateCustomProviderInput(input),
      )
      return { ok: true as const, provider: created }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(
    'agent:update-custom-provider',
    async (_event, id: unknown, patch: unknown) => {
      try {
        const validatedId = validateWorkspaceId(id, 'Provider id')
        const validatedPatch = validateCustomProviderPatch(patch)
        const result = await (await getManager()).updateCustomProvider(
          validatedId,
          validatedPatch,
        )
        return result
      } catch (err) {
        return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.handle('agent:remove-custom-provider', async (_event, id: unknown) => {
    try {
      const validated = validateWorkspaceId(id, 'Provider id')
      const result = await (await getManager()).removeCustomProvider(validated)
      return result
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // Tool-response routing only takes effect once the catimation MCP HTTP
  // listener is live (router != null). Resolving the router lazily lets us
  // register the listener at startup regardless of MCP boot order.
  ipcMain.on('agent:tool-response', (_event, response: AgentToolResponse) => {
    const router = getRouter()
    if (router) router.handleRendererResponse(response)
  })

  // Truly-async image tasks: the renderer renders generate_image /
  // generate_images in the background and broadcasts ONE terminal update here.
  // The MCP tools (generate_image / check_image_task) long-poll the manager for
  // that state. Unknown / already-settled taskIds are ignored inside applyUpdate.
  ipcMain.on('image:task-update', (_event, update: ImageTaskUpdate) => {
    imageTaskManager.applyUpdate(update)
  })

  // Renderer enqueues a fully-parsed edit request (annotation plan + edit
  // prompt + input image path) when the user clicks 按标注修图. watch_edit_requests
  // (MCP tool) long-polls the registry for it.
  ipcMain.on('canvas:submit-edit-request', (_event, request) => {
    if (request && typeof request === 'object') editRequestRegistry.enqueue(request)
  })

  ipcMain.handle('canvas:edit-queue-status', () => editRequestRegistry.getStatus())
}

async function handleWorkspaceRequest<T>(
  operation: () => T | Promise<T>,
): Promise<T | { ok: false; error: string }> {
  try {
    return await operation()
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function validateWorkspaceId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value
}

function validateApprovalResponse(payload: unknown): CodexApprovalResponse {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid approval response payload')
  }
  const input = payload as Record<string, unknown>
  if (typeof input.id !== 'string' || input.id.trim().length === 0) {
    throw new Error('Approval response id must be a non-empty string')
  }
  if (typeof input.approved !== 'boolean') {
    throw new Error('Approval response approved must be a boolean')
  }
  if (input.message !== undefined && typeof input.message !== 'string') {
    throw new Error('Approval response message must be a string')
  }
  const answers = input.answers === undefined ? undefined : validateUserInputAnswers(input.answers)
  return {
    id: input.id,
    approved: input.approved,
    ...(typeof input.message === 'string' && input.message.length > 0 ? { message: input.message } : {}),
    ...(answers ? { answers } : {}),
  }
}

/**
 * `item/tool/requestUserInput` 的答案表：`{ [questionId]: { answers: string[] } }`。
 * 这是渲染层来的输入，逐字段校验；形状不对宁可整条拒掉，也不能让一个畸形对象
 * 原样发给 app-server —— 它对不认识的形状是反序列化失败，不是宽容忽略。
 */
function validateUserInputAnswers(raw: unknown): Record<string, { answers: string[] }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Approval response answers must be an object')
  }
  const out: Record<string, { answers: string[] }> = {}
  for (const [questionId, entry] of Object.entries(raw as Record<string, unknown>)) {
    const list = (entry as { answers?: unknown } | null)?.answers
    if (!Array.isArray(list) || !list.every((a) => typeof a === 'string')) {
      throw new Error(`Approval response answers[${questionId}].answers must be a string array`)
    }
    out[questionId] = { answers: list as string[] }
  }
  return out
}

function validateAgentTurnPayload(
  value: unknown,
  label: string,
): AgentSendMessagePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} payload must be an object`)
  }
  const input = value as Record<string, unknown>
  if (
    input.reasoningEffort !== undefined
    && !isConcreteModelReasoningEffort(input.reasoningEffort)
  ) {
    throw new Error(
      `${label} reasoningEffort must be a supported concrete model effort`,
    )
  }
  if (input.astraFast !== undefined && typeof input.astraFast !== 'boolean') {
    throw new Error(`${label} astraFast must be a boolean`)
  }
  if (input.clientMessageId !== undefined && typeof input.clientMessageId !== 'string') {
    throw new Error(`${label} clientMessageId must be a string`)
  }
  return value as AgentSendMessagePayload
}

function validateThreadId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Codex thread id must be a non-empty string')
  }
  return value
}

function safeCollaborationRequestVersion(value: unknown): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0
  const requestVersion = (value as Record<string, unknown>).requestVersion
  return typeof requestVersion === 'number' &&
    Number.isFinite(requestVersion) &&
    requestVersion >= 0
    ? requestVersion
    : 0
}

function validateCollaborationModeUpdate(value: unknown): AgentCollaborationModeUpdatePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Collaboration update payload must be an object')
  }
  const input = value as Record<string, unknown>
  if (typeof input.threadId !== 'string' || input.threadId.trim().length === 0) {
    throw new Error('Collaboration update threadId must be a non-empty string')
  }
  if (typeof input.model !== 'string' || input.model.trim().length === 0) {
    throw new Error('Collaboration update model must be a non-empty string')
  }
  if (input.mode !== 'default' && input.mode !== 'plan') {
    throw new Error('Collaboration update mode must be default or plan')
  }
  if (!isPlanReasoningEffort(input.planReasoningEffort)) {
    throw new Error('Collaboration update planReasoningEffort must be a supported Plan effort')
  }
  if (
    input.defaultReasoningEffort !== undefined &&
    !isConcreteModelReasoningEffort(input.defaultReasoningEffort)
  ) {
    throw new Error(
      'Collaboration update defaultReasoningEffort must be a supported concrete model effort',
    )
  }
  if (
    typeof input.requestVersion !== 'number' ||
    !Number.isFinite(input.requestVersion) ||
    input.requestVersion < 0 ||
    !Number.isInteger(input.requestVersion)
  ) {
    throw new Error('Collaboration update requestVersion must be a non-negative integer')
  }
  return value as AgentCollaborationModeUpdatePayload
}

function validateModelContextApplyPayload(value: unknown): AgentModelContextApplyPayload {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Model context apply payload must be a plain object')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Model context apply payload must be a plain object')
  }

  const allowedKeys = new Set(['threadId', 'model', 'contextWindow', 'requestVersion'])
  const ownKeys = Reflect.ownKeys(value)
  if (
    ownKeys.some((key) => typeof key !== 'string' || !allowedKeys.has(key))
    || !Object.hasOwn(value, 'model')
    || !Object.hasOwn(value, 'contextWindow')
    || !Object.hasOwn(value, 'requestVersion')
  ) {
    throw new Error('Model context apply payload contains invalid fields')
  }

  const input = value as Record<string, unknown>
  if (typeof input.model !== 'string' || input.model.trim().length === 0) {
    throw new Error('Model context model must be a non-empty string')
  }
  if (
    !Number.isSafeInteger(input.contextWindow)
    || (input.contextWindow as number) <= 0
    || !isModelContextWindowSupported(
      input.model.trim(),
      input.contextWindow as number,
    )
  ) {
    throw new Error('Model context contextWindow is unsupported')
  }
  if (!Number.isSafeInteger(input.requestVersion) || (input.requestVersion as number) < 0) {
    throw new Error('Model context requestVersion must be a non-negative safe integer')
  }
  if (
    input.threadId !== undefined
    && (typeof input.threadId !== 'string' || input.threadId.trim().length === 0)
  ) {
    throw new Error('Model context threadId must be a non-empty string')
  }
  return value as AgentModelContextApplyPayload
}

function validateModelSelectionApplyPayload(value: unknown): AgentModelSelectionApplyPayload {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Model selection apply payload must be a plain object')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Model selection apply payload must be a plain object')
  }

  const allowedKeys = new Set([
    'threadId',
    'gatewayId',
    'modelId',
    'contextWindow',
    'catalogRevision',
    'requestVersion',
  ])
  const ownKeys = Reflect.ownKeys(value)
  if (
    ownKeys.some((key) => typeof key !== 'string' || !allowedKeys.has(key))
    || !Object.hasOwn(value, 'gatewayId')
    || !Object.hasOwn(value, 'modelId')
    || !Object.hasOwn(value, 'contextWindow')
    || !Object.hasOwn(value, 'catalogRevision')
    || !Object.hasOwn(value, 'requestVersion')
  ) {
    throw new Error('Model selection apply payload contains invalid fields')
  }

  const input = value as Record<string, unknown>
  if (typeof input.gatewayId !== 'string' || input.gatewayId.trim().length === 0) {
    throw new Error('Model selection gatewayId must be a non-empty string')
  }
  if (typeof input.modelId !== 'string' || input.modelId.trim().length === 0) {
    throw new Error('Model selection modelId must be a non-empty string')
  }
  if (
    !Number.isSafeInteger(input.contextWindow)
    || (input.contextWindow as number) <= 0
  ) {
    throw new Error('Model selection contextWindow must be a positive safe integer')
  }
  if (
    typeof input.catalogRevision !== 'string'
    || input.catalogRevision.trim().length === 0
  ) {
    throw new Error('Model selection catalogRevision must be a non-empty string')
  }
  if (!Number.isSafeInteger(input.requestVersion) || (input.requestVersion as number) < 0) {
    throw new Error('Model selection requestVersion must be a non-negative safe integer')
  }
  if (
    input.threadId !== undefined
    && (typeof input.threadId !== 'string' || input.threadId.trim().length === 0)
  ) {
    throw new Error('Model selection threadId must be a non-empty string')
  }
  return value as AgentModelSelectionApplyPayload
}

function validateListThreadsParams(
  value: unknown,
): { archived?: boolean; searchTerm?: string } | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object') {
    throw new Error('listCodexThreads params must be an object')
  }
  const v = value as Record<string, unknown>
  const out: { archived?: boolean; searchTerm?: string } = {}
  if (v.archived !== undefined) {
    if (typeof v.archived !== 'boolean') throw new Error('listCodexThreads archived must be a boolean')
    out.archived = v.archived
  }
  if (v.searchTerm !== undefined) {
    if (typeof v.searchTerm !== 'string') throw new Error('listCodexThreads searchTerm must be a string')
    out.searchTerm = v.searchTerm
  }
  return out
}

const ALLOWED_EXTRA_VALUE_TYPES = new Set(['string', 'boolean', 'number'])

function validateExtraTopLevelConfig(value: unknown): Record<string, string | boolean | number> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('extraTopLevelConfig must be an object of scalar values')
  }
  const result: Record<string, string | boolean | number> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
      throw new Error(`extraTopLevelConfig key "${key}" is not a valid TOML key`)
    }
    if (!ALLOWED_EXTRA_VALUE_TYPES.has(typeof raw)) {
      throw new Error(
        `extraTopLevelConfig value for "${key}" must be string|boolean|number`,
      )
    }
    result[key] = raw as string | boolean | number
  }
  return result
}

function validateCustomProviderInput(value: unknown): {
  id?: string
  name: string
  baseUrl: string
  envKey: string
  model?: string
  reasoningEffort?: string
  verbosity?: string
  requiresOpenaiAuth?: boolean
  extraTopLevelConfig?: Record<string, string | boolean | number>
  description?: string
} {
  if (!value || typeof value !== 'object') {
    throw new Error('Custom provider input must be an object')
  }
  const v = value as Record<string, unknown>
  if (typeof v.name !== 'string' || v.name.trim().length === 0) {
    throw new Error('Custom provider name must be a non-empty string')
  }
  if (typeof v.baseUrl !== 'string' || v.baseUrl.trim().length === 0) {
    throw new Error('Custom provider baseUrl must be a non-empty string')
  }
  return {
    name: v.name.trim(),
    baseUrl: v.baseUrl.trim(),
    envKey: typeof v.envKey === 'string' && v.envKey.trim() ? v.envKey.trim() : 'OPENAI_API_KEY',
    ...(typeof v.id === 'string' && v.id.trim() ? { id: v.id.trim() } : {}),
    ...(typeof v.model === 'string' && v.model ? { model: v.model } : {}),
    ...(typeof v.reasoningEffort === 'string' && v.reasoningEffort
      ? { reasoningEffort: v.reasoningEffort }
      : {}),
    ...(typeof v.verbosity === 'string' && v.verbosity ? { verbosity: v.verbosity } : {}),
    ...(typeof v.requiresOpenaiAuth === 'boolean'
      ? { requiresOpenaiAuth: v.requiresOpenaiAuth }
      : {}),
    ...(typeof v.description === 'string' && v.description ? { description: v.description } : {}),
    ...(v.extraTopLevelConfig !== undefined
      ? { extraTopLevelConfig: validateExtraTopLevelConfig(v.extraTopLevelConfig) ?? {} }
      : {}),
  }
}

function validateCustomProviderPatch(value: unknown): {
  name?: string
  baseUrl?: string
  envKey?: string
  model?: string
  reasoningEffort?: string
  verbosity?: string
  requiresOpenaiAuth?: boolean
  extraTopLevelConfig?: Record<string, string | boolean | number>
  description?: string
} {
  if (!value || typeof value !== 'object') {
    throw new Error('Custom provider patch must be an object')
  }
  const v = value as Record<string, unknown>
  const out: ReturnType<typeof validateCustomProviderPatch> = {}
  if (v.name !== undefined) {
    if (typeof v.name !== 'string' || v.name.trim().length === 0) {
      throw new Error('Custom provider name must be a non-empty string')
    }
    out.name = v.name.trim()
  }
  if (v.baseUrl !== undefined) {
    if (typeof v.baseUrl !== 'string' || v.baseUrl.trim().length === 0) {
      throw new Error('Custom provider baseUrl must be a non-empty string')
    }
    out.baseUrl = v.baseUrl.trim()
  }
  if (v.envKey !== undefined) {
    if (typeof v.envKey !== 'string') throw new Error('Custom provider envKey must be a string')
    out.envKey = v.envKey
  }
  if (v.model !== undefined) {
    if (typeof v.model !== 'string') throw new Error('Custom provider model must be a string')
    out.model = v.model
  }
  if (v.reasoningEffort !== undefined) {
    if (typeof v.reasoningEffort !== 'string') {
      throw new Error('Custom provider reasoningEffort must be a string')
    }
    out.reasoningEffort = v.reasoningEffort
  }
  if (v.verbosity !== undefined) {
    if (typeof v.verbosity !== 'string') {
      throw new Error('Custom provider verbosity must be a string')
    }
    out.verbosity = v.verbosity
  }
  if (v.requiresOpenaiAuth !== undefined) {
    if (typeof v.requiresOpenaiAuth !== 'boolean') {
      throw new Error('Custom provider requiresOpenaiAuth must be a boolean')
    }
    out.requiresOpenaiAuth = v.requiresOpenaiAuth
  }
  if (v.description !== undefined) {
    if (typeof v.description !== 'string') {
      throw new Error('Custom provider description must be a string')
    }
    out.description = v.description
  }
  if (v.extraTopLevelConfig !== undefined) {
    out.extraTopLevelConfig = validateExtraTopLevelConfig(v.extraTopLevelConfig) ?? {}
  }
  return out
}
