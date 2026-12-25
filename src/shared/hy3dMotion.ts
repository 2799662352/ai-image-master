import { z } from 'zod'
import { Sides, STYLES } from './hy3d'
// TokenHub 137779 states 60 MB without specifying the byte convention.
// Offer a copy at the smaller threshold. Only reject a file above both.
export const rigCopyTarget = 60_000_000
export const rigMaxBytes = 60 * 1024 * 1024

// TokenHub 137779. Template numbers start at 1.
export const motionPresets = [
  '回旋踢',
  '左勾拳',
  '蓄力攻击',
  '蓄力出拳',
  '二连击打',
  '二连击打-2',
  '后撤',
  '受击',
  '受击-2',
  '受击-3',
  '受击倒地-1',
  '受击倒地-2',
  '落地',
  '沮丧',
  '割喉',
  '刺拳',
  '连续击打',
  '踢腿',
  '侧踢',
  '打太极',
  '后空翻',
  '蹲姿转体',
  '走路-1',
  '走路-2',
  '走路-3',
  '待机-1',
  '待机-2',
  '街舞',
  '扭扭舞',
  '左转弯',
  '右转弯',
  '慢跑',
  '慢跑-2',
  '奔跑',
  '冲刺跑-1',
  '冲刺跑-2',
  '冲刺跑-3',
  '原地跳-1',
  '滑铲',
  '向前大跳',
  '向前大跳-2',
  '跨越',
  '恐吓',
  '向前跌倒',
  '右转',
  '原地跳-2',
  '转身',
  '发送冲击波',
] as const

export const generateNames = {
  'hy-3d-3.6': '混元 3D 3.6',
  'hy-3d-3.6-flash': '混元 3D 3.6 Flash',
  'hy-3d-3.1': '混元 3D 3.1',
  'hy-3d-3.0': '混元 3D 3.0',
  'hy-3d-express': 'Express 极速版',
  'hy-3d-polygen-image': 'Polygen Image',
  'hy-3d-polygen-image-3.0': 'Polygen Image 3.0',
  'hy-3d-polygen-flash-image-3.0': 'Polygen Flash Image 3.0',
} as const
export type HubGenerator = keyof typeof generateNames
export function isGenerator(s: string): s is HubGenerator {
  return Object.hasOwn(generateNames, s)
}
export const toolNames = {
  ...generateNames,
  'hy-3d-component': '组件拆分',
  'hy-3d-polygen-mesh': 'Polygen Mesh 减面',
  'hy-3d-rigging': '绑骨蒙皮',
  'hy-3d-motion': '文生动作',
  'hy-3d-texture-3.6': '材质 3.6',
  'hy-3d-texture-3.6-flash': '材质 3.6 Flash',
  'hy-3d-texture': '材质标准版',
  'hy-3d-retopology': '智能拓扑',
  'hy-3d-polygen-mesh-3.0': '减面 3.0',
  'hy-3d-polygen-flash-mesh-3.0': '减面 3.0 Flash',
  'hy-3d-uv': 'UV 展开',
  'hy-3d-uv-3.0': 'UV 3.0',
  'hy-3d-uv-4.0': 'UV 4.0',
  'hy-3d-format': '格式转换',
} as const
export type StudioTool = keyof typeof toolNames
export const tools3d = Object.keys(toolNames) as [StudioTool, ...StudioTool[]]
const url = z
  .string()
  .trim()
  .max(4096)
  .refine((s) => {
    try {
      const u = new URL(s)
      return u.protocol === 'https:' && !u.username && !u.password
    } catch {
      return false
    }
  }, '请提供有效的 HTTPS 地址')
export const toolFields = {
  model: z.enum(tools3d),
  generateType: z.enum(['Normal', 'Geometry', 'LowPoly', 'Sketch']).optional(),
  style: z.enum(STYLES).optional(),
  strictFaces: z.boolean().optional(),
  renderPreview: z.boolean().optional(),
  postProcess: z.boolean().optional(),
  asciiFbx: z.boolean().optional(),
  sourceId: z.string().uuid().optional(),
  sourceUrl: url.optional(),
  humanoid: z.boolean().optional(),
  motionType: z.number().int().min(1).max(48).optional(),
  prompt: z
    .string()
    .trim()
    .min(1)
    .refine((s) => [...s].length <= 1024, '描述最多 1024 字')
    .optional(),
  duration: z.number().int().min(1).max(12).optional(),
  autoDuration: z.boolean().optional(),
  enableMesh: z.boolean().optional(),
  rewrite: z.boolean().optional(),
  retargetUrl: url.optional(),
  faceLevel: z.enum(['high', 'medium', 'low']).optional(),
  polygonType: z.enum(['triangle', 'quadrilateral']).optional(),
  faces: z.number().int().min(100).max(2000000).optional(),
  preserveScale: z.boolean().optional(),
  smoothing: z.boolean().optional(),
  format: z.enum(['FBX', 'GLB', 'STL', 'OBJ', 'USDZ', 'MP4', 'GIF']).optional(),
  reference: z.string().trim().min(1).max(4096).optional(),
  views: z
    .array(z.object({ viewType: z.enum(Sides), url: z.string().trim().min(1).max(4096) }).strict())
    .max(7)
    .optional(),
  pbr: z.boolean().optional(),
  keepUV: z.boolean().optional(),
  seamless: z.boolean().optional(),
  resolution: z.enum(['2k', '4k', '8k']).optional(),
  textureFormat: z.enum(['jpeg', 'png', 'webp']).optional(),
  rma: z.boolean().optional(),
  ao: z.number().min(0).max(1).optional(),
  bakeLighting: z.boolean().optional(),
}
export const toolSchema = z.object(toolFields).strict()
export type ToolInput = z.infer<typeof toolSchema>
export function validateTool(raw: unknown) {
  const r = toolSchema.safeParse(raw)
  if (!r.success) throw Error(r.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(' · '))
  const v = r.data
  const model = v.model
  const poly = model.startsWith('hy-3d-polygen')
  const multi = !!v.views?.length
  if (multi && new Set(v.views!.map((x) => x.viewType)).size !== v.views!.length)
    throw Error('参考图视角不能重复')
  if (poly && v.faces && v.faces > (model.endsWith('-3.0') ? 60000 : 20000))
    throw Error('目标面数超过当前 Polygen 模型范围')
  if (isGenerator(model)) {
    if (v.sourceId || v.sourceUrl) throw Error('图生模型请使用 reference，不接受三维源模型')
    if (v.reference?.startsWith('asset://') || v.views?.some((x) => x.url.startsWith('asset://')))
      throw Error('腾讯直连请使用本地图片或 HTTPS 地址')
    if (multi && !v.reference) throw Error('多视图需要正面图')
    if (poly) {
      if (!v.reference || multi || v.prompt) throw Error('Polygen Image 只接受一张参考图')
      return v
    }
    const kind = v.generateType ?? 'Normal'
    const classic = model === 'hy-3d-3.0' || model === 'hy-3d-3.1'
    const express = model === 'hy-3d-express'
    if (kind === 'Sketch') {
      if (model !== 'hy-3d-3.0' || !v.reference) throw Error('草图模式需要 3.0 与参考图')
    } else if (!!v.prompt === !!v.reference) throw Error('请提供文字或正面图，二选一')
    if (kind === 'LowPoly' && (model !== 'hy-3d-3.0' || v.faces)) throw Error('3.0 低模不能指定面数')
    if (express && (multi || v.faces || (kind === 'Geometry' && v.format === 'OBJ')))
      throw Error('Express 不支持多图、指定面数或白模 OBJ')
    if (
      v.format &&
      ((!express && !['FBX', 'USDZ', 'STL', ...(classic ? [] : ['GLB', 'OBJ'])].includes(v.format)) ||
        (express && v.format === 'GIF'))
    )
      throw Error('不支持该导出格式')
    if (v.style && (classic || express || !v.prompt)) throw Error('风格仅支持 3.6 文生模型')
    if ((classic || express) && (v.resolution || v.textureFormat || v.seamless || v.ao || v.bakeLighting))
      throw Error('贴图设置需要 3.6')
    if (model === 'hy-3d-3.6-flash' && v.resolution === '8k') throw Error('Flash 最高 4K')
    if (
      kind === 'Geometry' &&
      (v.pbr || v.seamless || v.resolution || v.textureFormat || v.bakeLighting || v.ao)
    )
      throw Error('白模不支持材质参数')
    if (v.faces && (v.faces < (classic ? 3000 : 1000) || v.faces > (classic ? 1500000 : 2000000)))
      throw Error('超出模型面数范围')
    if (v.ao && !multi) throw Error('AO 仅支持多视图')
    if (v.strictFaces && model !== 'hy-3d-3.6-flash') throw Error('严格面数仅适用于 Flash')
    if (v.renderPreview && (model !== 'hy-3d-3.6-flash' || !multi || kind !== 'Geometry'))
      throw Error('该预览参数仅适用于 Flash 多图白模')
    return v
  }
  if (v.model === 'hy-3d-motion') {
    if (!v.prompt || [...v.prompt].length > 128) throw Error('请填写 1 至 128 字动作描述')
    if (v.sourceId || v.sourceUrl) throw Error('文生动作仅可通过 retargetUrl 指定兼容的混元动画模板模型')
  } else if (!!v.sourceId === !!v.sourceUrl) throw Error('请选择一个工作台模型或指定一个模型地址')
  if (v.model === 'hy-3d-rigging' && v.motionType && v.humanoid !== true)
    throw Error('动作模板仅支持人形角色')
  if (v.model === 'hy-3d-format' && !v.format) throw Error('请选择目标格式')
  if (v.model.startsWith('hy-3d-texture')) {
    if (!v.reference) throw Error('请提供正面材质参考图')
    if (v.resolution === '8k' && v.model !== 'hy-3d-texture-3.6') throw Error('仅材质 3.6 标准版支持 8K')
    if ((v.rma || v.ao || v.bakeLighting) && (!v.views?.length || v.model === 'hy-3d-texture'))
      throw Error('RMA、光照烘焙与 AO 仅支持 3.6 多视图')
    if (new Set(v.views?.map((x) => x.viewType)).size !== (v.views?.length ?? 0))
      throw Error('材质视角不能重复')
  }
  return v
}
export function checkSource(model: StudioTool, type: string, size?: number) {
  const texture = model.startsWith('hy-3d-texture'),
    poly = model.startsWith('hy-3d-polygen')
  const valid =
    model === 'hy-3d-component'
      ? ['fbx']
      : texture
        ? ['glb', 'obj']
        : model === 'hy-3d-format'
          ? ['zip', 'glb', 'fbx']
          : model === 'hy-3d-rigging'
            ? ['glb', 'fbx']
            : ['glb', 'fbx', 'obj']
  if (!valid.includes(type)) throw Error(toolNames[model] + ' 支持 ' + valid.join(' / ').toUpperCase())
  // Component's 60 MB and the legacy Mesh size are recommendations, not hard limits.
  if (model === 'hy-3d-component' || model === 'hy-3d-polygen-mesh') return
  const limit = poly
    ? 150
    : texture && model !== 'hy-3d-texture'
      ? 50
      : model === 'hy-3d-retopology' || model === 'hy-3d-texture'
        ? undefined
        : 60
  if (!size || !limit) return
  const maxBytes = model === 'hy-3d-rigging' ? rigMaxBytes : limit * 1048576
  if (size > maxBytes || (limit === 50 && size === maxBytes))
    throw Error(
      '腾讯 ' +
        toolNames[model] +
        ' 接口要求文件' +
        (limit === 50 ? '小于' : '不超过') +
        limit +
        ' MB，当前 ' +
        (size / 1_000_000).toFixed(2) +
        ' MB。请先生成较小的副本。',
    )
}
export function buildToolRequest(
  v: ToolInput,
  source?: { url: string; type: string },
): Record<string, unknown> {
  const { model } = v
  if (isGenerator(model)) {
    const base = { model, prompt: v.prompt, image_url: v.reference }
    if (model.startsWith('hy-3d-polygen'))
      return {
        model,
        image_url: v.reference,
        num_of_faces: v.faces ?? (model.endsWith('-3.0') ? 20000 : 10000),
        polygon_type: v.polygonType ?? 'triangle',
      }
    const geometry = v.generateType === 'Geometry'
    if (model === 'hy-3d-express')
      return { ...base, enable_geometry: geometry, enable_pbr: !geometry && !!v.pbr, result_format: v.format }
    const views: { view_type: string; view_image_url: string }[] =
      v.views?.map((x) => ({ view_type: x.viewType, view_image_url: x.url })) ?? []
    const flash = model === 'hy-3d-3.6-flash'
    const data: Record<string, unknown> = {
      ...base,
      generate_type: v.generateType ?? 'Normal',
      face_count: v.faces,
      result_format: v.format,
    }
    if (views.length) {
      // 141364 and 142355 use mutually incompatible front-view schemas.
      if (flash) {
        delete data.image_url
        views.unshift({ view_type: 'front', view_image_url: v.reference! })
      }
      data.multi_view_images = views
    }
    if (!geometry) data.enable_pbr = !!v.pbr
    if (model === 'hy-3d-3.0' || model === 'hy-3d-3.1') {
      if (v.generateType === 'LowPoly') data.polygon_type = v.polygonType ?? 'triangle'
      return data
    }
    if (flash && v.strictFaces) data.face_strict_mode = true
    if (flash && v.renderPreview) data.render_preview = true
    if (v.style) data.style = v.style
    if (!geometry)
      Object.assign(data, {
        seam_less: !!v.seamless,
        tex_res: v.resolution ?? '4k',
        tex_fmt: v.textureFormat ?? 'jpeg',
        bake_lighting: !!v.bakeLighting,
        ...(views.length ? { ao_strength: v.ao ?? 0 } : {}),
      })
    return data
  }
  if (model === 'hy-3d-motion')
    return {
      model,
      prompt: v.prompt,
      duration: v.autoDuration ? undefined : (v.duration ?? 5),
      enable_mesh: v.enableMesh ?? true,
      enable_duration_est: !!v.autoDuration,
      enable_rewrite: !!v.rewrite,
      retarget_file: v.retargetUrl ? { url: v.retargetUrl } : undefined,
    }
  if (!source) throw Error('缺少模型文件')
  checkSource(model, source.type)
  const { url, type } = source
  if (model === 'hy-3d-component') return { model, file: { url }, enable_post_process: !!v.postProcess }
  if (model === 'hy-3d-rigging') return { model, file_3d: { url, type }, motion_type: v.motionType }
  if (model === 'hy-3d-format') return { model, file: { url }, format: v.format }
  if (model.startsWith('hy-3d-uv'))
    return {
      model,
      file: { url, type: type.toUpperCase() },
      enable_auto_smoothing: model === 'hy-3d-uv' ? undefined : !!v.smoothing,
    }
  if (model === 'hy-3d-retopology')
    return {
      model,
      file_3d: { url },
      polygon_type: v.polygonType ?? 'triangle',
      face_level: v.faceLevel ?? 'medium',
    }
  if (model.startsWith('hy-3d-polygen'))
    return {
      model,
      [type === 'fbx' && v.asciiFbx ? 'ascii_fbx_url' : type + '_url']: url,
      num_of_faces: v.faces ?? (model === 'hy-3d-polygen-mesh' ? 10000 : 20000),
      polygon_type: v.polygonType ?? 'triangle',
      disable_normalization: v.preserveScale ?? true,
    }
  const extra = v.views?.map((x) => ({ view_type: x.viewType, view_image_url: x.url })) ?? []
  const basic = { model, file_3d: { url }, enable_pbr: !!v.pbr }
  if (model === 'hy-3d-texture')
    return {
      ...basic,
      image: { url: v.reference },
      enable_keep_uv: !!v.keepUV,
      texture_size: v.resolution === '2k' ? 2048 : 4096,
      ...(extra.length ? { multi_view_images: extra } : {}),
    }
  return {
    ...basic,
    keep_uv: !!v.keepUV,
    seam_less: !!v.seamless,
    texture_resolution: v.resolution ?? '4k',
    texture_format: v.textureFormat ?? 'jpeg',
    ...(extra.length
      ? {
          multi_view_images: [{ view_type: 'front', view_image_url: v.reference }, ...extra],
          add_rma: !!v.rma,
          occlusion_strength: v.ao ?? 0,
          bake_lighting: !!v.bakeLighting,
        }
      : { image: { url: v.reference } }),
  }
}

export const platformGenerateModels = [
  { id: 'hy-3d-3.6', label: '混元 3D 3.6' },
  { id: 'hy-3d-3.6-flash', label: '混元 3D 3.6 极速' },
  { id: 'hy-3d-3.1', label: '混元 3D 3.1' },
  { id: 'hy-3d-3.0', label: '混元 3D 3.0' },
  { id: 'hy-3d-express', label: '混元 3D Express' },
] as const

export const platformToolModels = [
  'hy-3d-retopology', 'hy-3d-uv-3.0', 'hy-3d-uv-4.0', 'hy-3d-polygen-mesh-3.0',
  'hy-3d-polygen-flash-mesh-3.0', 'hy-3d-texture-3.6', 'hy-3d-texture-3.6-flash',
  'hy-3d-rigging', 'hy-3d-motion', 'hy-3d-format', 'hy-3d-component',
] as const
export type PlatformTool = (typeof platformToolModels)[number]
export const platformTools = platformToolModels as unknown as readonly StudioTool[]

const platformOperation: Record<PlatformTool, string> = {
  'hy-3d-retopology': 'retopology', 'hy-3d-uv-3.0': 'uv', 'hy-3d-uv-4.0': 'uv',
  'hy-3d-polygen-mesh-3.0': 'polygen', 'hy-3d-polygen-flash-mesh-3.0': 'polygen',
  'hy-3d-texture-3.6': 'texture', 'hy-3d-texture-3.6-flash': 'texture',
  'hy-3d-rigging': 'rigging', 'hy-3d-motion': 'motion', 'hy-3d-format': 'format',
  'hy-3d-component': 'component',
}

export function isPlatformTool(model: string): model is PlatformTool {
  return (platformToolModels as readonly string[]).includes(model)
}

export const platformToolFields = {
  model: z.enum(platformToolModels),
  sourceId: z.string().uuid().optional(),
  prompt: toolFields.prompt,
  humanoid: toolFields.humanoid,
  motionType: toolFields.motionType,
  duration: toolFields.duration,
  autoDuration: toolFields.autoDuration,
  enableMesh: toolFields.enableMesh,
  rewrite: toolFields.rewrite,
  faceLevel: toolFields.faceLevel,
  polygonType: toolFields.polygonType,
  faces: toolFields.faces,
  preserveScale: toolFields.preserveScale,
  smoothing: toolFields.smoothing,
  format: toolFields.format,
  reference: toolFields.reference,
  views: toolFields.views,
  pbr: toolFields.pbr,
  keepUV: toolFields.keepUV,
  seamless: toolFields.seamless,
  resolution: toolFields.resolution,
  textureFormat: toolFields.textureFormat,
  rma: toolFields.rma,
  ao: toolFields.ao,
  bakeLighting: toolFields.bakeLighting,
  postProcess: toolFields.postProcess,
}
// 平台额度走 BFF 白名单：sourceUrl / asciiFbx / retargetUrl 是 TokenHub 直连专属，
// 在 schema 层直接拒绝，避免绕过 UI 的调用把外链源模型或 ASCII 声明送进平台链路。
export const platformToolSchema = z.object(platformToolFields).strict()

export function validatePlatformTool(raw: unknown): ToolInput & { model: PlatformTool } {
  const r = platformToolSchema.safeParse(raw)
  if (!r.success)
    throw Error(r.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(' · '))
  const v = r.data
  if (v.model === 'hy-3d-motion') {
    if (!v.prompt || [...v.prompt].length > 128) throw Error('请填写 1 至 128 字动作描述')
    if (v.sourceId) throw Error('文生动作不接受源模型')
    return v as ToolInput & { model: PlatformTool }
  }
  if (!v.sourceId) throw Error('请选择一个工作台模型作为源模型，外链模型请先导入')
  if (v.model === 'hy-3d-rigging' && v.motionType && v.humanoid !== true)
    throw Error('动作模板仅支持人形角色')
  if (v.model === 'hy-3d-format' && !v.format) throw Error('请选择目标格式')
  if (v.model.startsWith('hy-3d-polygen')) {
    if (v.faces && v.faces > 60000) throw Error('目标面数超过当前 Polygen 模型范围')
    if (v.polygonType === 'quadrilateral' && v.format === 'GLB')
      throw Error('GLB 输入只有三角面，四边面请用 FBX 或 OBJ 源模型')
  }
  if (v.model.startsWith('hy-3d-texture')) {
    if (!v.reference) throw Error('请提供正面材质参考图')
    if (v.resolution === '8k' && v.model !== 'hy-3d-texture-3.6')
      throw Error('仅材质 3.6 标准版支持 8K')
    if ((v.rma || v.ao || v.bakeLighting) && !v.views?.length)
      throw Error('RMA、光照烘焙与 AO 仅支持多视图')
    if (v.views?.length && new Set(v.views.map((x) => x.viewType)).size !== v.views.length)
      throw Error('材质视角不能重复')
  }
  return v as ToolInput & { model: PlatformTool }
}

export function checkPlatformSource(model: PlatformTool, type: string, size?: number) {
  if (model === 'hy-3d-motion') throw Error('文生动作不需要源模型')
  const allowed: Record<string, readonly string[]> = {
    'hy-3d-component': ['fbx'], 'hy-3d-texture-3.6': ['glb', 'obj', 'zip'],
    'hy-3d-texture-3.6-flash': ['glb', 'obj', 'zip'], 'hy-3d-rigging': ['glb', 'fbx'],
    'hy-3d-format': ['glb', 'fbx', 'obj', 'zip'],
  }
  const formats = allowed[model] ?? ['glb', 'obj', 'fbx', 'zip']
  if (!formats.includes(type)) throw Error(toolNames[model] + ' 支持 ' + formats.join(' / ').toUpperCase())
  const mb: Record<string, number> = {
    'hy-3d-retopology': 150, 'hy-3d-polygen-mesh-3.0': 150, 'hy-3d-polygen-flash-mesh-3.0': 150,
    'hy-3d-uv-3.0': 60, 'hy-3d-uv-4.0': 60, 'hy-3d-texture-3.6': 50,
    'hy-3d-texture-3.6-flash': 50, 'hy-3d-rigging': 60, 'hy-3d-format': 60, 'hy-3d-component': 60,
  }
  const limit = mb[model]
  if (!limit || !size) return
  const maxBytes = limit * 1024 * 1024
  const texture = model.startsWith('hy-3d-texture')
  // 材质接口要求「小于 50MB」，恰好 50MiB 也拒绝；其余接口是「不超过」。
  if (size > maxBytes || (texture && size === maxBytes))
    throw Error(
      toolNames[model] + ' 源模型须' + (texture ? '小于' : '不超过') + limit + ' MB，当前 ' +
        (size / 1_000_000).toFixed(2) + ' MB',
    )
}

export function estimatePlatformToolCredits(v: Pick<ToolInput, 'model' | 'resolution' | 'postProcess'>): number | null {
  if (!isPlatformTool(v.model)) return null
  if (v.model === 'hy-3d-component') return 30 + (v.postProcess ? 20 : 0)
  if (v.model === 'hy-3d-texture-3.6') return ({ '2k': 15, '4k': 20, '8k': 40 } as Record<string, number>)[v.resolution || '4k'] ?? 20
  if (v.model === 'hy-3d-texture-3.6-flash') return ({ '2k': 10, '4k': 15 } as Record<string, number>)[v.resolution || '4k'] ?? 15
  return ({ 'hy-3d-retopology': 50, 'hy-3d-uv-3.0': 20, 'hy-3d-uv-4.0': 15,
    'hy-3d-polygen-mesh-3.0': 10, 'hy-3d-polygen-flash-mesh-3.0': 8,
    'hy-3d-rigging': 10, 'hy-3d-motion': 10, 'hy-3d-format': 5 } as Record<string, number>)[v.model] ?? null
}

// BFF camelCase 白名单（hy3dTokenhub.ts Hy3dSubmitInput）。布尔显式 false 必须保留。
// sourceVideoId 只作为 BFF metadata 溯源字段；上游 snake_case 由 BFF 负责映射。
export function buildPlatformToolRequest(
  v: ToolInput,
  source?: { url: string; sizeBytes?: number },
): Record<string, unknown> {
  if (!isPlatformTool(v.model)) throw Error('该模型不属于平台 3D 后处理目录')
  const body: Record<string, unknown> = { operation: platformOperation[v.model], model: v.model }
  const put = (key: string, value: unknown) => {
    if (value !== undefined) body[key] = value
  }
  if (v.model === 'hy-3d-motion') {
    put('prompt', v.prompt)
    put('duration', v.autoDuration ? undefined : v.duration)
    put('enableMesh', v.enableMesh)
    put('enableRewrite', v.rewrite)
    put('enableDurationEst', v.autoDuration)
    return body
  }
  if (!source?.url) throw Error('平台后处理需要已上传的源模型地址')
  body.sourceModelUrl = source.url
  put('sourceSizeBytes', source.sizeBytes)
  put('sourceVideoId', v.sourceId)
  put('numOfFaces', v.faces)
  put('faceLevel', v.faceLevel)
  put('polygonType', v.polygonType)
  put('enableAutoSmoothing', v.smoothing)
  put('disableNormalization', v.preserveScale)
  put('keepUv', v.keepUV)
  put('enablePbr', v.pbr)
  put('seamLess', v.seamless)
  put('textureResolution', v.resolution)
  put('textureFormat', v.textureFormat)
  if (v.views?.length) {
    put('addRma', v.rma)
    put('occlusionStrength', v.ao)
    put('bakeLighting', v.bakeLighting)
  }
  put('motionType', v.motionType)
  put('targetFormat', v.format)
  put('enablePostProcess', v.postProcess)
  put('imageUrl', v.reference)
  if (v.views?.length) {
    body.multiViewImages = [
      ...(v.reference ? [{ viewType: 'front', url: v.reference }] : []),
      ...v.views.map((x) => ({ viewType: x.viewType, url: x.url })),
    ]
    delete body.imageUrl
  }
  return body
}
