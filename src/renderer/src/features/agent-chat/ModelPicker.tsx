import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ASTRA_MODEL_ID,
  CANONICAL_MODEL_SETTINGS_ROWS,
  isModelReasoningEffort,
  mergeModelSettingsCapabilities,
  type CanonicalModelTier,
  type ModelReasoningEffort,
} from '../../../../shared/modelSettings'
import type {
  AgentModelFamily,
  AgentModelRoute,
  AgentModelSettingsEntry,
} from '../../../../types/agent'
import {
  builtinGateways,
  inferModelFamily,
  ModelUnavailableInGatewayError,
  resolveAuthorizedGatewayModelRoute,
  type AuthorizedGatewayRouteContext,
} from '../../../../main/agent/gatewayModelRouting'
import { findModel } from './models'
import { formatContextWindow } from './ModelSettingsPanel'
import { useAgentChatStore } from './store'
import { useFloatingPopoverPlacement } from './usePopoverPlacement'
import { getAgentApi } from '../../utils/agentBridge'

// UNCENSORED 在最上方；GPT-6.3 Astra 单独插在它和千问之间。
// 其余：QWEN > DEEPSEEK > GLM > MINIMAX > ANTHROPIC > GEMINI > XAI > OPENAI > OTHER。
// Every `AgentModelFamily` member must appear here or it is silently dropped.
const FAMILY_ORDER: readonly AgentModelFamily[] = [
  'uncensored',
  'qwen',
  'deepseek',
  'glm',
  'minimax',
  'anthropic',
  'gemini',
  'xai',
  'openai',
  'other',
]
const ASTRA_PINNED_MODEL_ID = 'gpt-6.3-astra'
// 两个 Claude 5.6 单独成组，置顶在 GPT-6.3 Astra 正上方。
const CLAUDE_PINNED_MODEL_IDS: ReadonlySet<string> = new Set(['claude-sonnet-5-6', 'claude-opus-5-6'])

const FAMILY_LABEL: Record<AgentModelFamily, string> = {
  uncensored: 'UNCENSORED',
  openai: 'OPENAI',
  xai: 'XAI',
  anthropic: 'ANTHROPIC',
  qwen: 'QWEN',
  glm: 'GLM',
  minimax: 'MINIMAX',
  deepseek: 'DEEPSEEK',
  gemini: 'GEMINI',
  other: 'OTHER',
}

type ActiveSubmenu = 'model' | 'context' | 'effort'

const DEFAULT_GATEWAY_ID = builtinGateways()[0]?.id ?? 'apiyi'
const POPOVER_PREFERRED_WIDTH = 504
const POPOVER_PREFERRED_HEIGHT = 400
const HOVER_INTENT_MS = 85

function gatewayDisplayName(gatewayId: string): string {
  return builtinGateways().find((gateway) => gateway.id === gatewayId)?.name
    ?? gatewayId
}

const TIER_BADGE: Record<CanonicalModelTier, string> = {
  Fast: 'text-emerald-300/90 bg-emerald-500/10 border-emerald-400/30',
  Medium: 'text-cyan-300/90 bg-cyan-500/10 border-cyan-400/30',
  High: 'text-amber-300/90 bg-amber-500/10 border-amber-400/30',
  'Extra High': 'text-fuchsia-300/90 bg-fuchsia-500/10 border-fuchsia-400/30',
}

const REASONING_LABELS: Record<ModelReasoningEffort, string> = {
  auto: 'Auto',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}

interface PickerModel extends AgentModelSettingsEntry {
  label: string
  tier: CanonicalModelTier
}

interface PickerModelSection {
  key: string
  subGroup?: string
  items: PickerModel[]
}

function partitionBySubGroup(items: readonly PickerModel[]): PickerModelSection[] {
  const sections: PickerModelSection[] = []
  for (const item of items) {
    const subGroup = item.subGroup?.trim() || undefined
    const last = sections[sections.length - 1]
    if (last && last.subGroup === subGroup) {
      last.items.push(item)
    } else {
      sections.push({
        key: subGroup ? `sub:${subGroup}:${sections.length}` : `default:${sections.length}`,
        subGroup,
        items: [item],
      })
    }
  }
  return sections
}

interface ModelPickerProps {
  disabled?: boolean
}

function tryEntryRoute(
  gatewayId: string,
  routeSource: AuthorizedGatewayRouteContext['source'],
  modelId: string,
): AgentModelRoute | undefined {
  try {
    return resolveAuthorizedGatewayModelRoute({ source: routeSource, gatewayId }, modelId)
  } catch (error) {
    if (error instanceof ModelUnavailableInGatewayError) return undefined
    throw error
  }
}

function conservativeEntry(
  gatewayId: string,
  route: AgentModelRoute,
  row: {
    id: string
    displayName: string
    description: string
    isDefault: boolean
    subGroup?: string
  },
): AgentModelSettingsEntry {
  const capabilities = mergeModelSettingsCapabilities({
    model: row.id,
    gatewayId: route.gatewayId,
    channelId: route.channelId,
    supportedReasoningEfforts: [],
  })
  return {
    ...row,
    ...(row.subGroup ? { subGroup: row.subGroup } : {}),
    hidden: false,
    family: route.family,
    route,
    availability: { status: 'available' },
    capabilities: {
      ...capabilities,
      contextOptions: capabilities.contextOptions.map((option) => ({
        ...option,
        conservative: true,
      })),
    },
  }
}

function conservativeFallbackRows(
  gatewayId: string,
  routeSource: AuthorizedGatewayRouteContext['source'],
): AgentModelSettingsEntry[] {
  const rows: AgentModelSettingsEntry[] = []
  for (const row of CANONICAL_MODEL_SETTINGS_ROWS) {
    const route = tryEntryRoute(gatewayId, routeSource, row.id)
    if (route) {
      rows.push({
        ...conservativeEntry(gatewayId, route, row),
        hidden: row.pickerHidden === true,
      })
    }
  }
  return rows
}

function pickerModel(row: AgentModelSettingsEntry): PickerModel {
  return {
    ...row,
    label: row.displayName,
    tier: findModel(row.id)?.tier ?? 'Medium',
  }
}

function unknownModel(
  id: string,
  gatewayId: string,
  routeSource: AuthorizedGatewayRouteContext['source'],
): PickerModel {
  const metadata = findModel(id)
  const route = tryEntryRoute(gatewayId, routeSource, id) ?? {
    gatewayId,
    channelId: builtinGateways().find((gateway) => gateway.id === gatewayId)
      ?.defaultChannelId ?? `${gatewayId}-standard`,
    modelId: id,
    family: inferModelFamily(id),
  }
  return pickerModel(conservativeEntry(gatewayId, route, {
    id,
    displayName: metadata?.label ?? `Unknown · ${id}`,
    description:
      metadata?.description
      ?? '当前 Provider 提供的未识别模型；能力采用保守默认。',
    isDefault: false,
  }))
}

function moveListFocus(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  index: number,
  count: number,
  refs: { current: Array<HTMLButtonElement | null> },
): void {
  if (count === 0) return
  let target: number | null = null
  switch (event.key) {
    case 'ArrowUp':
      target = (index - 1 + count) % count
      break
    case 'ArrowDown':
      target = (index + 1) % count
      break
    case 'Home':
      target = 0
      break
    case 'End':
      target = count - 1
      break
    default:
      break
  }
  if (target === null) return
  event.preventDefault()
  refs.current[target]?.focus()
}

function ChevronRightIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden className="shrink-0 opacity-60">
      <path
        d="M4.5 2.5L8 6l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden className="shrink-0 text-cyan-300">
      <path
        d="M3.5 8.5L6.5 11.5L12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ModelPicker({ disabled }: ModelPickerProps) {
  const selectedModelId = useAgentChatStore((state) => state.selectedModelId)
  const catalog = useAgentChatStore((state) => state.modelSettingsCatalog)
  const uncensoredModelsEnabled = useAgentChatStore(
    (state) => state.uncensoredModelsEnabled,
  )
  const modelReasoningEffortByModel = useAgentChatStore(
    (state) => state.modelReasoningEffortByModel,
  )
  const activeModelContextWindow = useAgentChatStore(
    (state) => state.activeModelContextWindow,
  )
  const modelContextPending = useAgentChatStore(
    (state) => state.modelContextPending,
  )
  const modelSettingsLoading = useAgentChatStore(
    (state) => state.modelSettingsLoading,
  )
  const modelSettingsError = useAgentChatStore((state) => state.modelSettingsError)
  const modelSettingsPersistenceWarnings = useAgentChatStore(
    (state) => state.modelSettingsPersistenceWarnings,
  )
  const isRunning = useAgentChatStore((state) => state.isRunning)
  const hasPendingCollabMode = useAgentChatStore((state) =>
    state.threadId
      ? state.collabModePendingByThread[state.threadId] !== undefined
      : false,
  )
  const setSelectedModel = useAgentChatStore((state) => state.setSelectedModel)
  const setModelReasoningEffort = useAgentChatStore(
    (state) => state.setModelReasoningEffort,
  )
  const setModelContextWindow = useAgentChatStore(
    (state) => state.setModelContextWindow,
  )
  const astraFast = useAgentChatStore((state) => state.astraFast)
  const setAstraFast = useAgentChatStore((state) => state.setAstraFast)
  const loadModelSettingsCatalog = useAgentChatStore(
    (state) => state.loadModelSettingsCatalog,
  )
  const retryModelSelection = useAgentChatStore(
    (state) => state.retryModelSelection,
  )

  const modelSelectionPendingIntent = useAgentChatStore(
    (state) => state.modelSelectionPending,
  )
  const modelSelectionError = useAgentChatStore(
    (state) => state.modelSelectionError,
  )
  const storeSelectionPending = modelSelectionPendingIntent !== undefined
  const [isOpen, setIsOpen] = useState(false)
  const [activeSubmenu, setActiveSubmenu] = useState<ActiveSubmenu>('model')
  const [query, setQuery] = useState('')
  const [localSelectionPending, setModelSelectionPending] = useState(false)
  const modelSelectionPending = localSelectionPending || storeSelectionPending

  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const modelRefs = useRef<Array<HTMLButtonElement | null>>([])
  const contextRefs = useRef<Array<HTMLButtonElement | null>>([])
  const effortRefs = useRef<Array<HTMLButtonElement | null>>([])
  const focusFrameRef = useRef<number | null>(null)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selectionPendingRef = useRef(false)

  const floatingPlacement = useFloatingPopoverPlacement(
    triggerRef,
    popoverRef,
    isOpen,
    {
      preferredWidth: POPOVER_PREFERRED_WIDTH,
      preferredHeight: POPOVER_PREFERRED_HEIGHT,
      preferredDirection: 'up',
    },
  )

  const gatewayId = catalog?.gatewayId ?? DEFAULT_GATEWAY_ID
  const routeSource = catalog ? 'model-catalog' : 'builtin'
  const allRows = useMemo(
    () => catalog
      ? catalog.models
      : conservativeFallbackRows(gatewayId, routeSource),
    [catalog, gatewayId, routeSource],
  )
  const baseRows = useMemo(
    () => allRows
      .filter(
        (row) =>
          !row.hidden
          && (uncensoredModelsEnabled || row.family !== 'uncensored'),
      )
      .map(pickerModel),
    [allRows, uncensoredModelsEnabled],
  )
  const selectedVisible = baseRows.find((model) => model.id === selectedModelId)
  // 被藏起来(`hidden`)或 Uncensored 关闭时仍在目录里的模型：触发器照常按目录真实元数据显示；
  // `pickerHidden`（如 Qwen 3.7）保持在列表顶部钉住一次直到切走；
  // `uncensored` 在开关关闭时彻底从列表隐藏，确保关闭开关即全部隐藏。
  const selectedHiddenRow = useMemo(
    () => selectedVisible
      ? undefined
      : allRows.find((row) => row.id === selectedModelId),
    [allRows, selectedModelId, selectedVisible],
  )
  const selectedKnown = useMemo(
    () => selectedVisible
      ?? (selectedHiddenRow ? pickerModel(selectedHiddenRow) : undefined),
    [selectedHiddenRow, selectedVisible],
  )
  const selected = useMemo(
    () => selectedKnown ?? unknownModel(selectedModelId, gatewayId, routeSource),
    [gatewayId, routeSource, selectedKnown, selectedModelId],
  )
  const availableModels = useMemo(() => {
    if (selectedVisible) return baseRows
    if (selectedKnown && selectedKnown.family === 'uncensored' && !uncensoredModelsEnabled) {
      return baseRows
    }
    return [selected, ...baseRows]
  }, [baseRows, selected, selectedKnown, selectedVisible, uncensoredModelsEnabled])

  const reasoningEffort = modelReasoningEffortByModel[selectedModelId]
    ?? (
      isModelReasoningEffort(selected.capabilities.defaultReasoningEffort)
        ? selected.capabilities.defaultReasoningEffort
        : 'auto'
    )
  const reasoningLabel = REASONING_LABELS[reasoningEffort]
  const reasoningOptions: ModelReasoningEffort[] = useMemo(
    () => ['auto', ...selected.capabilities.supportedReasoningEfforts],
    [selected.capabilities.supportedReasoningEfforts],
  )
  const contextOptions = selected.capabilities.contextOptions
  const hasExperimentalContext = contextOptions.some((option) => option.experimental)

  const controlsDisabled =
    Boolean(disabled)
    || isRunning
    || hasPendingCollabMode
    || modelContextPending !== undefined
    || modelSelectionPending
  const settingsInteractionsDisabled = controlsDisabled || modelSettingsLoading
  const panelDisabled =
    Boolean(disabled)
    || isRunning
    || hasPendingCollabMode
    || modelSettingsLoading
    || modelContextPending !== undefined
    || modelSelectionPending
  const capabilitiesUnconfirmed =
    !catalog
    || catalog.source === 'fallback'
    || !selectedKnown

  const grouped = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    const filtered = normalizedQuery
      ? availableModels.filter((model) =>
          model.label.toLowerCase().includes(normalizedQuery)
          || model.id.toLowerCase().includes(normalizedQuery)
          || model.description.toLowerCase().includes(normalizedQuery)
          || (model.subGroup?.toLowerCase().includes(normalizedQuery) ?? false))
      : availableModels
    const buckets = new Map<AgentModelFamily, PickerModel[]>(
      FAMILY_ORDER.map((family) => [family, []]),
    )
    for (const model of filtered) buckets.get(model.family)?.push(model)
    const groups: Array<{
      key: string
      family: AgentModelFamily
      label: string
      items: PickerModel[]
      sections: PickerModelSection[]
    }> = []
    const claudePinned = filtered.filter((model) => CLAUDE_PINNED_MODEL_IDS.has(model.id))
    for (const family of FAMILY_ORDER) {
      let items = (buckets.get(family) ?? []).filter((model) => !CLAUDE_PINNED_MODEL_IDS.has(model.id))
      if (family === 'openai') {
        const pinned = items.filter((model) => model.id === ASTRA_PINNED_MODEL_ID)
        items = items.filter((model) => model.id !== ASTRA_PINNED_MODEL_ID)
        if (pinned.length > 0) {
          const qwenAt = groups.findIndex((group) => group.family === 'qwen')
          const uncensoredAt = groups.findIndex((group) => group.family === 'uncensored')
          const at = qwenAt >= 0 ? qwenAt : uncensoredAt >= 0 ? uncensoredAt + 1 : 0
          groups.splice(at, 0, {
            key: 'gpt-6.3-astra',
            family,
            label: 'GPT-6.3 ASTRA',
            items: pinned,
            sections: partitionBySubGroup(pinned),
          })
        }
      }
      if (items.length === 0) continue
      groups.push({
        key: family,
        family,
        label: FAMILY_LABEL[family],
        items,
        sections: partitionBySubGroup(items),
      })
    }
    if (claudePinned.length > 0) {
      const astraAt = groups.findIndex((group) => group.key === ASTRA_PINNED_MODEL_ID)
      const qwenAt = groups.findIndex((group) => group.family === 'qwen')
      const uncensoredAt = groups.findIndex((group) => group.family === 'uncensored')
      const at = astraAt >= 0 ? astraAt : qwenAt >= 0 ? qwenAt : uncensoredAt >= 0 ? uncensoredAt + 1 : 0
      groups.splice(at, 0, {
        key: 'claude-5-6',
        family: 'anthropic',
        label: 'CLAUDE 5.6',
        items: claudePinned,
        sections: partitionBySubGroup(claudePinned),
      })
    }
    return groups
  }, [availableModels, query])
  const flatModels = grouped.flatMap((group) => group.items)
  const flatIndexById = useMemo(
    () => new Map(flatModels.map((item, idx) => [item.id, idx])),
    [flatModels],
  )

  const pendingModelLabel = modelSelectionPendingIntent
    ? availableModels.find(
        (model) => model.id === modelSelectionPendingIntent.modelId,
      )?.label ?? modelSelectionPendingIntent.modelId
    : undefined
  const persistenceWarning = Object.values(modelSettingsPersistenceWarnings)
    .filter((warning): warning is string => Boolean(warning))
    .join('；')
  const settingsMessage = [modelSettingsError, persistenceWarning]
    .filter((message): message is string => Boolean(message))
    .join('；') || undefined
  const statusNotice = settingsMessage
    || (modelContextPending !== undefined ? '正在应用并恢复线程' : undefined)

  useLayoutEffect(() => {
    modelRefs.current.length = flatModels.length
  }, [flatModels.length])

  useLayoutEffect(() => {
    contextRefs.current.length = contextOptions.length
  }, [contextOptions.length])

  useLayoutEffect(() => {
    effortRefs.current.length = reasoningOptions.length
  }, [reasoningOptions.length])

  function clearHoverTimer(): void {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  useEffect(() => () => {
    clearHoverTimer()
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
    }
  }, [])

  function scheduleSubmenu(next: ActiveSubmenu): void {
    clearHoverTimer()
    if (next === activeSubmenu) return
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      setActiveSubmenu(next)
    }, HOVER_INTENT_MS)
  }

  function openSubmenuImmediately(next: ActiveSubmenu): void {
    clearHoverTimer()
    setActiveSubmenu(next)
  }

  function scheduleTriggerFocus(): void {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      if (triggerRef.current && !triggerRef.current.disabled) {
        triggerRef.current.focus()
      }
    })
  }

  function isNodeInsidePicker(node: Node | null): boolean {
    if (!node) return false
    return (
      rootRef.current?.contains(node) === true
      || popoverRef.current?.contains(node) === true
    )
  }

  function closePicker(restoreFocus: boolean, deferFocus = false): void {
    clearHoverTimer()
    const activeElement = document.activeElement
    const focusOwned =
      activeElement === null
      || activeElement === document.body
      || (activeElement instanceof Node && isNodeInsidePicker(activeElement))
    setIsOpen(false)
    setQuery('')
    setActiveSubmenu('model')
    if (restoreFocus && focusOwned) {
      if (deferFocus) scheduleTriggerFocus()
      else if (triggerRef.current && !triggerRef.current.disabled) {
        triggerRef.current.focus()
      }
    }
  }

  useEffect(() => {
    if (!isOpen) return undefined
    function onOutsidePointerDown(event: PointerEvent): void {
      if (!isNodeInsidePicker(event.target as Node | null)) {
        closePicker(false)
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closePicker(true)
    }
    document.addEventListener('pointerdown', onOutsidePointerDown)
    document.addEventListener('keydown', onKeyDown)
    if (activeSubmenu === 'model') {
      searchRef.current?.focus()
    }
    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    if (!getAgentApi()?.getModelSettingsCatalog) return
    const hasCatalog = useAgentChatStore.getState().modelSettingsCatalog !== undefined
    void loadModelSettingsCatalog(undefined, { silent: hasCatalog })
  }, [isOpen, loadModelSettingsCatalog])

  useEffect(() => {
    if (controlsDisabled && isOpen && !modelSelectionPending) closePicker(false)
  }, [controlsDisabled, isOpen, modelSelectionPending])

  async function handlePick(id: string): Promise<void> {
    if (settingsInteractionsDisabled || id === selectedModelId) return
    const target = availableModels.find((model) => model.id === id)
    if (target && target.availability.status !== 'available') return
    selectionPendingRef.current = true
    setModelSelectionPending(true)
    let selectionApplied = false
    try {
      selectionApplied = (await setSelectedModel(id)) === true
        || useAgentChatStore.getState().selectedModelId === id
    } finally {
      selectionPendingRef.current = false
      setModelSelectionPending(false)
    }
    if (selectionApplied) closePicker(true, true)
  }

  function handleContextPick(value: number): void {
    if (panelDisabled) return
    void setModelContextWindow(value).catch(() => undefined)
  }

  function handleEffortPick(effort: ModelReasoningEffort): void {
    if (panelDisabled) return
    setModelReasoningEffort(selectedModelId, effort)
  }

  function handleRootBlur(event: ReactFocusEvent<HTMLDivElement>): void {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && isNodeInsidePicker(nextTarget)) return
    // Clicking an option disables the focused button while switching models/context
    // or refreshing the catalog; Chromium emits blur with `relatedTarget === null`.
    // Keep the popover open so pending progress and any error banner stay visible.
    if (
      nextTarget === null
      && (
        selectionPendingRef.current
        || modelSelectionPending
        || modelContextPending !== undefined
        || modelSettingsLoading
      )
    ) {
      return
    }
    closePicker(false)
  }

  const direction = floatingPlacement?.direction ?? 'up'
  const layout = floatingPlacement?.layout ?? 'side-by-side'
  const maxHeight = floatingPlacement?.maxHeight ?? POPOVER_PREFERRED_HEIGHT
  const level2MaxHeight =
    layout === 'stacked' ? Math.max(150, maxHeight - 148) : maxHeight

  const portalStyle: CSSProperties = floatingPlacement
    ? {
        position: 'fixed',
        left: floatingPlacement.left,
        width: floatingPlacement.width,
        ...(floatingPlacement.direction === 'up'
          ? { bottom: floatingPlacement.bottom }
          : { top: floatingPlacement.top }),
      }
    : {
        position: 'fixed',
        left: 12,
        bottom: 48,
        width: POPOVER_PREFERRED_WIDTH,
      }

  const level1ItemClass = (active: boolean): string =>
    `flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-[12px] transition ${
      active
        ? 'bg-cyan-500/15 text-cyan-50'
        : 'text-zinc-200 hover:bg-zinc-800/75 hover:text-zinc-50'
    }`

  const popoverNode = isOpen ? (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="模型选择器"
      data-testid="model-picker-popover"
      data-direction={direction}
      data-layout={layout}
      style={portalStyle}
      onBlur={handleRootBlur}
      className={`z-[40005] flex gap-1.5 ${
        layout === 'stacked'
          ? direction === 'up'
            ? 'flex-col-reverse'
            : 'flex-col'
          : direction === 'up'
            ? 'flex-row items-end'
            : 'flex-row items-start'
      }`}
    >
      {/* Level 1: Cursor-style compact primary menu (Context / Effort / Model) */}
      <div
        data-testid="model-picker-level1"
        role="menu"
        aria-label="模型配置导航"
        onMouseLeave={clearHoverTimer}
        className={`${
          layout === 'stacked' ? 'w-full' : 'w-[196px] shrink-0'
        } rounded-xl border border-cyan-400/25 bg-zinc-950/95 p-1.5 shadow-[0_24px_60px_rgba(0,0,0,0.65)] backdrop-blur`}
      >
        {selected.id === ASTRA_MODEL_ID ? (
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={astraFast}
            aria-label="Fast"
            disabled={settingsInteractionsDisabled}
            onClick={() => setAstraFast(!astraFast)}
            className={level1ItemClass(false)}
          >
            <span className="shrink-0 font-medium">Fast</span>
            <span className="text-[11px] text-zinc-400">{astraFast ? 'On' : 'Off'}</span>
          </button>
        ) : null}

        <button
          type="button"
          role="menuitem"
          data-submenu="context"
          aria-expanded={activeSubmenu === 'context'}
          onMouseEnter={() => scheduleSubmenu('context')}
          onClick={() => openSubmenuImmediately('context')}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              openSubmenuImmediately('context')
            }
          }}
          className={level1ItemClass(activeSubmenu === 'context')}
        >
          <span className="shrink-0 font-medium">Context</span>
          <span className="flex min-w-0 items-center gap-1 text-[11px] text-zinc-400">
            <span className="truncate">{formatContextWindow(activeModelContextWindow)}</span>
            <ChevronRightIcon />
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-submenu="effort"
          aria-expanded={activeSubmenu === 'effort'}
          onMouseEnter={() => scheduleSubmenu('effort')}
          onClick={() => openSubmenuImmediately('effort')}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              openSubmenuImmediately('effort')
            }
          }}
          className={level1ItemClass(activeSubmenu === 'effort')}
        >
          <span className="shrink-0 font-medium">Effort</span>
          <span className="flex min-w-0 items-center gap-1 text-[11px] text-zinc-400">
            <span className="truncate">{reasoningLabel}</span>
            <ChevronRightIcon />
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-submenu="model"
          aria-expanded={activeSubmenu === 'model'}
          onMouseEnter={() => scheduleSubmenu('model')}
          onClick={() => openSubmenuImmediately('model')}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              openSubmenuImmediately('model')
            }
          }}
          className={level1ItemClass(activeSubmenu === 'model')}
        >
          <span className="shrink-0 font-medium">Model</span>
          <span className="flex min-w-0 items-center gap-1 text-[11px] text-zinc-400">
            <span className="truncate">{selected.label}</span>
            <ChevronRightIcon />
          </span>
        </button>

        <div className="mt-1 border-t border-zinc-800/80 px-2 pt-1.5 pb-0.5 text-[10px] text-zinc-500">
          Gateway · {gatewayDisplayName(gatewayId)}
        </div>

        {modelSelectionPendingIntent || modelSelectionError ? (
          <div className="mt-1 flex items-center justify-between gap-1.5 border-t border-zinc-800/80 px-2 pt-1.5">
            <div
              aria-live="polite"
              role="status"
              className={`min-w-0 truncate text-[10px] ${
                modelSelectionPendingIntent ? 'text-cyan-200/90' : 'text-amber-200/90'
              }`}
            >
              {modelSelectionPendingIntent
                ? `正在切换 ${pendingModelLabel} 通道…`
                : modelSelectionError?.message}
            </div>
            {!modelSelectionPendingIntent && modelSelectionError?.retryable === true ? (
              <button
                type="button"
                onClick={() => {
                  void retryModelSelection()
                }}
                className="shrink-0 rounded border border-amber-400/40 px-1.5 py-0.5 text-[10px] text-amber-200 transition hover:bg-amber-400/10"
              >
                重试
              </button>
            ) : null}
          </div>
        ) : null}

        {statusNotice ? (
          <div
            role="status"
            aria-live="polite"
            className={`mt-1 border-t border-zinc-800/80 px-2 pt-1.5 text-[10px] leading-4 ${
              settingsMessage ? 'text-rose-300' : 'text-amber-200/80'
            }`}
          >
            {statusNotice}
          </div>
        ) : null}
      </div>

      {/* Level 2: Secondary flyout panel (Model list / Context options / Effort options) */}
      <div
        data-testid="model-picker-level2"
        data-submenu-panel={activeSubmenu}
        onMouseEnter={clearHoverTimer}
        style={{ maxHeight: level2MaxHeight }}
        className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-cyan-400/25 bg-zinc-950/95 shadow-[0_24px_60px_rgba(0,0,0,0.65)] backdrop-blur"
      >
        {capabilitiesUnconfirmed ? (
          <div
            role="status"
            className="shrink-0 border-b border-amber-300/15 bg-amber-300/[0.04] px-3 py-1.5 text-[9px] leading-4 text-amber-200/80"
          >
            模型可用性与能力未确认 · 当前目录使用保守默认，实时 Codex 能力恢复后会自动更新。
          </div>
        ) : null}

        {activeSubmenu === 'model' ? (
          <>
            <div className="shrink-0 border-b border-zinc-800/80 p-2">
              <div className="relative flex items-center">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 16 16"
                  aria-hidden
                  className="pointer-events-none absolute left-2 text-zinc-500"
                >
                  <path
                    d="M7 2.5a4.5 4.5 0 1 0 2.9 7.94l2.83 2.83a.75.75 0 1 0 1.06-1.06l-2.83-2.83A4.5 4.5 0 0 0 7 2.5Zm-3 4.5a3 3 0 1 1 6 0 3 3 0 0 1-6 0Z"
                    fill="currentColor"
                  />
                </svg>
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      modelRefs.current
                        .slice(0, flatModels.length)
                        .find((node) => node !== null)
                        ?.focus()
                    }
                  }}
                  placeholder="Search models"
                  aria-label="Search models"
                  className="w-full rounded-md border border-zinc-800 bg-black/45 py-1 pl-7 pr-2 text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-cyan-400/45"
                />
              </div>
            </div>

            <div
              role="listbox"
              aria-label="模型列表"
              aria-busy={modelSelectionPending || modelSettingsLoading}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1"
            >
              {grouped.length === 0 ? (
                <div className="px-3 py-4 text-center text-[11px] text-zinc-500">
                  No models match.
                </div>
              ) : (
                grouped.map((group) => (
                  <div key={group.key} className="mb-1">
                    <div
                      className={`px-3 py-1 text-[9px] font-semibold uppercase tracking-[0.18em] ${
                        group.family === 'uncensored' ? 'text-rose-300/85' : 'text-zinc-500'
                      }`}
                    >
                      {group.label}
                    </div>
                    {group.sections.map((section, sectionIndex) => {
                      const hasNextSection = sectionIndex < group.sections.length - 1
                      const renderOption = (model: PickerModel, compactX: boolean) => {
                        const index = flatIndexById.get(model.id) ?? -1
                        const isActive = model.id === selectedModelId
                        const unavailable = model.availability.status !== 'available'
                        const unavailableReason =
                          model.availability.status === 'available'
                            ? undefined
                            : model.availability.reason
                        return (
                          <button
                            key={model.id}
                            ref={(node) => {
                              if (index >= 0) modelRefs.current[index] = node
                            }}
                            type="button"
                            role="option"
                            aria-label={model.label}
                            aria-selected={isActive}
                            aria-disabled={unavailable || settingsInteractionsDisabled}
                            disabled={settingsInteractionsDisabled}
                            onClick={() => {
                              void handlePick(model.id)
                            }}
                            onKeyDown={(event) => {
                              moveListFocus(event, index, flatModels.length, modelRefs)
                            }}
                            className={`flex w-full items-center justify-between gap-2 ${
                              compactX ? 'px-2' : 'px-3'
                            } py-1.5 text-left text-[12px] transition disabled:cursor-wait disabled:opacity-60 ${
                              isActive
                                ? 'bg-cyan-500/12 text-cyan-50'
                                : unavailable
                                  ? 'cursor-not-allowed text-zinc-500'
                                  : 'text-zinc-200 hover:bg-zinc-800/65 hover:text-cyan-100'
                            }`}
                            title={model.description}
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate font-medium">{model.label}</span>
                              <span className="truncate text-[10px] text-zinc-500">{model.id}</span>
                              {unavailableReason ? (
                                <span className="truncate text-[10px] text-amber-300/80">
                                  {unavailableReason}
                                </span>
                              ) : null}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={`rounded border px-1 py-[1px] text-[9px] uppercase tracking-wider ${TIER_BADGE[model.tier]}`}
                              >
                                {model.tier}
                              </span>
                              {isActive ? <CheckIcon /> : null}
                            </span>
                          </button>
                        )
                      }
                      if (section.subGroup) {
                        return (
                          <Fragment key={section.key}>
                            <div
                              data-testid={`model-subgroup-${section.subGroup}`}
                              data-subgroup={section.subGroup}
                              className="mx-1.5 mt-0.5 mb-1.5 rounded-lg border border-rose-400/25 bg-rose-500/[0.05] py-1"
                            >
                              <div className="flex items-center gap-2 px-2 pt-0.5 pb-1">
                                <span className="text-[10px] font-semibold tracking-wide text-rose-200/95">
                                  {section.subGroup}
                                </span>
                                <span aria-hidden className="h-px flex-1 bg-rose-400/20" />
                              </div>
                              {section.items.map((model) => renderOption(model, true))}
                            </div>
                            {hasNextSection ? (
                              <div
                                role="separator"
                                data-testid="model-subgroup-separator"
                                className="mx-3 my-1.5 border-t border-zinc-800/90"
                              />
                            ) : null}
                          </Fragment>
                        )
                      }
                      return (
                        <Fragment key={section.key}>
                          {section.items.map((model) => renderOption(model, false))}
                        </Fragment>
                      )
                    })}
                  </div>
                ))
              )}
            </div>
          </>
        ) : activeSubmenu === 'context' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
            <div className="mb-1.5 flex shrink-0 items-center gap-2 px-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan-200/80">
                Context
              </span>
              <span aria-hidden className="h-px flex-1 bg-zinc-800/90" />
            </div>
            <div
              role="listbox"
              aria-label="模型上下文"
              aria-disabled={panelDisabled}
              className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain"
            >
              {contextOptions.map((option, index) => {
                const isSelected = option.value === activeModelContextWindow
                return (
                  <button
                    key={option.value}
                    ref={(node) => {
                      contextRefs.current[index] = node
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={panelDisabled}
                    disabled={panelDisabled}
                    onClick={() => handleContextPick(option.value)}
                    onKeyDown={(event) => {
                      moveListFocus(event, index, contextOptions.length, contextRefs)
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-[12px] transition disabled:cursor-not-allowed disabled:opacity-45 ${
                      isSelected
                        ? option.experimental
                          ? 'border-amber-300/60 bg-amber-400/12 text-amber-100'
                          : 'border-cyan-300/55 bg-cyan-400/12 text-cyan-50'
                        : 'border-zinc-800/80 bg-zinc-900/50 text-zinc-200 hover:border-cyan-400/35 hover:bg-zinc-800/75'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="font-medium">{formatContextWindow(option.value)}</span>
                      {option.experimental ? (
                        <span className="rounded-sm border border-amber-300/30 bg-amber-300/10 px-1 py-px text-[9px] font-semibold text-amber-200">
                          · 实验性
                        </span>
                      ) : null}
                      {option.conservative ? (
                        <span className="rounded-sm border border-zinc-500/40 bg-zinc-500/10 px-1 py-px text-[9px] font-semibold text-zinc-300">
                          · 保守默认
                        </span>
                      ) : null}
                    </span>
                    {isSelected ? <CheckIcon /> : null}
                  </button>
                )
              })}
            </div>
            {hasExperimentalContext ? (
              <p className="mt-2 flex shrink-0 gap-1.5 px-1 text-[10px] leading-4 text-amber-200/75">
                <span aria-hidden className="mt-px text-amber-300">△</span>
                <span>
                  强制客户端按 1M 管理上下文；Provider 可能拒绝、返回 HTTP 413、增加费用或延迟。
                </span>
              </p>
            ) : null}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
            <div className="mb-1.5 flex shrink-0 items-center gap-2 px-1">
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan-200/80">
                Effort
              </span>
              <span aria-hidden className="h-px flex-1 bg-zinc-800/90" />
            </div>
            <div
              role="listbox"
              aria-label="推理强度"
              aria-disabled={panelDisabled}
              className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain"
            >
              {reasoningOptions.map((effort, index) => {
                const isSelected = effort === reasoningEffort
                return (
                  <button
                    key={effort}
                    ref={(node) => {
                      effortRefs.current[index] = node
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={panelDisabled}
                    disabled={panelDisabled}
                    onClick={() => handleEffortPick(effort)}
                    onKeyDown={(event) => {
                      moveListFocus(event, index, reasoningOptions.length, effortRefs)
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-[12px] transition disabled:cursor-not-allowed disabled:opacity-45 ${
                      isSelected
                        ? 'border-cyan-300/55 bg-cyan-400/12 text-cyan-50'
                        : 'border-zinc-800/80 bg-zinc-900/50 text-zinc-200 hover:border-cyan-400/35 hover:bg-zinc-800/75'
                    }`}
                  >
                    <span className="font-medium">{REASONING_LABELS[effort]}</span>
                    {isSelected ? <CheckIcon /> : null}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  ) : null

  return (
    // 药丸宽度不够时只让名称用省略号收短(root 可收缩、有下限),形状 / 高度不变;
    // 完整名称在 title / aria-label 里。min-w 下限保证至少还能认出名称开头。
    <div ref={rootRef} className="relative min-w-[5rem]" onBlur={handleRootBlur}>
      <button
        ref={triggerRef}
        type="button"
        disabled={controlsDisabled}
        onClick={() => {
          if (isOpen) closePicker(true)
          else setIsOpen(true)
        }}
        className="flex h-[27px] w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-700/80 bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-200 transition hover:border-cyan-400/40 hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-50"
        aria-label={`选择模型：${selected.label} · ${reasoningLabel}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={`${selected.label} · ${reasoningLabel}`}
      >
        <span className="min-w-0 truncate font-medium">{selected.label}</span>
        <span
          className={`hidden shrink-0 rounded border px-1 text-[9px] uppercase tracking-wider sm:inline group-data-[c1]/tb:hidden! ${TIER_BADGE[selected.tier]}`}
        >
          {reasoningLabel}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 12 12"
          aria-hidden
          className={`shrink-0 opacity-70 transition ${isOpen ? 'rotate-180' : ''}`}
        >
          <path
            d="M2 4l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {popoverNode ? createPortal(popoverNode, document.body) : null}
    </div>
  )
}
