import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_IMAGE_CHANNEL_ID,
  DEFAULT_LAYER_SPLIT_CHANNEL_ID,
  IMAGE_CHANNEL_IDS,
  IMAGE_CHANNELS,
  LAYER_SPLIT_CHANNEL_IDS,
  findImageChannel,
  isMiauOnlyChannel,
  isSelectableImageChannel,
  resolveImageChannel,
  resolveLayerSplitChannel,
} from '../imageChannels'

describe('imageChannels registry', () => {
  it('defaults to 腾讯 GPT Image 2.6 Sunburst (product decision 2026-11-06)', () => {
    expect(DEFAULT_IMAGE_CHANNEL_ID).toBe('custom-model-og-v2.6-s')
    expect(findImageChannel(DEFAULT_IMAGE_CHANNEL_ID)).toBeDefined()
    expect(isMiauOnlyChannel(DEFAULT_IMAGE_CHANNEL_ID)).toBe(true)
  })

  it('lists channels in the requested order: SD5 → SD5.5 → apihk 5.5 → 百度智能云 5.5 → 腾讯 ×6 → Nano2 → Nano2.1 → Nano3 → Wan2.7 → Qwen3.5 → Qwen3 → 悠船 ×2 → NovelAI ×4 → Image 2.6 官转 ×2 → Image 2.5 ×3 → Image2 官方 → VIP', () => {
    expect(IMAGE_CHANNELS.map((c) => c.id)).toEqual([
      'doubao-seedream-5-0-pro-260628',
      // 2026-11-16 接入,同系列紧跟 5.0 Pro
      'doubao-seedream-5-5-261028',
      // 2026-12-01 接入:apihk 线路的 5.5,紧跟火山那条
      'dola-seedream-5-5-261028',
      'bd-seedream-5.5',
      'custom-imagemodel-gt',
      'custom-model-og-v2',
      // 同一条 og-image 渠道上的 2.5 Flare / Sunburst,紧挨着 image2 fast 摆
      'custom-model-og-v2.5-f',
      'custom-model-og-v2.5-s',
      // 2.6 Flare / Sunburst 紧跟 2.5(同一条渠道,价格更高;Sunburst 是默认渠道)
      'custom-model-og-v2.6-f',
      'custom-model-og-v2.6-s',
      'gemini-3.1-flash-image',
      'gemini-nano-banana-2.1',
      'gemini-nano-banana-3',
      'wan2.7-image-pro',
      'qwen-image-3.5',
      'qwen-image-3.0-pro',
      'youchuan-v8.2',
      'youchuan-v8.2-turbo',
      'nai-diffusion-5-full',
      'nai-diffusion-5-curated',
      'nai-diffusion-4-5-full',
      'nai-diffusion-4-5-curated',
      // apiyi 官转 2.6(2026-11-09 接入),排在 2.5 官转之前
      'gpt-image-2.6-flare',
      'gpt-image-2.6-sunburst',
      'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst',
      'gpt-image-2.5-all',
      'gpt-image-2',
      'gpt-image-2-vip',
    ])
  })

  it('NovelAI 四个渠道都是网关代理的(Miau 专属)', () => {
    for (const id of [
      'nai-diffusion-5-full',
      'nai-diffusion-5-curated',
      'nai-diffusion-4-5-full',
      'nai-diffusion-4-5-curated',
    ]) {
      expect(isMiauOnlyChannel(id), id).toBe(true)
      expect(isSelectableImageChannel(id), id).toBe(true)
    }
  })

  it('marks only the gateway-proxied channels as Miau-only', () => {
    expect(isMiauOnlyChannel('youchuan-v8.2')).toBe(true)
    expect(isMiauOnlyChannel('youchuan-v8.2-turbo')).toBe(true)
    expect(isMiauOnlyChannel('custom-imagemodel-gt')).toBe(true)
    expect(isMiauOnlyChannel('custom-model-og-v2.5-f')).toBe(true)
    expect(isMiauOnlyChannel('custom-model-og-v2.5-s')).toBe(true)
    expect(isMiauOnlyChannel('custom-model-og-v2.6-f')).toBe(true)
    expect(isMiauOnlyChannel('custom-model-og-v2.6-s')).toBe(true)
    expect(isMiauOnlyChannel('wan2.7-image-pro')).toBe(true)
    expect(isMiauOnlyChannel('doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(isMiauOnlyChannel('gpt-image-2.5-flare')).toBe(false)
    expect(isMiauOnlyChannel('gpt-image-2.5-sunburst')).toBe(false)
    expect(isMiauOnlyChannel('gpt-image-2.5-all')).toBe(false)
    expect(isMiauOnlyChannel('gemini-3.1-flash-image')).toBe(false)
    expect(isMiauOnlyChannel('gemini-nano-banana-2.1')).toBe(false)
  })

  it('resolves the Seedream 5.0 Pro channel as selectable', () => {
    expect(isSelectableImageChannel('doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(resolveImageChannel('doubao-seedream-5-0-pro-260628')).toBe('doubao-seedream-5-0-pro-260628')
  })

  it('resolves the Seedream 5.5 channel as selectable and Miau-only', () => {
    expect(isSelectableImageChannel('doubao-seedream-5-5-261028')).toBe(true)
    expect(resolveImageChannel('doubao-seedream-5-5-261028')).toBe('doubao-seedream-5-5-261028')
    expect(isMiauOnlyChannel('doubao-seedream-5-5-261028')).toBe(true)
  })

  it('resolves the apihk Seedream 5.5 channel as selectable and Miau-only, named exactly as on apihk', () => {
    const id = 'dola-seedream-5-5-261028'
    expect(isSelectableImageChannel(id)).toBe(true)
    expect(resolveImageChannel(id)).toBe(id)
    expect(isMiauOnlyChannel(id)).toBe(true)
    // 用户要求:模型名与 apihk 官网保持不变
    expect(findImageChannel(id)?.fullLabel).toBe(id)
    // 审核宽松是选它的理由,要写在说明里
    expect(findImageChannel(id)?.description).toMatch(/审核相对宽松/)
  })

  it('百度智能云只提供 5.5，走 Miau 且不支持拆层', () => {
    const id = 'bd-seedream-5.5'
    expect(IMAGE_CHANNEL_IDS.filter((key) => key.startsWith('bd-'))).toEqual([id])
    expect(findImageChannel(id)).toMatchObject({ label: '百度智能云', fullLabel: id })
    expect(resolveImageChannel(id)).toBe(id)
    expect(isMiauOnlyChannel(id)).toBe(true)
    expect(resolveLayerSplitChannel(id)).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
  })

  describe('图层拆分渠道', () => {
    it('缺省是 5.0 Pro;agent 显式点名 5.5 / 5.0 Pro 就听它的', () => {
      expect(DEFAULT_LAYER_SPLIT_CHANNEL_ID).toBe('doubao-seedream-5-0-pro-260628')
      expect(resolveLayerSplitChannel('doubao-seedream-5-5-261028')).toBe('doubao-seedream-5-5-261028')
      expect(resolveLayerSplitChannel('doubao-seedream-5-0-pro-260628')).toBe('doubao-seedream-5-0-pro-260628')
    })

    it('没指定、或指了做不了拆分的渠道(含合法的普通渠道)一律钉回缺省', () => {
      expect(resolveLayerSplitChannel(undefined)).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
      expect(resolveLayerSplitChannel('wan2.7-image-pro')).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
      // apihk 线路的 5.5 做不了拆分(网关拒),名字里带 seedream-5-5 也不行
      expect(resolveLayerSplitChannel('dola-seedream-5-5-261028')).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
      expect(resolveLayerSplitChannel('made-up')).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
      expect(resolveLayerSplitChannel(42)).toBe(DEFAULT_LAYER_SPLIT_CHANNEL_ID)
    })

    /**
     * 清单必须与 ApiService 的能力位**同一个集合**。漏一边的后果都不报错:
     * 清单缺了 5.5 → agent 指定 5.5 被悄悄钉回 5.0 Pro;清单多了一个能力位没开的 →
     * 撞上 ApiService 的「不支持图层拆分」守卫。
     */
    it('LAYER_SPLIT_CHANNEL_IDS 与 ApiService 里 capabilities.layerDecomposition 的集合一致', async () => {
      const { ApiService } = await import('../../../services/api/ApiService')
      const models = new ApiService().getAllModels()
      const capable = Object.entries(models)
        .filter(([, m]) => m.capabilities?.layerDecomposition)
        .map(([id]) => id)
        .sort()
      expect([...LAYER_SPLIT_CHANNEL_IDS].sort()).toEqual(capable)
      // 且都是聊天里选得到的渠道
      for (const id of LAYER_SPLIT_CHANNEL_IDS) expect(isSelectableImageChannel(id), id).toBe(true)
    })
  })

  it('validates selectable ids', () => {
    expect(isSelectableImageChannel('gpt-image-2-vip')).toBe(true)
    expect(isSelectableImageChannel('nope')).toBe(false)
    expect(isSelectableImageChannel(undefined)).toBe(false)
    expect(isSelectableImageChannel(42)).toBe(false)
  })

  it('resolves valid ids as-is and falls back to the default otherwise', () => {
    expect(resolveImageChannel('wan2.7-image-pro')).toBe('wan2.7-image-pro')
    expect(resolveImageChannel('made-up')).toBe(DEFAULT_IMAGE_CHANNEL_ID)
    expect(resolveImageChannel(null)).toBe(DEFAULT_IMAGE_CHANNEL_ID)
  })

  it('gives every channel a non-empty label / fullLabel / description', () => {
    for (const c of IMAGE_CHANNELS) {
      expect(c.label.length).toBeGreaterThan(0)
      expect(c.fullLabel.length).toBeGreaterThan(0)
      expect(c.description.length).toBeGreaterThan(0)
    }
  })

  /**
   * MCP 的模型枚举必须是**推导**出来的,不能再手抄一份。
   *
   * 出图有三条路,以前各有一份清单:`ApiService.DEFAULT_MODELS`(生成页)、
   * 本模块的 `IMAGE_CHANNELS`(聊天选择器)、`imageTools.ts` 的 `modelSchema`
   * (MCP)。加渠道只改一两处的后果是「新模型在有的地方看不见」,而且**不报错**
   * —— 2026-09-01 接 og-image 时就这么漏过。
   *
   * 现在 MCP 从 `shared/imageChannels` 推导。这条守卫钉住它**保持**推导:
   * 有人把 `z.enum(IMAGE_CHANNEL_IDS)` 改回字面量数组的话立刻红。
   *
   * 读源码文本而不是 import:`imageTools.ts` 顶层拉 electron / MCP SDK,
   * 在 vitest 里 import 不动(同 `platformSpendCoverage` 那条守卫的理由)。
   */
  it('MCP 的模型枚举从共享清单推导,不是手抄的字面量', () => {
    const mcpSource = readFileSync(
      resolve(process.cwd(), 'src/main/mcp/tools/imageTools.ts'),
      'utf8',
    )
    // 只断言 `modelSchema` 这一处。文件里别的 `z.enum([...])`(比例、分辨率、
    // 清晰度)用字面量是对的 —— 它们不跟随渠道清单变化。
    expect(mcpSource).toMatch(/const modelSchema = z\s*\.enum\(IMAGE_CHANNEL_IDS\)/)
    expect(mcpSource).toContain("from '../../../shared/imageChannels'")
  })

  /** 推导出来的 id 列表必须与渠道数组逐项一致,顺序也一样。 */
  it('IMAGE_CHANNEL_IDS 与渠道数组同步', () => {
    expect(IMAGE_CHANNEL_IDS).toEqual(IMAGE_CHANNELS.map((c) => c.id))
    expect(IMAGE_CHANNEL_IDS.length).toBeGreaterThan(0)
  })

  // 「字面量不被拓宽」那条不在这里守 —— 它是**编译期**断言,住在
  // `shared/imageChannels.ts` 里(`AssertLiteralChannelIds`)。类型退化任何一次
  // `tsc` 都该拦下,而不是等某个测试文件跑到才发现;在这里再写一条正则匹配源码
  // 只会变成同一件事的第二个说法,而两个说法迟早会不一致。

  /**
   * 每个渠道 id 必须在 `ApiService` 的模型表里真实存在。
   *
   * 渠道清单管「给谁看」,`DEFAULT_MODELS` 管「怎么发请求」(端点、尺寸表、
   * 能力位)。两份按 id 对应,但没有任何编译期联系 —— 在这边加一行、忘了在那边
   * 加配置的话,用户在选择器里选得到,点下去却拿不到端点。
   *
   * 反过来不成立:`DEFAULT_MODELS` 里的模型多得多(经典生成页全都提供),
   * 聊天渠道是精选子集,所以只单向检查。
   */
  it('每个渠道在 ApiService 的模型表里都有配置', async () => {
    const { ApiService } = await import('../../../services/api/ApiService')
    const models = new ApiService().getAllModels()
    for (const channel of IMAGE_CHANNELS) {
      expect(
        models[channel.id],
        `渠道「${channel.fullLabel}」(${channel.id}) 在 ApiService.DEFAULT_MODELS 里没有配置 —— 用户选得到但发不出去`,
      ).toBeDefined()
    }
  })

  /**
   * agent 的技能文档必须提到每个渠道。
   *
   * `SKILL.md` 是 agent 判断「用户说什么就选哪个渠道」的依据。渠道不在里面 =
   * **agent 根本不知道它存在**,用户说「用便宜那个」也点不到 —— 而工具调用本身
   * 不会报错,只是用了别的渠道,谁也看不出漏了什么。
   *
   * 2026-09-01 接 og-image 时就这么漏了;而且那份文档当时已经陈旧一轮
   * (千问 Image 3.0 Pro 加进选择器时也没登记进去,还留着一句「只有六个合法值」)。
   * 两次都没人发现,正因为没有任何东西会因此变红。
   */
  it('agent 的技能文档提到了每个渠道', () => {
    const skill = readFileSync(
      resolve(
        process.cwd(),
        'resources/plugins/catimation-core/skills/catimation-image/SKILL.md',
      ),
      'utf8',
    )
    for (const channel of IMAGE_CHANNELS) {
      expect(skill, `渠道「${channel.fullLabel}」(${channel.id}) 没写进 SKILL.md —— agent 不知道它存在`)
        .toContain(channel.id)
    }
  })

  /** miauOnly 必须与模型配置里的站点绑定一致,否则请求会被送到错误的站点。 */
  it('miauOnly 与模型配置里的站点绑定一致', async () => {
    const { ApiService } = await import('../../../services/api/ApiService')
    const models = new ApiService().getAllModels()
    for (const channel of IMAGE_CHANNELS) {
      const pinned = models[channel.id]?.requiredSiteKey !== undefined
      expect(
        pinned,
        `渠道「${channel.fullLabel}」标了 miauOnly=${channel.miauOnly},但模型配置里 requiredSiteKey ${pinned ? '存在' : '不存在'} —— 两者必须一致`,
      ).toBe(channel.miauOnly)
    }
  })
})
