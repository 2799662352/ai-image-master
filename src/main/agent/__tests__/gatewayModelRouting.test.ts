import { describe, expect, it } from 'vitest'

import {
  BUILTIN_CHANNELS,
  builtinGateways,
  channelsForGateway,
  inferModelFamily,
  ModelUnavailableInGatewayError,
  resolveAuthorizedGatewayModelRoute,
  resolveGatewayModelRoute,
  resolveProviderChannel,
} from '../gatewayModelRouting'
import { MIAU_BASE_URL } from '../../../shared/miau'

describe('gatewayModelRouting', () => {
  /**
   * 曾经这两条是 'none'，因为「Miau 的 Responses 转发是完整的」——那个结论只拿
   * 对话验过。文本、reasoning、usage 确实都回来了，但 codex 把 MCP 工具包成
   * `{"type":"namespace"}`（OpenAI 私有扩展），网关静默丢弃后照常返回 200，
   * 模型压根看不见工具，于是刷出一串 `unsupported call: `（openai/codex#23186）。
   *
   * 这条测试钉住的是「别再改回 none」。要改回去，先跑一次真实的工具调用往返。
   */
  it('千问通道必须走 namespace 桥 —— 不桥则工具被静默丢弃', () => {
    for (const gateway of ['apiyi', 'rightcode'] as const) {
      const channel = channelsForGateway(gateway).find((c) => c.id === `${gateway}-qwen`)
      expect(channel, `${gateway}-qwen 通道应存在`).toBeDefined()
      expect(channel!.compatibilityPolicy).toBe('responses-namespace-bridge')
      // qwen3.8-max 是撞上这个 bug 的那一个，确保它确实在这条通道里。
      expect(channel!.allowedModels).toContain('qwen3.8-max')
      // Qwen 4 Max(2026-11-17):同一条通道、同一座桥,不另开通道。
      expect(channel!.allowedModels).toContain('qwen4-max')
    }
  })

  it('resolves API Yi GPT models to apiyi-standard', () => {
    expect(resolveGatewayModelRoute('apiyi', 'gpt-5.5')).toEqual({
      gatewayId: 'apiyi',
      channelId: 'apiyi-standard',
      modelId: 'gpt-5.5',
      family: 'openai',
    })
  })

  it('resolves API Yi Grok 4.5 to apiyi-grok', () => {
    expect(resolveGatewayModelRoute('apiyi', 'grok-4.5')).toEqual({
      gatewayId: 'apiyi',
      channelId: 'apiyi-grok',
      modelId: 'grok-4.5',
      family: 'xai',
    })
  })

  it('resolves Right.Codes Grok 4.5 to rightcode-grok', () => {
    const route = resolveGatewayModelRoute('rightcode', 'grok-4.5')
    const channel = resolveProviderChannel(route.channelId)

    expect(route.channelId).toBe('rightcode-grok')
    expect(channel.baseUrl).toBe('https://rightapi.ai/grok/v1')
  })

  it('serves Grok 4.6 on Right.Codes only, and never on a gateway that lacks it', () => {
    expect(resolveGatewayModelRoute('rightcode', 'grok-4.6')).toEqual({
      gatewayId: 'rightcode',
      channelId: 'rightcode-grok',
      modelId: 'grok-4.6',
      family: 'xai',
    })
    // API Yi has not been confirmed to sell the slug. Routing it there anyway
    // would trade a picker row the user cannot use for a 404 on every turn.
    expect(() => resolveGatewayModelRoute('apiyi', 'grok-4.6'))
      .toThrow(ModelUnavailableInGatewayError)
  })

  it('DeepSeek 只剩 Miau 一条通道:Right.Codes /deepseek 通道与撤下的 slug 在两个网关上都无处可去', () => {
    // `rightcode-deepseek`(Right.Codes /deepseek,只卖 deepseek-v4-flash)已整条撤下。
    // 通道没了,通道 id 就不能再被解析 —— 老数据里若还留着它,要在读取时迁走,
    // 不能指望这里宽容。
    expect(() => resolveProviderChannel('rightcode-deepseek'))
      .toThrow('Unknown provider channel')
    // 撤下的 slug 必须是「本网关无此模型」这种可跳过的错误,而不是落到 /codex
    // (那里没有 DeepSeek,每轮 404)。目录构建靠它筛掉不可路由的行。
    for (const gatewayId of ['apiyi', 'rightcode']) {
      for (const slug of [
        'deepseek-v4-flash',
        'deepseek-v4-flash-0731',
        'deepseek-v4-pro-0813',
        'deepseek-chat',
      ]) {
        expect(
          () => resolveGatewayModelRoute(gatewayId, slug),
          `${gatewayId} / ${slug}`,
        ).toThrow(ModelUnavailableInGatewayError)
      }
    }
  })

  it('routes Claude models to the Anthropic-native pool with the bridge on', () => {
    const route = resolveGatewayModelRoute('rightcode', 'claude-opus-5')
    const channel = resolveProviderChannel(route.channelId)

    expect(route).toEqual({
      gatewayId: 'rightcode',
      channelId: 'rightcode-claude',
      modelId: 'claude-opus-5',
      family: 'anthropic',
    })
    // Same host as codex/grok, its own path: this pool speaks Messages only,
    // so it must go through the translating bridge.
    expect(channel.baseUrl).toBe('https://rightapi.ai/claude-sale/v1')
    expect(channel.compatibilityPolicy).toBe('anthropic-messages-bridge')
    expect(channel.supportsMemories).toBe(false)
  })

  it('keeps every builtin channel off the host the vendor says is blocked', () => {
    // Not hypothetical. v4.4.10 moved the codex and grok channels off
    // `right.codes` after the vendor announced it blocked on mainland
    // networks; two days later the new Claude channel shipped pointing right
    // back at it (v4.4.12), and v4.4.13 had to move it again. A blocked host
    // does not refuse — it hangs — so the symptom was a turn that never
    // answered and never errored, and a probe from a machine with a VPN on
    // reports it healthy. Only a check that reads the config can catch it.
    const offenders = BUILTIN_CHANNELS
      .filter((channel) => channel.baseUrl.includes('right.codes'))
      .map((channel) => `${channel.id} → ${channel.baseUrl}`)

    expect(offenders).toEqual([])
  })

  it('routes Claude to each gateway\'s own Anthropic channel', () => {
    // Both builtin gateways serve Claude, but from different pools, so the
    // channel — not just the family — has to follow the gateway.
    expect(resolveGatewayModelRoute('apiyi', 'claude-opus-5'))
      .toMatchObject({ channelId: 'apiyi-claude', family: 'anthropic' })
    expect(resolveGatewayModelRoute('rightcode', 'claude-opus-5'))
      .toMatchObject({ channelId: 'rightcode-claude', family: 'anthropic' })
  })

  it('rejects Claude slugs the chosen pool does not truly serve', () => {
    // The picker aggregates every canonical row against every gateway, so an
    // unserved slug has to raise the catchable skip type rather than a hard
    // config error. Same slug, opposite verdicts by gateway: rightcode answers
    // claude-fable-5 as claude-opus-4-8 (announced only through a non-standard
    // `{"type":"fallback"}` block no SDK surfaces) while apiyi echoes back
    // `anthropic/claude-fable-5` and genuinely runs it. Date-suffixed slugs 404
    // on both.
    expect(() => resolveGatewayModelRoute('rightcode', 'claude-fable-5'))
      .toThrow(ModelUnavailableInGatewayError)
    expect(resolveGatewayModelRoute('apiyi', 'claude-fable-5'))
      .toMatchObject({ channelId: 'apiyi-claude' })
    for (const gatewayId of ['apiyi', 'rightcode']) {
      expect(() => resolveGatewayModelRoute(gatewayId, 'claude-opus-5-20260501'))
        .toThrow(ModelUnavailableInGatewayError)
    }
  })

  it('routes memory side requests to the smartest model each endpoint serves', () => {
    // memories.extract_model / consolidation_model default to gpt-5.4, which
    // grok-only endpoints reject with 400. Both apiyi channels share the full
    // api.apiyi.com endpoint (every model available) so memories can run on
    // the smarter gpt-5.5 — even when chatting on grok. rightcode-standard's
    // channel model IS gpt-5.5 (fallback covers it); rightcode-grok's endpoint
    // serves the grok family only, so it must not carry a memoriesModel
    // override — a GPT slug there is a 400, whichever Grok is chatting.
    expect(resolveProviderChannel('apiyi-standard').memoriesModel).toBe('gpt-5.5')
    expect(resolveProviderChannel('apiyi-grok').memoriesModel).toBe('gpt-5.5')
    expect(resolveProviderChannel('rightcode-standard').model).toBe('gpt-5.5')
    expect(resolveProviderChannel('rightcode-standard').extraCatalogModels)
      .toEqual(['gpt-5.5-openai-compact'])
    expect(resolveGatewayModelRoute('rightcode', 'gpt-5.5-openai-compact')).toEqual({
      gatewayId: 'rightcode',
      channelId: 'rightcode-standard',
      modelId: 'gpt-5.5-openai-compact',
      family: 'openai',
    })
    expect(resolveProviderChannel('rightcode-grok').memoriesModel).toBeUndefined()
    expect(resolveProviderChannel('rightcode-grok').model).toBe('grok-4.5')
  })

  /**
   * 记忆任务的模型**不许留给回落**,除非该通道内没有价差。
   *
   * ## 为什么这条值一个专门的测试
   *
   * `memoriesModel` 不声明时回落到 `provider.model` —— 而那不是通道声明的默认值,
   * 是 **codex 上次 spawn 那一刻用户选中的模型**。`memories.extract_model` 是启动时
   * 用 `-c` 写死的,此后在选择器里换模型只改对话那一路(同通道、同上下文窗口不触发
   * 重启),这两条纹丝不动。
   *
   * 2026-08-31 真机撞到:用户切到 qwen3.8-flash 聊天,流水里却是 21 次 qwen3.8-max
   * 共 ¥2.14,Flash 只花了 ¥0.10。形状很好认 —— 对话请求输入 3~5 万 token,
   * 记忆请求只有 7 千,一次接一次。而 UI 上他选的明明是 Flash,这笔钱**无从解释**。
   *
   * ## 判据
   *
   * 只要通道的 `allowedModels` 里不止一个模型,就必须显式声明 `memoriesModel`
   * (或用 `supportsMemories: false` 整个关掉)。豁免要写明为什么没有价差。
   */
  it('多模型通道必须显式钉住记忆模型,不能留给回落', () => {
    // 豁免:两个 slug 卖同一个价(见 rightcode-grok 的 allowedModels 注释),
    // 所以跟着谁跑都一样,不构成「看不出来的花费」。
    const NO_PRICE_SPREAD = new Set(['rightcode-grok'])

    // 直接遍历 `BUILTIN_CHANNELS` 而不是绕网关:这条不变量是**通道级**的,
    // 而同一条通道会挂在两个网关下(qwen 就是),绕网关会把它数两遍。
    const offenders = BUILTIN_CHANNELS.filter(
      (channel) =>
        (channel.allowedModels?.length ?? 0) >= 2 &&
        channel.supportsMemories !== false &&
        !NO_PRICE_SPREAD.has(channel.id) &&
        !channel.memoriesModel,
    ).map((channel) => channel.id)

    expect(
      offenders,
      offenders.length === 0
        ? ''
        : `这些通道可选多个模型却没钉住记忆模型:\n` +
          `${offenders.map((c) => `  - ${c}`).join('\n')}\n` +
          `不钉的话记忆会跑在「上次 spawn 时选中的模型」上,换模型也不会变 ——\n` +
          `用户看到一笔他解释不了的消费。声明 memoriesModel,或在 NO_PRICE_SPREAD 里\n` +
          `写明为什么这个通道内没有价差。`,
    ).toEqual([])
  })

  // 曾经这里还有第二条守卫:「钉住的记忆模型必须在本通道的 allowedModels 里」。
  // **那条前提是错的,已删。** `allowedModels` 约束的是**选择器能选什么**,不是
  // **端点能服务什么** —— apiyi-grok 的 baseUrl 是 apiyi 全量端点,只是把对话模型
  // 钉在了 grok,所以它钉 gpt-5.5 做记忆完全合法。真要守「钉的 slug 上游确实有」,
  // 只能靠对着端点跑一次,静态断言做不到。

  it('keeps builtin gateway cards separate from internal channels', () => {
    expect(channelsForGateway('apiyi').map((channel) => channel.id)).toEqual([
      'apiyi-standard',
      'apiyi-grok',
      'apiyi-claude',
      'apiyi-qwen',
      'apiyi-deepseek-miau',
      'apiyi-grok-miau',
      'apiyi-gemini-miau',
      'apiyi-glm-miau',
      'apiyi-minimax-miau',
      'apiyi-uncensored-miau',
      'apiyi-baidu-vod-miau',
    ])
  })

  it('网关卡片声明的 channelIds 与实际注册的通道是同一个集合', () => {
    // `channelIds` 目前没有运行时消费者(查通道走的是 `channelsForGateway`),
    // 所以它一旦与注册表脱节不会有任何报错 —— 加通道时漏写、或删通道时忘删都看不出来。
    // 这条只守「两边说的是同一批通道」,不守次序。
    for (const gateway of builtinGateways()) {
      const registered = channelsForGateway(gateway.id).map((channel) => channel.id)
      expect(registered.length, gateway.id).toBeGreaterThan(0)
      expect([...gateway.channelIds].sort(), gateway.id).toEqual([...registered].sort())
      expect(new Set(gateway.channelIds).size, gateway.id).toBe(gateway.channelIds.length)
    }
  })

  it('把 qwen 送到 Miau 渠道，而不是网关自家的 standard', () => {
    // qwen 若并进 `other`，会落到 standard 渠道 —— 那是网关自己的端点，用的也是
    // 网关自己的 Key，请求必然 404/401。所以它必须自成一族。
    for (const gatewayId of ['apiyi', 'rightcode']) {
      expect(resolveGatewayModelRoute(gatewayId, 'qwen3.8-max'))
        .toMatchObject({ channelId: `${gatewayId}-qwen`, family: 'qwen' })
      expect(resolveGatewayModelRoute(gatewayId, 'qwen3.7-max-dashscope'))
        .toMatchObject({ channelId: `${gatewayId}-qwen`, family: 'qwen' })
      expect(resolveGatewayModelRoute(gatewayId, 'qwen4-max'))
        .toEqual({ gatewayId, channelId: `${gatewayId}-qwen`, modelId: 'qwen4-max', family: 'qwen' })
    }
    // 不在白名单里的 qwen 变体照样被拒，而不是悄悄落到别的渠道。
    expect(() => resolveGatewayModelRoute('apiyi', 'qwen-bogus-9'))
      .toThrow(ModelUnavailableInGatewayError)
  })

  it('routes catalog-authorized custom gateways through one custom channel', () => {
    expect(resolveAuthorizedGatewayModelRoute({
      source: 'model-catalog',
      gatewayId: 'custom-studio',
    }, 'vendor-future-model')).toEqual({
      gatewayId: 'custom-studio',
      channelId: 'custom:custom-studio',
      modelId: 'vendor-future-model',
      family: 'other',
    })
  })

  it('does not treat an ordinary builtin gateway typo as custom', () => {
    expect(() => resolveAuthorizedGatewayModelRoute({
      source: 'builtin',
      gatewayId: 'rightcodes',
    }, 'grok-4.5')).toThrow('Unknown Codex gateway "rightcodes"')
  })

  describe('Miau 上的 Grok 4.7', () => {
    it('grok-4.7 在两个网关下都落各自的 Miau 通道', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveGatewayModelRoute(gatewayId, 'grok-4.7'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-grok-miau`,
          modelId: 'grok-4.7',
          family: 'xai',
        })
      }
    })

    it('旧 Grok 的路由不变:4.5 / 4.6 仍走各网关自己的 grok 通道', () => {
      expect(resolveGatewayModelRoute('apiyi', 'grok-4.5').channelId).toBe('apiyi-grok')
      expect(resolveGatewayModelRoute('rightcode', 'grok-4.5').channelId).toBe('rightcode-grok')
      expect(resolveGatewayModelRoute('rightcode', 'grok-4.6').channelId).toBe('rightcode-grok')
      // 网关自家的 grok 通道不认 4.7:它们的端点没验过这个 slug,放进去等于
      // 选择器有一行、每轮却 404。
      expect(resolveProviderChannel('apiyi-grok').allowedModels).not.toContain('grok-4.7')
      expect(resolveProviderChannel('rightcode-grok').allowedModels).not.toContain('grok-4.7')
    })

    it('打 Miau、复用 Miau token 槽位,因此自动吃平台余额', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-grok-miau`)
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        expect(channel.credentialId).toBe('qwen')
        expect(channel.model).toBe('grok-4.7')
        expect(channel.allowedModels).toEqual(['grok-4.7'])
      }
    })

    it('走 namespace 桥 —— 不桥则 MCP 工具被网关静默丢弃', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveProviderChannel(`${gatewayId}-grok-miau`).compatibilityPolicy)
          .toBe('responses-namespace-bridge')
      }
    })

    it('记忆 / 起标题钉在便宜的固定模型上,不跟随 Grok 4.7', () => {
      // 不钉就回落到「上次 spawn 时选中的模型」= grok-4.7($2 / $6 每百万 token),
      // 记忆整合一遍约 100 万 input token,用户看到一笔解释不了的消费。
      // 模型取 Qwen 通道早就在生产上跑着的 qwen3.8-flash(同一个 Miau 端点、同一枚 token)。
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-grok-miau`)
        expect(channel.memoriesModel, gatewayId).toBe('qwen3.8-flash')
        expect(channel, gatewayId).not.toHaveProperty('memoriesModelByModel')
      }
    })
  })

  describe('Miau 上的 Gemini 4', () => {
    // 次序 = 选择器里的次序(发布由新到旧)。
    const MIAU_GEMINI_SLUGS = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon']

    it('三个 slug 在两个网关下都落各自的 Miau 通道,自成一族', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        for (const slug of MIAU_GEMINI_SLUGS) {
          expect(resolveGatewayModelRoute(gatewayId, slug), `${gatewayId} / ${slug}`)
            .toEqual({
              gatewayId,
              channelId: `${gatewayId}-gemini-miau`,
              modelId: slug,
              family: 'gemini',
            })
        }
      }
    })

    it('打 Miau、复用 Miau token 槽位,因此自动吃平台余额', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-gemini-miau`)
        expect(channel.name).toBe('Gemini (Miau)')
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        expect(channel.envKey).toBe('MIAU_API_KEY')
        expect(channel.credentialId).toBe('qwen')
        expect(channel.model).toBe('gemini-4-argon')
        expect(channel.allowedModels).toEqual(MIAU_GEMINI_SLUGS)
      }
    })

    it('走 namespace 桥 —— 网关的 Responses→Gemini 转换只留 function 工具', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveProviderChannel(`${gatewayId}-gemini-miau`).compatibilityPolicy)
          .toBe('responses-namespace-bridge')
      }
    })

    it('记忆 / 起标题钉在便宜的固定模型上,不跟随选中的 Gemini 4', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-gemini-miau`)
        expect(channel.memoriesModel, gatewayId).toBe('qwen3.8-flash')
        expect(channel, gatewayId).not.toHaveProperty('memoriesModelByModel')
      }
    })

    it('Gemini 自成一族只影响分组:没被点名的 Gemini slug 仍落 standard,与归 other 时同一条通道', () => {
      expect(inferModelFamily('gemini-4-neon')).toBe('gemini')
      expect(inferModelFamily('  Gemini-2.5-Pro ')).toBe('gemini')
      // 不以 gemini 开头的不算这一族(例如带供应商前缀的 slug)。
      expect(inferModelFamily('vendor/gemini-4-neon')).toBe('other')
      for (const gatewayId of ['apiyi', 'rightcode']) {
        // Miau 通道只认它点名的三个;别的 Gemini(网关 model/list 里若有)照旧去
        // standard —— 指到 gemini-miau 的话它们会全部变成「此网关不可用」。
        expect(resolveGatewayModelRoute(gatewayId, 'gemini-2.5-pro'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-standard`,
          modelId: 'gemini-2.5-pro',
          family: 'gemini',
        })
        expect(resolveGatewayModelRoute(gatewayId, 'gemini-3.7-flash').channelId, gatewayId)
          .toBe(`${gatewayId}-standard`)
      }
      // 自定义网关:只是换了分组标签,通道不变。
      expect(resolveAuthorizedGatewayModelRoute({
        source: 'model-catalog',
        gatewayId: 'custom-studio',
      }, 'gemini-4-carbon')).toEqual({
        gatewayId: 'custom-studio',
        channelId: 'custom:custom-studio',
        modelId: 'gemini-4-carbon',
        family: 'gemini',
      })
    })

    it('别的通道不抢这三个 slug(同一网关内一个 slug 只属于一条通道)', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        for (const slug of MIAU_GEMINI_SLUGS) {
          const owners = channelsForGateway(gatewayId)
            .filter((channel) => channel.allowedModels?.includes(slug))
            .map((channel) => channel.id)
          expect(owners, `${gatewayId} / ${slug}`).toEqual([`${gatewayId}-gemini-miau`])
        }
      }
    })
  })

  describe('Miau 上的 GLM-5.4', () => {
    it('glm-5.4 在两个网关下都落各自的 Miau 通道,自成一族', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveGatewayModelRoute(gatewayId, 'glm-5.4'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-glm-miau`,
          modelId: 'glm-5.4',
          family: 'glm',
        })
      }
    })

    it('打 Miau、复用 Miau token 槽位、走 namespace 桥、记忆钉在便宜模型上', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-glm-miau`)
        expect(channel.name).toBe('GLM (Miau)')
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        expect(channel.envKey).toBe('MIAU_API_KEY')
        expect(channel.credentialId).toBe('qwen')
        expect(channel.model).toBe('glm-5.4')
        expect(channel.memoriesModel).toBe('qwen3.8-flash')
        expect(channel.allowedModels).toEqual(['glm-5.4'])
        expect(channel.compatibilityPolicy).toBe('responses-namespace-bridge')
      }
    })

    it('GLM 自成一族只影响分组:没被点名的 GLM slug 仍落 standard', () => {
      expect(inferModelFamily('glm-5.4')).toBe('glm')
      expect(inferModelFamily('  GLM-4.7 ')).toBe('glm')
      expect(inferModelFamily('zhipu/glm-5.4')).toBe('other')
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveGatewayModelRoute(gatewayId, 'glm-4.7'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-standard`,
          modelId: 'glm-4.7',
          family: 'glm',
        })
      }
      expect(resolveAuthorizedGatewayModelRoute({
        source: 'model-catalog',
        gatewayId: 'custom-studio',
      }, 'glm-5.4')).toEqual({
        gatewayId: 'custom-studio',
        channelId: 'custom:custom-studio',
        modelId: 'glm-5.4',
        family: 'glm',
      })
    })
  })

  describe('Miau 上的 MiniMax M4', () => {
    it('MiniMax/MiniMax-M4 在两个网关下都落各自的 Miau 通道,自成一族', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveGatewayModelRoute(gatewayId, 'MiniMax/MiniMax-M4'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-minimax-miau`,
          modelId: 'MiniMax/MiniMax-M4',
          family: 'minimax',
        })
      }
    })

    it('打 Miau、复用 Miau token 槽位、走 namespace 桥、记忆钉在便宜模型上', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-minimax-miau`)
        expect(channel.name).toBe('MiniMax (Miau)')
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        expect(channel.envKey).toBe('MIAU_API_KEY')
        expect(channel.credentialId).toBe('qwen')
        expect(channel.model).toBe('MiniMax/MiniMax-M4')
        expect(channel.memoriesModel).toBe('qwen3.8-flash')
        expect(channel.allowedModels).toEqual(['MiniMax/MiniMax-M4'])
        expect(channel.compatibilityPolicy).toBe('responses-namespace-bridge')
      }
    })

    it('MiniMax 自成一族只影响分组:没被点名的 MiniMax slug 仍落 standard', () => {
      expect(inferModelFamily('MiniMax/MiniMax-M4')).toBe('minimax')
      expect(inferModelFamily('  minimax-m2.5 ')).toBe('minimax')
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveGatewayModelRoute(gatewayId, 'minimax-m2.5'), gatewayId).toEqual({
          gatewayId,
          channelId: `${gatewayId}-standard`,
          modelId: 'minimax-m2.5',
          family: 'minimax',
        })
      }
      expect(resolveAuthorizedGatewayModelRoute({
        source: 'model-catalog',
        gatewayId: 'custom-studio',
      }, 'MiniMax/MiniMax-M4')).toEqual({
        gatewayId: 'custom-studio',
        channelId: 'custom:custom-studio',
        modelId: 'MiniMax/MiniMax-M4',
        family: 'minimax',
      })
    })
  })

  describe('Miau 上的 Uncensored 开放模型 (OriginTensor)', () => {
    const UNCENSORED_SLUGS = [
      'DeepSeek-V4.1-Flash-1214-Uncensored',
      'DeepSeek-V4.1-Flash-1214-Dealigned',
      'deepseek-v4.1-flash-1214-abliterated',
      'deepseek-v4.1-flash-1214-cyber',
      'deepseek-v4.1-flash-1214',
      'deepseek-v4.1-flash-abliterated-fast',
      'DeepSeek-V4.1-Flash-1017-Uncensored',
      'deepseek-v4.1-flash-1017-abliterated',
      'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
      'GLM-5.3-Uncensored',
      'GLM-5.3-Flash-Uncensored',
      'glm-5.3-flash-abliterated',
      'qwen4-35b-a3b-uncensored',
      'ling-3.2-flash-abliterated',
      'hy-4.1-flash-abliterated',
    ]

    it('全部 15 个开放模型在两个网关下都落各自的 Miau Uncensored 通道且自成 uncensored 族', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        for (const slug of UNCENSORED_SLUGS) {
          expect(resolveGatewayModelRoute(gatewayId, slug), `${gatewayId} / ${slug}`).toEqual({
            gatewayId,
            channelId: `${gatewayId}-uncensored-miau`,
            modelId: slug,
            family: 'uncensored',
          })
        }
      }
    })

    it('打 Miau、复用 Miau token 槽位、走 namespace 桥、记忆钉在便宜模型上', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-uncensored-miau`)
        expect(channel.name).toBe('Uncensored (Miau)')
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        expect(channel.envKey).toBe('MIAU_API_KEY')
        expect(channel.credentialId).toBe('qwen')
        expect(channel.model).toBe('deepseek-v4.1-flash-abliterated-fast')
        expect(channel.memoriesModel).toBe('qwen3.8-flash')
        expect(channel.allowedModels).toEqual(UNCENSORED_SLUGS)
        expect(channel.compatibilityPolicy).toBe('responses-namespace-bridge')
      }
    })

    it('inferModelFamily 优先识别 Uncensored 而不被 deepseek/glm/qwen 前缀劫持', () => {
      for (const slug of UNCENSORED_SLUGS) {
        expect(inferModelFamily(slug), slug).toBe('uncensored')
      }
      expect(inferModelFamily('deepseek-flash')).toBe('deepseek')
      expect(inferModelFamily('glm-5.4')).toBe('glm')
      expect(inferModelFamily('qwen4-max')).toBe('qwen')
      expect(resolveAuthorizedGatewayModelRoute({
        source: 'model-catalog',
        gatewayId: 'custom-studio',
      }, 'GLM-5.3-Uncensored')).toEqual({
        gatewayId: 'custom-studio',
        channelId: 'custom:custom-studio',
        modelId: 'GLM-5.3-Uncensored',
        family: 'uncensored',
      })
    })
  })

  describe('Miau 上的 DeepSeek', () => {
    // 官方渠道两个 + 火山方舟两个(DeepSeek-V4.1-Flash 标准版 / 经济版)。
    const MIAU_DEEPSEEK_SLUGS = [
      'deepseek-flash',
      'deepseek-v4-pro',
      'deepseek-v4-1-flash-261214',
      'deepseek-v4-1-flash-economy-261214',
      'deepseek-v4-1-flash-261017',
      'deepseek-v4-1-flash-economy-261017',
    ]

    it('四个 slug 在两个网关下都落各自的 Miau 通道', () => {
      for (const gatewayId of ['apiyi', 'rightcode']) {
        for (const slug of MIAU_DEEPSEEK_SLUGS) {
          expect(resolveGatewayModelRoute(gatewayId, slug), `${gatewayId} / ${slug}`)
            .toEqual({
              gatewayId,
              channelId: `${gatewayId}-deepseek-miau`,
              modelId: slug,
              family: 'deepseek',
            })
        }
      }
    })

    it('火山方舟两个模型与 deepseek-flash 走同一条通道,调用方法逐项一致', () => {
      // 用户要求:火山 DeepSeek 的调用方法要和 deepseek-flash(Miau)一致。
      // 「一致」落到代码上就是同一条通道:同一个 Miau baseUrl、同一枚 Miau token、
      // 同一套 Responses 命名空间桥。若有人给火山单开一条通道,这里会红 ——
      // 那就意味着调用路径已经分叉,需要有人明确地决定它。
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const reference = resolveGatewayModelRoute(gatewayId, 'deepseek-flash')
        for (const slug of [
          'deepseek-v4-1-flash-261214',
          'deepseek-v4-1-flash-economy-261214',
          'deepseek-v4-1-flash-261017',
          'deepseek-v4-1-flash-economy-261017',
        ]) {
          const route = resolveGatewayModelRoute(gatewayId, slug)
          expect(route.channelId, `${gatewayId} / ${slug}`).toBe(reference.channelId)
          const channel = resolveProviderChannel(route.channelId)
          expect(channel.baseUrl).toBe(MIAU_BASE_URL)
          expect(channel.credentialId).toBe('qwen')
          expect(channel.compatibilityPolicy).toBe('responses-namespace-bridge')
          expect(channel.allowedModels).toContain(slug)
        }
      }
    })

    it('通道默认对话模型是 deepseek-flash(整组里最便宜、实测过的基准)', () => {
      // 原来默认是 deepseek-v4-flash-0731,该 slug 已撤下;留着会让「从没选过
      // 模型的用户」落到一个选择器里不存在的默认值。
      for (const gatewayId of ['apiyi', 'rightcode']) {
        expect(resolveProviderChannel(`${gatewayId}-deepseek-miau`).model)
          .toBe('deepseek-flash')
      }
    })

    it('两条 Miau DeepSeek 通道都打 Miau,因此自动吃平台余额', () => {
      // 平台扣费的判定在 `CodexLocalBackend.gatewayPlatformHeadersFor` 里是**纯按
      // origin** 的:打的是 Miau 就带计费头。所以这里只需守住 baseUrl —— 一旦有人
      // 把它改成别家的地址,平台余额会静默失效(退回自填 Key),而 UI 上看不出来。
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-deepseek-miau`)
        expect(channel.baseUrl).toBe(MIAU_BASE_URL)
        // 复用 Miau token 那个槽位:用户加 DeepSeek 不必重新配置凭据。
        expect(channel.credentialId).toBe('qwen')
      }
    })

    it('记忆任务钉在一个固定模型上(火山标准版),不跟随选中的对话模型', () => {
      // 不钉的话它回落到 `provider.model`,也就是**上次 spawn 那一刻**选中的模型。
      // 2026-08-31 qwen 通道真机撞过:用户选 Flash 聊天,记忆却跑在 max 上,
      // ¥2.14 vs ¥0.10,而 UI 上完全看不出这笔钱哪来的。
      //
      // 2026-10-30 用户拍板:四个 DeepSeek 模型(火山两个 + 官方两个)的记忆 / 起标题
      // 一律走火山标准版 `deepseek-v4-1-flash-261017`。只有一个值,同通道内切换模型
      // 也不会让它过期(记忆模型是 spawn 时写死的 `-c` 参数,分路就会过期)。
      for (const gatewayId of ['apiyi', 'rightcode']) {
        const channel = resolveProviderChannel(`${gatewayId}-deepseek-miau`)
        expect(channel.memoriesModel, gatewayId).toBe('deepseek-v4-1-flash-261017')
        // 不再有按对话模型分路的映射:退回去等于把「切换后过期」的毛病请回来。
        expect(channel, gatewayId).not.toHaveProperty('memoriesModelByModel')
        // 钉的 slug 必须是本通道选择器里真有的:写错一个字,记忆请求每次 404,
        // 而用户在 UI 上看不到任何线索(与 `DEEPSEEK_MIAU_MODELS` 同一条纪律)。
        expect(channel.allowedModels, gatewayId).toContain(channel.memoriesModel)
      }
    })

    /**
     * 「slug 精确命中优先」这条规则要成立,前提是**一个 slug 在一个网关下只被一条
     * 通道认领**。两条抢同一个 slug 的话,先命中谁取决于 `BUILTIN_CHANNELS` 的
     * 数组顺序 —— 那是个没人会想到去查的静默故障:模型能用,只是钱走错了钱包、
     * 明细挂在别的通道下。
     *
     * 所以在这里钉死,而不是靠「我刚才看过一遍,没有重复」。
     */
    it('同一网关下没有两条通道抢同一个 slug', () => {
      const seen = new Map<string, string>()
      for (const channel of BUILTIN_CHANNELS) {
        for (const model of channel.allowedModels ?? []) {
          const key = `${channel.gatewayId}:${model}`
          const previous = seen.get(key)
          expect(
            previous,
            `${key} 同时被 ${previous} 和 ${channel.id} 认领 —— 先命中谁取决于数组顺序`,
          ).toBeUndefined()
          seen.set(key, channel.id)
        }
      }
    })
  })
})
