// 生成模式 / seed / 联网字段的 store 流转与提交拆分单测。

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_IMPORT_PORTRAIT_KEY,
  buildCard,
  buildModeMedia,
  canStart,
  cardHasVideoInput,
  resetWorkbenchStoreForTest,
  taskModeForCard,
  useVideoWorkbenchStore,
} from '../store'
import { getWorkbenchDb, resetWorkbenchDbForTest } from '../WorkbenchDb'

// 形参要写出来:不写的话 mock.calls 被推成空元组,每个读载荷的断言都得 as 一次
// undefined,tsc 全线报错。
function mockSubmit() {
  const submit = vi.fn(async (_payload: Record<string, unknown>) => ({ success: true, taskId: 'task-1' }))
  ;(window as any).electronAPI = { videoWorkbench: { submit } }
  return submit
}

beforeEach(() => {
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  delete (window as any).electronAPI
})

/**
 * 「编辑视频 / 延长视频」这两个模式工作台早就有,但在 2.5 之前它们从不往上游发
 * taskMode —— 选了「编辑视频」发出去的其实是一次普通生成。所以这里钉的是
 * 「只有 2.5 才派生」,以及 2.0 家族行为**保持不变**。
 */
describe('taskModeForCard（卡片模式 → 上游 taskMode）', () => {
  it('2.5 的编辑/延长模式派生出 edit/extend', () => {
    expect(taskModeForCard(buildCard({ model: '2.5', mode: 'edit_video' }, 0))).toBe('edit')
    expect(taskModeForCard(buildCard({ model: '2.5', mode: 'extend_video' }, 0))).toBe('extend')
  })

  it('2.5 的其它模式不派生', () => {
    for (const mode of ['text2video', 'first_frame', 'reference_images', 'multimodal_ref'] as const) {
      expect(taskModeForCard(buildCard({ model: '2.5', mode }, 0))).toBeUndefined()
    }
  })

  it('2.0 家族即使选了编辑/延长也不派生（行为不变）', () => {
    for (const model of ['2.0', '2.0-fast', '2.0-mini'] as const) {
      expect(taskModeForCard(buildCard({ model, mode: 'edit_video' }, 0))).toBeUndefined()
      expect(taskModeForCard(buildCard({ model, mode: 'extend_video' }, 0))).toBeUndefined()
    }
  })
})

/**
 * Seedance 2.5 Flash:`taskModeForCard` / `canStart` / 建卡夹取都读能力表、不认具体别名,
 * 所以 Flash 不需要自己的分支 —— 这里钉的是「它确实吃到了能力表」,以及它**没有**样片。
 */
describe('Seedance 2.5 Flash 在工作台里的行为', () => {
  it('编辑 / 延长模式派生出 edit / extend,其它模式不派生(和 2.5 一致)', () => {
    expect(taskModeForCard(buildCard({ model: '2.5-flash', mode: 'edit_video' }, 0))).toBe('edit')
    expect(taskModeForCard(buildCard({ model: '2.5-flash', mode: 'extend_video' }, 0))).toBe('extend')
    expect(taskModeForCard(buildCard({ model: '2.5-flash', mode: 'multimodal_ref' }, 0))).toBeUndefined()
  })

  it('建卡可到 30 秒(不被夹到 15);分辨率 1080p 平台余额也不行,720p 行', () => {
    expect(buildCard({ prompt: 'x', model: '2.5-flash', duration: 30 }, 0).duration).toBe(30)
    for (const billing of ['own-key', 'platform'] as const) {
      expect(canStart(buildCard({ prompt: 'x', model: '2.5-flash', resolution: '1080p' }, 0), billing).ok, billing).toBe(false)
      expect(canStart(buildCard({ prompt: 'x', model: '2.5-flash', resolution: '720p' }, 0), billing).ok, billing).toBe(true)
    }
  })

  it('编辑视频必须带参考视频', () => {
    const missing = canStart(buildCard({ prompt: 'x', model: '2.5-flash', mode: 'edit_video' }, 0))
    expect(missing.ok).toBe(false)
    expect(missing.reason).toMatch(/参考视频/)
  })

  it('卡上残留 draft 开关(从 2.5 换过来)时提交的是普通生成:不带 draft,分辨率照卡片', async () => {
    const submit = mockSubmit()
    const store = useVideoWorkbenchStore.getState()
    const [id] = store.addCards([{ prompt: '一只猫', model: '2.5-flash', resolution: '720p', draft: true }])
    await store.startCards([id])
    expect(submit).toHaveBeenCalledTimes(1)
    const payload = submit.mock.calls[0][0] as Record<string, unknown>
    expect(payload.model).toBe('2.5-flash')
    expect(payload.resolution).toBe('720p')
    expect(payload.draft).not.toBe(true)
  })
})

it.each(['2.6', '2.6-flash'] as const)('%s 工作台按 1080p / MOV 提交，忽略旧样片开关', async (model) => {
  const submit = mockSubmit()
  const store = useVideoWorkbenchStore.getState()
  const [id] = store.addCards([{ prompt: 'x', model: '2.5', draft: true, resolution: '480p' }])
  store.updateCard(id, { model, resolution: '1080p', outputFormat: 'mov', duration: 30 })
  await store.startCards([id])
  expect(submit).toHaveBeenCalledTimes(1)
  const payload = submit.mock.calls[0][0] as Record<string, unknown>
  expect(payload).toMatchObject({ model, duration: 30, resolution: '1080p', outputFormat: 'mov' })
  expect(payload.draft).not.toBe(true)
  expect(taskModeForCard(buildCard({ model, mode: 'edit_video' }, 0))).toBe('edit')
  expect(taskModeForCard(buildCard({ model, mode: 'extend_video' }, 0))).toBe('extend')
})

describe('HappyWan 在工作台里的编辑 / 延长行为', () => {
  it('happywan / happywan-prime 派生出 edit / extend，wan3 / wan3-prime 不派生', () => {
    for (const model of ['happywan', 'happywan-prime'] as const) {
      expect(taskModeForCard(buildCard({ model, mode: 'edit_video' }, 0))).toBe('edit')
      expect(taskModeForCard(buildCard({ model, mode: 'extend_video' }, 0))).toBe('extend')
      expect(taskModeForCard(buildCard({ model, mode: 'multimodal_ref' }, 0))).toBeUndefined()
    }
    for (const model of ['wan3', 'wan3-prime'] as const) {
      expect(taskModeForCard(buildCard({ model, mode: 'edit_video' }, 0))).toBeUndefined()
      expect(taskModeForCard(buildCard({ model, mode: 'extend_video' }, 0))).toBeUndefined()
    }
  })

  it('edit_video 建卡强制锁定 -1，extend_video 保留时长，缺视频不可启动', () => {
    expect(buildCard({ prompt: '编辑', model: 'happywan', mode: 'edit_video', duration: 15 }, 0).duration).toBe(-1)
    expect(buildCard({ prompt: '延长', model: 'happywan-prime', mode: 'extend_video', duration: 20 }, 0).duration).toBe(20)
    expect(canStart(buildCard({ prompt: '编辑', model: 'happywan', mode: 'edit_video' }, 0)).ok).toBe(false)
    expect(canStart(buildCard({ prompt: '延长', model: 'happywan', mode: 'extend_video' }, 0)).ok).toBe(false)
  })
})

describe('canStart 按模型能力判定', () => {
  const withVideo = (over: Record<string, unknown>) =>
    buildCard({ prompt: '一只猫', referenceVideos: [{ src: 'https://x/v.mp4', kind: 'video' }], ...over } as never, 0)

  it('2.5 建卡时不再被夹到 15 秒', () => {
    expect(buildCard({ prompt: 'x', model: '2.5', duration: 30 }, 0).duration).toBe(30)
    // 2.0 仍然夹在 15 —— 建卡这一道就挡住了，canStart 见到的已是合法值。
    expect(buildCard({ prompt: 'x', model: '2.0', duration: 30 }, 0).duration).toBe(15)
  })

  it('canStart 兜住绕过 buildCard 的越界卡（旧版本落库的草稿）', () => {
    const stale = { ...buildCard({ prompt: 'x', model: '2.0' }, 0), duration: 30 }
    const tooLong = canStart(stale)
    expect(tooLong.ok).toBe(false)
    expect(tooLong.reason).toMatch(/4-15/)
  })

  it('1080p:2.0 都行;2.5 只有平台余额开放,自填 Key 不行', () => {
    expect(canStart(buildCard({ prompt: 'x', model: '2.0', resolution: '1080p' }, 0)).ok).toBe(true)
    expect(canStart(buildCard({ prompt: 'x', model: '2.5', resolution: '1080p' }, 0), 'own-key').ok).toBe(false)
    expect(canStart(buildCard({ prompt: 'x', model: '2.5', resolution: '1080p' }, 0), 'platform').ok).toBe(true)
  })

  it('2.5 的编辑/延长必须带参考视频', () => {
    const missing = canStart(buildCard({ prompt: 'x', model: '2.5', mode: 'edit_video' }, 0))
    expect(missing.ok).toBe(false)
    expect(missing.reason).toMatch(/参考视频/)
    expect(canStart(withVideo({ model: '2.5', mode: 'edit_video' })).ok).toBe(true)
  })
})

describe('buildCard 新字段默认值', () => {
  it('缺省 mode=multimodal_ref、webSearch=true、配音开、seed 不出现', () => {
    const card = buildCard({}, 0)
    expect(card.mode).toBe('multimodal_ref')
    expect(card.webSearch).toBe(true)
    expect(card.generateAudio).toBe(true)
    expect(card.seed).toBeUndefined()
  })

  it('显式关闭仍然生效:联网与配音都能被显式关掉', () => {
    expect(buildCard({ webSearch: false }, 0).webSearch).toBe(false)
    expect(buildCard({ generateAudio: false }, 0).generateAudio).toBe(false)
  })

  it('非法 mode 回退全能参考;seed 越界收敛', () => {
    expect(buildCard({ mode: 'bogus' as any }, 0).mode).toBe('multimodal_ref')
  })

  it('画幅按模型收敛 —— 换成万相后 21:9 不能原样留着', () => {
    // 画幅没有 canStart 那层检查(分辨率有),而且 <select> 的 value 落在选项之外
    // 时会渲染成空白。留着的话用户看到的是一个没有值的下拉框,提交还必被拒。
    expect(buildCard({ model: 'wan3', ratio: '21:9' as any }, 0).ratio).toBe('adaptive')
    // 万相支持的画幅原样保留。
    expect(buildCard({ model: 'wan3', ratio: '9:16' }, 0).ratio).toBe('9:16')
    // Seedance 的默认仍是 16:9,不受影响。
    expect(buildCard({ model: '2.0' }, 0).ratio).toBe('16:9')
    expect(buildCard({ model: '2.0', ratio: '21:9' }, 0).ratio).toBe('21:9')
    expect(buildCard({ seed: 99999999999 }, 0).seed).toBe(4294967295)
    expect(buildCard({ seed: -3 }, 0).seed).toBeUndefined()
  })

  it('duration=-1 智能时长原样保留;其余仍收敛 4–15', () => {
    expect(buildCard({ duration: -1 }, 0).duration).toBe(-1)
    expect(buildCard({ duration: 99 }, 0).duration).toBe(15)
    expect(buildCard({ duration: -5 }, 0).duration).toBe(4)
  })

  it('2.0-mini 别名可存入卡片', () => {
    expect(buildCard({ model: '2.0-mini' }, 0).model).toBe('2.0-mini')
  })
})

/**
 * 上游 `taskMode="edit"` 的时长固定为 -1,给固定秒数会被 validateSeedanceRequest
 * 拒。曾经界面照旧给选 25s,点了生成才报「不能指定固定秒数」—— 一个只能通向失败
 * 的选项。锁在规格层而不是只锁 UI:agent 经 MCP 写卡走的不是那个下拉。
 */
describe('编辑视频锁死智能时长', () => {
  it('建卡时锁:显式给固定秒数也落 -1', () => {
    expect(buildCard({ model: '2.5', mode: 'edit_video', duration: 25 }, 0).duration).toBe(-1)
  })

  it('只锁 edit —— 延长视频的秒数是真能指定的', () => {
    expect(buildCard({ model: '2.5', mode: 'extend_video', duration: 25 }, 0).duration).toBe(25)
  })

  it('切到编辑视频时锁:留在卡上的固定秒数一起收敛', () => {
    const store = useVideoWorkbenchStore.getState()
    store.addCards([{ prompt: 'x', model: '2.5', duration: 25 }])
    const id = useVideoWorkbenchStore.getState().cards[0].id
    expect(useVideoWorkbenchStore.getState().cards[0].duration).toBe(25)

    store.updateCard(id, { mode: 'edit_video' })
    expect(useVideoWorkbenchStore.getState().cards[0].duration).toBe(-1)
  })

  it('已在编辑视频时锁:MCP 改秒数改不动(下拉不给选,但那条路不经下拉)', () => {
    const store = useVideoWorkbenchStore.getState()
    store.addCards([{ prompt: 'x', model: '2.5', mode: 'edit_video' }])
    const id = useVideoWorkbenchStore.getState().cards[0].id

    store.updateCard(id, { duration: 25 })
    expect(useVideoWorkbenchStore.getState().cards[0].duration).toBe(-1)
  })

  it('切走之后不再锁:改回全能参考就能指定秒数', () => {
    const store = useVideoWorkbenchStore.getState()
    store.addCards([{ prompt: 'x', model: '2.5', mode: 'edit_video' }])
    const id = useVideoWorkbenchStore.getState().cards[0].id

    store.updateCard(id, { mode: 'multimodal_ref', duration: 25 })
    expect(useVideoWorkbenchStore.getState().cards[0].duration).toBe(25)
  })

  it('恢复历史卡时锁:锁是后加的,库里躺着的老卡也就地纠正', async () => {
    const stale = { ...buildCard({ prompt: 'x', model: '2.5', mode: 'edit_video' }, 0), duration: 25 }
    await getWorkbenchDb().put(stale)
    useVideoWorkbenchStore.setState({ hydrated: false, cards: [] })

    await useVideoWorkbenchStore.getState().ensureHydrated()

    const restored = useVideoWorkbenchStore.getState().cards.find((c) => c.id === stale.id)
    expect(restored?.duration).toBe(-1)
  })
})

describe('canStart 上游硬约束', () => {
  it('音频不能单独作参考(文档 2.2):仅音频 → 拒绝;加图后放行', () => {
    const audioOnly = buildCard(
      { prompt: 'p', mode: 'multimodal_ref', referenceAudios: ['voice.mp3'] },
      0,
    )
    const gate = canStart(audioOnly)
    expect(gate.ok).toBe(false)
    expect(gate.reason).toContain('音频不能单独作参考')

    const withImage = buildCard(
      { prompt: 'p', mode: 'multimodal_ref', referenceAudios: ['voice.mp3'], referenceImages: ['a.png'] },
      0,
    )
    expect(canStart(withImage).ok).toBe(true)
  })

  it('1080p 仅 2.0 满血(文档 9.2):fast/mini 配 1080p 拒绝', () => {
    const bad = buildCard({ prompt: 'p', model: '2.0-mini', resolution: '1080p' }, 0)
    expect(canStart(bad).ok).toBe(false)
    expect(canStart(bad).reason).toContain('1080p')
    const good = buildCard({ prompt: 'p', model: '2.0', resolution: '1080p' }, 0)
    expect(canStart(good).ok).toBe(true)
  })
})

describe('updateCard mode/seed/webSearch', () => {
  it('seed: 数值设置,null 清除(恢复随机)', () => {
    const store = useVideoWorkbenchStore.getState()
    const [id] = store.addCards([{ prompt: 'p' }])
    store.updateCard(id, { seed: 42 })
    expect(useVideoWorkbenchStore.getState().cards[0].seed).toBe(42)
    store.updateCard(id, { seed: null })
    expect(useVideoWorkbenchStore.getState().cards[0].seed).toBeUndefined()
  })

  it('切换模式截断超限素材(全能参考9图 → 首帧模式只留1图)', () => {
    const store = useVideoWorkbenchStore.getState()
    const [id] = store.addCards([
      { prompt: 'p', referenceImages: ['a.png', 'b.png', 'c.png'], referenceVideos: ['v.mp4'] },
    ])
    store.updateCard(id, { mode: 'first_frame' })
    const card = useVideoWorkbenchStore.getState().cards[0]
    expect(card.referenceImages).toHaveLength(1)
    expect(card.referenceVideos).toHaveLength(0)
  })
})

describe('buildModeMedia 提交拆分', () => {
  const base = {
    referenceImages: ['a.png', 'b.png', 'c.png'],
    referenceVideos: ['v.mp4'],
    referenceAudios: ['s.mp3'],
  }

  it('text2video 不携带任何素材', () => {
    const card = buildCard({ ...base, mode: 'text2video' }, 0)
    // buildCard 已按模式?不——buildCard 不截断,由 buildModeMedia 拆分时忽略
    expect(buildModeMedia(card)).toEqual({ referenceImages: [], referenceVideos: [], referenceAudios: [] })
  })

  it('first_frame 拆出 firstFrame,不带参考素材', () => {
    const card = buildCard({ ...base, mode: 'first_frame' }, 0)
    const media = buildModeMedia(card)
    expect(media.firstFrame).toBe('a.png')
    expect(media.lastFrame).toBeUndefined()
    expect(media.referenceImages).toEqual([])
  })

  it('first_last_frame 拆出首尾帧', () => {
    const card = buildCard({ ...base, mode: 'first_last_frame' }, 0)
    const media = buildModeMedia(card)
    expect(media.firstFrame).toBe('a.png')
    expect(media.lastFrame).toBe('b.png')
  })

  it('extend_video 只带视频;reference_images 只带图', () => {
    const extend = buildModeMedia(buildCard({ ...base, mode: 'extend_video' }, 0))
    expect(extend).toEqual({ referenceImages: [], referenceVideos: ['v.mp4'], referenceAudios: [] })
    const refImg = buildModeMedia(buildCard({ ...base, mode: 'reference_images' }, 0))
    expect(refImg.referenceImages).toEqual(['a.png', 'b.png', 'c.png'])
    expect(refImg.referenceVideos).toEqual([])
  })

  it('multimodal_ref 全量携带', () => {
    const media = buildModeMedia(buildCard({ ...base, mode: 'multimodal_ref' }, 0))
    expect(media.referenceImages).toHaveLength(3)
    expect(media.referenceVideos).toEqual(['v.mp4'])
    expect(media.referenceAudios).toEqual(['s.mp3'])
  })

  it('cardHasVideoInput 与 buildModeMedia.referenceVideos 同口径(含换模式残留视频)', () => {
    // 卡上挂着视频但模式不带它 → 必须是 false,不能看 referenceVideos.length
    const leftover = buildCard({ ...base, mode: 'reference_images' }, 0)
    expect(leftover.referenceVideos).toHaveLength(1)
    expect(cardHasVideoInput(leftover)).toBe(false)
    expect(buildModeMedia(leftover).referenceVideos).toHaveLength(0)

    const modes = [
      'text2video',
      'first_frame',
      'first_last_frame',
      'reference_images',
      'extend_video',
      'multimodal_ref',
      'edit_video',
    ] as const
    for (const mode of modes) {
      const card = buildCard({ ...base, mode }, 0)
      expect(cardHasVideoInput(card)).toBe(buildModeMedia(card).referenceVideos.length > 0)
    }
    // 空视频槽:即便模式会带视频,也是 false
    const empty = buildCard({ mode: 'multimodal_ref', referenceVideos: [] }, 0)
    expect(cardHasVideoInput(empty)).toBe(false)
  })
})

describe('startCards 载荷携带 seed/webSearch/firstFrame', () => {
  it('首帧模式 + seed + 联网 → payload 对应字段', async () => {
    const submit = mockSubmit()
    const store = useVideoWorkbenchStore.getState()
    const [id] = store.addCards([
      { prompt: '一只猫', mode: 'first_frame', referenceImages: ['cat.png'], seed: 7, webSearch: true },
    ])
    await store.startCards([id])
    expect(submit).toHaveBeenCalledTimes(1)
    const payload = submit.mock.calls[0][0] as Record<string, unknown>
    expect(payload).toMatchObject({
      firstFrame: 'cat.png',
      seed: 7,
      webSearch: true,
      referenceImages: [],
    })
  })

  it('默认卡携带 webSearch:true,但不携带 seed/firstFrame', async () => {
    const submit = mockSubmit()
    const store = useVideoWorkbenchStore.getState()
    const [id] = store.addCards([{ prompt: '一只狗', referenceImages: ['dog.png'] }])
    await store.startCards([id])
    const payload = submit.mock.calls[0][0] as Record<string, unknown>
    expect(payload.webSearch).toBe(true)
    expect('seed' in payload).toBe(false)
    expect('firstFrame' in payload).toBe(false)
    expect(payload.referenceImages).toEqual(['dog.png'])
  })

  // 这是「人像库入库总闸」在工作台这条路上唯一起作用的地方:主进程只看载荷里的
  // 这个字段(它不去查渲染端偏好)。字段掉了不会有任何报错 —— 只会变成关不掉。
  it('每次提交都带上人像库总闸的当前值', async () => {
    const submit = mockSubmit()
    // 两张卡而不是同一张发两次:第一次提交后那张已进「生成中」,不再可启动。
    const [onId, offId] = useVideoWorkbenchStore.getState().addCards([
      { prompt: '开着时提交' },
      { prompt: '关掉后提交' },
    ])

    try {
      await useVideoWorkbenchStore.getState().startCards([onId])
      expect((submit.mock.calls[0][0] as Record<string, unknown>).autoImportPortrait).toBe(true)

      useVideoWorkbenchStore.getState().setAutoImportPortrait(false)
      await useVideoWorkbenchStore.getState().startCards([offId])
      expect((submit.mock.calls[1][0] as Record<string, unknown>).autoImportPortrait).toBe(false)
    } finally {
      // 开关持久在 localStorage,不清掉会顺着 resetWorkbenchStoreForTest 漏进后面的用例
      localStorage.removeItem(AUTO_IMPORT_PORTRAIT_KEY)
    }
  })
})

describe('联网默认值不追溯老卡', () => {
  it('库里没有 webSearch 字段的老卡,水合后仍是关闭', async () => {
    const raw: Record<string, unknown> = { ...buildCard({ prompt: '老卡' }, 0), id: 'c-old' }
    delete raw.webSearch
    await getWorkbenchDb().put(raw as never)

    await useVideoWorkbenchStore.getState().ensureHydrated()
    const card = useVideoWorkbenchStore.getState().cards.find((c) => c.id === 'c-old')!
    expect(card.webSearch).toBe(false)
  })
})
