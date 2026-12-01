// apihk 渠道(`dreamina-seedance-*`)的传输层:分派、组包、公网链接闸、凭据。
//
// 这条渠道和 Roneyun-cn 的 `cn-seedance-*` 一样走 Miau 网关,但**路由和请求体都不同**:
// 提交 / 轮询打的是网关 doubao 任务插件的方舟原生路由,请求体是方舟扁平形状(没有 `metadata` 信封、
// 没有顶层 `prompt`)。分错的症状是形状完全不对、上游 400,错误里不会提到「路由错了」,
// 所以分派与组包都在这里钉住。

import { describe, expect, it, vi } from 'vitest'
import {
  createSeedanceApihkTransport,
  createSeedanceGatewayTransport,
  transportFor,
  type VideoSubmitContext,
  type VideoTransportRegistry,
} from '../videoTransport'
import type { SeedanceContentItem } from '../seedance/types'
import type { ResolvedGatewayToken } from '../seedanceGateway/credentials'

const IMG = 'https://cos.example/a.png'

const APIHK_ALIASES = [
  'dreamina-seedance-2-0',
  'dreamina-seedance-2-0-fast',
  'dreamina-seedance-2-0-mini',
  'dreamina-seedance-2-5',
  'dreamina-seedance-2-5-flash',
] as const

function ctx(over: Partial<VideoSubmitContext> = {}): VideoSubmitContext {
  const content: SeedanceContentItem[] = [
    { type: 'text', text: '一只橘猫' },
    { type: 'image_url', role: 'first_frame', image_url: { url: IMG } },
  ]
  return {
    input: { prompt: '一只橘猫（归一化之前）' },
    content,
    model: 'dreamina-seedance-2-5',
    resolution: '720p',
    ratio: '16:9',
    duration: 5,
    ...over,
  }
}

function fakeClient() {
  return {
    createTask: vi.fn(async () => ({ id: 'cgt-1' })),
    queryTask: vi.fn(async () => ({ id: 'cgt-1', status: 'running' as const })),
  }
}

const platformToken = (): ResolvedGatewayToken => ({ billing: 'platform', token: 'shadow-1' })
const ownKeyToken = (): ResolvedGatewayToken => ({ billing: 'own-key', token: 'miau-key-1' })

function registry(): Required<Pick<VideoTransportRegistry, 'seedanceGateway' | 'seedanceOwnKey' | 'apihkGateway' | 'apihkOwnKey'>> {
  return {
    seedanceGateway: createSeedanceGatewayTransport(fakeClient(), platformToken),
    seedanceOwnKey: createSeedanceGatewayTransport(fakeClient(), ownKeyToken),
    apihkGateway: createSeedanceApihkTransport(fakeClient(), platformToken),
    apihkOwnKey: createSeedanceApihkTransport(fakeClient(), ownKeyToken),
  }
}

describe('分派:apihk 两条钱包,与 Seedance 本家 / Roneyun-cn 互不混淆', () => {
  it('平台余额下五个 dreamina 别名都走 apihk 平台通道', () => {
    const r = registry()
    for (const alias of APIHK_ALIASES) {
      expect(transportFor(r, alias, { billing: 'platform' }), alias).toBe(r.apihkGateway)
    }
  })

  it('自填 Key(缺省)下五个 dreamina 别名都走 apihk 自填 Key 通道', () => {
    const r = registry()
    for (const alias of APIHK_ALIASES) {
      expect(transportFor(r, alias), alias).toBe(r.apihkOwnKey)
      expect(transportFor(r, alias, { billing: 'own-key' }), alias).toBe(r.apihkOwnKey)
    }
  })

  // ⚠️ 靶心:把 `'apihk'` 那条别名映射改回 `'seedance'`,dreamina 会带着 `metadata` 信封打到 `/v1/video/generations`。
  it('同一个注册表里,火山本家与 Roneyun-cn 仍走 Seedance 通道,没被 apihk 抢走', () => {
    const r = registry()
    for (const alias of ['2.0', '2.0-fast', '2.0-mini', '2.5', '2.5-flash', 'cn-seedance-2.0', 'cn-seedance-2.5'] as const) {
      expect(transportFor(r, alias, { billing: 'platform' }), alias).toBe(r.seedanceGateway)
      expect(transportFor(r, alias, { billing: 'own-key' }), alias).toBe(r.seedanceOwnKey)
    }
  })

  // 回落意味着扣的是另一个钱包 —— 与 `seedanceGateway/credentials.ts` 立的「绝不跨模式回落」同一条规矩。
  it('apihk 平台通道没注册时抛错 —— 平台余额绝不悄悄改走自填 Key,也不落到 Seedance 本家通道', () => {
    const { apihkOwnKey, seedanceGateway, seedanceOwnKey } = registry()
    expect(() => transportFor({ apihkOwnKey, seedanceGateway, seedanceOwnKey }, 'dreamina-seedance-2-0', { billing: 'platform' })).toThrow(
      /apihk 平台余额/,
    )
  })

  it('apihk 自填 Key 通道没注册时抛错 —— 自填 Key 绝不悄悄改扣平台余额', () => {
    const { apihkGateway, seedanceGateway, seedanceOwnKey } = registry()
    expect(() => transportFor({ apihkGateway, seedanceGateway, seedanceOwnKey }, 'dreamina-seedance-2-5')).toThrow(/apihk 自填 Key/)
    expect(() => transportFor({ apihkGateway, seedanceGateway, seedanceOwnKey }, 'dreamina-seedance-2-5', { billing: 'own-key' })).toThrow(
      /apihk 自填 Key/,
    )
  })
})

describe('createSeedanceApihkTransport 组包', () => {
  it('提交的是方舟扁平体:没有 metadata 信封、没有顶层 prompt,模型 id 与别名同名', async () => {
    const client = fakeClient()
    await createSeedanceApihkTransport(client, platformToken).createTask(ctx())

    const [body, key] = client.createTask.mock.calls[0] as unknown as [Record<string, unknown>, string]
    expect(key).toBe('shadow-1')
    expect(body).toEqual({
      model: 'dreamina-seedance-2-5',
      content: ctx().content,
      duration: 5,
      ratio: '16:9',
      resolution: '720p',
      generate_audio: true,
    })
    expect(body).not.toHaveProperty('metadata')
    expect(body).not.toHaveProperty('prompt')
  })

  it('五个别名各自把自己的名字原样发给上游(用户:模型名字和 api 官网保持不变)', async () => {
    for (const alias of APIHK_ALIASES) {
      const client = fakeClient()
      await createSeedanceApihkTransport(client, ownKeyToken).createTask(ctx({ model: alias }))
      const [body] = client.createTask.mock.calls[0] as unknown as [{ model: string }]
      expect(body.model, alias).toBe(alias)
    }
  })

  it('content 直通:同一个数组、不重排、不改写(role 在顶层 / 顺序即编号)', async () => {
    const client = fakeClient()
    const c = ctx({
      content: [
        { type: 'text', text: '@图片1 走进 @图片2' },
        { type: 'image_url', role: 'reference_image', image_url: { url: IMG } },
        { type: 'image_url', role: 'reference_image', image_url: { url: 'https://cos.example/b.png' } },
      ],
    })
    await createSeedanceApihkTransport(client, ownKeyToken).createTask(c)
    const [body] = client.createTask.mock.calls[0] as unknown as [{ content: SeedanceContentItem[] }]
    expect(body.content).toBe(c.content)
  })

  it('generateAudio:false、duration:-1(智能时长)、seed 0 都原样带上(判据是「有没有给」,不是「真不真」)', async () => {
    const client = fakeClient()
    await createSeedanceApihkTransport(client, ownKeyToken).createTask(
      ctx({ duration: -1, input: { prompt: 'x', generateAudio: false, seed: 0 } }),
    )
    const [body] = client.createTask.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(body).toMatchObject({ duration: -1, generate_audio: false, seed: 0 })
  })

  it('seed 取整;没给就一个字都不出现', async () => {
    const withSeed = fakeClient()
    await createSeedanceApihkTransport(withSeed, ownKeyToken).createTask(ctx({ input: { prompt: 'x', seed: 41.6 } }))
    expect((withSeed.createTask.mock.calls[0] as unknown as [Record<string, unknown>])[0].seed).toBe(42)

    const without = fakeClient()
    await createSeedanceApihkTransport(without, ownKeyToken).createTask(ctx())
    expect(without.createTask.mock.calls[0]?.[0]).not.toHaveProperty('seed')
  })

  // 能力表里这几项对 apihk 都是关的(`draft: false` / `webSearch: false`),提交前的校验会先拦下;
  // 即便漏进来,这一层也一个字都不往外发 —— 发出去就是 400 或者按错的口径计费。
  it('样片 / 联网 / 成片字段即便进了 input 也不发:不出现 draft、tools、taskMode、draft_task', async () => {
    const client = fakeClient()
    await createSeedanceApihkTransport(client, platformToken).createTask(
      ctx({
        taskMode: 'extend',
        input: { prompt: 'x', draft: true, webSearch: true, taskMode: 'extend', fromDraftTaskId: 'task_abc' },
      }),
    )
    const [body] = client.createTask.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(body).not.toHaveProperty('draft')
    expect(body).not.toHaveProperty('tools')
    expect(body).not.toHaveProperty('taskMode')
    expect(body).not.toHaveProperty('task_mode')
    expect(JSON.stringify(body)).not.toContain('draft_task')
    // 分辨率也不被样片改成 480p
    expect(body.resolution).toBe('720p')
  })

  it('content 里一条 text 都没有时,把 input.prompt 作为 text 放进最前面', async () => {
    const client = fakeClient()
    await createSeedanceApihkTransport(client, ownKeyToken).createTask(
      ctx({ content: [{ type: 'image_url', role: 'first_frame', image_url: { url: IMG } }], input: { prompt: '兜底提示词' } }),
    )
    const [body] = client.createTask.mock.calls[0] as unknown as [{ content: SeedanceContentItem[] }]
    expect(body.content[0]).toEqual({ type: 'text', text: '兜底提示词' })
    expect(body.content).toHaveLength(2)
  })
})

describe('公网链接闸:asset:// / data: 不许漏到上游', () => {
  it('素材里有 asset:// → 提交被拒,且一次上游请求都没发', async () => {
    const client = fakeClient()
    const transport = createSeedanceApihkTransport(client, platformToken)
    await expect(
      transport.createTask(
        ctx({
          content: [
            { type: 'text', text: 'x' },
            { type: 'image_url', role: 'reference_image', image_url: { url: 'asset://abc123' } },
          ],
        }),
      ),
    ).rejects.toThrow(/公网链接/)
    expect(client.createTask).not.toHaveBeenCalled()
  })

  it('素材里有 data: 内嵌图 → 同样被拒,错误里不带整串 data', async () => {
    const client = fakeClient()
    const transport = createSeedanceApihkTransport(client, ownKeyToken)
    const big = `data:image/png;base64,${'A'.repeat(5000)}`
    const err = await transport
      .createTask(ctx({ content: [{ type: 'image_url', role: 'first_frame', image_url: { url: big } }] }))
      .catch((e: unknown) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/公网链接/)
    expect((err as Error).message.length).toBeLessThan(400)
    expect(client.createTask).not.toHaveBeenCalled()
  })

  it('拒绝是 rejected promise,不是同步抛(与「提交失败」同一个出口)', () => {
    const transport = createSeedanceApihkTransport(fakeClient(), platformToken)
    let thrown: unknown
    let result: Promise<unknown> | undefined
    try {
      result = transport.createTask(
        ctx({ content: [{ type: 'image_url', role: 'first_frame', image_url: { url: 'asset://x' } }] }),
      )
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeUndefined()
    expect(result).toBeInstanceOf(Promise)
    return expect(result).rejects.toThrow()
  })
})

describe('凭据与轮询', () => {
  it('requireApiKey:空密钥抛,平台与自填 Key 各报各的那一句', () => {
    const empty = (billing: 'platform' | 'own-key') => () => ({ billing, token: '  ' }) as ResolvedGatewayToken
    const platformErr = (() => {
      try {
        createSeedanceApihkTransport(fakeClient(), empty('platform')).requireApiKey()
      } catch (e) {
        return (e as Error).message
      }
      return ''
    })()
    const ownErr = (() => {
      try {
        createSeedanceApihkTransport(fakeClient(), empty('own-key')).requireApiKey()
      } catch (e) {
        return (e as Error).message
      }
      return ''
    })()
    expect(platformErr.length).toBeGreaterThan(0)
    expect(ownErr.length).toBeGreaterThan(0)
    expect(platformErr).not.toBe(ownErr)
    expect(() => createSeedanceApihkTransport(fakeClient(), ownKeyToken).requireApiKey()).not.toThrow()
  })

  it('queryTask 每次现取凭据(用户中途换了 Key,下一次轮询就该用新的)', async () => {
    const client = fakeClient()
    let token = 'k-1'
    const transport = createSeedanceApihkTransport(client, () => ({ billing: 'own-key', token }))
    await transport.queryTask('cgt-9')
    token = 'k-2'
    await transport.queryTask('cgt-9')
    expect(client.queryTask.mock.calls).toEqual([
      ['cgt-9', 'k-1'],
      ['cgt-9', 'k-2'],
    ])
  })

  it('不实现取消:取消接口没有经证实,刻意不发', () => {
    expect(createSeedanceApihkTransport(fakeClient(), platformToken).deleteTask).toBeUndefined()
  })
})
