/**
 * Cursor-style "Fork Chat" (`AgentManager.forkThread`):
 *   - Clones the App DB thread into a new independent thread (`cloned.id`).
 *   - When the source has a Codex rollout (`codexThreadId`), runs `thread/fork`
 *     with `ownerDbThreadId` pinned to `cloned.id` (never the source id) and
 *     preserves the source's Plan B routing binding + replays `memoryMode`.
 *   - Leaves the source thread live and untouched (never calls unsubscribe).
 *   - Rejects in-flight source turns, unhealthy backends, and rolls back both
 *     DB row and orphaned codex rollout on failure (per openai/codex#56482).
 *   - Allows DB-only clone when the source has no codex rollout yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentManager } from '../AgentManager'
import type { AgentInput, CodexThreadConfigOverrides, IAgentBackend } from '../types'
import type { AgentStreamEvent, AgentThreadRoutingSnapshot } from '../../../types/agent'

let tmpDir: string

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-fork-chat-'))
})

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function makeHarness(opts: {
  codexThreadId?: string | null
  healthy?: boolean
  inFlight?: boolean
  withForkApi?: boolean
  memoryMode?: 'enabled' | 'disabled' | null
  routing?: AgentThreadRoutingSnapshot
  registeredChannels?: string[]
  forkImpl?: (
    threadId: string,
    overrides?: CodexThreadConfigOverrides,
  ) => Promise<{ id: string; title: string; updatedAtIso: string }>
  setCodexThreadIdImpl?: (dbId: string, codexId: string) => Promise<void>
} = {}) {
  const fork = vi.fn(
    opts.forkImpl
      ?? (async (_id: string, _overrides?: CodexThreadConfigOverrides) => ({
        id: 'codex-forked-1',
        title: 'Forked',
        updatedAtIso: '',
      })),
  )
  const unsubscribe = vi.fn(async () => undefined)
  const deleteCodexThread = vi.fn(async () => undefined)
  const setThreadMemoryMode = vi.fn(async () => undefined)
  const setCodexThreadId = vi.fn(opts.setCodexThreadIdImpl ?? (async () => undefined))
  const deleteDbThread = vi.fn(async () => undefined)
  const cloneThread = vi.fn(async (sourceId: string) => ({
    id: `${sourceId}-fork`,
    title: 'Original (Fork)',
    model: opts.routing?.model ?? 'gpt-6.2-sol',
    manualTitle: true,
    codexThreadId: null,
    gatewayId: opts.routing?.gatewayId ?? null,
    modelProvider: opts.routing?.modelProvider ?? null,
    memoryMode: opts.memoryMode ?? null,
    pinnedAt: null,
    lastMessageAt: new Date('2026-12-08T05:00:00Z'),
    createdAt: new Date('2026-12-08T05:00:00Z'),
    updatedAt: new Date('2026-12-08T05:00:00Z'),
    messageCount: 4,
  }))

  const backend: IAgentBackend = {
    async start() {},
    async stop() {},
    isHealthy() {
      return opts.healthy ?? true
    },
    async cancel() {},
    async *send(_threadId: string | undefined, _input: AgentInput): AsyncIterable<AgentStreamEvent> {},
    ...(opts.withForkApi === false ? {} : { forkThread: fork as never }),
    unsubscribeThread: unsubscribe,
    deleteThread: deleteCodexThread,
    setThreadMemoryMode,
    hasInFlightWorkForThread: vi.fn(() => opts.inFlight ?? false),
    hasRegisteredProviderChannel: vi.fn((ch: string) => (opts.registeredChannels ?? []).includes(ch)),
    currentEpoch: () => 1,
  }

  const store = {
    cloneThread,
    deleteThread: deleteDbThread,
    getCodexThreadId: vi.fn(async () => opts.codexThreadId ?? null),
    setCodexThreadId,
    getThreadRoutingSnapshot: vi.fn(
      async () => opts.routing ?? { exists: true, model: null, gatewayId: null, modelProvider: null },
    ),
    getThreadMemoryMode: vi.fn(async () => opts.memoryMode ?? null),
  }

  const manager = new AgentManager({
    userDataDir: tmpDir,
    backend,
    store: store as never,
    attachments: { ingest: async () => [] } as never,
    eventSink: () => undefined,
  })

  return {
    manager,
    store,
    backend,
    fork,
    unsubscribe,
    deleteCodexThread,
    setThreadMemoryMode,
    setCodexThreadId,
    deleteDbThread,
    cloneThread,
  }
}

describe('AgentManager.forkThread (Fork Chat)', () => {
  it('clones DB thread, forks codex pinned to NEW dbThreadId, preserves source live, and replays memoryMode', async () => {
    const h = makeHarness({
      codexThreadId: 'codex-src',
      memoryMode: 'disabled',
      routing: { exists: true, model: 'qwen4-max', gatewayId: 'miau', modelProvider: 'miau-qwen' },
      registeredChannels: ['miau-qwen'],
    })
    ;(h.manager as unknown as { activeGatewayId: string }).activeGatewayId = 'miau'
    ;(h.manager as unknown as { codexThreadIdByDbThreadId: Map<string, string> }).codexThreadIdByDbThreadId.set(
      'db-src',
      'codex-src',
    )

    const result = await h.manager.forkThread('db-src')

    expect(result.id).toBe('db-src-fork')
    expect(result.title).toBe('Original (Fork)')
    expect(h.cloneThread).toHaveBeenCalledWith('db-src')

    // Fork RPC is called on the source codex thread, pinned to the NEW DB id
    // with the source thread's Plan B provider routing preserved.
    expect(h.fork).toHaveBeenCalledTimes(1)
    const [calledCodexId, calledOverrides] = h.fork.mock.calls[0] as [string, CodexThreadConfigOverrides]
    expect(calledCodexId).toBe('codex-src')
    expect(calledOverrides.ownerDbThreadId).toBe('db-src-fork')
    expect(calledOverrides.model).toBe('qwen4-max')
    expect(calledOverrides.modelProvider).toBe('miau-qwen')

    // Persisted once synchronously and registered in-memory without touching source.
    expect(h.setCodexThreadId).toHaveBeenCalledTimes(1)
    expect(h.setCodexThreadId).toHaveBeenCalledWith('db-src-fork', 'codex-forked-1')
    expect(h.unsubscribe).not.toHaveBeenCalled()
    expect(h.deleteCodexThread).not.toHaveBeenCalled()
    expect(h.manager.resolveDbThreadId('codex-src')).toBe('db-src')
    expect(h.manager.resolveDbThreadId('codex-forked-1')).toBe('db-src-fork')

    // Replays persisted memoryMode onto the newly minted codex thread.
    await new Promise((r) => setTimeout(r, 10))
    expect(h.setThreadMemoryMode).toHaveBeenCalledWith('codex-forked-1', 'disabled')
  })

  it('rejects forking when the source conversation has an active turn in flight', async () => {
    const h = makeHarness({ codexThreadId: 'codex-src', inFlight: true })

    await expect(h.manager.forkThread('db-src')).rejects.toThrow(/运行中/)
    expect(h.cloneThread).not.toHaveBeenCalled()
    expect(h.fork).not.toHaveBeenCalled()
  })

  it('rejects forking a codex-backed thread when backend is unhealthy without mutating DB', async () => {
    const h = makeHarness({ codexThreadId: 'codex-src', healthy: false })

    await expect(h.manager.forkThread('db-src')).rejects.toThrow(/未就绪/)
    expect(h.cloneThread).not.toHaveBeenCalled()
    expect(h.fork).not.toHaveBeenCalled()
  })

  it('rejects forking a codex-backed thread when backend has no forkThread API without mutating DB', async () => {
    const h = makeHarness({ codexThreadId: 'codex-src', withForkApi: false })

    await expect(h.manager.forkThread('db-src')).rejects.toThrow(/不支持分支对话/)
    expect(h.cloneThread).not.toHaveBeenCalled()
  })

  it('rolls back the cloned DB thread when thread/fork RPC rejects (e.g. missing rollout)', async () => {
    const h = makeHarness({
      codexThreadId: 'codex-src',
      forkImpl: async () => {
        throw new Error('no rollout found for thread id codex-src')
      },
    })

    await expect(h.manager.forkThread('db-src')).rejects.toThrow(/no rollout found/)
    expect(h.cloneThread).toHaveBeenCalledWith('db-src')
    expect(h.deleteDbThread).toHaveBeenCalledWith('db-src-fork')
    expect(h.manager.resolveDbThreadId('codex-forked-1')).toBeUndefined()
  })

  it('cleans up BOTH orphaned codex rollout and DB row when persisting codexThreadId fails', async () => {
    const h = makeHarness({
      codexThreadId: 'codex-src',
      setCodexThreadIdImpl: async () => {
        throw new Error('pglite write failed')
      },
    })

    await expect(h.manager.forkThread('db-src')).rejects.toThrow(/pglite write failed/)
    expect(h.unsubscribe).toHaveBeenCalledWith('codex-forked-1')
    expect(h.deleteCodexThread).toHaveBeenCalledWith('codex-forked-1')
    expect(h.deleteDbThread).toHaveBeenCalledWith('db-src-fork')
    expect(h.manager.resolveDbThreadId('codex-forked-1')).toBeUndefined()
  })

  it('performs a DB-only clone when the source thread has never started a codex rollout', async () => {
    const h = makeHarness({ codexThreadId: null, healthy: false, withForkApi: false })

    const result = await h.manager.forkThread('db-empty')

    expect(result.id).toBe('db-empty-fork')
    expect(h.cloneThread).toHaveBeenCalledWith('db-empty')
    expect(h.fork).not.toHaveBeenCalled()
    expect(h.setCodexThreadId).not.toHaveBeenCalled()
    expect(h.deleteDbThread).not.toHaveBeenCalled()
  })
})
