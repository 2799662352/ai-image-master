// Seedance 2.5 样片 / 成片在 taskManager 里的规则。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SeedanceTaskManager } from '../taskManager'
import { fakeOwnKeyDeps, type FakeSeedanceClient } from './helpers/fakeSeedanceTransport'
import type { SeedanceContentItem, SeedanceTaskUpdate } from '../types'
import type { VideoSubmitContext, VideoTransport } from '../../videoTransport'
import { translateVideoTaskError } from '../../videoTaskError'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const TEXT: SeedanceContentItem[] = [{ type: 'text', text: '雨夜奔跑' }]

function makeClient(): FakeSeedanceClient {
  return {
    createTask: vi.fn(async () => ({ id: 'direct-1' })),
    queryTask: vi.fn(async () => ({ id: 'direct-1', status: 'running' as const })),
    downloadVideo: vi.fn(async (_u: string, p: string) => p),
    deleteTask: vi.fn(async () => {}),
  }
}

function makeGateway() {
  return {
    requireApiKey: vi.fn(() => {}),
    createTask: vi.fn(async (_ctx: VideoSubmitContext) => ({ id: 'task_gw' })),
    queryTask: vi.fn(async () => ({ id: 'task_gw', status: 'running' as const })),
  } satisfies VideoTransport
}

describe('taskManager × 样片 / 成片', () => {
  let broadcasts: SeedanceTaskUpdate[]

  beforeEach(() => {
    vi.useFakeTimers()
    broadcasts = []
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function manager(gateway: VideoTransport, client = makeClient()) {
    return new SeedanceTaskManager({
      ...fakeOwnKeyDeps(client),
      persistVideo: vi.fn(async () => ({ localPath: 'D:/v.mp4' })),
      broadcast: (u) => broadcasts.push(u),
      seedanceGatewayTransport: gateway,
    })
  }

  it('样片:分辨率强制 480p,状态带 draft', async () => {
    const gw = makeGateway()
    const state = await manager(gw).submit({
      input: { prompt: '雨夜奔跑', model: '2.5', resolution: '720p', draft: true },
      content: TEXT,
      billing: 'platform',
    })
    expect(gw.createTask.mock.calls[0][0].resolution).toBe('480p')
    expect(state).toMatchObject({ draft: true, resolution: '480p' })
  })

  it('成片:1080p 不过 2.5 的能力表(那一档只有成片才有),带来源样片号', async () => {
    const gw = makeGateway()
    const state = await manager(gw).submit({
      input: { prompt: '由样片生成成片', model: '2.5', fromDraftTaskId: 'task_draft' },
      content: TEXT,
      billing: 'platform',
    })
    expect(gw.createTask.mock.calls[0][0].resolution).toBe('1080p')
    expect(state).toMatchObject({ fromDraftTaskId: 'task_draft', resolution: '1080p' })
    expect(state.draft).toBeUndefined()
  })

  it('成片 4K:finalResolution 决定请求分辨率与任务状态', async () => {
    const gw = makeGateway()
    const state = await manager(gw).submit({
      input: { prompt: '由样片生成成片', model: '2.5', fromDraftTaskId: 'task_draft', finalResolution: '4k' },
      content: TEXT,
      billing: 'platform',
    })
    expect(gw.createTask.mock.calls[0][0].resolution).toBe('4k')
    expect(gw.createTask.mock.calls[0][0].input.finalResolution).toBe('4k')
    expect(state).toMatchObject({ fromDraftTaskId: 'task_draft', resolution: '4k' })
  })

  it('成片分辨率不在 1080p / 4k 之内 → 拒绝,上游不碰', async () => {
    const gw = makeGateway()
    await expect(
      manager(gw).submit({
        input: { prompt: 'x', model: '2.5', fromDraftTaskId: 'task_draft', finalResolution: '720p' as never },
        content: TEXT,
        billing: 'platform',
      }),
    ).rejects.toThrow('1080p')
    expect(gw.createTask).not.toHaveBeenCalled()
  })

  it('2.5 普通提交:平台余额可以选 1080p / 4k;自填 Key 仍被拒', async () => {
    const gw = makeGateway()
    for (const resolution of ['1080p', '4k'] as const) {
      const state = await manager(gw).submit({
        input: { prompt: '雨夜奔跑', model: '2.5', resolution },
        content: TEXT,
        billing: 'platform',
      })
      expect(state.resolution).toBe(resolution)
    }
    const client = makeClient()
    await expect(
      manager(makeGateway(), client).submit({
        input: { prompt: '雨夜奔跑', model: '2.5', resolution: '4k' },
        content: TEXT,
        billing: 'own-key',
      }),
    ).rejects.toThrow('480p / 720p')
    expect(client.createTask).not.toHaveBeenCalled()
  })

  it('自填 Key 下拒绝样片 / 成片,上游一次都不碰', async () => {
    const client = makeClient()
    const gw = makeGateway()
    await expect(
      manager(gw, client).submit({ input: { prompt: 'x', model: '2.5', draft: true }, content: TEXT, billing: 'own-key' }),
    ).rejects.toThrow('平台余额')
    expect(client.createTask).not.toHaveBeenCalled()
    expect(gw.createTask).not.toHaveBeenCalled()
  })

  it('非 2.5 拒绝;成片不能再带素材', async () => {
    const gw = makeGateway()
    await expect(
      manager(gw).submit({ input: { prompt: 'x', model: '2.0', draft: true }, content: TEXT, billing: 'platform' }),
    ).rejects.toThrow('2.5')
    await expect(
      manager(gw).submit({
        input: { prompt: 'x', model: '2.5', fromDraftTaskId: 'task_draft' },
        content: [...TEXT, { type: 'image_url', role: 'reference_image', image_url: { url: 'https://cos/a.png' } }],
        billing: 'platform',
      }),
    ).rejects.toThrow('不能再带参考素材')
    expect(gw.createTask).not.toHaveBeenCalled()
  })
})

// apihk 的 2.5(`dreamina-seedance-2-5`):能力表开了样片、两个钱包、成片 1080p / 4k、mov、omni 任务类型。
// 这里守 taskManager 这一层的规则:谁能出样片、成片能选什么档、比例怎么落、输出格式怎么记。
describe('taskManager × apihk 2.5 样片 / 成片 / 比例 / 输出格式', () => {
  const IMG: SeedanceContentItem = { type: 'image_url', role: 'first_frame', image_url: { url: 'https://cos/a.png' } }
  const REF: SeedanceContentItem = { type: 'image_url', role: 'reference_image', image_url: { url: 'https://cos/b.png' } }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function apihkManager() {
    const platform = makeGateway()
    const ownKey = makeGateway()
    const mgr = new SeedanceTaskManager({
      ...fakeOwnKeyDeps(makeClient()),
      persistVideo: vi.fn(async () => ({ localPath: 'D:/v.mp4' })),
      broadcast: () => {},
      seedanceGatewayTransport: makeGateway(),
      apihkGatewayTransport: platform,
      apihkOwnKeyTransport: ownKey,
    })
    return { mgr, platform, ownKey }
  }

  // 🧬 变异点:把 2.5 一行的 `draftBillings` 改回只有 platform,自填 Key 那条必红。
  it('样片:平台余额与自填 Key 都能出,各走自己那条传输;分辨率强制 480p', async () => {
    const { mgr, platform, ownKey } = apihkManager()
    const a = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', resolution: '720p', draft: true },
      content: TEXT,
      billing: 'platform',
    })
    const b = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', resolution: '1080p', draft: true },
      content: TEXT,
      billing: 'own-key',
    })
    expect(platform.createTask.mock.calls[0][0].resolution).toBe('480p')
    expect(ownKey.createTask.mock.calls[0][0].resolution).toBe('480p')
    expect(a).toMatchObject({ draft: true, resolution: '480p', billing: 'platform' })
    expect(b).toMatchObject({ draft: true, resolution: '480p', billing: 'own-key' })
  })

  it('样片:apihk 的 2.0 系 / Flash 仍然拒绝,上游不碰', async () => {
    const { mgr, platform, ownKey } = apihkManager()
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-0-fast', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-5-flash'] as const) {
      await expect(
        mgr.submit({ input: { prompt: 'x', model, draft: true }, content: TEXT, billing: 'platform' }),
        model,
      ).rejects.toThrow('2.5')
    }
    expect(platform.createTask).not.toHaveBeenCalled()
    expect(ownKey.createTask).not.toHaveBeenCalled()
  })

  // 🧬 变异点:去掉 `draftFinalResolutionsFor` 的校验,720p 那条(apihk / 火山)必红。
  it('成片:1080p / 4k 都行(缺省 1080p),请求分辨率与任务状态一致', async () => {
    const { mgr, ownKey } = apihkManager()
    const s4k = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', fromDraftTaskId: 'task_d', finalResolution: '4k' },
      content: TEXT,
      billing: 'own-key',
    })
    const sDefault = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', fromDraftTaskId: 'task_d' },
      content: TEXT,
      billing: 'own-key',
    })
    expect(ownKey.createTask.mock.calls[0][0].resolution).toBe('4k')
    expect(ownKey.createTask.mock.calls[0][0].input.finalResolution).toBe('4k')
    expect(s4k).toMatchObject({ fromDraftTaskId: 'task_d', resolution: '4k' })
    expect(sDefault).toMatchObject({ fromDraftTaskId: 'task_d', resolution: '1080p' })
  })

  it('成片:apihk 的 2.5 不能出 720p → 拒绝并写明只能 1080p / 4k,上游不碰', async () => {
    const { mgr, platform } = apihkManager()
    await expect(
      mgr.submit({
        input: { prompt: 'x', model: 'dreamina-seedance-2-5', fromDraftTaskId: 'task_d', finalResolution: '720p' },
        content: TEXT,
        billing: 'platform',
      }),
    ).rejects.toThrow('1080p / 4k')
    expect(platform.createTask).not.toHaveBeenCalled()
  })

  it('成片:火山 2.5 选 720p 仍被拒', async () => {
    const gw = makeGateway()
    await expect(
      new SeedanceTaskManager({
        ...fakeOwnKeyDeps(makeClient()),
        persistVideo: vi.fn(async () => ({ localPath: 'D:/v.mp4' })),
        broadcast: () => {},
        seedanceGatewayTransport: gw,
      }).submit({
        input: { prompt: 'x', model: '2.5', fromDraftTaskId: 'task_d', finalResolution: '720p' },
        content: TEXT,
        billing: 'platform',
      }),
    ).rejects.toThrow('1080p / 4k')
    expect(gw.createTask).not.toHaveBeenCalled()
  })

  it('成片不能再带参考素材(apihk 同样沿用样片的素材)', async () => {
    const { mgr, platform } = apihkManager()
    await expect(
      mgr.submit({
        input: { prompt: 'x', model: 'dreamina-seedance-2-5', fromDraftTaskId: 'task_d' },
        content: [...TEXT, REF],
        billing: 'platform',
      }),
    ).rejects.toThrow('不能再带参考素材')
    expect(platform.createTask).not.toHaveBeenCalled()
  })

  // 🧬 变异点:去掉 `hasFrameRole` 那一支,第一条必红;让 2.0 也走 adaptive,第二条必红。
  it('2.5 带首帧:比例写成 adaptive(真实生效的值);2.0 带首帧照用户选的', async () => {
    const { mgr, platform } = apihkManager()
    const s25 = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', ratio: '9:16' },
      content: [...TEXT, IMG],
      billing: 'platform',
    })
    const s20 = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-0', ratio: '9:16' },
      content: [...TEXT, IMG],
      billing: 'platform',
    })
    expect(s25.ratio).toBe('adaptive')
    expect(platform.createTask.mock.calls[0][0].ratio).toBe('adaptive')
    expect(s20.ratio).toBe('9:16')
    expect(platform.createTask.mock.calls[1][0].ratio).toBe('9:16')
  })

  it('2.5 只带参考图:比例照用户选的', async () => {
    const { mgr } = apihkManager()
    const s = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', ratio: '9:16' },
      content: [...TEXT, REF],
      billing: 'platform',
    })
    expect(s.ratio).toBe('9:16')
  })

  // 🧬 变异点:无条件记 mov / 样片也记 / 2.0 也记,各自必红。
  it('输出格式:只有 apihk 的 2.5 普通生成选了 mov 才记进任务状态;样片 / 成片 / 2.0 / mp4 都不记', async () => {
    const { mgr } = apihkManager()
    const mov = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', outputFormat: 'mov' },
      content: [...TEXT, REF],
      billing: 'platform',
    })
    expect(mov.outputFormat).toBe('mov')
    const mp4 = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', outputFormat: 'mp4' },
      content: [...TEXT, REF],
      billing: 'platform',
    })
    expect(mp4.outputFormat).toBeUndefined()
    const draft = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', outputFormat: 'mov', draft: true },
      content: TEXT,
      billing: 'platform',
    })
    expect(draft.outputFormat).toBeUndefined()
    const final = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-5', outputFormat: 'mov', fromDraftTaskId: 'task_d' },
      content: TEXT,
      billing: 'platform',
    })
    expect(final.outputFormat).toBeUndefined()
    const two = await mgr.submit({
      input: { prompt: 'x', model: 'dreamina-seedance-2-0', outputFormat: 'mov' },
      content: [...TEXT, REF],
      billing: 'platform',
    })
    expect(two.outputFormat).toBeUndefined()
  })
})

describe('网关的样片错误翻成中文', () => {
  it('task_origin_not_exist → 样片不在当前账号 / 计费池,不被当成「任务过期」', () => {
    const out = translateVideoTaskError('网关视频 API 400: task_not_exist: task_origin_not_exist')
    expect(out).toContain('计费池')
    expect(out).not.toContain('过期或已被清理')
  })

  it('invalid_draft_task:没成功 / 不是样片各有说法', () => {
    expect(translateVideoTaskError('400 invalid_draft_task: draft task has not succeeded')).toContain('还没有成功')
    expect(translateVideoTaskError('400 invalid_draft_task: draft task is not a Seedance video task')).toContain('不是')
  })
})

describe('taskManager × 可灵 4.5 Preview 样片 / 成片', () => {
  it('两个钱包均可出 480p 样片与 1080p 成片；拒绝 4K 成片且不碰上游', async () => {
    const k45 = makeGateway()
    const mgr = new SeedanceTaskManager({
      ...fakeOwnKeyDeps(makeClient()),
      persistVideo: vi.fn(async () => ({ localPath: 'D:/k45.mp4' })),
      broadcast: () => {},
      kling45Transport: k45,
    })

    const draftState = await mgr.submit({
      input: { prompt: '雨夜霓虹', model: 'kling45', ratio: '4:3', duration: 3, draft: true },
      content: TEXT,
      billing: 'own-key',
    })
    expect(draftState).toMatchObject({ draft: true, resolution: '480p', ratio: '4:3', duration: 3 })
    expect(k45.createTask.mock.calls[0][0].resolution).toBe('480p')

    const finalState = await mgr.submit({
      input: { prompt: '由样片生成成片', model: 'kling45', fromDraftTaskId: 'task_gw' },
      content: TEXT,
      billing: 'platform',
    })
    expect(finalState).toMatchObject({ fromDraftTaskId: 'task_gw', resolution: '1080p' })
    expect(k45.createTask.mock.calls[1][0].input.fromDraftTaskId).toBe('task_gw')

    k45.createTask.mockClear()
    await expect(
      mgr.submit({
        input: { prompt: '由样片生成成片', model: 'kling45', fromDraftTaskId: 'task_gw', finalResolution: '4k' },
        content: TEXT,
        billing: 'platform',
      }),
    ).rejects.toThrow('1080p')
    expect(k45.createTask).not.toHaveBeenCalled()
  })
})
