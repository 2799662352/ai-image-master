/**
 * Codex 页出图参数的个人默认值(目前只做了千问 Image 3.5)。
 *
 * 面板里设的值是 agent 出图的默认值;agent 明确传了的键以 agent 为准。存本机
 * localStorage,读出来的内容按参数表逐项校验,只保留「与默认不同的合法值」。
 */
import { create } from 'zustand'
import {
  QWEN_IMAGE_35_PARAM_SPECS,
  isModelParamDefault,
  resolveModelParams,
  type ModelParamValue,
} from '../../../../shared/imageModelParams'

export const IMAGE_PARAM_CHANNEL_ID = 'qwen-image-3.5'
export const IMAGE_PARAM_PREFS_STORAGE_KEY = 'catimation.agent.qwenImage35Params.v1'

type ImageParamValues = Record<string, ModelParamValue>

export function sanitizeImageParams(raw: unknown): ImageParamValues {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const out: ImageParamValues = {}
  for (const spec of QWEN_IMAGE_35_PARAM_SPECS) {
    const { values, errors } = resolveModelParams([spec], input)
    const value = values[spec.key]
    if (errors.length === 0 && value !== undefined && !isModelParamDefault(spec, value)) out[spec.key] = value
  }
  return out
}

function readValues(): ImageParamValues {
  try {
    const text = globalThis.localStorage?.getItem(IMAGE_PARAM_PREFS_STORAGE_KEY)
    return sanitizeImageParams(text ? JSON.parse(text) : null)
  } catch {
    return {}
  }
}

function writeValues(values: ImageParamValues): void {
  try {
    globalThis.localStorage?.setItem(IMAGE_PARAM_PREFS_STORAGE_KEY, JSON.stringify(values))
  } catch {
    // 隐私模式 / 配额满:本次会话内仍然生效
  }
}

interface ImageParamPrefsState {
  values: ImageParamValues
  /** value 为 undefined(或等于默认)即删掉这一项。 */
  setValue: (key: string, value: ModelParamValue | undefined) => void
  reset: () => void
  /** 重新从 localStorage 载入(测试 / 外部清空存储后用)。 */
  reload: () => void
}

export const useImageParamPrefsStore = create<ImageParamPrefsState>((set, get) => ({
  values: readValues(),

  setValue: (key, value) => {
    const values = sanitizeImageParams({ ...get().values, [key]: value })
    set({ values })
    writeValues(values)
  },

  reset: () => {
    set({ values: {} })
    writeValues({})
  },

  reload: () => set({ values: readValues() }),
}))

/** 把面板默认值垫在 agent 的 `modelParams` 底下;别的渠道原样返回。 */
export function applyImageParamDefaults(args: {
  model: string
  modelParams: Record<string, unknown> | undefined
  referenceCount: number
  transparentBackground: unknown
}): Record<string, unknown> | undefined {
  if (args.model !== IMAGE_PARAM_CHANNEL_ID) return args.modelParams
  const defaults: ImageParamValues = { ...useImageParamPrefsStore.getState().values }
  // 连续编辑要参考图、且和透明底互斥:默认值在用不上的场合跳过,否则开着它时每张文生图都会报错。
  if (args.referenceCount === 0 || args.transparentBackground) delete defaults.consistent_edit
  const merged = { ...defaults, ...args.modelParams }
  return Object.keys(merged).length > 0 ? merged : undefined
}
