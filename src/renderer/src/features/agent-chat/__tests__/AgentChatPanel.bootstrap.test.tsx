import { StrictMode } from 'react'
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentChatPanel } from '../AgentChatPanel'
import { useAgentChatStore } from '../store'
import type {
  AgentModelSettingsCatalog,
  CodexApprovalRequest,
} from '../../../../../types/agent'

let approvalRequestHandler: ((request: CodexApprovalRequest) => void) | undefined

const fakeAgent = {
  listThreads: vi.fn(),
  openThread: vi.fn(),
  renameThread: vi.fn(),
  deleteThread: vi.fn(),
  sendMessage: vi.fn(),
  cancel: vi.fn(),
  loadThread: vi.fn(),
  onEvent: vi.fn(() => () => undefined),
  onToolRequest: vi.fn(() => () => undefined),
  onApprovalRequest: vi.fn(() => () => undefined),
  sendToolResponse: vi.fn(),
  respondApproval: vi.fn(),
  setApiKey: vi.fn(),
  testConnection: vi.fn(),
  getSessionStatus: vi.fn(),
  setSessionConfig: vi.fn(),
  getModelSettingsCatalog: vi.fn(),
  getModelContextConfig: vi.fn(),
  applyModelContext: vi.fn(),
}

beforeEach(() => {
  approvalRequestHandler = undefined
  // Mutate the real jsdom window instead of replacing it with a spread copy —
  // spreading only copies own enumerable props, so prototype methods like
  // window.getComputedStyle vanish and useAutosizeTextarea crashes on render.
  Object.assign(window as unknown as Record<string, unknown>, {
    electronAPI: { agent: fakeAgent },
  })
  Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true, writable: true })
  fakeAgent.listThreads.mockResolvedValue([])
  fakeAgent.openThread.mockResolvedValue({ id: 't1', messages: [] })
  fakeAgent.onApprovalRequest.mockImplementation(((handler: (request: CodexApprovalRequest) => void) => {
    approvalRequestHandler = handler
    return () => {
      approvalRequestHandler = undefined
    }
  }) as typeof fakeAgent.onApprovalRequest)
  fakeAgent.respondApproval.mockResolvedValue({ ok: true })
  fakeAgent.getSessionStatus.mockResolvedValue({
    model: 'gpt-5.5',
    sandboxMode: 'danger-full-access',
    approvalPolicy: 'never',
    webSearch: 'live',
    writableRoots: [],
  })
  fakeAgent.getModelSettingsCatalog.mockResolvedValue({
    ok: true,
    data: {
      provider: 'apiyi',
      source: 'fallback',
      models: [],
    },
  })
  fakeAgent.getModelContextConfig.mockResolvedValue({
    ok: true,
    data: {
      modelContextWindow: 200_000,
      modelAutoCompactTokenLimit: 180_000,
    },
  })
  useAgentChatStore.setState({
    isOpen: true,
    messages: [],
    error: undefined,
    panelWidth: 420,
    sidebarOpen: true,
    sidebarWidth: 240,
    threadList: [],
    bootstrapped: false,
    isRunning: false,
    tokenUsage: undefined,
    pendingApprovals: [],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentChatPanel + sidebar integration', () => {
  it('calls bootstrap() on first open', () => {
    render(
      <StrictMode>
        <AgentChatPanel />
      </StrictMode>,
    )
    expect(fakeAgent.listThreads).toHaveBeenCalledTimes(1)
    expect(fakeAgent.getModelSettingsCatalog).toHaveBeenCalledTimes(1)
    expect(fakeAgent.getModelContextConfig).toHaveBeenCalledTimes(1)
  })

  it('uses the main confirmed snapshot before local or model defaults for token fallback', async () => {
    const catalog: AgentModelSettingsCatalog = {
      gatewayId: 'apiyi',
      revision: 'catalog-1',
      source: 'codex',
      models: [{
        id: 'gpt-5.6-sol',
        displayName: 'GPT-5.6 Sol',
        description: 'Frontier coding model',
        hidden: false,
        isDefault: true,
        family: 'openai',
        route: {
          gatewayId: 'apiyi',
          channelId: 'apiyi-standard',
          modelId: 'gpt-5.6-sol',
          family: 'openai',
        },
        availability: { status: 'available' },
        capabilities: {
          model: 'gpt-5.6-sol',
          provider: 'apiyi',
          defaultContextWindow: 372_000,
          contextOptions: [
            { value: 372_000, experimental: false },
            { value: 1_000_000, experimental: true },
          ],
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      }],
    }
    fakeAgent.getModelSettingsCatalog.mockResolvedValue({ ok: true, data: catalog })
    fakeAgent.getModelContextConfig.mockResolvedValue({
      ok: true,
      data: {
        modelContextWindow: 1_000_000,
        modelAutoCompactTokenLimit: 900_000,
      },
    })
    useAgentChatStore.getState().invalidateCollaborationCapabilities()
    useAgentChatStore.setState({
      selectedModelId: 'gpt-5.6-sol',
      activeModelContextWindow: 372_000,
      modelContextWindowByModel: { 'gpt-5.6-sol': 372_000 },
      tokenUsage: {
        inputTokens: 100_000,
        outputTokens: 0,
        contextWindow: Number.NaN,
      },
    })
    await act(async () => {
      await useAgentChatStore.getState().loadModelSettingsCatalog()
    })
    expect(useAgentChatStore.getState().activeModelContextWindow).toBe(1_000_000)

    render(<AgentChatPanel />)

    expect(screen.getByRole('button', {
      name: 'Context: 100000 / 1000000 tokens (9%)',
    })).toBeTruthy()

    act(() => {
      useAgentChatStore.setState({
        tokenUsage: {
          inputTokens: 100_000,
          outputTokens: 0,
          contextWindow: 100_000,
        },
      })
    })
    expect(screen.getByRole('button', {
      name: 'Context: 100000 / 100000 tokens (100%)',
    })).toBeTruthy()
  })

  it('sets right offset = sidebarWidth when sidebar is open', () => {
    render(<AgentChatPanel />)
    const aside = screen.getByTestId('agent-chat-panel') as HTMLElement
    expect(aside.style.right).toBe('240px')
  })

  it('sets right offset = 0 when sidebar is fully collapsed (no 24px rail)', () => {
    useAgentChatStore.setState({ sidebarOpen: false })
    render(<AgentChatPanel />)
    const aside = screen.getByTestId('agent-chat-panel') as HTMLElement
    expect(aside.style.right).toBe('0px')
  })

  it('does not render ThreadSidebar when chat panel is closed', () => {
    useAgentChatStore.setState({ isOpen: false, sidebarOpen: true })
    render(<AgentChatPanel />)
    expect(screen.queryByTestId('thread-sidebar')).toBeNull()
  })

  it('keeps agent:event subscription registered through isOpen toggles (regression: Codex 回答关闭面板后必须 F5 才能看到)', () => {
    const unsubscribeMock = vi.fn()
    fakeAgent.onEvent.mockReturnValue(unsubscribeMock)

    useAgentChatStore.setState({ isOpen: true })
    render(<AgentChatPanel />)

    expect(fakeAgent.onEvent).toHaveBeenCalledTimes(1)
    expect(unsubscribeMock).not.toHaveBeenCalled()

    act(() => {
      useAgentChatStore.getState().toggle()
    })
    expect(useAgentChatStore.getState().isOpen).toBe(false)

    expect(unsubscribeMock).not.toHaveBeenCalled()
    expect(fakeAgent.onEvent).toHaveBeenCalledTimes(1)

    act(() => {
      useAgentChatStore.getState().toggle()
    })
    expect(useAgentChatStore.getState().isOpen).toBe(true)

    expect(fakeAgent.onEvent).toHaveBeenCalledTimes(1)
    expect(unsubscribeMock).not.toHaveBeenCalled()
  })

  it('keeps approval subscription active while closed and shows pending prompt when opened', async () => {
    const request: CodexApprovalRequest = {
      id: '43',
      threadId: 'thread-1',
      method: 'request_permission',
      params: { reason: 'run command', command: 'npm test -- --watch=false' },
      createdAt: '2026-05-09T00:00:00.000Z',
    }
    useAgentChatStore.setState({ isOpen: false })

    render(<AgentChatPanel />)
    expect(fakeAgent.onApprovalRequest).toHaveBeenCalledTimes(1)

    act(() => {
      approvalRequestHandler?.(request)
    })
    expect(screen.queryByText(/request_permission/i)).toBeNull()

    act(() => {
      useAgentChatStore.getState().toggle()
    })

    expect(await screen.findByText(/request_permission/i)).toBeTruthy()
    expect(screen.getByText(/npm test -- --watch=false/i)).toBeTruthy()
  })

  it('header sidebar toggle button flips sidebarOpen', () => {
    render(<AgentChatPanel />)
    const btn = screen.getByRole('button', { name: /thread sidebar/i })
    fireEvent.click(btn)
    expect(useAgentChatStore.getState().sidebarOpen).toBe(false)
  })

  it('CodexStatusPanel reflects the renderer-selected model label, not the main-process default', async () => {
    useAgentChatStore.setState({ selectedModelId: 'gpt-5.4-nano' })

    render(<AgentChatPanel />)
    await Promise.resolve()
    await Promise.resolve()

    expect(screen.getByText(/Codex GPT-5\.4 Nano/i)).toBeTruthy()
    expect(screen.queryByText(/Codex gpt-5\.5/i)).toBeNull()
  })

  it('shows a compact Codex status strip instead of inline permission controls', async () => {
    render(<AgentChatPanel />)
    await Promise.resolve()
    await Promise.resolve()

    expect(screen.getByText(/Codex · danger-full-access · never · live/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open Agent Workspace/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /apply permissions/i })).toBeNull()
  })

  it('renders approval requests from subscription and removes them after approval response succeeds', async () => {
    const request: CodexApprovalRequest = {
      id: '41',
      threadId: 'thread-1',
      method: 'request_permission',
      params: { reason: 'run command', command: 'npm test' },
      createdAt: '2026-05-09T00:00:00.000Z',
    }

    render(<AgentChatPanel />)
    expect(fakeAgent.onApprovalRequest).toHaveBeenCalledTimes(1)

    act(() => {
      approvalRequestHandler?.(request)
    })

    expect(await screen.findByText(/request_permission/i)).toBeTruthy()
    expect(screen.getByText(/npm test/i)).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /approve/i }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(fakeAgent.respondApproval).toHaveBeenCalledWith({ id: '41', approved: true })
    expect(screen.queryByText(/request_permission/i)).toBeNull()
  })

  it('sends denial responses with a message and removes the approval prompt after success', async () => {
    const request: CodexApprovalRequest = {
      id: '42',
      threadId: 'thread-1',
      method: 'request_permission',
      params: { reason: 'run command', command: 'npm run build' },
      createdAt: '2026-05-09T00:00:00.000Z',
    }

    render(<AgentChatPanel />)

    act(() => {
      approvalRequestHandler?.(request)
    })

    expect(await screen.findByText(/request_permission/i)).toBeTruthy()
    expect(screen.getByText(/npm run build/i)).toBeTruthy()

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/denial message/i), { target: { value: 'Too risky' } })
      fireEvent.click(screen.getByRole('button', { name: /deny/i }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(fakeAgent.respondApproval).toHaveBeenCalledWith({
      id: '42',
      approved: false,
      message: 'Too risky',
    })
    expect(screen.queryByText(/request_permission/i)).toBeNull()
  })

  it('挂载时尚未拉回 getSessionStatus 不会把已开启的 uncensoredModelsEnabled 覆盖为 false，且关闭态挂载也会预热该开关', async () => {
    let resolveStatus!: (status: Record<string, unknown>) => void
    fakeAgent.getSessionStatus.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStatus = resolve
      }),
    )

    useAgentChatStore.setState({ isOpen: false, uncensoredModelsEnabled: true })
    render(<AgentChatPanel />)

    // 异步状态返回前，不可把原本为 true 的开关重置为 false
    expect(useAgentChatStore.getState().uncensoredModelsEnabled).toBe(true)

    await act(async () => {
      resolveStatus({
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        networkAccess: true,
        webSearch: 'live',
        writableRoots: [],
        memoriesEnabled: true,
        uncensoredModelsEnabled: true,
        configDirty: false,
        running: false,
      })
      await Promise.resolve()
    })
    expect(useAgentChatStore.getState().uncensoredModelsEnabled).toBe(true)
  })

  it('收到主进程经 agent:event 推送的 model_catalog_updated 后（即使面板收起）直接更新目录，不额外回拉 IPC', () => {
    let onEventHandler: ((event: unknown) => void) | undefined
    fakeAgent.onEvent.mockImplementationOnce(((handler: (event: unknown) => void) => {
      onEventHandler = handler
      return () => {
        onEventHandler = undefined
      }
    }) as typeof fakeAgent.onEvent)

    const initialCatalog: AgentModelSettingsCatalog = {
      gatewayId: 'rightcode',
      revision: 'rev-1',
      source: 'fallback',
      models: [],
    }
    const pushedCatalog: AgentModelSettingsCatalog = {
      gatewayId: 'rightcode',
      revision: 'rev-2-pushed',
      source: 'mixed',
      models: [],
    }

    useAgentChatStore.setState({
      isOpen: false,
      modelSettingsCatalog: initialCatalog,
    })
    render(<AgentChatPanel />)
    fakeAgent.getModelSettingsCatalog.mockClear()

    act(() => {
      onEventHandler?.({
        type: 'model_catalog_updated',
        catalog: pushedCatalog,
      })
    })

    expect(useAgentChatStore.getState().modelSettingsCatalog).toEqual(pushedCatalog)
    expect(fakeAgent.getModelSettingsCatalog).not.toHaveBeenCalled()
  })
})
