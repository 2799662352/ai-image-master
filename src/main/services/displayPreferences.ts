/**
 * 主进程侧「显示与界面偏好」（缩放比例 / 正文字号 / 顶部横幅折叠）持久化模块。
 *
 * 参照 `assetStorageRegion.ts`：
 * - 在 `userData/display-preferences.json` 原子落盘，不含任何密钥；
 * - 损坏或缺失时安全回落默认值（首次按屏幕工作区自动推荐，手动调整后锁死用户偏好）；
 * - 不直接 import `electron`，便于单元测试直接覆盖所有边界。
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_PERSISTED_DISPLAY_PREFERENCES,
  buildDisplayPreferencesSnapshot,
  clampZoomFactor,
  isValidContentFontSize,
  isValidZoomMode,
  normalizeContentFontSize,
  stepZoomFactor,
  type DisplayPreferencesPatch,
  type DisplayPreferencesSnapshot,
  type PersistedDisplayPreferences,
  type ScreenWorkArea,
  type ZoomStepDirection,
} from '../../shared/displayPreferences'
import { writeFileAtomic } from '../utils/writeFileAtomic'

export const DISPLAY_PREFERENCES_FILE = 'display-preferences.json'

let currentPrefs: PersistedDisplayPreferences = { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES }
let stateFile: string | null = null
let persistChain: Promise<void> = Promise.resolve()
const listeners = new Set<(snapshot: DisplayPreferencesSnapshot) => void>()

function parseStoredPreferences(raw: unknown): PersistedDisplayPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES }
  }
  const obj = raw as Record<string, unknown>
  const zoomMode = isValidZoomMode(obj.zoomMode) ? obj.zoomMode : 'auto'
  const zoomFactor = clampZoomFactor(obj.zoomFactor)
  const fontSize = normalizeContentFontSize(obj.fontSize)
  const marqueeCollapsed = typeof obj.marqueeCollapsed === 'boolean' ? obj.marqueeCollapsed : false
  return { zoomFactor, zoomMode, fontSize, marqueeCollapsed }
}

export function initDisplayPreferences(userDataDir: string): void {
  stateFile = path.join(userDataDir, DISPLAY_PREFERENCES_FILE)
  try {
    currentPrefs = parseStoredPreferences(JSON.parse(fs.readFileSync(stateFile, 'utf8')))
  } catch {
    currentPrefs = { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES }
  }
}

export function getDisplayPreferencesSnapshot(
  workArea?: ScreenWorkArea | null,
): DisplayPreferencesSnapshot {
  return buildDisplayPreferencesSnapshot(currentPrefs, workArea)
}

export function onDisplayPreferencesChange(
  listener: (snapshot: DisplayPreferencesSnapshot) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

async function persistCurrentPreferences(): Promise<void> {
  if (!stateFile) return
  const target = stateFile
  const payload = Buffer.from(`${JSON.stringify(currentPrefs, null, 2)}\n`, 'utf8')
  persistChain = persistChain
    .catch(() => {})
    .then(() => writeFileAtomic(target, payload))
  await persistChain
}

function notifyListeners(snapshot: DisplayPreferencesSnapshot): void {
  for (const listener of listeners) {
    try {
      listener(snapshot)
    } catch (err) {
      console.warn('[displayPreferences] listener error:', err)
    }
  }
}

export async function updateDisplayPreferences(
  patch: DisplayPreferencesPatch,
  workArea?: ScreenWorkArea | null,
): Promise<DisplayPreferencesSnapshot> {
  const next: PersistedDisplayPreferences = { ...currentPrefs }

  if (patch && typeof patch === 'object') {
    if (patch.zoomMode !== undefined && isValidZoomMode(patch.zoomMode)) {
      next.zoomMode = patch.zoomMode
    }
    if (patch.zoomFactor !== undefined) {
      next.zoomFactor = clampZoomFactor(patch.zoomFactor)
      // 显式指定了缩放值且未显式切回 auto 时，切换为 manual 锁定用户偏好
      if (patch.zoomMode === undefined) {
        next.zoomMode = 'manual'
      }
    }
    if (patch.fontSize !== undefined && isValidContentFontSize(patch.fontSize)) {
      next.fontSize = patch.fontSize
    }
    if (typeof patch.marqueeCollapsed === 'boolean') {
      next.marqueeCollapsed = patch.marqueeCollapsed
    }
  }

  const prevSnap = buildDisplayPreferencesSnapshot(currentPrefs, workArea)
  currentPrefs = next
  const nextSnap = buildDisplayPreferencesSnapshot(currentPrefs, workArea)

  const changed =
    prevSnap.zoomFactor !== nextSnap.zoomFactor ||
    prevSnap.zoomMode !== nextSnap.zoomMode ||
    prevSnap.effectiveZoomFactor !== nextSnap.effectiveZoomFactor ||
    prevSnap.fontSize !== nextSnap.fontSize ||
    prevSnap.marqueeCollapsed !== nextSnap.marqueeCollapsed

  await persistCurrentPreferences()

  if (changed) {
    notifyListeners(nextSnap)
  }

  return nextSnap
}

export async function stepDisplayZoom(
  direction: ZoomStepDirection,
  workArea?: ScreenWorkArea | null,
): Promise<DisplayPreferencesSnapshot> {
  const currentSnap = buildDisplayPreferencesSnapshot(currentPrefs, workArea)
  const nextZoom = stepZoomFactor(currentSnap.effectiveZoomFactor, direction)
  return updateDisplayPreferences({ zoomFactor: nextZoom, zoomMode: 'manual' }, workArea)
}

/** 仅单测用：清空内存状态与落盘路径。 */
export function resetDisplayPreferencesForTests(): void {
  currentPrefs = { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES }
  stateFile = null
  persistChain = Promise.resolve()
  listeners.clear()
}
