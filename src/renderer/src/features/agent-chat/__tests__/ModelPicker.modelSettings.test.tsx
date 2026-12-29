// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentModelAvailability,
  AgentModelSettingsCatalog,
} from '../../../../../types/agent'
import { mergeModelSettingsCapabilities } from '../../../../../shared/modelSettings'
import { resolveGatewayModelRoute } from '../../../../../main/agent/gatewayModelRouting'
import { ModelPicker } from '../ModelPicker'
import { useAgentChatStore } from '../store'

const setSelectedModel = vi.fn<(modelId: string) => Promise<void>>()
const setModelReasoningEffort = vi.fn()
const setModelContextWindow = vi.fn<(contextWindow: number) => Promise<void>>()
const originalActions = {
  setSelectedModel: useAgentChatStore.getState().setSelectedModel,
  setModelReasoningEffort: useAgentChatStore.getState().setModelReasoningEffort,
  setModelContextWindow: useAgentChatStore.getState().setModelContextWindow,
  retryModelSelection: useAgentChatStore.getState().retryModelSelection,
}

function runtimeCatalog(source: 'codex' | 'fallback' = 'codex'): AgentModelSettingsCatalog {
  const solRoute = resolveGatewayModelRoute('rightcode', 'gpt-5.6-sol')
  const gpt55Route = resolveGatewayModelRoute('rightcode', 'gpt-5.5')
  return {
    gatewayId: 'rightcode',
    revision: `test-${source}`,
    source,
    models: [
      {
        id: 'gpt-5.6-sol',
        displayName: 'GPT-5.6 Sol',
        description: 'Frontier model',
        hidden: false,
        isDefault: true,
        family: solRoute.family,
        route: solRoute,
        availability: { status: 'available' },
        capabilities: {
          model: 'gpt-5.6-sol',
          provider: 'rightcode',
          defaultContextWindow: 372_000,
          contextOptions: [
            { value: 372_000, experimental: false, ...(source === 'fallback' ? { conservative: true } : {}) },
            { value: 1_000_000, experimental: true, ...(source === 'fallback' ? { conservative: true } : {}) },
          ],
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      },
      {
        id: 'gpt-5.5',
        displayName: 'GPT-5.5',
        description: 'Stable model',
        hidden: false,
        isDefault: false,
        family: gpt55Route.family,
        route: gpt55Route,
        availability: { status: 'available' },
        capabilities: {
          model: 'gpt-5.5',
          provider: 'rightcode',
          defaultContextWindow: 272_000,
          contextOptions: [
            { value: 272_000, experimental: false, ...(source === 'fallback' ? { conservative: true } : {}) },
            { value: 1_000_000, experimental: true, ...(source === 'fallback' ? { conservative: true } : {}) },
          ],
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        },
      },
    ],
  }
}

function setPickerState(
  overrides: Partial<ReturnType<typeof useAgentChatStore.getState>> = {},
): void {
  useAgentChatStore.setState({
    threadId: 'thread-1',
    selectedModelId: 'gpt-5.6-sol',
    modelSettingsCatalog: runtimeCatalog(),
    modelReasoningEffortByModel: {
      'gpt-5.6-sol': 'xhigh',
      'gpt-5.5': 'high',
    },
    modelContextWindowByModel: {},
    activeModelContextWindow: 372_000,
    modelContextPending: undefined,
    modelSettingsLoading: false,
    modelSettingsError: undefined,
    modelSettingsPersistenceWarnings: {},
    modelSelectionPending: undefined,
    modelSelectionFailedIntent: undefined,
    modelSelectionError: undefined,
    uncensoredModelsEnabled: false,
    collabModeKind: 'plan',
    collabModePendingByThread: {},
    isRunning: false,
    setSelectedModel,
    setModelReasoningEffort,
    setModelContextWindow,
    ...overrides,
  } as never)
}

function gatewayFamilyCatalog(
  grokAvailability: AgentModelAvailability = { status: 'available' },
): AgentModelSettingsCatalog {
  const openaiRoute = {
    gatewayId: 'rightcode',
    channelId: 'rightcode-standard',
    modelId: 'gpt-5.5',
    family: 'openai' as const,
  }
  const grokRoute = {
    gatewayId: 'rightcode',
    channelId: 'rightcode-grok',
    modelId: 'grok-4.5',
    family: 'xai' as const,
  }
  return {
    gatewayId: 'rightcode',
    revision: 'catalog-1',
    source: 'mixed',
    models: [
      {
        id: 'gpt-5.5',
        displayName: 'GPT-5.5',
        description: 'OpenAI model',
        hidden: false,
        isDefault: true,
        family: 'openai',
        route: openaiRoute,
        availability: { status: 'available' },
        capabilities: mergeModelSettingsCapabilities({
          model: 'gpt-5.5',
          gatewayId: 'rightcode',
          channelId: 'rightcode-standard',
          supportedReasoningEfforts: [],
        }),
      },
      {
        id: 'grok-4.5',
        displayName: 'Grok 4.5',
        description: 'xAI model',
        hidden: false,
        isDefault: false,
        family: 'xai',
        route: grokRoute,
        availability: grokAvailability,
        capabilities: mergeModelSettingsCapabilities({
          model: 'grok-4.5',
          gatewayId: 'rightcode',
          channelId: 'rightcode-grok',
          supportedReasoningEfforts: ['low', 'medium', 'high'],
        }),
      },
    ],
  }
}

function setGatewayPickerState(
  grokAvailability: AgentModelAvailability = { status: 'available' },
  overrides: Partial<ReturnType<typeof useAgentChatStore.getState>> = {},
): void {
  setPickerState({
    selectedModelId: 'gpt-5.5',
    modelSettingsCatalog: gatewayFamilyCatalog(grokAvailability),
    modelReasoningEffortByModel: {},
    activeModelContextWindow: 272_000,
    ...overrides,
  } as never)
}

function openPicker(): void {
  fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
}

function openSubmenu(name: 'Context' | 'Effort' | 'Model'): void {
  fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${name}`) }))
}

beforeEach(() => {
  setSelectedModel.mockReset().mockResolvedValue(undefined)
  setModelReasoningEffort.mockReset()
  setModelContextWindow.mockReset().mockResolvedValue(undefined)
  setPickerState()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAgentChatStore.setState(originalActions as never)
})

describe('ModelPicker model settings integration', () => {
  it('renders one row per runtime model and a model · reasoning trigger summary', () => {
    render(<ModelPicker />)

    expect(screen.getByRole('button', {
      name: /选择模型：GPT-5\.6 Sol · Extra High/,
    })).toBeTruthy()
    openPicker()
    expect(screen.getAllByRole('option', { name: 'GPT-5.6 Sol' })).toHaveLength(1)
    expect(screen.getAllByRole('option', { name: 'GPT-5.5' })).toHaveLength(1)
  })

  it('mounts ModelSettingsPanel with confirmed 5.6 Sol capabilities', () => {
    render(<ModelPicker />)
    openPicker()

    openSubmenu('Context')
    expect(screen.getByRole('listbox', { name: '模型上下文' })).toBeTruthy()
    expect(screen.getByRole('option', { name: /372K/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /1M/ })).toBeTruthy()

    openSubmenu('Effort')
    expect(screen.getByRole('option', { name: 'Max' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Ultra/i })).toBeNull()
    expect(screen.queryByRole('option', { name: /^Fast$/i })).toBeNull()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Fast' })).toBeNull()
  })

  it('shows a Fast switch only for GPT-6.3 Astra and toggles it', () => {
    const catalog = runtimeCatalog()
    setPickerState({
      selectedModelId: 'gpt-6.3-astra',
      astraFast: false,
      modelSettingsCatalog: {
        ...catalog,
        models: [
          ...catalog.models,
          {
            id: 'gpt-6.3-astra',
            displayName: 'GPT-6.3 Astra',
            description: 'Baidu VOD',
            hidden: false,
            isDefault: false,
            family: 'openai',
            route: {
              gatewayId: 'rightcode',
              channelId: 'rightcode-baidu-vod-miau',
              modelId: 'gpt-6.3-astra',
              family: 'openai',
            },
            availability: { status: 'available' },
            capabilities: mergeModelSettingsCapabilities({
              model: 'gpt-6.3-astra',
              gatewayId: 'rightcode',
              channelId: 'rightcode-baidu-vod-miau',
            }),
          },
        ],
      },
    })
    render(<ModelPicker />)
    openPicker()
    const fast = screen.getByRole('menuitemcheckbox', { name: 'Fast' })
    expect(fast.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(fast)
    expect(useAgentChatStore.getState().astraFast).toBe(true)
  })

  it('uses the selected runtime row so Right Code 5.5 does not expose Max', () => {
    setPickerState({
      selectedModelId: 'gpt-5.5',
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    openSubmenu('Context')
    expect(screen.getByRole('option', { name: /272K/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /1M/ })).toBeTruthy()

    openSubmenu('Effort')
    expect(screen.queryByRole('option', { name: 'Max' })).toBeNull()
  })

  it('shows conservative capability status for fallback catalog rows', () => {
    setPickerState({ modelSettingsCatalog: runtimeCatalog('fallback') })
    render(<ModelPicker />)
    openPicker()

    expect(screen.getByText(/模型可用性与能力未确认/)).toBeTruthy()
    expect(screen.getAllByText(/保守默认/).length).toBeGreaterThan(0)
  })

  it('falls back to canonical rows and keeps an unknown current slug coherent', () => {
    setPickerState({
      selectedModelId: 'vendor-future-1m',
      modelSettingsCatalog: undefined,
      modelReasoningEffortByModel: { 'vendor-future-1m': 'auto' },
      activeModelContextWindow: 200_000,
    })
    render(<ModelPicker />)

    expect(screen.getByRole('button', {
      name: /选择模型：Unknown · vendor-future-1m · Auto/,
    })).toBeTruthy()
    openPicker()
    expect(screen.getByRole('option', { name: 'Unknown · vendor-future-1m' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'GPT-5.6 Sol' })).toBeTruthy()
  })

  it('does not invent canonical rows for an empty runtime catalog', () => {
    setPickerState({
      selectedModelId: 'vendor-runtime-only',
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'test-empty',
        source: 'codex',
        models: [],
      },
      modelReasoningEffortByModel: { 'vendor-runtime-only': 'auto' },
      activeModelContextWindow: 200_000,
    })
    render(<ModelPicker />)
    openPicker()

    expect(screen.getByRole('option', { name: 'Unknown · vendor-runtime-only' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'GPT-5.6 Sol' })).toBeNull()
    expect(screen.getByText(/能力未确认/)).toBeTruthy()
  })

  it('offers each canonical row the fallback gateway can actually route', () => {
    // Fallback rows are the canonical list crossed with the active gateway
    // (API Yi with no catalog), filtered to rows that resolve to a real
    // channel — anything else would render as an option that fails on click.
    // API Yi serves all three families, so all three must show up, Claude
    // included. The filtering itself is exercised where a row genuinely has
    // nowhere to go: see gatewayModelCatalog's per-gateway Claude test, which
    // drops claude-fable-5 on Right.Codes.
    setPickerState({
      selectedModelId: 'gpt-5.5',
      modelSettingsCatalog: undefined,
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    expect(screen.getByRole('option', { name: 'GPT-5.5' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Grok 4.5' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Claude Opus 5' })).toBeTruthy()
  })

  it('still renders a selected model the gateway cannot serve so it can be changed', () => {
    // Selection is global while catalogs are per gateway, so a switch can leave
    // a model selected that the new gateway has no channel for. `grok-3` infers
    // the xai family but is outside apiyi-grok's fixed allowlist, so resolving
    // its route throws. Rendering has to survive that — a picker that throws is
    // a picker the user cannot escape from.
    setPickerState({
      selectedModelId: 'grok-3',
      modelSettingsCatalog: undefined,
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 200_000,
    })
    render(<ModelPicker />)

    expect(screen.getByRole('button', { name: /选择模型：.*grok-3/ })).toBeTruthy()
    openPicker()
    expect(screen.getByRole('option', { name: 'GPT-5.5' })).toBeTruthy()
  })

  it('routes an unknown fallback model for a catalog-authorized custom gateway', () => {
    setPickerState({
      selectedModelId: 'vendor-custom-future',
      modelSettingsCatalog: {
        gatewayId: 'custom-studio',
        revision: 'test-custom-empty',
        source: 'codex',
        models: [],
      },
      modelReasoningEffortByModel: { 'vendor-custom-future': 'auto' },
      activeModelContextWindow: 200_000,
    })

    render(<ModelPicker />)
    expect(screen.getByRole('button', {
      name: /选择模型：Unknown · vendor-custom-future · Auto/,
    })).toBeTruthy()
    openPicker()
    expect(screen.getByRole('option', {
      name: 'Unknown · vendor-custom-future',
    })).toBeTruthy()
    openSubmenu('Context')
    expect(screen.getByRole('option', { name: /200K/ })).toBeTruthy()
  })

  it('keeps canonical metadata for a pinned model omitted by the runtime catalog', () => {
    setPickerState({
      selectedModelId: 'grok-4.5',
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'test-rightcode-grok',
        source: 'codex',
        models: [],
      },
      modelReasoningEffortByModel: { 'grok-4.5': 'auto' },
      activeModelContextWindow: 1_000_000,
    })
    render(<ModelPicker />)

    expect(screen.getByRole('button', {
      name: /选择模型：Grok 4\.5 · Auto/,
    })).toBeTruthy()
    openPicker()
    expect(screen.getByRole('option', { name: 'Grok 4.5' })).toBeTruthy()
    openSubmenu('Context')
    expect(screen.getByRole('option', { name: /1M/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /500K/ })).toBeNull()
    expect(screen.getByText(/能力未确认/)).toBeTruthy()
  })

  it('routes panel changes to model-scoped actions and removes legacy Plan scope UI', async () => {
    render(<ModelPicker />)
    openPicker()

    openSubmenu('Effort')
    fireEvent.click(screen.getByRole('option', { name: 'Max' }))
    openSubmenu('Context')
    fireEvent.click(screen.getByRole('option', { name: /1M/ }))
    openSubmenu('Model')
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5.5' }))

    expect(setModelReasoningEffort).toHaveBeenCalledWith('gpt-5.6-sol', 'max')
    expect(setModelContextWindow).toHaveBeenCalledWith(1_000_000)
    expect(setSelectedModel).toHaveBeenCalledWith('gpt-5.5')
    await waitFor(() => {
      expect(screen.queryByText('仅 Plan')).toBeNull()
      expect(screen.queryByText('所有模式')).toBeNull()
      expect(screen.queryByRole('group', { name: '选择模型作用域' })).toBeNull()
    })
  })

  it.each([
    ['running', { isRunning: true }],
    [
      'context pending',
      {
        modelContextPending: {
          model: 'gpt-5.6-sol',
          contextWindow: 1_000_000,
          requestVersion: 1,
        },
      },
    ],
  ])('disables model settings while %s', (_label, patch) => {
    setPickerState(patch as never)
    render(<ModelPicker />)

    expect(
      (screen.getByRole('button', { name: /选择模型/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('blocks model, reasoning, and context actions while loading but keeps Escape focus restore', () => {
    setPickerState({ modelSettingsLoading: true })
    render(<ModelPicker />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })

    expect((trigger as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(trigger)
    const modelOption = screen.getByRole('option', { name: 'GPT-5.5' })
    expect((modelOption as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(modelOption)

    openSubmenu('Effort')
    const reasoningOption = screen.getByRole('option', { name: 'Max' })
    expect((reasoningOption as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(reasoningOption)

    openSubmenu('Context')
    const contextOption = screen.getByRole('option', { name: /1M/ })
    expect((contextOption as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(contextOption)

    expect(setSelectedModel).not.toHaveBeenCalled()
    expect(setModelReasoningEffort).not.toHaveBeenCalled()
    expect(setModelContextWindow).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('model-picker-level1')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('restores trigger focus only after async model selection clears pending', async () => {
    let releaseSelection!: () => void
    const selectionGate = new Promise<void>((resolve) => {
      releaseSelection = resolve
    })
    let focusFrame: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      focusFrame = callback
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    setSelectedModel.mockImplementation(async (modelId) => {
      await selectionGate
      useAgentChatStore.setState({ selectedModelId: modelId })
    })
    render(<ModelPicker />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    openPicker()
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5.5' }))
    expect((trigger as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      releaseSelection()
      await selectionGate
    })
    await waitFor(() => {
      expect((trigger as HTMLButtonElement).disabled).toBe(false)
      expect(screen.queryByRole('listbox', { name: '模型列表' })).toBeNull()
    })
    expect(document.activeElement).not.toBe(trigger)

    act(() => {
      focusFrame?.(performance.now())
    })
    expect(document.activeElement).toBe(trigger)
  })

  it('keeps keyboard navigation within the filtered flat model list', () => {
    render(<ModelPicker />)
    openPicker()
    const search = screen.getByRole('textbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'GPT-5.5' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const onlyOption = screen.getByRole('option', { name: 'GPT-5.5' })
    expect(document.activeElement).toBe(onlyOption)

    fireEvent.keyDown(onlyOption, { key: 'End' })
    expect(document.activeElement).toBe(onlyOption)
    fireEvent.keyDown(onlyOption, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(onlyOption)
  })
})

describe('ModelPicker family grouping and route transition status', () => {
  it('groups models by family with XAI above OPENAI in one keyboard index', () => {
    const selectModel = vi.fn(async () => true)
    setGatewayPickerState({ status: 'available' }, {
      setSelectedModel: selectModel,
    } as never)
    render(<ModelPicker />)
    openPicker()

    // User-requested ordering: the Grok (XAI) group renders ABOVE the OpenAI
    // group in the picker.
    const xaiHeader = screen.getByText('XAI')
    const openaiHeader = screen.getByText('OPENAI')
    expect(
      xaiHeader.compareDocumentPosition(openaiHeader)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getByText(/Gateway.*Right\.Codes/)).toBeTruthy()

    // The flat keyboard index spans groups: Grok (first group) → ArrowDown
    // reaches the first OpenAI model.
    const grokOption = screen.getByRole('option', { name: 'Grok 4.5' })
    grokOption.focus()
    fireEvent.keyDown(grokOption, { key: 'ArrowDown' })
    const gptOption = screen.getByRole('option', { name: 'GPT-5.5' })
    expect(document.activeElement).toBe(gptOption)

    // Enter on a focused native button activates it; jsdom needs the click.
    fireEvent.click(grokOption)
    expect(selectModel).toHaveBeenCalledWith('grok-4.5')
  })

  it('renders Claude rows in their own ANTHROPIC group above GEMINI and OPENAI', () => {
    // A family missing from the picker's order table is silently dropped.
    const catalog = gatewayFamilyCatalog()
    setPickerState({
      selectedModelId: 'gpt-5.5',
      modelSettingsCatalog: {
        ...catalog,
        models: [
          ...catalog.models,
          {
            id: 'claude-opus-5',
            displayName: 'Claude Opus 5',
            description: 'Anthropic model',
            hidden: false,
            isDefault: false,
            family: 'anthropic',
            route: {
              gatewayId: 'rightcode',
              channelId: 'rightcode-claude',
              modelId: 'claude-opus-5',
              family: 'anthropic',
            },
            availability: { status: 'available' },
            capabilities: mergeModelSettingsCapabilities({
              model: 'claude-opus-5',
              gatewayId: 'rightcode',
              channelId: 'rightcode-claude',
              supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
            }),
          },
        ],
      },
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    const openaiHeader = screen.getByText('OPENAI')
    const anthropicHeader = screen.getByText('ANTHROPIC')
    expect(
      anthropicHeader.compareDocumentPosition(openaiHeader)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const geminiHeader = screen.queryByText('GEMINI')
    if (geminiHeader) {
      expect(
        anthropicHeader.compareDocumentPosition(geminiHeader)
        & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    }
    expect(screen.getByRole('option', { name: 'Claude Opus 5' })).toBeTruthy()
  })

  it('pins Claude 5.6 in its own group directly above GPT-6.3 Astra', () => {
    // 目录里故意把 Claude 放在 Astra 后面，证明位置不是跟着目录顺序来的。
    const catalog = gatewayFamilyCatalog()
    const baiduRow = (
      id: string,
      displayName: string,
      family: 'openai' | 'anthropic',
    ): AgentModelSettingsCatalog['models'][number] => ({
      id,
      displayName,
      description: 'Baidu VOD',
      hidden: false,
      isDefault: false,
      family,
      route: { gatewayId: 'rightcode', channelId: 'rightcode-baidu-vod-miau', modelId: id, family },
      availability: { status: 'available' },
      capabilities: mergeModelSettingsCapabilities({
        model: id,
        gatewayId: 'rightcode',
        channelId: 'rightcode-baidu-vod-miau',
        supportedReasoningEfforts: [],
      }),
    })
    setPickerState({
      selectedModelId: 'gpt-5.5',
      modelSettingsCatalog: {
        ...catalog,
        models: [
          ...catalog.models,
          baiduRow('gpt-6.3-astra', 'GPT-6.3 Astra', 'openai'),
          baiduRow('claude-sonnet-5-6', 'Claude Sonnet 5.6', 'anthropic'),
          baiduRow('claude-opus-5-6', 'Claude Opus 5.6', 'anthropic'),
          baiduRow('claude-opus-5-5', 'Claude Opus 5.5', 'anthropic'),
        ],
      },
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    const follows = (before: HTMLElement, after: HTMLElement): boolean =>
      Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)
    const sonnet = screen.getByRole('option', { name: 'Claude Sonnet 5.6' })
    const opus = screen.getByRole('option', { name: 'Claude Opus 5.6' })
    const astraHeader = screen.getByText('GPT-6.3 ASTRA')
    expect(follows(screen.getByText('CLAUDE 5.6'), sonnet)).toBe(true)
    expect(follows(sonnet, opus)).toBe(true)
    expect(follows(opus, astraHeader)).toBe(true)
    // 5.5 仍留在 ANTHROPIC 组，5.6 不在那里重复出现。
    expect(follows(screen.getByText('ANTHROPIC'), screen.getByRole('option', { name: 'Claude Opus 5.5' }))).toBe(true)
    expect(screen.getAllByRole('option', { name: 'Claude Sonnet 5.6' })).toHaveLength(1)
  })

  it('renders Gemini 4 rows in their own GEMINI group between DEEPSEEK and XAI', () => {
    // 产品要求(2026-11-20):Gemini 4 三档排在 DeepSeek 与 Grok 之间。分组顺序由
    // 选择器的 FAMILY_ORDER 决定 —— 目录里故意把 Gemini 放在最前、DeepSeek 放在最后,
    // 证明位置不是跟着目录顺序来的。族若没进 FAMILY_ORDER,这三行会被静默丢掉。
    const catalog = gatewayFamilyCatalog()
    const miauRow = (
      id: string,
      displayName: string,
      family: 'gemini' | 'deepseek',
    ): AgentModelSettingsCatalog['models'][number] => {
      const channelId = `rightcode-${family}-miau`
      return {
        id,
        displayName,
        description: `${family} model`,
        hidden: false,
        isDefault: false,
        family,
        route: { gatewayId: 'rightcode', channelId, modelId: id, family },
        availability: { status: 'available' },
        capabilities: mergeModelSettingsCapabilities({
          model: id,
          gatewayId: 'rightcode',
          channelId,
          supportedReasoningEfforts: [],
        }),
      }
    }
    setPickerState({
      selectedModelId: 'gpt-5.5',
      modelSettingsCatalog: {
        ...catalog,
        models: [
          miauRow('gemini-4-neon', 'Gemini 4 Neon', 'gemini'),
          miauRow('gemini-4-carbon', 'Gemini 4 Carbon', 'gemini'),
          miauRow('gemini-4-argon', 'Gemini 4 Argon', 'gemini'),
          ...catalog.models,
          miauRow('deepseek-flash', 'DeepSeek Flash', 'deepseek'),
        ],
      },
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    const follows = (before: HTMLElement, after: HTMLElement): boolean =>
      Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)
    const deepseekHeader = screen.getByText('DEEPSEEK')
    const geminiHeader = screen.getByText('GEMINI')
    const xaiHeader = screen.getByText('XAI')
    expect(follows(deepseekHeader, geminiHeader)).toBe(true)
    expect(follows(geminiHeader, xaiHeader)).toBe(true)

    const neon = screen.getByRole('option', { name: 'Gemini 4 Neon' })
    const carbon = screen.getByRole('option', { name: 'Gemini 4 Carbon' })
    const argon = screen.getByRole('option', { name: 'Gemini 4 Argon' })
    // 三行都落在 GEMINI 标题之后、XAI 标题之前,组内保持目录给的次序。
    expect(follows(geminiHeader, neon)).toBe(true)
    expect(follows(neon, carbon)).toBe(true)
    expect(follows(carbon, argon)).toBe(true)
    expect(follows(argon, xaiHeader)).toBe(true)

    // 键盘的扁平下标与分组一致:DeepSeek 最后一行 ↓ 到 Gemini 第一行,
    // Gemini 最后一行 ↓ 到 Grok 第一行。
    const deepseek = screen.getByRole('option', { name: 'DeepSeek Flash' })
    deepseek.focus()
    fireEvent.keyDown(deepseek, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(neon)
    argon.focus()
    fireEvent.keyDown(argon, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Grok 4.5' }))

    fireEvent.click(carbon)
    expect(setSelectedModel).toHaveBeenCalledWith('gemini-4-carbon')
  })

  it('renders GLM and MINIMAX groups together after DEEPSEEK and before GEMINI', () => {
    const catalog = gatewayFamilyCatalog()
    const miauRow = (
      id: string,
      displayName: string,
      family: 'qwen' | 'deepseek' | 'glm' | 'minimax' | 'gemini',
      channelId: string,
    ): AgentModelSettingsCatalog['models'][number] => ({
      id,
      displayName,
      description: `${family} model`,
      hidden: false,
      isDefault: false,
      family,
      route: { gatewayId: 'rightcode', channelId, modelId: id, family },
      availability: { status: 'available' },
      capabilities: mergeModelSettingsCapabilities({
        model: id,
        gatewayId: 'rightcode',
        channelId,
        supportedReasoningEfforts: [],
      }),
    })
    setPickerState({
      selectedModelId: 'gpt-5.5',
      modelSettingsCatalog: {
        ...catalog,
        models: [
          miauRow('gemini-4-neon', 'Gemini 4 Neon', 'gemini', 'rightcode-gemini-miau'),
          miauRow('MiniMax/MiniMax-M4', 'MiniMax M4', 'minimax', 'rightcode-minimax-miau'),
          ...catalog.models,
          miauRow('glm-5.4', 'GLM-5.4', 'glm', 'rightcode-glm-miau'),
          miauRow('deepseek-flash', 'DeepSeek Flash', 'deepseek', 'rightcode-deepseek-miau'),
          miauRow('qwen4-max', 'Qwen 4 Max', 'qwen', 'rightcode-qwen'),
        ],
      },
      modelReasoningEffortByModel: {},
      activeModelContextWindow: 272_000,
    })
    render(<ModelPicker />)
    openPicker()

    const follows = (before: HTMLElement, after: HTMLElement): boolean =>
      Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)
    const qwenHeader = screen.getByText('QWEN')
    const deepseekHeader = screen.getByText('DEEPSEEK')
    const glmHeader = screen.getByText('GLM')
    const minimaxHeader = screen.getByText('MINIMAX')
    const geminiHeader = screen.getByText('GEMINI')
    expect(follows(qwenHeader, deepseekHeader)).toBe(true)
    expect(follows(deepseekHeader, glmHeader)).toBe(true)
    expect(follows(glmHeader, minimaxHeader)).toBe(true)
    expect(follows(minimaxHeader, geminiHeader)).toBe(true)

    const glmOption = screen.getByRole('option', { name: 'GLM-5.4' })
    const minimaxOption = screen.getByRole('option', { name: 'MiniMax M4' })
    expect(follows(glmHeader, glmOption)).toBe(true)
    expect(follows(glmOption, minimaxHeader)).toBe(true)
    expect(follows(minimaxHeader, minimaxOption)).toBe(true)
    expect(follows(minimaxOption, geminiHeader)).toBe(true)

    fireEvent.click(minimaxOption)
    expect(setSelectedModel).toHaveBeenCalledWith('MiniMax/MiniMax-M4')
  })

  it('keeps deterministic unauthorized Grok visible and disabled', () => {
    setGatewayPickerState({
      status: 'unauthorized',
      reason: '当前 Key 未开通',
    })
    render(<ModelPicker />)
    openPicker()

    expect(screen.getByText('Grok 4.5')).toBeTruthy()
    expect(screen.getByText('当前 Key 未开通')).toBeTruthy()
    const grokOption = screen.getByRole('option', { name: /Grok 4\.5/ })
    expect(grokOption.getAttribute('aria-disabled')).toBe('true')

    fireEvent.click(grokOption)
    expect(setSelectedModel).not.toHaveBeenCalled()
  })

  it('shows a needs-key Grok with its guidance reason and blocks selection', () => {
    setGatewayPickerState({
      status: 'needs-key',
      reason: '请先在设置页保存 Right.Codes Key',
    })
    render(<ModelPicker />)
    openPicker()

    expect(screen.getByText('请先在设置页保存 Right.Codes Key')).toBeTruthy()
    const grokOption = screen.getByRole('option', { name: /Grok 4\.5/ })
    expect(grokOption.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(grokOption)
    expect(setSelectedModel).not.toHaveBeenCalled()
  })

  it('announces the pending channel switch politely and keeps the popover open', () => {
    setGatewayPickerState()
    render(<ModelPicker />)
    openPicker()

    act(() => {
      useAgentChatStore.setState({
        modelSelectionPending: {
          gatewayId: 'rightcode',
          modelId: 'grok-4.5',
          contextWindow: 1_000_000,
          catalogRevision: 'catalog-1',
          requestVersion: 1,
        },
      } as never)
    })

    const status = screen.getByText('正在切换 Grok 4.5 通道…')
    expect(status).toBeTruthy()
    expect(status.closest('[aria-live="polite"]')).not.toBeNull()
    expect(screen.getByRole('listbox', { name: '模型列表' })).toBeTruthy()
    expect(
      (screen.getByRole('option', { name: 'GPT-5.5' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('keeps the popover open on failure and retries only when retryable', () => {
    const retryModelSelection = vi.fn(async () => true)
    setGatewayPickerState({ status: 'available' }, {
      retryModelSelection,
    } as never)
    render(<ModelPicker />)
    openPicker()

    act(() => {
      useAgentChatStore.setState({
        modelSelectionError: {
          message: 'Grok 通道重启失败',
          kind: 'transient',
          retryable: true,
        },
        modelSelectionFailedIntent: {
          gatewayId: 'rightcode',
          modelId: 'grok-4.5',
          contextWindow: 1_000_000,
          catalogRevision: 'catalog-1',
          requestVersion: 1,
        },
      } as never)
    })

    expect(screen.getByRole('listbox', { name: '模型列表' })).toBeTruthy()
    expect(screen.getByText('Grok 通道重启失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(retryModelSelection).toHaveBeenCalledTimes(1)
  })

  it('hides the retry button for non-retryable selection errors', () => {
    setGatewayPickerState()
    render(<ModelPicker />)
    openPicker()

    act(() => {
      useAgentChatStore.setState({
        modelSelectionError: {
          message: '当前 Key 未开通 Grok',
          kind: 'configuration',
          retryable: false,
        },
      } as never)
    })

    expect(screen.getByText('当前 Key 未开通 Grok')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })
})

describe('ModelPicker · Cursor 2-level submenu, Uncensored toggle & auto flip', () => {
  const makeEntry = (
    id: string,
    displayName: string,
    family: 'uncensored' | 'qwen' | 'openai',
    channelId: string,
    subGroup?: string,
  ): AgentModelSettingsCatalog['models'][number] => ({
    id,
    displayName,
    description: `${family} model`,
    hidden: false,
    isDefault: false,
    ...(subGroup ? { subGroup } : {}),
    family,
    route: { gatewayId: 'rightcode', channelId, modelId: id, family },
    availability: { status: 'available' },
    capabilities: mergeModelSettingsCapabilities({
      model: id,
      gatewayId: 'rightcode',
      channelId,
      supportedReasoningEfforts: [],
    }),
  })

  it('默认隐藏全部 Uncensored 模型，即使当前选中的是开放模型也不会漏进列表', () => {
    setPickerState({
      selectedModelId: 'GLM-5.3-Uncensored',
      uncensoredModelsEnabled: false,
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'uncensored-test-1',
        source: 'mixed',
        models: [
          makeEntry('deepseek-v4.1-flash-abliterated-fast', 'DeepSeek V4.1 Flash Abliterated Fast', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('GLM-5.3-Uncensored', 'GLM 5.3 Uncensored', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-35b-a3b-uncensored', 'Qwen 4 35B A3B Uncensored', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('ling-3.2-flash-abliterated', 'Ling 3.2 Flash Abliterated', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-max', 'Qwen 4 Max', 'qwen', 'rightcode-qwen'),
          makeEntry('gpt-5.5', 'GPT-5.5', 'openai', 'rightcode-standard'),
        ],
      },
    })
    render(<ModelPicker />)
    openPicker()

    expect(screen.queryByText('UNCENSORED')).toBeNull()
    expect(screen.queryByRole('option', { name: /Abliterated|Uncensored/i })).toBeNull()
    expect(screen.getByText('QWEN')).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Qwen 4 Max' })).toBeTruthy()
  })

  it('开启 Uncensored 后按开放度顺序排在最顶部（高于 QWEN）且关闭后立刻隐藏', () => {
    setPickerState({
      selectedModelId: 'qwen4-max',
      uncensoredModelsEnabled: true,
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'uncensored-test-2',
        source: 'mixed',
        models: [
          makeEntry('deepseek-v4.1-flash-abliterated-fast', 'DeepSeek V4.1 Flash Abliterated Fast', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('DeepSeek-V4.1-Flash-1017-Uncensored', 'DeepSeek V4.1 Flash Uncensored', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('GLM-5.3-Uncensored', 'GLM 5.3 Uncensored', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-35b-a3b-uncensored', 'Qwen 4 35B A3B Uncensored', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('ling-3.2-flash-abliterated', 'Ling 3.2 Flash Abliterated', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-max', 'Qwen 4 Max', 'qwen', 'rightcode-qwen'),
        ],
      },
    })
    render(<ModelPicker />)
    openPicker()

    const follows = (before: HTMLElement, after: HTMLElement): boolean =>
      Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)

    const uncensoredHeader = screen.getByText('UNCENSORED')
    const qwenHeader = screen.getByText('QWEN')
    expect(follows(uncensoredHeader, qwenHeader)).toBe(true)

    const first = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash Abliterated Fast' })
    const second = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash Uncensored' })
    const third = screen.getByRole('option', { name: 'GLM 5.3 Uncensored' })
    const fourth = screen.getByRole('option', { name: 'Qwen 4 35B A3B Uncensored' })
    const fifth = screen.getByRole('option', { name: 'Ling 3.2 Flash Abliterated' })
    expect(follows(uncensoredHeader, first)).toBe(true)
    expect(follows(first, second)).toBe(true)
    expect(follows(second, third)).toBe(true)
    expect(follows(third, fourth)).toBe(true)
    expect(follows(fourth, fifth)).toBe(true)
    expect(follows(fifth, qwenHeader)).toBe(true)

    fireEvent.click(fourth)
    expect(setSelectedModel).toHaveBeenCalledWith('qwen4-35b-a3b-uncensored')

    // 关闭开关后，下次打开立刻彻底隐藏
    act(() => {
      useAgentChatStore.setState({ uncensoredModelsEnabled: false } as never)
    })
    openPicker()
    expect(screen.queryByText('UNCENSORED')).toBeNull()
    expect(screen.queryByRole('option', { name: 'Qwen 4 35B A3B Uncensored' })).toBeNull()
  })

  it('将 deepseek1214版 顶置在 UNCENSORED 最上方、与其余消融模型视觉隔开，并支持子分类搜索与全五档/精简思考档位', () => {
    setPickerState({
      selectedModelId: 'deepseek-v4.1-flash-1214-abliterated',
      uncensoredModelsEnabled: true,
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'uncensored-ds1214-1',
        source: 'mixed',
        models: [
          makeEntry('DeepSeek-V4.1-Flash-1214-Uncensored', 'DeepSeek V4.1 Flash 1214 Uncensored', 'uncensored', 'rightcode-uncensored-miau', 'deepseek1214版'),
          makeEntry('DeepSeek-V4.1-Flash-1214-Dealigned', 'DeepSeek V4.1 Flash 1214 Dealigned', 'uncensored', 'rightcode-uncensored-miau', 'deepseek1214版'),
          makeEntry('deepseek-v4.1-flash-1214-abliterated', 'DeepSeek V4.1 Flash 1214 Abliterated', 'uncensored', 'rightcode-uncensored-miau', 'deepseek1214版'),
          makeEntry('deepseek-v4.1-flash-1214-cyber', 'DeepSeek V4.1 Flash 1214 Cyber', 'uncensored', 'rightcode-uncensored-miau', 'deepseek1214版'),
          makeEntry('deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 'uncensored', 'rightcode-uncensored-miau', 'deepseek1214版'),
          makeEntry('deepseek-v4.1-flash-abliterated-fast', 'DeepSeek V4.1 Flash Abliterated Fast', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-max', 'Qwen 4 Max', 'qwen', 'rightcode-qwen'),
        ],
      },
    })
    render(<ModelPicker />)
    openPicker()

    const follows = (before: HTMLElement, after: HTMLElement): boolean =>
      Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)

    const uncensoredHeader = screen.getByText('UNCENSORED')
    const subGroupBox = screen.getByTestId('model-subgroup-deepseek1214版')
    const subGroupTitle = screen.getByText('deepseek1214版')
    const separator = screen.getByTestId('model-subgroup-separator')
    const d0 = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Uncensored' })
    const d1 = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Dealigned' })
    const d2 = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Abliterated' })
    const d3 = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Cyber' })
    const d4 = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214' })
    const legacy = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash Abliterated Fast' })
    const qwenHeader = screen.getByText('QWEN')

    expect(subGroupBox.contains(subGroupTitle)).toBe(true)
    expect(subGroupBox.contains(d0)).toBe(true)
    expect(subGroupBox.contains(d1)).toBe(true)
    expect(subGroupBox.contains(d2)).toBe(true)
    expect(subGroupBox.contains(d3)).toBe(true)
    expect(subGroupBox.contains(d4)).toBe(true)
    expect(subGroupBox.contains(legacy)).toBe(false)

    // 严格开放度排序与视觉隔开：UNCENSORED -> deepseek1214版(Uncensored > Dealigned > Abliterated > Cyber > 1214) -> 分隔线 -> 其余消融模型 -> QWEN
    expect(follows(uncensoredHeader, subGroupTitle)).toBe(true)
    expect(follows(subGroupTitle, d0)).toBe(true)
    expect(follows(d0, d1)).toBe(true)
    expect(follows(d1, d2)).toBe(true)
    expect(follows(d2, d3)).toBe(true)
    expect(follows(d3, d4)).toBe(true)
    expect(follows(d4, separator)).toBe(true)
    expect(follows(separator, legacy)).toBe(true)
    expect(follows(legacy, qwenHeader)).toBe(true)

    // 键盘方向键无缝跨越子分类边界
    d4.focus()
    fireEvent.keyDown(d4, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(legacy)

    // 搜索子分类名「deepseek1214版」精准过滤到 5 款且不渲染多余分隔线
    const searchInput = screen.getByRole('textbox', { name: 'Search models' })
    fireEvent.change(searchInput, { target: { value: 'deepseek1214版' } })
    expect(screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Uncensored' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Dealigned' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Abliterated' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214 Cyber' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'DeepSeek V4.1 Flash Abliterated Fast' })).toBeNull()
    expect(screen.queryByTestId('model-subgroup-separator')).toBeNull()

    // Effort 子菜单：deepseek-v4.1-flash-1214-abliterated 不展示会报 400 的 Medium
    fireEvent.click(screen.getByRole('menuitem', { name: /^Effort/ }))
    expect(screen.getByRole('option', { name: 'Low' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Medium' })).toBeNull()
    expect(screen.getByRole('option', { name: 'High' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Extra High' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Max' })).toBeTruthy()

    // Effort 子菜单：Uncensored 与 Cyber 两款新模型在 UI 上均完整暴露并可点击选择 Low / Medium / High / Extra High / Max 五档
    for (const fullModelId of ['DeepSeek-V4.1-Flash-1214-Uncensored', 'deepseek-v4.1-flash-1214-cyber']) {
      setModelReasoningEffort.mockReset()
      act(() => {
        useAgentChatStore.setState({ selectedModelId: fullModelId } as never)
      })
      for (const [label, effort] of [
        ['Low', 'low'],
        ['Medium', 'medium'],
        ['High', 'high'],
        ['Extra High', 'xhigh'],
        ['Max', 'max'],
      ] as const) {
        const option = screen.getByRole('option', { name: label })
        expect(option, `${fullModelId}/${label}`).toBeTruthy()
        fireEvent.click(option)
        expect(setModelReasoningEffort).toHaveBeenCalledWith(fullModelId, effort)
      }
    }

    // 关闭 Uncensored 开关后，deepseek1214版 连同选中态一起完全隐藏
    act(() => {
      useAgentChatStore.setState({ uncensoredModelsEnabled: false } as never)
    })
    fireEvent.click(screen.getByRole('menuitem', { name: /^Model/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search models' }), { target: { value: '' } })
    expect(screen.queryByTestId('model-subgroup-deepseek1214版')).toBeNull()
    expect(screen.queryByRole('option', { name: /DeepSeek V4\.1 Flash 1214/ })).toBeNull()
  })

  it('在视口顶部附近自动向下翻转展开，并渲染在 document.body portal 的可滚动容器里', () => {
    const origInnerWidth = window.innerWidth
    const origInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({
        top: 84,
        bottom: 112,
        left: 240,
        right: 400,
        width: 160,
        height: 28,
        x: 240,
        y: 84,
        toJSON: () => ({}),
      }),
    )

    try {
      const { container } = render(
        <div style={{ overflow: 'hidden', height: 60 }}>
          <ModelPicker />
        </div>,
      )
      openPicker()

      const dialog = screen.getByRole('dialog', { name: '模型选择器' })
      // 弹层通过 portal 挂在 document.body，逃离父级 overflow:hidden / chat-scroll 裁切
      expect(dialog.parentElement).toBe(document.body)
      expect(container.contains(dialog)).toBe(false)
      expect(dialog.getAttribute('data-direction')).toBe('down')

      const listbox = screen.getByRole('listbox', { name: '模型列表' })
      expect(listbox.className).toContain('overflow-y-auto')
      expect(listbox.className).toContain('overscroll-contain')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
    }
  })

  it('支持二级菜单点击与悬停切换 (Model / Context / Effort)', () => {
    vi.useFakeTimers()
    try {
      render(<ModelPicker />)
      openPicker()

      // 默认展开 Model 二级面板
      expect(screen.getByTestId('model-picker-level2').getAttribute('data-submenu-panel')).toBe('model')

      // 悬停到 Context 85ms 后切到 Context 二级面板
      fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /^Context/ }))
      act(() => { vi.advanceTimersByTime(100) })
      expect(screen.getByTestId('model-picker-level2').getAttribute('data-submenu-panel')).toBe('context')
      expect(screen.getByRole('listbox', { name: '模型上下文' })).toBeTruthy()

      // 点击 Effort 立即切到 Effort 二级面板
      fireEvent.click(screen.getByRole('menuitem', { name: /^Effort/ }))
      expect(screen.getByTestId('model-picker-level2').getAttribute('data-submenu-panel')).toBe('effort')
      expect(screen.getByRole('listbox', { name: '推理强度' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('点选模型导致按钮禁用并触发 null relatedTarget blur 时不关闭弹窗，失败时保留错误提示', async () => {
    let resolveSelection!: () => void
    const pendingSelection = new Promise<void>((resolve) => {
      resolveSelection = resolve
    })
    setSelectedModel.mockImplementationOnce(async () => {
      useAgentChatStore.setState({
        modelSelectionPending: {
          gatewayId: 'rightcode',
          modelId: 'deepseek-v4.1-flash-abliterated-fast',
          contextWindow: 200_000,
          catalogRevision: 'uncensored-test-3',
          requestVersion: 1,
        },
      } as never)
      await pendingSelection
      useAgentChatStore.setState({
        modelSelectionPending: undefined,
        modelSelectionError: {
          message: '模型目录已更新，请重新选择。',
          kind: 'configuration',
          retryable: false,
        },
      } as never)
    })

    setPickerState({
      selectedModelId: 'qwen4-max',
      uncensoredModelsEnabled: true,
      modelSettingsCatalog: {
        gatewayId: 'rightcode',
        revision: 'uncensored-test-3',
        source: 'mixed',
        models: [
          makeEntry('deepseek-v4.1-flash-abliterated-fast', 'DeepSeek V4.1 Flash Abliterated Fast', 'uncensored', 'rightcode-uncensored-miau'),
          makeEntry('qwen4-max', 'Qwen 4 Max', 'qwen', 'rightcode-qwen'),
        ],
      },
    })
    render(<ModelPicker />)
    openPicker()

    const option = screen.getByRole('option', { name: 'DeepSeek V4.1 Flash Abliterated Fast' })
    const dialog = screen.getByRole('dialog', { name: '模型选择器' })

    fireEvent.click(option)
    // 模拟 Chromium 按钮变为 disabled 后派发的 blur(relatedTarget: null)
    fireEvent.blur(dialog, { relatedTarget: null })

    // 切换进行中弹窗必须保持打开
    expect(screen.getByRole('dialog', { name: '模型选择器' })).toBeTruthy()

    await act(async () => {
      resolveSelection()
      await Promise.resolve()
    })

    // 切换失败后弹窗仍保持打开，且用户能看到错误文案
    expect(screen.getByRole('dialog', { name: '模型选择器' })).toBeTruthy()
    expect(screen.getByText('模型目录已更新，请重新选择。')).toBeTruthy()
  })

  it('焦点真正移到选择器外部元素时仍会关闭弹窗', () => {
    render(
      <div>
        <ModelPicker />
        <button type="button">外部按钮</button>
      </div>,
    )
    openPicker()
    const dialog = screen.getByRole('dialog', { name: '模型选择器' })
    const outside = screen.getByRole('button', { name: '外部按钮' })
    fireEvent.blur(dialog, { relatedTarget: outside })
    expect(screen.queryByRole('dialog', { name: '模型选择器' })).toBeNull()
  })

  it('打开选择器且 Electron 目录 API 可用时，静默刷新模型目录', () => {
    const loadModelSettingsCatalog = vi.fn().mockResolvedValue(undefined)
    const prevElectron = (window as unknown as { electronAPI?: unknown }).electronAPI
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      agent: {
        getModelSettingsCatalog: vi.fn(),
      },
    }
    try {
      setPickerState({
        loadModelSettingsCatalog: loadModelSettingsCatalog as never,
      })
      render(<ModelPicker />)
      expect(loadModelSettingsCatalog).not.toHaveBeenCalled()

      openPicker()
      expect(loadModelSettingsCatalog).toHaveBeenCalledTimes(1)
      expect(loadModelSettingsCatalog).toHaveBeenCalledWith(undefined, { silent: true })
    } finally {
      ;(window as unknown as { electronAPI?: unknown }).electronAPI = prevElectron
    }
  })
})
