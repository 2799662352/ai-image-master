// sora-ui a54b851e: preserve each uploaded image’s orientation across adjustments.
import { VIEWS, faceRange, type View, type Input } from '../../../../shared/hy3d'
export { VIEWS, type View }
export interface Options {
  model: Input['model']
  generateType: Input['generateType']
  texRes: NonNullable<Input['texRes']>
  enablePbr: boolean
  style: NonNullable<Input['style']> | ''
  faceCount: number
  resultFormat: NonNullable<Input['resultFormat']> | ''
}
export interface ViewImage {
  url: string
  preview?: string
}
export type Views = Partial<Record<View, ViewImage>>

// The standalone studio stores each reference under its assigned direction.
export function serializeViews(slots: Views) {
  const entries = VIEWS.flatMap(([k]) => (slots[k] ? [[k, slots[k]]] : []))
  return entries.length ? JSON.stringify(Object.fromEntries(entries)) : ''
}
export function resolveViews(json: string): Views {
  try {
    return JSON.parse(json || '{}') ?? {}
  } catch {
    return {}
  }
}

export function swapViews(slots: Views, from: View, to: View): Views {
  return { ...slots, [from]: slots[to], [to]: slots[from] }
}

export function presetProps(preset: 'white' | 'standard' | 'high'): Omit<Options, 'model'> {
  return {
    generateType: preset === 'white' ? 'Geometry' : 'Normal',
    texRes: preset === 'high' ? '8k' : '4k',
    enablePbr: false,
    style: '',
    faceCount: 0,
    resultFormat: '',
  }
}

export function buildHy3dInput(opts: Options, text: string, slots: Views): Omit<Input, 'count'> {
  if (Object.values(slots).some((item) => item && !item.url))
    throw new Error('参考图尚未就绪，请重新选择图片')
  const imageUrl = slots.front?.url
  const multiViewImages = VIEWS.flatMap(([viewType]) => {
    const url = slots[viewType]?.url
    return viewType !== 'front' && url ? [{ viewType, url }] : []
  })
  if (multiViewImages.length && !imageUrl) throw new Error('多视图需要一张正面图')
  if (!imageUrl && !text.trim()) throw new Error('请填写提示词，或添加一张参考图')

  const [min, max] = faceRange(opts.model)
  const count = opts.faceCount ?? 0
  if (count !== 0 && (!Number.isInteger(count) || count < min || count > max)) {
    throw new Error(`面数须为 ${min}–${max} 的整数，留空为自动`)
  }
  const normal = opts.generateType === 'Normal'
  const is36 = opts.model === 'hy-3d-3.6'
  return {
    model: opts.model,
    prompt: imageUrl ? undefined : text.trim(),
    imageUrl,
    generateType: opts.generateType,
    enablePbr: normal ? opts.enablePbr : undefined,
    texRes: is36 && normal ? opts.texRes : undefined,
    style: is36 && !imageUrl ? opts.style || undefined : undefined,
    ...(multiViewImages.length ? { multiViewImages } : {}),
    ...(count ? { faceCount: count } : {}),
    ...(opts.resultFormat ? { resultFormat: opts.resultFormat } : {}),
  }
}
