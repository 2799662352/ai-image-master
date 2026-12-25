import { z } from 'zod'

// Field names and options adapted from sora-ui and new-api hy3d-tokenhub.
// Platform credit settlement is always validated again by the gateway plugin.
export const MODELS = ['hy-3d-3.6', 'hy-3d-3.6-flash', 'hy-3d-3.1', 'hy-3d-3.0', 'hy-3d-express'] as const
export const HY36_MODELS = ['hy-3d-3.6', 'hy-3d-3.6-flash'] as const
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
export type PlatformPool = { projectId: number; producerProjectId?: number | null; userId?: string }
export type Scope = { wallet: Wallet; projectId?: number; producerProjectId?: number | null }
export const imageRef = z.string().trim().min(1).max(4096)
export const fields = {
  model: z.enum(MODELS).default('hy-3d-3.6'),
  prompt: z.string().trim().optional(),
  imageUrl: imageRef.optional(),
  multiViewImages: z
    .array(z.object({ viewType: z.enum(Sides), url: imageRef }).strict())
    .min(1)
    .max(7)
    .optional(),
  generateType: z.enum(['Normal', 'Geometry', 'LowPoly', 'Sketch']).default('Normal'),
  style: z.enum(STYLES).optional(),
  faceCount: z.number().int().optional(),
  enablePbr: z.boolean().optional(),
  texRes: z.enum(['2k', '4k', '8k']).optional(),
  resultFormat: z.enum(['stl', 'usdz', 'fbx', 'obj', 'glb', 'mp4']).optional(),
  enableGeometry: z.boolean().optional(),
  polygonType: z.enum(['triangle', 'quadrilateral']).optional(),
  count: z.union([z.literal(1), z.literal(2), z.literal(4)]).default(1),
}
export type Input = z.infer<typeof inputSchema>
export function faceRange(model: string) {
  return (HY36_MODELS as readonly string[]).includes(model) ? [1000, 2000000] : [3000, 1500000]
}
export const inputSchema = z
  .object(fields)
  .strict()
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (v.prompt && [...v.prompt].length > 1024) fail('提示词最多 1024 个字符')
    if (v.multiViewImages) {
      if (!v.imageUrl) fail('多视图需要正面图和至少一张补充图')
      if (new Set(v.multiViewImages.map((x) => x.viewType)).size !== v.multiViewImages.length)
        fail('一个视角只能放一张图')
    }
  })
export function checkInput(raw: unknown, _platform = false) {
  const r = inputSchema.safeParse(raw)
  if (!r.success) throw new Error(r.error.issues.map((i) => i.message).join(' · '))
  const v = { ...r.data }
  const rawBody =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const has = (key: string) => rawBody[key] !== undefined
  const fail = (message: string): never => {
    throw Error(message)
  }

  if (v.model === 'hy-3d-express') {
    if (has('generateType')) {
      const geometry = rawBody.generateType === 'Geometry'
      if (rawBody.generateType !== 'Normal' && rawBody.generateType !== 'Geometry')
        fail('Express 只支持 Normal 或 Geometry')
      if (v.enableGeometry !== undefined && v.enableGeometry !== geometry)
        fail('Express 的 generateType 与 enableGeometry 冲突')
      v.enableGeometry = geometry
    }
    if (!v.prompt && !v.imageUrl) fail('Express 需要文字或正面图')
    if (v.prompt && v.imageUrl) fail('文字和正面图只能选择一种')
    if (v.multiViewImages?.length) fail('Express 不支持多视图')
    if (v.style || v.texRes || v.faceCount != null) fail('Express 不支持风格、纹理分辨率或面数')
    // Keep renderer and main-process validation idempotent.
    v.generateType = v.enableGeometry ? 'Geometry' : 'Normal'
    if (v.polygonType) fail('polygonType 仅适用于 3.0 低模')
    if (v.enableGeometry === true && v.enablePbr === true) fail('Express 白模不支持 PBR')
    if (v.enableGeometry === true && v.resultFormat === 'obj') fail('Express 白模不支持 OBJ 输出')
    return v
  }

  if (v.enableGeometry === true) fail('enableGeometry 仅适用于 Express')
  if (v.model !== 'hy-3d-3.0' && ['LowPoly', 'Sketch'].includes(v.generateType))
    fail('仅 3.0 支持低模与草图')
  if (v.generateType === 'Sketch') {
    if (!v.imageUrl) fail('请提供草图')
  } else {
    if (!v.prompt && !v.imageUrl) fail('请填写模型描述或添加正面图')
    if (v.prompt && v.imageUrl) fail('文字和正面图只能选择一种')
  }
  if (v.generateType === 'LowPoly' && v.faceCount != null) fail('低模不传目标面数')
  if (v.polygonType && !(v.model === 'hy-3d-3.0' && v.generateType === 'LowPoly'))
    fail('polygonType 仅适用于 3.0 低模')

  const is36 = (HY36_MODELS as readonly string[]).includes(v.model)
  if (!is36 && (v.style || v.texRes)) fail('仅 3.6 支持纹理分辨率和风格')
  if (v.model === 'hy-3d-3.6-flash' && v.texRes === '8k') fail('3.6 Flash 最高支持 4K')
  if (v.style && !v.prompt) fail('风格仅适用于文字输入')
  if (v.generateType === 'Geometry') {
    // 网关对 3.6 白模按「字段是否出现」拒绝，显式 false 也算传值。
    if (is36 && has('enablePbr')) fail('3.6 白模不接受 PBR 参数，包括显式 false')
    if (is36 && has('texRes')) fail('3.6 白模不接受纹理分辨率参数')
    if (!is36 && v.enablePbr === true) fail('白模不支持 PBR')
  }
  if (v.resultFormat && !['stl', 'usdz', 'fbx'].includes(v.resultFormat))
    fail('额外格式只支持 STL、USDZ、FBX')
  const [min, max] = faceRange(v.model)
  if (v.faceCount != null && (v.faceCount < min || v.faceCount > max))
    fail('面数须在 ' + min + '–' + max + ' 之间')
  return v
}
export function checkPlatformInput(raw: unknown) {
  // 平台链路与自填 Key 共用同一份网关约束（BFF 与网关插件会再校验一次）。
  return checkInput(raw, true)
}
export function estimateCredits(v: Input): number | null {
  if (v.model === 'hy-3d-express') return 15 * v.count
  if (v.model === 'hy-3d-3.6-flash') {
    const text = Boolean(v.prompt)
    const base = v.generateType === 'Geometry' ? (text ? 20 : 15) : 25
    return base * v.count
  }
  if (v.model === 'hy-3d-3.6') {
    const text = Boolean(v.prompt)
    const base =
      v.generateType === 'Geometry'
        ? text
          ? 30
          : 25
        : v.texRes === '8k'
          ? text
            ? 65
            : 60
          : text
            ? 50
            : 45
    return base * v.count
  }
  const base = { Normal: 20, Geometry: 15, LowPoly: 25, Sketch: 25 }[v.generateType]
  return (
    (base +
      (v.multiViewImages?.length ? 10 : 0) +
      (v.enablePbr === true ? 10 : 0) +
      (v.faceCount != null ? 10 : 0) +
      (v.resultFormat ? 5 : 0)) *
    v.count
  )
}
function compact(body: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined))
}
export function gatewayInput(v: Input) {
  if (v.model === 'hy-3d-express') {
    return compact({
      model: v.model,
      prompt: v.prompt || undefined,
      image_url: v.imageUrl,
      enable_geometry: v.enableGeometry,
      enable_pbr: v.enablePbr,
      result_format: v.resultFormat?.toUpperCase(),
    })
  }
  const common = {
    model: v.model,
    prompt: v.prompt || undefined,
    image_url: v.imageUrl,
    multi_view_images: v.multiViewImages?.map((x) => ({
      view_type: x.viewType,
      view_image_url: x.url,
    })),
    generate_type: v.generateType,
    enable_pbr: v.enablePbr,
    face_count: v.faceCount,
    result_format: v.resultFormat,
  }
  if (v.model === 'hy-3d-3.0' || v.model === 'hy-3d-3.1') {
    return compact({ ...common, polygon_type: v.polygonType })
  }
  return compact({
    ...common,
    style: v.style,
    tex_res: v.texRes,
  })
}
export function buildPlatformInput(v: Input): Record<string, unknown> {
  if (v.model === 'hy-3d-express') {
    return compact({
      model: v.model,
      prompt: v.prompt || undefined,
      imageUrl: v.imageUrl,
      enableGeometry: v.enableGeometry,
      enablePbr: v.enablePbr,
      resultFormat: v.resultFormat?.toUpperCase(),
    })
  }
  const common = {
    model: v.model,
    prompt: v.prompt || undefined,
    imageUrl: v.imageUrl,
    multiViewImages: v.multiViewImages?.map((x) => ({
      viewType: x.viewType,
      url: x.url,
    })),
    generateType: v.generateType,
    enablePbr: v.enablePbr,
    faceCount: v.faceCount,
    resultFormat: v.resultFormat,
  }
  if (v.model === 'hy-3d-3.0' || v.model === 'hy-3d-3.1') {
    return compact({ ...common, polygonType: v.polygonType })
  }
  return compact({
    ...common,
    style: v.style,
    texRes: v.texRes,
  })
}

export type FileInfo = {
  key: string
  type: string
  sizeBytes?: number
  persisted: boolean
  glb: boolean
  fbx?: boolean
  obj?: boolean
  zip?: boolean
}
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
  localKind?: 'glb' | 'fbx' | 'obj' | 'zip'
  credits?: number
  tool?: import('./hy3dMotion').ToolInput
  thumb?: string
  thread?: string
  params?: Input
  sourceId?: string
  sourceModelUrl?: string
  sourceSizeBytes?: number
  platformPool?: PlatformPool
}
export type Catalog = { models: Model[]; scope: string }
export type LibraryItem = { id: string; name: string; thumb?: string }
export type HyBridge = {
  request: (cmd: Record<string, unknown>) => Promise<unknown>
}
export const terminals = (job: ModelJob) =>
  job.status === 'completed' || job.status === 'failed' || job.status === 'uncertain'