import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

async function startFakeCodexServer(): Promise<FakeCodexServer> {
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
      if (msg.method === 'initialize' && msg.id !== undefined) {
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'linux' },
        }))
      } else if (msg.method === 'thread/start' && msg.id !== undefined) {
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { thread: { id: 'fake-thread', preview: '', cwd: 'D:/repo' } },
        }))
      } else if (msg.method === 'turn/start' && msg.id !== undefined) {
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { turn: { id: 'fake-turn', status: 'running' } },
        }))
        setImmediate(() => {
          activeSocket?.send(JSON.stringify({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: { threadId: 'fake-thread', turn: { id: 'fake-turn', status: 'completed' } },
          }))
        })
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

const input: AgentInput = {
  threadId: undefined,
  content: 'hi',
  attachments: [],
  model: 'gpt-5.5',
  cwd: 'D:/repo',
  items: [{ type: 'text', text: 'hi' }],
}

describe('CodexProtocolClient session config', () => {
  let server: FakeCodexServer | null = null
  let client: CodexProtocolClient | null = null

  afterEach(async () => {
    await client?.stop()
    client = null
    await server?.close()
    server = null
  })

  it('passes safe session config through thread/start params', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
      sessionConfig: {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        webSearch: 'cached',
        writableRoots: ['D:/repo'],
      },
    })
    await client.start()

    for await (const _event of client.send(undefined, input)) {
      // Drain the turn so all JSON-RPC requests are written to the fake server.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params).toEqual({
      cwd: 'D:/repo',
      model: 'gpt-5.5',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      config: {
        web_search: 'cached',
        sandbox_workspace_write: {
          writable_roots: ['D:/repo'],
        },
        // Session tuning defaults ride the overlay so settings changes reach
        // NEW threads without a codex restart. `personality` is omitted while
        // the user keeps 'default'.
        model_reasoning_summary: 'auto',
        show_raw_agent_reasoning: true,
      },
    })
    expect(JSON.stringify(threadStart?.params)).not.toContain('danger-full-access')
    expect(JSON.stringify(threadStart?.params)).not.toContain('"never"')
  })

  it('rides non-default session tuning (personality/summary/raw) on the thread/start overlay', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
      sessionConfig: {
        personality: 'pragmatic',
        reasoningSummary: 'detailed',
        showRawReasoning: false,
      },
    })
    await client.start()

    for await (const _event of client.send(undefined, input)) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params.config).toMatchObject({
      personality: 'pragmatic',
      model_reasoning_summary: 'detailed',
      show_raw_agent_reasoning: false,
    })
    // 'default' verbosity keeps the key off the wire entirely.
    expect(JSON.stringify(threadStart?.params.config)).not.toContain('model_verbosity')
  })

  it('rides non-default model_verbosity on the thread/start overlay (batch 2)', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
      sessionConfig: {
        modelVerbosity: 'high',
      },
    })
    await client.start()

    for await (const _event of client.send(undefined, input)) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params.config).toMatchObject({
      model_verbosity: 'high',
    })
  })

  it('selects memories per VOD thread and restores the background model for Astra', async () => {
    server = await startFakeCodexServer()
    const id = 'rightcode-baidu-vod-miau'
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'test', version: '0.0.0' },
      activeProvider: {
        id, name: id, baseUrl: 'https://example.com/v1', envKey: 'TEST',
        model: 'claude-opus-5-6', memoriesModel: 'qwen3.8-flash',
      },
    })
    await client.start()
    for (const model of ['claude-sonnet-5-6', 'gpt-6.3-astra']) {
      for await (const _event of client.send(undefined, { ...input, model })) { /* drain */ }
      const config = server.receivedFromClient.filter((msg) => msg.method === 'thread/start').at(-1)?.params.config
      const memory = model === 'gpt-6.3-astra' ? 'qwen3.8-flash' : model
      expect(config).toMatchObject({ 'memories.extract_model': memory, 'memories.consolidation_model': memory })
    }
  })

  it('routes a new thread to its own provider + context pin via thread/start (Plan B)', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
    })
    await client.start()

    for await (const _event of client.send(undefined, {
      ...input,
      model: 'grok-4.5',
      modelProvider: 'rightcode-grok',
      threadContextPin: {
        modelContextWindow: 500_000,
        modelAutoCompactTokenLimit: 450_000,
      },
    })) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params.model).toBe('grok-4.5')
    expect(threadStart?.params.modelProvider).toBe('rightcode-grok')
    expect(threadStart?.params.config).toMatchObject({
      model_context_window: 500_000,
      model_auto_compact_token_limit: 450_000,
    })
  })

  it('keeps the legacy thread/start wire shape when no per-thread routing is set', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
    })
    await client.start()

    for await (const _event of client.send(undefined, input)) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params).not.toHaveProperty('modelProvider')
    expect(threadStart?.params.config).not.toHaveProperty('model_context_window')
    expect(threadStart?.params.config).not.toHaveProperty('model_auto_compact_token_limit')
    expect(threadStart?.params.config).not.toHaveProperty('developer_instructions')
  })

  it('rides the channel identity note on thread/start as developer_instructions', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
    })
    await client.start()

    for await (const _event of client.send(undefined, {
      ...input,
      channelIdentityNote: 'NOTE-FROM-CHANNEL',
    })) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params.config.developer_instructions).toBe('NOTE-FROM-CHANNEL')
  })

  it('puts the channel note before the extra-roots AGENTS.md block instead of replacing it', async () => {
    const extra = await mkdtemp(path.join(tmpdir(), 'channel-note-extra-'))
    try {
      await writeFile(path.join(extra, 'AGENTS.md'), 'EXTRA-REPO-RULES', 'utf8')
      server = await startFakeCodexServer()
      client = new CodexProtocolClient({
        url: server.url,
        clientInfo: { name: 'catimation-test', version: '0.0.0' },
        sessionConfig: {
          sandboxMode: 'workspace-write',
          approvalPolicy: 'on-request',
          webSearch: 'live',
          writableRoots: ['D:/repo', extra],
        },
      })
      await client.start()

      for await (const _event of client.send(undefined, {
        ...input,
        channelIdentityNote: 'NOTE-FROM-CHANNEL',
      })) {
        // Drain the turn.
      }

      const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
      const dev = String(threadStart?.params.config.developer_instructions)
      expect(dev).toContain('NOTE-FROM-CHANNEL')
      expect(dev).toContain('EXTRA-REPO-RULES')
      expect(dev.indexOf('NOTE-FROM-CHANNEL')).toBeLessThan(dev.indexOf('EXTRA-REPO-RULES'))
    } finally {
      await rm(extra, { recursive: true, force: true })
    }
  })

  it('an empty channel note adds nothing', async () => {
    server = await startFakeCodexServer()
    client = new CodexProtocolClient({
      url: server.url,
      clientInfo: { name: 'catimation-test', version: '0.0.0' },
    })
    await client.start()

    for await (const _event of client.send(undefined, { ...input, channelIdentityNote: '   ' })) {
      // Drain the turn.
    }

    const threadStart = server.receivedFromClient.find((msg) => msg.method === 'thread/start')
    expect(threadStart?.params.config).not.toHaveProperty('developer_instructions')
  })
})
