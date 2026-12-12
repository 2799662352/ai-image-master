/**
 * 界面比例（Electron 原生缩放）、正文字号与顶部横幅折叠的共享契约。
 *
 * 零 Electron 依赖：主进程、preload、渲染进程与单元测试共用同一份边界校验与推荐算法。
 */

export const MIN_ZOOM_FACTOR = 0.75
export const MAX_ZOOM_FACTOR = 1.5
export const DEFAULT_ZOOM_FACTOR = 1.0

/** 快捷键 Ctrl/Cmd + / - 步进序列 */
export const ZOOM_STEP_LEVELS = [0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.4, 1.5] as const

/** 顶栏浮层与设置页里的快捷档位 */
export const ZOOM_QUICK_PRESETS = [0.8, 0.9, 1.0, 1.1, 1.25] as const

export const CONTENT_FONT_SIZES = ['small', 'normal', 'large'] as const
export type ContentFontSize = (typeof CONTENT_FONT_SIZES)[number]
export const DEFAULT_CONTENT_FONT_SIZE: ContentFontSize = 'normal'

export type ZoomMode = 'auto' | 'manual'
export type ZoomStepDirection = 'in' | 'out' | 'reset'

export interface ScreenWorkArea {
  width: number
  height: number
}

export interface PersistedDisplayPreferences {
  zoomFactor: number
  zoomMode: ZoomMode
  fontSize: ContentFontSize
  marqueeCollapsed: boolean
}

export interface DisplayPreferencesSnapshot extends PersistedDisplayPreferences {
  /** 实际应用到 Electron BrowserWindow.webContents 的缩放比例 */
  effectiveZoomFactor: number
  /** 基于当前屏幕逻辑工作区计算出的推荐比例 */
  recommendedZoomFactor: number
}

export interface DisplayPreferencesPatch {
  zoomFactor?: number
  zoomMode?: ZoomMode
  fontSize?: ContentFontSize
  marqueeCollapsed?: boolean
}

export const DEFAULT_PERSISTED_DISPLAY_PREFERENCES: PersistedDisplayPreferences = {
  zoomFactor: DEFAULT_ZOOM_FACTOR,
  zoomMode: 'auto',
  fontSize: DEFAULT_CONTENT_FONT_SIZE,
  marqueeCollapsed: false,
}

export function isValidContentFontSize(raw: unknown): raw is ContentFontSize {
  return raw === 'small' || raw === 'normal' || raw === 'large'
}

export function normalizeContentFontSize(raw: unknown): ContentFontSize {
  return isValidContentFontSize(raw) ? raw : DEFAULT_CONTENT_FONT_SIZE
}

export function isValidZoomMode(raw: unknown): raw is ZoomMode {
  return raw === 'auto' || raw === 'manual'
}

export function clampZoomFactor(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_ZOOM_FACTOR
  const clamped = Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, num))
  return Math.round(clamped * 100) / 100
}

export function formatZoomPercent(zoomFactor: number): string {
  return `${Math.round(clampZoomFactor(zoomFactor) * 100)}%`
}

/**
 * 在标准步进序列上前进/后退一步（容忍 0.005 浮点误差）。
 */
export function stepZoomFactor(current: number, direction: ZoomStepDirection): number {
  if (direction === 'reset') return DEFAULT_ZOOM_FACTOR
  const cur = clampZoomFactor(current)
  const eps = 0.005
  if (direction === 'in') {
    for (const step of ZOOM_STEP_LEVELS) {
      if (step > cur + eps) return step
    }
    return MAX_ZOOM_FACTOR
  }
  for (let i = ZOOM_STEP_LEVELS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEP_LEVELS[i] < cur - eps) return ZOOM_STEP_LEVELS[i]
  }
  return MIN_ZOOM_FACTOR
}

/**
 * 基于屏幕逻辑工作区尺寸（已折算系统 DPI 缩放）给出首次启动推荐比例：
 * - 常规 1440×900 / 1920×1080@100%-125% / 2K / 4K：保持 100%（不打扰大多数用户）
 * - 紧凑屏（1366×768@100% 或 1080p@150% 逻辑约 1280×680）：推荐 90%
 * - 极窄屏（1366×768@125% 逻辑约 1093×582 或 1080p@175%）：推荐 80%
 */
export function computeRecommendedZoomFactor(workArea?: ScreenWorkArea | null): number {
  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) {
    return DEFAULT_ZOOM_FACTOR
  }
  const { width, height } = workArea
  if (width <= 0 || height <= 0) return DEFAULT_ZOOM_FACTOR
  if (width < 1180 || height < 660) return 0.8
  if (width < 1360 || height < 760) return 0.9
  return DEFAULT_ZOOM_FACTOR
}

/**
 * 计算主窗口初始尺寸，防止在 1366×768 或高 DPI 笔记本上出现「窗体比屏幕还大」的裁切。
 */
export function computeInitialWindowBounds(workArea?: ScreenWorkArea | null): {
  width: number
  height: number
  minWidth: number
  minHeight: number
} {
  const defaultWidth = 1400
  const defaultHeight = 900
  const defaultMinWidth = 1000
  const defaultMinHeight = 700

  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) {
    return {
      width: defaultWidth,
      height: defaultHeight,
      minWidth: defaultMinWidth,
      minHeight: defaultMinHeight,
    }
  }

  const safeW = Math.max(800, Math.floor(workArea.width))
  const safeH = Math.max(560, Math.floor(workArea.height))

  const width = Math.min(defaultWidth, safeW)
  const height = Math.min(defaultHeight, safeH)
  const minWidth = Math.min(defaultMinWidth, Math.max(800, safeW - 24))
  const minHeight = Math.min(defaultMinHeight, Math.max(560, safeH - 24))

  return { width, height, minWidth, minHeight }
}

export function resolveEffectiveZoomFactor(
  prefs: PersistedDisplayPreferences,
  workArea?: ScreenWorkArea | null,
): number {
  if (prefs.zoomMode === 'auto') {
    return computeRecommendedZoomFactor(workArea)
  }
  return clampZoomFactor(prefs.zoomFactor)
}

export function buildDisplayPreferencesSnapshot(
  prefs: PersistedDisplayPreferences,
  workArea?: ScreenWorkArea | null,
): DisplayPreferencesSnapshot {
  const recommendedZoomFactor = computeRecommendedZoomFactor(workArea)
  const effectiveZoomFactor =
    prefs.zoomMode === 'auto' ? recommendedZoomFactor : clampZoomFactor(prefs.zoomFactor)
  return {
    zoomFactor: clampZoomFactor(prefs.zoomFactor),
    zoomMode: prefs.zoomMode,
    fontSize: normalizeContentFontSize(prefs.fontSize),
    marqueeCollapsed: Boolean(prefs.marqueeCollapsed),
    effectiveZoomFactor,
    recommendedZoomFactor,
  }
}
