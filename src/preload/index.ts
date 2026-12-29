// src/preload/index.ts - 预加载脚本，暴露安全的 API 给渲染进程
//
// V16.3 安全审计通过:
// ✅ 使用 contextBridge.exposeInMainWorld 暴露 API
// ✅ 不直接暴露 ipcRenderer，只暴露特定方法
// ✅ 使用 IPC_CHANNELS 常量集中管理通道名
// ✅ safeOn 函数验证通道是否在允许列表中
// ✅ 所有方法使用 ipcRenderer.invoke 进行请求-响应通信
//
import { ipcRenderer, IpcRendererEvent, webUtils } from 'electron'
import type { AssetStorageRegion } from '../shared/assetStorageRegion'
import type { ExternalMcpSnapshot } from '../shared/externalMcp'
import type {
  DisplayPreferencesPatch,
  DisplayPreferencesSnapshot,
  ZoomStepDirection,
} from '../shared/displayPreferences'
import type {
  SplitSubmitPayload,
  SplitConfig,
  SplitProgressEvent,
  SplitFinishedEvent,
  SplitFailedEvent,
  CredentialState,
} from '../types/storyboardSplit'
import type {
  EraseSubmitPayload,
  EraseConfig,
  EraseProgressEvent,
  EraseFinishedEvent,
  EraseFailedEvent,
  EraseProbeResult,
} from '../types/smartErase'
import type {
  AgentApiResult,
  AgentCancelPayload,
  AgentCollaborationCapabilitiesResult,
  AgentCollaborationModeUpdatePayload,
  AgentCollaborationModeUpdateResult,
  AgentModelContextApplyPayload,
  AgentModelContextApplyResult,
  AgentModelContextSnapshotResult,
  AgentModelSelectionApplyPayload,
  AgentModelSelectionApplyResult,
  AgentModelSelectionRecoveryResult,
  AgentModelSettingsCatalogResult,
  AgentProviderMutationResult,
  AgentSendMessagePayload,
  AgentSendMessageResult,
  AgentThreadBranchResult,
  AgentStreamEvent,
  AgentThreadSummary,
  AgentToolRequest,
  AgentToolResponse,
  ImageTaskUpdate,
  AgentApprovalResolved,
  CodexApprovalRequest,
  CodexApprovalResponse,
  CodexAuditLogEntry,
  CodexMcpSummary,
  CodexSessionConfig,
  CodexSessionStatus,
  CodexSkillInput,
  CodexSkillListItem,
  CodexSkillsSummary,
  CodexThreadDetail,
  CodexThreadSummary,
  DoctorReport,
} from '../types/agent'
import type {
  MarketplaceAdoptExistingResult,
  MarketplaceFetchCatalogResult,
  MarketplaceGetPathsResult,
  MarketplaceInstallResult,
  MarketplaceListInstalledResult,
  MarketplaceUninstallResult,
  PluginFetchCatalogResult,
  PluginInstallResult,
  PluginListInstalledResult,
  PluginUninstallResult,
} from '../types/marketplace'
import type { PetsApi, PetsListCustomResult } from '../types/pets'
import type {
  VoiceApi,
  VoiceEnsureAsrModelResult,
  VoiceModelProgress,
  VoiceRealtimeMessage,
  VoiceRealtimeModel,
  VoiceRealtimeOpenResult,
} from '../types/voice'
import type {
  PortraitOverlayMutation,
  PortraitOverlayState,
  SeedanceCancelResult,
  SeedanceTaskUpdate,
  VideoBillingSource,
} from '../types/seedance'
import type {
  VideoWorkbenchReconcileItem,
  VideoWorkbenchReconcileResult,
  VideoWorkbenchSubmitPayload,
  VideoWorkbenchSubmitResult,
} from '../types/videoWorkbench'
import type {
  VideoBadcaseQueryResult,
  VideoBadcaseReportInput,
  VideoBadcaseReportResult,
} from '../types/videoBadcase'
import type {
  WorkbenchBackupGetData,
  WorkbenchBackupItem,
  WorkbenchBackupPutData,
  WorkbenchBackupPutInput,
  WorkbenchBackupRemoveData,
  WorkbenchBackupResult,
  WorkbenchBackupTrashItem,
  WorkbenchBackupVersion,
} from '../types/workbenchBackup'
import type {
  AppsListParams,
  AppsListResponse,
  ExternalAgentConfigDetectParams,
  ExternalAgentConfigDetectResponse,
  ExternalAgentConfigImportResponse,
  ExternalAgentConfigMigrationItem,
  MarketplaceAddParams,
  MarketplaceAddResponse,
  MarketplaceRemoveResponse,
  MarketplaceUpgradeResponse,
  PluginInstallParams,
  PluginInstallResponse,
  PluginInstalledParams,
  PluginInstalledResponse,
  PluginListParams,
  PluginListResponse,
  PluginReadParams,
  PluginReadResponse,
} from '../types/codexPlugins'
import type { GoalRpcResult, ThreadGoal, ThreadGoalStatus } from '../types/codexGoals'
import type { IpcResponse } from '../types/index'
// `window.electronAPI.agent` 的契约现在住在 `src/types/agentApi.ts`,渲染层同吃
// 一份(见那边的文件头注释)。preload 只负责实现它。
import type {
  AgentApi,
  AgentGoalEvent,
  AgentMcpStatusEvent,
  CodexCustomProviderInput,
  CodexGatewaySnapshotResponse,
  CodexProviderMutationResponse,
  CodexProviderRecord,
} from '../types/agentApi'
// 同理:`window.electronAPI.portraitLibrary` 的契约住在 `src/types/portraitApi.ts`。
import type { PortraitLibraryApi } from '../types/portraitApi'
// 同理:`window.electronAPI.auth` 的契约住在 `src/types/authApi.ts`。
import type {
  AccountBalance,
  AccountOrganization,
  AuthLoginResult,
  AuthState,
  BillingPoolRef,
  PaymentConfig,
  QuotaRpc,
  RechargeOrder,
  RechargeOrderCreated,
  RechargeTarget,
  UsageLogPage,
  UsageModelSummary,
  UsageQuery,
} from '../types/authApi'

// ==================== IPC 通道常量 ====================
// 集中管理所有 IPC 通道，便于类型检查和维护

const IPC_CHANNELS = {
  // 存储相关
  STORAGE: {
    SAVE_IMAGE: 'save-image',
    READ_IMAGE: 'read-image',
    DELETE_IMAGE: 'delete-image',
    GET_INFO: 'get-storage-info',
    SELECT_PATH: 'select-save-path',
    EXPORT_IMAGE: 'export-image',
    OPEN_PATH: 'open-path'
  },
  // 历史记录相关
  HISTORY: {
    LOAD: 'load-history',
    SAVE: 'save-history'
  },
  // 页面状态相关
  PAGE_STATE: {
    SAVE: 'save-page-state',
    LOAD: 'load-page-state',
    CLEAR: 'clear-page-state',
    CLEAR_ALL: 'clear-all-page-states',
    GET_IDS: 'get-saved-page-ids'
  },
  // 缓存相关
  CACHE: {
    CLEAR_WEB: 'clear-web-cache',
    GET_SIZE: 'get-cache-size'
  },
  // 模板相关
  TEMPLATE: {
    SAVE: 'save-template',
    SAVE_OVERRIDE: 'save-template-override',
    LOAD_CUSTOM: 'load-custom-templates',
    LOAD_OVERRIDES: 'load-template-overrides',
    DELETE: 'delete-template',
    RESET_OVERRIDE: 'reset-template-override',
    EXPORT: 'export-templates',
    IMPORT: 'import-templates'
  },
  // 图库相关
  GALLERY: {
    SAVE: 'save-custom-gallery',
    LOAD: 'load-custom-gallery',
    DELETE_IMAGE: 'delete-custom-gallery-image',
    ADD_IMAGE: 'add-custom-gallery-image',
    GET_PATH: 'get-custom-gallery-path'
  },
  // 更新相关
  UPDATE: {
    CHECK: 'check-for-update',
    DOWNLOAD: 'download-update',
    INSTALL: 'install-update',
    GET_VERSION: 'get-app-version'
  },
  // 更新事件通道
  UPDATE_EVENTS: [
    'updater:checking-for-update',
    'updater:update-available',
    'updater:update-not-available',
    'updater:download-progress',
    'updater:update-downloaded',
    'updater:update-error'
  ],
  // 系统主题事件
  SYSTEM: {
    NATIVE_THEME_CHANGED: 'native-theme-changed'
  },
  // 显示比例 / 字号 / 顶部横幅偏好
  DISPLAY: {
    GET_PREFERENCES: 'display:get-preferences',
    SET_PREFERENCES: 'display:set-preferences',
    STEP_ZOOM: 'display:step-zoom',
    CHANGED: 'display:changed',
  },
  DISPLAY_EVENTS: ['display:changed'] as const,
  // AI Skills
  SKILLS: {
    LOAD_ALL: 'load-skills',
    SAVE: 'save-skill',
    OPEN_FOLDER: 'open-skills-folder',
  },
  // Skill Marketplace (catalog hosted on Tencent COS, see
  // scripts/upload-skills-to-cos.mjs + src/main/marketplace/)
  MARKETPLACE: {
    FETCH_CATALOG: 'marketplace:fetch-catalog',
    INSTALL: 'marketplace:install',
    UNINSTALL: 'marketplace:uninstall',
    LIST_INSTALLED: 'marketplace:list-installed',
    ADOPT_EXISTING: 'marketplace:adopt-existing',
    GET_PATHS: 'marketplace:get-paths',
  },
  // Plugin Marketplace (one-click skill bundles, see
  // scripts/upload-plugins-to-cos.mjs + src/main/marketplace/)
  PLUGIN_MARKETPLACE: {
    FETCH_CATALOG: 'plugin-marketplace:fetch-catalog',
    INSTALL: 'plugin-marketplace:install',
    UNINSTALL: 'plugin-marketplace:uninstall',
    LIST_INSTALLED: 'plugin-marketplace:list-installed',
  },
  // 用户自装宠物(<CODEX_HOME>/pets,见 src/main/pets/)
  PETS: {
    LIST_CUSTOM: 'pets:list-custom',
    OPEN_FOLDER: 'pets:open-folder',
  },
  // 语音输入 / 朗读(见 src/main/voice/)
  VOICE: {
    ENSURE_ASR_MODEL: 'voice:ensure-asr-model',
    ASR_MODEL_PROGRESS: 'voice:asr-model-progress',
    REALTIME_OPEN: 'voice:realtime-open',
    REALTIME_SEND: 'voice:realtime-send',
    REALTIME_CLOSE: 'voice:realtime-close',
    REALTIME_MESSAGE: 'voice:realtime-message',
  },
  // 宫格拆图
  STORYBOARD_SPLIT: {
    SUBMIT: 'storyboard-split:submit',
    CANCEL: 'storyboard-split:cancel',
    GET_CONFIG: 'storyboard-split:get-config',
    SET_CREDENTIALS: 'storyboard-split:set-credentials',
    SET_DEFAULTS: 'storyboard-split:set-defaults',
    DELETE_REMOTE: 'storyboard-split:delete-remote',
  },
  STORYBOARD_SPLIT_EVENTS: [
    'storyboard-split:progress',
    'storyboard-split:finished',
    'storyboard-split:failed',
  ] as const,
  // 智能去字幕
  SMART_ERASE: {
    SUBMIT: 'smart-erase:submit',
    CANCEL: 'smart-erase:cancel',
    GET_CONFIG: 'smart-erase:get-config',
    SET_CREDENTIALS: 'smart-erase:set-credentials',
    DELETE_REMOTE: 'smart-erase:delete-remote',
    DOWNLOAD_FILE: 'smart-erase:download-file',
  },
  SMART_ERASE_EVENTS: [
    'erase:progress',
    'erase:finished',
    'erase:failed',
  ] as const,
  // Codex Agent
  AGENT: {
    SEND_MESSAGE: 'agent:send-message',
    STEER: 'agent:turn-steer',
    CANCEL: 'agent:cancel',
    LIST_THREADS: 'agent:list-threads',
    LOAD_THREAD: 'agent:load-thread',
    UPLOAD_ATTACHMENTS: 'agent:upload-attachments',
    TOOL_RESPONSE: 'agent:tool-response',
    IMAGE_TASK_UPDATE: 'image:task-update',
    CANVAS_SUBMIT_EDIT_REQUEST: 'canvas:submit-edit-request',
    CANVAS_EDIT_QUEUE_STATUS: 'canvas:edit-queue-status',
    SET_API_KEY: 'agent:set-api-key',
    TEST_CONNECTION: 'agent:test-connection',
    GET_SESSION_STATUS: 'agent:get-session-status',
    SET_SESSION_CONFIG: 'agent:set-session-config',
    RESET_SESSION_CONFIG: 'agent:reset-session-config',
    SET_ALLOWED_ROOTS: 'agent:set-allowed-roots',
    RESPOND_APPROVAL: 'agent:respond-approval',
    GET_MCP_SUMMARY: 'agent:get-mcp-summary',
    GET_SKILLS_SUMMARY: 'agent:get-skills-summary',
    LIST_SKILLS: 'agent:list-skills',
    GET_SKILL_DETAIL: 'agent:get-skill-detail',
    SAVE_SKILL: 'agent:save-skill',
    DELETE_SKILL: 'agent:delete-skill',
    OPEN_SKILLS_ROOT: 'agent:open-skills-root',
    GET_WORKSPACE_LOGS: 'agent:get-workspace-logs',
    RESTART_CODEX: 'agent:restart-codex',
    LIST_CODEX_THREADS: 'agent:list-codex-threads',
    READ_CODEX_THREAD: 'agent:read-codex-thread',
    FORK_CODEX_THREAD: 'agent:fork-codex-thread',
    THREAD_BRANCH_BEFORE_MESSAGE: 'agent:thread-branch-before-message',
    ARCHIVE_CODEX_THREAD: 'agent:archive-codex-thread',
    UNARCHIVE_CODEX_THREAD: 'agent:unarchive-codex-thread',
    CODEX_DOCTOR: 'agent:codex-doctor',
    MCP_LIST_SERVERS: 'agent:mcp-list-servers',
    MCP_BATCH_WRITE: 'agent:mcp-batch-write',
    MCP_WRITE_VALUE: 'agent:mcp-write-value',
    MCP_RELOAD: 'agent:mcp-reload',
    MCP_OAUTH_LOGIN: 'agent:mcp-oauth-login',
    MCP_READ_CONFIG: 'agent:mcp-read-config',
    MCP_READ_RAW_CONFIG: 'agent:mcp-read-raw-config',
    MCP_STATUS_SNAPSHOT: 'agent:mcp-status-snapshot',
    GOAL_SET: 'agent:goal-set',
    GOAL_GET: 'agent:goal-get',
    GOAL_CLEAR: 'agent:goal-clear',
    COMPACT_START: 'agent:compact-start',
    MEMORY_MODE_SET: 'agent:memory-mode-set',
    MEMORY_MODE_DECLARE: 'agent:memory-mode-declare',
    MEMORY_RESET: 'agent:memory-reset',
    COLLABORATION_CAPABILITIES: 'agent:collaboration-capabilities',
    COLLABORATION_UPDATE: 'agent:collaboration-update',
    MODEL_SETTINGS_CATALOG: 'agent:model-settings-catalog',
    MODEL_CONTEXT_GET: 'agent:model-context-get',
    MODEL_CONTEXT_APPLY: 'agent:model-context-apply',
    MODEL_SELECTION_APPLY: 'agent:model-selection-apply',
    MODEL_SELECTION_RECOVER: 'agent:model-selection-recover',
    PLUGIN_LIST: 'agent:plugin-list',
    PLUGIN_INSTALLED: 'agent:plugin-installed',
    PLUGIN_READ: 'agent:plugin-read',
    PLUGIN_INSTALL: 'agent:plugin-install',
    PLUGIN_UNINSTALL: 'agent:plugin-uninstall',
    MARKETPLACE_ADD: 'agent:marketplace-add',
    MARKETPLACE_REMOVE: 'agent:marketplace-remove',
    MARKETPLACE_UPGRADE: 'agent:marketplace-upgrade',
    APPS_LIST: 'agent:apps-list',
    EXT_AGENT_DETECT: 'agent:ext-agent-detect',
    EXT_AGENT_IMPORT: 'agent:ext-agent-import',
    DOCKER_GW_CHECK: 'agent:docker-gw-check',
    DOCKER_GW_FIX: 'agent:docker-gw-fix',
    DOCKER_GW_STATUS: 'agent:docker-gw-status',
    DOCKER_GW_STOP: 'agent:docker-gw-stop',
    OPEN_THREAD: 'agent:open-thread',
    RENAME_THREAD: 'agent:rename-thread',
    SET_THREAD_PINNED: 'agent:set-thread-pinned',
    FORK_THREAD: 'agent:fork-thread',
    DELETE_THREAD: 'agent:delete-thread',
    GET_PROVIDERS: 'agent:get-providers',
    SET_ACTIVE_PROVIDER: 'agent:set-active-provider',
    SET_PROVIDER_API_KEY: 'agent:set-provider-api-key',
    SET_CUSTOM_GATEWAY: 'agent:set-custom-gateway',
    GET_GATEWAYS: 'agent:get-gateways',
    SET_ACTIVE_GATEWAY: 'agent:set-active-gateway',
    SET_GATEWAY_API_KEY: 'agent:set-gateway-api-key',
    ADD_CUSTOM_PROVIDER: 'agent:add-custom-provider',
    UPDATE_CUSTOM_PROVIDER: 'agent:update-custom-provider',
    REMOVE_CUSTOM_PROVIDER: 'agent:remove-custom-provider',
  },
  AGENT_EVENTS: [
    'agent:event',
    'agent:tool-request',
    'agent:approval-request',
    // 服务端自行解决/清理了待决审批（turn 开始/完成/被打断都会触发）——渲染层据此
    // 撤下卡片，否则会留下一张点了也没用的死卡。
    'agent:approval-resolved',
  ] as const,
  AGENT_MCP_EVENTS: ['agent:mcp-status'] as const,
  AGENT_GOAL_EVENTS: ['agent:goal'] as const,
  // 桌面端浏览器登录
  AUTH: {
    GET_STATE: 'auth:get-state',
    START_LOGIN: 'auth:start-login',
    CANCEL_LOGIN: 'auth:cancel-login',
    SUBMIT_CODE: 'auth:submit-code',
    LOGOUT: 'auth:logout',
    GET_ORGANIZATIONS: 'auth:get-organizations',
    GET_BALANCE: 'auth:get-balance',
    GET_QUOTA: 'auth:get-quota',
    GET_PAYMENT_CONFIG: 'auth:get-payment-config',
    GET_USAGE_LOGS: 'auth:get-usage-logs',
    GET_USAGE_SUMMARY: 'auth:get-usage-summary',
    CREATE_RECHARGE_ORDER: 'auth:create-recharge-order',
    GET_RECHARGE_ORDER: 'auth:get-recharge-order',
    SET_BILLING_POOL: 'auth:set-billing-pool',
    CLEAR_BILLING_POOL: 'auth:clear-billing-pool',
  },
  AUTH_EVENTS: ['auth:state-changed', 'auth:login-result', 'auth:balance-stale'] as const,
  // Shell helpers (clipboard / save dialog)
  SHELL: {
    COPY_IMAGE: 'shell:copy-image',
    SAVE_AS: 'shell:save-as',
    SHOW_ITEM_IN_FOLDER: 'shell:show-item-in-folder',
    OPEN_EXTERNAL: 'shell:open-external',
  },
  FILE_EXPLORER: {
    READ_TEXT: 'fs:read-text',
    READ_BINARY: 'fs:read-binary',
    WRITE_TEXT: 'fs:write-text',
    LIST_DIR: 'fs:list-dir',
    STAT: 'fs:stat',
    TRASH: 'fs:trash',
    RENAME: 'fs:rename',
    CREATE_FILE: 'fs:create-file',
    CREATE_FOLDER: 'fs:create-folder',
    COPY: 'fs:copy',
    IMPORT_EXTERNAL: 'fs:import-external',
    MOVE: 'fs:move',
    OPEN_IN_TERMINAL: 'fs:open-in-terminal',
    PICK_FOLDER: 'workspace:pick-folder',
    WATCH_START: 'fs:watch-start',
    WATCH_STOP: 'fs:watch-stop',
    WATCH_EVENT: 'fs:watch-event',
  },
  ATTACHMENTS: {
    LIST_TREE: 'attachments:list-tree',
    CHANGED: 'attachments:changed',
    READ_THUMB: 'attachments:read-thumb',
    // Persist a renderer-produced image (e.g. a codex `generate_image` result)
    // into the watched uploads dir so it shows in the ATTACHMENTS file panel.
    SAVE: 'attachments:save',
    // Same as SAVE but the renderer hands a remote http(s) URL instead of bytes.
    // The MAIN process downloads it (Node fetch → no browser CORS) and ingests,
    // so URL-returning image/video channels (whose COS/OSS links omit
    // Access-Control-Allow-Origin) can still be saved to local paths.
    SAVE_FROM_URL: 'attachments:save-from-url',
    // Stream a local reference image to COS and hand back a submittable URL,
    // so MCP `generate_image` matches what the UI has always done (原图直传
    // 云端). See main/file-explorer/refImageResolveIpc.ts.
    RESOLVE_REF_IMAGE: 'media:resolve-ref-image',
    // Same, but the whitelist also admits video/audio — the video workbench
    // pre-uploads all three reference kinds the moment they're dropped, so the
    // upload happens while the user is still writing the prompt instead of
    // after they hit generate.
    RESOLVE_REF_MEDIA: 'media:resolve-ref-media',
    // Health check for cached pre-upload URLs persisted on workbench materials:
    // is the local file unchanged (size+mtime) and is the COS object still
    // there (HEAD, own *.myqcloud.com only). See main/file-explorer/materialUploadVerify.ts.
    VERIFY_UPLOADED_MATERIALS: 'media:verify-uploaded-materials',
    // PR-A hot-path: resized JPEG thumbnails. See main/file-explorer/mediaThumbIpc.ts
    // for the size/security envelope. Renderer calls this by default; falls
    // through to READ_THUMB only when `useResolvedMediaSrc(..., { fullFidelity: true })`.
    MEDIA_THUMB: 'media:thumb',
    // Generate-once + persist a video bubble's still frame as a static COS
    // object (so chat never re-runs the billable 数据万象 snapshot per render).
    // See main/file-explorer/videoPosterIpc.ts.
    ENSURE_VIDEO_POSTER: 'media:ensure-video-poster',
  },
  // Restorable tldraw canvas checkpoints (gap-analysis §8/§9). The renderer
  // serialises with getSnapshot → JSON; these channels write/read/list that
  // JSON on disk (attachments:save is image/video only).
  CANVAS: {
    SAVE_CHECKPOINT: 'canvas:save-checkpoint',
    READ_CHECKPOINT: 'canvas:read-checkpoint',
    LIST_CHECKPOINTS: 'canvas:list-checkpoints',
  },
} as const

export interface CanvasCheckpointMeta {
  checkpointId: string
  name: string
  createdAt: string
  shapeCount: number
  path: string
}

// ==================== 类型定义 ====================

// IpcResponse 的权威定义在 `src/types/index.ts`(主进程侧也吃它)。这里原先有
// 一份逐字相同的副本,改成 re-export,免得两处各自漂移。
export type { IpcResponse }

export interface SaveImageResponse {
  success: boolean
  path?: string
  error?: string
}

export interface StorageInfo {
  imageCount: number
  totalSize: number
  storagePath: string
  isElectron?: boolean
}

export interface AddGalleryImageData {
  id: string
  name: string
  sourcePath: string
}

export interface AddGalleryImageResponse {
  success: boolean
  filename?: string
  path?: string
  error?: string
}

export interface ExportTemplatesResponse {
  success: boolean
  path?: string
  canceled?: boolean
  error?: string
}

export interface ImportTemplatesResponse {
  success: boolean
  imported?: { templates: number; overrides: number }
  canceled?: boolean
  error?: string
}

export type FileExplorerWatchEvent = {
  type: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'
  path: string
  mtime?: number
}

export type FileExplorerNode = {
  path: string
  name: string
  kind: 'file' | 'dir'
  source: 'workspace' | 'attachments'
  childrenLoaded: false
}

export type FileExplorerStat =
  | { ok: true; size: number; mime: string; mtime: number }
  | { ok: false; reason: string }

// Provider / Gateway 的 IPC DTO 也搬到了 `src/types/agentApi.ts` —— 渲染层的
// `useSettingsStore` 此前照抄了一份(注释还写着「redeclare it here instead of
// importing from preload」),现在两边同吃一份。
export type {
  CodexCustomProviderInput,
  CodexGatewaySnapshotResponse,
  CodexProviderMutationResponse,
  CodexProviderRecord,
}

export interface ElectronAPI {
  hy3d: import('../shared/hy3d').HyBridge
  /** 设置页「外部 MCP 接入」。 */
  mcpExternal: {
    get: () => Promise<ExternalMcpSnapshot>
    setEnabled: (enabled: boolean) => Promise<ExternalMcpSnapshot>
    regenerateToken: () => Promise<ExternalMcpSnapshot>
    copyConfig: () => Promise<{ ok: boolean }>
  }
  agentBrowser: import('../shared/agentBrowser').BrowserBridge
  isElectron: boolean
  // AI Skills
  loadSkills: () => Promise<Record<string, string>>
  saveSkill: (skillName: string, content: string) => Promise<IpcResponse>
  openSkillsFolder: () => Promise<IpcResponse<{ path: string }>>
  // Skill Marketplace
  marketplace: {
    fetchCatalog: (force?: boolean) => Promise<MarketplaceFetchCatalogResult>
    install: (skillName: string) => Promise<MarketplaceInstallResult>
    uninstall: (skillName: string) => Promise<MarketplaceUninstallResult>
    listInstalled: () => Promise<MarketplaceListInstalledResult>
    adoptExisting: () => Promise<MarketplaceAdoptExistingResult>
    getPaths: () => Promise<MarketplaceGetPathsResult>
  }
  // Plugin Marketplace (one-click skill bundles)
  pluginMarketplace: {
    fetchCatalog: (force?: boolean) => Promise<PluginFetchCatalogResult>
    install: (pluginName: string) => Promise<PluginInstallResult>
    uninstall: (pluginName: string) => Promise<PluginUninstallResult>
    listInstalled: () => Promise<PluginListInstalledResult>
  }
  pets: PetsApi
  voice: VoiceApi
  // Codex Agent。契约在 `src/types/agentApi.ts`,渲染层同吃一份 ——
  // 各 Section 手写 duck-type 子集的时代结束于此。
  agent: AgentApi
  // 平台人像库(走平台余额那条路;自填 Miau Key 模式没有人像库)。素材本身都在这里,
  // `seedance.*` 只剩任务回流与本地叠加层(改名 / 分组 / 隐藏)。
  portraitLibrary: PortraitLibraryApi
  auth: {
    getState: () => Promise<AuthState>
    startLogin: () => Promise<{ authorizeUrl: string; expiresIn: number }>
    cancelLogin: () => Promise<void>
    submitCode: (grantCode: string) => Promise<void>
    logout: () => Promise<void>
    onStateChanged: (handler: (state: AuthState) => void) => () => void
    onLoginResult: (handler: (result: AuthLoginResult) => void) => () => void
    /**
     * 「刚花过平台余额」。不带数值 —— 主进程手上没有权威余额,收到后自己走
     * `getBalance` 重拉,口径才与页面上其它地方一致。
     */
    onBalanceStale: (handler: () => void) => () => void
    // 额度查询。一律回 { ok, data } | { ok: false, error } 信封 —— 主进程刻意不裸抛,
    // 裸抛经 IPC 会丢掉后端的 error code,而 UI 要按 code 分支。
    getOrganizations: () => Promise<QuotaRpc<AccountOrganization[]>>
    getBalance: (
      projectId: number,
      producerProjectId?: number,
    ) => Promise<QuotaRpc<AccountBalance>>
    getQuota: () => Promise<QuotaRpc<Record<string, unknown>>>
    getPaymentConfig: () => Promise<QuotaRpc<PaymentConfig>>
    // 用量明细。同一套信封 —— 主进程连「参数形状不对」都回信封(INVALID_QUERY),
    // 因为窄化失败与查询失败对 UI 是同一件事:显示一条带 code 的错误而不是空列表。
    getUsageLogs: (query: UsageQuery) => Promise<QuotaRpc<UsageLogPage>>
    getUsageSummary: (query: UsageQuery) => Promise<QuotaRpc<UsageModelSummary[]>>
    // 原生充值三步的第一步与第三步。第二步是渲染层拿 `payUrl` 调
    // `shell.openExternal` —— 应用内导航会被 `will-navigate` 静默拦下。
    createRechargeOrder: (
      amountCny: number,
      target: RechargeTarget,
      subject?: string,
    ) => Promise<QuotaRpc<RechargeOrderCreated>>
    getRechargeOrder: (outTradeNo: string) => Promise<QuotaRpc<RechargeOrder>>
    // 平台计费池的开关。**这里没有、也不会有取 token 的方法** —— 渲染层只需要知道
    // 「平台计费此刻可不可用」;那枚凭据永不过期、泄漏后无法单独吊销,而渲染层是
    // nodeIntegration 环境,递过去一次就是永久交出去。
    //
    // `ready` 为 true 才代表凭据真的到手了:主进程是先取凭据、成功了才置 active。
    // 失败时回的是带 code 的信封(NOT_LOGGED_IN / 余额类 / 权限类,三种引导不同)。
    setBillingPool: (pool: BillingPoolRef) => Promise<QuotaRpc<{ ready: boolean }>>
    clearBillingPool: () => Promise<QuotaRpc<null>>
  }
  // Shell helpers (clipboard / save dialog)
  shell: {
    copyImage: (uri: string) => Promise<IpcResponse>
    saveAs: (uri: string, suggestedName: string) => Promise<IpcResponse>
    showItemInFolder: (p: string) => Promise<void>
    openExternal: (url: string) => Promise<IpcResponse>
  }
  // 界面比例（Electron 原生缩放）/ 正文字号 / 顶部横幅偏好
  display: {
    getPreferences: () => Promise<DisplayPreferencesSnapshot>
    setPreferences: (patch: DisplayPreferencesPatch) => Promise<DisplayPreferencesSnapshot>
    stepZoom: (direction: ZoomStepDirection) => Promise<DisplayPreferencesSnapshot>
    onChanged: (handler: (snapshot: DisplayPreferencesSnapshot) => void) => () => void
  }
  // 音频作品库存储(AudioPage):方案 A 本地文件 + 方案 B COS 桶备份
  audioHistory: {
    save: (base64: string, format: string) => Promise<
      { success: true; filePath: string } | { success: false; error: string }
    >
    read: (filePath: string) => Promise<
      { success: true; base64: string } | { success: false; error: string }
    >
    delete: (filePath: string) => Promise<{ success: true } | { success: false; error: string }>
    uploadCos: (base64: string, format: string) => Promise<
      { success: true; url: string; key: string } | { success: false; error: string }
    >
  }
  // Tencent COS uploads for renderer-side flows (image history, etc.).
  // Routed through the main process so the COS SecretId/SecretKey never
  // leak into renderer-land. Bucket selection is determined by the IPC
  // handler — `uploadImageHistory` always targets the image-master bucket
  // (separate from storyboardSplit/smartErase).
  cos: {
    uploadImageHistory: (
      base64: string,
      mimeType: string,
      metadata?: Record<string, unknown>,
    ) => Promise<
      | { success: true; url: string; key: string }
      | { success: false; error: string }
    >
    /** await 版:直接拿回 COS URL,给「生成完立刻要显示」的一次性流程用。 */
    uploadImageFromUrl: (
      sourceUrl: string,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) => Promise<
      | { success: true; url: string; key: string }
      | { success: false; error: string }
    >
    /**
     * 真 fire-and-forget: 立即入队, IPC 立刻 resolve。
     * 实际上传完成后, main 进程通过 `onUploadResult` 推回结果。
     */
    enqueueUploadFromUrl: (
      requestId: string,
      sourceUrl: string,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) => Promise<{ queued: true } | { queued: false; error: string }>
    /**
     * 字节版 fire-and-forget 入队 (P0 闪退修复 2026-07-09)。
     * 渲染端传 ArrayBuffer(结构化克隆原始字节), 避免 40MB 级 base64
     * 字符串跨 IPC 在两侧 V8 堆各驻留一份。结果走 onUploadResult 事件。
     */
    enqueueUploadBytes: (
      requestId: string,
      bytes: ArrayBuffer,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) => Promise<{ queued: true } | { queued: false; error: string }>
    /** 两个 enqueue 通道的统一回流口;返回值是取消订阅函数。 */
    onUploadResult: (
      cb: (
        result:
          // localPath (2026-07-09): 主进程上传前先把字节落到
          // userData/generated-images 的本地副本路径; 写盘失败时缺省。
          | { requestId: string; success: true; url: string; key: string; localPath?: string }
          | { requestId: string; success: false; error: string; localPath?: string },
      ) => void,
    ) => () => void
    /** 读取当前资产与商城存储线路 (`'cos-cn'` 国内 COS / `'r2-global'` 国外 R2)。 */
    getAssetStorageRegion: () => Promise<{ region: AssetStorageRegion }>
    /** 切换并持久化资产与商城存储线路, 立即对后续上传与商城拉取生效。 */
    setAssetStorageRegion: (
      region: AssetStorageRegion,
    ) => Promise<
      | { ok: true; changed: boolean; region: AssetStorageRegion }
      | { ok: false; error: string }
    >
  }
  // Seedance 视频生成（codex `generate_video` 工具）。经 Miau 网关提交(平台余额 /
  // 自填 Miau Key),任务进度经 `seedance:task-update` 推送驱动聊天气泡。
  seedance: {
    onTaskUpdate: (cb: (update: SeedanceTaskUpdate) => void) => () => void
    /** 人像库本地叠加层（改名/分组/隐藏）：主进程单一真相源，与 MCP agent 共享。 */
    getOverlay: () => Promise<PortraitOverlayState>
    mutateOverlay: (mutation: PortraitOverlayMutation) => Promise<PortraitOverlayState>
    onOverlayChanged: (cb: (state: PortraitOverlayState) => void) => () => void
  }
  // 「生成视频」工作台：提交复用 Seedance 生成链路（buildContent → 提交 →
  // 后台轮询 → 本地落盘 + COS），进度经 seedance.onTaskUpdate 回流。
  videoWorkbench: {
    submit: (payload: VideoWorkbenchSubmitPayload) => Promise<VideoWorkbenchSubmitResult>
    /** 取消/放弃任务。`billed` 如实反映上游是否仍会计费（running 无法真取消）。 */
    cancel: (taskId: string) => Promise<SeedanceCancelResult>
    /** 启动时把进行中的 taskId 交回主进程重新接管并恢复轮询。 */
    reconcile: (items: VideoWorkbenchReconcileItem[]) => Promise<VideoWorkbenchReconcileResult[]>
    /**
     * 把「默认上传人像库」总闸的当前值镜像给主进程。工作台自己的提交是随载荷
     * 带的,这份镜像只服务 agent 那条 generate_video —— 它没有载荷可带。
     * 单向通知,没有回执可等。
     */
    setAutoImportPortrait: (enabled: boolean) => void
    /**
     * 手动「重新保存」:拿卡片上还留着的上游地址再抓一次字节落盘。
     * **不重新生成、不花钱** —— 自动重试只覆盖到 21 分钟，而地址还能用约一天。
     */
    repersist: (payload: {
      videoUrl?: string
      /** 纯音频的 https 地址或 data URL。没有视频地址时走音频落盘。 */
      audioUrl?: string
      /** 上游只回了裸 base64 时用。 */
      audioBase64?: string
      model?: string
      taskId?: string
      threadId?: string
    })
      => Promise<{ ok: boolean; localPath?: string; remoteUrl?: string; error?: string }>
    /**
     * 工程文件 `*.catwb.json` 的文件 IO。解析/校验在渲染端(projectFile.ts),这里只管
     * 默认路径、系统对话框、原子写、带 50 MB 闸的读。
     */
    projectFile: {
      defaultPath: (name: string) => Promise<{ path: string; appVersion: string }>
      pickSavePath: (defaultPath: string) => Promise<{ path: string | null }>
      write: (path: string, json: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>
      pickOpen: () => Promise<{ path: string | null }>
      read: (path: string) => Promise<
        | { ok: true; path: string; text: string }
        | { ok: false; code: 'not-found' | 'not-project-file' | 'too-large' | 'io'; reason: string }
      >
    }
    /**
     * 效果问题反馈(火山方舟 Case 平台,Seedance 2.x):上报与查询处理进度。
     * 走网关、用主进程当前计费池的平台凭据,不扣费。`taskId` 是网关签发的 `task_…`。
     */
    badcase: {
      report: (input: VideoBadcaseReportInput) => Promise<VideoBadcaseReportResult>
      query: (taskId: string) => Promise<VideoBadcaseQueryResult>
    }
    /**
     * 云备份:把剧的工程文件按平台账号(JWT)存到服务端私有桶,换机 / 清缓存后可取回。
     * 返回 `{ ok, data } | { ok:false, code, message }`,不抛异常;不扣费。
     */
    cloudBackup: {
      list: () => Promise<WorkbenchBackupResult<{ items: WorkbenchBackupItem[] }>>
      put: (input: { dramaId: string } & WorkbenchBackupPutInput) => Promise<WorkbenchBackupResult<WorkbenchBackupPutData>>
      get: (dramaId: string, version?: string) => Promise<WorkbenchBackupResult<WorkbenchBackupGetData>>
      versions: (dramaId: string) => Promise<WorkbenchBackupResult<{ versions: WorkbenchBackupVersion[] }>>
      /** 默认移入云端回收站(最长保留 60 天);`permanent` = 立即硬删。 */
      remove: (dramaId: string, opts?: { permanent?: boolean }) => Promise<WorkbenchBackupResult<WorkbenchBackupRemoveData>>
      /** 云端回收站:列出 / 取回内容 / 恢复回云端 / 通知「本地已彻底删除」(云端保留期收紧为 30 天)/ 立即永久删除。 */
      trashList: () => Promise<WorkbenchBackupResult<{ items: WorkbenchBackupTrashItem[] }>>
      trashGet: (trashId: string, version?: string) => Promise<WorkbenchBackupResult<WorkbenchBackupGetData>>
      trashRestore: (trashId: string) => Promise<WorkbenchBackupResult<{ dramaId: string; version: string }>>
      trashConfirm: (trashId: string) => Promise<WorkbenchBackupResult<{ purgeAfter: number }>>
      trashPurge: (trashId: string) => Promise<WorkbenchBackupResult<{ removed: number }>>
    }
  }
  fs: {
    readText: (p: string) => Promise<{ content: string; mtime: number }>
    readBinary: (p: string) => Promise<{ ok: true; base64: string; mime: string } | { ok: false; reason: string }>
    writeText: (p: string, content: string) => Promise<{ mtime: number }>
    listDir: (p: string) => Promise<FileExplorerNode[]>
    stat: (p: string) => Promise<FileExplorerStat>
    trash: (p: string) => Promise<{ ok: true } | { ok: false; reason: string }>
    rename: (oldPath: string, newName: string) => Promise<{ ok: true; newPath: string } | { ok: false; reason: string }>
    createFile: (parentDir: string, name: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>
    createFolder: (parentDir: string, name: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>
    copy: (sources: string[], destDir: string) => Promise<{ ok: true; written: string[] } | { ok: false; reason: string }>
    importExternal: (sources: string[], destDir: string) => Promise<
      { ok: true; written: string[] } | { ok: false; reason: string; written?: string[] }
    >
    move: (sources: string[], destDir: string) => Promise<{ ok: true; written: string[] } | { ok: false; reason: string }>
    openInTerminal: (p: string) => Promise<{ ok: true } | { ok: false; reason: string }>
    pickFolder: () => Promise<string | null>
    watchStart: (p: string) => Promise<void>
    watchStop: (p: string) => Promise<void>
    onWatchEvent: (cb: (e: FileExplorerWatchEvent) => void) => () => void
  }
  attachments: {
    listTree: () => Promise<FileExplorerNode[]>
    onChanged: (cb: () => void) => () => void
    /**
     * Read an attachment file's bytes for thumbnail/lightbox rendering.
     * Unlike `fs.readBinary` this channel has no workspace allowed-roots
     * gate — instead it enforces a mime+size whitelist (image/video/audio,
     * ≤100 MB). See main/file-explorer/attachmentsIpc.ts for the rationale.
     */
    readThumb: (
      p: string,
    ) => Promise<{ ok: true; base64: string; mime: string } | { ok: false; reason: string }>
    /**
     * Stream a local reference image to COS and return a submittable https URL.
     *
     * For MCP `generate_image` on URL channels (万相 / seedream / …): inlining a
     * multi-MB file as base64 bloats the request body and trips upstream's
     * ~1MB `url is too long` limit. The main side streams from disk, so the
     * bytes never enter this renderer's heap. Mirrors what the UI upload path
     * (`utils/refImageUpload`) has always done. Image mimes only.
     */
    resolveRefImage: (
      p: string,
    ) => Promise<{ ok: true; url: string } | { ok: false; reason: string }>
    /**
     * Same as `resolveRefImage`, but the whitelist also admits video and audio.
     *
     * For the video workbench's drop-time pre-upload: reference video is the
     * bulkiest material of the three, so moving its upload out of the gap
     * between "hit generate" and "task exists" is where most of the wait goes.
     *
     * The result is not guaranteed to be https — when COS is unreachable the
     * main side falls back to an inline data URL for small files. Callers that
     * specifically want a URL must check the scheme and treat a data URL as a
     * miss.
     */
    resolveRefMedia: (p: string) => Promise<
      | { ok: true; url: string; fingerprint?: { size: number; mtimeMs: number } }
      | { ok: false; reason: string }
    >
    /**
     * Health check for pre-upload URLs persisted on workbench materials.
     *
     * Result is index-aligned with `items`. `keep:false` means "drop the cached
     * URL and let submit re-upload from the local path" — it is the safe default
     * whenever the local file changed or cannot be proven unchanged. With
     * `checkRemote:false` only the local fingerprint is checked (cheap enough
     * for the whole board at startup); `true` additionally HEADs the COS object.
     */
    verifyUploadedMaterials: (args: {
      items: Array<{
        src: string
        uploadedUrl: string
        uploadedFrom?: { src: string; size?: number; mtimeMs?: number }
      }>
      checkRemote: boolean
    }) => Promise<
      Array<{
        keep: boolean
        local: 'same' | 'changed' | 'missing' | 'unverifiable'
        remote: 'alive' | 'dead' | 'unknown' | 'skipped'
      }>
    >
    /**
     * Resized-JPEG thumbnail hot path (PR-A of fix-codex-chat-image-attachment-lag).
     * Returns a small (~5–30 KB) JPEG sized so the longest edge is `size`
     * (default 256). SVGs pass through unchanged; videos are not supported
     * yet and return `{ ok: false; reason: 'video thumbnail not yet supported' }`
     * so the caller can fall back to `readThumb` for fullFidelity rendering.
     */
    readMediaThumb: (args: {
      path: string
      size?: number
    }) => Promise<
      | { ok: true; base64: string; mime: string; width?: number; height?: number }
      | { ok: false; reason: string }
    >
    /**
     * Generate-once + persist a COS video's still frame as a static sibling
     * object (`<videoKey>.poster.jpg`) and return its URL. The billable 数据万象
     * snapshot runs at most once per video (guarded by a COS HEAD check); every
     * later view references the plain poster object (no CI processing → no
     * recurring billing). No-op `{ ok:false }` for non-COS / local videos.
     */
    ensureVideoPoster: (
      videoUrl: string,
    ) => Promise<
      | { ok: true; posterUrl: string; generated: boolean }
      | { ok: false; reason: string }
    >
    /**
     * Persist a renderer-produced image into the agent uploads dir (the dir the
     * ATTACHMENTS panel watches), so codex-generated images appear there. The
     * bytes are sent as base64; the main side content-addresses + size-caps via
     * AttachmentService, then broadcasts `attachments:changed`.
     */
    save: (args: {
      threadId: string
      name: string
      mime: string
      base64: string
    }) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>
    /**
     * Persist a remote http(s) image/video into the agent uploads dir by
     * downloading it in the MAIN process. CORS is a browser concept, so this
     * succeeds for presigned COS/OSS result URLs that block a renderer `fetch`.
     * The detected Content-Type drives the final extension/mime.
     */
    saveFromUrl: (args: {
      threadId: string
      name: string
      url: string
    }) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>
  }
  /**
   * Restorable canvas checkpoints (gap-analysis §8/§9). The renderer serialises
   * the live tldraw editor with `getSnapshot(editor.store)` and hands the JSON
   * string here to persist; `readCheckpoint` returns that JSON for `loadSnapshot`
   * to restore. Separate from `attachments` because snapshots are JSON, not media.
   */
  canvas: {
    saveCheckpoint: (args: {
      name?: string
      snapshotJson: string
      shapeCount?: number
    }) => Promise<{ ok: true; checkpointId: string; path: string } | { ok: false; reason: string }>
    readCheckpoint: (
      args: { checkpointId: string },
    ) => Promise<{ ok: true; checkpointId: string; json: string } | { ok: false; reason: string }>
    listCheckpoints: () => Promise<CanvasCheckpointMeta[]>
  }
  // 图片存储
  saveImage: (base64Data: string, filename: string) => Promise<SaveImageResponse>
  readImage: (filename: string) => Promise<string | null>
  deleteImage: (filename: string) => Promise<IpcResponse>
  // 历史记录
  saveHistory: (history: any[]) => Promise<IpcResponse>
  loadHistory: () => Promise<any[]>
  // 存储信息
  getStorageInfo: () => Promise<StorageInfo>
  // 文件操作
  selectSavePath: () => Promise<string | null>
  exportImage: (base64Data: string, targetDir: string, filename: string) => Promise<SaveImageResponse>
  openPath: (filePath: string) => Promise<void>
  // 页面状态持久化
  savePageState: (pageId: string, state: any) => Promise<IpcResponse>
  loadPageState: (pageId: string) => Promise<any | null>
  clearPageState: (pageId: string) => Promise<IpcResponse>
  clearAllPageStates: () => Promise<IpcResponse>
  getSavedPageIds: () => Promise<string[]>
  // 缓存清理
  clearWebCache: () => Promise<IpcResponse>
  getCacheSize: () => Promise<{ cacheSize: number }>
  // 模板存储
  saveTemplate: (templateKey: string, templateData: any) => Promise<IpcResponse>
  saveTemplateOverride: (templateKey: string, templateData: any) => Promise<IpcResponse>
  loadCustomTemplates: () => Promise<Record<string, any>>
  loadTemplateOverrides: () => Promise<Record<string, any>>
  deleteTemplate: (templateKey: string) => Promise<IpcResponse>
  resetTemplateOverride: (templateKey: string) => Promise<IpcResponse>
  exportTemplates: () => Promise<ExportTemplatesResponse>
  importTemplates: () => Promise<ImportTemplatesResponse>
  // 自定义图库
  saveCustomGallery: (images: any[]) => Promise<IpcResponse>
  loadCustomGallery: () => Promise<any[]>
  deleteCustomGalleryImage: (imageId: string) => Promise<IpcResponse>
  addCustomGalleryImage: (imageData: AddGalleryImageData) => Promise<AddGalleryImageResponse>
  getCustomGalleryPath: () => Promise<string>
  // 自动更新
  checkForUpdate: () => Promise<IpcResponse>
  downloadUpdate: () => Promise<IpcResponse>
  installUpdate: () => Promise<IpcResponse>
  getAppVersion: () => Promise<string>
  onUpdateEvent: (channel: string, callback: (data: any) => void) => void
  removeUpdateListener: (channel: string) => void
  // 系统主题监听
  onNativeThemeChanged: (callback: (data: { shouldUseDarkColors: boolean; prefersReducedTransparency: boolean }) => void) => void
  removeNativeThemeListener: () => void
  // 宫格拆图
  storyboardSplitSubmit: (payload: SplitSubmitPayload) => Promise<{ success: boolean; error?: string; errorCode?: string }>
  storyboardSplitCancel: (taskId: string) => Promise<{ success: boolean }>
  storyboardSplitGetConfig: () => Promise<{ success: boolean; defaults: SplitConfig; credentials: CredentialState }>
  storyboardSplitSetCredentials: (creds: { secretId: string; secretKey: string; bucket: string; region: string }) => Promise<{ success: boolean }>
  storyboardSplitSetDefaults: (config: SplitConfig) => Promise<{ success: boolean }>
  storyboardSplitDeleteRemote: (cosPaths: string[]) => Promise<{ success: boolean; error?: string }>
  onStoryboardSplitEvent: (callback: (channel: string, data: SplitProgressEvent | SplitFinishedEvent | SplitFailedEvent) => void) => void
  removeStoryboardSplitListeners: () => void
  // 智能去字幕
  smartEraseSubmit: (payload: EraseSubmitPayload) => Promise<{ success: boolean; taskId?: string; posterDataUrl?: string; error?: string; errorCode?: string }>
  smartEraseCancel: (taskId: string) => Promise<{ success: boolean }>
  smartEraseGetConfig: () => Promise<{ success: boolean; defaults: EraseConfig; credentials: { hasCredentials: boolean; secretId?: string; bucket?: string; region?: string } }>
  smartEraseSetCredentials: (creds: { secretId: string; secretKey: string; bucket: string; region: string }) => Promise<{ success: boolean }>
  smartEraseDeleteRemote: (cosPaths: string[]) => Promise<{ success: boolean; error?: string }>
  smartEraseDownloadFile: (url: string, suggestedName: string) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>
  onSmartEraseEvent: (callback: (channel: string, data: EraseProgressEvent | EraseFinishedEvent | EraseFailedEvent) => void) => void
  removeSmartEraseListeners: () => void
  // 文件路径访问（合成 File 对象返回 ""，非 File 对象抛异常被吞掉返回 ""）
  getFilePath: (file: File) => string
  // 通用事件监听(更新等事件)。
  // 返回值: unsubscribe 函数 —— 调用即移除自己注册的那个 wrapper,
  // 不影响同 channel 上的其他订阅。旧调用方忽略返回值即可。
  on: (channel: string, callback: (...args: any[]) => void) => () => void
  /**
   * 清空指定 channel 上所有的 listener。语义保留作为"全员退订"用,
   * 但同 channel 上别人的订阅也会被一锅端。
   * 推荐用法: 改用 `on()` 返回的 unsubscribe 函数, 只摘自己那一个。
   */
  off: (channel: string) => void
}

// ==================== IPC 调用辅助函数 ====================

/**
 * 安全的 IPC 调用封装
 * 提供统一的错误处理和日志记录
 */
function safeInvoke<T>(channel: string, ...args: any[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args)
}

/**
 * 安全的事件监听封装
 * 验证通道是否在允许列表中
 */
function safeOn(
  channel: string, 
  callback: (data: any) => void, 
  allowedChannels: readonly string[]
): boolean {
  if (allowedChannels.includes(channel)) {
    ipcRenderer.on(channel, (_event: IpcRendererEvent, data: any) => callback(data))
    return true
  }
  console.warn(`[Preload] 不允许监听的通道: ${channel}`)
  return false
}

function safeOnWithCleanup<T>(
  channel: string,
  callback: (data: T) => void,
  allowedChannels: readonly string[]
): () => void {
  if (!allowedChannels.includes(channel)) {
    console.warn(`[Preload] 不允许监听的通道: ${channel}`)
    return () => {}
  }

  const listener = (_event: IpcRendererEvent, data: T): void => callback(data)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// ==================== 创建 Electron API ====================

/**
 * 暴露到渲染进程的 API 对象
 * 所有方法都通过 IPC 与主进程通信
 */
const electronAPI: ElectronAPI = {
  hy3d: { request: (cmd) => safeInvoke('hy3d:request', cmd) },
  agentBrowser: {
    request: command => safeInvoke('agent-browser:request', command),
    assist: command => safeInvoke('agent-browser:request', command),
    onTab: cb => safeOnWithCleanup('agent-browser:tab', cb, ['agent-browser:tab']),
    subscribe: cb => safeOnWithCleanup('agent-browser:status', cb, ['agent-browser:status']),
  },
  isElectron: true,

  // ============ 图片存储 ============
  saveImage: (base64Data: string, filename: string) =>
    safeInvoke<SaveImageResponse>(IPC_CHANNELS.STORAGE.SAVE_IMAGE, { base64Data, filename }),

  readImage: (filename: string) =>
    safeInvoke<string | null>(IPC_CHANNELS.STORAGE.READ_IMAGE, filename),

  deleteImage: (filename: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.STORAGE.DELETE_IMAGE, filename),

  // ============ 历史记录 ============
  saveHistory: (history: any[]) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.HISTORY.SAVE, history),

  loadHistory: () =>
    safeInvoke<any[]>(IPC_CHANNELS.HISTORY.LOAD),

  // ============ 存储信息 ============
  getStorageInfo: () =>
    safeInvoke<StorageInfo>(IPC_CHANNELS.STORAGE.GET_INFO),

  // ============ 文件操作 ============
  selectSavePath: () =>
    safeInvoke<string | null>(IPC_CHANNELS.STORAGE.SELECT_PATH),

  exportImage: (base64Data: string, targetDir: string, filename: string) =>
    safeInvoke<SaveImageResponse>(IPC_CHANNELS.STORAGE.EXPORT_IMAGE, { base64Data, targetDir, filename }),

  openPath: (filePath: string) =>
    safeInvoke<void>(IPC_CHANNELS.STORAGE.OPEN_PATH, filePath),

  // ============ 页面状态持久化 ============
  savePageState: (pageId: string, state: any) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.PAGE_STATE.SAVE, pageId, state),

  loadPageState: (pageId: string) =>
    safeInvoke<any | null>(IPC_CHANNELS.PAGE_STATE.LOAD, pageId),

  clearPageState: (pageId: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.PAGE_STATE.CLEAR, pageId),

  clearAllPageStates: () =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.PAGE_STATE.CLEAR_ALL),

  getSavedPageIds: () =>
    safeInvoke<string[]>(IPC_CHANNELS.PAGE_STATE.GET_IDS),

  // ============ 缓存清理 ============
  clearWebCache: () =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.CACHE.CLEAR_WEB),

  getCacheSize: () =>
    safeInvoke<{ cacheSize: number }>(IPC_CHANNELS.CACHE.GET_SIZE),

  // ============ 模板存储 ============
  saveTemplate: (templateKey: string, templateData: any) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.TEMPLATE.SAVE, templateKey, templateData),

  saveTemplateOverride: (templateKey: string, templateData: any) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.TEMPLATE.SAVE_OVERRIDE, templateKey, templateData),

  loadCustomTemplates: () =>
    safeInvoke<Record<string, any>>(IPC_CHANNELS.TEMPLATE.LOAD_CUSTOM),

  loadTemplateOverrides: () =>
    safeInvoke<Record<string, any>>(IPC_CHANNELS.TEMPLATE.LOAD_OVERRIDES),

  deleteTemplate: (templateKey: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.TEMPLATE.DELETE, templateKey),

  resetTemplateOverride: (templateKey: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.TEMPLATE.RESET_OVERRIDE, templateKey),

  exportTemplates: () =>
    safeInvoke<ExportTemplatesResponse>(IPC_CHANNELS.TEMPLATE.EXPORT),

  importTemplates: () =>
    safeInvoke<ImportTemplatesResponse>(IPC_CHANNELS.TEMPLATE.IMPORT),

  // ============ 自定义图库存储 ============
  saveCustomGallery: (images: any[]) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.GALLERY.SAVE, images),

  loadCustomGallery: () =>
    safeInvoke<any[]>(IPC_CHANNELS.GALLERY.LOAD),

  deleteCustomGalleryImage: (imageId: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.GALLERY.DELETE_IMAGE, imageId),

  addCustomGalleryImage: (imageData: AddGalleryImageData) =>
    safeInvoke<AddGalleryImageResponse>(IPC_CHANNELS.GALLERY.ADD_IMAGE, imageData),

  getCustomGalleryPath: () =>
    safeInvoke<string>(IPC_CHANNELS.GALLERY.GET_PATH),

  // ============ 自动更新 API ============
  checkForUpdate: () =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.UPDATE.CHECK),

  downloadUpdate: () =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.UPDATE.DOWNLOAD),

  installUpdate: () =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.UPDATE.INSTALL),

  getAppVersion: () =>
    safeInvoke<string>(IPC_CHANNELS.UPDATE.GET_VERSION),

  // ============ 更新事件监听 ============
  onUpdateEvent: (channel: string, callback: (data: any) => void) => {
    safeOn(channel, callback, IPC_CHANNELS.UPDATE_EVENTS)
  },

  removeUpdateListener: (channel: string) => {
    if (IPC_CHANNELS.UPDATE_EVENTS.includes(channel as any)) {
      ipcRenderer.removeAllListeners(channel)
    }
  },

  // ============ AI Skills ============
  loadSkills: () =>
    safeInvoke<Record<string, string>>(IPC_CHANNELS.SKILLS.LOAD_ALL),

  saveSkill: (skillName: string, content: string) =>
    safeInvoke<IpcResponse>(IPC_CHANNELS.SKILLS.SAVE, skillName, content),

  openSkillsFolder: () =>
    safeInvoke<IpcResponse<{ path: string }>>(IPC_CHANNELS.SKILLS.OPEN_FOLDER),

  // ============ Skill Marketplace ============
  marketplace: {
    fetchCatalog: (force?: boolean) =>
      safeInvoke<MarketplaceFetchCatalogResult>(
        IPC_CHANNELS.MARKETPLACE.FETCH_CATALOG,
        force === true,
      ),
    install: (skillName: string) =>
      safeInvoke<MarketplaceInstallResult>(IPC_CHANNELS.MARKETPLACE.INSTALL, skillName),
    uninstall: (skillName: string) =>
      safeInvoke<MarketplaceUninstallResult>(IPC_CHANNELS.MARKETPLACE.UNINSTALL, skillName),
    listInstalled: () =>
      safeInvoke<MarketplaceListInstalledResult>(IPC_CHANNELS.MARKETPLACE.LIST_INSTALLED),
    adoptExisting: () =>
      safeInvoke<MarketplaceAdoptExistingResult>(IPC_CHANNELS.MARKETPLACE.ADOPT_EXISTING),
    getPaths: () =>
      safeInvoke<MarketplaceGetPathsResult>(IPC_CHANNELS.MARKETPLACE.GET_PATHS),
  },

  // ============ Plugin Marketplace ============
  pluginMarketplace: {
    fetchCatalog: (force?: boolean) =>
      safeInvoke<PluginFetchCatalogResult>(
        IPC_CHANNELS.PLUGIN_MARKETPLACE.FETCH_CATALOG,
        force === true,
      ),
    install: (pluginName: string) =>
      safeInvoke<PluginInstallResult>(IPC_CHANNELS.PLUGIN_MARKETPLACE.INSTALL, pluginName),
    uninstall: (pluginName: string) =>
      safeInvoke<PluginUninstallResult>(IPC_CHANNELS.PLUGIN_MARKETPLACE.UNINSTALL, pluginName),
    listInstalled: () =>
      safeInvoke<PluginListInstalledResult>(IPC_CHANNELS.PLUGIN_MARKETPLACE.LIST_INSTALLED),
  },

  // ============ Custom Pets ============
  pets: {
    listCustom: () => safeInvoke<PetsListCustomResult>(IPC_CHANNELS.PETS.LIST_CUSTOM),
    openFolder: () => safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.PETS.OPEN_FOLDER),
  },

  voice: {
    ensureAsrModel: () => safeInvoke<VoiceEnsureAsrModelResult>(IPC_CHANNELS.VOICE.ENSURE_ASR_MODEL),
    onAsrModelProgress: (cb: (progress: VoiceModelProgress) => void) => {
      const handler = (_evt: IpcRendererEvent, progress: VoiceModelProgress): void => cb(progress)
      ipcRenderer.on(IPC_CHANNELS.VOICE.ASR_MODEL_PROGRESS, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.VOICE.ASR_MODEL_PROGRESS, handler)
    },
    realtimeOpen: (model: VoiceRealtimeModel) =>
      safeInvoke<VoiceRealtimeOpenResult>(IPC_CHANNELS.VOICE.REALTIME_OPEN, model),
    realtimeSend: (id: string, data: string) => ipcRenderer.send(IPC_CHANNELS.VOICE.REALTIME_SEND, id, data),
    realtimeClose: (id: string) => ipcRenderer.send(IPC_CHANNELS.VOICE.REALTIME_CLOSE, id),
    onRealtimeMessage: (cb: (message: VoiceRealtimeMessage) => void) => {
      const handler = (_evt: IpcRendererEvent, message: VoiceRealtimeMessage): void => cb(message)
      ipcRenderer.on(IPC_CHANNELS.VOICE.REALTIME_MESSAGE, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.VOICE.REALTIME_MESSAGE, handler)
    },
  },

  // ============ Codex Agent ============
  agent: {
    sendMessage: (payload: AgentSendMessagePayload) =>
      safeInvoke<AgentSendMessageResult>(IPC_CHANNELS.AGENT.SEND_MESSAGE, payload),

    steer: (payload: AgentSendMessagePayload) =>
      safeInvoke<AgentSendMessageResult>(IPC_CHANNELS.AGENT.STEER, payload),

    cancel: (payload: AgentCancelPayload) =>
      safeInvoke<IpcResponse>(IPC_CHANNELS.AGENT.CANCEL, payload),

    listThreads: () =>
      safeInvoke<AgentThreadSummary[]>(IPC_CHANNELS.AGENT.LIST_THREADS),

    loadThread: (threadId: string) =>
      safeInvoke<unknown>(IPC_CHANNELS.AGENT.LOAD_THREAD, threadId),

    openThread: (threadId: string) =>
      safeInvoke<unknown>(IPC_CHANNELS.AGENT.OPEN_THREAD, threadId),

    renameThread: (threadId: string, title: string) =>
      safeInvoke<void>(IPC_CHANNELS.AGENT.RENAME_THREAD, threadId, title),

    setThreadPinned: (threadId: string, pinned: boolean) =>
      safeInvoke<void>(IPC_CHANNELS.AGENT.SET_THREAD_PINNED, threadId, pinned),

    forkThread: (threadId: string) =>
      safeInvoke<{ ok: boolean; error?: string; thread?: AgentThreadSummary }>(
        IPC_CHANNELS.AGENT.FORK_THREAD,
        threadId,
      ),

    deleteThread: (threadId: string) =>
      safeInvoke<void>(IPC_CHANNELS.AGENT.DELETE_THREAD, threadId),

    onEvent: (handler: (event: AgentStreamEvent) => void) =>
      safeOnWithCleanup<AgentStreamEvent>(IPC_CHANNELS.AGENT_EVENTS[0], handler, IPC_CHANNELS.AGENT_EVENTS),

    onToolRequest: (handler: (request: AgentToolRequest) => void) =>
      safeOnWithCleanup<AgentToolRequest>(IPC_CHANNELS.AGENT_EVENTS[1], handler, IPC_CHANNELS.AGENT_EVENTS),

    onApprovalRequest: (handler: (request: CodexApprovalRequest) => void) =>
      safeOnWithCleanup<CodexApprovalRequest>(IPC_CHANNELS.AGENT_EVENTS[2], handler, IPC_CHANNELS.AGENT_EVENTS),

    onApprovalResolved: (handler: (info: AgentApprovalResolved) => void) =>
      safeOnWithCleanup<AgentApprovalResolved>(IPC_CHANNELS.AGENT_EVENTS[3], handler, IPC_CHANNELS.AGENT_EVENTS),

    sendToolResponse: (response: AgentToolResponse) => {
      ipcRenderer.send(IPC_CHANNELS.AGENT.TOOL_RESPONSE, response)
    },

    /** Renderer→main: broadcast an async image task's terminal status. */
    sendImageTaskUpdate: (update: ImageTaskUpdate) => {
      ipcRenderer.send(IPC_CHANNELS.AGENT.IMAGE_TASK_UPDATE, update)
    },

    submitCanvasEditRequest: (request: unknown) => {
      ipcRenderer.send(IPC_CHANNELS.AGENT.CANVAS_SUBMIT_EDIT_REQUEST, request)
    },
    getCanvasEditQueueStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AGENT.CANVAS_EDIT_QUEUE_STATUS),

    respondApproval: (response: CodexApprovalResponse) =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.RESPOND_APPROVAL, response),

    setApiKey: (key: string) =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.SET_API_KEY, key),

    testConnection: () =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.TEST_CONNECTION),

    getSessionStatus: () =>
      safeInvoke<CodexSessionStatus>(IPC_CHANNELS.AGENT.GET_SESSION_STATUS),

    setSessionConfig: (patch: Partial<CodexSessionConfig>, options?: { persist?: boolean }) =>
      safeInvoke<CodexSessionStatus>(IPC_CHANNELS.AGENT.SET_SESSION_CONFIG, patch, options),

    resetSessionConfig: () =>
      safeInvoke<CodexSessionStatus>(IPC_CHANNELS.AGENT.RESET_SESSION_CONFIG),

    getCollaborationCapabilities: (model: string) =>
      safeInvoke<AgentCollaborationCapabilitiesResult>(
        IPC_CHANNELS.AGENT.COLLABORATION_CAPABILITIES,
        model,
      ),

    updateCollaborationMode: (payload: AgentCollaborationModeUpdatePayload) =>
      safeInvoke<AgentCollaborationModeUpdateResult>(
        IPC_CHANNELS.AGENT.COLLABORATION_UPDATE,
        payload,
      ),

    getGateways: () =>
      safeInvoke<CodexGatewaySnapshotResponse>(IPC_CHANNELS.AGENT.GET_GATEWAYS),

    setActiveGateway: (id: string) =>
      safeInvoke<CodexProviderMutationResponse>(IPC_CHANNELS.AGENT.SET_ACTIVE_GATEWAY, id),

    setGatewayApiKey: (id: string, key: string) =>
      safeInvoke<CodexProviderMutationResponse>(
        IPC_CHANNELS.AGENT.SET_GATEWAY_API_KEY,
        id,
        key,
      ),

    getModelSettingsCatalog: () =>
      safeInvoke<AgentModelSettingsCatalogResult>(
        IPC_CHANNELS.AGENT.MODEL_SETTINGS_CATALOG,
      ),

    getModelContextConfig: () =>
      safeInvoke<AgentModelContextSnapshotResult>(
        IPC_CHANNELS.AGENT.MODEL_CONTEXT_GET,
      ),

    applyModelContext: (payload: AgentModelContextApplyPayload) =>
      safeInvoke<AgentModelContextApplyResult>(
        IPC_CHANNELS.AGENT.MODEL_CONTEXT_APPLY,
        payload,
      ),

    applyModelSelection: (payload: AgentModelSelectionApplyPayload) =>
      safeInvoke<AgentModelSelectionApplyResult>(
        IPC_CHANNELS.AGENT.MODEL_SELECTION_APPLY,
        payload,
      ),

    recoverModelSelection: () =>
      safeInvoke<AgentModelSelectionRecoveryResult>(
        IPC_CHANNELS.AGENT.MODEL_SELECTION_RECOVER,
      ),

    setAllowedRoots: (roots: string[]) =>
      safeInvoke<string[]>(IPC_CHANNELS.AGENT.SET_ALLOWED_ROOTS, roots),

    getMcpSummary: () =>
      safeInvoke<CodexMcpSummary>(IPC_CHANNELS.AGENT.GET_MCP_SUMMARY),

    getSkillsSummary: () =>
      safeInvoke<CodexSkillsSummary>(IPC_CHANNELS.AGENT.GET_SKILLS_SUMMARY),

    listSkills: () =>
      safeInvoke<CodexSkillListItem[]>(IPC_CHANNELS.AGENT.LIST_SKILLS),

    getSkillDetail: (id: string) =>
      safeInvoke<CodexSkillInput | null>(IPC_CHANNELS.AGENT.GET_SKILL_DETAIL, id),

    saveSkill: (input: CodexSkillInput) =>
      safeInvoke<AgentApiResult & { id?: string }>(IPC_CHANNELS.AGENT.SAVE_SKILL, input),

    deleteSkill: (id: string) =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.DELETE_SKILL, id),

    openSkillsRoot: (scope: 'repo' | 'user' | 'system') =>
      safeInvoke<{ ok: true; path: string } | { ok: false; error: string; path?: string }>(
        IPC_CHANNELS.AGENT.OPEN_SKILLS_ROOT,
        scope,
      ),

    getWorkspaceLogs: (opts?: { limit?: number; sinceIso?: string }) =>
      safeInvoke<CodexAuditLogEntry[]>(IPC_CHANNELS.AGENT.GET_WORKSPACE_LOGS, opts),

    restartCodex: () =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.RESTART_CODEX),

    listCodexThreads: (params?: { archived?: boolean; searchTerm?: string }) =>
      safeInvoke<CodexThreadSummary[]>(IPC_CHANNELS.AGENT.LIST_CODEX_THREADS, params),

    readCodexThread: (threadId: string) =>
      safeInvoke<CodexThreadDetail>(IPC_CHANNELS.AGENT.READ_CODEX_THREAD, threadId),

    forkCodexThread: (threadId: string) =>
      safeInvoke<CodexThreadSummary>(IPC_CHANNELS.AGENT.FORK_CODEX_THREAD, threadId),

    branchThreadBeforeMessage: (threadId: string, messageId: string) =>
      safeInvoke<{ ok: boolean; error?: string; data?: AgentThreadBranchResult }>(
        IPC_CHANNELS.AGENT.THREAD_BRANCH_BEFORE_MESSAGE,
        threadId,
        messageId,
      ),

    archiveCodexThread: (threadId: string) =>
      safeInvoke<AgentApiResult>(IPC_CHANNELS.AGENT.ARCHIVE_CODEX_THREAD, threadId),

    unarchiveCodexThread: (threadId: string) =>
      safeInvoke<{ ok: boolean; error?: string; thread?: CodexThreadSummary }>(
        IPC_CHANNELS.AGENT.UNARCHIVE_CODEX_THREAD,
        threadId,
      ),

    codexDoctor: () =>
      safeInvoke<{ ok: boolean; error?: string; report?: DoctorReport }>(
        IPC_CHANNELS.AGENT.CODEX_DOCTOR,
      ),

    listMcpServersRpc: (params?: unknown) =>
      safeInvoke<{ ok: boolean; error?: string; data?: unknown }>(IPC_CHANNELS.AGENT.MCP_LIST_SERVERS, params),

    batchWriteConfig: (edits: unknown[], reload?: boolean) =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.MCP_BATCH_WRITE, edits, reload),

    writeConfigValue: (keyPath: string, value: unknown) =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.MCP_WRITE_VALUE, keyPath, value),

    reloadMcpServers: () =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.MCP_RELOAD),

    mcpOAuthLogin: (name: string) =>
      safeInvoke<{ ok: boolean; error?: string; authorization_url?: string }>(IPC_CHANNELS.AGENT.MCP_OAUTH_LOGIN, name),

    readConfig: () =>
      safeInvoke<{ ok: boolean; error?: string; config?: Record<string, unknown> }>(
        IPC_CHANNELS.AGENT.MCP_READ_CONFIG,
      ),

    readRawConfig: () =>
      safeInvoke<{
        ok: boolean
        error?: string
        config?: Record<string, unknown> | null
        raw?: string | null
        parseError?: string
      }>(IPC_CHANNELS.AGENT.MCP_READ_RAW_CONFIG),

    dockerGatewayCheck: () =>
      safeInvoke<{ installed: boolean; version?: string; error?: string }>(IPC_CHANNELS.AGENT.DOCKER_GW_CHECK),

    dockerGatewayFix: (opts?: { port?: number }) =>
      safeInvoke<{ ok: boolean; error?: string; converted?: string[]; gatewayPort?: number }>(
        IPC_CHANNELS.AGENT.DOCKER_GW_FIX,
        opts,
      ),

    dockerGatewayStatus: () =>
      safeInvoke<{ running: boolean; port: number | null; pid: number | null; profile: string | null }>(
        IPC_CHANNELS.AGENT.DOCKER_GW_STATUS,
      ),

    dockerGatewayStop: () =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.DOCKER_GW_STOP),

    onMcpStatus: (handler: (event: AgentMcpStatusEvent) => void) =>
      safeOnWithCleanup<AgentMcpStatusEvent>(
        'agent:mcp-status',
        handler,
        IPC_CHANNELS.AGENT_MCP_EVENTS,
      ),

    getMcpStatusSnapshot: () =>
      safeInvoke<{
        ok: boolean
        snapshot?: Record<string, { status: string; error: string | null; durationMs?: number | null }>
        error?: string
      }>(IPC_CHANNELS.AGENT.MCP_STATUS_SNAPSHOT),

    // ----- Codex native `/goal` (thread/goal/*) -----
    setGoal: (
      threadId: string,
      params: { objective?: string; tokenBudget?: number; status?: ThreadGoalStatus },
    ) => safeInvoke<GoalRpcResult<ThreadGoal>>(IPC_CHANNELS.AGENT.GOAL_SET, threadId, params),

    getGoal: (threadId: string) =>
      safeInvoke<GoalRpcResult<ThreadGoal | null>>(IPC_CHANNELS.AGENT.GOAL_GET, threadId),

    clearGoal: (threadId: string) =>
      safeInvoke<GoalRpcResult<{ cleared: boolean }>>(IPC_CHANNELS.AGENT.GOAL_CLEAR, threadId),

    compactThread: (threadId: string) =>
      safeInvoke<GoalRpcResult<{ started: boolean }>>(IPC_CHANNELS.AGENT.COMPACT_START, threadId),

    // ----- Cross-session memory (thread/memoryMode/set + memory/reset) -----
    setThreadMemoryMode: (threadId: string, mode: 'enabled' | 'disabled') =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.MEMORY_MODE_SET, threadId, mode),

    declareThreadMemoryMode: (threadId: string, mode: 'enabled' | 'disabled') =>
      safeInvoke<{ ok: boolean; error?: string; pushed?: boolean }>(
        IPC_CHANNELS.AGENT.MEMORY_MODE_DECLARE,
        threadId,
        mode,
      ),

    resetMemory: () =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.MEMORY_RESET),

    onGoal: (handler: (event: AgentGoalEvent) => void) =>
      safeOnWithCleanup<AgentGoalEvent>('agent:goal', handler, IPC_CHANNELS.AGENT_GOAL_EVENTS),

    // ----- Codex native plugin / marketplace / apps / external-agent-import (≥0.140) -----
    listPlugins: (params?: PluginListParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: PluginListResponse }>(IPC_CHANNELS.AGENT.PLUGIN_LIST, params),

    listInstalledPlugins: (params?: PluginInstalledParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: PluginInstalledResponse }>(IPC_CHANNELS.AGENT.PLUGIN_INSTALLED, params),

    readPlugin: (params: PluginReadParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: PluginReadResponse }>(IPC_CHANNELS.AGENT.PLUGIN_READ, params),

    installPlugin: (params: PluginInstallParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: PluginInstallResponse }>(IPC_CHANNELS.AGENT.PLUGIN_INSTALL, params),

    uninstallPlugin: (pluginId: string) =>
      safeInvoke<{ ok: boolean; error?: string }>(IPC_CHANNELS.AGENT.PLUGIN_UNINSTALL, pluginId),

    addMarketplace: (params: MarketplaceAddParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: MarketplaceAddResponse }>(IPC_CHANNELS.AGENT.MARKETPLACE_ADD, params),

    removeMarketplace: (marketplaceName: string) =>
      safeInvoke<{ ok: boolean; error?: string; data?: MarketplaceRemoveResponse }>(IPC_CHANNELS.AGENT.MARKETPLACE_REMOVE, marketplaceName),

    upgradeMarketplaces: (marketplaceName?: string) =>
      safeInvoke<{ ok: boolean; error?: string; data?: MarketplaceUpgradeResponse }>(IPC_CHANNELS.AGENT.MARKETPLACE_UPGRADE, marketplaceName),

    listApps: (params?: AppsListParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: AppsListResponse }>(IPC_CHANNELS.AGENT.APPS_LIST, params),

    detectExternalAgentConfig: (params?: ExternalAgentConfigDetectParams) =>
      safeInvoke<{ ok: boolean; error?: string; data?: ExternalAgentConfigDetectResponse }>(IPC_CHANNELS.AGENT.EXT_AGENT_DETECT, params),

    importExternalAgentConfig: (migrationItems: ExternalAgentConfigMigrationItem[]) =>
      safeInvoke<{ ok: boolean; error?: string; data?: ExternalAgentConfigImportResponse }>(IPC_CHANNELS.AGENT.EXT_AGENT_IMPORT, migrationItems),

    // ----- Codex provider management (v4.3+) -----
    getProviders: () =>
      safeInvoke<{
        ok: boolean
        error?: string
        builtins?: CodexProviderRecord[]
        custom?: CodexProviderRecord[]
        activeId?: string
        apiKeys?: Record<string, string>
      }>(IPC_CHANNELS.AGENT.GET_PROVIDERS),

    setActiveProvider: (id: string) =>
      safeInvoke<CodexProviderMutationResponse>(
        IPC_CHANNELS.AGENT.SET_ACTIVE_PROVIDER,
        id,
      ),

    setProviderApiKey: (id: string, key: string) =>
      safeInvoke<CodexProviderMutationResponse>(
        IPC_CHANNELS.AGENT.SET_PROVIDER_API_KEY,
        id,
        key,
      ),

    setCustomGateway: (state: { active: boolean; url: string }) =>
      safeInvoke<{ ok: boolean; error?: string; changed?: boolean }>(
        IPC_CHANNELS.AGENT.SET_CUSTOM_GATEWAY,
        state,
      ),

    addCustomProvider: (input: CodexCustomProviderInput) =>
      safeInvoke<{ ok: boolean; error?: string; provider?: CodexProviderRecord }>(
        IPC_CHANNELS.AGENT.ADD_CUSTOM_PROVIDER,
        input,
      ),

    updateCustomProvider: (id: string, patch: Partial<CodexCustomProviderInput>) =>
      safeInvoke<CodexProviderMutationResponse>(
        IPC_CHANNELS.AGENT.UPDATE_CUSTOM_PROVIDER,
        id,
        patch,
      ),

    removeCustomProvider: (id: string) =>
      safeInvoke<CodexProviderMutationResponse>(
        IPC_CHANNELS.AGENT.REMOVE_CUSTOM_PROVIDER,
        id,
      ),
  },

  // ============ 平台人像库 ============
  //
  // 全部回信封,**不裸抛** —— 裸抛经 IPC 会被包成 "Error invoking remote method",
  // 后端 code 全丢,而 UI 要按 code 分支(ASSET_NOT_READY 是「稍等」、ASSET_FAILED 是
  // 「换一张」,两个动作完全不同)。窄化失败也走信封,理由同 `auth` 那批的 INVALID_QUERY。
  //
  // `scope` 每次显式传:主进程刻意不猜当前池 —— 池错了不是计费错,是素材登记进错的组,
  // 而跨池的 asset 根本读不出来(理由见 `services/portraitLibrary/ipc.ts` 顶部)。
  portraitLibrary: {
    list: (scope, options) => safeInvoke('portrait:list', scope, options),
    resolve: (scope, assetId) => safeInvoke('portrait:resolve', scope, assetId),
    poll: (scope, assetId) => safeInvoke('portrait:poll', scope, assetId),
    register: (scope, input) => safeInvoke('portrait:register', scope, input),
    // `file.data` 必须是 ArrayBuffer:`File`/`Blob` 过不了结构化克隆,到主进程是个 `{}`,
    // 上传照发但 0 字节。渲染层写 `data: await file.arrayBuffer()`。
    upload: (scope, file) => safeInvoke('portrait:upload', scope, file),
    hide: (scope, assetId) => safeInvoke('portrait:hide', scope, assetId),
    purge: (scope, assetId) => safeInvoke('portrait:purge', scope, assetId),
    patch: (scope, assetId, patch) => safeInvoke('portrait:patch', scope, assetId, patch),
    ensure: (scope, input) => safeInvoke('portrait:ensure', scope, input),
    lookupBinding: (scope, url) => safeInvoke('portrait:lookup-binding', scope, url),
    clearResolutionCache: () => safeInvoke('portrait:clear-resolution-cache'),
  } satisfies PortraitLibraryApi,

  // ============ 桌面端浏览器登录 ============
  auth: {
    getState: () => safeInvoke<AuthState>(IPC_CHANNELS.AUTH.GET_STATE),
    startLogin: () =>
      safeInvoke<{ authorizeUrl: string; expiresIn: number }>(IPC_CHANNELS.AUTH.START_LOGIN),
    cancelLogin: () => safeInvoke<void>(IPC_CHANNELS.AUTH.CANCEL_LOGIN),
    submitCode: (grantCode: string) =>
      safeInvoke<void>(IPC_CHANNELS.AUTH.SUBMIT_CODE, grantCode),
    logout: () => safeInvoke<void>(IPC_CHANNELS.AUTH.LOGOUT),
    onStateChanged: (handler: (state: AuthState) => void) =>
      safeOnWithCleanup<AuthState>(IPC_CHANNELS.AUTH_EVENTS[0], handler, IPC_CHANNELS.AUTH_EVENTS),
    onLoginResult: (handler: (result: AuthLoginResult) => void) =>
      safeOnWithCleanup<AuthLoginResult>(IPC_CHANNELS.AUTH_EVENTS[1], handler, IPC_CHANNELS.AUTH_EVENTS),
    onBalanceStale: (handler: () => void) =>
      safeOnWithCleanup<void>(IPC_CHANNELS.AUTH_EVENTS[2], () => handler(), IPC_CHANNELS.AUTH_EVENTS),
    getOrganizations: () =>
      safeInvoke<QuotaRpc<AccountOrganization[]>>(IPC_CHANNELS.AUTH.GET_ORGANIZATIONS),
    getBalance: (projectId: number, producerProjectId?: number) =>
      safeInvoke<QuotaRpc<AccountBalance>>(
        IPC_CHANNELS.AUTH.GET_BALANCE,
        projectId,
        producerProjectId,
      ),
    getQuota: () => safeInvoke<QuotaRpc<Record<string, unknown>>>(IPC_CHANNELS.AUTH.GET_QUOTA),
    getPaymentConfig: () =>
      safeInvoke<QuotaRpc<PaymentConfig>>(IPC_CHANNELS.AUTH.GET_PAYMENT_CONFIG),
    // `query` / `target` 整个对象递过去,不在这里拆字段:拆一次就多一处会漏掉
    // `page: 0` 或 producer 池键那一半的地方。窄化只在主进程做一遍。
    getUsageLogs: (query: UsageQuery) =>
      safeInvoke<QuotaRpc<UsageLogPage>>(IPC_CHANNELS.AUTH.GET_USAGE_LOGS, query),
    getUsageSummary: (query: UsageQuery) =>
      safeInvoke<QuotaRpc<UsageModelSummary[]>>(IPC_CHANNELS.AUTH.GET_USAGE_SUMMARY, query),
    createRechargeOrder: (amountCny: number, target: RechargeTarget, subject?: string) =>
      safeInvoke<QuotaRpc<RechargeOrderCreated>>(
        IPC_CHANNELS.AUTH.CREATE_RECHARGE_ORDER,
        amountCny,
        target,
        subject,
      ),
    getRechargeOrder: (outTradeNo: string) =>
      safeInvoke<QuotaRpc<RechargeOrder>>(IPC_CHANNELS.AUTH.GET_RECHARGE_ORDER, outTradeNo),
    // `pool` 整个对象递过去,不在这里拆两半:拆一次就多一处会漏掉 `producerProjectId`
    // 的地方,而那是池键的另一半 —— 漏了会把两个共用 projectId 的池当成同一个。
    setBillingPool: (pool: BillingPoolRef) =>
      safeInvoke<QuotaRpc<{ ready: boolean }>>(IPC_CHANNELS.AUTH.SET_BILLING_POOL, pool),
    clearBillingPool: () =>
      safeInvoke<QuotaRpc<null>>(IPC_CHANNELS.AUTH.CLEAR_BILLING_POOL),
  },

  // ============ Shell helpers (clipboard / save dialog) ============
  shell: {
    copyImage: (uri: string) =>
      safeInvoke<IpcResponse>(IPC_CHANNELS.SHELL.COPY_IMAGE, uri),
    saveAs: (uri: string, suggestedName: string) =>
      safeInvoke<IpcResponse>(IPC_CHANNELS.SHELL.SAVE_AS, { uri, suggestedName }),
    showItemInFolder: (p: string) =>
      safeInvoke<void>(IPC_CHANNELS.SHELL.SHOW_ITEM_IN_FOLDER, p),
    openExternal: (url: string) =>
      safeInvoke<IpcResponse>(IPC_CHANNELS.SHELL.OPEN_EXTERNAL, url),
  },

  // ============ 音频作品库本地文件 (AudioPage) ============
  audioHistory: {
    save: (base64: string, format: string) =>
      safeInvoke<{ success: true; filePath: string } | { success: false; error: string }>(
        'audio-history:save',
        { base64, format },
      ),
    read: (filePath: string) =>
      safeInvoke<{ success: true; base64: string } | { success: false; error: string }>(
        'audio-history:read',
        filePath,
      ),
    delete: (filePath: string) =>
      safeInvoke<{ success: true } | { success: false; error: string }>(
        'audio-history:delete',
        filePath,
      ),
    uploadCos: (base64: string, format: string) =>
      safeInvoke<
        { success: true; url: string; key: string } | { success: false; error: string }
      >('audio-history:upload-cos', { base64, format }),
  },

  // ============ Tencent COS uploads (renderer-facing) ============
  cos: {
    uploadImageHistory: (
      base64: string,
      mimeType: string,
      metadata?: Record<string, unknown>,
    ) =>
      safeInvoke<
        | { success: true; url: string; key: string }
        | { success: false; error: string }
      >('cos:upload-image-history', { base64, mimeType, metadata }),
    uploadImageFromUrl: (
      sourceUrl: string,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) =>
      safeInvoke<
        | { success: true; url: string; key: string }
        | { success: false; error: string }
      >('cos:upload-image-from-url', { sourceUrl, mimeType, metadata }),
    /**
     * 真 fire-and-forget: 立即入队, IPC 立刻 resolve。
     * 实际上传完成后, main 进程通过 `onUploadResult` 推回结果。
     * 渲染端 0 个 pending promise, 0 个 .then 微任务。
     */
    enqueueUploadFromUrl: (
      requestId: string,
      sourceUrl: string,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) =>
      safeInvoke<{ queued: true } | { queued: false; error: string }>(
        'cos:enqueue-upload-from-url',
        { requestId, sourceUrl, mimeType, metadata },
      ),
    /**
     * 字节版 fire-and-forget 入队 (P0 闪退修复 2026-07-09):
     * ArrayBuffer 结构化克隆是原始字节拷贝, 比 base64 字符串小 25%,
     * 且两侧都不进 V8 字符串堆。上传结果统一走 onUploadResult 事件。
     */
    enqueueUploadBytes: (
      requestId: string,
      bytes: ArrayBuffer,
      mimeType?: string,
      metadata?: Record<string, unknown>,
    ) =>
      safeInvoke<{ queued: true } | { queued: false; error: string }>(
        'cos:enqueue-upload-bytes',
        { requestId, bytes, mimeType, metadata },
      ),
    onUploadResult: (
      cb: (
        result:
          // localPath (2026-07-09): 主进程上传前先把字节落到
          // userData/generated-images 的本地副本路径; 写盘失败时缺省。
          | { requestId: string; success: true; url: string; key: string; localPath?: string }
          | { requestId: string; success: false; error: string; localPath?: string },
      ) => void,
    ) => {
      const handler = (_evt: IpcRendererEvent, data: any): void => cb(data)
      ipcRenderer.on('cos:upload-result', handler)
      return () => ipcRenderer.removeListener('cos:upload-result', handler)
    },
    getAssetStorageRegion: () =>
      safeInvoke<{ region: AssetStorageRegion }>('cos:get-asset-storage-region'),
    setAssetStorageRegion: (region: AssetStorageRegion) =>
      safeInvoke<
        | { ok: true; changed: boolean; region: AssetStorageRegion }
        | { ok: false; error: string }
      >('cos:set-asset-storage-region', region),
  },

  // ============ 外部 MCP 接入(设置页) ============
  mcpExternal: {
    get: () => safeInvoke<ExternalMcpSnapshot>('mcp-external:get'),
    setEnabled: (enabled: boolean) =>
      safeInvoke<ExternalMcpSnapshot>('mcp-external:set-enabled', enabled),
    regenerateToken: () => safeInvoke<ExternalMcpSnapshot>('mcp-external:regenerate-token'),
    copyConfig: () => safeInvoke<{ ok: boolean }>('mcp-external:copy-config'),
  },

  // ============ Seedance 视频生成 ============
  seedance: {
    onTaskUpdate: (cb: (update: SeedanceTaskUpdate) => void) => {
      const handler = (_evt: IpcRendererEvent, data: SeedanceTaskUpdate): void => cb(data)
      ipcRenderer.on('seedance:task-update', handler)
      return () => ipcRenderer.removeListener('seedance:task-update', handler)
    },
    getOverlay: () => safeInvoke<PortraitOverlayState>('seedance:overlay-get'),
    mutateOverlay: (mutation: PortraitOverlayMutation) =>
      safeInvoke<PortraitOverlayState>('seedance:overlay-mutate', mutation),
    onOverlayChanged: (cb: (state: PortraitOverlayState) => void) => {
      const handler = (_evt: IpcRendererEvent, data: PortraitOverlayState): void => cb(data)
      ipcRenderer.on('seedance:overlay-changed', handler)
      return () => ipcRenderer.removeListener('seedance:overlay-changed', handler)
    },
  },

  // ============ 「生成视频」工作台 ============
  videoWorkbench: {
    submit: (payload: VideoWorkbenchSubmitPayload) =>
      safeInvoke<VideoWorkbenchSubmitResult>('video-workbench:submit', payload),
    cancel: (taskId: string) => safeInvoke<SeedanceCancelResult>('video-workbench:cancel', taskId),
    reconcile: (items: VideoWorkbenchReconcileItem[]) =>
      safeInvoke<VideoWorkbenchReconcileResult[]>('video-workbench:reconcile', items),
    setAutoImportPortrait: (enabled: boolean) => {
      ipcRenderer.send('video-workbench:set-auto-import-portrait', enabled)
    },
    // billing:这张卡是哪种计费模式建的。重查地址得打回同一条通道，否则一律
    // 回「任务不存在」——而重查是上游地址过期后唯一不用花钱的补救。
    repersist: (payload: {
      videoUrl?: string
      /** 纯音频的 https 地址或 data URL。没有视频地址时走音频落盘。 */
      audioUrl?: string
      /** 上游只回了裸 base64 时用。 */
      audioBase64?: string
      model?: string
      taskId?: string
      threadId?: string
      billing?: VideoBillingSource
      /** 这条任务请求的输出封装(只有 mov 需要传:落盘按它定扩展名 / mime)。 */
      outputFormat?: 'mov'
    }) =>
      safeInvoke<{ ok: boolean; localPath?: string; remoteUrl?: string; error?: string }>(
        'video-workbench:repersist', payload,
      ),
    projectFile: {
      defaultPath: (name: string) =>
        safeInvoke<{ path: string; appVersion: string }>('video-workbench:project-default-path', { name }),
      pickSavePath: (defaultPath: string) =>
        safeInvoke<{ path: string | null }>('video-workbench:project-pick-save-path', { defaultPath }),
      write: (path: string, json: string) =>
        safeInvoke<{ ok: true; path: string } | { ok: false; reason: string }>(
          'video-workbench:project-write', { path, json },
        ),
      pickOpen: () => safeInvoke<{ path: string | null }>('video-workbench:project-pick-open'),
      read: (path: string) =>
        safeInvoke<
          | { ok: true; path: string; text: string }
          | { ok: false; code: 'not-found' | 'not-project-file' | 'too-large' | 'io'; reason: string }
        >('video-workbench:project-read', { path }),
    },
    badcase: {
      report: (input: VideoBadcaseReportInput) =>
        safeInvoke<VideoBadcaseReportResult>('video-workbench:badcase-report', input),
      query: (taskId: string) =>
        safeInvoke<VideoBadcaseQueryResult>('video-workbench:badcase-query', taskId),
    },
    cloudBackup: {
      list: () =>
        safeInvoke<WorkbenchBackupResult<{ items: WorkbenchBackupItem[] }>>('workbench-backup:list'),
      put: (input: { dramaId: string } & WorkbenchBackupPutInput) =>
        safeInvoke<WorkbenchBackupResult<WorkbenchBackupPutData>>('workbench-backup:put', input),
      get: (dramaId: string, version?: string) =>
        safeInvoke<WorkbenchBackupResult<WorkbenchBackupGetData>>('workbench-backup:get', { dramaId, version }),
      versions: (dramaId: string) =>
        safeInvoke<WorkbenchBackupResult<{ versions: WorkbenchBackupVersion[] }>>('workbench-backup:versions', { dramaId }),
      remove: (dramaId: string, opts?: { permanent?: boolean }) =>
        safeInvoke<WorkbenchBackupResult<WorkbenchBackupRemoveData>>('workbench-backup:remove', {
          dramaId,
          permanent: opts?.permanent === true,
        }),
      trashList: () =>
        safeInvoke<WorkbenchBackupResult<{ items: WorkbenchBackupTrashItem[] }>>('workbench-backup:trash-list'),
      trashGet: (trashId: string, version?: string) =>
        safeInvoke<WorkbenchBackupResult<WorkbenchBackupGetData>>('workbench-backup:trash-get', { trashId, version }),
      trashRestore: (trashId: string) =>
        safeInvoke<WorkbenchBackupResult<{ dramaId: string; version: string }>>('workbench-backup:trash-restore', { trashId }),
      trashConfirm: (trashId: string) =>
        safeInvoke<WorkbenchBackupResult<{ purgeAfter: number }>>('workbench-backup:trash-confirm', { trashId }),
      trashPurge: (trashId: string) =>
        safeInvoke<WorkbenchBackupResult<{ removed: number }>>('workbench-backup:trash-purge', { trashId }),
    },
  },

  fs: {
    readText: (p: string) =>
      safeInvoke<{ content: string; mtime: number }>(IPC_CHANNELS.FILE_EXPLORER.READ_TEXT, p),
    readBinary: (p: string) =>
      safeInvoke<{ ok: true; base64: string; mime: string } | { ok: false; reason: string }>(IPC_CHANNELS.FILE_EXPLORER.READ_BINARY, p),
    writeText: (p: string, content: string) =>
      safeInvoke<{ mtime: number }>(IPC_CHANNELS.FILE_EXPLORER.WRITE_TEXT, { path: p, content }),
    listDir: (p: string) =>
      safeInvoke<FileExplorerNode[]>(IPC_CHANNELS.FILE_EXPLORER.LIST_DIR, p),
    stat: (p: string) =>
      safeInvoke<FileExplorerStat>(IPC_CHANNELS.FILE_EXPLORER.STAT, p),
    trash: (p: string) =>
      safeInvoke<{ ok: true } | { ok: false; reason: string }>(IPC_CHANNELS.FILE_EXPLORER.TRASH, p),
    rename: (oldPath: string, newName: string) =>
      safeInvoke<{ ok: true; newPath: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.RENAME,
        { oldPath, newName },
      ),
    createFile: (parentDir: string, name: string) =>
      safeInvoke<{ ok: true; path: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.CREATE_FILE,
        { parentDir, name },
      ),
    createFolder: (parentDir: string, name: string) =>
      safeInvoke<{ ok: true; path: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.CREATE_FOLDER,
        { parentDir, name },
      ),
    copy: (sources: string[], destDir: string) =>
      safeInvoke<{ ok: true; written: string[] } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.COPY,
        { sources, destDir },
      ),
    importExternal: (sources: string[], destDir: string) =>
      safeInvoke<
        { ok: true; written: string[] } | { ok: false; reason: string; written?: string[] }
      >(IPC_CHANNELS.FILE_EXPLORER.IMPORT_EXTERNAL, { sources, destDir }),
    move: (sources: string[], destDir: string) =>
      safeInvoke<{ ok: true; written: string[] } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.MOVE,
        { sources, destDir },
      ),
    openInTerminal: (p: string) =>
      safeInvoke<{ ok: true } | { ok: false; reason: string }>(
        IPC_CHANNELS.FILE_EXPLORER.OPEN_IN_TERMINAL,
        p,
      ),
    pickFolder: () =>
      safeInvoke<string | null>(IPC_CHANNELS.FILE_EXPLORER.PICK_FOLDER),
    watchStart: (p: string) =>
      safeInvoke<void>(IPC_CHANNELS.FILE_EXPLORER.WATCH_START, p),
    watchStop: (p: string) =>
      safeInvoke<void>(IPC_CHANNELS.FILE_EXPLORER.WATCH_STOP, p),
    onWatchEvent: (cb: (e: FileExplorerWatchEvent) => void) => {
      const handler = (_evt: IpcRendererEvent, e: FileExplorerWatchEvent): void => cb(e)
      ipcRenderer.on(IPC_CHANNELS.FILE_EXPLORER.WATCH_EVENT, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.FILE_EXPLORER.WATCH_EVENT, handler)
    },
  },

  attachments: {
    listTree: () =>
      safeInvoke<FileExplorerNode[]>(IPC_CHANNELS.ATTACHMENTS.LIST_TREE),
    onChanged: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC_CHANNELS.ATTACHMENTS.CHANGED, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.ATTACHMENTS.CHANGED, handler)
    },
    readThumb: (p: string) =>
      safeInvoke<
        { ok: true; base64: string; mime: string } | { ok: false; reason: string }
      >(IPC_CHANNELS.ATTACHMENTS.READ_THUMB, p),
    resolveRefImage: (p: string) =>
      safeInvoke<{ ok: true; url: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.ATTACHMENTS.RESOLVE_REF_IMAGE,
        p,
      ),
    resolveRefMedia: (p: string) =>
      safeInvoke<
        | { ok: true; url: string; fingerprint?: { size: number; mtimeMs: number } }
        | { ok: false; reason: string }
      >(IPC_CHANNELS.ATTACHMENTS.RESOLVE_REF_MEDIA, p),
    verifyUploadedMaterials: (args) =>
      safeInvoke<
        Array<{
          keep: boolean
          local: 'same' | 'changed' | 'missing' | 'unverifiable'
          remote: 'alive' | 'dead' | 'unknown' | 'skipped'
        }>
      >(IPC_CHANNELS.ATTACHMENTS.VERIFY_UPLOADED_MATERIALS, args),
    readMediaThumb: (args: { path?: string; url?: string; size?: number }) =>
      safeInvoke<
        | { ok: true; base64: string; mime: string; width?: number; height?: number }
        | { ok: false; reason: string }
      >(IPC_CHANNELS.ATTACHMENTS.MEDIA_THUMB, args),
    ensureVideoPoster: (videoUrl: string) =>
      safeInvoke<
        | { ok: true; posterUrl: string; generated: boolean }
        | { ok: false; reason: string }
      >(IPC_CHANNELS.ATTACHMENTS.ENSURE_VIDEO_POSTER, videoUrl),
    save: (args: { threadId: string; name: string; mime: string; base64: string }) =>
      safeInvoke<{ ok: true; path: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.ATTACHMENTS.SAVE,
        args,
      ),
    saveFromUrl: (args: { threadId: string; name: string; url: string }) =>
      safeInvoke<{ ok: true; path: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.ATTACHMENTS.SAVE_FROM_URL,
        args,
      ),
  },

  // ============ 画布快照 checkpoint ============
  canvas: {
    saveCheckpoint: (args: { name?: string; snapshotJson: string; shapeCount?: number }) =>
      safeInvoke<{ ok: true; checkpointId: string; path: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.CANVAS.SAVE_CHECKPOINT,
        args,
      ),
    readCheckpoint: (args: { checkpointId: string }) =>
      safeInvoke<{ ok: true; checkpointId: string; json: string } | { ok: false; reason: string }>(
        IPC_CHANNELS.CANVAS.READ_CHECKPOINT,
        args,
      ),
    listCheckpoints: () =>
      safeInvoke<CanvasCheckpointMeta[]>(IPC_CHANNELS.CANVAS.LIST_CHECKPOINTS),
  },

  // ============ 系统主题监听 ============
  onNativeThemeChanged: (callback: (data: { shouldUseDarkColors: boolean; prefersReducedTransparency: boolean }) => void) => {
    ipcRenderer.on(IPC_CHANNELS.SYSTEM.NATIVE_THEME_CHANGED, (_event, data) => callback(data))
  },

  removeNativeThemeListener: () => {
    ipcRenderer.removeAllListeners(IPC_CHANNELS.SYSTEM.NATIVE_THEME_CHANGED)
  },

  // ============ 界面比例 / 字号 / 顶部横幅偏好 ============
  display: {
    getPreferences: () =>
      safeInvoke<DisplayPreferencesSnapshot>(IPC_CHANNELS.DISPLAY.GET_PREFERENCES),
    setPreferences: (patch: DisplayPreferencesPatch) =>
      safeInvoke<DisplayPreferencesSnapshot>(IPC_CHANNELS.DISPLAY.SET_PREFERENCES, patch),
    stepZoom: (direction: ZoomStepDirection) =>
      safeInvoke<DisplayPreferencesSnapshot>(IPC_CHANNELS.DISPLAY.STEP_ZOOM, direction),
    onChanged: (handler: (snapshot: DisplayPreferencesSnapshot) => void) =>
      safeOnWithCleanup<DisplayPreferencesSnapshot>(
        IPC_CHANNELS.DISPLAY.CHANGED,
        handler,
        IPC_CHANNELS.DISPLAY_EVENTS,
      ),
  },

  // ============ 宫格拆图 ============
  storyboardSplitSubmit: (payload: any) =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.SUBMIT, payload),

  storyboardSplitCancel: (taskId: string) =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.CANCEL, { taskId }),

  storyboardSplitGetConfig: () =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.GET_CONFIG),

  storyboardSplitSetCredentials: (creds: any) =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.SET_CREDENTIALS, creds),

  storyboardSplitSetDefaults: (config: any) =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.SET_DEFAULTS, config),

  storyboardSplitDeleteRemote: (cosPaths: string[]) =>
    safeInvoke(IPC_CHANNELS.STORYBOARD_SPLIT.DELETE_REMOTE, cosPaths),

  onStoryboardSplitEvent: (callback: (channel: string, data: any) => void) => {
    for (const ch of IPC_CHANNELS.STORYBOARD_SPLIT_EVENTS) {
      ipcRenderer.on(ch, (_event: IpcRendererEvent, data: any) => callback(ch, data))
    }
  },

  removeStoryboardSplitListeners: () => {
    for (const ch of IPC_CHANNELS.STORYBOARD_SPLIT_EVENTS) {
      ipcRenderer.removeAllListeners(ch)
    }
  },

  // ============ 智能去字幕 ============
  smartEraseSubmit: (payload: EraseSubmitPayload) =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.SUBMIT, payload),

  smartEraseCancel: (taskId: string) =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.CANCEL, { taskId }),

  smartEraseGetConfig: () =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.GET_CONFIG),

  smartEraseSetCredentials: (creds) =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.SET_CREDENTIALS, creds),

  smartEraseDeleteRemote: (cosPaths: string[]) =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.DELETE_REMOTE, cosPaths),

  smartEraseDownloadFile: (url: string, suggestedName: string) =>
    safeInvoke(IPC_CHANNELS.SMART_ERASE.DOWNLOAD_FILE, { url, suggestedName }),

  onSmartEraseEvent: (callback) => {
    for (const ch of IPC_CHANNELS.SMART_ERASE_EVENTS) {
      ipcRenderer.on(ch, (_event: IpcRendererEvent, data: any) => callback(ch, data))
    }
  },

  removeSmartEraseListeners: () => {
    for (const ch of IPC_CHANNELS.SMART_ERASE_EVENTS) {
      ipcRenderer.removeAllListeners(ch)
    }
  },

  // 包裹 try/catch 是因为 webUtils.getPathForFile 在传入非 File 对象时会抛异常
  // （而合成 File 只是返回 ""，二者必须区分但对调用方都视作 FILE_PATH_UNAVAILABLE）
  getFilePath: (file: File): string => {
    try { return webUtils.getPathForFile(file) }
    catch { return '' }
  },

  // ============ 通用事件监听 ============
  // 允许的通道：更新事件 + 系统事件
  //
  // 返回值是 unsubscribe 函数。这是和老版本签名(返回 void)的唯一区别 ——
  // 旧调用方仍然兼容(忽略返回值即可); 新调用方可以靠它精确卸载自己挂的那
  // 个 wrapper, 不再需要走 off(channel) 把同通道上别人的订阅一起带走。
  //
  // 为什么这是个 bug 修复: 旧设计里每次 .on(channel, cb) 都会创建一个新的
  // wrapper closure (_event, ...args) => cb(...args), 而 off(channel) 用
  // removeAllListeners 一锅端 —— 同通道两个订阅者其中一个 off, 另一个会
  // 被静默删除。新增 unsubscribe 让单个订阅者可以独立摘掉自己。
  on: (channel: string, callback: (...args: any[]) => void): (() => void) => {
    const allowedChannels = [
      ...IPC_CHANNELS.UPDATE_EVENTS,
      IPC_CHANNELS.SYSTEM.NATIVE_THEME_CHANGED,
      'updater:download-retry',
      ...IPC_CHANNELS.STORYBOARD_SPLIT_EVENTS,
      ...IPC_CHANNELS.SMART_ERASE_EVENTS,
    ]
    if (!allowedChannels.includes(channel)) {
      console.warn(`[Preload] 不允许监听的通道: ${channel}`)
      return () => {}
    }
    const wrapper = (_event: IpcRendererEvent, ...args: any[]): void => callback(...args)
    ipcRenderer.on(channel, wrapper)
    return () => ipcRenderer.removeListener(channel, wrapper)
  },

  off: (channel: string) => {
    const allowedChannels = [
      ...IPC_CHANNELS.UPDATE_EVENTS,
      IPC_CHANNELS.SYSTEM.NATIVE_THEME_CHANGED,
      'updater:download-retry',
      ...IPC_CHANNELS.STORYBOARD_SPLIT_EVENTS,
      ...IPC_CHANNELS.SMART_ERASE_EVENTS,
    ]
    if (allowedChannels.includes(channel)) {
      ipcRenderer.removeAllListeners(channel)
    }
  }
}

// ==================== 暴露 API 到渲染进程 ====================
// contextIsolation: false — 直接赋值 window（contextBridge 在此模式下不可用）

;(window as any).electronAPI = electronAPI

console.log('Electron preload 已加载，electronAPI 可用')

// ==================== 导出通道常量（类型已在定义处导出） ====================

export { IPC_CHANNELS }

// 全局类型声明已移至 src/types/index.ts
