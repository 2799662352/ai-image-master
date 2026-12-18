import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const listeners = new Map<string, Set<unknown>>()
  return {
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
        handlers.set(channel, handler)
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel)
      },
      on: (channel: string, handler: unknown) => {
        const set = listeners.get(channel) ?? new Set<unknown>()
        set.add(handler)
        listeners.set(channel, set)
      },
      removeAllListeners: (channel: string) => {
        listeners.delete(channel)
      },
      __getHandler: (channel: string) => handlers.get(channel),
      __listenerCount: (channel: string) => listeners.get(channel)?.size ?? 0,
      __reset: () => {
        handlers.clear()
        listeners.clear()
      },
    },
  }
})

import { ipcMain } from 'electron'
import { registerAgentIpc } from '../ipc'

interface FakeManager {
  openThread: ReturnType<typeof vi.fn>
  renameThread: ReturnType<typeof vi.fn>
  setThreadPinned: ReturnType<typeof vi.fn>
  forkThread: ReturnType<typeof vi.fn>
  deleteThread: ReturnType<typeof vi.fn>
  sendMessage: ReturnType<typeof vi.fn>
  steer: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  listThreads: ReturnType<typeof vi.fn>
  loadThread: ReturnType<typeof vi.fn>
  setCodexApiKey: ReturnType<typeof vi.fn>
  testConnection: ReturnType<typeof vi.fn>
  getSessionStatus: ReturnType<typeof vi.fn>
  setSessionConfigPatch: ReturnType<typeof vi.fn>
  resetSessionConfigToFactory: ReturnType<typeof vi.fn>
  setAllowedRoots: ReturnType<typeof vi.fn>
  respondToApprovalResponse: ReturnType<typeof vi.fn>
  listCodexThreads: ReturnType<typeof vi.fn>
  readCodexThread: ReturnType<typeof vi.fn>
  forkCodexThread: ReturnType<typeof vi.fn>
  branchThreadBeforeMessage: ReturnType<typeof vi.fn>
  getProvidersSnapshot: ReturnType<typeof vi.fn>
  setActiveProvider: ReturnType<typeof vi.fn>
  setProviderApiKey: ReturnType<typeof vi.fn>
  setCustomGateway: ReturnType<typeof vi.fn>
  addCustomProvider: ReturnType<typeof vi.fn>
  updateCustomProvider: ReturnType<typeof vi.fn>
  removeCustomProvider: ReturnType<typeof vi.fn>
}

function makeManager(): FakeManager {
  return {
    openThread: vi.fn().mockResolvedValue({ id: 't1' }),
    renameThread: vi.fn().mockResolvedValue(undefined),
    setThreadPinned: vi.fn().mockResolvedValue(undefined),
    forkThread: vi.fn().mockResolvedValue({ id: 't1-fork', title: 'Chat (Fork)' }),
    deleteThread: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn(),
    steer: vi.fn().mockResolvedValue({ threadId: 't1' }),
    cancel: vi.fn(),
    listThreads: vi.fn(),
    loadThread: vi.fn(),
    setCodexApiKey: vi.fn(),
    testConnection: vi.fn(),
    getSessionStatus: vi.fn(),
    setSessionConfigPatch: vi.fn(),
    resetSessionConfigToFactory: vi.fn(),
    setAllowedRoots: vi.fn(),
    respondToApprovalResponse: vi.fn().mockResolvedValue({ ok: true }),
    listCodexThreads: vi.fn().mockResolvedValue([]),
    readCodexThread: vi.fn().mockResolvedValue({ id: 'codex-1' }),
    forkCodexThread: vi.fn().mockResolvedValue({ id: 'codex-fork-1' }),
    branchThreadBeforeMessage: vi.fn().mockResolvedValue({ branched: true, mode: 'fork' }),
    getProvidersSnapshot: vi.fn().mockResolvedValue({
      builtins: [{ id: 'apiyi', name: 'API Yi', baseUrl: 'https://api.apiyi.com/v1', envKey: 'OPENAI_API_KEY' }],
      custom: [],
      activeId: 'apiyi',
      apiKeys: {},
    }),
    setActiveProvider: vi.fn().mockResolvedValue({
      ok: true,
      activeId: 'rightcode',
      providerGeneration: 2,
    }),
    setProviderApiKey: vi.fn().mockResolvedValue({
      ok: true,
      activeId: 'apiyi',
      providerGeneration: 3,
    }),
    setCustomGateway: vi.fn().mockReturnValue({
      ok: true,
      changed: true,
      state: { active: true, url: 'https://gw.example.com' },
    }),
    addCustomProvider: vi.fn().mockResolvedValue({
      id: 'custom-1',
      name: 'My',
      baseUrl: 'https://x',
      envKey: 'OPENAI_API_KEY',
      isCustom: true,
    }),
    updateCustomProvider: vi.fn().mockResolvedValue({
      ok: true,
      activeId: 'custom-1',
      providerGeneration: 4,
    }),
    removeCustomProvider: vi.fn().mockResolvedValue({
      ok: true,
      activeId: 'apiyi',
      providerGeneration: 5,
    }),
  }
}

const router = { handleRendererResponse: vi.fn() } as unknown as {
  handleRendererResponse: (response: unknown) => void
}

const get = (channel: string): ((...args: unknown[]) => unknown) | undefined => {
  return (
    ipcMain as unknown as { __getHandler: (c: string) => ((...a: unknown[]) => unknown) | undefined }
  ).__getHandler(channel)
}

const listenerCount = (channel: string): number => {
  return (ipcMain as unknown as { __listenerCount: (c: string) => number }).__listenerCount(channel)
}

describe('registerAgentIpc thread management handlers', () => {
  let manager: FakeManager

  beforeEach(() => {
    ;(ipcMain as unknown as { __reset: () => void }).__reset()
    manager = makeManager()
    registerAgentIpc(
      () => Promise.resolve(manager as unknown as Awaited<ReturnType<Parameters<typeof registerAgentIpc>[0]>>),
      () => router as unknown as ReturnType<Parameters<typeof registerAgentIpc>[1]>,
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('registers agent:open-thread and forwards the threadId', async () => {
    const handler = get('agent:open-thread')
    expect(handler).toBeTypeOf('function')
    await handler!({}, 'thread-abc')
    expect(manager.openThread).toHaveBeenCalledWith('thread-abc')
  })

  it('normalizes message createdAt (Date | ISO string) to epoch numbers on open-thread', async () => {
    // A `Date` does not reliably survive structured-clone across the
    // contextBridge as a usable value; the renderer orders + timestamps the
    // timeline by a numeric createdAt, so the handler must emit numbers.
    const date = new Date('2026-06-05T10:00:00.000Z')
    manager.openThread.mockResolvedValueOnce({
      id: 't1',
      messages: [
        { id: 'm1', role: 'user', items: '[]', createdAt: date },
        { id: 'm2', role: 'assistant', items: '[]', createdAt: '2026-06-05T10:05:00.000Z' },
        { id: 'm3', role: 'assistant', items: '[]' },
      ],
    })

    const handler = get('agent:open-thread')!
    const result = (await handler({}, 't1')) as {
      messages: Array<{ id: string; createdAt?: unknown }>
    }

    expect(result.messages[0].createdAt).toBe(date.getTime())
    expect(result.messages[1].createdAt).toBe(Date.parse('2026-06-05T10:05:00.000Z'))
    // No usable timestamp → left untouched (renderer falls back to 0, not now).
    expect(result.messages[2].createdAt).toBeUndefined()
  })

  it('forwards an interrupt acknowledgement without treating it as a completed reply', async () => {
    manager.cancel.mockResolvedValueOnce('stopping')
    const result = await get('agent:cancel')!({}, { threadId: 't1' })
    expect(manager.cancel).toHaveBeenCalledWith('t1')
    expect(result).toEqual({ success: true, data: 'stopping' })
  })

  it('registers agent:turn-steer and forwards the payload to manager.steer', async () => {
    const handler = get('agent:turn-steer')
    expect(handler).toBeTypeOf('function')
    const payload = { threadId: 't1', content: 'actually, focus on the failing test', attachments: [] }
    const result = await handler!({}, payload)
    expect(manager.steer).toHaveBeenCalledWith(payload)
    expect(result).toEqual({ threadId: 't1' })
  })

  it.each([
    ['agent:send-message', 'sendMessage', 'max'],
    ['agent:send-message', 'sendMessage', 'ultra'],
    ['agent:send-message', 'sendMessage', 'persistent'],
    ['agent:turn-steer', 'steer', 'max'],
    ['agent:turn-steer', 'steer', 'ultra'],
    ['agent:turn-steer', 'steer', 'persistent'],
  ] as const)(
    '%s accepts concrete reasoning effort %j',
    async (channel, managerMethod, reasoningEffort) => {
      const payload = {
        threadId: 't1',
        content: 'use a catalog reasoning effort',
        attachments: [],
        reasoningEffort,
      }

      await get(channel)!({}, payload)

      expect(manager[managerMethod]).toHaveBeenCalledWith(payload)
    },
  )

  it.each([
    ['agent:send-message', 'sendMessage', 'auto'],
    ['agent:send-message', 'sendMessage', 'fast'],
    ['agent:send-message', 'sendMessage', 'future-level'],
    ['agent:send-message', 'sendMessage', 1],
    ['agent:turn-steer', 'steer', 'auto'],
    ['agent:turn-steer', 'steer', 'fast'],
    ['agent:turn-steer', 'steer', 'future-level'],
    ['agent:turn-steer', 'steer', null],
  ] as const)(
    '%s rejects invalid ordinary reasoning effort %j',
    async (channel, managerMethod, reasoningEffort) => {
      const payload = {
        threadId: 't1',
        content: 'do not forward',
        attachments: [],
        reasoningEffort,
      }

      await expect(get(channel)!({}, payload)).rejects.toThrow(/reasoningEffort.*concrete/i)
      expect(manager[managerMethod]).not.toHaveBeenCalled()
    },
  )

  it('registers agent:rename-thread and forwards id + title', async () => {
    const handler = get('agent:rename-thread')
    expect(handler).toBeTypeOf('function')
    await handler!({}, 'thread-abc', 'New title')
    expect(manager.renameThread).toHaveBeenCalledWith('thread-abc', 'New title')
  })

  it('registers agent:set-thread-pinned and forwards id + pinned flag', async () => {
    const handler = get('agent:set-thread-pinned')
    expect(handler).toBeTypeOf('function')
    await handler!({}, 'thread-abc', true)
    expect(manager.setThreadPinned).toHaveBeenCalledWith('thread-abc', true)
    await handler!({}, 'thread-abc', false)
    expect(manager.setThreadPinned).toHaveBeenLastCalledWith('thread-abc', false)
  })

  it('agent:set-thread-pinned rejects a non-boolean flag without touching the manager', async () => {
    const handler = get('agent:set-thread-pinned')
    await expect(handler!({}, 'thread-abc', 'yes')).rejects.toThrow()
    expect(manager.setThreadPinned).not.toHaveBeenCalled()
  })

  it('registers agent:delete-thread and forwards the id', async () => {
    const handler = get('agent:delete-thread')
    expect(handler).toBeTypeOf('function')
    await handler!({}, 'thread-abc')
    expect(manager.deleteThread).toHaveBeenCalledWith('thread-abc')
  })

  it('can be registered again after an Electron dev reload', () => {
    const nextManager = makeManager()
    registerAgentIpc(
      () => Promise.resolve(nextManager as unknown as Awaited<ReturnType<Parameters<typeof registerAgentIpc>[0]>>),
      () => router as unknown as ReturnType<Parameters<typeof registerAgentIpc>[1]>,
    )

    expect(get('agent:open-thread')).toBeTypeOf('function')
    // Handlers registered AFTER the cleanup block must also be idempotent — the
    // canvas edit-queue handler used to throw "second handler" on dev reload
    // because it was missing from the cleanup list.
    expect(get('canvas:edit-queue-status')).toBeTypeOf('function')
    expect(get('agent:set-custom-gateway')).toBeTypeOf('function')
    // `ipcMain.on` listeners must be torn down on re-register too, or each dev
    // reload stacks another listener (double tool-response / double enqueue).
    expect(listenerCount('agent:tool-response')).toBe(1)
    expect(listenerCount('image:task-update')).toBe(1)
    expect(listenerCount('canvas:submit-edit-request')).toBe(1)
  })

  it('validates and forwards approval responses', async () => {
    const handler = get('agent:respond-approval')
    expect(handler).toBeTypeOf('function')

    await handler!({}, { id: '41', approved: false, message: 'not now' })

    expect(manager.respondToApprovalResponse).toHaveBeenCalledWith({
      id: '41',
      approved: false,
      message: 'not now',
    })
  })

  it('rejects invalid approval responses', async () => {
    const handler = get('agent:respond-approval')
    expect(handler).toBeTypeOf('function')

    await expect(handler!({}, { id: '', approved: true })).rejects.toThrow(/id/)
    expect(manager.respondToApprovalResponse).not.toHaveBeenCalled()
  })

  it('放行 request_user_input 的 answers 表(否则会被字段白名单无声丢掉)', async () => {
    const handler = get('agent:respond-approval')!

    await handler({}, {
      id: '7',
      approved: true,
      answers: { style: { answers: ['写实'] }, count: { answers: ['3 张'] } },
    })

    expect(manager.respondToApprovalResponse).toHaveBeenCalledWith({
      id: '7',
      approved: true,
      answers: { style: { answers: ['写实'] }, count: { answers: ['3 张'] } },
    })
  })

  it('answers 形状不对整条拒掉,不让畸形对象到 app-server', async () => {
    const handler = get('agent:respond-approval')!

    await expect(handler({}, { id: '7', approved: true, answers: ['写实'] })).rejects.toThrow(/answers/)
    await expect(
      handler({}, { id: '7', approved: true, answers: { style: { answers: [1, 2] } } }),
    ).rejects.toThrow(/answers\[style\]/)
    await expect(
      handler({}, { id: '7', approved: true, answers: { style: 'writes' } }),
    ).rejects.toThrow(/answers\[style\]/)
    expect(manager.respondToApprovalResponse).not.toHaveBeenCalled()
  })

  it('agent:set-session-config forwards the patch and a normalized persist flag', async () => {
    const handler = get('agent:set-session-config')!

    await handler({}, { webSearch: 'disabled' }, { persist: true })
    expect(manager.setSessionConfigPatch).toHaveBeenLastCalledWith(
      { webSearch: 'disabled' },
      { persist: true },
    )

    await handler({}, { webSearch: 'disabled' })
    expect(manager.setSessionConfigPatch).toHaveBeenLastCalledWith(
      { webSearch: 'disabled' },
      undefined,
    )

    // Truthy-but-not-true persist flags never persist (flag rides raw IPC).
    await handler({}, { webSearch: 'disabled' }, { persist: 'yes' })
    expect(manager.setSessionConfigPatch).toHaveBeenLastCalledWith(
      { webSearch: 'disabled' },
      undefined,
    )
  })

  it('agent:reset-session-config forwards to the manager', async () => {
    const handler = get('agent:reset-session-config')
    expect(handler).toBeTypeOf('function')
    await handler!({})
    expect(manager.resetSessionConfigToFactory).toHaveBeenCalledTimes(1)
  })

  it('registers agent:list-codex-threads and forwards to manager', async () => {
    const handler = get('agent:list-codex-threads')
    expect(handler).toBeTypeOf('function')
    await handler!({})
    expect(manager.listCodexThreads).toHaveBeenCalled()
  })

  it('validates and forwards codex thread read/fork ids', async () => {
    const readHandler = get('agent:read-codex-thread')
    const forkHandler = get('agent:fork-codex-thread')
    expect(readHandler).toBeTypeOf('function')
    expect(forkHandler).toBeTypeOf('function')

    await readHandler!({}, 'codex-1')
    await forkHandler!({}, 'codex-1')

    expect(manager.readCodexThread).toHaveBeenCalledWith('codex-1')
    expect(manager.forkCodexThread).toHaveBeenCalledWith('codex-1')
    await expect(readHandler!({}, '')).rejects.toThrow(/non-empty/)
    await expect(forkHandler!({}, '   ')).rejects.toThrow(/non-empty/)
  })

  it('agent:thread-branch-before-message validates args and wraps the result in the {ok,data} envelope', async () => {
    const handler = get('agent:thread-branch-before-message')
    expect(handler).toBeTypeOf('function')

    const result = (await handler!({}, 'db-t1', 'row-9')) as {
      ok: boolean
      data?: { branched: boolean; mode?: string }
    }
    expect(manager.branchThreadBeforeMessage).toHaveBeenCalledWith('db-t1', 'row-9')
    expect(result).toEqual({ ok: true, data: { branched: true, mode: 'fork' } })

    const badThread = (await handler!({}, '', 'row-9')) as { ok: boolean; error?: string }
    expect(badThread.ok).toBe(false)
    expect(badThread.error).toMatch(/non-empty/)

    const badMessage = (await handler!({}, 'db-t1', '  ')) as { ok: boolean; error?: string }
    expect(badMessage.ok).toBe(false)
    expect(badMessage.error).toMatch(/non-empty/)

    manager.branchThreadBeforeMessage.mockRejectedValueOnce(new Error('boom'))
    const failed = (await handler!({}, 'db-t1', 'row-9')) as { ok: boolean; error?: string }
    expect(failed).toEqual({ ok: false, error: 'boom' })
  })

  it('agent:fork-thread validates threadId and wraps the result in {ok,thread|error}', async () => {
    const handler = get('agent:fork-thread')
    expect(handler).toBeTypeOf('function')

    const result = (await handler!({}, 'db-t1')) as {
      ok: boolean
      thread?: { id: string; title: string }
    }
    expect(manager.forkThread).toHaveBeenCalledWith('db-t1')
    expect(result).toEqual({ ok: true, thread: { id: 't1-fork', title: 'Chat (Fork)' } })

    const bad = (await handler!({}, '  ')) as { ok: boolean; error?: string }
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/non-empty/)

    manager.forkThread.mockRejectedValueOnce(new Error('no rollout found'))
    const failed = (await handler!({}, 'db-t1')) as { ok: boolean; error?: string }
    expect(failed).toEqual({ ok: false, error: 'no rollout found' })
  })

  it('agent:get-providers wraps the snapshot with ok:true', async () => {
    const handler = get('agent:get-providers')
    expect(handler).toBeTypeOf('function')
    const result = (await handler!({})) as { ok: boolean; activeId?: string }
    expect(manager.getProvidersSnapshot).toHaveBeenCalledOnce()
    expect(result.ok).toBe(true)
    expect(result.activeId).toBe('apiyi')
  })

  it('agent:set-active-provider validates id and forwards through', async () => {
    const handler = get('agent:set-active-provider')
    expect(handler).toBeTypeOf('function')
    const result = (await handler!({}, 'rightcode')) as {
      ok: boolean
      activeId?: string
      providerGeneration?: number
    }
    expect(manager.setActiveProvider).toHaveBeenCalledWith('rightcode')
    expect(result).toEqual({ ok: true, activeId: 'rightcode', providerGeneration: 2 })

    const bad = (await handler!({}, '')) as { ok: boolean; error?: string }
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/non-empty/)
  })

  it('agent:set-provider-api-key forwards id and key', async () => {
    const handler = get('agent:set-provider-api-key')
    expect(handler).toBeTypeOf('function')
    const result = (await handler!({}, 'apiyi', 'sk-x')) as {
      ok: boolean
      activeId?: string
      providerGeneration?: number
    }
    expect(manager.setProviderApiKey).toHaveBeenCalledWith('apiyi', 'sk-x')
    expect(result).toEqual({ ok: true, activeId: 'apiyi', providerGeneration: 3 })

    // Non-string key gets coerced to '' so we never crash on undefined.
    await handler!({}, 'apiyi', undefined)
    expect(manager.setProviderApiKey).toHaveBeenLastCalledWith('apiyi', '')
  })

  it('agent:set-custom-gateway 把渲染端推来的状态原样交给管理器,并带回结果', async () => {
    const handler = get('agent:set-custom-gateway')
    expect(handler).toBeTypeOf('function')

    const state = { active: true, url: 'https://gw.example.com' }
    const result = await handler!({}, state)

    expect(manager.setCustomGateway).toHaveBeenCalledWith(state)
    expect(result).toMatchObject({ ok: true, changed: true })
  })

  it('agent:set-custom-gateway 管理器抛错时回 {ok:false,error},不让 IPC 调用方收到异常', async () => {
    manager.setCustomGateway.mockImplementation(() => {
      throw new Error('boom')
    })
    const handler = get('agent:set-custom-gateway')

    const result = (await handler!({}, { active: true, url: 'https://x' })) as { ok: boolean; error?: string }

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/boom/)
  })

  it('agent:add-custom-provider validates required fields', async () => {
    const handler = get('agent:add-custom-provider')
    expect(handler).toBeTypeOf('function')

    const ok = (await handler!({}, {
      name: 'My Gateway',
      baseUrl: 'https://gw.example.com/v1',
    })) as { ok: boolean; provider?: unknown }
    expect(ok.ok).toBe(true)
    expect(manager.addCustomProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'My Gateway',
        baseUrl: 'https://gw.example.com/v1',
        envKey: 'OPENAI_API_KEY',
      }),
    )

    const bad1 = (await handler!({}, { name: '', baseUrl: 'https://x' })) as { ok: boolean; error?: string }
    expect(bad1.ok).toBe(false)
    expect(bad1.error).toMatch(/name/i)

    const bad2 = (await handler!({}, { name: 'a', baseUrl: '' })) as { ok: boolean; error?: string }
    expect(bad2.ok).toBe(false)
    expect(bad2.error).toMatch(/baseUrl/i)
  })

  it('agent:add-custom-provider rejects non-scalar extraTopLevelConfig values', async () => {
    const handler = get('agent:add-custom-provider')!
    const result = (await handler({}, {
      name: 'X',
      baseUrl: 'https://x',
      extraTopLevelConfig: { evil: { nested: true } },
    })) as { ok: boolean; error?: string }
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/extraTopLevelConfig/)
  })

  it('agent:update-custom-provider forwards id + sanitized patch', async () => {
    const handler = get('agent:update-custom-provider')
    expect(handler).toBeTypeOf('function')
    const result = await handler!({}, 'custom-1', { name: '  Renamed  ', model: 'gpt-5.5' })
    expect(manager.updateCustomProvider).toHaveBeenCalledWith('custom-1', {
      name: 'Renamed',
      model: 'gpt-5.5',
    })
    expect(result).toEqual({
      ok: true,
      activeId: 'custom-1',
      providerGeneration: 4,
    })

    const bad = (await handler!({}, '', { name: 'x' })) as { ok: boolean; error?: string }
    expect(bad.ok).toBe(false)
  })

  it('agent:remove-custom-provider forwards id and surfaces new active id', async () => {
    const handler = get('agent:remove-custom-provider')
    expect(handler).toBeTypeOf('function')
    const result = (await handler!({}, 'custom-1')) as {
      ok: boolean
      activeId?: string
      providerGeneration?: number
    }
    expect(manager.removeCustomProvider).toHaveBeenCalledWith('custom-1')
    expect(result).toEqual({ ok: true, activeId: 'apiyi', providerGeneration: 5 })
  })
})
