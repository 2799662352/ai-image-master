import { describe, it, expect } from 'vitest'
import { ApiService } from '../ApiService'
import { groupModelsByVendor } from '../modelVendors'

/**
 * apihk 线路的 Seedream 5.5(`dola-seedream-5-5-261028`,2026-12-01 接入)。
 *
 * 与火山那条 5.5(`doubao-seedream-5-5-261028`)是**两条路**:
 * - 网关上它是普通 OpenAI 型渠道,请求体原样转给 apihk,没有火山适配器替它改写;
 * - 网关按请求计价并**拒绝**算不了价的请求:`n > 1`、图层拆分、组图、超过 10 张参考图;
 * - 参考图按顶层 `image` 的张数计费(每张一份)。
 *
 * 所以这里钉的是「发出去的请求体网关算得了价」:单图、`image` 一张发字符串 / 多张发数组、
 * 不发 `images`、不发图层拆分、超过 10 张在本地就报错。
 *
 * ⚠️ 没验证(不要在这里当成事实):`image` 发数组(≥2 张参考图)上游收不收。
 */
const DOLA = 'dola-seedream-5-5-261028'
const ARK_55 = 'doubao-seedream-5-5-261028'

describe('ApiService apihk Seedream 5.5 model config', () => {
  const service = new ApiService()
  const cfg = service.getModelConfig(DOLA)!

  it('is registered as an image-generation model pinned to the Miau site', () => {
    expect(cfg).toBeDefined()
    expect(cfg.apiType).toBe('image-generation')
    expect(cfg.sizeStrategy).toBe('seedream')
    expect(cfg.baseURL).toContain('/v1/images/generations')
    expect(cfg.requiredSiteKey).toBe(service.getModelConfig(ARK_55)!.requiredSiteKey)
  })

  it('keeps the name exactly as on apihk (no translated / shortened display name)', () => {
    expect(cfg.name).toBe(DOLA)
  })

  it('offers only 1K/2K and defaults to 2K, with the same pixel table as the Ark 5.5', () => {
    expect(cfg.resolutions?.map((r) => r.key)).toEqual(['1K', '2K'])
    expect(cfg.defaultResolution).toBe('2K')
    expect(cfg.resolutionMap).toEqual(service.getModelConfig(ARK_55)!.resolutionMap)
    expect(cfg.ratios?.map((r) => r.key)).toEqual(service.getModelConfig(ARK_55)!.ratios?.map((r) => r.key))
  })

  it('every 1K size lands in the cheap tier and every 2K size in the expensive one', () => {
    // 网关的分档边界:像素积 ≤ 2,610,000 是低价档。界面上「1K 便宜、2K 贵」这句话靠这张表成立。
    const pixels = (size: string) => size.split('x').map(Number).reduce((a, b) => a * b, 1)
    const table = cfg.resolutionMap as Record<string, Record<string, string>>
    const ratios = Object.keys(table)
    expect(ratios.length).toBeGreaterThanOrEqual(10)
    for (const ratio of ratios) {
      expect(pixels(table[ratio]['1K']), `${ratio} 1K`).toBeLessThanOrEqual(2_610_000)
      expect(pixels(table[ratio]['2K']), `${ratio} 2K`).toBeGreaterThan(2_610_000)
    }
  })

  it('is single-output only (the gateway refuses n > 1 on this model)', () => {
    expect(cfg.capabilities?.maxOutputs).toBe(1)
    expect(cfg.capabilities?.multipleImages).toBe(false)
    expect(cfg.defaultParams?.sequential_image_generation).toBeUndefined()
    expect(cfg.defaultParams?.stream).toBeUndefined()
  })

  it('takes reference images (cap 10) but does NOT offer layer decomposition', () => {
    expect(cfg.capabilities?.referenceImage).toBe(true)
    expect(cfg.capabilities?.imageEdit).toBe(true)
    expect(cfg.capabilities?.maxReferenceImages).toBe(10)
    expect(cfg.capabilities?.arkNativeBody).toBe(true)
    // 网关对拆分请求直接拒(上游按层计费,没接);这个位要是开了,图层分离入口就会把人引到一次必败的请求上。
    expect(cfg.capabilities?.layerDecomposition).toBeUndefined()
  })

  it('sits right after the Ark 5.5 in the model list', () => {
    const keys = Object.keys(service.getAllModels())
    expect(keys.indexOf(DOLA)).toBe(keys.indexOf(ARK_55) + 1)
  })

  it('gets its own first-level group named apihk, right after Seedream', () => {
    const groups = groupModelsByVendor(service.getAllModels())
    const names = groups.map((g) => g.meta.name)
    expect(names.indexOf('apihk')).toBe(names.indexOf('Seedream') + 1)
    expect(groups.find((g) => g.vendorKey === 'apihk')?.models.map((m) => m.key)).toEqual([DOLA])
    // 火山那条 5.5 留在 Seedream 组,没被挪走
    expect(groups.find((g) => g.vendorKey === 'bytedance')?.models.map((m) => m.key)).toContain(ARK_55)
    expect(groups.find((g) => g.vendorKey === 'bytedance')?.models.map((m) => m.key)).not.toContain(DOLA)
  })
})

describe('ApiService apihk Seedream 5.5 request payload', () => {
  const service = new ApiService()
  const cfg = new ApiService().getModelConfig(DOLA)!

  function build(options: Record<string, unknown>) {
    return (service as any).buildOpenAIPayload({
      model: DOLA,
      modelConfig: cfg,
      count: 1,
      ...options,
    })
  }

  const refs = (n: number) => Array.from({ length: n }, (_, i) => `https://cos.example.com/ref-${i + 1}.png`)

  it('builds a text-to-image payload with the apihk model id, a pixel size and no reference keys', () => {
    const payload = build({ prompt: '写实城市夜景', ratio: '16:9', resolution: '2K' })
    expect(payload.model).toBe(DOLA)
    expect(payload.prompt).toBe('写实城市夜景')
    expect(payload.size).toBe('2560x1440')
    expect(payload.n).toBe(1)
    expect('image' in payload).toBe(false)
    expect('images' in payload).toBe(false)
    expect(payload.parameters).toBeUndefined()
    expect(payload.input).toBeUndefined()
  })

  it('carries watermark:false and response_format itself (no adaptor fills them on this route)', () => {
    const payload = build({ prompt: 'a', ratio: '1:1', resolution: '1K' })
    expect(payload.watermark).toBe(false)
    expect(payload.response_format).toBe('url')
  })

  it('never sends the keys the gateway refuses to price', () => {
    for (const payload of [
      build({ prompt: 'a', ratio: '1:1', resolution: '2K' }),
      build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(3), count: 4 }),
    ]) {
      expect(payload.n).toBe(1)
      expect('sequential_image_generation' in payload).toBe(false)
      expect('sequential_image_generation_options' in payload).toBe(false)
      expect('layer_decomposition' in payload).toBe(false)
      expect('layer_decomposition_options' in payload).toBe(false)
      expect('images' in payload).toBe(false)
    }
  })

  it('sends one reference as a string and several as an ARRAY under `image` — never `images`', () => {
    const single = build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(1) })
    expect(single.image).toBe(refs(1)[0])
    expect('images' in single).toBe(false)

    // 网关按 `image` 的张数收参考图费:两张就得是长度 2 的数组。发成「image 第一张 + images 全部」
    // (火山那条的写法)会只计一张、上游也只看得到第一张。
    const two = build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(2) })
    expect(two.image).toEqual(refs(2))
    expect('images' in two).toBe(false)

    const ten = build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(10) })
    expect(ten.image).toEqual(refs(10))
    expect(ten.image).toHaveLength(10)
  })

  it('keeps the reference order (position is identity: 图 N 绑定角色 N)', () => {
    const ordered = ['https://cos.example.com/b.png', 'https://cos.example.com/a.png', 'https://cos.example.com/c.png']
    expect(build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: ordered }).image).toEqual(ordered)
  })

  it('rejects an 11th reference image locally instead of trimming or letting the gateway refuse', () => {
    expect(() => build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(11) })).toThrow(
      /最多支持 10 张参考图.*11 张/,
    )
    // 恰好 10 张不报错(边界)
    expect(() => build({ prompt: 'a', ratio: '1:1', resolution: '2K', referenceImages: refs(10) })).not.toThrow()
  })

  it('clamps count to 1 and an unsupported 4K to the 2K default', () => {
    expect(build({ prompt: 'a', ratio: '1:1', resolution: '2K', count: 4 }).n).toBe(1)
    expect(build({ prompt: 'a', ratio: '16:9', resolution: '4K' }).size).toBe('2560x1440')
  })

  it('does NOT inline COS/URL reference images into base64 (URL 直传给上游)', async () => {
    const { wantsInlineBase64ForModel } = await import('../../../utils/refImageStrategy')
    expect(wantsInlineBase64ForModel(cfg)).toBe(false)
  })

  it('leaves the Ark 5.5 request shape alone (image + images, no watermark key)', () => {
    const arkCfg = service.getModelConfig(ARK_55)!
    const payload = (service as any).buildOpenAIPayload({
      model: ARK_55,
      modelConfig: arkCfg,
      count: 1,
      prompt: 'a',
      ratio: '1:1',
      resolution: '2K',
      referenceImages: refs(2),
    })
    expect(payload.image).toBe(refs(2)[0])
    expect(payload.images).toEqual(refs(2))
    expect('watermark' in payload).toBe(false)
    expect('response_format' in payload).toBe(false)
  })
})
