import { z } from 'zod'

// Field names and options adapted from sora-ui/src/api/hy3d.ts and hy3dOptions.ts.
// The desktop uses the common subset of BFF and new-api #256.
export const MODELS = ['hy-3d-3.6', 'hy-3d-3.1', 'hy-3d-3.0'] as const
export const VIEWS = [
  ['front', '正面'],
  ['left_front', '左前'],
  ['right_front', '右前'],
  ['left', '左侧'],
  ['right', '右侧'],
  ['back', '背面'],
  ['top', '顶部'],
  ['bottom', '底部'],
] as const
export const STYLES = ['qinghuaci', 'china_style', 'sculpture', 'cartoon', 'cyberpunk'] as const
export const Sides = ['left_front', 'right_front', 'left', 'right', 'back', 'top', 'bottom'] as const
export type View = (typeof VIEWS)[number][0]
export type Model = (typeof MODELS)[number]
export type Wallet = 'platform' | 'own-key'
export type Scope = { wallet: Wallet; projectId?: number; producerProjectId?: number | null }
export const imageRef = z.string().trim().min(1).max(4096)
export const fields = {
  model: z.enum(MODELS).default('hy-3d-3.6'),
  prompt: z.string().trim().optional(),
  imageUrl: imageRef.optional(),
  multiViewImages: z
    .array(z.object({ viewType: z.enum(Sides), url: imageRef }).strict())
    .max(7)
    .optional(),
  generateType: z.enum(['Normal', 'Geometry', 'LowPoly', 'Sketch']).default('Normal'),
  style: z.enum(STYLES).optional(),
  faceCount: z.number().int().optional(),
  enablePbr: z.boolean().optional(),
  texRes: z.enum(['2k', '4k', '8k']).optional(),
  resultFormat: z.enum(['stl', 'usdz', 'fbx']).optional(),
  count: z.union([z.literal(1), z.literal(2), z.literal(4)]).default(1),
}
export type Input = z.infer<typeof inputSchema>
export function faceRange(model: string) {
  return model === 'hy-3d-3.6' ? [1000, 2000000] : [3000, 1500000]
}
export const inputSchema = z
  .object(fields)
  .strict()
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (!v.prompt && !v.imageUrl) fail('请填写模型描述或添加正面图')
    if (v.prompt && v.imageUrl) fail('文字和正面图只能选择一种')
    if (v.prompt && [...v.prompt].length > 1024) fail('提示词最多 1024 个字符')
    if (v.multiViewImages) {
      if (!v.imageUrl || !v.multiViewImages.length) fail('多视图需要正面图和至少一张补充图')
      if (new Set(v.multiViewImages.map((x) => x.viewType)).size !== v.multiViewImages.length)
        fail('一个视角只能放一张图')
    }
    if (v.model !== MODELS[2] && ['LowPoly', 'Sketch'].includes(v.generateType)) fail('仅 3.0 支持低模与草图')
    if (v.generateType === 'Sketch' && !v.imageUrl) fail('请提供草图')
    if (v.generateType === 'LowPoly' && v.faceCount != null) fail('低模不传目标面数')
    if (v.model !== MODELS[0] && (v.texRes || v.style)) fail('仅 3.6 支持纹理分辨率和风格')
    if (v.style && !v.prompt) fail('风格仅适用于文字输入')
    if (v.generateType === 'Geometry' && (v.enablePbr || v.texRes)) fail('白模不支持纹理或 PBR')
    const [min, max] = faceRange(v.model)
    if (v.faceCount != null && (v.faceCount < min || v.faceCount > max))
      fail('面数须在 ' + min + '–' + max + ' 之间')
  })
export function checkInput(raw: unknown) {
  const r = inputSchema.safeParse(raw)
  if (!r.success) throw new Error(r.error.issues.map((i) => i.message).join(' · '))
  return r.data
}
export function estimateCredits(v: Input) {
  if (v.model === MODELS[0]) {
    const base = v.generateType === 'Geometry' ? 25 : v.texRes === '8k' ? 60 : 45
    return (v.imageUrl ? base : base + 5) * v.count
  }
  return (
    v.count *
    ({ Normal: 20, Geometry: 15, LowPoly: 25, Sketch: 25 }[v.generateType] +
      (v.multiViewImages?.length ? 10 : 0) +
      (v.enablePbr ? 10 : 0) +
      (v.faceCount ? 10 : 0) +
      (v.resultFormat ? 5 : 0))
  )
}
export function gatewayInput(v: Input) {
  return {
    model: v.model,
    prompt: v.prompt || undefined,
    image_url: v.imageUrl,
    multi_view_images: v.multiViewImages?.map((x) => ({ view_type: x.viewType, view_image_url: x.url })),
    generate_type: v.generateType,
    style: v.style,
    enable_pbr: v.enablePbr || undefined,
    face_count: v.faceCount,
    tex_res: v.texRes,
    result_format: v.resultFormat,
  }
}
export type FileInfo = { key: string; type: string; sizeBytes?: number; persisted: boolean; glb: boolean }
export type ModelJob = {
  id: string
  taskId?: string
  batch: string
  created: number
  name: string
  model: string
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'uncertain'
  progress: number
  files: FileInfo[]
  transfer: 'pending' | 'succeeded' | 'failed' | 'local'
  saved?: boolean
  error?: string
  local?: boolean
  localFbx?: boolean
  credits?: number
  tool?: import('./hy3dMotion').ToolInput
  thumb?: string
  thread?: string
  params?: Input
  sourceId?: string
}
export type Catalog = { models: Model[]; scope: string }
export type LibraryItem = { id: string; name: string; thumb?: string }
export type HyBridge = {
  request: (cmd: Record<string, unknown>) => Promise<unknown>
}
export const terminals = (job: ModelJob) =>
  job.status === 'completed' || job.status === 'failed' || job.status === 'uncertain'
