// 计费估算单测 —— 口径 pin 自 seedance-openapi-ark-2026-07-22.md 文档 9.2/9.3。

import { describe, expect, it } from 'vitest'
import {
  type CostCardLike,
  estimateCostCny,
  estimateCostUsd,
  estimateTokenCost,
  formatCostParts,
  formatCostUsd,
  summarizeCostUsd,
  unitPriceCnyPerSecond,
  unitPriceUsd,
} from '../pricing'

describe('Seedance 2.6 按人民币刊例估算', () => {
  it.each([
    ['2.6', '720p', 70, 42], ['2.6', '1080p', 77, 46], ['2.6', '4k', 31, 19],
    ['2.6-flash', '720p', 49, 30], ['2.6-flash', '1080p', 55, 13],
  ] as const)('%s %s 有无参考视频分别计价', (model, resolution, noVideo, withVideo) => {
    expect(estimateTokenCost(model, resolution, false, 1_000_000)).toEqual({ currency: 'cny', amount: noVideo })
    expect(estimateTokenCost(model, resolution, true, 500_000)).toEqual({ currency: 'cny', amount: withVideo / 2 })
    expect(unitPriceUsd(model, resolution, false)).toBeNull()
  })

  it('人民币和美元分开汇总，未定价组合计入缺失数', () => {
    const task = { status: 'succeeded', completionTokens: 1_000_000, resolution: '720p' }
    const cards: CostCardLike[] = [
      { ...task, model: '2.5' }, { ...task, model: '2.6' },
      { ...task, model: '2.6-flash', resolution: '1080p' },
      { ...task, model: '2.6-flash', resolution: '4k' }, { ...task, model: '2.6', resolution: '480p' },
    ]
    expect(summarizeCostUsd(cards, (card) => card.model === '2.6-flash')).toEqual({
      usd: 10.7, cny: 83, counted: 3, unpriced: 2,
    })
  })
})

describe('unitPriceUsd(文档 9.2 价格表)', () => {
  it('2.0:标准档/1080p × 是否含视频', () => {
    expect(unitPriceUsd('2.0', '720p', false)).toBe(7.0)
    expect(unitPriceUsd('2.0', '480p', true)).toBe(4.3)
    expect(unitPriceUsd('2.0', '1080p', false)).toBe(7.7)
    expect(unitPriceUsd('2.0', '1080p', true)).toBe(4.7)
  })

  it('没有价目的档位一律 null,不拿标准档顶替(2.5 的 1080p / 4k、2.0 的 4k)', () => {
    // 2.5 平台余额新开了 1080p / 4k,但价目表(文档 9.2)里 2.5 只有标准档。
    // 拿 720p 的单价去估 4K,得出的是一个看似精确的错数 —— 宁可不显示。
    expect(unitPriceUsd('2.5', '720p', false)).toBe(10.7)
    expect(unitPriceUsd('2.5', '1080p', false)).toBeNull()
    expect(unitPriceUsd('2.5', '4k', false)).toBeNull()
    expect(unitPriceUsd('2.0', '4k', false)).toBeNull()
    expect(unitPriceUsd('2.0', '2k', true)).toBeNull()
  })

  it('2.5 Flash:标准档(480p/720p)× 是否含视频,没有 1080p / 4k 价目', () => {
    // 估算口径:文档 ¥46/M(含视频 ¥28/M),按 2.0 的 USD 对应值折(文档没给 USD)。展示时是「估算」。
    expect(unitPriceUsd('2.5-flash', '720p', false)).toBe(7.0)
    expect(unitPriceUsd('2.5-flash', '480p', false)).toBe(7.0)
    expect(unitPriceUsd('2.5-flash', '720p', true)).toBe(4.3)
    expect(unitPriceUsd('2.5-flash', '1080p', false)).toBeNull()
    expect(unitPriceUsd('2.5-flash', '4k', true)).toBeNull()
    // 不是 2.5 的价(10.7),也没有把 2.5 的价带歪
    expect(unitPriceUsd('2.5-flash', '720p', false)).not.toBe(unitPriceUsd('2.5', '720p', false))
    expect(unitPriceUsd('2.5', '720p', false)).toBe(10.7)
  })

  it('fast/mini 只有标准档;1080p 返回 null', () => {
    expect(unitPriceUsd('2.0-fast', '720p', false)).toBe(5.6)
    expect(unitPriceUsd('2.0-fast', '720p', true)).toBe(3.3)
    expect(unitPriceUsd('2.0-mini', '480p', false)).toBe(3.5)
    expect(unitPriceUsd('2.0-mini', '720p', true)).toBe(2.1)
    expect(unitPriceUsd('2.0-fast', '1080p', false)).toBeNull()
    expect(unitPriceUsd('2.0-mini', '1080p', true)).toBeNull()
  })

  /**
   * Roneyun-cn 与方舟刊例同价(生产 `/api/pricing` model_ratio 23 / 18.5 / 11.5 / 35 = ¥46 / 37 / 23 / 70
   * 每百万 token;含视频输入 28 / 22 / 14 / 42,见 new-api #203)。美元口径逐行等于火山同名模型。
   * 一次真实 cn-seedance-2.0-mini 任务(40594 token × 11.5 = 466831 额度)与此一致。
   *
   * 🧬 变异点:把任一 cn 行改成别的数(或改回「未公布」返回 null),这条必红。
   */
  it('Roneyun-cn 四个模型的单价与火山同名模型逐档相同', () => {
    const PAIRS = [
      ['cn-seedance-2.0', '2.0'],
      ['cn-seedance-2.0-fast', '2.0-fast'],
      ['cn-seedance-2.0-mini', '2.0-mini'],
      ['cn-seedance-2.5', '2.5'],
    ] as const
    for (const [cn, volc] of PAIRS) {
      for (const resolution of ['480p', '720p', '1080p', '2k', '4k']) {
        for (const hasVideo of [false, true]) {
          expect(unitPriceUsd(cn, resolution, hasVideo), `${cn} ${resolution} ${hasVideo ? '含' : '不含'}视频`).toBe(
            unitPriceUsd(volc, resolution, hasVideo),
          )
        }
      }
    }
    // 绝对值也钉一遍,免得两边一起被改歪时对照式断言还是绿的。
    expect(unitPriceUsd('cn-seedance-2.0-mini', '480p', false)).toBe(3.5)
    expect(unitPriceUsd('cn-seedance-2.5', '720p', true)).toBe(6.4)
    // 没有价目的档位同样返回 null,不拿标准档顶替。
    expect(unitPriceUsd('cn-seedance-2.5', '4k', false)).toBeNull()
    expect(unitPriceUsd('cn-seedance-2.0-fast', '1080p', false)).toBeNull()
  })

  /**
   * apihk 的价目(2026-11-30 用 apihk 账号只读读到,美元 / 百万 token;无参考视频 / 有参考视频):
   * 2.5 的 480–720p 10.7 / 6.4、1080p 11.7 / 7.0;2.5-flash 7 / 4.3;2.0 的 480–720p 7 / 4.3、1080p 7.7 / 4.7;
   * 2.0-fast 5.6 / 3.3;2.0-mini 3.5 / 2.1。2.0 的 4k apihk 只写了 4 / 2.4,疑似配错,所以这里**不出价**。
   *
   * 🧬 变异点:把任一 dreamina 行改成别的数,或给 2.0 补一个 4k 档,这条必红。
   */
  it('apihk:五个模型的单价照 apihk 价目,没价目的档位(2.0 的 4k、flash 的 1080p)返回 null', () => {
    expect(unitPriceUsd('dreamina-seedance-2-5', '720p', false)).toBe(10.7)
    expect(unitPriceUsd('dreamina-seedance-2-5', '480p', true)).toBe(6.4)
    expect(unitPriceUsd('dreamina-seedance-2-5', '1080p', false)).toBe(11.7)
    expect(unitPriceUsd('dreamina-seedance-2-5', '1080p', true)).toBe(7.0)
    expect(unitPriceUsd('dreamina-seedance-2-5-flash', '720p', false)).toBe(7.0)
    expect(unitPriceUsd('dreamina-seedance-2-5-flash', '480p', true)).toBe(4.3)
    expect(unitPriceUsd('dreamina-seedance-2-0', '720p', false)).toBe(7.0)
    expect(unitPriceUsd('dreamina-seedance-2-0', '1080p', false)).toBe(7.7)
    expect(unitPriceUsd('dreamina-seedance-2-0', '1080p', true)).toBe(4.7)
    expect(unitPriceUsd('dreamina-seedance-2-0-fast', '720p', false)).toBe(5.6)
    expect(unitPriceUsd('dreamina-seedance-2-0-fast', '480p', true)).toBe(3.3)
    expect(unitPriceUsd('dreamina-seedance-2-0-mini', '480p', false)).toBe(3.5)
    expect(unitPriceUsd('dreamina-seedance-2-0-mini', '720p', true)).toBe(2.1)
    // 没价目就是 null,不拿别的档顶替
    expect(unitPriceUsd('dreamina-seedance-2-0', '4k', false)).toBeNull()
    expect(unitPriceUsd('dreamina-seedance-2-5', '4k', false)).toBeNull()
    expect(unitPriceUsd('dreamina-seedance-2-5-flash', '1080p', false)).toBeNull()
    expect(unitPriceUsd('dreamina-seedance-2-0-fast', '1080p', false)).toBeNull()
  })

  it('apihk 的 2.0 家族与同名火山模型逐档相同;2.5 的标准档相同、只多一个 1080p 档', () => {
    const SAME = [
      ['dreamina-seedance-2-0', '2.0'],
      ['dreamina-seedance-2-0-fast', '2.0-fast'],
      ['dreamina-seedance-2-0-mini', '2.0-mini'],
    ] as const
    for (const [apihk, volc] of SAME) {
      for (const resolution of ['480p', '720p', '1080p', '2k', '4k']) {
        for (const hasVideo of [false, true]) {
          expect(unitPriceUsd(apihk, resolution, hasVideo), `${apihk} ${resolution} ${hasVideo}`).toBe(
            unitPriceUsd(volc, resolution, hasVideo),
          )
        }
      }
    }
    expect(unitPriceUsd('dreamina-seedance-2-5', '720p', false)).toBe(unitPriceUsd('2.5', '720p', false))
    expect(unitPriceUsd('2.5', '1080p', false)).toBeNull()
    expect(unitPriceUsd('dreamina-seedance-2-5', '1080p', false)).not.toBeNull()
  })
})

describe('estimateCostUsd(文档 9.3 示例)', () => {
  it('示例 1:fast 720p 无视频 10000 tokens = $0.056', () => {
    expect(estimateCostUsd('2.0-fast', '720p', false, 10_000)).toBeCloseTo(0.056, 6)
  })

  it('示例 2:2.0 1080p 含视频 10000 tokens = $0.047', () => {
    expect(estimateCostUsd('2.0', '1080p', true, 10_000)).toBeCloseTo(0.047, 6)
  })

  it('示例 3:mini 720p 无视频 10000 tokens = $0.035', () => {
    expect(estimateCostUsd('2.0-mini', '720p', false, 10_000)).toBeCloseTo(0.035, 6)
  })

  it('无 tokens / 未知组合返回 null', () => {
    expect(estimateCostUsd('2.0', '720p', false, undefined)).toBeNull()
    expect(estimateCostUsd('2.0', '720p', false, 0)).toBeNull()
    expect(estimateCostUsd('2.0-mini', '1080p', false, 10_000)).toBeNull()
  })
})

describe('formatCostUsd', () => {
  it('常规 3 位小数;极小值显示 <$0.001', () => {
    expect(formatCostUsd(0.056)).toBe('$0.056')
    expect(formatCostUsd(0.0004)).toBe('<$0.001')
  })
})

describe('按秒计费(万相)', () => {
  it('¥/秒 单价只对按秒计费的模型有值', () => {
    expect(unitPriceCnyPerSecond('wan3', '480p')).toBe(0.3)
    expect(unitPriceCnyPerSecond('wan3', '720p')).toBe(0.6)
    expect(unitPriceCnyPerSecond('wan3', '1080p')).toBe(1.2)
    expect(unitPriceCnyPerSecond('happywan', '480p')).toBe(0.3)
    expect(unitPriceCnyPerSecond('happywan', '720p')).toBe(0.6)
    expect(unitPriceCnyPerSecond('happywan', '1080p')).toBe(1.2)
    expect(unitPriceCnyPerSecond('happywan', '4k')).toBeNull()
    expect(unitPriceCnyPerSecond('happywan-prime', '480p')).toBeCloseTo(0.45)
    expect(unitPriceCnyPerSecond('happywan-prime', '720p')).toBeCloseTo(0.9)
    expect(unitPriceCnyPerSecond('happywan-prime', '1080p')).toBeCloseTo(1.8)
    expect(unitPriceCnyPerSecond('happywan-prime', '4k')).toBeNull()
    // 按 token 计费的模型走不到这条路。
    expect(unitPriceCnyPerSecond('2.0', '720p')).toBeNull()
    expect(unitPriceCnyPerSecond('wan3', '4k')).toBeNull()
  })

  it('深度捕捉按次收费 —— 既不是 token 价也不是每秒价,三条估价路都得是 null', () => {
    // 它和万相一样「不是 token 计费」,但不能因此被当成按秒:套万相的 ¥0.6/秒 会得出
    // 一个看似精确的错数。
    for (const res of ['480p', '720p', '1080p']) {
      expect(unitPriceCnyPerSecond('depth', res), res).toBeNull()
      expect(unitPriceUsd('depth', res, true), res).toBeNull()
      expect(estimateCostCny('depth', res, 12), res).toBeNull()
      expect(estimateCostUsd('depth', res, true, 123_456), res).toBeNull()
    }
  })

  it('费用 = 实际出片秒数 × 单价', () => {
    expect(estimateCostCny('wan3', '720p', 5)).toBeCloseTo(3.0, 6)
    expect(estimateCostCny('wan3', '480p', 10)).toBeCloseTo(3.0, 6)
  })

  it('没有秒数就算不出 —— 绝不拿用户选的时长凑数', () => {
    // 智能时长(-1)时用户选的那个数和真出了多少秒根本不是一回事。
    expect(estimateCostCny('wan3', '720p', undefined)).toBeNull()
    expect(estimateCostCny('wan3', '720p', 0)).toBeNull()
  })

  it('两种货币并列显示,不相加', () => {
    // 相加就得写死汇率,等于把今天的汇率冻进代码而没人会记得它过期。
    expect(formatCostParts(0.056, 3)).toBe('$0.056 + ¥3.00')
    expect(formatCostParts(0.056, 0)).toBe('$0.056')
    expect(formatCostParts(0, 3)).toBe('¥3.00')
    expect(formatCostParts(0, 0)).toBeNull()
  })
})

describe('summarizeCostUsd(跨卡汇总)', () => {
  const card = (patch: Partial<CostCardLike> = {}): CostCardLike => ({
    model: '2.0-fast',
    resolution: '720p',
    status: 'succeeded',
    completionTokens: 10_000,
    ...patch,
  })
  const noVideo = () => false

  it('把能定价的卡加起来,并与单卡口径一致', () => {
    const s = summarizeCostUsd([card(), card(), card()], noVideo)
    expect(s.counted).toBe(3)
    expect(s.unpriced).toBe(0)
    // 单卡 $0.056 × 3
    expect(s.usd).toBeCloseTo(0.056 * 3, 6)
  })

  it('万相按秒计入 cny,不污染 usd,也不算「估不出」', () => {
    // 万相压根不回传 token。若不先走按秒那条路,它会被记成「已出片但估不出价」,
    // 而它其实算得出来 —— 用户会看到一个凭空的「N 张未计入」。
    const s = summarizeCostUsd(
      [card({ model: 'wan3', resolution: '720p', completionTokens: undefined, billedSeconds: 5 })],
      noVideo,
    )
    expect(s.cny).toBeCloseTo(3.0, 6)
    expect(s.usd).toBe(0)
    expect(s.counted).toBe(1)
    expect(s.unpriced).toBe(0)
  })

  it('两种计费口径可以同时存在于一个看板', () => {
    const s = summarizeCostUsd(
      [card(), card({ model: 'wan3', resolution: '480p', completionTokens: undefined, billedSeconds: 10 })],
      noVideo,
    )
    expect(s.usd).toBeCloseTo(0.056, 6)
    expect(s.cny).toBeCloseTo(3.0, 6)
    expect(s.counted).toBe(2)
  })

  it('万相出了片却没回传秒数 —— 如实记成估不出,不装作没花钱', () => {
    const s = summarizeCostUsd(
      [card({ model: 'wan3', completionTokens: undefined, billedSeconds: undefined })],
      noVideo,
    )
    expect(s.unpriced).toBe(1)
    expect(s.cny).toBe(0)
  })

  it('hasVideoInput 走调用方注入 —— 含视频输入单价更低', () => {
    const cards = [card()]
    const without = summarizeCostUsd(cards, () => false).usd
    const withVideo = summarizeCostUsd(cards, () => true).usd
    expect(withVideo).toBeLessThan(without)
    expect(withVideo).toBeCloseTo(0.033, 6)
  })

  it('未跑的卡不计入,也不算「算不出」', () => {
    const s = summarizeCostUsd(
      [
        card({ status: 'draft', completionTokens: undefined }),
        card({ status: 'queued', completionTokens: undefined }),
        card({ status: 'running', completionTokens: undefined }),
      ],
      noVideo,
    )
    expect(s).toEqual({ usd: 0, cny: 0, counted: 0, unpriced: 0 })
  })

  it('出了片但没回传 tokens → 记进 unpriced(钱花了,算不出)', () => {
    const s = summarizeCostUsd([card({ completionTokens: undefined })], noVideo)
    expect(s.counted).toBe(0)
    expect(s.unpriced).toBe(1)
  })

  it('价目表没有的组合(mini + 1080p)→ 记进 unpriced 而不是当成 0', () => {
    const s = summarizeCostUsd([card({ model: '2.0-mini', resolution: '1080p' })], noVideo)
    expect(s.usd).toBe(0)
    expect(s.counted).toBe(0)
    expect(s.unpriced).toBe(1)
  })

  it('失败但有 tokens 的卡照算 —— running 阶段失败上游仍计费', () => {
    const s = summarizeCostUsd([card({ status: 'failed' })], noVideo)
    expect(s.counted).toBe(1)
    expect(s.usd).toBeCloseTo(0.056, 6)
  })

  it('样片升 4K 的成片按 4k 估(价目表没有 → unpriced),不套卡片上 720p 的标准价', () => {
    const s = summarizeCostUsd(
      [card({ model: '2.5', resolution: '720p', fromDraftTaskId: 'task_d', draftFinalResolution: '4k' })],
      noVideo,
    )
    expect(s.usd).toBe(0)
    expect(s.counted).toBe(0)
    expect(s.unpriced).toBe(1)
  })

  it('样片(480p)仍按标准档估,与卡片设置的分辨率无关', () => {
    const s = summarizeCostUsd([card({ model: '2.5', resolution: '4k', draftRun: true })], noVideo)
    expect(s.counted).toBe(1)
    expect(s.unpriced).toBe(0)
    // 10000 tokens × $10.7/M(2.5 无视频标准档)
    expect(s.usd).toBeCloseTo(0.107, 6)
  })

  it('空列表返回全零', () => {
    expect(summarizeCostUsd([], noVideo)).toEqual({ usd: 0, cny: 0, counted: 0, unpriced: 0 })
  })

  // 锁求值顺序:算不出价的卡不许问 hasVideoInput。生产侧判定已是 O(1),但这条
  // 纪律防的是以后有人再塞回重型推导 —— 草稿占绝大多数,热路径不该为它们买单。
  it('算不出价的卡不调 hasVideoInput —— 草稿占绝大多数,这是热路径', () => {
    const asked: string[] = []
    const spy = (c: CostCardLike & { id?: string }): boolean => {
      asked.push(c.id ?? '?')
      return false
    }
    summarizeCostUsd(
      [
        { ...card({ status: 'draft', completionTokens: undefined }), id: 'draft' },
        { ...card({ completionTokens: undefined }), id: 'no-tokens' },
        { ...card(), id: 'priceable' },
      ],
      spy,
    )
    expect(asked).toEqual(['priceable'])
  })

  it('混合场景:合计只覆盖可定价部分,unpriced 如实计数', () => {
    const s = summarizeCostUsd(
      [
        card(),                                                   // 可定价
        card({ model: '2.0-mini', resolution: '1080p' }),          // 无单价
        card({ completionTokens: undefined }),                     // 出片无 tokens
        card({ status: 'draft', completionTokens: undefined }),     // 没跑
      ],
      noVideo,
    )
    expect(s.counted).toBe(1)
    expect(s.unpriced).toBe(2)
    expect(s.usd).toBeCloseTo(0.056, 6)
  })
})
