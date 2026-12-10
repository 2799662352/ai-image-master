import type { ModelParamValue } from '../../../../shared/imageModelParams'

export const NB3_MODEL_ID = 'gemini-nano-banana-3'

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
  }

  return { patch, notices }
}

/**
 * 面板下方实时展示的简明模式提示条（仅 Nano Banana 3 且命中特定状态时返回）。
 */
export function getNb3ModeHints(
  state: Nb3UiState & { refCount: number },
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
  } else if (task === 'SVG_LAYERING') {
    hints.push({
      level: 'info',
      text: '已启用分层 SVG（1K / 2K）：将输出可编辑分层 .svg 与光栅预览图，建议描述清晰的矢量几何造型与文字。',
    })
  } else if (multiLayer) {
    hints.push({
      level: 'info',
      text: '已启用多层拆解：将保留背景层与全部透明前景层，建议提示词中明确前景主体与独立背景。',
    })
  }

  if (state.hasMaskImage) {
    hints.push({
      level: state.refCount === 0 ? 'warning' : 'info',
      text:
        state.refCount === 0
          ? '已附加蒙版，请先在参考图区上传 1 张待编辑原图。'
          : '已启用蒙版局部编辑：涂抹/白色区域将按提示词重绘，其余区域严格保留（自动转为 NB3 黑白二值遮罩）。',
    })
  }

  if (state.resolution === '8K' || task === 'UPSCALE' || task === 'SVG_LAYERING' || multiLayer || state.hasMaskImage) {
    hints.push({
      level: 'info',
      text: '当前属于重任务（8K / 放大 / 分层 / SVG / 蒙版），同步生成约需 30–120 秒，请勿重复提交。',
    })
  }

  return hints
}
