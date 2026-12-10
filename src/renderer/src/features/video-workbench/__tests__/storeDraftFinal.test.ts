// 样片升成片:1080p 或 4K。
//
// 协议(网关 new-api #111 / #113 + 4K):样片按 480p 出,满意后用**样片的网关任务号**再提交一次,
// 请求里只有 draft_task + resolution,其余沿用样片。4K 与 1080p 的区别只有 resolution 这一个字。
// 这里守渲染端的几件事:
//   - 点哪档发哪档(默认仍是 1080p,旧调用方不受影响);
//   - 卡片记住这一轮出的是哪档 —— 展示 / 估价 / 版本记录 / 详情都靠它;
//   - 下一次普通生成把它清掉,不让「4K」粘在后面的普通卡上。

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  UHD_CONFIRM_REQUIRED,
  resetWorkbenchStoreForTest,
  useVideoWorkbenchStore,
  versionSpecOf,
} from '../store'
import { resetWorkbenchDbForTest } from '../WorkbenchDb'
import { useQuotaStore } from '../../../stores/useQuotaStore'
import {
  __resetEffectiveBillingForTests,
  setCustomGatewaySelected,
} from '../../../stores/effectiveBilling'

function mockApi() {
  const submit = vi.fn(async () => ({ success: true, taskId: 'task_final' }))
  ;(window as any).electronAPI = {
    videoWorkbench: { submit, reconcile: vi.fn(async () => []), repersist: vi.fn() },
  }
  return { submit }
}

/** 一张已经成功的 2.5 样片卡(平台余额)。 */
function addSucceededDraftCard(): string {
  const [id] = useVideoWorkbenchStore.getState().addCards([{ prompt: '一只橘猫', model: '2.5' }])
  useVideoWorkbenchStore.setState((s) => ({
    cards: s.cards.map((c) =>
      c.id === id
        ? {
            ...c,
            draft: true,
            draftRun: true,
            status: 'succeeded' as const,
            taskId: 'task_draft',
            startedAt: Date.now() - 1000,
          }
        : c,
    ),
  }))
  return id
}

const cardOf = (id: string) => useVideoWorkbenchStore.getState().cards.find((c) => c.id === id)!

beforeEach(() => {
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  delete (window as any).electronAPI
  useQuotaStore.setState({ billingSource: 'platform' })
})

describe('finalizeDrafts 选分辨率', () => {
  it('不指定 = 1080p,与 4K 之前一模一样', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id])

    expect(res.started).toEqual([id])
    expect(submit.mock.calls[0][0]).toMatchObject({
      fromDraftTaskId: 'task_draft',
      resolution: '1080p',
      finalResolution: '1080p',
    })
    expect(cardOf(id)).toMatchObject({ fromDraftTaskId: 'task_draft', draftFinalResolution: '1080p' })
  })

  it('指定 4k:载荷与卡片都是 4k,走的仍是同一个样片任务号', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()

    await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k', { uhdConfirmed: true })

    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0][0]).toMatchObject({
      fromDraftTaskId: 'task_draft',
      resolution: '4k',
      finalResolution: '4k',
      billing: 'platform',
    })
    // 成片不带素材 / 种子:全部沿用样片(网关会拒重传)。
    expect(submit.mock.calls[0][0]).toMatchObject({ referenceImages: [], referenceVideos: [], referenceAudios: [] })
    // 状态不断言 preparing:mock 的 submit 立刻 resolve,卡片可能已经走到 queued,与本条无关。
    expect(cardOf(id)).toMatchObject({
      fromDraftTaskId: 'task_draft',
      draftFinalResolution: '4k',
      draftRun: undefined,
    })
    expect(['preparing', 'queued']).toContain(cardOf(id).status)
  })

  it('不认识的分辨率退回 1080p,不把脏值发给主进程', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()

    await useVideoWorkbenchStore.getState().finalizeDrafts([id], '8k' as never)

    expect(submit.mock.calls[0][0]).toMatchObject({ resolution: '1080p', finalResolution: '1080p' })
    expect(cardOf(id).draftFinalResolution).toBe('1080p')
  })

  // 720p 是 apihk 的 2.5 才有的成片档;火山 / Roneyun-cn 的 2.5 不认 —— 明说「不行」,不悄悄改成 1080p 去花钱。
  // 🧬 变异点:把 `draftFinalResolutionsFor` 的校验去掉,这条必红(会发出一个上游不认的档位)。
  it('火山 2.5 选 720p:被拦并写明只能 1080P / 4K,不悄悄改档、不提交', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '720p')

    expect(res.started).toEqual([])
    expect(res.skipped[0].reason).toContain('1080P / 4K')
    expect(res.skipped[0].reason).toContain('720P')
    expect(submit).not.toHaveBeenCalled()
  })

  it('自填 Key 下照旧被拦(样片只在平台余额里有),不会因为选了 4K 就绕过去', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()
    useQuotaStore.setState({ billingSource: 'own-key' })

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k', { uhdConfirmed: true })

    expect(res.started).toEqual([])
    expect(res.skipped[0].reason).toContain('平台余额')
    expect(submit).not.toHaveBeenCalled()
  })

  it('选中「自定义网关」时偏好仍是平台余额也被拦:成片不能花到用户自己的地址上', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()
    // 偏好保持 beforeEach 的 platform;只是设置页选了自定义网关。
    setCustomGatewaySelected(true)
    try {
      const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '1080p')

      expect(res.started).toEqual([])
      expect(res.skipped[0].reason).toContain('平台余额')
      expect(submit).not.toHaveBeenCalled()
    } finally {
      __resetEffectiveBillingForTests()
    }
  })
})

/**
 * 样片的上游任务号(Roneyun-cn 是 task_… + 火山 cgt-…)属于样片那一轮;成片是新任务,有自己的号。
 * 提交成片那一刻卡上必须清掉样片的,否则成片在拿到自己的 cgt 之前,详情页会把样片的 cgt 当成片的。
 * 样片那一版的号已在成功时存档进 versions,清的只是卡上「当前结果」。
 *
 * 🧬 变异点:从 `CLEARED_RUN_RESULT` 里去掉 `providerTaskId: undefined`,这条必红。
 */
describe('样片 → 成片:卡上的上游任务号清掉,样片那一版里的保留', () => {
  it('提交成片后 upstreamTaskId / providerTaskId 都清空,等成片自己的号到', async () => {
    mockApi()
    const [id] = useVideoWorkbenchStore.getState().addCards([{ prompt: '一只橘猫', model: 'cn-seedance-2.5' }])
    useVideoWorkbenchStore.setState((s) => ({
      cards: s.cards.map((c) =>
        c.id === id
          ? {
              ...c,
              draft: true,
              draftRun: true,
              status: 'succeeded' as const,
              taskId: 'task_draft',
              upstreamTaskId: 'task_draft',
              providerTaskId: 'cgt-20261118101131-i5x3m',
              startedAt: Date.now() - 1000,
            }
          : c,
      ),
    }))

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id])

    expect(res.started).toEqual([id])
    expect(cardOf(id).fromDraftTaskId).toBe('task_draft')
    expect(cardOf(id).upstreamTaskId).toBeUndefined()
    expect(cardOf(id).providerTaskId).toBeUndefined()
  })

  it('成片提交的载荷里是网关任务号 task_…,不是 cgt-(网关自己换)', async () => {
    const { submit } = mockApi()
    const [id] = useVideoWorkbenchStore.getState().addCards([{ prompt: '一只橘猫', model: 'cn-seedance-2.5' }])
    useVideoWorkbenchStore.setState((s) => ({
      cards: s.cards.map((c) =>
        c.id === id
          ? {
              ...c,
              draft: true,
              draftRun: true,
              status: 'succeeded' as const,
              taskId: 'task_draft',
              providerTaskId: 'cgt-20261118101131-i5x3m',
              startedAt: Date.now() - 1000,
            }
          : c,
      ),
    }))

    await useVideoWorkbenchStore.getState().finalizeDrafts([id])

    expect(submit.mock.calls[0][0]).toMatchObject({ model: 'cn-seedance-2.5', fromDraftTaskId: 'task_draft' })
  })
})

/** 一张已经成功的 apihk 2.5 样片卡;`billing` 是出样片那一刻用的钱包。 */
function addSucceededApihkDraftCard(billing: 'platform' | 'own-key'): string {
  const [id] = useVideoWorkbenchStore.getState().addCards([{ prompt: '一只橘猫', model: 'dreamina-seedance-2-5' }])
  useVideoWorkbenchStore.setState((s) => ({
    cards: s.cards.map((c) =>
      c.id === id
        ? { ...c, draft: true, draftRun: true, status: 'succeeded' as const, taskId: 'task_apihk_draft', billing, startedAt: Date.now() - 1000 }
        : c,
    ),
  }))
  return id
}

describe('apihk 的 2.5:样片出成片(两个钱包都行,但必须同一个钱包;成片 1080P / 4K,不能 720P)', () => {
  // 🧬 变异点:把 `draftBillings` 改回只有 platform,自填 Key 那条必红。
  it('自填 Key 的样片 → 自填 Key 出成片:载荷是 dreamina-seedance-2-5 + 1080p + own-key', async () => {
    const { submit } = mockApi()
    useQuotaStore.setState({ billingSource: 'own-key' })
    const id = addSucceededApihkDraftCard('own-key')

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '1080p')

    expect(res.started).toEqual([id])
    expect(submit.mock.calls[0][0]).toMatchObject({
      model: 'dreamina-seedance-2-5',
      fromDraftTaskId: 'task_apihk_draft',
      resolution: '1080p',
      finalResolution: '1080p',
      billing: 'own-key',
    })
    expect(cardOf(id)).toMatchObject({ draftFinalResolution: '1080p', fromDraftTaskId: 'task_apihk_draft' })
  })

  it('平台余额的样片 → 缺省 1080p', async () => {
    const { submit } = mockApi()
    const id = addSucceededApihkDraftCard('platform')
    await useVideoWorkbenchStore.getState().finalizeDrafts([id])
    expect(submit.mock.calls[0][0]).toMatchObject({ resolution: '1080p', billing: 'platform' })
  })

  it('4K 成片:未二次确认时被拦下要求确认;确认后提交 4k + 出样片的钱包', async () => {
    const { submit } = mockApi()
    useQuotaStore.setState({ billingSource: 'own-key' })
    const id = addSucceededApihkDraftCard('own-key')

    const held = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k')
    expect(held.started).toEqual([])
    expect(held.skipped[0].code).toBe(UHD_CONFIRM_REQUIRED)
    expect(submit).not.toHaveBeenCalled()

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k', { uhdConfirmed: true })
    expect(res.started).toEqual([id])
    expect(submit.mock.calls[0][0]).toMatchObject({
      model: 'dreamina-seedance-2-5',
      fromDraftTaskId: 'task_apihk_draft',
      resolution: '4k',
      finalResolution: '4k',
      billing: 'own-key',
    })
    expect(cardOf(id)).toMatchObject({ draftFinalResolution: '4k', fromDraftTaskId: 'task_apihk_draft' })
  })

  // 🧬 变异点:去掉「与样片同一个钱包」的校验,这条必红 —— 网关按「本人 + 同一上游」查样片,换钱包就是 task_origin_not_exist。
  it('样片是自填 Key 出的、现在切到平台余额:被拦,写明要同一个计费池', async () => {
    const { submit } = mockApi()
    useQuotaStore.setState({ billingSource: 'platform' })
    const id = addSucceededApihkDraftCard('own-key')

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '1080p')

    expect(res.started).toEqual([])
    expect(res.skipped[0].reason).toContain('同一个计费池')
    expect(submit).not.toHaveBeenCalled()
  })

  it('apihk 的 2.5 不能出 720P 成片:选 720p 被拦并写明只能 1080P / 4K', async () => {
    const { submit } = mockApi()
    const id = addSucceededApihkDraftCard('platform')

    const res = await useVideoWorkbenchStore.getState().finalizeDrafts([id], '720p')

    expect(res.started).toEqual([])
    expect(res.skipped[0].reason).toContain('1080P / 4K')
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('4K 成片这一轮的记录', () => {
  it('版本记录写 4k,并标明来自哪张样片', async () => {
    mockApi()
    const id = addSucceededDraftCard()
    await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k', { uhdConfirmed: true })

    expect(versionSpecOf(cardOf(id))).toMatchObject({ resolution: '4k', fromDraftTaskId: 'task_draft' })
  })

  it('旧成片(没有 draftFinalResolution)的版本记录仍是 1080p', () => {
    const [id] = useVideoWorkbenchStore.getState().addCards([{ prompt: 'x', model: '2.5' }])
    const old = { ...cardOf(id), fromDraftTaskId: 'task_old' }
    expect(versionSpecOf(old)).toMatchObject({ resolution: '1080p', fromDraftTaskId: 'task_old' })
  })

  it('下一次普通生成把「4K 成片」标记清掉', async () => {
    const { submit } = mockApi()
    const id = addSucceededDraftCard()
    await useVideoWorkbenchStore.getState().finalizeDrafts([id], '4k', { uhdConfirmed: true })
    // 成片出来以后用户改了提示词再点「重新生成」:卡片是终态才能再提交。
    useVideoWorkbenchStore.setState((s) => ({
      cards: s.cards.map((c) => (c.id === id ? { ...c, status: 'failed' as const } : c)),
    }))

    await useVideoWorkbenchStore.getState().startCards([id])

    expect(submit).toHaveBeenCalledTimes(2)
    expect(cardOf(id).fromDraftTaskId).toBeUndefined()
    expect(cardOf(id).draftFinalResolution).toBeUndefined()
  })
})
