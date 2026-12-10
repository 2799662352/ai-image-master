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
    const c = ctx({
      content: [
        { type: 'text', text: '一只橘猫' },
        { type: 'image_url', role: 'reference_image', image_url: { url: IMG } },
      ],
    })
    await createSeedanceApihkTransport(client, platformToken).createTask(c)

    const [body, key] = client.createTask.mock.calls[0] as unknown as [Record<string, unknown>, string]
    expect(key).toBe('shadow-1')
    expect(body).toEqual({
      model: 'dreamina-seedance-2-5',
      content: c.content,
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

  // 联网搜索对 apihk 是关的(文档没有这个参数);样片只有 2.5 一行开。没开样片的行即便 input 里带了 draft,
  // 这一层也一个字都不往外发 —— 发出去就是 400 或者按错的口径计费。
  it('联网 / taskMode 字段即便进了 input 也不发;没开样片的行(2.0 / Flash)带 draft 也不出 draft、分辨率不被改成 480p', async () => {
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-5-flash'] as const) {
      const client = fakeClient()
      await createSeedanceApihkTransport(client, platformToken).createTask(
        ctx({
          model,
          taskMode: model === 'dreamina-seedance-2-5-flash' ? 'extend' : undefined,
          input: { prompt: 'x', draft: true, webSearch: true, outputFormat: 'mov' },
        }),
      )
      const [body] = client.createTask.mock.calls[0] as unknown as [Record<string, unknown>]
      expect(body, model).not.toHaveProperty('draft')
      expect(body, model).not.toHaveProperty('tools')
      expect(body, model).not.toHaveProperty('taskMode')
      expect(body, model).not.toHaveProperty('task_mode')
      expect(body, model).not.toHaveProperty('output_format')
      expect(body, model).not.toHaveProperty('omni_reference_task_type')
      expect(JSON.stringify(body), model).not.toContain('draft_task')
      expect(body.resolution, model).toBe('720p')
    }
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

// ─── 官方文档(apihelp.chinarouter.net/zh/videos/seedance)里 2.5 才有的能力 ───────────────────────────────
// 样片 / 样片出成片 / omni_reference_task_type / output_format / 首帧·尾帧·编辑·延长必须 adaptive。
// 全部由能力表驱动:只有 dreamina-seedance-2-5 一行声明过,别的行一个字段都不多发。

const REF_CONTENT: SeedanceContentItem[] = [
  { type: 'text', text: '一只橘猫' },
  { type: 'image_url', role: 'reference_image', image_url: { url: IMG } },
]
const VIDEO_CONTENT: SeedanceContentItem[] = [
  { type: 'text', text: '把猫换成狗' },
  { type: 'video_url', role: 'reference_video', video_url: { url: 'https://cos.example/v.mp4' } },
]

async function submitBody(
  over: Partial<VideoSubmitContext>,
  token: () => ResolvedGatewayToken = ownKeyToken,
): Promise<Record<string, unknown>> {
  const client = fakeClient()
  await createSeedanceApihkTransport(client, token).createTask(ctx(over))
  return (client.createTask.mock.calls[0] as unknown as [Record<string, unknown>])[0]
}

describe('apihk 样片(draft:true)', () => {
  // 🧬 变异点:去掉 `draft: true`、或不强制 480p,这条必红(文档:样片只能 480p,其余分辨率报错)。
  it('2.5 的样片:扁平体带 draft:true,分辨率强制 480p(不信调用方带来的 720p),不带 tools / metadata', async () => {
    const body = await submitBody({ content: REF_CONTENT, resolution: '720p', input: { prompt: 'x', draft: true } })
    expect(body).toMatchObject({ model: 'dreamina-seedance-2-5', draft: true, resolution: '480p' })
    expect(body).not.toHaveProperty('metadata')
    expect(body).not.toHaveProperty('tools')
  })

  it('样片不带 output_format(它只是 480p 预览)', async () => {
    const body = await submitBody({ content: REF_CONTENT, input: { prompt: 'x', draft: true, outputFormat: 'mov' } })
    expect(body).toHaveProperty('draft', true)
    expect(body).not.toHaveProperty('output_format')
  })

  it('不是样片的请求没有 draft 字段', async () => {
    const body = await submitBody({ content: REF_CONTENT })
    expect(body).not.toHaveProperty('draft')
    expect(body.resolution).toBe('720p')
  })
})

describe('apihk 样片出成片(draft_task)', () => {
  // 🧬 变异点:往成片请求里多塞 duration / ratio / generate_audio / seed / 提示词 text 任何一样,这条必红
  // (方舟沿用样片,重传会被拒)。
  it('成片只有 model + draft_task + resolution,其余一律不发(两个钱包同一个形状)', async () => {
    for (const token of [platformToken, ownKeyToken]) {
      const body = await submitBody(
        {
          content: [{ type: 'text', text: '由样片生成成片' }],
          resolution: '4k',
          input: {
            prompt: '由样片生成成片',
            fromDraftTaskId: 'task_draft_1',
            finalResolution: '4k',
            // 下面这些即便被带进来也不能发
            generateAudio: false,
            seed: 7,
            draft: true,
            outputFormat: 'mov',
          },
        },
        token,
      )
      expect(body).toEqual({
        model: 'dreamina-seedance-2-5',
        content: [{ type: 'draft_task', draft_task: { id: 'task_draft_1' } }],
        resolution: '4k',
      })
    }
  })

  it('成片分辨率:缺省 1080p;给 4k 就是 4k;给 720p 或认不出的值回到 1080p(不会发出上游报错的值)', async () => {
    const base = { content: [{ type: 'text', text: 'x' }] as SeedanceContentItem[] }
    expect((await submitBody({ ...base, input: { prompt: 'x', fromDraftTaskId: 't' } })).resolution).toBe('1080p')
    expect(
      (await submitBody({ ...base, input: { prompt: 'x', fromDraftTaskId: 't', finalResolution: '4k' } })).resolution,
    ).toBe('4k')
    expect(
      (await submitBody({ ...base, input: { prompt: 'x', fromDraftTaskId: 't', finalResolution: '720p' } })).resolution,
    ).toBe('1080p')
    expect(
      (
        await submitBody({
          ...base,
          input: { prompt: 'x', fromDraftTaskId: 't', finalResolution: '8k' as never },
        })
      ).resolution,
    ).toBe('1080p')
  })

  it('成片请求用的是出样片的那个钱包的令牌(整份由传输层的 resolveToken 决定,不回落)', async () => {
    const platform = fakeClient()
    await createSeedanceApihkTransport(platform, platformToken).createTask(
      ctx({ input: { prompt: 'x', fromDraftTaskId: 't' } }),
    )
    expect((platform.createTask.mock.calls[0] as unknown as [unknown, string])[1]).toBe('shadow-1')
    const own = fakeClient()
    await createSeedanceApihkTransport(own, ownKeyToken).createTask(ctx({ input: { prompt: 'x', fromDraftTaskId: 't' } }))
    expect((own.createTask.mock.calls[0] as unknown as [unknown, string])[1]).toBe('miau-key-1')
  })

  // 🧬 变异点:去掉传输层对「没开样片的模型」的拒绝,这条必红 —— 否则它会落到普通组包上,悄悄发出一条要付费的正常生成。
  it('没开样片的行(2.0 / Flash)收到 fromDraftTaskId:拒绝,且一次上游请求都不发', async () => {
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-5-flash'] as const) {
      const client = fakeClient()
      await expect(
        createSeedanceApihkTransport(client, ownKeyToken).createTask(ctx({ model, input: { prompt: 'x', fromDraftTaskId: 't' } })),
      ).rejects.toThrow(/样片/)
      expect(client.createTask, model).not.toHaveBeenCalled()
    }
  })
})

describe('apihk omni_reference_task_type(仅 2.5)', () => {
  // 🧬 变异点:把 edit / extend 改成别的值、或让编辑 / 延长不带这个字段,这条必红。
  it('编辑 / 延长:显式带 edit / extend,比例锁 adaptive', async () => {
    const edit = await submitBody({ content: VIDEO_CONTENT, taskMode: 'edit', duration: -1, ratio: 'adaptive' })
    expect(edit).toMatchObject({ omni_reference_task_type: 'edit', ratio: 'adaptive', duration: -1 })
    const extend = await submitBody({ content: VIDEO_CONTENT, taskMode: 'extend', ratio: 'adaptive' })
    expect(extend).toMatchObject({ omni_reference_task_type: 'extend', ratio: 'adaptive' })
  })

  it('全能参考 / 参考图模式:带 reference;首帧 / 首尾帧 / 文生视频:auto = 不带这个字段', async () => {
    for (const mode of ['multimodal_ref', 'reference_images'] as const) {
      const body = await submitBody({ content: REF_CONTENT, input: { prompt: 'x', mode } })
      expect(body, mode).toHaveProperty('omni_reference_task_type', 'reference')
      expect(body.ratio, mode).toBe('16:9')
    }
    for (const mode of ['text2video', 'first_frame', 'first_last_frame'] as const) {
      const body = await submitBody({ content: REF_CONTENT, input: { prompt: 'x', mode } })
      expect(body, mode).not.toHaveProperty('omni_reference_task_type')
    }
    expect(await submitBody({ content: REF_CONTENT, input: { prompt: 'x' } })).not.toHaveProperty('omni_reference_task_type')
  })

  // 🧬 变异点:去掉「别的行不带」的能力表闸,这条必红(未知字段 → 上游 400)。
  it('2.0 系 / Flash 即便是编辑 / 参考模式也不带 omni_reference_task_type', async () => {
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-0-fast', 'dreamina-seedance-2-5-flash'] as const) {
      const body = await submitBody({
        model,
        content: VIDEO_CONTENT,
        taskMode: 'extend',
        ratio: 'adaptive',
        input: { prompt: 'x', mode: 'multimodal_ref' },
      })
      expect(body, model).not.toHaveProperty('omni_reference_task_type')
    }
  })
})

describe('apihk 首帧 / 尾帧 / 编辑 / 延长:2.5 的比例必须 adaptive', () => {
  // 🧬 变异点:去掉强制 adaptive,这条必红(文档:传具体比例会以 InvalidParameter.TaskTypeConstraint 失败)。
  it('2.5 带首帧或尾帧:不管卡片选的是 16:9 还是 9:16,发出去的都是 adaptive', async () => {
    for (const role of ['first_frame', 'last_frame'] as const) {
      for (const ratio of ['16:9', '9:16']) {
        const body = await submitBody({
          ratio,
          content: [
            { type: 'text', text: 'x' },
            { type: 'image_url', role, image_url: { url: IMG } },
          ],
        })
        expect(body.ratio, `${role} ${ratio}`).toBe('adaptive')
      }
    }
  })

  it('2.5 只带参考图(没有首帧 / 尾帧):比例照用户选的', async () => {
    expect((await submitBody({ content: REF_CONTENT, ratio: '9:16' })).ratio).toBe('9:16')
  })

  it('2.0 系 / Flash 带首帧:文档没有这条限制,比例照用户选的', async () => {
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-5-flash'] as const) {
      const body = await submitBody({ model, ratio: '9:16' })
      expect(body.ratio, model).toBe('9:16')
    }
  })
})

describe('apihk output_format(仅 2.5)', () => {
  // 🧬 变异点:mp4 也发 / mov 不发 / 别的行也发,都会红。
  it('mov 才发;mp4 是缺省,不带字段', async () => {
    expect(await submitBody({ content: REF_CONTENT, input: { prompt: 'x', outputFormat: 'mov' } })).toHaveProperty(
      'output_format',
      'mov',
    )
    expect(await submitBody({ content: REF_CONTENT, input: { prompt: 'x', outputFormat: 'mp4' } })).not.toHaveProperty(
      'output_format',
    )
    expect(await submitBody({ content: REF_CONTENT })).not.toHaveProperty('output_format')
  })

  it('2.0 系 / Flash 不收 output_format,请求了也不发', async () => {
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-0-fast', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-5-flash'] as const) {
      expect(await submitBody({ model, content: REF_CONTENT, input: { prompt: 'x', outputFormat: 'mov' } }), model).not.toHaveProperty(
        'output_format',
      )
    }
  })
})
