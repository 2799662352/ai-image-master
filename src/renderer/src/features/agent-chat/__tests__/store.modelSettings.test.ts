// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentModelContextApplyResult,
  AgentModelContextSnapshotResult,
  AgentModelSelectionApplyPayload,
  AgentModelSelectionApplyResult,
  AgentModelSettingsCatalog,
  AgentModelSettingsCatalogResult,
  AgentModelSettingsEntry,
} from '../../../../../types/agent'

const LEGACY_SELECTED_MODEL_STORAGE_KEY = 'catimation.agent.selectedModel'
const CANONICAL_SELECTED_MODEL_STORAGE_KEY = 'agent.selectedModel:v2'
const MODEL_REASONING_STORAGE_KEY = 'agent.modelReasoningByModel:v1'
const MODEL_CONTEXT_STORAGE_KEY = 'agent.modelContextByModel:v1'

async function loadFreshStore() {
  vi.resetModules()
  const { useAgentChatStore } = await import('../store')
  return useAgentChatStore
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  let reject!: Deferred<T>['reject']
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function catalogEntry(
  id: string,
  gatewayId: string,
  overrides: Partial<AgentModelSettingsEntry> = {},
): AgentModelSettingsEntry {
  return {
    id,
    displayName: id,
    description: `${id} entry`,
    hidden: false,
    isDefault: false,
    family: 'openai',
    route: {
      gatewayId,
      channelId: `${gatewayId}-standard`,
      modelId: id,
      family: 'openai',
    },
    availability: { status: 'available' },
    capabilities: {
      model: id,
      provider: gatewayId,
      defaultContextWindow: 272_000,
      contextOptions: [
        { value: 272_000, experimental: false },
        { value: 1_000_000, experimental: true },
      ],
      defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    },
    ...overrides,
  }
}

function modelCatalog(
  gatewayId = 'apiyi',
  source: AgentModelSettingsCatalog['source'] = 'codex',
): AgentModelSettingsCatalog {
  return {
    gatewayId,
    revision: `${gatewayId}-catalog-1`,
    source,
    models: [
      catalogEntry('gpt-5.6-sol', gatewayId, {
        displayName: 'GPT-5.6 Sol',
        description: 'Frontier coding model',
        isDefault: true,
        capabilities: {
          model: 'gpt-5.6-sol',
          provider: gatewayId,
          defaultContextWindow: 372_000,
          contextOptions: [
            { value: 372_000, experimental: false },
            { value: 1_000_000, experimental: true },
          ],
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      }),
      catalogEntry('gpt-5.5', gatewayId, {
        displayName: 'GPT-5.5',
        description: 'Stable coding model',
      }),
    ],
  }
}

function grokCatalog(
  gatewayId: 'apiyi' | 'rightcode',
  contextWindow: 500_000 | 1_000_000,
): AgentModelSettingsCatalog {
  return {
    gatewayId,
    revision: `${gatewayId}-grok-catalog-1`,
    source: 'fallback',
    models: [catalogEntry('grok-4.5', gatewayId, {
      displayName: 'Grok 4.5',
      description: 'Grok coding model',
      isDefault: true,
      family: 'xai',
      route: {
        gatewayId,
        channelId: `${gatewayId}-grok`,
        modelId: 'grok-4.5',
        family: 'xai',
      },
      capabilities: {
        model: 'grok-4.5',
        provider: gatewayId,
        defaultContextWindow: contextWindow,
        contextOptions: [{ value: contextWindow, experimental: false }],
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
    })],
  }
}

function confirmedSelection(
  payload: AgentModelSelectionApplyPayload,
): Extract<AgentModelSelectionApplyResult, { ok: true }> {
  return {
    ok: true,
    data: {
      gatewayId: payload.gatewayId,
      channelId: `${payload.gatewayId}-standard`,
      modelId: payload.modelId,
      contextWindow: payload.contextWindow,
      autoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
      catalogRevision: payload.catalogRevision,
      backendEpoch: 1,
      threadRestored: false,
      requestVersion: payload.requestVersion,
    },
  }
}

function installModelSettingsApi(api: {
  getModelSettingsCatalog?: () => Promise<AgentModelSettingsCatalogResult>
  getModelContextConfig?: () => Promise<AgentModelContextSnapshotResult>
  applyModelContext?: (
    payload: {
      threadId?: string
      model: string
      contextWindow: number
      requestVersion: number
    },
  ) => Promise<AgentModelContextApplyResult>
  applyModelSelection?: (
    payload: AgentModelSelectionApplyPayload,
  ) => Promise<AgentModelSelectionApplyResult>
}): void {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    agent: api,
  }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
  vi.resetModules()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('useAgentChatStore model settings persistence', () => {
  it('initializes the active Context from the selected default model', async () => {
    const store = await loadFreshStore()

    expect(store.getState().selectedModelId).toBe('gpt-5.5')
    expect(store.getState().activeModelContextWindow).toBe(272_000)
  })

  it('migrates a legacy effort picker id and immediately establishes the v2 boundary', async () => {
    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.5-xhigh')

    const firstStore = await loadFreshStore()

    expect(firstStore.getState().selectedModelId).toBe('gpt-5.5')
    expect(firstStore.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
    expect(JSON.parse(localStorage.getItem(MODEL_REASONING_STORAGE_KEY) ?? '{}')).toEqual({
      'gpt-5.5': 'xhigh',
    })

    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.4-high')
    localStorage.removeItem(MODEL_REASONING_STORAGE_KEY)
    const secondStore = await loadFreshStore()

    expect(secondStore.getState().selectedModelId).toBe('gpt-5.5')
    expect(secondStore.getState().modelReasoningEffortByModel).toEqual({})
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
  })

  it('retries legacy effort migration after its reasoning-map write hits quota', async () => {
    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.5-xhigh')
    const nativeSetItem = Storage.prototype.setItem
    let failReasoningWrite = true
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ): void {
      if (key === MODEL_REASONING_STORAGE_KEY && failReasoningWrite) {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
      }
      nativeSetItem.call(this, key, value)
    })

    const firstStore = await loadFreshStore()

    expect(firstStore.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(localStorage.getItem(MODEL_REASONING_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBeNull()

    failReasoningWrite = false
    const secondStore = await loadFreshStore()

    expect(secondStore.getState().selectedModelId).toBe('gpt-5.5')
    expect(secondStore.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(JSON.parse(localStorage.getItem(MODEL_REASONING_STORAGE_KEY) ?? '{}')).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
  })

  it('retries only the v2 boundary after its write fails', async () => {
    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.5-xhigh')
    const nativeSetItem = Storage.prototype.setItem
    let failCanonicalWrite = true
    let reasoningWrites = 0
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ): void {
      if (key === MODEL_REASONING_STORAGE_KEY) reasoningWrites += 1
      if (key === CANONICAL_SELECTED_MODEL_STORAGE_KEY && failCanonicalWrite) {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
      }
      nativeSetItem.call(this, key, value)
    })

    const firstStore = await loadFreshStore()
    expect(firstStore.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBeNull()
    expect(reasoningWrites).toBe(1)

    failCanonicalWrite = false
    const secondStore = await loadFreshStore()

    expect(secondStore.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'xhigh',
    })
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
    expect(reasoningWrites).toBe(1)
  })

  it('treats a v2 effort-looking slug as canonical and never lets legacy storage override it', async () => {
    localStorage.setItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.5-xhigh')
    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.4-high')

    const store = await loadFreshStore()

    expect(store.getState().selectedModelId).toBe('gpt-5.5-xhigh')
    expect(store.getState().modelReasoningEffortByModel).toEqual({})
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5-xhigh')
  })

  it('preserves an unknown v2 slug across cold reload and sends that exact model', async () => {
    localStorage.setItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY, 'vendor-future-1m')
    const sendMessage = vi.fn().mockResolvedValue({ threadId: 'thread-future' })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      agent: {
        sendMessage,
        cancel: vi.fn().mockResolvedValue(undefined),
      },
    }

    const firstStore = await loadFreshStore()
    expect(firstStore.getState().selectedModelId).toBe('vendor-future-1m')
    const store = await loadFreshStore()
    expect(store.getState().selectedModelId).toBe('vendor-future-1m')

    store.setState({
      input: 'future model request',
      attachments: [],
      pendingReferences: [],
      messages: [],
      isRunning: false,
    } as never)
    await store.getState().send()

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      model: 'vendor-future-1m',
    }))
  })

  it.each(['', '   '])(
    'treats an empty or whitespace-only v2 slug %j as invalid without reviving legacy semantics',
    async (canonicalModel) => {
      localStorage.setItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY, canonicalModel)
      localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.4-high')

      const store = await loadFreshStore()

      expect(store.getState().selectedModelId).toBe('gpt-5.5')
      expect(store.getState().modelReasoningEffortByModel).toEqual({})
      expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
    },
  )

  it('preserves an existing per-model effort while migrating the legacy selected model', async () => {
    localStorage.setItem(LEGACY_SELECTED_MODEL_STORAGE_KEY, 'gpt-5.5-xhigh')
    localStorage.setItem(
      MODEL_REASONING_STORAGE_KEY,
      JSON.stringify({ 'gpt-5.5': 'low' }),
    )

    const store = await loadFreshStore()

    expect(store.getState().selectedModelId).toBe('gpt-5.5')
    expect(store.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.5': 'low',
    })
    expect(JSON.parse(localStorage.getItem(MODEL_REASONING_STORAGE_KEY) ?? '{}')).toEqual({
      'gpt-5.5': 'low',
    })
  })

  it('persists ordinary reasoning per model without changing the Plan preference', async () => {
    const store = await loadFreshStore()
    store.setState({ planReasoningEffort: 'high' } as never)

    store.getState().setModelReasoningEffort('gpt-5.6-sol', 'max')

    expect(store.getState().modelReasoningEffortByModel).toEqual({
      'gpt-5.6-sol': 'max',
    })
    expect(store.getState().planReasoningEffort).toBe('high')
    expect(JSON.parse(localStorage.getItem(MODEL_REASONING_STORAGE_KEY) ?? '{}')).toEqual({
      'gpt-5.6-sol': 'max',
    })
  })

  it('drops malformed persisted JSON without failing module initialization', async () => {
    localStorage.setItem(MODEL_REASONING_STORAGE_KEY, '{broken')
    localStorage.setItem(MODEL_CONTEXT_STORAGE_KEY, '{broken')

    const store = await loadFreshStore()

    expect(store.getState().modelReasoningEffortByModel).toEqual({})
    expect(store.getState().modelContextWindowByModel).toEqual({})
  })

  it('keeps only safe own entries with valid efforts and finite positive integer contexts', async () => {
    localStorage.setItem(
      MODEL_REASONING_STORAGE_KEY,
      '{"valid":"max","automatic":"auto","bad":"future-level","numeric":1,"__proto__":"high"}',
    )
    localStorage.setItem(
      MODEL_CONTEXT_STORAGE_KEY,
      '{"valid":200000,"zero":0,"negative":-1,"fractional":1.5,"string":"200000","overflow":1e400,"__proto__":100000}',
    )

    const store = await loadFreshStore()
    const state = store.getState()

    expect(state.modelReasoningEffortByModel).toEqual({
      valid: 'max',
      automatic: 'auto',
    })
    expect(state.modelContextWindowByModel).toEqual({ valid: 200_000 })
    expect(Object.prototype.hasOwnProperty.call(state.modelReasoningEffortByModel, '__proto__')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(state.modelContextWindowByModel, '__proto__')).toBe(false)
  })

  it('keeps reasoning in session and surfaces then clears its persistence warning', async () => {
    const store = await loadFreshStore()
    const nativeSetItem = Storage.prototype.setItem
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ): void {
      if (key === MODEL_REASONING_STORAGE_KEY) {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
      }
      nativeSetItem.call(this, key, value)
    })

    store.getState().setModelReasoningEffort('gpt-5.6-sol', 'max')
    expect(store.getState().modelReasoningEffortByModel['gpt-5.6-sol']).toBe('max')
    expect(store.getState().modelSettingsPersistenceWarnings.reasoning).toMatch(
      /仅本次会话.*未能持久化/,
    )

    setItem.mockRestore()
    store.getState().setModelReasoningEffort('gpt-5.6-sol', 'high')
    expect(store.getState().modelSettingsPersistenceWarnings.reasoning).toBeUndefined()
  })

  it('commits a successful Context apply in memory when persistence fails', async () => {
    const applyModelContext = vi.fn(
      async (payload: {
        threadId?: string
        model: string
        contextWindow: number
        requestVersion: number
      }): Promise<AgentModelContextApplyResult> => ({
        ok: true,
        data: {
          model: payload.model,
          contextWindow: payload.contextWindow,
          autoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
          threadRestored: false,
          requestVersion: payload.requestVersion,
        },
      }),
    )
    installModelSettingsApi({ applyModelContext })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)
    const nativeSetItem = Storage.prototype.setItem
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ): void {
      if (key === MODEL_CONTEXT_STORAGE_KEY) {
        throw new DOMException('Storage disabled', 'SecurityError')
      }
      nativeSetItem.call(this, key, value)
    })

    await expect(
      store.getState().setModelContextWindow(1_000_000),
    ).resolves.toBe(true)
    expect(store.getState().activeModelContextWindow).toBe(1_000_000)
    expect(store.getState().modelContextWindowByModel['gpt-5.6-sol']).toBe(1_000_000)
    expect(store.getState().modelSettingsPersistenceWarnings.context).toMatch(
      /仅本次会话.*未能持久化/,
    )

    setItem.mockRestore()
    await expect(
      store.getState().setModelContextWindow(1_000_000),
    ).resolves.toBe(true)
    expect(store.getState().modelSettingsPersistenceWarnings.context).toBeUndefined()
    expect(applyModelContext).toHaveBeenCalledTimes(1)
  })

  it('commits model selection in session when the v2 boundary cannot persist', async () => {
    installModelSettingsApi({
      applyModelSelection: async (payload) => confirmedSelection(payload),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 272_000,
      modelContextWindowByModel: {
        'gpt-5.6-sol': 272_000,
        'gpt-5.5': 272_000,
      },
      modelSettingsCatalog: modelCatalog(),
    } as never)
    const nativeSetItem = Storage.prototype.setItem
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ): void {
      if (key === CANONICAL_SELECTED_MODEL_STORAGE_KEY) {
        throw new DOMException('Storage disabled', 'SecurityError')
      }
      nativeSetItem.call(this, key, value)
    })

    await store.getState().setSelectedModel('gpt-5.5')
    expect(store.getState().selectedModelId).toBe('gpt-5.5')
    expect(store.getState().modelSettingsPersistenceWarnings.model).toMatch(
      /仅本次会话.*未能持久化/,
    )

    setItem.mockRestore()
    await store.getState().setSelectedModel('gpt-5.6-sol')
    expect(store.getState().modelSettingsPersistenceWarnings.model).toBeUndefined()
  })

  it('ignores a persisted model context unsupported by the active Gateway', async () => {
    const applyModelSelection = vi.fn(async (
      payload: AgentModelSelectionApplyPayload,
    ) => confirmedSelection(payload))
    installModelSettingsApi({ applyModelSelection })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.5',
      activeModelContextWindow: 272_000,
      modelContextWindowByModel: { 'grok-4.5': 1_000_000 },
      modelSettingsCatalog: grokCatalog('apiyi', 500_000),
    } as never)

    await store.getState().setSelectedModel('grok-4.5')

    expect(applyModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'grok-4.5',
      contextWindow: 500_000,
    }))
  })
})

describe('useAgentChatStore model settings lifecycle', () => {
  it('serializes Context IPC and coalesces queued intents against a busy Manager', async () => {
    const gates = [
      deferred<void>(),
      deferred<void>(),
    ]
    const calls: Array<{
      model: string
      contextWindow: number
      requestVersion: number
    }> = []
    let busy = false
    let effectiveContext = 200_000
    installModelSettingsApi({
      applyModelContext: vi.fn(async (payload: {
        threadId?: string
        model: string
        contextWindow: number
        requestVersion: number
      }): Promise<AgentModelContextApplyResult> => {
        calls.push(payload)
        if (busy) {
          return {
            ok: false,
            error: 'Another model context transaction is already in progress',
            stage: 'busy',
            previousConfig: {
              modelContextWindow: effectiveContext,
              modelAutoCompactTokenLimit: Math.floor(effectiveContext * 0.9),
            },
            attemptedConfig: {
              modelContextWindow: payload.contextWindow,
              modelAutoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
            },
            requestVersion: payload.requestVersion,
            rollback: {
              ok: true,
              activeConfig: {
                modelContextWindow: effectiveContext,
                modelAutoCompactTokenLimit: Math.floor(effectiveContext * 0.9),
              },
            },
          }
        }
        busy = true
        const gate = gates[calls.length - 1]
        await gate.promise
        effectiveContext = payload.contextWindow
        busy = false
        return {
          ok: true,
          data: {
            model: payload.model,
            contextWindow: payload.contextWindow,
            autoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
            threadRestored: false,
            requestVersion: payload.requestVersion,
          },
        }
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 200_000,
      modelContextWindowByModel: {},
    } as never)

    const first = store.getState().setModelContextWindow(372_000)
    const superseded = store.getState().setModelContextWindow(1_000_000)
    const latest = store.getState().setModelContextWindow(372_000)

    await vi.waitFor(() => expect(calls).toHaveLength(1))
    gates[0].resolve()
    await expect(first).resolves.toBe(true)
    await expect(superseded).resolves.toBe(false)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls.map((call) => call.contextWindow)).toEqual([372_000, 372_000])
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelContextPending?.requestVersion).toBe(
      calls[1].requestVersion,
    )

    gates[1].resolve()
    await expect(latest).resolves.toBe(true)
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelContextWindowByModel).toEqual({
      'gpt-5.6-sol': 372_000,
    })
    expect(store.getState().modelContextPending).toBeUndefined()
  })

  it('keeps the original model when the latest of two racing switches fails', async () => {
    const firstGate = deferred<AgentModelSelectionApplyResult>()
    const calls: AgentModelSelectionApplyPayload[] = []
    installModelSettingsApi({
      applyModelSelection: vi.fn(async (
        payload: AgentModelSelectionApplyPayload,
      ): Promise<AgentModelSelectionApplyResult> => {
        calls.push(payload)
        if (calls.length === 1) return firstGate.promise
        return {
          ok: false,
          error: 'B restart failed',
          kind: 'transient',
          stage: 'restart',
          retryable: true,
          recoveryRequired: false,
          requestVersion: payload.requestVersion,
          previous: confirmedSelection({
            ...payload,
            modelId: 'gpt-5.6-sol',
            contextWindow: 372_000,
          }).data,
          rollback: {
            ok: true,
            snapshot: confirmedSelection({
              ...payload,
              modelId: 'gpt-5.6-sol',
              contextWindow: 372_000,
            }).data,
          },
        }
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {
        'gpt-5.5': 272_000,
        'gpt-5.6-sol': 1_000_000,
      },
      modelSettingsCatalog: modelCatalog(),
    } as never)

    const staleSwitch = store.getState().setSelectedModel('gpt-5.5')
    const latestSwitch = store.getState().setSelectedModel('gpt-5.6-sol')
    await expect(latestSwitch).resolves.toBe(false)
    expect(store.getState().modelSelectionFailedIntent?.modelId).toBe('gpt-5.6-sol')

    // The stale first response resolves later and must be discarded silently.
    firstGate.resolve(confirmedSelection({
      gatewayId: 'apiyi',
      modelId: 'gpt-5.5',
      contextWindow: 272_000,
      catalogRevision: 'apiyi-catalog-1',
      requestVersion: 1,
    }))
    await expect(staleSwitch).resolves.toBe(false)

    expect(calls.map((call) => call.modelId)).toEqual([
      'gpt-5.5',
      'gpt-5.6-sol',
    ])
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelSelectionFailedIntent?.modelId).toBe('gpt-5.6-sol')
  })

  it('commits only the latest of two racing switches when both succeed', async () => {
    const firstGate = deferred<AgentModelSelectionApplyResult>()
    const calls: AgentModelSelectionApplyPayload[] = []
    installModelSettingsApi({
      applyModelSelection: vi.fn(async (payload) => {
        calls.push(payload)
        if (calls.length === 1) return firstGate.promise
        return confirmedSelection(payload)
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {
        'gpt-5.5': 272_000,
        'gpt-5.6-sol': 372_000,
      },
      modelSettingsCatalog: modelCatalog(),
    } as never)

    const switchToA = store.getState().setSelectedModel('gpt-5.5')
    const switchBackToB = store.getState().setSelectedModel('gpt-5.6-sol')
    expect(calls[0]).toMatchObject({ modelId: 'gpt-5.5', contextWindow: 272_000 })

    await expect(switchBackToB).resolves.toBe(true)
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')

    firstGate.resolve(confirmedSelection(calls[0]))
    await expect(switchToA).resolves.toBe(false)

    expect(calls).toEqual([
      expect.objectContaining({ modelId: 'gpt-5.5', contextWindow: 272_000 }),
      expect.objectContaining({ modelId: 'gpt-5.6-sol', contextWindow: 372_000 }),
    ])
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelContextWindowByModel).toMatchObject({
      'gpt-5.5': 272_000,
      'gpt-5.6-sol': 372_000,
    })
  })

  it('still commits the final model when the earlier racing switch fails', async () => {
    const firstGate = deferred<AgentModelSelectionApplyResult>()
    const calls: AgentModelSelectionApplyPayload[] = []
    installModelSettingsApi({
      getModelSettingsCatalog: async () => ({
        ok: true,
        data: modelCatalog(),
      }),
      getModelContextConfig: async () => ({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
          recoveryRequired: false,
        },
      }),
      applyModelSelection: vi.fn(async (
        payload: AgentModelSelectionApplyPayload,
      ): Promise<AgentModelSelectionApplyResult> => {
        calls.push(payload)
        if (calls.length === 1) return firstGate.promise
        return confirmedSelection(payload)
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {
        'gpt-5.5': 272_000,
        'gpt-5.6-sol': 372_000,
      },
      modelSettingsCatalog: modelCatalog(),
    } as never)

    const switchToA = store.getState().setSelectedModel('gpt-5.5')
    const switchBackToB = store.getState().setSelectedModel('gpt-5.6-sol')
    await expect(switchBackToB).resolves.toBe(true)

    firstGate.resolve({
      ok: false,
      error: 'A restart failed',
      kind: 'transient',
      stage: 'restart',
      retryable: true,
      recoveryRequired: false,
      requestVersion: calls[0].requestVersion,
      previous: confirmedSelection({
        ...calls[0],
        modelId: 'gpt-5.6-sol',
        contextWindow: 372_000,
      }).data,
      rollback: {
        ok: true,
        snapshot: confirmedSelection({
          ...calls[0],
          modelId: 'gpt-5.6-sol',
          contextWindow: 372_000,
        }).data,
      },
    })
    await expect(switchToA).resolves.toBe(false)

    expect(calls.map((call) => [call.modelId, call.contextWindow])).toEqual([
      ['gpt-5.5', 272_000],
      ['gpt-5.6-sol', 372_000],
    ])
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    // The stale failure must not surface an error over the committed switch.
    expect(store.getState().modelSelectionError).toBeUndefined()
    expect(store.getState().modelSettingsError).toBeUndefined()
  })

  it('drops an in-flight old-gateway selection after invalidation and reconciles by fresh load', async () => {
    const firstGate = deferred<AgentModelSelectionApplyResult>()
    const catalogResult = deferred<AgentModelSettingsCatalogResult>()
    const snapshotResult = deferred<AgentModelContextSnapshotResult>()
    const getModelSettingsCatalog = vi.fn(() => catalogResult.promise)
    const getModelContextConfig = vi.fn(() => snapshotResult.promise)
    const applyModelSelection = vi.fn(
      (_payload: AgentModelSelectionApplyPayload) => firstGate.promise,
    )
    installModelSettingsApi({
      getModelSettingsCatalog,
      getModelContextConfig,
      applyModelSelection,
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {
        'gpt-5.6-sol': 1_000_000,
      },
      modelSettingsCatalog: modelCatalog('apiyi'),
    } as never)

    const activeOldSwitch = store.getState().setSelectedModel('gpt-5.5')
    expect(applyModelSelection).toHaveBeenCalledTimes(1)

    store.getState().invalidateCollaborationCapabilities()
    store.setState({ modelSettingsError: 'new provider loading' } as never)
    firstGate.resolve(confirmedSelection({
      gatewayId: 'apiyi',
      modelId: 'gpt-5.5',
      contextWindow: 272_000,
      catalogRevision: 'apiyi-catalog-1',
      requestVersion: 1,
    }))
    await expect(activeOldSwitch).resolves.toBe(false)

    // The old-gateway confirmation must not commit against the new owner.
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().modelSelectionPending).toBeUndefined()
    expect(store.getState().modelContextWindowByModel).toEqual({
      'gpt-5.6-sol': 1_000_000,
    })
    expect(store.getState().modelSettingsError).toBe('new provider loading')

    const reconciliation = store.getState().loadModelSettingsCatalog('rightcode')
    catalogResult.resolve({
      ok: true,
      data: modelCatalog('rightcode'),
    })
    snapshotResult.resolve({
      ok: true,
      data: {
        modelContextWindow: 372_000,
        modelAutoCompactTokenLimit: 334_800,
        recoveryRequired: false,
      },
    })
    await reconciliation

    expect(store.getState().modelSettingsCatalog?.gatewayId).toBe('rightcode')
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().modelContextWindowByModel).toEqual({
      'gpt-5.6-sol': 1_000_000,
    })
  })

  it('stops automatic queued intents after fatal rollback but permits later explicit recovery', async () => {
    const firstGate = deferred<void>()
    const applyModelContext = vi.fn(async (payload) => {
      if (applyModelContext.mock.calls.length === 1) {
        await firstGate.promise
        return {
          ok: false as const,
          error: 'forward restart failed',
          stage: 'restart' as const,
          previousConfig: {
            modelContextWindow: 372_000,
            modelAutoCompactTokenLimit: 334_800,
          },
          attemptedConfig: {
            modelContextWindow: payload.contextWindow,
            modelAutoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
          },
          requestVersion: payload.requestVersion,
          rollback: {
            ok: false as const,
            error: 'rollback restart failed',
            effectiveConfig: null,
          },
        }
      }
      return {
        ok: true as const,
        data: {
          model: payload.model,
          contextWindow: payload.contextWindow,
          autoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
          threadRestored: false,
          requestVersion: payload.requestVersion,
        },
      }
    })
    installModelSettingsApi({ applyModelContext })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: { 'gpt-5.5': 272_000 },
      modelSettingsCatalog: modelCatalog(),
    } as never)

    const firstApply = store.getState().setModelContextWindow(272_000)
    const queuedApply = store.getState().setModelContextWindow(272_000)
    await vi.waitFor(() => expect(applyModelContext).toHaveBeenCalledTimes(1))
    firstGate.resolve()
    await expect(firstApply).resolves.toBe(false)
    await expect(queuedApply).resolves.toBe(false)

    expect(applyModelContext).toHaveBeenCalledTimes(1)
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().modelSettingsRecoveryRequired).toBe(true)
    expect(store.getState().modelSettingsError).toMatch(/手动重启/)

    await expect(
      store.getState().setModelContextWindow(372_000),
    ).resolves.toBe(true)
    expect(applyModelContext).toHaveBeenCalledTimes(2)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toBeUndefined()
  })

  it('starts catalog and context reads together, dedupes in-flight loads, and commits their owner', async () => {
    const catalogResult = deferred<AgentModelSettingsCatalogResult>()
    const snapshotResult = deferred<AgentModelContextSnapshotResult>()
    const getModelSettingsCatalog = vi.fn(() => catalogResult.promise)
    const getModelContextConfig = vi.fn(() => snapshotResult.promise)
    installModelSettingsApi({ getModelSettingsCatalog, getModelContextConfig })
    const store = await loadFreshStore()

    const first = store.getState().loadModelSettingsCatalog()
    const duplicate = store.getState().loadModelSettingsCatalog()

    expect(getModelSettingsCatalog).toHaveBeenCalledOnce()
    expect(getModelContextConfig).toHaveBeenCalledOnce()
    expect(store.getState().modelSettingsLoading).toBe(true)

    catalogResult.resolve({ ok: true, data: modelCatalog() })
    snapshotResult.resolve({
      ok: true,
      data: {
        modelContextWindow: 372_000,
        modelAutoCompactTokenLimit: 334_800,
        recoveryRequired: false,
      },
    })
    await Promise.all([first, duplicate])

    expect(store.getState()).toMatchObject({
      modelSettingsCatalog: modelCatalog(),
      activeModelContextWindow: 372_000,
      modelSettingsLoading: false,
      modelSettingsError: undefined,
    })
  })

  it('keeps prior data on partial load failure while committing the successful half', async () => {
    const previous = modelCatalog('rightcode')
    installModelSettingsApi({
      getModelSettingsCatalog: vi.fn().mockRejectedValue(new Error('catalog offline')),
      getModelContextConfig: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          modelContextWindow: 1_000_000,
          modelAutoCompactTokenLimit: 900_000,
        },
      }),
    })
    const store = await loadFreshStore()
    store.setState({ modelSettingsCatalog: previous } as never)

    await store.getState().loadModelSettingsCatalog()

    expect(store.getState().modelSettingsCatalog).toBe(previous)
    expect(store.getState().activeModelContextWindow).toBe(1_000_000)
    expect(store.getState().modelSettingsError).toMatch(/catalog offline/i)
    expect(store.getState().modelSettingsLoading).toBe(false)
  })

  it('ignores an older load generation after Provider invalidation and retry', async () => {
    const firstCatalog = deferred<AgentModelSettingsCatalogResult>()
    const firstSnapshot = deferred<AgentModelContextSnapshotResult>()
    const secondCatalog = deferred<AgentModelSettingsCatalogResult>()
    const secondSnapshot = deferred<AgentModelContextSnapshotResult>()
    const getModelSettingsCatalog = vi.fn()
      .mockReturnValueOnce(firstCatalog.promise)
      .mockReturnValueOnce(secondCatalog.promise)
    const getModelContextConfig = vi.fn()
      .mockReturnValueOnce(firstSnapshot.promise)
      .mockReturnValueOnce(secondSnapshot.promise)
    installModelSettingsApi({ getModelSettingsCatalog, getModelContextConfig })
    const store = await loadFreshStore()

    const first = store.getState().loadModelSettingsCatalog()
    store.getState().invalidateCollaborationCapabilities()
    const second = store.getState().loadModelSettingsCatalog('rightcode')
    secondCatalog.resolve({ ok: true, data: modelCatalog('rightcode') })
    secondSnapshot.resolve({
      ok: true,
      data: {
        modelContextWindow: 1_000_000,
        modelAutoCompactTokenLimit: 900_000,
        recoveryRequired: false,
      },
    })
    await second
    firstCatalog.resolve({ ok: true, data: modelCatalog('apiyi') })
    firstSnapshot.resolve({
      ok: true,
      data: {
        modelContextWindow: 200_000,
        modelAutoCompactTokenLimit: 180_000,
        recoveryRequired: false,
      },
    })
    await first

    expect(store.getState().modelSettingsCatalog?.gatewayId).toBe('rightcode')
    expect(store.getState().activeModelContextWindow).toBe(1_000_000)
  })

  it('does not let an older context snapshot overwrite a newer successful apply', async () => {
    const catalogResult = deferred<AgentModelSettingsCatalogResult>()
    const snapshotResult = deferred<AgentModelContextSnapshotResult>()
    const applyResult = deferred<AgentModelContextApplyResult>()
    installModelSettingsApi({
      getModelSettingsCatalog: vi.fn(() => catalogResult.promise),
      getModelContextConfig: vi.fn(() => snapshotResult.promise),
      applyModelContext: vi.fn(() => applyResult.promise),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    const loading = store.getState().loadModelSettingsCatalog()
    const applying = store.getState().setModelContextWindow(1_000_000)
    applyResult.resolve({
      ok: true,
      data: {
        model: 'gpt-5.6-sol',
        contextWindow: 1_000_000,
        autoCompactTokenLimit: 900_000,
        threadRestored: false,
        requestVersion: 1,
      },
    })
    await applying
    expect(store.getState().activeModelContextWindow).toBe(1_000_000)

    catalogResult.resolve({ ok: true, data: modelCatalog() })
    snapshotResult.resolve({
      ok: true,
      data: {
        modelContextWindow: 372_000,
        modelAutoCompactTokenLimit: 334_800,
        recoveryRequired: false,
      },
    })
    await loading

    expect(store.getState().modelSettingsCatalog).toEqual(modelCatalog())
    expect(store.getState().activeModelContextWindow).toBe(1_000_000)
  })

  it.each([
    ['successful load', false],
    ['catalog failure', true],
  ] as const)(
    'preserves a newer rollback failure after a deferred %s',
    async (_label, catalogFails) => {
      const catalogResult = deferred<AgentModelSettingsCatalogResult>()
      const snapshotResult = deferred<AgentModelContextSnapshotResult>()
      const applyResult = deferred<AgentModelContextApplyResult>()
      installModelSettingsApi({
        getModelSettingsCatalog: vi.fn(() => catalogResult.promise),
        getModelContextConfig: vi.fn(() => snapshotResult.promise),
        applyModelContext: vi.fn(() => applyResult.promise),
      })
      const store = await loadFreshStore()
      store.setState({
        selectedModelId: 'gpt-5.6-sol',
        activeModelContextWindow: 372_000,
        modelContextWindowByModel: {},
      } as never)

      const loading = store.getState().loadModelSettingsCatalog()
      const applying = store.getState().setModelContextWindow(1_000_000)
      applyResult.resolve({
        ok: false,
        error: 'apply restart failed',
        stage: 'restart',
        previousConfig: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
        attemptedConfig: {
          modelContextWindow: 1_000_000,
          modelAutoCompactTokenLimit: 900_000,
        },
        requestVersion: 1,
        rollback: {
          ok: false,
          error: 'rollback restart failed',
          effectiveConfig: null,
        },
      })
      await applying
      const contextError =
        'Context 应用失败：apply restart failed；回滚失败：rollback restart failed；'
        + '请手动重启 Agent Workspace/Codex。'
      expect(store.getState().modelSettingsError).toBe(contextError)

      catalogResult.resolve(catalogFails
        ? { ok: false, error: 'catalog offline' }
        : { ok: true, data: modelCatalog() })
      snapshotResult.resolve({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
          recoveryRequired: false,
        },
      })
      await loading

      expect(store.getState().modelSettingsError).toMatch(
        new RegExp(`^${contextError.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      )
      if (catalogFails) {
        expect(store.getState().modelSettingsError).toContain('catalog offline')
      } else {
        expect(store.getState().modelSettingsError).toBe(contextError)
      }
    },
  )

  it('keeps a fatal rollback failure sticky until a later context apply succeeds', async () => {
    const contextError =
      'Context 应用失败：apply restart failed；回滚失败：rollback restart failed；'
      + '请手动重启 Agent Workspace/Codex。'
    installModelSettingsApi({
      getModelSettingsCatalog: vi.fn().mockResolvedValue({
        ok: true,
        data: modelCatalog(),
      }),
      getModelContextConfig: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
      }),
      applyModelContext: vi.fn()
        .mockResolvedValueOnce({
          ok: false,
          error: 'apply restart failed',
          stage: 'restart',
          previousConfig: {
            modelContextWindow: 372_000,
            modelAutoCompactTokenLimit: 334_800,
          },
          attemptedConfig: {
            modelContextWindow: 1_000_000,
            modelAutoCompactTokenLimit: 900_000,
          },
          requestVersion: 1,
          rollback: {
            ok: false,
            error: 'rollback restart failed',
            effectiveConfig: null,
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            model: 'gpt-5.6-sol',
            contextWindow: 372_000,
            autoCompactTokenLimit: 334_800,
            threadRestored: false,
            requestVersion: 2,
          },
        }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    await store.getState().setModelContextWindow(1_000_000)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(true)
    expect(store.getState().modelSettingsError).toBe(contextError)

    await store.getState().loadModelSettingsCatalog()
    expect(store.getState().modelSettingsRecoveryRequired).toBe(true)
    expect(store.getState().modelSettingsError).toBe(contextError)

    await store.getState().setModelContextWindow(372_000)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toBeUndefined()
    expect(store.getState().activeModelContextWindow).toBe(372_000)
  })

  it('restores main-owned fatal recovery on cold load and requires a real same-value apply', async () => {
    const applyModelContext = vi.fn(async (payload) => ({
      ok: true as const,
      data: {
        model: payload.model,
        contextWindow: payload.contextWindow,
        autoCompactTokenLimit: Math.floor(payload.contextWindow * 0.9),
        threadRestored: false,
        requestVersion: payload.requestVersion,
      },
    }))
    installModelSettingsApi({
      getModelSettingsCatalog: async () => ({
        ok: true,
        data: modelCatalog(),
      }),
      getModelContextConfig: async () => ({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
          recoveryRequired: true,
          recoveryError:
            'Context apply failed: restart failed; rollback failed: recovery restart failed',
        },
      }),
      applyModelContext,
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 200_000,
      modelSettingsRecoveryRequired: false,
      modelSettingsError: undefined,
    } as never)

    await store.getState().loadModelSettingsCatalog()

    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(true)
    expect(store.getState().modelSettingsError).toMatch(
      /restart failed.*recovery restart failed/i,
    )

    await expect(
      store.getState().setModelContextWindow(372_000),
    ).resolves.toBe(true)
    expect(applyModelContext).toHaveBeenCalledTimes(1)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toBeUndefined()
  })

  it('uses a same-model selection as an explicit recovery apply after cold reload', async () => {
    const applyModelSelection = vi.fn(async (
      payload: AgentModelSelectionApplyPayload,
    ) => confirmedSelection(payload))
    const getModelContextConfig = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
          recoveryRequired: true,
          recoveryError: 'main still requires Context recovery',
        },
      })
      .mockResolvedValue({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
          recoveryRequired: false,
        },
      })
    installModelSettingsApi({
      getModelSettingsCatalog: async () => ({
        ok: true,
        data: modelCatalog(),
      }),
      getModelContextConfig,
      applyModelSelection,
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: { 'gpt-5.6-sol': 372_000 },
    } as never)
    await store.getState().loadModelSettingsCatalog()
    expect(store.getState().modelSettingsRecoveryRequired).toBe(true)

    await expect(
      store.getState().setSelectedModel('gpt-5.6-sol'),
    ).resolves.toBe(true)

    expect(applyModelSelection).toHaveBeenCalledTimes(1)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toBeUndefined()
  })

  it('allows a successful load to clear an ordinary failure after rollback succeeds', async () => {
    installModelSettingsApi({
      getModelSettingsCatalog: vi.fn().mockResolvedValue({
        ok: true,
        data: modelCatalog(),
      }),
      getModelContextConfig: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
      }),
      applyModelContext: vi.fn().mockResolvedValue({
        ok: false,
        error: 'apply restart failed',
        stage: 'restart',
        previousConfig: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
        attemptedConfig: {
          modelContextWindow: 1_000_000,
          modelAutoCompactTokenLimit: 900_000,
        },
        requestVersion: 1,
        rollback: {
          ok: true,
          activeConfig: {
            modelContextWindow: 372_000,
            modelAutoCompactTokenLimit: 334_800,
          },
        },
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    await store.getState().setModelContextWindow(1_000_000)
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toMatch(/已恢复原 Context/)

    await store.getState().loadModelSettingsCatalog()
    expect(store.getState().modelSettingsRecoveryRequired).toBe(false)
    expect(store.getState().modelSettingsError).toBeUndefined()
  })

  it('preserves both apply and rollback errors in the manual-restart message', async () => {
    const { formatContextApplyError } = await import('../store')

    expect(formatContextApplyError({
      ok: false,
      error: 'restart failed',
      stage: 'restart',
      previousConfig: {
        modelContextWindow: 372_000,
        modelAutoCompactTokenLimit: 334_800,
      },
      attemptedConfig: {
        modelContextWindow: 1_000_000,
        modelAutoCompactTokenLimit: 900_000,
      },
      requestVersion: 1,
      rollback: {
        ok: false,
        error: 'rollback restart failed',
        effectiveConfig: null,
      },
    })).toBe(
      'Context 应用失败：restart failed；回滚失败：rollback restart failed；'
      + '请手动重启 Agent Workspace/Codex。',
    )
  })

  it('commits and persists context only after matching request success', async () => {
    const apply = deferred<AgentModelContextApplyResult>()
    const applyModelContext = vi.fn(() => apply.promise)
    installModelSettingsApi({ applyModelContext })
    const store = await loadFreshStore()
    store.setState({
      threadId: 'thread-1',
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    const applying = store.getState().setModelContextWindow(1_000_000)

    expect(store.getState().modelContextWindowByModel).toEqual({})
    expect(store.getState().modelContextPending).toEqual({
      model: 'gpt-5.6-sol',
      contextWindow: 1_000_000,
      requestVersion: 1,
    })
    apply.resolve({
      ok: true,
      data: {
        model: 'gpt-5.6-sol',
        contextWindow: 1_000_000,
        autoCompactTokenLimit: 900_000,
        threadRestored: true,
        requestVersion: 1,
      },
    })
    await applying

    expect(store.getState().activeModelContextWindow).toBe(1_000_000)
    expect(store.getState().modelContextPending).toBeUndefined()
    expect(store.getState().modelContextWindowByModel).toEqual({
      'gpt-5.6-sol': 1_000_000,
    })
    expect(JSON.parse(localStorage.getItem(MODEL_CONTEXT_STORAGE_KEY) ?? '{}')).toEqual({
      'gpt-5.6-sol': 1_000_000,
    })
  })

  it('does not let stale success or failure overwrite or clear a newer request', async () => {
    const first = deferred<AgentModelContextApplyResult>()
    const second = deferred<AgentModelContextApplyResult>()
    const applyModelContext = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    installModelSettingsApi({ applyModelContext })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    const firstApply = store.getState().setModelContextWindow(1_000_000)
    const secondApply = store.getState().setModelContextWindow(372_000)
    first.resolve({
      ok: false,
      error: 'stale failure',
      stage: 'restart',
      previousConfig: {
        modelContextWindow: 372_000,
        modelAutoCompactTokenLimit: 334_800,
      },
      attemptedConfig: {
        modelContextWindow: 1_000_000,
        modelAutoCompactTokenLimit: 900_000,
      },
      requestVersion: 1,
      rollback: {
        ok: true,
        activeConfig: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
      },
    })
    await firstApply
    expect(store.getState().modelContextPending?.requestVersion).toBe(2)
    expect(store.getState().modelSettingsError).toBeUndefined()

    second.resolve({
      ok: true,
      data: {
        model: 'gpt-5.6-sol',
        contextWindow: 372_000,
        autoCompactTokenLimit: 334_800,
        threadRestored: false,
        requestVersion: 2,
      },
    })
    await secondApply
    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelContextPending).toBeUndefined()
  })

  it.each([
    [
      'restored rollback',
      {
        ok: true,
        activeConfig: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
      },
      /已恢复原 Context/,
    ],
    [
      'failed rollback',
      { ok: false, error: 'rollback restart failed', effectiveConfig: null },
      /手动重启/,
    ],
  ] as const)('surfaces %s without claiming the attempted context is active', async (
    _label,
    rollback,
    errorPattern,
  ) => {
    installModelSettingsApi({
      applyModelContext: vi.fn().mockResolvedValue({
        ok: false,
        error: 'restart failed',
        stage: 'restart',
        previousConfig: {
          modelContextWindow: 372_000,
          modelAutoCompactTokenLimit: 334_800,
        },
        attemptedConfig: {
          modelContextWindow: 1_000_000,
          modelAutoCompactTokenLimit: 900_000,
        },
        requestVersion: 1,
        rollback,
      }),
    })
    const store = await loadFreshStore()
    store.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: {},
    } as never)

    await store.getState().setModelContextWindow(1_000_000)

    expect(store.getState().activeModelContextWindow).toBe(372_000)
    expect(store.getState().modelContextWindowByModel).toEqual({})
    expect(store.getState().modelContextPending).toBeUndefined()
    expect(store.getState().modelSettingsError).toMatch(errorPattern)
  })

  it.each(['missing', 'throwing'] as const)(
    'clears pending safely when the apply API is %s',
    async (kind) => {
      installModelSettingsApi({
        ...(kind === 'throwing'
          ? { applyModelContext: vi.fn().mockRejectedValue(new Error('bridge down')) }
          : {}),
      })
      const store = await loadFreshStore()
      store.setState({ selectedModelId: 'gpt-5.6-sol' } as never)

      await store.getState().setModelContextWindow(1_000_000)

      expect(store.getState().modelContextPending).toBeUndefined()
      expect(store.getState().modelSettingsError).toMatch(
        kind === 'throwing' ? /bridge down/i : /unavailable|不可用/i,
      )
    },
  )

  it('applies the target remembered context before committing an async model selection', async () => {
    const apply = deferred<AgentModelSelectionApplyResult>()
    const applyModelSelection = vi.fn(() => apply.promise)
    installModelSettingsApi({ applyModelSelection })
    const store = await loadFreshStore()
    store.setState({
      modelSettingsCatalog: modelCatalog(),
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: { 'gpt-5.5': 1_000_000 },
    } as never)

    const selecting = store.getState().setSelectedModel('gpt-5.5')
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    // Active 372k is unsupported by gpt-5.5, so the validated memory wins.
    expect(applyModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'gpt-5.5',
      contextWindow: 1_000_000,
    }))
    apply.resolve(confirmedSelection({
      gatewayId: 'apiyi',
      modelId: 'gpt-5.5',
      contextWindow: 1_000_000,
      catalogRevision: 'apiyi-catalog-1',
      requestVersion: 1,
    }))
    await expect(selecting).resolves.toBe(true)

    expect(store.getState().selectedModelId).toBe('gpt-5.5')
    expect(localStorage.getItem(CANONICAL_SELECTED_MODEL_STORAGE_KEY)).toBe('gpt-5.5')
  })

  it('runs the selection transaction even when the Context is unchanged', async () => {
    const apply = deferred<AgentModelSelectionApplyResult>()
    const applyModelSelection = vi.fn(() => apply.promise)
    installModelSettingsApi({ applyModelSelection })
    const store = await loadFreshStore()
    store.setState({
      modelSettingsCatalog: modelCatalog(),
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 1_000_000,
      modelContextWindowByModel: { 'gpt-5.5': 272_000 },
    } as never)

    const selecting = store.getState().setSelectedModel('gpt-5.5')

    expect(applyModelSelection).toHaveBeenCalledOnce()
    // A supported active Context is preserved over the per-model memory.
    expect(applyModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'gpt-5.5',
      contextWindow: 1_000_000,
    }))
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    apply.resolve(confirmedSelection({
      gatewayId: 'apiyi',
      modelId: 'gpt-5.5',
      contextWindow: 1_000_000,
      catalogRevision: 'apiyi-catalog-1',
      requestVersion: 1,
    }))
    await expect(selecting).resolves.toBe(true)

    expect(store.getState().selectedModelId).toBe('gpt-5.5')
  })

  it('keeps the old model when the selection transaction fails', async () => {
    const applyModelSelection = vi.fn(async (
      payload: AgentModelSelectionApplyPayload,
    ): Promise<AgentModelSelectionApplyResult> => ({
      ok: false,
      error: 'restart failed',
      kind: 'transient',
      stage: 'restart',
      retryable: true,
      recoveryRequired: false,
      requestVersion: payload.requestVersion,
      previous: confirmedSelection({
        ...payload,
        modelId: 'gpt-5.6-sol',
        contextWindow: 372_000,
      }).data,
      rollback: {
        ok: true,
        snapshot: confirmedSelection({
          ...payload,
          modelId: 'gpt-5.6-sol',
          contextWindow: 372_000,
        }).data,
      },
    }))
    installModelSettingsApi({ applyModelSelection })
    const store = await loadFreshStore()
    store.setState({
      modelSettingsCatalog: modelCatalog(),
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: { 'gpt-5.5': 1_000_000 },
    } as never)

    await expect(store.getState().setSelectedModel('gpt-5.5')).resolves.toBe(false)
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')

    applyModelSelection.mockClear()
    store.setState({
      modelContextWindowByModel: { 'gpt-5.5': 1_000_000 },
      modelSelectionError: undefined,
      modelSelectionFailedIntent: undefined,
    } as never)
    await expect(store.getState().setSelectedModel('gpt-5.5')).resolves.toBe(false)
    expect(applyModelSelection).toHaveBeenCalledOnce()
    expect(store.getState().selectedModelId).toBe('gpt-5.6-sol')
    expect(store.getState().modelSelectionError).toMatchObject({
      message: 'restart failed',
      retryable: true,
    })
    expect(store.getState().modelContextWindowByModel['gpt-5.6-sol']).toBeUndefined()
    expect(store.getState().modelContextWindowByModel['gpt-5.5']).toBe(1_000_000)
  })
})
