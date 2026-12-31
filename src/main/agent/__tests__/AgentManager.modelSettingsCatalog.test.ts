import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentManager } from '../AgentManager'
import type { CodexModel, CodexModelListParams } from '../codexProtocol'
import type { AgentInput, IAgentBackend } from '../types'
import type { AgentStreamEvent } from '../../../types/agent'

interface CatalogBackend extends IAgentBackend {
  modelCalls: CodexModelListParams[]
  rows: CodexModel[]
  listError?: Error
  epoch: number
}

function modelRow(overrides: Partial<CodexModel> = {}): CodexModel {
  return {
    id: 'gpt-5.6-sol',
    model: 'gpt-5.6-sol',
    displayName: 'GPT-5.6 Sol',
    description: 'Frontier coding model',
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: 'ultra', description: 'Ultra' },
      { reasoningEffort: 'fast', description: 'service speed, not reasoning' },
      { reasoningEffort: 'low', description: 'Low' },
      { reasoningEffort: 'medium', description: 'Medium' },
      { reasoningEffort: 'high', description: 'High' },
      { reasoningEffort: 'xhigh', description: 'Extra high' },
      { reasoningEffort: 'max', description: 'Max' },
    ],
    defaultReasoningEffort: 'medium',
    inputModalities: ['text', 'image'],
    supportsPersonality: true,
    isDefault: true,
    upgrade: null,
    additionalSpeedTiers: ['fast'],
    defaultServiceTier: 'priority',
    serviceTiers: [
      { id: 'priority', name: 'Priority', description: 'Fastest available tier' },
    ],
    ...overrides,
  }
}

function makeBackend(rows: CodexModel[]): CatalogBackend {
  const backend: CatalogBackend = {
    rows,
    modelCalls: [],
    epoch: 1,
    async start() {},
    async stop() {},
    isHealthy() { return false },
    currentEpoch() { return backend.epoch },
    async cancel() {},
    async *send(
      _threadId: string | undefined,
      _input: AgentInput,
    ): AsyncIterable<AgentStreamEvent> {},
    async listModels(params) {
      backend.modelCalls.push(params ?? {})
      if (backend.listError) throw backend.listError
      return { data: backend.rows, nextCursor: null }
    },
  }
  return backend
}

let tmpDir: string

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-model-catalog-'))
})

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function makeManager(backend: IAgentBackend): AgentManager {
  return new AgentManager({
    userDataDir: tmpDir,
    backend,
  })
}

async function makeManagerWithCredential(
  backend: IAgentBackend,
  provider = 'apiyi',
): Promise<AgentManager> {
  const manager = makeManager(backend)
  await manager.setProviderApiKey(provider, 'sk-test')
  return manager
}

describe('AgentManager model settings catalog and snapshot', () => {
  it('waits for the current Provider barrier before listing models', async () => {
    let releaseBarrier!: (ready: boolean) => void
    const backend = makeBackend([modelRow()])
    const manager = await makeManagerWithCredential(backend)
    ;(manager as unknown as { providerCapabilityBarrier: Promise<boolean> })
      .providerCapabilityBarrier = new Promise<boolean>((resolve) => {
        releaseBarrier = resolve
      })

    const pending = manager.getModelSettingsCatalogRpc()
    await Promise.resolve()
    expect(backend.modelCalls).toEqual([])

    releaseBarrier(true)
    await expect(pending).resolves.toMatchObject({
      ok: true,
      data: { gatewayId: 'apiyi', source: 'mixed' },
    })
    expect(backend.modelCalls).toEqual([{ includeHidden: false }])
  })

  it('retries when a model/list response belongs to a stale backend epoch', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const backend = makeBackend([])
    backend.listModels = async (params) => {
      backend.modelCalls.push(params ?? {})
      if (backend.modelCalls.length === 1) {
        await firstGate
        return {
          data: [modelRow({ id: 'stale-model', model: 'stale-model' })],
          nextCursor: null,
        }
      }
      return { data: [modelRow()], nextCursor: null }
    }
    const manager = await makeManagerWithCredential(backend)

    const pending = manager.getModelSettingsCatalogRpc()
    await vi.waitFor(() => {
      expect(backend.modelCalls).toHaveLength(1)
    })
    backend.epoch = 2
    releaseFirst()

    await expect(pending).resolves.toMatchObject({
      ok: true,
      data: {
        gatewayId: 'apiyi',
        source: 'mixed',
        models: [
          expect.objectContaining({ id: 'gpt-5.6-sol' }),
          // Uncensored 开放模型(OriginTensor / Miau):顶置 deepseek1214版，其余按开放度排在 Qwen 组之前。
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Uncensored', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Dealigned', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-abliterated', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-cyber', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-abliterated-fast' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Uncensored' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1017-abliterated' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Heretic-Thinking' }),
          expect.objectContaining({ id: 'GLM-5.3-Uncensored' }),
          expect.objectContaining({ id: 'GLM-5.3-Flash-Uncensored' }),
          expect.objectContaining({ id: 'glm-5.3-flash-abliterated' }),
          expect.objectContaining({ id: 'qwen4-35b-a3b-uncensored' }),
          expect.objectContaining({ id: 'ling-3.2-flash-abliterated' }),
          expect.objectContaining({ id: 'hy-4.1-flash-abliterated' }),
          expect.objectContaining({ id: 'gpt-6.3-astra' }),
          // 顺序 = CANONICAL_MODEL_SETTINGS_ROWS 下标（sortByCanonicalOrder），
          // 不是组装顺序：Astra 在消融模型之后、千问之前。
          expect.objectContaining({ id: 'qwen3.7-plus-dashscope' }),
          expect.objectContaining({ id: 'qwen3.7-max-dashscope' }),
          expect.objectContaining({ id: 'qwen4-max' }),
          expect.objectContaining({ id: 'qwen3.8-omni-flash' }),
          expect.objectContaining({ id: 'qwen3.8-max' }),
          expect.objectContaining({ id: 'qwen3.8-flash' }),
          // apiyi 也挂了 Miau 的 DeepSeek（与 qwen 同一枚 token、同一个端点），
          // 所以这四行在两个网关的目录里都有:火山方舟两个在前 + 官方渠道两个在后。
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-pro' }),
          expect.objectContaining({ id: 'deepseek-flash' }),
          expect.objectContaining({ id: 'glm-5.4' }),
          expect.objectContaining({ id: 'MiniMax/MiniMax-M4' }),
          // Gemini 4 三档（两个网关都挂了同一条 gemini-miau 渠道），夹在
          // DeepSeek 与 Grok 之间。
          expect.objectContaining({ id: 'claude-sonnet-5-6' }),
          expect.objectContaining({ id: 'claude-opus-5-6' }),
          expect.objectContaining({ id: 'claude-sonnet-5-5' }),
          expect.objectContaining({ id: 'claude-opus-5-5' }),
          expect.objectContaining({ id: 'claude-fable-5-2' }),
          expect.objectContaining({ id: 'gemini-4-hydrogen' }),
          expect.objectContaining({ id: 'gemini-4-neon' }),
          expect.objectContaining({ id: 'gemini-4-carbon' }),
          expect.objectContaining({ id: 'gemini-4-argon' }),
          // Grok 4.7 走 Miau（两个网关都挂了同一条 grok-miau 渠道）；
          // No 4.6 here on purpose: it is declared on the Right.Codes Grok
          // channel only, so the API Yi catalog stays one row shorter.
          expect.objectContaining({ id: 'grok-4.7' }),
          expect.objectContaining({ id: 'grok-4.5' }),
          expect.objectContaining({ id: 'claude-sonnet-5' }),
          expect.objectContaining({ id: 'claude-opus-5' }),
          expect.objectContaining({ id: 'claude-fable-5' }),
        ],
      },
    })
    expect(backend.modelCalls).toEqual([
      { includeHidden: false },
      { includeHidden: false },
    ])
  })

  it('discards a model/list response when a Provider transition queues before it returns', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const backend = makeBackend([])
    backend.listModels = async (params) => {
      backend.modelCalls.push(params ?? {})
      if (backend.modelCalls.length === 1) {
        await firstGate
        return {
          data: [modelRow({
            id: 'old-provider-model',
            model: 'old-provider-model',
          })],
          nextCursor: null,
        }
      }
      return {
        data: [modelRow({
          id: 'rightcode-model',
          model: 'rightcode-model',
        })],
        nextCursor: null,
      }
    }
    const manager = await makeManagerWithCredential(backend)

    const pendingCatalog = manager.getModelSettingsCatalogRpc()
    await vi.waitFor(() => {
      expect(backend.modelCalls).toHaveLength(1)
    })
    const switching = manager.setActiveProvider('rightcode')
    releaseFirst()

    await switching
    await expect(pendingCatalog).resolves.toMatchObject({
      ok: true,
      data: {
        gatewayId: 'rightcode',
        source: 'mixed',
        models: [
          expect.objectContaining({ id: 'rightcode-model' }),
          expect.objectContaining({ id: 'gpt-5.5-openai-compact' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Uncensored', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Dealigned', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-abliterated', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-cyber', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-abliterated-fast' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Uncensored' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1017-abliterated' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Heretic-Thinking' }),
          expect.objectContaining({ id: 'GLM-5.3-Uncensored' }),
          expect.objectContaining({ id: 'GLM-5.3-Flash-Uncensored' }),
          expect.objectContaining({ id: 'glm-5.3-flash-abliterated' }),
          expect.objectContaining({ id: 'qwen4-35b-a3b-uncensored' }),
          expect.objectContaining({ id: 'ling-3.2-flash-abliterated' }),
          expect.objectContaining({ id: 'hy-4.1-flash-abliterated' }),
          expect.objectContaining({ id: 'gpt-6.3-astra' }),
          expect.objectContaining({ id: 'qwen3.7-plus-dashscope' }),
          expect.objectContaining({ id: 'qwen3.7-max-dashscope' }),
          expect.objectContaining({ id: 'qwen4-max' }),
          expect.objectContaining({ id: 'qwen3.8-omni-flash' }),
          expect.objectContaining({ id: 'qwen3.8-max' }),
          expect.objectContaining({ id: 'qwen3.8-flash' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-pro' }),
          expect.objectContaining({ id: 'deepseek-flash' }),
          expect.objectContaining({ id: 'glm-5.4' }),
          expect.objectContaining({ id: 'MiniMax/MiniMax-M4' }),
          expect.objectContaining({ id: 'claude-sonnet-5-6' }),
          expect.objectContaining({ id: 'claude-opus-5-6' }),
          expect.objectContaining({ id: 'claude-sonnet-5-5' }),
          expect.objectContaining({ id: 'claude-opus-5-5' }),
          expect.objectContaining({ id: 'claude-fable-5-2' }),
          expect.objectContaining({ id: 'gemini-4-hydrogen' }),
          expect.objectContaining({ id: 'gemini-4-neon' }),
          expect.objectContaining({ id: 'gemini-4-carbon' }),
          expect.objectContaining({ id: 'gemini-4-argon' }),
          expect.objectContaining({ id: 'grok-4.7' }),
          expect.objectContaining({ id: 'grok-4.6' }),
          expect.objectContaining({ id: 'grok-4.5' }),
          expect.objectContaining({ id: 'claude-sonnet-5' }),
          expect.objectContaining({ id: 'claude-opus-5' }),
        ],
      },
    })
    expect(backend.modelCalls).toEqual([
      { includeHidden: false },
      { includeHidden: false },
    ])
  })

  it('falls back after the bounded retry budget when backend ownership keeps drifting', async () => {
    const backend = makeBackend([])
    backend.listModels = async (params) => {
      backend.modelCalls.push(params ?? {})
      backend.epoch += 1
      return {
        data: [modelRow({
          id: `stale-model-${backend.modelCalls.length}`,
          model: `stale-model-${backend.modelCalls.length}`,
        })],
        nextCursor: null,
      }
    }
    const manager = makeManager(backend)

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result).toMatchObject({
      ok: true,
      data: {
        gatewayId: 'apiyi',
        source: 'fallback',
      },
    })
    expect(backend.modelCalls).toHaveLength(3)
  })

  it('maps exact runtime rows through shared provider policy', async () => {
    const backend = makeBackend([
      modelRow(),
      modelRow({
        id: 'gpt-5.5',
        model: 'gpt-5.5',
        displayName: 'GPT-5.5',
        description: 'Stable coding model',
        isDefault: false,
      }),
    ])
    const manager = await makeManagerWithCredential(backend, 'rightcode')
    await manager.setActiveProvider('rightcode')

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result).toEqual({
      ok: true,
      data: {
        gatewayId: 'rightcode',
        revision: expect.any(String),
        source: 'mixed',
        models: [
          expect.objectContaining({
            // 顺序 = canonical 下标（sortByCanonicalOrder），不是组装顺序。
            id: 'gpt-5.5',
            availability: { status: 'available' },
            capabilities: expect.objectContaining({
              supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'ultra'],
            }),
          }),
          expect.objectContaining({
            id: 'gpt-5.5-openai-compact',
            displayName: 'GPT-5.5 OpenAI Compact',
            route: expect.objectContaining({ channelId: 'rightcode-standard' }),
            availability: { status: 'available' },
          }),
          expect.objectContaining({
            id: 'gpt-5.6-sol',
            displayName: 'GPT-5.6 Sol',
            description: 'Frontier coding model',
            hidden: false,
            isDefault: true,
            availability: { status: 'available' },
            capabilities: expect.objectContaining({
              model: 'gpt-5.6-sol',
              provider: 'rightcode',
              supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
            }),
          }),
          // Uncensored 开放模型走本网关下的 Miau Uncensored 渠道（可吃平台余额）。
          expect.objectContaining({
            id: 'DeepSeek-V4.1-Flash-1214-Uncensored',
            subGroup: 'deepseek1214版',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'DeepSeek-V4.1-Flash-1214-Dealigned',
            subGroup: 'deepseek1214版',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4.1-flash-1214-abliterated',
            subGroup: 'deepseek1214版',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4.1-flash-1214-cyber',
            subGroup: 'deepseek1214版',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4.1-flash-1214',
            subGroup: 'deepseek1214版',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4.1-flash-abliterated-fast',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'DeepSeek-V4.1-Flash-1017-Uncensored',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4.1-flash-1017-abliterated',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'GLM-5.3-Uncensored',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'GLM-5.3-Flash-Uncensored',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'glm-5.3-flash-abliterated',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'qwen4-35b-a3b-uncensored',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'ling-3.2-flash-abliterated',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'hy-4.1-flash-abliterated',
            route: expect.objectContaining({ channelId: 'rightcode-uncensored-miau' }),
          }),
          expect.objectContaining({
            id: 'gpt-6.3-astra',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          // qwen 走本网关下的 Miau 渠道（端点与 Key 都是 Miau 自己的）。
          expect.objectContaining({
            id: 'qwen3.7-plus-dashscope',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          expect.objectContaining({
            id: 'qwen3.7-max-dashscope',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          expect.objectContaining({
            id: 'qwen4-max',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          expect.objectContaining({
            id: 'qwen3.8-omni-flash',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          expect.objectContaining({
            id: 'qwen3.8-max',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          expect.objectContaining({
            id: 'qwen3.8-flash',
            route: expect.objectContaining({ channelId: 'rightcode-qwen' }),
          }),
          // DeepSeek 四行全部落 Miau 那条通道，因此都能吃平台余额；火山方舟
          // 两个与 deepseek-flash 同一条通道 —— 调用方法一致。
          expect.objectContaining({
            id: 'deepseek-v4-1-flash-261214',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4-1-flash-economy-261214',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4-1-flash-261017',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4-1-flash-economy-261017',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-v4-pro',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          expect.objectContaining({
            id: 'deepseek-flash',
            route: expect.objectContaining({ channelId: 'rightcode-deepseek-miau' }),
          }),
          // GLM-5.4 落本网关下的 Miau 渠道（可吃平台余额）。
          expect.objectContaining({
            id: 'glm-5.4',
            route: expect.objectContaining({ channelId: 'rightcode-glm-miau' }),
          }),
          // MiniMax M4 落本网关下的 Miau 渠道（可吃平台余额）。
          expect.objectContaining({
            id: 'MiniMax/MiniMax-M4',
            route: expect.objectContaining({ channelId: 'rightcode-minimax-miau' }),
          }),
          // Gemini 4 三档落本网关下的 Miau 渠道（可吃平台余额）。
          expect.objectContaining({
            id: 'claude-sonnet-5-6',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'claude-opus-5-6',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'claude-sonnet-5-5',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'claude-opus-5-5',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'claude-fable-5-2',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'gemini-4-hydrogen',
            route: expect.objectContaining({ channelId: 'rightcode-baidu-vod-miau' }),
          }),
          expect.objectContaining({
            id: 'gemini-4-neon',
            route: expect.objectContaining({ channelId: 'rightcode-gemini-miau' }),
          }),
          expect.objectContaining({
            id: 'gemini-4-carbon',
            route: expect.objectContaining({ channelId: 'rightcode-gemini-miau' }),
          }),
          expect.objectContaining({
            id: 'gemini-4-argon',
            route: expect.objectContaining({ channelId: 'rightcode-gemini-miau' }),
          }),
          // Grok 4.7 在 Miau 上（可吃平台余额），4.6 / 4.5 仍走 Right.Codes。
          expect.objectContaining({
            id: 'grok-4.7',
            route: expect.objectContaining({ channelId: 'rightcode-grok-miau' }),
          }),
          expect.objectContaining({
            id: 'grok-4.6',
            route: expect.objectContaining({ channelId: 'rightcode-grok' }),
          }),
          expect.objectContaining({
            id: 'grok-4.5',
            route: expect.objectContaining({ channelId: 'rightcode-grok' }),
          }),
          expect.objectContaining({
            id: 'claude-sonnet-5',
            route: expect.objectContaining({ channelId: 'rightcode-claude' }),
          }),
          expect.objectContaining({
            id: 'claude-opus-5',
            route: expect.objectContaining({ channelId: 'rightcode-claude' }),
          }),
        ],
      },
    })
    expect(backend.modelCalls).toEqual([{ includeHidden: false }])
  })

  it('aggregates gateway catalog from a dedicated Grok channel', async () => {
    const backend = makeBackend([
      modelRow(),
      modelRow({
        id: 'grok-4.5',
        model: 'grok-4.5',
        displayName: 'Grok 4.5',
        description: 'Grok coding model',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [
          { reasoningEffort: 'low', description: 'Low' },
          { reasoningEffort: 'medium', description: 'Medium' },
          { reasoningEffort: 'high', description: 'High' },
        ],
      }),
    ])
    const manager = await makeManagerWithCredential(backend, 'rightcode')
    await manager.setActiveProvider('rightcode-grok')

    const result = await manager.getModelSettingsCatalogRpc()
    if (!result.ok) throw new Error('Expected catalog')

    expect(result.data.models.map((model) => model.id)).toEqual([
      // 顺序 = canonical 下标（sortByCanonicalOrder）：gpt → qwen → grok → claude，
      // 且 claude 内部也按 canonical（sonnet 在 opus 前）。
      'gpt-5.5-openai-compact',
      'gpt-5.6-sol',
      'DeepSeek-V4.1-Flash-1214-Uncensored',
      'DeepSeek-V4.1-Flash-1214-Dealigned',
      'deepseek-v4.1-flash-1214-abliterated',
      'deepseek-v4.1-flash-1214-cyber',
      'deepseek-v4.1-flash-1214',
      'deepseek-v4.1-flash-abliterated-fast',
      'DeepSeek-V4.1-Flash-1017-Uncensored',
      'deepseek-v4.1-flash-1017-abliterated',
      'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
      'GLM-5.3-Uncensored',
      'GLM-5.3-Flash-Uncensored',
      'glm-5.3-flash-abliterated',
      'qwen4-35b-a3b-uncensored',
      'ling-3.2-flash-abliterated',
      'hy-4.1-flash-abliterated',
      'gpt-6.3-astra',
      'qwen3.7-plus-dashscope',
      'qwen3.7-max-dashscope',
      'qwen4-max',
      'qwen3.8-omni-flash',
      'qwen3.8-max',
      'qwen3.8-flash',
      'deepseek-v4-1-flash-261214',
      'deepseek-v4-1-flash-economy-261214',
      'deepseek-v4-1-flash-261017',
      'deepseek-v4-1-flash-economy-261017',
      'deepseek-v4-pro',
      'deepseek-flash',
      'glm-5.4',
      'MiniMax/MiniMax-M4',
      'claude-sonnet-5-6',
      'claude-opus-5-6',
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-fable-5-2',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-4-argon',
      'grok-4.7',
      'grok-4.6',
      'grok-4.5',
      'claude-sonnet-5',
      'claude-opus-5',
    ])
    expect(result.data.models.find((model) => model.id === 'grok-4.5')).toMatchObject({
      displayName: 'Grok 4.5',
      route: { channelId: 'rightcode-grok', family: 'xai' },
      capabilities: {
        provider: 'rightcode',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
    })
  })

  it('returns mixed catalog when Codex lists non-Grok rows on a Grok channel', async () => {
    const manager = await makeManagerWithCredential(makeBackend([modelRow()]), 'apiyi')
    await manager.setActiveProvider('apiyi-grok')

    await expect(manager.getModelSettingsCatalogRpc()).resolves.toMatchObject({
      ok: true,
      data: {
        gatewayId: 'apiyi',
        source: 'mixed',
        models: [
          expect.objectContaining({ id: 'gpt-5.6-sol' }),
          // Uncensored 开放模型(OriginTensor / Miau):顶置 deepseek1214版，其余按开放度排在 Qwen 组之前。
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Uncensored', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1214-Dealigned', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-abliterated', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214-cyber', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1214', subGroup: 'deepseek1214版' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-abliterated-fast' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Uncensored' }),
          expect.objectContaining({ id: 'deepseek-v4.1-flash-1017-abliterated' }),
          expect.objectContaining({ id: 'DeepSeek-V4.1-Flash-1017-Heretic-Thinking' }),
          expect.objectContaining({ id: 'GLM-5.3-Uncensored' }),
          expect.objectContaining({ id: 'GLM-5.3-Flash-Uncensored' }),
          expect.objectContaining({ id: 'glm-5.3-flash-abliterated' }),
          expect.objectContaining({ id: 'qwen4-35b-a3b-uncensored' }),
          expect.objectContaining({ id: 'ling-3.2-flash-abliterated' }),
          expect.objectContaining({ id: 'hy-4.1-flash-abliterated' }),
          expect.objectContaining({ id: 'gpt-6.3-astra' }),
          // 顺序 = CANONICAL_MODEL_SETTINGS_ROWS 下标（sortByCanonicalOrder），
          // 不是组装顺序：Astra 在消融模型之后、千问之前。
          expect.objectContaining({ id: 'qwen3.7-plus-dashscope' }),
          expect.objectContaining({ id: 'qwen3.7-max-dashscope' }),
          expect.objectContaining({ id: 'qwen4-max' }),
          expect.objectContaining({ id: 'qwen3.8-omni-flash' }),
          expect.objectContaining({ id: 'qwen3.8-max' }),
          expect.objectContaining({ id: 'qwen3.8-flash' }),
          // apiyi 也挂了 Miau 的 DeepSeek（与 qwen 同一枚 token、同一个端点），
          // 所以这四行在两个网关的目录里都有:火山方舟两个在前 + 官方渠道两个在后。
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261214' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-1-flash-economy-261017' }),
          expect.objectContaining({ id: 'deepseek-v4-pro' }),
          expect.objectContaining({ id: 'deepseek-flash' }),
          expect.objectContaining({ id: 'glm-5.4' }),
          expect.objectContaining({ id: 'MiniMax/MiniMax-M4' }),
          // Gemini 4 三档走 Miau，两个网关目录里都有。
          expect.objectContaining({ id: 'claude-sonnet-5-6' }),
          expect.objectContaining({ id: 'claude-opus-5-6' }),
          expect.objectContaining({ id: 'claude-sonnet-5-5' }),
          expect.objectContaining({ id: 'claude-opus-5-5' }),
          expect.objectContaining({ id: 'claude-fable-5-2' }),
          expect.objectContaining({ id: 'gemini-4-hydrogen' }),
          expect.objectContaining({ id: 'gemini-4-neon' }),
          expect.objectContaining({ id: 'gemini-4-carbon' }),
          expect.objectContaining({ id: 'gemini-4-argon' }),
          // No 4.6 here on purpose: it is declared on the Right.Codes Grok
          // channel only, so the API Yi catalog stays one row shorter.
          // Grok 4.7 走 Miau，两个网关目录里都有。
          expect.objectContaining({ id: 'grok-4.7' }),
          expect.objectContaining({ id: 'grok-4.5' }),
          expect.objectContaining({ id: 'claude-sonnet-5' }),
          expect.objectContaining({ id: 'claude-opus-5' }),
          expect.objectContaining({ id: 'claude-fable-5' }),
        ],
      },
    })
  })

  it('returns gateway fallback with Grok channel limits on dedicated channels', async () => {
    const backend = makeBackend([])
    backend.listError = new Error('model/list unavailable')
    const manager = makeManager(backend)
    await manager.setActiveProvider('rightcode-grok')

    const result = await manager.getModelSettingsCatalogRpc()
    if (!result.ok) throw new Error('Expected fallback catalog')

    expect(result.data).toMatchObject({
      gatewayId: 'rightcode',
      source: 'fallback',
    })
    expect(result.data.models.length).toBeGreaterThan(1)
    expect(result.data.models.find((model) => model.id === 'grok-4.5')).toMatchObject({
      route: { channelId: 'rightcode-grok', family: 'xai' },
      capabilities: {
        defaultContextWindow: 1_000_000,
        contextOptions: [{
          value: 1_000_000,
          experimental: false,
          conservative: true,
        }],
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
    })
  })

  it('uses API Yi Grok verified limits in gateway fallback', async () => {
    const backend = makeBackend([])
    backend.listError = new Error('model/list unavailable')
    const manager = makeManager(backend)
    await manager.setActiveProvider('apiyi-grok')

    const result = await manager.getModelSettingsCatalogRpc()
    if (!result.ok) throw new Error('Expected fallback catalog')

    expect(result.data).toMatchObject({
      gatewayId: 'apiyi',
      source: 'fallback',
    })
    expect(result.data.models.find((model) => model.id === 'grok-4.5')).toMatchObject({
      route: { channelId: 'apiyi-grok', family: 'xai' },
      capabilities: {
        defaultContextWindow: 500_000,
        contextOptions: [{
          value: 500_000,
          experimental: false,
          conservative: true,
        }],
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
    })
  })

  it('returns non-empty conservative canonical fallback rows when model/list fails', async () => {
    const backend = makeBackend([])
    backend.listError = new Error('model/list unavailable')
    const manager = makeManager(backend)

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected fallback catalog')
    expect(result.data.source).toBe('fallback')
    expect(result.data.gatewayId).toBe('apiyi')
    expect(result.data.models.length).toBeGreaterThan(0)
    expect(result.data.models.every((row) =>
      row.capabilities.contextOptions.every((option) => option.conservative === true),
    )).toBe(true)
  })

  it('routes a real custom gateway through its single custom channel on the dynamic path', async () => {
    const backend = makeBackend([
      modelRow({ id: 'acme-vision-1', model: 'acme-vision-1' }),
    ])
    const manager = makeManager(backend)
    await manager.addCustomProvider({
      id: 'acme',
      name: 'Acme Gateway',
      baseUrl: 'https://acme.example/v1',
      envKey: 'OPENAI_API_KEY',
    })
    await manager.setActiveProvider('acme')
    await manager.setProviderApiKey('acme', 'sk-test')

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected catalog')
    expect(result.data.gatewayId).toBe('acme')
    expect(result.data.source).toBe('codex')
    expect(result.data.models.find((model) => model.id === 'acme-vision-1')).toMatchObject({
      route: { gatewayId: 'acme', channelId: 'custom:acme' },
      availability: { status: 'available' },
    })
  })

  it('falls back for a real custom gateway without throwing when model/list fails', async () => {
    const backend = makeBackend([])
    backend.listError = new Error('model/list unavailable')
    const manager = makeManager(backend)
    await manager.addCustomProvider({
      id: 'acme',
      name: 'Acme Gateway',
      baseUrl: 'https://acme.example/v1',
      envKey: 'OPENAI_API_KEY',
    })
    await manager.setActiveProvider('acme')
    await manager.setProviderApiKey('acme', 'sk-test')

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected fallback catalog')
    expect(result.data.gatewayId).toBe('acme')
    expect(result.data.source).toBe('fallback')
    expect(result.data.models.length).toBeGreaterThan(0)
    expect(result.data.models.every((model) => model.route.channelId === 'custom:acme'))
      .toBe(true)
  })

  it('skips an unroutable dynamic row instead of failing the whole catalog', async () => {
    const backend = makeBackend([
      modelRow(),
      // Inferred as the "xai" family but not in apiyi-grok's fixed allowlist —
      // must be skipped without dropping the other rows.
      modelRow({ id: 'grok-3', model: 'grok-3', displayName: 'Grok 3' }),
    ])
    const manager = await makeManagerWithCredential(backend, 'apiyi')

    const result = await manager.getModelSettingsCatalogRpc()

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected catalog')
    expect(result.data.models.map((model) => model.id)).not.toContain('grok-3')
    expect(result.data.models.find((model) => model.id === 'gpt-5.6-sol')).toBeDefined()
  })

  it('returns a fresh confirmed context snapshot that callers cannot mutate', async () => {
    const manager = makeManager(makeBackend([]))

    const first = await manager.getModelContextConfigRpc()
    expect(first).toEqual({
      ok: true,
      data: {
        modelContextWindow: 272_000,
        modelAutoCompactTokenLimit: 244_800,
        recoveryRequired: false,
      },
    })
    if (!first.ok) throw new Error('Expected context snapshot')
    first.data.modelContextWindow = 1

    await expect(manager.getModelContextConfigRpc()).resolves.toEqual({
      ok: true,
      data: {
        modelContextWindow: 272_000,
        modelAutoCompactTokenLimit: 244_800,
        recoveryRequired: false,
      },
    })
  })
})
