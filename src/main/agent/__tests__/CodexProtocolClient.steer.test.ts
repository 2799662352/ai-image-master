import { afterEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import type WebSocket from 'ws'
import { CodexProtocolClient } from '../CodexProtocolClient'
import type { AgentInput } from '../types'

interface FakeCodexServer {
  url: string
  receivedFromClient: any[]
  close: () => Promise<void>
}

// Minimal app-server fake that responds to initialize / turn/start / turn/steer.
// turn/start deliberately does NOT stream a turn_completed so the turn stays
// "active", which is the precondition turn/steer requires.
async function startFakeCodexServer(options: { rejectFirstInterrupt?: boolean; delayCreation?: number; holdCreation?: boolean } = {}): Promise<FakeCodexServer> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  const port = (wss.address() as AddressInfo).port
  const received: any[] = []
  let activeSocket: WebSocket | null = null

  wss.on('connection', (ws) => {
    activeSocket = ws
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data))
      received.push(msg)
      if (msg.id === undefined) return
      if (msg.method === 'initialize') {
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'linux' },
        }))
      } else if (msg.method === 'thread/start') {
        if (options.holdCreation) return
        const reply = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thread-A' } } }))
        if (options.delayCreation) setTimeout(reply, options.delayCreation)
        else reply()
      } else if (msg.method === 'turn/interrupt') {
        const reject = options.rejectFirstInterrupt && received.filter((m) => m.method === 'turn/interrupt').length === 1
        ws.send(JSON.stringify({
          jsonrpc: '2.0', id: msg.id,
          ...(reject ? { error: { code: -32000, message: 'interrupt rejected' } } : { result: {} }),
        }))
      } else if (msg.method === 'turn/start') {
        // Deliberately delayed: the client only registers `turnIdByThread` after
        // this response lands, so anything that waits merely for the REQUEST to
        // arrive would race ahead of the state it needs. Holding the response
        // makes that gap deterministic instead of "wide enough to flake on a
        // loaded CI runner, never locally".
        setTimeout(() => {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } }))
        }, 40)
      } else if (msg.method === 'turn/steer') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turnId: 'turn-1' } }))
      }
    })
  })

  return {
    url: `ws://127.0.0.1:${port}`,
    receivedFromClient: received,
    async close() {
      try { activeSocket?.close() } catch { /* ignore */ }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    },
  }
}

function textInput(text: string): AgentInput {
  return { items: [{ type: 'text', text }] } as unknown as AgentInput
}

async function waitUntil(pred: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('CodexProtocolClient.steer (turn/steer)', () => {
  let server: FakeCodexServer | null = null
  let client: CodexProtocolClient | null = null

  afterEach(async () => {
    await client?.stop()
    client = null
    await server?.close()
    server = null
  })

  it('rejects when there is no active turn on the thread', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()

    await expect(client.steer('no-such-thread', textInput('hi'))).rejects.toThrow(/no active turn/i)
  })

  it('applies Stop during turn/start to that turn once its id arrives', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const iterator = client.send('thread-A', textInput('start'))[Symbol.asyncIterator]()
    const pending = iterator.next().catch(() => undefined)
    await client.cancel('thread-A')
    expect(server.receivedFromClient.filter((m) => m.method === 'turn/interrupt').map((m) => m.params))
      .toEqual([{ threadId: 'thread-A', turnId: 'turn-1' }])
    await client.stop()
    await pending
  })

  it('keeps the active turn available when the first Stop is rejected', async () => {
    server = await startFakeCodexServer({ rejectFirstInterrupt: true })
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const iterator = client.send('thread-A', textInput('start'))[Symbol.asyncIterator]()
    const pending = iterator.next().catch(() => undefined)
    await expect(client.cancel('thread-A')).rejects.toThrow(/interrupt rejected/)
    expect(client.hasActiveTurnOnThread('thread-A')).toBe(true)
    await client.cancel('thread-A')
    expect(server.receivedFromClient.filter((m) => m.method === 'turn/interrupt')).toHaveLength(2)
    await client.stop()
    await pending
  })

  it.each(['db-A', 'thread-A'])('routes an early Steer on %s to the admitted turn', async (id) => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const iterator = client.send(undefined, { ...textInput('start'), ownerDbThreadId: 'db-A' })[Symbol.asyncIterator]()
    const created = iterator.next()
    if (id === 'thread-A') await created
    const steering = client.steer(id, textInput('supplement'))
    const pending = iterator.next().catch(() => undefined)
    const [first, turnId] = await Promise.all([created, steering])
    expect(first.value).toMatchObject({ type: 'thread_created', threadId: 'thread-A' })
    expect(turnId).toBe('turn-1')
    expect(server.receivedFromClient.find((m) => m.method === 'turn/steer')?.params)
      .toMatchObject({ threadId: 'thread-A', expectedTurnId: 'turn-1' })
    expect(server.receivedFromClient.filter((m) => m.method === 'turn/start')).toHaveLength(1)
    await client.stop()
    await pending
  })

  it('lets new interactive threads outlast the ordinary RPC deadline without replaying', async () => {
    server = await startFakeCodexServer({ delayCreation: 300 })
    client = new CodexProtocolClient({ url: server.url, rpcTimeoutMs: 150, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const input = { ...textInput('start'), ownerDbThreadId: 'db-A' }
    const iterator = client.send(undefined, input)[Symbol.asyncIterator]()
    expect((await iterator.next()).value).toMatchObject({ type: 'thread_created', threadId: 'thread-A' })
    await iterator.return?.()
    expect(server.receivedFromClient.filter(m => m.method === 'thread/start')).toHaveLength(1)
    await expect(client.listThreads()).rejects.toThrow(/thread\/list timed out/)
  })

  it('allows Stop even if a new interactive thread never acknowledges creation', async () => {
    server = await startFakeCodexServer({ holdCreation: true })
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const active = client
    const events: string[] = []
    const stream = (async () => {
      for await (const event of active.send(undefined, { ...textInput('start'), ownerDbThreadId: 'db-A' }))
        events.push(event.type)
    })()
    await waitUntil(() => server!.receivedFromClient.some(m => m.method === 'thread/start'))
    await active.cancel('db-A')
    await stream
    expect(events).toEqual(['cancelled'])
    expect(server.receivedFromClient.some(m => m.method === 'turn/start')).toBe(false)
  })

  it('cancels a fresh thread before turn/start without sending a DB id to Codex', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()
    const iterator = client.send(undefined, { ...textInput('start'), ownerDbThreadId: 'db-A' })[Symbol.asyncIterator]()
    const created = iterator.next()
    const stopped = client.cancel('db-A')
    expect((await created).value).toMatchObject({ type: 'thread_created', threadId: 'thread-A' })
    expect((await iterator.next()).value).toMatchObject({ type: 'cancelled', threadId: 'thread-A' })
    expect((await iterator.next()).done).toBe(true)
    await stopped
    expect(server.receivedFromClient.some((m) => m.method === 'turn/start' || m.method === 'turn/interrupt')).toBe(false)
  })

  it('sends turn/steer with the active turnId as expectedTurnId', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({ url: server.url, clientInfo: { name: 't', version: '0' } })
    await client.start()

    // Kick off a turn (registers turnIdByThread) but never await completion —
    // the fake server keeps the turn open.
    //
    // The rejection MUST be swallowed: afterEach's `stop()` calls
    // `rejectPending('Codex protocol client stopped')`, and a floating
    // `void iterator.next()` leaves that rejection unhandled — vitest fails the
    // whole run on unhandled errors even when every assertion passed.
    const iterator = client.send('thread-A', textInput('start'))[Symbol.asyncIterator]()
    const pending = iterator.next().catch(() => undefined)

    // This test exercises an established turn. The early Steer cases above
    // separately cover requests made before the turn id is available.
    await waitUntil(() => client!.hasActiveTurnOnThread('thread-A'))

    const acceptedTurnId = await client.steer('thread-A', textInput('actually, focus on failing tests'))
    expect(acceptedTurnId).toBe('turn-1')

    const steerMsg = server.receivedFromClient.find((m) => m.method === 'turn/steer')
    expect(steerMsg?.params.threadId).toBe('thread-A')
    expect(steerMsg?.params.expectedTurnId).toBe('turn-1')
    expect(steerMsg?.params.input).toEqual([
      { type: 'text', text: 'actually, focus on failing tests', text_elements: [] },
    ])

    await client.stop()
    await pending
  })
})
