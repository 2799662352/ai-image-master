import type { ModelParamValue } from '../../../../shared/imageModelParams'

export const NB3_MODEL_ID = 'gemini-nano-banana-3'

/** Google Cloud 官方 NB3 蒙版编辑硬约束：底图总像素面积区间（约 481×481 至 2048×2048）。 */
export const NB3_MASK_MIN_PIXELS = 231_361
export const NB3_MASK_MAX_PIXELS = 4_194_304

export type Nb3WorkflowMode =
  | 'standard'
  | 'transparent'
  | 'upscale'
  | 'multi_layer'
  | 'svg_layering'
  | 'mask'

export interface Nb3AxisConstraints {
  /** 允许选择的分辨率 key；undefined 表示允许模型全部档位（1K/2K/4K/8K） */
  allowedResolutions?: string[]
  /** 非空时禁用比例下拉框并显示该说明（Google 官方接口在这些模式下拒绝或忽略 aspectRatio） */
  ratioDisabledHint?: string
  /** 非空时禁用分辨率下拉框并显示该说明（蒙版编辑输出尺寸强制等于底图） */
  resolutionDisabledHint?: string
  /** 该模式下提示词是否可留空（UPSCALE 直接保真放大） */
  promptOptional: boolean
  /** Google 官方推荐的 thinkingLevel（复杂多层 / 分层 SVG 推荐 high） */
  recommendedThinking?: 'minimal' | 'medium' | 'high'
}

export interface Nb3WorkflowMeta {
  id: Nb3WorkflowMode
  label: string
  shortTag: string
  summary: string
  timingAndCost: string
  /** 可选的一键填入官方推荐提示词骨架（仅在用户主动点击时填入） */
  promptStarter?: string
}

export const NB3_WORKFLOW_LIST: readonly Nb3WorkflowMeta[] = [
  {
    id: 'standard',
    label: '标准生图',
    shortTag: '1K–8K',
    summary: '常规文生图 / 多图参考编辑（最多 14 张参考图，支持 14 种比例与文字排版）',
    timingAndCost: '1K–8K · 常规约 15–45s · 8K 约 11340 图片 token',
  },
  {
    id: 'transparent',
    label: '透明底 PNG',
    shortTag: 'RGBA',
    summary: '原生 Alpha 通道透明抠图（imageConfig.background=TRANSPARENT），建议先用 1K/2K 试稿',
    timingAndCost: '1K–8K · 约 11–30s · 与常规同价无额外加价',
  },
  {
    id: 'upscale',
    label: '直接放大',
    shortTag: 'UPSCALE',
    summary: '保真细节重建放大（2K / 4K / 8K），自动沿用原图比例，提示词可留空；放大到 8K 需 ≥2K 原图',
    timingAndCost: '仅 2K / 4K / 8K · 约 30s · 1K→8K 会返回 400',
  },
  {
    id: 'multi_layer',
    label: '多层拆解',
    shortTag: '3–6 层',
    summary: '自动分离 1 张背景底图 + 多张透明前景层，结果直接进入图层栈查看器；官方建议锁定 1K/2K 防 200MB 413',
    timingAndCost: '建议 1K / 2K · 约 30–120s · 按输出层数计费',
    promptStarter:
      '将该场景拆解为 4 个独立清晰图层：完整干净的背景层，以及彼此分离的透明前景主体与装饰元素层，主体轮廓锐利，方便后期独立排版。',
  },
  {
    id: 'svg_layering',
    label: '分层 SVG',
    shortTag: 'SVG',
    summary: '生成含可编辑 <text> 文字与分层 <g> 的自包含 .svg 文件 + PNG 预览，支持文生 SVG 与图生 SVG',
    timingAndCost: '仅 1K / 2K（内嵌位图上限 2K）· 约 25–140s',
    promptStarter:
      '设计一张构图清晰的可编辑分层矢量海报：独立背景层、清晰前景主体层与可编辑矢量文字层，色彩明快、层级分明。',
  },
  {
    id: 'mask',
    label: '蒙版编辑',
    shortTag: 'MASK',
    summary: '二值黑白蒙版局部精准重绘（白=编辑，黑=保留），支持附带额外参考图注入指定物体/风格',
    timingAndCost: '尺寸跟随底图（≤ 4.19 MP，完全不透明）· 约 60–160s',
    promptStarter:
      '只修改蒙版标记区域：将蒙版区域替换为【填写目标内容】，自然融合周围光影与透视；蒙版外的背景、主体与构图保持完全不变。',
  },
]

export function deriveNb3WorkflowMode(
  state: Pick<Nb3UiState, 'modelParams' | 'transparentBackground' | 'hasMaskImage'>,
): Nb3WorkflowMode {
  if (state.hasMaskImage) return 'mask'
  if (state.modelParams.nb3_task === 'UPSCALE') return 'upscale'
  if (state.modelParams.nb3_task === 'SVG_LAYERING') return 'svg_layering'
  if (state.modelParams.nb3_multi_layer === true) return 'multi_layer'
  if (state.transparentBackground) return 'transparent'
  return 'standard'
}

export function getNb3AxisConstraints(mode: Nb3WorkflowMode): Nb3AxisConstraints {
  switch (mode) {
    case 'upscale':
      return {
        allowedResolutions: ['2K', '4K', '8K'],
        ratioDisabledHint: 'UPSCALE 自动保留原图比例',
        promptOptional: true,
      }
    case 'svg_layering':
      return {
        allowedResolutions: ['1K', '2K'],
        promptOptional: false,
        recommendedThinking: 'high',
      }
    case 'multi_layer':
      return {
        // Google 官方建议生产锁定 1K/2K，允许 4K 探索但禁用极易 413 的 8K
        allowedResolutions: ['1K', '2K', '4K'],
        promptOptional: false,
        recommendedThinking: 'high',
      }
    case 'mask':
      return {
        ratioDisabledHint: '蒙版编辑自动锁定底图比例',
        resolutionDisabledHint: '跟随底图尺寸（≤ 4.19 MP）',
        promptOptional: false,
      }
    case 'transparent':
    case 'standard':
    default:
      return {
        promptOptional: false,
      }
  }
}

export interface Nb3MaskSafeDimensions {
  width: number
  height: number
  pixels: number
  needsDownscale: boolean
  belowMinPixels: boolean
}

/**
 * 按 Google 官方 NB3 蒙版 6 条硬约束计算安全的底图/蒙版像素尺寸：
 * - 最大总像素面积 <= 4,194,304（~2048×2048，4.19 MP）
 * - 最小总像素面积 >= 231,361（~481×481）
 */
export function computeNb3MaskSafeDimensions(width: number, height: number): Nb3MaskSafeDimensions {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const pixels = w * h
  if (pixels <= NB3_MASK_MAX_PIXELS) {
    return {
      width: w,
      height: h,
      pixels,
      needsDownscale: false,
      belowMinPixels: pixels < NB3_MASK_MIN_PIXELS,
    }
  }
  const scale = Math.sqrt(NB3_MASK_MAX_PIXELS / pixels)
  let targetW = Math.max(1, Math.floor(w * scale))
  let targetH = Math.max(1, Math.floor(h * scale))
  while (targetW * targetH > NB3_MASK_MAX_PIXELS) {
    if (targetW >= targetH) targetW -= 1
    else targetH -= 1
  }
  return {
    width: targetW,
    height: targetH,
    pixels: targetW * targetH,
    needsDownscale: true,
    belowMinPixels: false,
  }
}

export type Nb3SelectionTrigger =
  | 'nb3_task'
  | 'nb3_multi_layer'
  | 'transparentBackground'
  | 'maskImage'
  | 'resolution'
  | 'modelSwitch'

export interface Nb3UiState {
  modelKey: string
  modelParams: Record<string, ModelParamValue>
  resolution: string
  transparentBackground: boolean
  hasMaskImage: boolean
}

export interface Nb3ReconcilePatch {
  resolution?: string
  transparentBackground?: boolean
  clearNb3Task?: boolean
  clearNb3MultiLayer?: boolean
  clearMaskImage?: boolean
}

export interface Nb3ReconcileResult {
  patch: Nb3ReconcilePatch
  notices: string[]
}

export interface Nb3ModeHint {
  level: 'info' | 'warning'
  text: string
}

export function isNb3Model(modelKey: string | null | undefined): boolean {
  return modelKey === NB3_MODEL_ID
}

export function isNb3UpscaleActive(
  modelKey: string | null | undefined,
  modelParams: Record<string, ModelParamValue> | undefined,
): boolean {
  return isNb3Model(modelKey) && modelParams?.nb3_task === 'UPSCALE'
}

/**
 * Nano Banana 3 参数联动与互斥协调（纯函数，GeneratePage 与 BatchPage 共用）。
 *
 * 按用户刚刚触发的操作（`trigger`）决定谁优先，自动把冲突项复位并给出简明中文提示，
 * 避免用户配置完才在提交请求时碰壁报错。
 */
export function reconcileNb3UiSelection(
  state: Nb3UiState,
  trigger: Nb3SelectionTrigger,
): Nb3ReconcileResult {
  if (!isNb3Model(state.modelKey)) {
    return { patch: {}, notices: [] }
  }

  const patch: Nb3ReconcilePatch = {}
  const notices: string[] = []
  let task = state.modelParams.nb3_task === 'UPSCALE' || state.modelParams.nb3_task === 'SVG_LAYERING'
    ? state.modelParams.nb3_task
    : undefined
  let multiLayer = state.modelParams.nb3_multi_layer === true
  let transparent = state.transparentBackground
  let hasMask = state.hasMaskImage

  // 1) 按最新动作裁决互斥
  if (trigger === 'transparentBackground' && transparent) {
    if (task) {
      patch.clearNb3Task = true
      notices.push(`已切换透明背景，自动退出 ${task} 模式`)
      task = undefined
    }
    if (hasMask) {
      patch.clearMaskImage = true
      notices.push('透明背景与蒙版编辑互斥，已清空蒙版')
      hasMask = false
    }
  } else if (trigger === 'nb3_multi_layer' && multiLayer) {
    if (task) {
      patch.clearNb3Task = true
      notices.push(`多层拆解与 ${task} 互斥，已自动退出 ${task} 模式`)
      task = undefined
    }
    if (hasMask) {
      patch.clearMaskImage = true
      notices.push('多层拆解与蒙版编辑互斥，已清空蒙版')
      hasMask = false
    }
  } else if (trigger === 'maskImage' && hasMask) {
    if (task) {
      patch.clearNb3Task = true
      notices.push(`蒙版编辑与 ${task} 互斥，已自动退出 ${task} 模式`)
      task = undefined
    }
    if (transparent) {
      patch.transparentBackground = false
      notices.push('蒙版编辑与透明背景互斥，已自动关闭透明背景')
      transparent = false
    }
    if (multiLayer) {
      patch.clearNb3MultiLayer = true
      notices.push('蒙版编辑与多层拆解互斥，已自动关闭多层拆解')
      multiLayer = false
    }
  } else {
    // trigger === 'nb3_task' | 'resolution' | 'modelSwitch'：高级任务优先生效
    if (task === 'UPSCALE') {
      if (transparent) {
        patch.transparentBackground = false
        notices.push('UPSCALE 直接放大不支持透明背景，已自动关闭透明背景')
        transparent = false
      }
      if (multiLayer) {
        patch.clearNb3MultiLayer = true
        notices.push('UPSCALE 直接放大与多层拆解互斥，已自动关闭多层拆解')
        multiLayer = false
      }
      if (hasMask) {
        patch.clearMaskImage = true
        notices.push('UPSCALE 直接放大与蒙版编辑互斥，已清空蒙版')
        hasMask = false
      }
    } else if (task === 'SVG_LAYERING') {
      if (transparent) {
        patch.transparentBackground = false
        notices.push('分层 SVG 不支持透明背景，已自动关闭透明背景')
        transparent = false
      }
      if (multiLayer) {
        patch.clearNb3MultiLayer = true
        notices.push('分层 SVG 与光栅多层拆解互斥，已自动关闭多层拆解')
        multiLayer = false
      }
      if (hasMask) {
        patch.clearMaskImage = true
        notices.push('分层 SVG 与蒙版编辑互斥，已清空蒙版')
        hasMask = false
      }
    } else if (hasMask) {
      if (transparent) {
        patch.transparentBackground = false
        notices.push('蒙版编辑与透明背景互斥，已自动关闭透明背景')
        transparent = false
      }
      if (multiLayer) {
        patch.clearNb3MultiLayer = true
        notices.push('蒙版编辑与多层拆解互斥，已自动关闭多层拆解')
        multiLayer = false
      }
    }
  }

  // 2) 分辨率档位自动归位
  if (task === 'UPSCALE') {
    if (state.resolution !== '2K' && state.resolution !== '4K' && state.resolution !== '8K') {
      patch.resolution = '2K'
      notices.push('UPSCALE 直接放大仅支持 2K / 4K / 8K，已自动切换至 2K')
    }
  } else if (task === 'SVG_LAYERING') {
    if (state.resolution !== '1K' && state.resolution !== '2K') {
      patch.resolution = '2K'
      notices.push('分层 SVG 仅支持 1K / 2K，已自动切换至 2K')
    }
  } else if (multiLayer && state.resolution === '8K') {
    patch.resolution = '2K'
    notices.push('多层拆解在 8K 下极易超过 200 MB 响应上限（HTTP 413），已按 Google 官方建议自动切至 2K（可对单层再走 UPSCALE）')
  }

  return { patch, notices }
}

/**
 * 面板下方实时展示的简明模式提示条（仅 Nano Banana 3 且命中特定状态时返回）。
 */
export function getNb3ModeHints(
  state: Nb3UiState & { refCount: number; baseImageSize?: { w: number; h: number } | null },
): Nb3ModeHint[] {
  if (!isNb3Model(state.modelKey)) return []
  const hints: Nb3ModeHint[] = []
  const task = state.modelParams.nb3_task
  const multiLayer = state.modelParams.nb3_multi_layer === true

  if (task === 'UPSCALE') {
    hints.push({
      level: state.refCount === 0 ? 'warning' : 'info',
      text:
        state.refCount === 0
          ? 'UPSCALE 直接放大需要上传 1 张参考原图（提示词可留空保真放大），目标档位 2K / 4K / 8K。'
          : '已启用 UPSCALE 直接放大：提示词可留空直接保真放大，比例参数不生效。',
    })
    if (
      state.resolution === '8K' &&
      state.baseImageSize &&
      state.baseImageSize.w > 0 &&
      state.baseImageSize.h > 0 &&
      Math.max(state.baseImageSize.w, state.baseImageSize.h) < 1600
    ) {
      hints.push({
        level: 'warning',
        text: `检测到原图分辨率偏低（${state.baseImageSize.w}×${state.baseImageSize.h}），Google NB3 不支持 1K 原图直接放大到 8K（会返回 400），请先选 2K/4K 或更换 ≥2K 原图。`,
      })
    }
  } else if (task === 'SVG_LAYERING') {
    hints.push({
      level: 'info',
      text: '已启用分层 SVG（1K / 2K）：将输出可编辑分层 .svg 与光栅预览图，内嵌位图上限 2K。',
    })
  } else if (multiLayer) {
    hints.push({
      level: 'info',
      text: '已启用多层拆解：自动分离背景层与透明前景层（结果自动进入图层栈查看器），建议保持 1K / 2K 防 200 MB 超限。',
    })
  }

  if (state.hasMaskImage) {
    hints.push({
      level: state.refCount === 0 ? 'warning' : 'info',
      text:
        state.refCount === 0
          ? '已附加蒙版，请先在参考图区上传 1 张完全不透明的待编辑底图（≤ 4.19 MP）。'
          : '已启用蒙版局部编辑：白=重绘 / 黑=保留，输出尺寸锁定跟随底图；可继续追加参考图注入指定物体或风格。',
    })
  }

  if (state.resolution === '8K' || task === 'UPSCALE' || task === 'SVG_LAYERING' || multiLayer || state.hasMaskImage) {
    hints.push({
      level: 'info',
      text: '当前属于重任务（8K / 放大 / 分层 / SVG / 蒙版），同步生成约需 30–140 秒，请勿重复提交。',
    })
  }

  return hints
}
