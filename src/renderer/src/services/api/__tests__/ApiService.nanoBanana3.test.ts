import { describe, expect, it } from 'vitest'
import {
  ApiService,
  GEMINI_NB3_MIN_HEAVY_TIMEOUT_MS,
  GEMINI_NB3_MIN_NORMAL_TIMEOUT_MS,
  MASK_INPAINT_MODELS,
  extractImagesFromApiResponse,
  convertAlphaMaskPixelsToNb3Binary,
  isNanoBanana3HeavyTask,
  normalizeGeminiInlineMime,
  resolveGeminiNativeTimeoutMs,
} from '../ApiService'

type PrivateApiService = {
  buildGeminiNativePayload(o: Record<string, unknown>): any
}

describe('ApiService Nano Banana 3 (gemini-nano-banana-3)', () => {
  const service = new ApiService()
  const priv = service as unknown as PrivateApiService
  const cfg = service.getModelConfig('gemini-nano-banana-3')!

  it('configures gemini-native endpoint, 1K–8K resolutions, 14 ratios + auto, and mask/transparent capabilities', () => {
    expect(cfg).toBeDefined()
    expect(cfg.apiType).toBe('gemini-native')
    expect(cfg.vendor).toBe('google')
    expect(cfg.baseURL).toMatch(/\/v1beta\/models\/gemini-nano-banana-3:generateContent$/)
    expect(cfg.inlineRefImageAsBase64).toBe(true)
    expect(cfg.resolutions?.map((r) => r.key)).toEqual(['1K', '2K', '4K', '8K'])
    expect(cfg.defaultResolution).toBe('1K')
    for (const row of Object.values(cfg.resolutionMap ?? {})) {
      expect(Object.keys(row)).toEqual(['1K', '2K', '4K', '8K'])
    }
    expect(cfg.ratios?.map((r) => r.key).sort()).toEqual(
      ['auto', '1:1', '1:4', '4:1', '1:8', '8:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'].sort(),
    )
    expect(cfg.capabilities?.transparentBackgroundControl).toBe(true)
    expect(MASK_INPAINT_MODELS.has('gemini-nano-banana-3')).toBe(true)
    expect(cfg.price).toBeGreaterThan(0)
  })

  it('enforces timeouts >= 360s for normal requests and >= 900s for 8K / upscale / multi-layer / SVG / mask', () => {
    expect(GEMINI_NB3_MIN_NORMAL_TIMEOUT_MS).toBeGreaterThanOrEqual(360_000)
    expect(GEMINI_NB3_MIN_HEAVY_TIMEOUT_MS).toBeGreaterThanOrEqual(900_000)

    expect(resolveGeminiNativeTimeoutMs({ model: 'gemini-nano-banana-3', resolution: '1K' })).toBeGreaterThanOrEqual(360_000)
    expect(isNanoBanana3HeavyTask({ model: 'gemini-nano-banana-3', resolution: '1K' })).toBe(false)

    for (const heavy of [
      { model: 'gemini-nano-banana-3', resolution: '8K' },
      { model: 'gemini-nano-banana-3', maskImage: 'data:image/png;base64,AA==' },
      { model: 'gemini-nano-banana-3', modelParams: { nb3_task: 'UPSCALE' } },
      { model: 'gemini-nano-banana-3', modelParams: { nb3_task: 'SVG_LAYERING' } },
      { model: 'gemini-nano-banana-3', modelParams: { nb3_multi_layer: true } },
    ]) {
      expect(isNanoBanana3HeavyTask(heavy)).toBe(true)
      expect(resolveGeminiNativeTimeoutMs(heavy)).toBeGreaterThanOrEqual(900_000)
    }
  })

  it('normalizes image/jpg to image/jpeg, accepts the 5 allowed MIMEs, and rejects unsupported types', () => {
    expect(normalizeGeminiInlineMime('image/jpg')).toBe('image/jpeg')
    expect(normalizeGeminiInlineMime(' IMAGE/JPG ')).toBe('image/jpeg')
    for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']) {
      expect(normalizeGeminiInlineMime(mime)).toBe(mime)
    }
    expect(() => normalizeGeminiInlineMime('image/gif')).toThrow(/不支持图片格式/)
    expect(() => normalizeGeminiInlineMime('image/bmp')).toThrow(/不支持图片格式/)
  })

  it('explicitly sends imageSize (default 1K), omits aspectRatio on auto, and never emits imageOutputOptions', () => {
    const t2iDefault = priv.buildGeminiNativePayload({
      prompt: '赛博朋克猫',
      model: 'gemini-nano-banana-3',
      ratio: 'auto',
      modelConfig: cfg,
    })
    expect(t2iDefault.generationConfig.responseModalities).toEqual(['IMAGE'])
    expect(t2iDefault.generationConfig.imageConfig).toEqual({ imageSize: '1K' })
    expect(t2iDefault.generationConfig.imageConfig).not.toHaveProperty('aspectRatio')
    expect(t2iDefault.generationConfig.imageConfig).not.toHaveProperty('imageOutputOptions')

    const editPayload = priv.buildGeminiNativePayload({
      prompt: '换成雨夜霓虹背景',
      model: 'gemini-nano-banana-3',
      ratio: '16:9',
      resolution: '2K',
      referenceImages: ['data:image/jpg;base64,AAAA', 'data:image/webp;base64,BBBB'],
      modelConfig: cfg,
    })
    expect(editPayload.generationConfig.imageConfig).toEqual({ aspectRatio: '16:9', imageSize: '2K' })
    expect(editPayload.generationConfig.imageConfig).not.toHaveProperty('imageOutputOptions')

    // 1 个 text part + N 个 inline_data part，每段只能含其一
    const parts = editPayload.contents[0].parts
    expect(parts).toHaveLength(3)
    for (const p of parts) {
      expect(Object.keys(p)).toHaveLength(1)
    }
    expect(parts[0]).toEqual({ text: '生成图片：换成雨夜霓虹背景' })
    expect(parts[1]).toEqual({ inline_data: { mime_type: 'image/jpeg', data: 'AAAA' } })
    expect(parts[2]).toEqual({ inline_data: { mime_type: 'image/webp', data: 'BBBB' } })
  })

  it('supports transparent background without sending Vertex-only imageOutputOptions', () => {
    const payload = priv.buildGeminiNativePayload({
      prompt: '可爱猫咪贴纸',
      model: 'gemini-nano-banana-3',
      ratio: '1:1',
      resolution: '2K',
      transparentBackground: true,
      modelConfig: cfg,
    })
    expect(payload.generationConfig.imageConfig).toEqual({
      aspectRatio: '1:1',
      imageSize: '2K',
      background: 'TRANSPARENT',
    })
    expect(payload.generationConfig.imageConfig).not.toHaveProperty('imageOutputOptions')
  })

  it('supports UPSCALE mode (image-only part, no text/aspectRatio, rejects 1K or missing image)', () => {
    const payload = priv.buildGeminiNativePayload({
      prompt: '',
      model: 'gemini-nano-banana-3',
      ratio: '16:9',
      resolution: '4K',
      referenceImages: ['data:image/png;base64,BASE'],
      modelParams: { nb3_task: 'UPSCALE' },
      modelConfig: cfg,
    })
    expect(payload.contents[0].parts).toEqual([{ inline_data: { mime_type: 'image/png', data: 'BASE' } }])
    expect(payload.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { imageSize: '4K', task: 'UPSCALE' },
    })
    expect(payload.generationConfig.imageConfig).not.toHaveProperty('aspectRatio')
    expect(payload.generationConfig.imageConfig).not.toHaveProperty('imageOutputOptions')

    expect(() =>
      priv.buildGeminiNativePayload({
        prompt: '',
        model: 'gemini-nano-banana-3',
        resolution: '1K',
        referenceImages: ['data:image/png;base64,BASE'],
        modelParams: { nb3_task: 'UPSCALE' },
        modelConfig: cfg,
      }),
    ).toThrow(/2K \/ 4K \/ 8K/)

    expect(() =>
      priv.buildGeminiNativePayload({
        prompt: '',
        model: 'gemini-nano-banana-3',
        resolution: '2K',
        modelParams: { nb3_task: 'UPSCALE' },
        modelConfig: cfg,
      }),
    ).toThrow(/需要提供 1 张输入图片/)
  })

  it('supports SVG_LAYERING mode (TEXT+IMAGE modalities, 1K/2K only, optional thinkingConfig)', () => {
    const payload = priv.buildGeminiNativePayload({
      prompt: '扁平化山川矢量海报',
      model: 'gemini-nano-banana-3',
      ratio: '16:9',
      resolution: '2K',
      modelParams: { nb3_task: 'SVG_LAYERING', nb3_thinking_level: 'high' },
      modelConfig: cfg,
    })
    expect(payload.generationConfig).toEqual({
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '16:9', imageSize: '2K', task: 'SVG_LAYERING' },
      thinkingConfig: { thinkingLevel: 'high' },
    })

    expect(() =>
      priv.buildGeminiNativePayload({
        prompt: '矢量海报',
        model: 'gemini-nano-banana-3',
        resolution: '4K',
        modelParams: { nb3_task: 'SVG_LAYERING' },
        modelConfig: cfg,
      }),
    ).toThrow(/1K 或 2K/)
  })

  it('supports mask edit (BASE_IMAGE + PNG MASK + text, minimal generationConfig without imageConfig)', () => {
    const payload = priv.buildGeminiNativePayload({
      prompt: 'Remove the coffee mug and naturally fill the wooden table.',
      model: 'gemini-nano-banana-3',
      ratio: '16:9',
      resolution: '2K',
      referenceImages: ['data:image/jpg;base64,BASEDATA'],
      maskImage: 'data:image/png;base64,MASKDATA',
      modelParams: { nb3_thinking_level: 'low' },
      modelConfig: cfg,
    })
    expect(payload.contents[0].parts).toEqual([
      { inline_data: { mime_type: 'image/jpeg', data: 'BASEDATA' }, imageMetadata: { referenceType: 'BASE_IMAGE' } },
      { inline_data: { mime_type: 'image/png', data: 'MASKDATA' }, imageMetadata: { referenceType: 'MASK' } },
      { text: 'Remove the coffee mug and naturally fill the wooden table.' },
    ])
    expect(payload.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      thinkingConfig: { thinkingLevel: 'low' },
    })
    expect(payload.generationConfig).not.toHaveProperty('imageConfig')

    // Google Cloud 官方支持在 BASE_IMAGE + MASK 同轮附带额外无标注参考图（如注入指定商品/风格）
    const multiRefMask = priv.buildGeminiNativePayload({
      prompt: 'Replace the masked sneaker with the shoe from the reference image.',
      model: 'gemini-nano-banana-3',
      referenceImages: [
        'data:image/jpeg;base64,BASEDATA',
        'data:image/png;base64,PRODUCTREF',
      ],
      maskImage: 'data:image/png;base64,MASKDATA',
      modelConfig: cfg,
    })
    expect(multiRefMask.contents[0].parts).toEqual([
      { inline_data: { mime_type: 'image/jpeg', data: 'BASEDATA' }, imageMetadata: { referenceType: 'BASE_IMAGE' } },
      { inline_data: { mime_type: 'image/png', data: 'MASKDATA' }, imageMetadata: { referenceType: 'MASK' } },
      { inline_data: { mime_type: 'image/png', data: 'PRODUCTREF' } },
      { text: 'Replace the masked sneaker with the shoe from the reference image.' },
    ])

    expect(() =>
      priv.buildGeminiNativePayload({
        prompt: 'edit',
        model: 'gemini-nano-banana-3',
        referenceImages: ['data:image/png;base64,BASEDATA'],
        maskImage: 'data:image/jpeg;base64,NOTPNG',
        modelConfig: cfg,
      }),
    ).toThrow(/image\/png/)

    expect(() =>
      priv.buildGeminiNativePayload({
        prompt: 'edit',
        model: 'gemini-nano-banana-3',
        referenceImages: ['data:image/png;base64,BASEDATA'],
        maskImage: 'data:image/png;base64,MASKDATA',
        transparentBackground: true,
        modelConfig: cfg,
      }),
    ).toThrow(/透明背景/)
  })

  it('parses heterogeneous parts without hardcoded indices: skips thought parts, takes last non-thought inlineData with response mimeType', () => {
    const response = {
      candidates: [{
        content: {
          parts: [
            { text: 'thinking step', thought: true },
            { inlineData: { mimeType: 'image/png', data: 'THOUGHT_DRAFT' }, thought: true },
            { inlineData: { mimeType: 'image/png', data: 'INTERMEDIATE' } },
            { text: 'final caption' },
            { inlineData: { mimeType: 'image/jpeg', data: 'FINAL_JPEG' } },
            { inlineData: { mimeType: 'image/png', data: 'TRAILING_THOUGHT' }, thought: true },
          ],
        },
      }],
    }
    expect(extractImagesFromApiResponse(response)).toEqual(['data:image/jpeg;base64,FINAL_JPEG'])
  })

  it('preserves all non-thought layers in multi-layer mode and SVG + preview in SVG_LAYERING mode', async () => {
    const multiLayerResp = {
      candidates: [{
        content: {
          parts: [
            { inlineData: { mimeType: 'image/png', data: 'SKIP_ME' }, thought: true },
            { inlineData: { mimeType: 'image/jpeg', data: 'BG_LAYER' } },
            { inlineData: { mimeType: 'image/png', data: 'FG_LAYER_1' } },
            { inline_data: { mime_type: 'image/png', data: 'FG_LAYER_2' } },
          ],
        },
      }],
    }
    expect(extractImagesFromApiResponse(multiLayerResp, { preserveAllGeminiParts: true })).toEqual([
      'data:image/jpeg;base64,BG_LAYER',
      'data:image/png;base64,FG_LAYER_1',
      'data:image/png;base64,FG_LAYER_2',
    ])

    // parseResponse 在多层拆解下按 Google 官方规则把不透明 JPEG 背景排至 zIndex=0、RGBA PNG 前景排后
    const unorderedResp = new Response(
      JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { inlineData: { mimeType: 'image/png', data: 'FG_FIRST' } },
              { inlineData: { mimeType: 'image/jpeg', data: 'BG_LATER' } },
              { inlineData: { mimeType: 'image/png', data: 'FG_SECOND' } },
            ],
          },
        }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
    const parsed = await (priv as unknown as {
      parseResponse: (r: Response, c: unknown, ld: boolean, keepAll: boolean) => Promise<{
        success: boolean
        images?: string[]
        layers?: Array<{ url: string; zIndex: number; name?: string }>
      }>
    }).parseResponse(unorderedResp, cfg, false, true)
    expect(parsed.success).toBe(true)
    expect(parsed.images).toEqual([
      'data:image/jpeg;base64,BG_LATER',
      'data:image/png;base64,FG_FIRST',
      'data:image/png;base64,FG_SECOND',
    ])
    expect(parsed.layers).toEqual([
      { url: 'data:image/jpeg;base64,BG_LATER', mimeType: 'image/jpeg', zIndex: 0, name: '背景层' },
      { url: 'data:image/png;base64,FG_FIRST', mimeType: 'image/png', zIndex: 1, name: '前景层 1' },
      { url: 'data:image/png;base64,FG_SECOND', mimeType: 'image/png', zIndex: 2, name: '前景层 2' },
    ])

    const svgResp = {
      candidates: [{
        content: {
          parts: [
            { text: 'thinking', thought: true },
            { inlineData: { mimeType: 'image/png', data: 'PREVIEW_PNG' } },
            { inlineData: { mimeType: 'image/svg+xml', data: 'PHN2Zz48L3N2Zz4=' } },
          ],
        },
      }],
    }
    expect(extractImagesFromApiResponse(svgResp)).toEqual([
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:image/png;base64,PREVIEW_PNG',
    ])
  })

  it('converts lightbox alpha-cutout masks to NB3 opaque black/white binary masks while leaving opaque masks untouched', () => {
    // 像素 0: alpha=0（灯箱擦除区 → 白 255）；像素 1: alpha=255（保留区 → 黑 0）
    const alphaMask = new Uint8ClampedArray([120, 80, 40, 0, 200, 150, 100, 255])
    expect(convertAlphaMaskPixelsToNb3Binary(alphaMask)).toBe(true)
    expect(Array.from(alphaMask)).toEqual([255, 255, 255, 255, 0, 0, 0, 255])

    // 已经是不透明的黑白二值蒙版 → 原样不动
    const binaryMask = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255])
    expect(convertAlphaMaskPixelsToNb3Binary(binaryMask)).toBe(false)
    expect(Array.from(binaryMask)).toEqual([255, 255, 255, 255, 0, 0, 0, 255])
  })
})
