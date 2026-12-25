// Port of sora-ui's Hy3dControlPanel. The desktop queue owns submissions and polling.
import { useState, useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { Hy3dViews } from './Hy3dViews'
import { Hy3dModelPicker } from './Hy3dModelPicker'
import { CanvasAnchoredPopover } from './CanvasAnchoredPopover'
import {
  PANEL_ROW_LEFT_STYLE,
  PANEL_ROW_RIGHT_STYLE,
  PANEL_ROW_STYLE,
  PANEL_SEND_BUTTON_STYLE,
  PanelChevronIcon,
  panelPillStyle,
} from './panelChrome'
import { buildHy3dInput, presetProps, resolveViews, serializeViews, type Options } from './hy3dOptions'
import {
  checkInput,
  checkPlatformInput,
  estimateCredits,
  faceRange,
  type Input,
  type ModelJob,
  type Catalog,
} from '../../../../shared/hy3d'
import { useQuotaStore } from '../../stores/useQuotaStore'
import { err, request } from './api'
import { toCanvasAssetUrl } from '../agent-workspace/canvas/canvasAssetUrl'
type SoloModelEntry = { id: string; label: string; description?: string }
export type Draft = Options & {
  prompt: string
  multiViewJson: string
  multi?: boolean
  count?: Input['count']
}
export const initialDraft = (): Draft => ({
  model: 'hy-3d-3.6',
  ...presetProps('standard'),
  prompt: '',
  multiViewJson: '',
})
export function inputDraft(v: Input): Draft {
  const slots: Parameters<typeof serializeViews>[0] = {}
  const ref = (url: string) => ({
    url,
    preview: url.startsWith('asset://') ? undefined : toCanvasAssetUrl(url),
  })
  if (v.imageUrl) slots.front = ref(v.imageUrl)
  for (const image of v.multiViewImages ?? []) slots[image.viewType] = ref(image.url)
  return {
    ...initialDraft(),
    model: v.model,
    count: v.count,
    generateType: v.generateType,
    texRes: v.texRes || '4k',
    enablePbr: !!v.enablePbr,
    faceCount: v.faceCount || 0,
    resultFormat: v.resultFormat || '',
    style: v.style || '',
    polygonType: v.polygonType,
    prompt: v.prompt || '',
    multiViewJson: serializeViews(slots),
  }
}
const HY3D_STYLES = [
  { value: '', label: '不指定风格' },
  { value: 'qinghuaci', label: '青花瓷' },
  { value: 'china_style', label: '中国风' },
  { value: 'sculpture', label: '雕塑' },
  { value: 'cartoon', label: '卡通' },
  { value: 'cyberpunk', label: '赛博朋克' },
]

const HY3D_MODEL_FALLBACK: SoloModelEntry[] = [
  { id: 'hy-3d-3.6', label: '混元生3D 3.6' },
  { id: 'hy-3d-3.6-flash', label: '混元生3D 3.6 极速' },
  { id: 'hy-3d-3.1', label: '混元生3D 3.1' },
  { id: 'hy-3d-express', label: '混元生3D Express' },
  { id: 'hy-3d-3.0', label: '混元生3D 3.0' },
]

interface PillOption {
  value: string
  label: string
}

/**
 * 胶囊 + 弹层壳（2026-12-22 对齐 WorkRally）：trigger 是 panelChrome 胶囊，
 * 内容由调用方给 —— 单选列表 / 高级设置浮层共用同一个外壳，保证底栏
 * 所有胶囊的几何、描边、弹层底色完全一致。
 */
function Hy3dPillPopover({
  ariaLabel,
  expanded,
  testId,
  active = false,
  children,
  popoverLabel,
  popoverRole,
  popoverStyle,
  onOpenChange,
  trigger,
}: {
  ariaLabel: string
  expanded: boolean
  testId: string
  active?: boolean
  children: ReactNode
  popoverLabel: string
  popoverRole?: string
  popoverStyle?: CSSProperties
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={expanded}
        data-testid={testId}
        onClick={() => onOpenChange(!expanded)}
        style={panelPillStyle({ active })}
      >
        {trigger}
      </button>
      <CanvasAnchoredPopover
        open={expanded}
        anchorRef={rootRef}
        onClose={() => onOpenChange(false)}
        role={popoverRole}
        aria-label={popoverLabel}
        style={popoverStyle ?? POPOVER_STYLE}
      >
        {children}
      </CanvasAnchoredPopover>
    </div>
  )
}

/** 参数胶囊：点开弹单选列表（几何与模型 chip 同源 panelChrome）。 */
function Hy3dParamPill({
  label,
  value,
  options,
  onChange,
  testId,
  active = false,
}: {
  label: string
  value: string
  options: readonly PillOption[]
  onChange: (next: string) => void
  testId: string
  active?: boolean
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find((item) => item.value === value) ?? options[0]
  return (
    <Hy3dPillPopover
      ariaLabel={`${label}：${selected?.label ?? value}`}
      expanded={open}
      onOpenChange={setOpen}
      testId={testId}
      active={active}
      popoverLabel={label}
      popoverRole="listbox"
      trigger={
        <>
          <span>{selected?.label ?? value}</span>
          <PanelChevronIcon />
        </>
      }
    >
      {options.map((option) => {
        const isActive = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="option"
            aria-selected={isActive}
            onClick={() => {
              onChange(option.value)
              setOpen(false)
            }}
            style={menuItemStyle(isActive)}
          >
            {option.label}
          </button>
        )
      })}
    </Hy3dPillPopover>
  )
}

/** 设置齿轮（WorkRally 底栏的高级设置入口是 icon 胶囊，不带文字）。 */
function Hy3dSettingsIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 21v-7" />
      <path d="M4 10V3" />
      <path d="M12 21v-9" />
      <path d="M12 8V3" />
      <path d="M20 21v-5" />
      <path d="M20 12V3" />
      <path d="M1 14h6" />
      <path d="M9 8h6" />
      <path d="M17 16h6" />
    </svg>
  )
}

/** 高级设置浮层里的开关行：左文案右开关（WorkRally「是否需要 PBR 纹理」同款）。 */
function Hy3dToggleRow({
  label,
  checked,
  onChange,
  testId,
}: {
  label: string
  checked: boolean
  onChange: (next: boolean) => void
  testId: string
}) {
  return (
    <div className="hy3d-adv-row">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        className="hy3d-switch"
        onClick={() => onChange(!checked)}
      >
        <span className="hy3d-switch__knob" />
      </button>
    </div>
  )
}

/** 高级设置浮层里的下拉行：左文案右胶囊（值胶囊与底栏同一几何）。 */
function Hy3dSelectRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="hy3d-adv-row">
      <span>{label}</span>
      {children}
    </div>
  )
}

/** 面数档位（对齐 WorkRally：自动 / 2M / 1.5M / 1M / 500K / 50K）。 */
const FACE_PRESETS = [
  { value: '0', label: '自动面数', count: 0 },
  { value: '2000000', label: '2M', count: 2000000 },
  { value: '1500000', label: '1.5M', count: 1500000 },
  { value: '1000000', label: '1M', count: 1000000 },
  { value: '500000', label: '500K', count: 500000 },
  { value: '50000', label: '50K', count: 50000 },
] as const

/** 数量档位（WorkRally x1 / x2 / x4，每档 = 一个独立 sibling 任务）。 */
const BATCH_OPTIONS = [1, 2, 4] as const

/** 高级设置浮层：比单选列表宽，行式布局（左文案右控件）。 */
const ADVANCED_POPOVER_STYLE: CSSProperties = {
  minWidth: 240,
  padding: 10,
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 10,
  background: 'var(--Surface-Panel-background, #262626)',
  boxShadow: '0 12px 34px rgba(0,0,0,0.42)',
}

/** 白色文字生成按钮（WorkRally「生成新版本 ✦10」同款），28px 高与胶囊对齐。 */
function GENERATE_BUTTON_STYLE(disabled: boolean): CSSProperties {
  return {
    ...PANEL_SEND_BUTTON_STYLE,
    width: 'auto',
    minWidth: 28,
    borderRadius: 14,
    padding: '0 12px',
    gap: 6,
    fontFamily: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    transition: 'opacity 150ms ease',
  }
}

const POPOVER_STYLE: CSSProperties = {
  minWidth: 140,
  padding: 6,
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 10,
  background: 'var(--Surface-Panel-background, #262626)',
  boxShadow: '0 12px 34px rgba(0,0,0,0.42)',
}

function menuItemStyle(active: boolean): CSSProperties {
  return {
    width: '100%',
    display: 'block',
    border: 'none',
    borderRadius: 8,
    background: active ? 'rgba(54,181,240,0.12)' : 'transparent',
    color: active ? '#5cc5f5' : 'rgba(255,255,255,0.82)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 12,
    padding: '7px 10px',
    textAlign: 'left',
  }
}

export interface PanelProps {
  draft: Draft
  change: (draft: Draft) => void
  source?: ModelJob
  submitted: (jobs: ModelJob[], draft: Draft) => void
}
export function Hy3dControlPanel({ draft, change, source, submitted }: PanelProps) {
  const [models, setModels] = useState(HY3D_MODEL_FALLBACK)
  const [scopeIssue, setScopeIssue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [warning, warn] = useState('')
  const [uploading, setUploading] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const batch = draft.count ?? 1
  const [faceText, setFaceText] = useState(String(draft.faceCount || ''))
  const wallet = useQuotaStore((s) => s.billingSource)
  const platform = wallet === 'platform'
  const pool = useQuotaStore((s) => s.selectedPool)
  useEffect(() => {
    let live = true
    setScopeIssue('')
    setModels(HY3D_MODEL_FALLBACK)
    request<Catalog>('catalog')
      .then((result) => {
        if (!live) return
        if (!result.models.length) {
          setScopeIssue('当前计费来源尚未开放混元 3D')
          return
        }
        setModels(HY3D_MODEL_FALLBACK.filter((m) => result.models.some((x) => x === m.id)))
      })
      .catch((e) => {
        if (live)
          setScopeIssue(
            /401|令牌|Unauthorized|Miau Key/.test(err(e)) ? '请登录平台或在设置中更新 Miau Key' : err(e),
          )
      })
    return () => {
      live = false
    }
  }, [wallet, pool])
  const slots = resolveViews(draft.multiViewJson)
  const viewsJson = serializeViews(slots)
  const hasReference = !!Object.keys(slots).length
  const multiRequired = hasReference && (!slots.front || Object.keys(slots).length > 1)
  const viewsOpen = !!draft.multi || multiRequired
  const patchProps = (patch: Partial<Draft>) => {
    change({ ...draft, ...patch })
    warn('')
  }
  useEffect(() => {
    if (viewsJson !== draft.multiViewJson) change({ ...draft, multiViewJson: viewsJson })
  }, [viewsJson, draft.multiViewJson])
  useEffect(() => {
    setFaceText(String(draft.faceCount || ''))
  }, [draft.faceCount])
  const busy = submitting || uploading
  const model = draft.model || 'hy-3d-3.6'
  const is36 = model === 'hy-3d-3.6' || model === 'hy-3d-3.6-flash'
  const isExpress = model === 'hy-3d-express'
  const isFlash = model === 'hy-3d-3.6-flash'
  const isNormal = draft.generateType === 'Normal'
  const [minimum, maximum] = faceRange(model)
  const faceCount = Number(faceText)
  const faceError = faceText !== '' && (!/^\d+$/.test(faceText) || faceCount < minimum || faceCount > maximum)
  const [faceOpen, setFaceOpen] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const facePreset = FACE_PRESETS.find((preset) => preset.count === faceCount && faceText !== '')
  const facePillLabel = facePreset ? facePreset.label : faceText ? `${faceText} 面` : '自动面数'
  const variants = [
    { id: 'standard', label: '混元3D 3.6（几何及纹理）', description: '标准纹理 4K' },
    { id: 'high', label: '混元3D 3.6（高清纹理）', description: '高清纹理 8K' },
    { id: 'white', label: '混元3D 3.6（几何）', description: '白模' },
  ] as const
  const choices = models.flatMap<SoloModelEntry>((item) => (item.id === 'hy-3d-3.6' ? [...variants] : [item]))
  const selection = model !== 'hy-3d-3.6' ? model : !isNormal ? 'white' : draft.texRes === '8k' ? 'high' : 'standard'

  useEffect(() => {
    if (models.length && !models.some((m) => m.id === draft.model))
      patchProps({ model: models[0].id as Draft['model'], ...presetProps('standard'), polygonType: undefined })
  }, [models, draft.model])
  const generateLabel = busy
    ? uploading
      ? '准备中…'
      : '提交中…'
    : source?.params && source.status === 'completed'
      ? '生成新版本'
      : source?.status === 'failed'
        ? '重试生成'
        : '生成'
  const credits = estimateCredits({
    model: draft.model,
    prompt: !hasReference && !viewsOpen ? draft.prompt.trim() : undefined,
    generateType: draft.generateType,
    texRes: draft.texRes,
    enablePbr: isNormal && draft.enablePbr,
    faceCount: faceCount || undefined,
    resultFormat: draft.resultFormat || undefined,
    imageUrl: hasReference || viewsOpen ? 'image' : undefined,
    multiViewImages: Object.keys(slots).length > 1 ? [{ viewType: 'back', url: 'image' }] : undefined,
    count: 1,
  })
  async function handleGenerateClick() {
    if (busy) return
    setSubmitting(true)
    try {
      if (faceError) {
        setAdvanced(true)
        throw Error('请检查面数范围')
      }
      const next = { ...draft, multiViewJson: viewsJson, faceCount }
      const input = (platform ? checkPlatformInput : checkInput)({
        ...buildHy3dInput(next, viewsOpen ? '' : draft.prompt, slots, platform),
        count: batch,
      })
      const result = await request<{ jobs?: ModelJob[] }>('submit', { input, sourceId: source?.id })
      if (result.jobs?.length) submitted(result.jobs, next)
    } catch (e) {
      warn(/401|令牌|Unauthorized/.test(err(e)) ? '请登录平台或在设置中更新 Miau Key' : err(e))
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <div
      data-testid="hy3d-control-panel"
      className="im3-panel"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className={viewsOpen ? 'hy3d-multi' : 'hy3d-single'}>
        <div className="hy3d-input-mode">
          <button
            type="button"
            aria-pressed={!viewsOpen}
            disabled={uploading || multiRequired || isExpress}
            title={isExpress ? 'Express 不支持多视图' : multiRequired ? '只保留正面图后可切换' : '使用单张参考图或文字'}
            onClick={() => patchProps({ multi: false })}
          >
            单图
          </button>
          <button
            type="button"
            aria-pressed={viewsOpen}
            disabled={uploading || isExpress}
            onClick={() => patchProps({ multi: true })}
          >
            多图
          </button>
        </div>
        {hasReference ? (
          <p className="im3-hint" role="note">
            已选择参考图，移除后可使用提示词。
          </p>
        ) : null}

        <Hy3dViews
          key={String(viewsOpen)}
          slots={slots}
          single={!viewsOpen}
          uploading={uploading}
          setUploading={setUploading}
          warn={warn}
          prompt={draft.prompt}
          onPrompt={(prompt) => patchProps({ prompt })}
          onChange={(next) => patchProps({ multiViewJson: serializeViews(next) })}
        />
        {warning && (
          <div role="alert" className="im3-warning">
            {warning}
          </div>
        )}
        <div data-testid="hy3d-compact-parameter-row" style={PANEL_ROW_STYLE}>
          <div data-testid="hy3d-compact-parameter-row-left" style={PANEL_ROW_LEFT_STYLE}>
            <Hy3dModelPicker
              value={selection}
              onChange={(next) => {
                const preset = variants.find((item) => item.id === next)
                setFaceText('')
                const target = preset ? 'hy-3d-3.6' : next
                const keepType =
                  target === 'hy-3d-3.0' || !['LowPoly', 'Sketch'].includes(draft.generateType)
                if (preset) patchProps({ model: 'hy-3d-3.6', ...presetProps(preset.id), polygonType: undefined })
                else
                  patchProps({
                    model: target as Draft['model'],
                    ...presetProps('standard'),
                    ...(keepType ? { generateType: draft.generateType } : {}),
                    polygonType: undefined,
                    ...(target === 'hy-3d-express' ? { multi: false, multiViewJson: serializeViews({ front: slots.front }) } : {}),
                    ...(target === 'hy-3d-3.6-flash' ? { texRes: '4k' } : {}),
                  })
              }}
              models={choices}
            />
            {!isExpress && draft.generateType !== 'LowPoly' && (
              <Hy3dPillPopover
                ariaLabel={`面数：${facePillLabel}`}
                expanded={faceOpen}
                onOpenChange={setFaceOpen}
                testId="hy3d-face-picker"
                active={Boolean(faceText)}
                popoverLabel="面数"
                popoverRole="listbox"
                trigger={
                  <>
                    <span>{facePillLabel}</span>
                    <PanelChevronIcon />
                  </>
                }
              >
                {FACE_PRESETS.filter((preset) => preset.count <= maximum).map((preset) => {
                  const isActive = preset.count === (faceText ? faceCount : 0)
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onClick={() => {
                        setFaceText(preset.count ? String(preset.count) : '')
                        patchProps({ faceCount: preset.count })
                        setFaceOpen(false)
                      }}
                      style={menuItemStyle(isActive)}
                    >
                      {preset.label}
                    </button>
                  )
                })}
              </Hy3dPillPopover>
            )}
            <Hy3dPillPopover
              ariaLabel="高级设置"
              expanded={advanced}
              onOpenChange={setAdvanced}
              testId="hy3d-advanced-trigger"
              active={
                advanced ||
                faceError ||
                Boolean(draft.style) ||
                draft.enablePbr ||
                Boolean(draft.resultFormat)
              }
              popoverLabel="高级设置"
              popoverStyle={ADVANCED_POPOVER_STYLE}
              trigger={<Hy3dSettingsIcon />}
            >
              <div className="hy3d-advanced-pop">
                <div className="hy3d-advanced-pop__title">高级设置</div>
                {isExpress ? (
                  <Hy3dToggleRow
                    label="白模（仅几何）"
                    checked={draft.generateType === 'Geometry'}
                    onChange={(next) =>
                      patchProps({
                        generateType: next ? 'Geometry' : 'Normal',
                        enablePbr: false,
                        resultFormat: next && draft.resultFormat === 'obj' ? '' : draft.resultFormat,
                      })
                    }
                    testId="hy3d-express-geometry-toggle"
                  />
                ) : (
                  <Hy3dSelectRow label="生成类型">
                    <Hy3dParamPill
                      label="生成类型"
                      value={draft.generateType}
                      options={[
                        { value: 'Normal', label: '带纹理' },
                        { value: 'Geometry', label: '白模' },
                        ...(model === 'hy-3d-3.0'
                          ? [
                              { value: 'LowPoly', label: '低模' },
                              { value: 'Sketch', label: '草图' },
                            ]
                          : []),
                      ]}
                      onChange={(next) =>
                        patchProps({
                          generateType: next as Draft['generateType'],
                          enablePbr: false,
                          faceCount: next === 'LowPoly' ? 0 : draft.faceCount,
                          polygonType: next === 'LowPoly' ? draft.polygonType : undefined,
                        })
                      }
                      testId="hy3d-generate-type-picker"
                    />
                  </Hy3dSelectRow>
                )}
                {model === 'hy-3d-3.0' && draft.generateType === 'LowPoly' ? (
                  <Hy3dSelectRow label="多边形类型">
                    <Hy3dParamPill
                      label="多边形类型"
                      value={draft.polygonType || 'triangle'}
                      options={[
                        { value: 'triangle', label: '三角面' },
                        { value: 'quadrilateral', label: '四边面' },
                      ]}
                      onChange={(next) =>
                        patchProps({ polygonType: next as NonNullable<Draft['polygonType']> })
                      }
                      testId="hy3d-polygon-type-picker"
                    />
                  </Hy3dSelectRow>
                ) : null}
                {is36 && isNormal ? (
                  <Hy3dSelectRow label="纹理贴图分辨率">
                    <Hy3dParamPill
                      label="纹理分辨率"
                      value={draft.texRes}
                      options={[
                        { value: '2k', label: '2K' },
                        { value: '4k', label: '4K' },
                        ...(!isFlash ? [{ value: '8k', label: '8K' }] : []),
                      ]}
                      onChange={(next) => patchProps({ texRes: next as '2k' | '4k' | '8k' })}
                      testId="hy3d-tex-res-picker"
                    />
                  </Hy3dSelectRow>
                ) : null}
                {is36 && !hasReference ? (
                  <Hy3dSelectRow label="风格">
                    <Hy3dParamPill
                      label="风格"
                      value={draft.style}
                      options={HY3D_STYLES}
                      onChange={(next) => patchProps({ style: next as Draft['style'] })}
                      testId="hy3d-style-picker"
                      active={Boolean(draft.style)}
                    />
                  </Hy3dSelectRow>
                ) : null}
                {isNormal ? (
                  <Hy3dToggleRow
                    label="是否需要 PBR 纹理"
                    checked={draft.enablePbr}
                    onChange={(next) => patchProps({ enablePbr: next })}
                    testId="hy3d-pbr-toggle"
                  />
                ) : null}
                <Hy3dSelectRow label="额外导出">
                  <Hy3dParamPill
                    label="额外导出"
                    value={draft.resultFormat || ''}
                    options={[
                      { value: '', label: '默认格式' },
                      ...(isExpress ? ['obj', 'glb', 'mp4', 'fbx', 'usdz', 'stl'] : ['fbx', 'usdz', 'stl']).filter((value) => !(isExpress && draft.generateType === 'Geometry' && value === 'obj')).map((value) => ({
                        value,
                        label: '+ ' + value.toUpperCase(),
                      })),
                    ]}
                    testId="hy3d-result-format"
                    onChange={(value) => patchProps({ resultFormat: value as Draft['resultFormat'] })}
                  />
                </Hy3dSelectRow>
                {!isExpress && draft.generateType !== 'LowPoly' && (
                  <Hy3dSelectRow label="面数">
                    <input
                      aria-label="面数"
                      inputMode="numeric"
                      placeholder="自动"
                      value={faceText}
                      aria-invalid={faceError}
                      onChange={(event) => setFaceText(event.target.value)}
                      onBlur={() => {
                        if (!faceError && faceCount !== draft.faceCount) patchProps({ faceCount })
                      }}
                    />
                  </Hy3dSelectRow>
                )}
                {faceError && (
                  <span role="alert" className="hy3d-advanced-pop__error">
                    请输入 {minimum}–{maximum} 的整数，留空为自动
                  </span>
                )}
              </div>
            </Hy3dPillPopover>
            <Hy3dPillPopover
              ariaLabel={`数量：×${batch}`}
              expanded={batchOpen}
              onOpenChange={setBatchOpen}
              testId="hy3d-batch-picker"
              popoverLabel="数量"
              popoverRole="listbox"
              trigger={
                <>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>×{batch}</span>
                  <PanelChevronIcon />
                </>
              }
            >
              {BATCH_OPTIONS.map((option) => {
                const isActive = option === batch
                return (
                  <button
                    key={option}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onClick={() => {
                      patchProps({ count: option })
                      setBatchOpen(false)
                    }}
                    style={menuItemStyle(isActive)}
                  >
                    ×{option}
                  </button>
                )
              })}
            </Hy3dPillPopover>
          </div>
          <div data-testid="hy3d-compact-parameter-row-right" style={PANEL_ROW_RIGHT_STYLE}>
            <button
              type="button"
              aria-label={generateLabel}
              title={
                scopeIssue || (credits !== null ? '模型用量预估，实际费用以平台结算为准' : generateLabel)
              }
              disabled={busy}
              data-testid="hy3d-generate-button"
              onClick={() => {
                void handleGenerateClick()
              }}
              onPointerDown={(event) => event.stopPropagation()}
              style={GENERATE_BUTTON_STYLE(busy)}
            >
              <span>{generateLabel}</span>
              {credits !== null && <span className="hy3d-generate-cost">✦ {credits * batch}</span>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
