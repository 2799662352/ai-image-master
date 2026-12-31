import { QWEN_IMAGE_35_PARAM_SPECS, type ModelParamSpec, type ModelParamValue } from '../../../../shared/imageModelParams'
import { useImageParamPrefsStore } from './imageParamPrefs'
import './imageParamsPopover.css'

function unsetLabel(spec: ModelParamSpec): string {
  if (spec.defaultValue === undefined) return '默认'
  if (spec.type === 'select') {
    const hit = (spec.options ?? []).find((o) => o.key === String(spec.defaultValue))
    return `默认（${hit?.label ?? String(spec.defaultValue)}）`
  }
  if (spec.type === 'switch') return spec.defaultValue === true ? '默认（开）' : '默认（关）'
  return `默认 ${String(spec.defaultValue)}`
}

function ParamRow({
  spec,
  value,
  onChange,
  testIdPrefix,
}: {
  spec: ModelParamSpec
  value: ModelParamValue | undefined
  onChange: (key: string, value: ModelParamValue | undefined) => void
  testIdPrefix: string
}) {
  return (
    <label className="ipp-row">
      <span className="ipp-row__text">
        <span className="ipp-row__name">{spec.label}</span>
        {spec.description ? <span className="ipp-row__desc">{spec.description}</span> : null}
      </span>
      <select
        aria-label={spec.label}
        data-testid={`${testIdPrefix}${spec.key}`}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => {
          const raw = e.target.value
          if (raw === '') return onChange(spec.key, undefined)
          if (spec.type === 'switch') {
            // 没有产品默认的开关,「关」就是不设置。
            if (raw === 'false' && spec.defaultValue === undefined) return onChange(spec.key, undefined)
            return onChange(spec.key, raw === 'true')
          }
          onChange(spec.key, raw)
        }}
      >
        <option value="">{unsetLabel(spec)}</option>
        {spec.type === 'switch' ? (
          spec.defaultValue === true ? <option value="false">关</option> : <option value="true">开</option>
        ) : (
          (spec.options ?? []).map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))
        )}
      </select>
    </label>
  )
}

/** 千问 Image 3.5 的出图默认值。参数按钮和 Codex 设置共用这一份。 */
export function ImageParamFields({ testIdPrefix = 'model-param-' }: { testIdPrefix?: string }) {
  const values = useImageParamPrefsStore((state) => state.values)
  const setValue = useImageParamPrefsStore((state) => state.setValue)
  return (
    <div className="ipp-list">
      {QWEN_IMAGE_35_PARAM_SPECS.map((spec) => (
        <ParamRow
          key={spec.key}
          spec={spec}
          value={values[spec.key]}
          onChange={setValue}
          testIdPrefix={testIdPrefix}
        />
      ))}
    </div>
  )
}

/** Codex 设置里的出图参数。和输入框旁的「参数」写同一份本机偏好。 */
export function CodexImageParamsSection() {
  const values = useImageParamPrefsStore((state) => state.values)
  const reset = useImageParamPrefsStore((state) => state.reset)
  const count = Object.keys(values).length
  return (
    <section
      data-testid="codex-image-params"
      className="mt-3 rounded-xl border border-cyan-400/15 bg-zinc-950/70 p-3 text-[12px] text-zinc-200"
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold text-cyan-100">千问 Image 3.5 出图</h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            连续编辑等选项会作为 agent 出图的默认值，换对话和重启后仍保留。调用里写明的参数优先。
          </p>
        </div>
        <button
          type="button"
          disabled={count === 0}
          onClick={reset}
          className="cursor-pointer rounded-md border border-zinc-700/60 px-2 py-1 text-[11px] text-zinc-300 hover:border-cyan-300/50 hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          恢复默认
        </button>
      </div>
      <ImageParamFields testIdPrefix="codex-settings-param-" />
    </section>
  )
}
