import { describe, expect, it, vi } from 'vitest'
import type { ZodTypeAny } from 'zod'
import { registerImageTools } from '../imageTools'
import { ImageTaskManager } from '../imageTaskRegistry'
import {
  GPT_IMAGE_26_PARAM_SPECS,
  NANO_BANANA_3_PARAM_SPECS,
  TENCENT_IMAGE_26_PARAM_SPECS,
  NOVELAI_V5_PARAM_SPECS,
  YOUCHUAN_V8_PARAM_SPECS,
  QWEN_IMAGE_35_PARAM_SPECS,
} from '../../../../shared/imageModelParams'

type Handler = (params: Record<string, unknown>) => Promise<{ content: Array<Record<string, unknown>> }>
type Captured = {
  name: string
  config: { description: string; inputSchema: ZodTypeAny }
  handler: Handler
}

function capture(routerResult: unknown = { ok: true }): { tools: Captured[]; server: any; router: any } {
  const tools: Captured[] = []
  const server = {
    registerTool: (name: string, config: Captured['config'], handler: Handler) => {
      tools.push({ name, config, handler })
    },
  }
  const router = { call: vi.fn(async () => routerResult) }
  return { tools, server, router }
}

describe('registerImageTools / generate_image schema', () => {
  it('registers generate_image with a zod inputSchema', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const tool = tools.find((t) => t.name === 'generate_image')
    expect(tool).toBeDefined()
    expect(tool!.config.inputSchema).toBeDefined()
  })

  it('accepts the 3-axis params: prompt + ratio + resolution + quality', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    const result = schema.safeParse({
      prompt: 'a cat',
      ratio: '16:9',
      resolution: '2K',
      quality: 'high',
    })
    expect(result.success).toBe(true)
  })

  it('accepts every gpt-image-2-vip ratio exposed by the UI dropdown', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    const ratios = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '5:4', '4:5']
    for (const ratio of ratios) {
      expect(schema.safeParse({ prompt: 'a cat', ratio }).success, ratio).toBe(true)
    }
  })

  it('rejects ratios outside the gpt-image-2-vip UI dropdown', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: 'a cat', ratio: '2:1' }).success).toBe(false)
  })

  it('accepts a bare prompt (all else optional)', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: 'a cat' }).success).toBe(true)
  })

  it('rejects an empty prompt', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: '' }).success).toBe(false)
  })

  it('accepts an empty prompt ONLY with layerDecomposition (that is the auto-split-everything mode)', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema

    // 上游把「缺席的 prompt」当自动全拆；一句「图层分离」就该走这条路
    expect(schema.safeParse({ prompt: '', layerDecomposition: true }).success).toBe(true)
    expect(schema.safeParse({ prompt: '   ', layerDecomposition: true }).success).toBe(true)
    // 拆分之外空 prompt 依然拒绝：放行只会烧一张图的钱换一张随机图
    expect(schema.safeParse({ prompt: '', layerDecomposition: false }).success).toBe(false)
    expect(schema.safeParse({ prompt: '   ' }).success).toBe(false)
  })

  it('keeps a zod object shape after the conditional-prompt refinement (the SDK needs .shape)', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    // registerTool 把 inputSchema 交给 standardSchemaToJsonSchema 生成 tools/list 的
    // JSON Schema；refine 若把 ZodObject 降级成 ZodEffects，工具会在握手时就废掉。
    expect(schema.shape).toBeDefined()
    expect(Object.keys(schema.shape)).toContain('layerDecomposition')
  })

  it('rejects a non-boolean layerDecomposition', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: 'x', layerDecomposition: 'yes' }).success).toBe(false)
  })

  it('rejects out-of-enum resolution and quality', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: 'x', resolution: '8K' }).success).toBe(true)
    expect(schema.safeParse({ prompt: 'x', resolution: '16K' }).success).toBe(false)
    expect(schema.safeParse({ prompt: 'x', quality: 'ultra' }).success).toBe(false)
    expect(schema.safeParse({ prompt: 'x', quality: 'xhigh' }).success).toBe(true)
    expect(schema.safeParse({ prompt: 'x', quality: 'max' }).success).toBe(true)
  })

  it('accepts a boolean transparentBackground on both generate_image and generate_images', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const single = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(single.safeParse({ prompt: 'sticker', model: 'gpt-image-2.5-flare', transparentBackground: true }).success).toBe(true)
    expect(single.safeParse({ prompt: 'sticker', transparentBackground: 'yes' }).success).toBe(false)
    expect(Object.keys(single.shape)).toContain('transparentBackground')

    const batch = tools.find((t) => t.name === 'generate_images')!.config.inputSchema
    expect(batch.safeParse({ prompts: ['a', 'b'], transparentBackground: true }).success).toBe(true)
    expect(batch.safeParse({ prompts: ['a', 'b'], transparentBackground: 1 }).success).toBe(false)
  })

  // 局部重绘遮罩(P3c)。语义按 OpenAI /v1/images/edits 的 `mask`:带 alpha 的 PNG,alpha=0 =
  // 可重绘,尺寸必须与第一张参考图一致。工具层只校验形状,渠道/参考图约束由 ApiService 早失败。
  it('accepts a string maskImage on generate_image and documents the alpha semantics', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const single = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(Object.keys(single.shape)).toContain('maskImage')
    expect(
      single.safeParse({ prompt: 'remove the cup', model: 'gpt-image-2.5-sunburst', referenceImages: ['C:/x/a.png'], maskImage: 'C:/x/a.mask.png' }).success,
    ).toBe(true)
    expect(single.safeParse({ prompt: 'x', maskImage: 42 }).success).toBe(false)
    const desc = (single.shape.maskImage as { description?: string }).description ?? ''
    expect(desc).toMatch(/alpha/i)
    expect(desc).toMatch(/referenceImages/)
  })

  // 腾讯 2.6 的 mask 于 2026-11-06、apiyi 官转 2.6 于 2026-11-09 实测可用(见 ApiService.MASK_INPAINT_MODELS):
  // 工具说明必须点名它们,且 `model` 说明里不能再留「2.6 没有 maskImage」,否则 agent 会照字面跳回别的渠道。
  // 为了压在 Codex 的 16 KB schema 预算内,2.5 / 2.6 两代用大括号简写(`{2.5,2.6}`),这里钉住简写。
  it('documents that 2.6 (腾讯 and 官转) supports maskImage in both maskImage and model descriptions', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const single = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    const maskDesc = (single.shape.maskImage as { description?: string }).description ?? ''
    expect(maskDesc).toContain('gpt-image-{2.5,2.6}-{flare,sunburst}')
    expect(maskDesc).toContain('custom-model-og-v{2.5,2.6}-{f,s}')
    const modelDesc = (single.shape.model as { description?: string }).description ?? ''
    expect(modelDesc).toContain('custom-model-og-v2.6-f / -s')
    expect(modelDesc).toMatch(/~4x 2\.5 tokens; same abilities/)
    expect(modelDesc).toContain('gpt-image-2.6-flare / -sunburst')
    expect(modelDesc).not.toMatch(/no maskImage/i)
  })

  // apiyi 官转 2.6(2026-11-09 接入):选择器与 MCP 同源,agent 必须能传这两个 id。
  it('accepts the apiyi 官转 2.6 channels as `model` overrides', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const single = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    for (const model of ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
      expect(single.safeParse({ prompt: 'x', model, transparentBackground: true, quality: 'xhigh' }).success, model).toBe(true)
    }
  })

  it('accepts the selectable model channels (vip / image2 官方 / 腾讯 / 万相 / nano2 / seedream 5.0 pro) and rejects others', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const genSchema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    for (const model of [
      'gpt-image-2-vip',
      'gpt-image-2',
      'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst',
      'gpt-image-2.5-all',
      'custom-imagemodel-gt',
      'wan2.7-image-pro',
      'gemini-3.1-flash-image',
      'gemini-nano-banana-2.1',
      'gemini-nano-banana-3',
      'youchuan-v8.2',
      'youchuan-v8.2-turbo',
      'doubao-seedream-5-0-pro-260628',
      'doubao-seedream-5-5-261028',
      'dola-seedream-5-5-261028',
    ]) {
      expect(genSchema.safeParse({ prompt: 'x', model }).success, model).toBe(true)
    }
    // 5.5 必须带完整日期后缀;控制台页面上的短名调不通(会 404)
    expect(genSchema.safeParse({ prompt: 'x', model: 'doubao-seedream-5-5' }).success).toBe(false)
    expect(genSchema.safeParse({ prompt: 'x', model: 'gpt-image-2-all' }).success).toBe(false)
    expect(genSchema.safeParse({ prompt: 'x', model: 'gpt-image-2.5-vip' }).success).toBe(false)

    const batchSchema = tools.find((t) => t.name === 'generate_images')!.config.inputSchema
    expect(batchSchema.safeParse({ prompts: ['a', 'b'], model: 'wan2.7-image-pro' }).success).toBe(true)
    expect(batchSchema.safeParse({ prompts: ['a', 'b'], model: 'nope' }).success).toBe(false)
  })

  it('百度智能云只允许 bd-seedream-5.5，单张和批量均可传 1.5K', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    for (const name of ['generate_image', 'generate_images']) {
      const schema = tools.find((t) => t.name === name)!.config.inputSchema
      const input = name === 'generate_image' ? { prompt: 'x' } : { prompts: ['x', 'y'] }
      expect(schema.safeParse({ ...input, model: 'bd-seedream-5.5', resolution: '1.5K' }).success).toBe(true)
      expect(schema.safeParse({ ...input, model: 'bd-seedream-5.0-pro' }).success).toBe(false)
      expect((schema.shape.model as { description?: string }).description).toContain('bd-seedream-5.5 = 百度智能云')
    }
  })

  describe('悠船 modelParams', () => {
    function schemas() {
      const { tools, server, router } = capture()
      registerImageTools(server, router)
      return {
        single: tools.find((t) => t.name === 'generate_image')!.config.inputSchema,
        batch: tools.find((t) => t.name === 'generate_images')!.config.inputSchema,
      }
    }
    const withParams = (modelParams: unknown) => ({ prompt: 'x', model: 'youchuan-v8.2', modelParams })

    it('schema 的键就是共享参数表的键(悠船 + NovelAI + 2.6 官转 + 腾讯 2.6 GIF/SVG 的并集;单一事实来源,加参数不会漏一边)', () => {
      const { single, batch } = schemas()
      for (const schema of [single, batch]) {
        const field = schema.shape.modelParams as { unwrap: () => { shape: Record<string, unknown> } }
        expect(Object.keys(field.unwrap().shape).sort()).toEqual(
          [
            ...new Set(
              [
                ...YOUCHUAN_V8_PARAM_SPECS,
                ...NOVELAI_V5_PARAM_SPECS,
                ...GPT_IMAGE_26_PARAM_SPECS,
                ...TENCENT_IMAGE_26_PARAM_SPECS,
                ...NANO_BANANA_3_PARAM_SPECS,
                ...QWEN_IMAGE_35_PARAM_SPECS,
              ].map((s) => s.key),
            ),
          ].sort(),
        )
      }
    })

    it('腾讯 2.6 的 SVG 推理强度:单张与批量都收 none / low,越界被拒;说明点名腾讯两条型号与 svg_effort', () => {
      const { single, batch } = schemas()
      for (const schema of [single, batch]) {
        const body = (modelParams: unknown) =>
          'prompts' in schema.shape
            ? { prompts: ['a', 'b'], model: 'custom-model-og-v2.6-s', modelParams }
            : { prompt: 'x', model: 'custom-model-og-v2.6-s', modelParams }
        expect(schema.safeParse(body({ output_format: 'svg', svg_effort: 'none' })).success).toBe(true)
        expect(schema.safeParse(body({ output_format: 'svg', svg_effort: 'low' })).success).toBe(true)
        expect(schema.safeParse(body({ output_format: 'svg', svg_effort: 'medium' })).success).toBe(false)
        expect(schema.safeParse(body({ output_format: 'gif', frame_count: 8, frame_duration_ms: 100 })).success).toBe(true)
      }
      const desc = (single.shape.modelParams as { description?: string }).description ?? ''
      expect(desc).toContain('custom-model-og-v2.6-f')
      expect(desc).toContain('svg_effort')
      expect(desc).toContain('svg_model')
      const modelDesc = (single.shape.model as { description?: string }).description ?? ''
      // GIF / SVG 不再是 apiyi 两条的「唯一通道」:腾讯 2.6 也能出。
      expect(modelDesc).not.toMatch(/the ONLY channels for GIF/)
      expect(modelDesc).toMatch(/same abilities; GIF \/ SVG/)
    })

    it('GIF / SVG 参数:单张与批量都收,说明点名只有 2.6(官转 / 腾讯)可用,越界 / 未知值被拒', () => {
      const { single, batch } = schemas()
      const ok = { output_format: 'gif', frame_count: 8, frame_duration_ms: 100 }
      const withModel = (modelParams: unknown) => ({ prompt: 'x', model: 'gpt-image-2.6-flare', modelParams })
      for (const schema of [single, batch]) {
        const body = (modelParams: unknown) =>
          'prompts' in schema.shape ? { prompts: ['a', 'b'], model: 'gpt-image-2.6-flare', modelParams } : withModel(modelParams)
        expect(schema.safeParse(body(ok)).success).toBe(true)
        expect(schema.safeParse(body({ output_format: 'svg', svg_model: 'gpt-4.1-mini' })).success).toBe(true)
        expect(schema.safeParse(body({ output_format: 'webm' })).success).toBe(false)
        expect(schema.safeParse(body({ frame_count: 1 })).success).toBe(false)
        expect(schema.safeParse(body({ frame_count: 17 })).success).toBe(false)
        expect(schema.safeParse(body({ frame_count: 16 })).success).toBe(true)
        expect(schema.safeParse(body({ frame_duration_ms: 10 })).success).toBe(false)
        expect(schema.safeParse(body({ svg_model: 'made-up-writer' })).success).toBe(false)
      }
      const desc = (single.shape.modelParams as { description?: string }).description ?? ''
      expect(desc).toMatch(/GIF \/ SVG/)
      expect(desc).toContain('gpt-image-2.6-flare')
      expect(desc).toMatch(/other models REJECT/)
    })

    it('不传 / 传空对象都合法 —— 默认一个都不用设', () => {
      const { single, batch } = schemas()
      expect(single.safeParse({ prompt: 'x', model: 'youchuan-v8.2' }).success).toBe(true)
      expect(single.safeParse(withParams({})).success).toBe(true)
      expect(batch.safeParse({ prompts: ['a', 'b'], model: 'youchuan-v8.2-turbo' }).success).toBe(true)
    })

    it('接受全部合法旋钮(单张与批量都有)', () => {
      const { single, batch } = schemas()
      const full = {
        hd: false,
        quality: '4',
        chaos: 30,
        stylize: 500,
        raw: true,
        iw: 1.5,
        sref: ['https://example.com/a.png'],
        sw: 200,
        sv: 6,
        seed: 42,
        no: 'text, watermark',
      }
      expect(single.safeParse(withParams(full)).success).toBe(true)
      expect(batch.safeParse({ prompts: ['a', 'b'], model: 'youchuan-v8.2', modelParams: full }).success).toBe(true)
      // 数字档位:模型常把 quality 传成数字,一个引号不该让它被退回
      expect(single.safeParse(withParams({ quality: 4 })).success).toBe(true)
    })

    it('越界 / 类型错 / 不认识的键一律在 agent 一侧就拒掉', () => {
      const { single, batch } = schemas()
      const bad: unknown[] = [
        { chaos: 101 },
        { chaos: -1 },
        { chaos: 1.5 },
        { stylize: 1001 },
        { iw: 3.5 },
        { sw: 1001 },
        { quality: '2' },
        { sv: 5 },
        { seed: -1 },
        { raw: 'yes' },
        { hd: 'false' },
        { no: 'x'.repeat(501) },
        { sref: Array.from({ length: 21 }, (_, i) => `https://e.com/${i}.png`) },
        { sref: 'https://e.com/a.png' },
        // strictObject:写错键名(stylise)直接报错,而不是静默忽略后白出一张图
        { stylise: 100 },
        // 版本 / 速度只由模型名决定,不能当旋钮传
        { version: '7' },
        { turbo: true },
      ]
      for (const modelParams of bad) {
        expect(single.safeParse(withParams(modelParams)).success, JSON.stringify(modelParams)).toBe(false)
      }
      expect(batch.safeParse({ prompts: ['a', 'b'], model: 'youchuan-v8.2', modelParams: { chaos: 500 } }).success).toBe(false)
    })

    it('说明文案把「默认别设、用户明说才设」放前面,并写清不会截断、4 张只计一次费', () => {
      const { single } = schemas()
      const desc = (single.shape.modelParams as { description?: string }).description ?? ''
      expect(desc).toMatch(/LEAVE THIS OUT/)
      expect(desc).toMatch(/explicitly asks/)
      expect(desc).toMatch(/REJECTED/)
      expect(desc).toMatch(/4 images/)
    })

    it('modelParams 原样转发给渲染层(单张)', async () => {
      const { tools, server, manager } = captureAsync()
      const router = autoRouter(manager, () => ({
        status: 'succeeded',
        result: { ok: true, count: 4, model: 'youchuan-v8.2', paths: [] },
      }))
      registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

      await getHandler(tools, 'generate_image')({
        prompt: 'neon street',
        model: 'youchuan-v8.2',
        modelParams: { chaos: 30, hd: false },
      })

      expect(router.call).toHaveBeenCalledWith(
        'generate_image',
        expect.objectContaining({ model: 'youchuan-v8.2', modelParams: { chaos: 30, hd: false } }),
        undefined,
      )
    })

    it('modelParams 原样转发给渲染层(批量)', async () => {
      const { tools, server, manager } = captureAsync()
      const router = autoRouter(manager, () => ({
        status: 'succeeded',
        result: { successes: [], failures: [], savedPaths: [] },
      }))
      registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

      await getHandler(tools, 'generate_images')({
        prompts: ['a', 'b'],
        model: 'youchuan-v8.2-turbo',
        modelParams: { stylize: 800 },
      })

      expect(router.call).toHaveBeenCalledWith(
        'generate_images',
        expect.objectContaining({ model: 'youchuan-v8.2-turbo', modelParams: { stylize: 800 } }),
        undefined,
      )
    })
  })

  it('accepts count 1–12 for wan2.7 组图 and rejects out-of-range / non-int', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    expect(schema.safeParse({ prompt: 'x', model: 'wan2.7-image-pro', count: 1 }).success).toBe(true)
    expect(schema.safeParse({ prompt: 'x', model: 'wan2.7-image-pro', count: 12 }).success).toBe(true)
    expect(schema.safeParse({ prompt: 'x', count: 0 }).success).toBe(false)
    expect(schema.safeParse({ prompt: 'x', count: 13 }).success).toBe(false)
    expect(schema.safeParse({ prompt: 'x', count: 2.5 }).success).toBe(false)
  })

  it('registers generate_images for batch image fan-out', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const tool = tools.find((t) => t.name === 'generate_images')
    expect(tool).toBeDefined()
    expect(tool!.config.inputSchema.safeParse({
      prompts: ['cat one', 'cat two'],
      ratio: '21:9',
      resolution: '2K',
      quality: 'high',
    }).success).toBe(true)
  })

  it('accepts 9–20 prompts in one batch and rejects more than 20', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const schema = tools.find((t) => t.name === 'generate_images')!.config.inputSchema

    expect(schema.safeParse({ prompts: Array.from({ length: 9 }, (_, i) => `shot ${i + 1}`) }).success).toBe(true)
    expect(schema.safeParse({ prompts: Array.from({ length: 20 }, (_, i) => `shot ${i + 1}`) }).success).toBe(true)
    expect(schema.safeParse({ prompts: Array.from({ length: 21 }, (_, i) => `shot ${i + 1}`) }).success).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Async (broadcast-driven) handler tests
//
// The render runs in the RENDERER. Main: create task → `router.call` KICKS the
// renderer (it acks immediately) → renderer broadcasts a terminal
// `image:task-update` → main applies it. Tests simulate that renderer by having
// the mocked `router.call` settle the task (via manager.applyUpdate) on the
// `__taskId` it received — exactly the real ack→render→broadcast sequence.
// ---------------------------------------------------------------------------

type Outcome = { status: 'succeeded' | 'failed'; result?: unknown; error?: string } | null

function captureAsync(): { tools: Captured[]; server: any; manager: ImageTaskManager } {
  const tools: Captured[] = []
  const server = {
    registerTool: (name: string, config: Captured['config'], handler: Handler) => {
      tools.push({ name, config, handler })
    },
  }
  return { tools, server, manager: new ImageTaskManager() }
}

/**
 * A router whose `call` mimics the renderer: it acks instantly and (when `plan`
 * returns an outcome) broadcasts that terminal update back on the next
 * microtask. Return `null` from `plan` to leave the task "running" (forces the
 * STILL RUNNING handoff path).
 */
function autoRouter(
  manager: ImageTaskManager,
  plan: (name: string, params: Record<string, unknown>) => Outcome,
): { call: ReturnType<typeof vi.fn> } {
  return {
    call: vi.fn(async (name: string, params: Record<string, unknown>) => {
      const taskId = String(params.__taskId)
      const kind: 'single' | 'batch' = name === 'generate_images' ? 'batch' : 'single'
      const outcome = plan(name, params)
      if (outcome) queueMicrotask(() => manager.applyUpdate({ taskId, kind, ...outcome }))
      return { accepted: true, taskId }
    }),
  }
}

function getHandler(tools: Captured[], name: string): Handler {
  return tools.find((t) => t.name === name)!.handler
}

describe('generate_image (kick + budget + DONE/handoff)', () => {
  it('forwards count to the renderer generate_image call (enables wan2.7 enable_sequential)', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 4, model: 'wan2.7-image-pro', paths: [] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    await getHandler(tools, 'generate_image')({ prompt: '同一只猫的四季', model: 'wan2.7-image-pro', count: 4 })

    expect(router.call).toHaveBeenCalledWith(
      'generate_image',
      expect.objectContaining({ model: 'wan2.7-image-pro', count: 4 }),
      undefined,
    )
  })

  it('forwards layerDecomposition (and an empty auto-split prompt) to the renderer untouched', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 3, model: 'doubao-seedream-5-0-pro-260628', paths: [] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    await getHandler(tools, 'generate_image')({
      prompt: '',
      model: 'doubao-seedream-5-0-pro-260628',
      referenceImages: ['C:\\shot.png'],
      layerDecomposition: true,
    })

    expect(router.call).toHaveBeenCalledWith(
      'generate_image',
      expect.objectContaining({
        layerDecomposition: true,
        prompt: '',
        referenceImages: ['C:\\shot.png'],
      }),
      undefined,
    )
  })

  it('emits a resource_link per saved path (codex-native generate→save→read parity)', async () => {
    const winPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\deadbeef.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 42, paths: [winPath] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })

    expect(content[0].type).toBe('text')
    expect(content[0].text).toContain('"historyId":42')
    const link = content.find((c) => c.type === 'resource_link')
    expect(link).toBeDefined()
    expect(link!.uri).toMatch(/^file:\/\/\//)
    expect(link!.uri).toContain('deadbeef.png')
    expect(link!.name).toBe('deadbeef.png')
    expect(link!.mimeType).toBe('image/png')
  })

  it('resource_link 的 mimeType 跟着落盘后缀走:GIF 动图 / SVG 矢量图不再被标成 image/png', async () => {
    const cases: Array<[string, string]> = [
      ['C:\\u\\agent\\uploads\\a.gif', 'image/gif'],
      ['C:\\u\\agent\\uploads\\a.svg', 'image/svg+xml'],
      ['C:\\u\\agent\\uploads\\a.SVG', 'image/svg+xml'],
      ['C:\\u\\agent\\uploads\\a.webp', 'image/webp'],
      ['C:\\u\\agent\\uploads\\a.png', 'image/png'],
    ]
    for (const [winPath, expected] of cases) {
      const { tools, server, manager } = captureAsync()
      const router = autoRouter(manager, () => ({
        status: 'succeeded',
        result: { ok: true, count: 1, model: 'gpt-image-2.6-flare', historyId: 1, paths: [winPath] },
      }))
      registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })
      const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })
      const link = content.find((c) => c.type === 'resource_link')
      expect(link?.mimeType, winPath).toBe(expected)
    }
  })

  it('text banner names the saved folder, lists paths, and forbids history/fs hunts', async () => {
    const winPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\deadbeef.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 42, paths: [winPath] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })
    const text = content[0].text as string

    expect(text).toContain('generate_image DONE')
    expect(text).toContain('C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads')
    expect(text).toContain(winPath)
    expect(text).toMatch(/do not run query_history/i)
    expect(text).toMatch(/do not search the filesystem/i)
    expect(text).toContain('"historyId":42')
    expect(text).toContain('"dir":')
    expect(text.length).toBeLessThan(2000)
  })

  it('returns only the text summary when no paths were saved', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', paths: [] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })

    expect(content).toHaveLength(1)
    expect(content[0].type).toBe('text')
  })

  it('reports a clean DONE (not an error) when persistence is still pending in the background', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: null, paths: [], persistencePending: true },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })
    const text = content[0].text as string

    expect(text).toContain('generate_image DONE')
    expect(text).toMatch(/still finishing in the background/i)
    expect(text).toMatch(/do not retry/i)
    expect(text).toContain('query_history')
    expect(text).toContain('"persistencePending":true')
  })

  it('returns ✅ DONE directly when the render finishes within the budget', async () => {
    const winPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\fast.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 7, paths: [winPath] },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a cat' })
    const text = content[0].text as string
    expect(text).toContain('generate_image DONE')
    expect(text).toContain(winPath)
    expect(content.find((c) => c.type === 'resource_link')).toBeDefined()
  })

  it('hands off ⏳ STILL RUNNING + taskId when the render exceeds the budget', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null) // renderer acks but never broadcasts
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 10 })

    const { content } = await getHandler(tools, 'generate_image')({ prompt: 'a slow cat' })
    const text = content[0].text as string
    expect(text).toContain('generate_image STILL RUNNING')
    expect(text).toMatch(/check_image_task/)
    expect(text).toMatch(/do not resubmit generate_image/i)
    const taskId = JSON.parse(text.split('\n').pop() as string).taskId as string
    expect(typeof taskId).toBe('string')
    expect(taskId.length).toBeGreaterThan(0)

    // Still running until the renderer broadcasts a terminal update.
    expect(manager.get(taskId)!.status).toBe('running')
    manager.applyUpdate({ taskId, kind: 'single', status: 'succeeded', result: { ok: true, count: 1, paths: [] } })
    expect(manager.get(taskId)!.status).toBe('succeeded')
  })

  it('throws (tool error) when the render fails within the budget', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({ status: 'failed', error: 'upstream 500' }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    await expect(getHandler(tools, 'generate_image')({ prompt: 'boom' })).rejects.toThrow('upstream 500')
  })

  it('fails the task immediately when the renderer never even acks (router.call rejects)', async () => {
    const { tools, server, manager } = captureAsync()
    const router = { call: vi.fn(async () => { throw new Error('renderer gone') }) }
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    await expect(getHandler(tools, 'generate_image')({ prompt: 'x' })).rejects.toThrow('renderer gone')
  })
})

describe('generate_images (single kick + combined banner)', () => {
  it('kicks the renderer ONCE with the prompts and returns one combined DONE banner', async () => {
    const paths = [
      'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\cat-1.png',
      'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\cat-2.png',
      'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\cat-3.png',
    ]
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: {
        successes: paths.map((p, i) => ({ ok: true, count: 1, model: 'gpt-image-2-vip', historyId: i + 10, paths: [p] })),
        failures: [],
        savedPaths: paths,
      },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_images')({ prompts: ['cat one', 'cat two', 'cat three'], ratio: '1:1' })

    expect(router.call).toHaveBeenCalledTimes(1)
    expect(router.call).toHaveBeenCalledWith(
      'generate_images',
      expect.objectContaining({ prompts: ['cat one', 'cat two', 'cat three'] }),
      undefined,
    )
    const text = content[0].text as string
    expect(text).toContain('generate_images DONE — 3/3 image(s) generated')
    expect(text).toContain(paths[0])
    expect(text).toContain(paths[1])
    expect(text).toContain(paths[2])
    // 交付优先 + 上下文保护:先一句话交付,QA 需要看图时最多 1 张代表图。
    expect(text).toMatch(/send the user a one-line delivery message NOW/i)
    expect(text).toMatch(/Do NOT batch-open these files with view_image/i)
    expect(content.filter((c) => c.type === 'resource_link')).toHaveLength(3)
  })

  it('stays DONE when some saves are pending; lists available paths + notes the rest', async () => {
    const savedPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\cat-1.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => ({
      status: 'succeeded',
      result: {
        successes: [
          { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 10, paths: [savedPath] },
          { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: null, paths: [], persistencePending: true },
        ],
        failures: [],
        savedPaths: [savedPath],
      },
    }))
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 5_000 })

    const { content } = await getHandler(tools, 'generate_images')({ prompts: ['cat one', 'cat two'] })
    const text = content[0].text as string

    expect(text).toContain('generate_images DONE — 2/2 image(s) generated')
    expect(text).toContain(savedPath)
    expect(text).toMatch(/1 file save\(s\) are still finishing in the background/i)
    expect(text).toMatch(/do not retry/i)
    expect(text).not.toMatch(/Do NOT run query_history and do NOT search the filesystem/i)
  })

  it('hands off ⏳ STILL RUNNING + a batch taskId when the batch exceeds the budget', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null)
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 10 })

    const { content } = await getHandler(tools, 'generate_images')({ prompts: ['cat one', 'cat two'] })
    const text = content[0].text as string
    expect(text).toContain('generate_images STILL RUNNING')
    expect(text).toMatch(/check_image_task/)
    expect(text).toMatch(/do not resubmit generate_images/i)

    const taskId = JSON.parse(text.split('\n').pop() as string).taskId as string
    expect(manager.get(taskId)!.kind).toBe('batch')
    expect(manager.get(taskId)!.status).toBe('running')
  })
})

describe('check_image_task (fallback poller over the image task table)', () => {
  it('returns an unknown-task banner for an id the table never had', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null)
    registerImageTools(server, router as any, { manager, checkLongPollMs: 10 })
    const check = getHandler(tools, 'check_image_task')

    const { content } = await check({ taskId: 'nope-not-real' })
    const text = content[0].text as string
    expect(text).toContain('unknown taskId')
    expect(text).toContain('"status":"unknown"')
  })

  it('long-polls RUNNING while in flight, then DONE after the render settles', async () => {
    const winPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\slow.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null) // never auto-settles
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 10, checkLongPollMs: 10 })
    const gen = getHandler(tools, 'generate_image')
    const check = getHandler(tools, 'check_image_task')

    const handoff = await gen({ prompt: 'slow' })
    const taskId = JSON.parse((handoff.content[0].text as string).split('\n').pop() as string).taskId as string

    const running = await check({ taskId })
    expect(running.content[0].text).toContain('check_image_task — still rendering')

    // The renderer broadcasts completion → next check returns DONE + the path.
    manager.applyUpdate({
      taskId,
      kind: 'single',
      status: 'succeeded',
      result: { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 9, paths: [winPath] },
    })
    const done = await check({ taskId })
    const text = done.content[0].text as string
    expect(text).toContain('generate_image DONE')
    expect(text).toContain(winPath)
    expect(done.content.find((c) => c.type === 'resource_link')).toBeDefined()
  })

  it('returns the combined batch banner once a handed-off batch settles', async () => {
    const p1 = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\b-1.png'
    const p2 = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\b-2.png'
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null)
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 10, checkLongPollMs: 1000 })
    const gen = getHandler(tools, 'generate_images')
    const check = getHandler(tools, 'check_image_task')

    const handoff = await gen({ prompts: ['cat one', 'cat two'] })
    const taskId = JSON.parse((handoff.content[0].text as string).split('\n').pop() as string).taskId as string

    setTimeout(
      () =>
        manager.applyUpdate({
          taskId,
          kind: 'batch',
          status: 'succeeded',
          result: {
            successes: [
              { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 11, paths: [p1] },
              { ok: true, count: 1, model: 'gpt-image-2-vip', historyId: 12, paths: [p2] },
            ],
            failures: [],
            savedPaths: [p1, p2],
          },
        }),
      5,
    )

    const { content } = await check({ taskId })
    const text = content[0].text as string
    expect(text).toContain('generate_images DONE — 2/2 image(s) generated')
    expect(text).toContain(p1)
    expect(text).toContain(p2)
    expect(content.filter((c) => c.type === 'resource_link')).toHaveLength(2)
  })

  it('returns a FAILED banner (not a throw) when the tracked render failed', async () => {
    const { tools, server, manager } = captureAsync()
    const router = autoRouter(manager, () => null)
    registerImageTools(server, router as any, { manager, blockingBudgetMs: 10, checkLongPollMs: 10 })
    const gen = getHandler(tools, 'generate_image')
    const check = getHandler(tools, 'check_image_task')

    const handoff = await gen({ prompt: 'willfail' })
    const taskId = JSON.parse((handoff.content[0].text as string).split('\n').pop() as string).taskId as string

    manager.applyUpdate({ taskId, kind: 'single', status: 'failed', error: 'content policy' })
    const { content } = await check({ taskId })
    const text = content[0].text as string
    expect(text).toContain('generate_image FAILED')
    expect(text).toContain('content policy')
    expect(text).toContain('"ok":false')
  })

  it('accepts Nano Banana 3 14 aspect ratios (including 1:4 / 4:1 / 1:8 / 8:1) and empty prompt for UPSCALE', () => {
    const { tools, server, router } = capture()
    registerImageTools(server, router)
    const singleSchema = tools.find((t) => t.name === 'generate_image')!.config.inputSchema
    const batchSchema = tools.find((t) => t.name === 'generate_images')!.config.inputSchema
    for (const ratio of ['1:4', '4:1', '1:8', '8:1']) {
      expect(singleSchema.safeParse({ prompt: 'banner', model: 'gemini-nano-banana-3', ratio }).success).toBe(true)
      expect(batchSchema.safeParse({ prompts: ['banner 1', 'banner 2'], model: 'gemini-nano-banana-3', ratio }).success).toBe(true)
    }
    expect(
      singleSchema.safeParse({
        prompt: '',
        model: 'gemini-nano-banana-3',
        resolution: '4K',
        modelParams: { nb3_task: 'UPSCALE' },
      }).success,
    ).toBe(true)
    expect(singleSchema.safeParse({ prompt: '', model: 'gemini-nano-banana-3' }).success).toBe(false)
  })
})
