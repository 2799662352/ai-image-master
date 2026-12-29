/**
 * 外部 MCP 客户端(Cursor 等)的接入开关与持久口令。
 *
 * 内置 Codex 用的是每次启动随机生成的会话口令(见 server.ts),外部工具拿不到也
 * 不该去拿。这里另给一把**用户显式开启**后才生效的固定口令:
 * - 默认关闭;关闭或重置后,旧口令在下一个请求上立即 401;
 * - 落盘在 `userData/external-mcp-access.json`;
 * - 服务仍只监听 127.0.0.1。
 *
 * 不 import `electron`,便于单测。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '../utils/writeFileAtomic'

export const EXTERNAL_MCP_ACCESS_FILE = 'external-mcp-access.json'

const TOKEN_PATTERN = /^[0-9a-f]{64}$/

let enabled = false
let token: string | null = null
let stateFile: string | null = null
let persistChain: Promise<void> = Promise.resolve()

const newToken = (): string => randomBytes(32).toString('hex')

export function initExternalMcpAccess(userDataDir: string): void {
  stateFile = path.join(userDataDir, EXTERNAL_MCP_ACCESS_FILE)
  enabled = false
  token = null
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { enabled?: unknown; token?: unknown }
    if (typeof raw?.token === 'string' && TOKEN_PATTERN.test(raw.token)) {
      token = raw.token
      enabled = raw.enabled === true
    }
  } catch {
    // 缺失或损坏 = 未开启。
  }
}

export function isExternalMcpEnabled(): boolean {
  return enabled
}

/** 仅在已开启时返回,供主进程拼配置片段。 */
export function getExternalMcpToken(): string | null {
  return enabled ? token : null
}

export function isExternalMcpToken(candidate: unknown): boolean {
  if (!enabled || !token || typeof candidate !== 'string') return false
  const given = Buffer.from(candidate)
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

async function persist(): Promise<void> {
  if (!stateFile) throw new Error('external MCP access is not initialised')
  const target = stateFile
  const payload = Buffer.from(`${JSON.stringify({ enabled, token }, null, 2)}\n`, 'utf8')
  persistChain = persistChain.catch(() => {}).then(() => writeFileAtomic(target, payload))
  await persistChain
}

export async function setExternalMcpEnabled(next: boolean): Promise<void> {
  const previous = { enabled, token }
  enabled = next
  if (next && !token) token = newToken()
  try {
    await persist()
  } catch (err) {
    // 开启失败要回滚(否则界面报错而口令已生效);关闭失败宁可保持关闭。
    if (next) ({ enabled, token } = previous)
    throw err
  }
}

export async function regenerateExternalMcpToken(): Promise<void> {
  token = newToken()
  await persist()
}
