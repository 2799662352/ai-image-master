import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import {
  EXTERNAL_MCP_ACCESS_FILE,
  getExternalMcpToken,
  initExternalMcpAccess,
  isExternalMcpEnabled,
  isExternalMcpToken,
  regenerateExternalMcpToken,
  setExternalMcpEnabled,
} from '../externalAccess'
import { startCatimationMcpServer, type McpRuntime } from '../server'
import { CATIMATION_MCP_HOST, CATIMATION_MCP_TOKEN_HEADER } from '../config'

let dir: string
let runtime: McpRuntime | null = null

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-mcp-'))
  initExternalMcpAccess(dir)
})

afterEach(async () => {
  if (runtime) {
    await new Promise<void>((resolve) => runtime!.httpServer.close(() => resolve()))
    runtime = null
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

async function initialize(port: number, token: string): Promise<number> {
  const res = await fetch(`http://${CATIMATION_MCP_HOST}:${port}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      [CATIMATION_MCP_TOKEN_HEADER]: token,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'external-test', version: '0' },
      },
    }),
  })
  await res.body?.cancel()
  return res.status
}

describe('external MCP access', () => {
  it('is off by default, including when the state file is corrupt', () => {
    expect(isExternalMcpEnabled()).toBe(false)
    fs.writeFileSync(path.join(dir, EXTERNAL_MCP_ACCESS_FILE), '{ nope')
    initExternalMcpAccess(dir)
    expect(isExternalMcpEnabled()).toBe(false)
    expect(getExternalMcpToken()).toBeNull()
  })

  it('does not enable without a well-formed token on disk', () => {
    fs.writeFileSync(
      path.join(dir, EXTERNAL_MCP_ACCESS_FILE),
      JSON.stringify({ enabled: true, token: 'short' }),
    )
    initExternalMcpAccess(dir)
    expect(isExternalMcpEnabled()).toBe(false)
    expect(isExternalMcpToken('short')).toBe(false)
  })

  it('keeps the same token across restarts and across off/on', async () => {
    await setExternalMcpEnabled(true)
    const token = getExternalMcpToken()!
    initExternalMcpAccess(dir)
    expect(getExternalMcpToken()).toBe(token)
    await setExternalMcpEnabled(false)
    expect(isExternalMcpToken(token)).toBe(false)
    await setExternalMcpEnabled(true)
    expect(isExternalMcpToken(token)).toBe(true)
  })

  it('gates the HTTP server: off, on, reset, off — applied to the next request', async () => {
    runtime = await startCatimationMcpServer({} as BrowserWindow, 0)
    const { port, token: sessionToken } = runtime!

    await setExternalMcpEnabled(true)
    const external = getExternalMcpToken()!
    expect(external).not.toBe(sessionToken)
    expect(await initialize(port, external)).toBe(200)
    expect(await initialize(port, 'wrong')).toBe(401)

    await regenerateExternalMcpToken()
    expect(await initialize(port, external)).toBe(401)
    const rotated = getExternalMcpToken()!
    expect(await initialize(port, rotated)).toBe(200)

    await setExternalMcpEnabled(false)
    expect(await initialize(port, rotated)).toBe(401)
    // 内置 Codex 的会话口令不受开关影响。
    expect(await initialize(port, sessionToken)).toBe(200)
  })
})
