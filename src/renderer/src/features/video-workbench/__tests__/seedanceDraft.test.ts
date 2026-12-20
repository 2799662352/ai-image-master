// 工作台样片规则:开关何时生效、提交分辨率、「生成 1080P / 4K 成片」何时可点。

import { describe, expect, it } from 'vitest'
import { SEEDANCE_DRAFT_TTL_MS } from '../../../../../types/seedance'
import {
  draftFinalAvailability,
  draftFinalLabel,
  draftFinalResolutionOf,
  draftToggleAvailability,
  effectiveDraft,
  runResolution,
  submitResolution,
} from '../seedanceDraft'

describe('样片开关', () => {
  it('只有 2.5 生效;换到别的模型开关保留但不发', () => {
    expect(effectiveDraft({ draft: true, model: '2.5' })).toBe(true)
    expect(effectiveDraft({ draft: true, model: '2.0' })).toBe(false)
    expect(effectiveDraft({ model: '2.5' })).toBe(false)
  })

  it('2.5 Flash 没有样片:开关留着也不生效,提交分辨率照卡片、不被压成 480p', () => {
    expect(effectiveDraft({ draft: true, model: '2.5-flash' })).toBe(false)
    expect(submitResolution({ draft: true, model: '2.5-flash', resolution: '720p' })).toBe('720p')
    expect(draftToggleAvailability('2.5-flash', 'platform').available).toBe(false)
  })

  it('样片固定 480p,关掉后回到卡片设置', () => {
    expect(submitResolution({ draft: true, model: '2.5', resolution: '720p' })).toBe('480p')
    expect(submitResolution({ model: '2.5', resolution: '720p' })).toBe('720p')
  })

  it('自填 Key / 非 2.5 时开关置灰并说明原因', () => {
    expect(draftToggleAvailability('2.5', 'platform')).toEqual({ available: true })
    expect(draftToggleAvailability('2.5', 'own-key').reason).toContain('平台余额')
    expect(draftToggleAvailability('2.0', 'platform').reason).toContain('2.5')
  })

  it('已出片那一轮的实际分辨率:样片 480p、成片 1080p', () => {
    expect(runResolution({ draftRun: true, resolution: '720p' })).toBe('480p')
    expect(runResolution({ fromDraftTaskId: 'task_x', resolution: '720p' })).toBe('1080p')
    expect(runResolution({ resolution: '720p' })).toBe('720p')
  })

  it('样片升 4K 的那一轮实际分辨率是 4k;旧卡没有这个字段 = 1080p', () => {
    expect(runResolution({ fromDraftTaskId: 'task_x', draftFinalResolution: '4k', resolution: '720p' })).toBe('4k')
    expect(runResolution({ fromDraftTaskId: 'task_x', draftFinalResolution: '1080p', resolution: '720p' })).toBe('1080p')
    // 不是成片的卡,哪怕残留了这个字段也不能影响分辨率(样片 / 普通卡不看它)
    expect(runResolution({ draftRun: true, draftFinalResolution: '4k', resolution: '720p' })).toBe('480p')
    expect(runResolution({ draftFinalResolution: '4k', resolution: '720p' })).toBe('720p')
  })
})

describe('成片分辨率的取值', () => {
  it('认得 1080p / 4k;缺省与不认识的一律 1080p', () => {
    expect(draftFinalResolutionOf({ draftFinalResolution: '4k' })).toBe('4k')
    expect(draftFinalResolutionOf({ draftFinalResolution: '1080p' })).toBe('1080p')
    expect(draftFinalResolutionOf({})).toBe('1080p')
    expect(draftFinalResolutionOf({ draftFinalResolution: '720p' as never })).toBe('1080p')
  })

  it('成片选项的名字:大写 P、4K', () => {
    expect(draftFinalLabel('1080p')).toBe('1080P')
    expect(draftFinalLabel('4k')).toBe('4K')
  })
})

describe('生成 1080P / 4K 成片', () => {
  const now = 1_800_000_000_000
  const draft = { draftRun: true, status: 'succeeded' as const, taskId: 'task_x', startedAt: now - 1000 }

  it('成功的样片 + 平台余额 + 7 天内 → 可点', () => {
    expect(draftFinalAvailability(draft, 'platform', now)).toEqual({ show: true, enabled: true })
  })

  it('不是样片 / 还没成功 / 没有任务号 → 不出现', () => {
    expect(draftFinalAvailability({ ...draft, draftRun: undefined }, 'platform', now).show).toBe(false)
    expect(draftFinalAvailability({ ...draft, status: 'running' }, 'platform', now).show).toBe(false)
    expect(draftFinalAvailability({ ...draft, taskId: undefined }, 'platform', now).show).toBe(false)
  })

  it('超过 7 天置灰;切到自填 Key 置灰', () => {
    const old = { ...draft, startedAt: now - SEEDANCE_DRAFT_TTL_MS - 1 }
    const expired = draftFinalAvailability(old, 'platform', now)
    expect(expired.show && !expired.enabled && expired.reason).toContain('7 天')
    const ownKey = draftFinalAvailability(draft, 'own-key', now)
    expect(ownKey.show && !ownKey.enabled && ownKey.reason).toContain('平台余额')
  })
})

// ─── apihk 的 2.5(dreamina-seedance-2-5):样片两个钱包都开、成片 1080P / 4K(不能 720P) ───────────────

describe('apihk 2.5 的样片开关', () => {
  it('开关生效;2.0 系 / Flash 不生效,提交分辨率不被压成 480p', () => {
    expect(effectiveDraft({ draft: true, model: 'dreamina-seedance-2-5' })).toBe(true)
    expect(submitResolution({ draft: true, model: 'dreamina-seedance-2-5', resolution: '1080p' })).toBe('480p')
    for (const model of ['dreamina-seedance-2-0', 'dreamina-seedance-2-0-fast', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-5-flash'] as const) {
      expect(effectiveDraft({ draft: true, model }), model).toBe(false)
      expect(submitResolution({ draft: true, model, resolution: '720p' }), model).toBe('720p')
    }
  })

  // 🧬 变异点:把判据改回「只认平台余额」,自填 Key 那一行必红。
  it('两个钱包都可用;火山 2.5 的自填 Key 仍置灰', () => {
    expect(draftToggleAvailability('dreamina-seedance-2-5', 'platform')).toEqual({ available: true })
    expect(draftToggleAvailability('dreamina-seedance-2-5', 'own-key')).toEqual({ available: true })
    expect(draftToggleAvailability('2.5', 'own-key').available).toBe(false)
    expect(draftToggleAvailability('dreamina-seedance-2-0', 'platform').available).toBe(false)
  })
})

describe('apihk 2.5 的成片档位', () => {
  const now = 1_800_000_000_000
  const draft = {
    draftRun: true,
    status: 'succeeded' as const,
    taskId: 'task_x',
    startedAt: now - 1000,
    model: 'dreamina-seedance-2-5' as const,
  }

  it('1080P / 4K 是合法的成片档;720P 不在档位内 → 回落 1080P', () => {
    expect(draftFinalLabel('720p')).toBe('720P')
    expect(draftFinalLabel('4k')).toBe('4K')
    expect(draftFinalResolutionOf({ model: 'dreamina-seedance-2-5', draftFinalResolution: '4k' })).toBe('4k')
    expect(draftFinalResolutionOf({ model: 'dreamina-seedance-2-5', draftFinalResolution: '720p' })).toBe('1080p')
    expect(draftFinalResolutionOf({ model: '2.5', draftFinalResolution: '720p' })).toBe('1080p')
    // 缺省仍是 1080p
    expect(draftFinalResolutionOf({ model: 'dreamina-seedance-2-5' })).toBe('1080p')
  })

  it('这一轮实际分辨率:成片按所选档位(4k 也算,旧卡片遗留的 720p 自动回落 1080p)', () => {
    expect(runResolution({ fromDraftTaskId: 'task_x', draftFinalResolution: '4k', resolution: '480p', model: 'dreamina-seedance-2-5' })).toBe('4k')
    expect(runResolution({ fromDraftTaskId: 'task_x', draftFinalResolution: '720p', resolution: '480p', model: 'dreamina-seedance-2-5' })).toBe('1080p')
  })

  it('自填 Key 的样片在自填 Key 下可点;平台余额下置灰并要求同一个计费池', () => {
    expect(draftFinalAvailability({ ...draft, billing: 'own-key' }, 'own-key', now)).toEqual({ show: true, enabled: true })
    expect(draftFinalAvailability({ ...draft, billing: 'platform' }, 'platform', now)).toEqual({ show: true, enabled: true })
    const wrong = draftFinalAvailability({ ...draft, billing: 'own-key' }, 'platform', now)
    expect(wrong.show && !wrong.enabled && wrong.reason).toContain('同一个计费池')
  })

  it('老卡没有 billing 字段:不核对出样片的钱包,只看这个模型的钱包许不许', () => {
    expect(draftFinalAvailability(draft, 'own-key', now)).toEqual({ show: true, enabled: true })
    const volcano = draftFinalAvailability({ ...draft, model: '2.5' }, 'own-key', now)
    expect(volcano.show && !volcano.enabled && volcano.reason).toContain('平台余额')
  })
})

describe('可灵 4.5 Preview（kling45）样片模式：14 天有效期、两钱包开放、成片仅 1080P', () => {
  const now = 1_800_000_000_000
  const draft = {
    draftRun: true,
    status: 'succeeded' as const,
    taskId: 'task_k45',
    startedAt: now - 1000,
    model: 'kling45' as const,
  }

  it('两个钱包都开样片，分辨率锁定 480p', () => {
    expect(effectiveDraft({ draft: true, model: 'kling45' })).toBe(true)
    expect(submitResolution({ draft: true, model: 'kling45', resolution: '1080p' })).toBe('480p')
    expect(draftToggleAvailability('kling45', 'platform')).toEqual({ available: true })
    expect(draftToggleAvailability('kling45', 'own-key')).toEqual({ available: true })
  })

  it('10 天内仍可转成片，超过 14 天置灰并提示 14 天', () => {
    const day10 = { ...draft, startedAt: now - 10 * 24 * 60 * 60 * 1000 }
    expect(draftFinalAvailability(day10, 'platform', now)).toEqual({ show: true, enabled: true })
    const day15 = { ...draft, startedAt: now - 14 * 24 * 60 * 60 * 1000 - 1 }
    const expired = draftFinalAvailability(day15, 'platform', now)
    expect(expired.show && !expired.enabled && expired.reason).toContain('14 天')
  })

  it('成片必须与样片同一个计费池', () => {
    expect(draftFinalAvailability({ ...draft, billing: 'own-key' }, 'own-key', now)).toEqual({ show: true, enabled: true })
    const wrong = draftFinalAvailability({ ...draft, billing: 'own-key' }, 'platform', now)
    expect(wrong.show && !wrong.enabled && wrong.reason).toContain('同一个计费池')
  })
})
