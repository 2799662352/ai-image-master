import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 「自定义网关」在 AgentManager 这一层的行为:
 *
 *  - 状态(开关 / 地址)真变了才重启 Codex —— Miau 通道地址是拉起进程时烘进去的;幂等重推、
 *    非法状态都不能重启(渲染端启动 / 保存时会反复推,不能造成重启风暴);
 *  - 自定义网关生效期间,Miau 那个槽位的 Key 一变也要重启,否则对话继续拿旧 Key 打新地址;
 *    没生效时 Key 变化不重启(沿用原行为:下次拉起时才读);
 *  - 生效期间平台余额(登录后 arm 的池)不算「配好了」:钱包只有自填 Key 一种。
 */

let poolToken: string | null = null
const poolTokenListeners = new Set<() => void>()

function emitPoolTokenChangedForTest(): void {
  for (const listener of [...poolTokenListeners]) {
    listener()
  }
}

vi.mock('../../services/auth/gatewayToken', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/auth/gatewayToken')>()
  return {
    ...actual,
    getActivePoolToken: () => poolToken,
    onActivePoolTokenChanged: (listener: () => void) => {
      poolTokenListeners.add(listener)
      return () => {
        poolTokenListeners.delete(listener)
      }
    },
  }
})

import { AgentManager } from '../AgentManager'
import type { IAgentBackend } from '../types'
import type { AgentStreamEvent } from '../../../types/agent'
import {
  __resetCustomGatewayForTests,
  applyCustomGatewayState,
  getCustomGatewayState,
} from '../../services/customGateway'

let tmpDir: string
let restarts: number

function makeBackend(overrides: Partial<IAgentBackend> = {}): IAgentBackend {
  return {
    async start() {},
    async stop() {},
    isHealthy: () => true,
    async cancel() {},
    async *send() {},
    async restartCodex() {
      restarts += 1
    },
    ...overrides,
  } as unknown as IAgentBackend
}

async function makeManager(
  opts?: {
    backend?: IAgentBackend
    eventSink?: (event: AgentStreamEvent) => void
  },
): Promise<AgentManager> {
  const mgr = new AgentManager({
    userDataDir: tmpDir,
    backend: opts?.backend ?? makeBackend(),
    eventSink: opts?.eventSink,
  })
  await settle(mgr)
  restarts = 0
  return mgr
}

/** 等重启链排空(`queueBackendRestart` 是 fire-and-forget,链本身可等)。 */
async function settle(mgr: AgentManager): Promise<void> {
  await (mgr as unknown as { restartChain: Promise<void> }).restartChain
  await new Promise((r) => setTimeout(r, 0))
  await (mgr as unknown as { restartChain: Promise<void> }).restartChain
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-custom-gw-'))
  __resetCustomGatewayForTests()
  poolToken = null
  poolTokenListeners.clear()
  restarts = 0
})

afterEach(async () => {
  __resetCustomGatewayForTests()
  poolTokenListeners.clear()
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('AgentManager.setCustomGateway', () => {
  it('开启:返回 ok + changed,并重启 Codex 一次', async () => {
    const mgr = await makeManager()

    const r = mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    await settle(mgr)

    expect(r).toMatchObject({ ok: true, changed: true })
    expect(getCustomGatewayState()).toEqual({ active: true, url: 'https://gw.example.com' })
    expect(restarts).toBe(1)
  })

  it('同样的状态再推一次(渲染端启动 / 保存时的幂等重推):不重启', async () => {
    const mgr = await makeManager()
    mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    await settle(mgr)
    restarts = 0

    const r = mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    await settle(mgr)

    expect(r).toMatchObject({ ok: true, changed: false })
    expect(restarts).toBe(0)
  })

  it('一开始就是关的,再推「关」:不重启(渲染端每次启动都会推一次 off)', async () => {
    const mgr = await makeManager()

    const r = mgr.setCustomGateway({ active: false, url: '' })
    await settle(mgr)

    expect(r).toMatchObject({ ok: true, changed: false })
    expect(restarts).toBe(0)
  })

  it('改地址:重启;关闭:再重启', async () => {
    const mgr = await makeManager()
    mgr.setCustomGateway({ active: true, url: 'https://a.example.com' })
    await settle(mgr)
    restarts = 0

    mgr.setCustomGateway({ active: true, url: 'https://b.example.com' })
    await settle(mgr)
    expect(restarts).toBe(1)

    mgr.setCustomGateway({ active: false, url: '' })
    await settle(mgr)
    expect(restarts).toBe(2)
  })

  it('非法状态:整体拒绝、不改状态、不重启', async () => {
    const mgr = await makeManager()
    mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    await settle(mgr)
    restarts = 0

    const r = mgr.setCustomGateway({ active: true, url: 'ftp://nope' })
    await settle(mgr)

    expect(r.ok).toBe(false)
    expect(getCustomGatewayState()).toEqual({ active: true, url: 'https://gw.example.com' })
    expect(restarts).toBe(0)
  })
})

describe('AgentManager —— Miau 槽位 Key 变化与重启', () => {
  it('自定义网关生效:Key 变了 → 重启(对话要拿新 Key 打这个地址)', async () => {
    const mgr = await makeManager()
    applyCustomGatewayState({ active: true, url: 'https://gw.example.com' })

    await mgr.setProviderApiKey('qwen', 'key-1')
    await settle(mgr)

    expect(restarts).toBe(1)
  })

  it('自定义网关生效:同一把 Key 重复推送 → 不重启', async () => {
    const mgr = await makeManager()
    applyCustomGatewayState({ active: true, url: 'https://gw.example.com' })
    await mgr.setProviderApiKey('qwen', 'key-1')
    await settle(mgr)
    restarts = 0

    await mgr.setProviderApiKey('qwen', 'key-1')
    await settle(mgr)

    expect(restarts).toBe(0)
  })

  it('没生效:Key 变化不重启(保持原行为,下次拉起时才读)', async () => {
    const mgr = await makeManager()

    await mgr.setProviderApiKey('qwen', 'key-1')
    await settle(mgr)

    expect(restarts).toBe(0)
  })

  it('生效时别的槽位的 Key 变化不因此重启', async () => {
    const mgr = await makeManager()
    applyCustomGatewayState({ active: true, url: 'https://gw.example.com' })

    await mgr.setProviderApiKey('rightcode', 'key-x')
    await settle(mgr)

    expect(restarts).toBe(0)
  })
})

describe('AgentManager —— 自定义网关下平台余额不算凭据', () => {
  function hasCredential(mgr: AgentManager, id: string): boolean {
    return (mgr as unknown as { hasCredentialFor(id: string): boolean }).hasCredentialFor(id)
  }
  function gapFor(mgr: AgentManager, gateway: string, model: string): string | null {
    return (
      mgr as unknown as { credentialGapForTurn(g: string, m: string): string | null }
    ).credentialGapForTurn(gateway, model)
  }

  it('对照:没生效、登录了(池已 arm)→ Miau 槽位算配好了,发消息不被拦', async () => {
    const mgr = await makeManager()
    poolToken = 'shadow-token'

    expect(hasCredential(mgr, 'qwen')).toBe(true)
    expect(gapFor(mgr, 'apiyi', 'qwen4-max')).toBeNull()
  })

  it('生效、只有平台池没有自填 Key → 不算配好,发消息被拦并提示填 Key', async () => {
    const mgr = await makeManager()
    poolToken = 'shadow-token'
    applyCustomGatewayState({ active: true, url: 'https://gw.example.com' })

    expect(hasCredential(mgr, 'qwen')).toBe(false)
    expect(gapFor(mgr, 'apiyi', 'qwen4-max')).toMatch(/Miau API Key/)
  })

  it('生效、填了自己的 Key → 配好,不被拦', async () => {
    const mgr = await makeManager()
    poolToken = 'shadow-token'
    applyCustomGatewayState({ active: true, url: 'https://gw.example.com' })
    await mgr.setProviderApiKey('qwen', 'key-mine')

    expect(hasCredential(mgr, 'qwen')).toBe(true)
    expect(gapFor(mgr, 'apiyi', 'qwen4-max')).toBeNull()
  })

  it('setProviderApiKey("qwen") 与 setCustomGateway 变动后立即刷新主进程内存里的 currentModelCatalog 可用性与 revision', async () => {
    type CatalogSnap = {
      revision: string
      models: Array<{ id: string; availability: { status: string } }>
    }
    const readCatalog = (mgr: AgentManager): CatalogSnap =>
      (mgr as unknown as { currentModelCatalog: CatalogSnap }).currentModelCatalog

    // 先在平台余额有效的前提下初始化管理器，确认初始内存目录里两者均为 available
    poolToken = 'shadow-token'
    const mgr = await makeManager()
    const initial = readCatalog(mgr)
    expect(
      initial.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('available')
    expect(
      initial.models.find((m) => m.id === 'qwen4-max')?.availability.status,
    ).toBe('available')

    // 切入自定义网关（只有平台池、无自填 qwen Key）→ 内存目录立刻把 Uncensored/Qwen 标为 needs-key 且 revision 变化
    const revBeforeCustom = initial.revision
    const gwOn = mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    expect(gwOn).toMatchObject({ ok: true, changed: true })
    const afterCustomOn = readCatalog(mgr)
    expect(afterCustomOn.revision).not.toBe(revBeforeCustom)
    expect(
      afterCustomOn.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('needs-key')
    expect(
      afterCustomOn.models.find((m) => m.id === 'qwen4-max')?.availability.status,
    ).toBe('needs-key')

    // 填入 qwen Key → 内存目录立刻恢复为 available 且 revision 再次更新
    await mgr.setProviderApiKey('qwen', 'key-mine')
    const afterKeyAdded = readCatalog(mgr)
    expect(afterKeyAdded.revision).not.toBe(afterCustomOn.revision)
    expect(
      afterKeyAdded.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('available')
    expect(
      afterKeyAdded.models.find((m) => m.id === 'qwen4-max')?.availability.status,
    ).toBe('available')

    // 清空 qwen Key → 再次回到 needs-key
    await mgr.setProviderApiKey('qwen', '')
    const afterKeyCleared = readCatalog(mgr)
    expect(afterKeyCleared.revision).not.toBe(afterKeyAdded.revision)
    expect(
      afterKeyCleared.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('needs-key')

    // 关闭自定义网关（平台池恢复有效）→ 立刻恢复为 available
    const gwOff = mgr.setCustomGateway({ active: false, url: '' })
    expect(gwOff).toMatchObject({ ok: true, changed: true })
    const afterCustomOff = readCatalog(mgr)
    expect(afterCustomOff.revision).not.toBe(afterKeyCleared.revision)
    expect(
      afterCustomOff.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('available')
  })

  it('凭据 / 自定义网关 / 平台登录态变化时会广播 model_catalog_updated，且保留已拉到的 live Codex mixed 能力不降级，stop 后退订', async () => {
    const pushedEvents: Array<Extract<AgentStreamEvent, { type: 'model_catalog_updated' }>> = []
    poolToken = 'shadow-token'
    const backend = makeBackend({
      listModels: vi.fn(async () => ({
        data: [
          {
            id: 'gpt-5.5',
            model: 'gpt-5.5',
            displayName: 'GPT-5.5 Live',
            description: 'Live model',
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low', description: 'low' },
              { reasoningEffort: 'high', description: 'high' },
            ],
          },
        ],
      })),
    })

    const mgr = await makeManager({
      backend,
      eventSink: (event) => {
        if (event.type === 'model_catalog_updated') pushedEvents.push(event)
      },
    })

    // 1. 拉取一次 live Codex 目录，确认进入 source='mixed' 且拿到 live 推理档位
    const liveRes = await mgr.getModelSettingsCatalogRpc()
    expect(liveRes.ok).toBe(true)
    if (!liveRes.ok) return
    expect(liveRes.data.source).toBe('mixed')
    expect(pushedEvents).toHaveLength(1)
    expect(pushedEvents[0]?.catalog.revision).toBe(liveRes.data.revision)

    // 2. 开启自定义网关：广播最新目录，Uncensored 变为 needs-key，且保持 source='mixed' 与 live 能力不降回 fallback
    pushedEvents.length = 0
    mgr.setCustomGateway({ active: true, url: 'https://gw.example.com' })
    expect(pushedEvents).toHaveLength(1)
    expect(pushedEvents[0]?.catalog.source).toBe('mixed')
    expect(
      pushedEvents[0]?.catalog.models.find((m) => m.id === 'gpt-5.5')?.displayName,
    ).toBe('GPT-5.5 Live')
    expect(
      pushedEvents[0]?.catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('needs-key')

    // 3. 填入 qwen Key：广播恢复 available，依然是 source='mixed'
    pushedEvents.length = 0
    await mgr.setProviderApiKey('qwen', 'key-mine')
    expect(pushedEvents).toHaveLength(1)
    expect(pushedEvents[0]?.catalog.source).toBe('mixed')
    expect(
      pushedEvents[0]?.catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('available')

    // 4. 关闭自定义网关 + 清空自填 Key，再模拟平台登出（poolToken -> null）→ 订阅自动刷新并广播 needs-key
    await mgr.setProviderApiKey('qwen', '')
    mgr.setCustomGateway({ active: false, url: '' })
    pushedEvents.length = 0
    poolToken = null
    emitPoolTokenChangedForTest()
    expect(pushedEvents).toHaveLength(1)
    expect(pushedEvents[0]?.catalog.source).toBe('mixed')
    expect(
      pushedEvents[0]?.catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-abliterated-fast')?.availability.status,
    ).toBe('needs-key')

    // 5. stop() 退订平台凭据监听，后续池变化不再触发广播
    await mgr.stop()
    pushedEvents.length = 0
    poolToken = 'shadow-token-after-stop'
    emitPoolTokenChangedForTest()
    expect(pushedEvents).toHaveLength(0)
  })
})
