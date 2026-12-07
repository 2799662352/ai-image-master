import { describe, expect, it, vi } from 'vitest'
import { ThreadStore } from '../ThreadStore'

describe('ThreadStore', () => {
  it('creates a thread and message through Prisma-compatible methods', async () => {
    const prisma = {
      agentThread: {
        create: vi.fn().mockResolvedValue({ id: 'thread_1', title: 'Test', model: 'gpt-5.4' }),
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      agentMessage: { create: vi.fn().mockResolvedValue({ id: 'msg_1' }) },
      agentToolCall: { create: vi.fn() },
      agentArtifact: { create: vi.fn() },
    } as any
    const store = new ThreadStore(prisma)
    const thread = await store.createThread({ title: 'Test', model: 'gpt-5.4' })
    await store.addMessage({ threadId: thread.id, role: 'user', items: [{ type: 'text', text: 'hello' }] })
    expect(prisma.agentThread.create).toHaveBeenCalledWith({ data: { title: 'Test', model: 'gpt-5.4' } })
    expect(prisma.agentMessage.create).toHaveBeenCalledWith({
      data: { threadId: 'thread_1', role: 'user', items: [{ type: 'text', text: 'hello' }] },
    })
  })
})

describe('ThreadStore.attachCodexReconcile', () => {
  const RECONCILE = {
    codexItemId: 'item-1',
    clientId: 'msg_1',
    localImages: ['C:/uploads/a.png'],
    textElements: [{ byteRange: { start: 0, end: 4 }, placeholder: 'Foo' }],
  }

  function makePrisma(row: unknown) {
    return {
      agentMessage: {
        findUnique: vi.fn().mockResolvedValue(row),
        update: vi.fn().mockResolvedValue(undefined),
      },
    } as any
  }

  it('folds the reconcile block onto the FIRST item of the row', async () => {
    const prisma = makePrisma({
      items: [
        { type: 'text', id: 'i1', startedAt: 1, content: 'hello' },
        { type: 'attachment', id: 'i2', startedAt: 1, attachments: [] },
      ],
    })
    const store = new ThreadStore(prisma)
    await store.attachCodexReconcile('msg_1', RECONCILE)
    expect(prisma.agentMessage.update).toHaveBeenCalledWith({
      where: { id: 'msg_1' },
      data: {
        items: [
          { type: 'text', id: 'i1', startedAt: 1, content: 'hello', codexReconcile: RECONCILE },
          { type: 'attachment', id: 'i2', startedAt: 1, attachments: [] },
        ],
      },
    })
  })

  it('no-ops when the row is missing or has no items', async () => {
    for (const row of [null, { items: [] }, { items: 'not-an-array' }]) {
      const prisma = makePrisma(row)
      const store = new ThreadStore(prisma)
      await store.attachCodexReconcile('msg_1', RECONCILE)
      expect(prisma.agentMessage.update).not.toHaveBeenCalled()
    }
  })
})

describe('ThreadStore branch helpers (edit-and-resend server-side context branch)', () => {
  it('listMessagesForBranch reads the thread rows in createdAt order with the branch-relevant fields', async () => {
    const rows = [
      { id: 'm1', role: 'user', items: [{ type: 'text', codexReconcile: { turnId: 't-1' } }] },
      { id: 'm2', role: 'assistant', items: [] },
    ]
    const findMany = vi.fn().mockResolvedValue(rows)
    const prisma = { agentMessage: { findMany } } as any
    const store = new ThreadStore(prisma)

    await expect(store.listMessagesForBranch('thread-1')).resolves.toEqual(rows)
    expect(findMany).toHaveBeenCalledWith({
      where: { threadId: 'thread-1' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, items: true },
    })
  })

  it('deleteMessages removes exactly the given rows scoped to the thread', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 })
    const prisma = { agentMessage: { deleteMany } } as any
    const store = new ThreadStore(prisma)

    await store.deleteMessages('thread-1', ['m2', 'm3'])
    expect(deleteMany).toHaveBeenCalledWith({
      where: { threadId: 'thread-1', id: { in: ['m2', 'm3'] } },
    })
  })

  it('deleteMessages is a no-op for an empty id list', async () => {
    const deleteMany = vi.fn()
    const prisma = { agentMessage: { deleteMany } } as any
    const store = new ThreadStore(prisma)

    await store.deleteMessages('thread-1', [])
    expect(deleteMany).not.toHaveBeenCalled()
  })
})

describe('ThreadStore.setThreadModel', () => {
  it('updates the persisted thread model after confirmed selection', async () => {
    const update = vi.fn().mockResolvedValue(undefined)
    const prisma = {
      agentThread: { update },
    } as any
    const store = new ThreadStore(prisma)

    await store.setThreadModel('thread_1', 'grok-4.5')

    expect(update).toHaveBeenCalledWith({
      where: { id: 'thread_1' },
      data: { model: 'grok-4.5' },
    })
  })

  it('only touches the target thread, never other rows', async () => {
    const update = vi.fn().mockResolvedValue(undefined)
    const prisma = {
      agentThread: { update },
    } as any
    const store = new ThreadStore(prisma)

    await store.setThreadModel('thread_target', 'gpt-5.5')

    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith({
      where: { id: 'thread_target' },
      data: { model: 'gpt-5.5' },
    })
  })

  it('reads only the target thread model for transaction rollback', async () => {
    const findUnique = vi.fn().mockResolvedValue({ model: 'thread-old-model' })
    const store = new ThreadStore({
      agentThread: { findUnique },
    } as any)

    await expect(store.getThreadModelSnapshot('thread_target')).resolves.toEqual({
      exists: true,
      model: 'thread-old-model',
    })
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'thread_target' },
      select: { model: true },
    })
  })

  it('distinguishes a missing thread from an existing thread with no model', async () => {
    const findUnique = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ model: null })
    const store = new ThreadStore({
      agentThread: { findUnique },
    } as any)

    await expect(store.getThreadModelSnapshot('missing')).resolves.toEqual({
      exists: false,
    })
    await expect(store.getThreadModelSnapshot('legacy')).resolves.toEqual({
      exists: true,
      model: null,
    })
  })
})

describe('ThreadStore per-thread routing (Plan B)', () => {
  it('persists the thread→channel routing binding scoped to the target thread', async () => {
    const update = vi.fn().mockResolvedValue(undefined)
    const store = new ThreadStore({ agentThread: { update } } as any)

    await store.setThreadRouting('thread_1', {
      model: 'grok-4.5',
      gatewayId: 'rightcode',
      modelProvider: 'rightcode-grok',
    })

    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith({
      where: { id: 'thread_1' },
      data: {
        model: 'grok-4.5',
        gatewayId: 'rightcode',
        modelProvider: 'rightcode-grok',
      },
    })
  })

  it('reads the routing snapshot, preserving missing-vs-unbound identity', async () => {
    const findUnique = vi.fn()
      .mockResolvedValueOnce({
        model: 'grok-4.5',
        gatewayId: 'rightcode',
        modelProvider: 'rightcode-grok',
      })
      .mockResolvedValueOnce({ model: 'gpt-5.5', gatewayId: null, modelProvider: null })
      .mockResolvedValueOnce(null)
    const store = new ThreadStore({ agentThread: { findUnique } } as any)

    // Bound thread: full routing comes back verbatim.
    await expect(store.getThreadRoutingSnapshot('bound')).resolves.toEqual({
      exists: true,
      model: 'grok-4.5',
      gatewayId: 'rightcode',
      modelProvider: 'rightcode-grok',
    })
    // Legacy thread (pre-migration rows): nulls signal "derive from the
    // active gateway + thread model" fallback, NOT an error.
    await expect(store.getThreadRoutingSnapshot('legacy')).resolves.toEqual({
      exists: true,
      model: 'gpt-5.5',
      gatewayId: null,
      modelProvider: null,
    })
    // Deleted thread stays distinguishable from an unbound one.
    await expect(store.getThreadRoutingSnapshot('missing')).resolves.toEqual({
      exists: false,
    })
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'bound' },
      select: { model: true, gatewayId: true, modelProvider: true },
    })
  })
})

describe('ThreadStore.listThreads', () => {
  it('orders by lastMessageAt desc then updatedAt desc, and surfaces lastMessageAt + manualTitle', async () => {
    const fakeRows = [
      {
        id: 't1',
        title: 'First',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        updatedAt: new Date('2026-05-07T10:00:00Z'),
        lastMessageAt: new Date('2026-05-07T10:00:00Z'),
        manualTitle: false,
      },
    ]
    const findMany = vi.fn().mockResolvedValue(fakeRows)
    const prisma = {
      agentThread: { findMany },
      agentMessage: { create: vi.fn() },
      agentToolCall: { create: vi.fn() },
      agentArtifact: { create: vi.fn() },
    } as any
    const store = new ThreadStore(prisma)
    const result = await store.listThreads()
    expect(findMany).toHaveBeenCalledWith({
      orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }],
      include: { _count: { select: { messages: true } } },
    })
    expect(result[0]).toMatchObject({
      id: 't1',
      title: 'First',
      lastMessageAt: fakeRows[0].lastMessageAt,
      manualTitle: false,
    })
  })

  // Sidebar rows show 「N 条消息」(design D1, after Cursor's per-thread subline).
  // The count rides the list query as a Prisma relation count and is flattened
  // to `messageCount`; the raw `_count` never reaches the renderer.
  it('flattens the message relation count to messageCount and drops _count', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: 't1', title: 'Busy', createdAt: new Date(), updatedAt: new Date(), _count: { messages: 12 } },
      { id: 't2', title: 'Empty', createdAt: new Date(), updatedAt: new Date(), _count: { messages: 0 } },
    ])
    const store = new ThreadStore({ agentThread: { findMany } } as any)
    const result = await store.listThreads()
    expect(result.map((r) => r.messageCount)).toEqual([12, 0])
    expect(result[0]).not.toHaveProperty('_count')
  })
})

/**
 * Reverse lookup used to attribute an MCP tool call whose codex thread is not
 * in AgentManager's in-memory map. Backed by an in-memory table here — the
 * point is the contract (which row counts as an answer), not Prisma.
 */
describe('ThreadStore.findThreadIdByCodexThreadId', () => {
  type Row = { id: string; codexThreadId: string | null }

  function storeOver(rows: Row[]) {
    const findMany = vi.fn(async (args: { where: { codexThreadId: string }; take?: number }) =>
      rows
        .filter((row) => row.codexThreadId === args.where.codexThreadId)
        .slice(0, args.take ?? rows.length)
        .map((row) => ({ id: row.id })),
    )
    const agentThread = { findMany, update: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), create: vi.fn() }
    return { store: new ThreadStore({ agentThread } as any), findMany, agentThread }
  }

  const ROWS: Row[] = [
    { id: 'db-A', codexThreadId: 'codex-A' },
    { id: 'db-B', codexThreadId: 'codex-B' },
    { id: 'db-never-sent', codexThreadId: null },
  ]

  it('returns the conversation that persisted the codex thread', async () => {
    const { store } = storeOver(ROWS)
    await expect(store.findThreadIdByCodexThreadId('codex-B')).resolves.toBe('db-B')
  })

  it('returns null for a codex thread no conversation persisted', async () => {
    const { store } = storeOver(ROWS)
    await expect(store.findThreadIdByCodexThreadId('codex-stranger')).resolves.toBeNull()
  })

  // Picking one of two would be the very guess this lookup exists to avoid.
  it('returns null when more than one conversation carries the id', async () => {
    const { store } = storeOver([...ROWS, { id: 'db-A-dup', codexThreadId: 'codex-A' }])
    await expect(store.findThreadIdByCodexThreadId('codex-A')).resolves.toBeNull()
  })

  // An empty id must not match the rows whose codexThreadId is simply unset.
  it('never queries for an empty id', async () => {
    const { store, findMany } = storeOver(ROWS)
    await expect(store.findThreadIdByCodexThreadId('')).resolves.toBeNull()
    expect(findMany).not.toHaveBeenCalled()
  })

  it('is read-only and fetches at most two rows', async () => {
    const { store, findMany, agentThread } = storeOver(ROWS)
    await store.findThreadIdByCodexThreadId('codex-A')

    expect(findMany).toHaveBeenCalledWith({ where: { codexThreadId: 'codex-A' }, select: { id: true }, take: 2 })
    expect(agentThread.update).not.toHaveBeenCalled()
    expect(agentThread.updateMany).not.toHaveBeenCalled()
    expect(agentThread.delete).not.toHaveBeenCalled()
    expect(agentThread.create).not.toHaveBeenCalled()
  })
})

describe('ThreadStore.cloneThread (Fork Chat)', () => {
  const t1 = new Date('2026-12-01T10:00:00Z')
  const t2 = new Date('2026-12-01T10:01:00Z')

  function makeSource() {
    return {
      id: 'src-1',
      title: 'Design chat',
      model: 'gpt-6.2-sol',
      manualTitle: false,
      codexThreadId: 'codex-src-1',
      gatewayId: 'miau',
      modelProvider: 'miau-qwen',
      memoryMode: 'disabled',
      pinnedAt: new Date('2026-12-01T09:00:00Z'),
      lastMessageAt: t2,
      createdAt: t1,
      updatedAt: t2,
      messages: [
        {
          id: 'm1',
          threadId: 'src-1',
          role: 'user',
          items: [{ type: 'text', content: 'hi', codexReconcile: { turnId: 'turn-1' } }],
          createdAt: t1,
          toolCalls: [],
        },
        {
          id: 'm2',
          threadId: 'src-1',
          role: 'assistant',
          items: [{ type: 'text', content: 'hello' }],
          createdAt: t2,
          toolCalls: [
            {
              id: 'tc1',
              messageId: 'm2',
              toolName: 'generate_image',
              paramsJson: { prompt: 'cat' },
              resultJson: { url: 'https://example.com/cat.png' },
              status: 'completed',
              durationMs: 1200,
              createdAt: t2,
            },
          ],
        },
      ],
      artifacts: [
        {
          id: 'art1',
          threadId: 'src-1',
          messageId: 'm2',
          type: 'image',
          uri: 'https://example.com/cat.png',
          metadata: { width: 1024 },
          createdAt: t2,
        },
        {
          id: 'art2',
          threadId: 'src-1',
          messageId: null,
          type: 'note',
          uri: 'local://note',
          metadata: {},
          createdAt: t2,
        },
      ],
      attachments: [
        {
          id: 'att1',
          threadId: 'src-1',
          originalName: 'ref.png',
          localPath: 'C:/tmp/ref.png',
          mime: 'image/png',
          size: 4096,
          uploadedAt: t1,
        },
      ],
    }
  }

  it('clones thread metadata, messages, toolCalls, artifacts (with remapped messageId), and attachments', async () => {
    let msgSeq = 0
    const prisma = {
      agentThread: {
        findUnique: vi.fn().mockResolvedValue(makeSource()),
        create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'fork-1',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        })),
        delete: vi.fn().mockResolvedValue(undefined),
      },
      agentMessage: {
        create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: `cloned-m-${++msgSeq}`,
          ...data,
        })),
      },
      agentToolCall: { create: vi.fn().mockResolvedValue({ id: 'cloned-tc-1' }) },
      agentArtifact: { create: vi.fn().mockResolvedValue({ id: 'cloned-art' }) },
      agentAttachment: { create: vi.fn().mockResolvedValue({ id: 'cloned-att' }) },
    } as any

    const store = new ThreadStore(prisma)
    const cloned = await store.cloneThread('src-1')

    expect(cloned.id).toBe('fork-1')
    expect(cloned.title).toBe('Design chat (Fork)')
    expect(cloned.manualTitle).toBe(true)
    expect(cloned.codexThreadId).toBeNull()
    expect(cloned.pinnedAt).toBeNull()
    expect(cloned.model).toBe('gpt-6.2-sol')
    expect(cloned.gatewayId).toBe('miau')
    expect(cloned.modelProvider).toBe('miau-qwen')
    expect(cloned.memoryMode).toBe('disabled')
    expect(cloned.messageCount).toBe(2)

    expect(prisma.agentMessage.create).toHaveBeenCalledTimes(2)
    expect((prisma.agentMessage.create.mock.calls[0] as unknown[])[0]).toEqual({
      data: {
        threadId: 'fork-1',
        role: 'user',
        items: [{ type: 'text', content: 'hi', codexReconcile: { turnId: 'turn-1' } }],
        createdAt: t1,
      },
    })
    expect((prisma.agentToolCall.create.mock.calls[0] as unknown[])[0]).toEqual({
      data: {
        messageId: 'cloned-m-2',
        toolName: 'generate_image',
        paramsJson: { prompt: 'cat' },
        resultJson: { url: 'https://example.com/cat.png' },
        status: 'completed',
        durationMs: 1200,
        createdAt: t2,
      },
    })
    expect((prisma.agentArtifact.create.mock.calls[0] as unknown[])[0]).toEqual({
      data: {
        threadId: 'fork-1',
        messageId: 'cloned-m-2',
        type: 'image',
        uri: 'https://example.com/cat.png',
        metadata: { width: 1024 },
        createdAt: t2,
      },
    })
    expect((prisma.agentArtifact.create.mock.calls[1] as unknown[])[0]).toEqual({
      data: {
        threadId: 'fork-1',
        messageId: null,
        type: 'note',
        uri: 'local://note',
        metadata: {},
        createdAt: t2,
      },
    })
    expect((prisma.agentAttachment.create.mock.calls[0] as unknown[])[0]).toEqual({
      data: {
        threadId: 'fork-1',
        originalName: 'ref.png',
        localPath: 'C:/tmp/ref.png',
        mime: 'image/png',
        size: 4096,
        uploadedAt: t1,
      },
    })
    expect(prisma.agentThread.delete).not.toHaveBeenCalled()
  })

  it('throws when the source thread does not exist', async () => {
    const prisma = {
      agentThread: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    } as any
    const store = new ThreadStore(prisma)
    await expect(store.cloneThread('missing')).rejects.toThrow(/Thread not found/)
    expect(prisma.agentThread.create).not.toHaveBeenCalled()
  })

  it('deletes the freshly created thread row when cloning a child record fails', async () => {
    const prisma = {
      agentThread: {
        findUnique: vi.fn().mockResolvedValue(makeSource()),
        create: vi.fn().mockResolvedValue({ id: 'fork-partial', title: 'Design chat (Fork)' }),
        delete: vi.fn().mockResolvedValue(undefined),
      },
      agentMessage: {
        create: vi.fn().mockRejectedValueOnce(new Error('disk full')),
      },
      agentToolCall: { create: vi.fn() },
      agentArtifact: { create: vi.fn() },
      agentAttachment: { create: vi.fn() },
    } as any

    const store = new ThreadStore(prisma)
    await expect(store.cloneThread('src-1')).rejects.toThrow(/disk full/)
    expect(prisma.agentThread.delete).toHaveBeenCalledWith({ where: { id: 'fork-partial' } })
  })
})
