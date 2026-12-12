import { create } from 'zustand'
import {
  DEFAULT_PERSISTED_DISPLAY_PREFERENCES,
  buildDisplayPreferencesSnapshot,
  clampZoomFactor,
  normalizeContentFontSize,
  stepZoomFactor,
  type ContentFontSize,
  type DisplayPreferencesPatch,
  type DisplayPreferencesSnapshot,
  type ZoomMode,
  type ZoomStepDirection,
} from '../../../shared/displayPreferences'

const LOCAL_STORAGE_KEY = 'catimation:display-prefs:v1'

interface DisplayApiBridge {
  getPreferences?: () => Promise<DisplayPreferencesSnapshot>
  setPreferences?: (patch: DisplayPreferencesPatch) => Promise<DisplayPreferencesSnapshot>
  stepZoom?: (direction: ZoomStepDirection) => Promise<DisplayPreferencesSnapshot>
  onChanged?: (handler: (snapshot: DisplayPreferencesSnapshot) => void) => () => void
}

function getDisplayBridge(): DisplayApiBridge | undefined {
  return (window as unknown as { electronAPI?: { display?: DisplayApiBridge } }).electronAPI?.display
}

function loadLocalFallbackSnapshot(): DisplayPreferencesSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DisplayPreferencesSnapshot>
      return buildDisplayPreferencesSnapshot({
        zoomFactor: clampZoomFactor(parsed.zoomFactor),
        zoomMode: parsed.zoomMode === 'manual' ? 'manual' : 'auto',
        fontSize: normalizeContentFontSize(parsed.fontSize),
        marqueeCollapsed: Boolean(parsed.marqueeCollapsed),
      })
    }
  } catch {
    /* ignore */
  }
  return buildDisplayPreferencesSnapshot(DEFAULT_PERSISTED_DISPLAY_PREFERENCES)
}

function saveLocalFallbackSnapshot(snapshot: DisplayPreferencesSnapshot): void {
  try {
    localStorage.setItem(
      LOCAL_STORAGE_KEY,
      JSON.stringify({
        zoomFactor: snapshot.zoomFactor,
        zoomMode: snapshot.zoomMode,
        fontSize: snapshot.fontSize,
        marqueeCollapsed: snapshot.marqueeCollapsed,
      }),
    )
  } catch {
    /* ignore */
  }
}

export function applyDisplayPrefsToDocument(snapshot: DisplayPreferencesSnapshot): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.fontSize = normalizeContentFontSize(snapshot.fontSize)
  root.dataset.marqueeCollapsed = snapshot.marqueeCollapsed ? 'true' : 'false'
}

interface DisplayPrefsState {
  snapshot: DisplayPreferencesSnapshot
  hydrated: boolean
  applySnapshot: (snapshot: DisplayPreferencesSnapshot) => void
  hydrate: () => Promise<void>
  setZoomFactor: (zoomFactor: number) => Promise<void>
  setZoomMode: (zoomMode: ZoomMode) => Promise<void>
  stepZoom: (direction: ZoomStepDirection) => Promise<void>
  setFontSize: (fontSize: ContentFontSize) => Promise<void>
  setMarqueeCollapsed: (collapsed: boolean) => Promise<void>
}

let unsubscribeChanged: (() => void) | null = null
let marqueeCollapseBound = false

const initialSnapshot = loadLocalFallbackSnapshot()
applyDisplayPrefsToDocument(initialSnapshot)

export const useDisplayPrefsStore = create<DisplayPrefsState>((set, get) => ({
  snapshot: initialSnapshot,
  hydrated: false,

  applySnapshot: (snapshot) => {
    applyDisplayPrefsToDocument(snapshot)
    saveLocalFallbackSnapshot(snapshot)
    set({ snapshot, hydrated: true })
  },

  hydrate: async () => {
    const bridge = getDisplayBridge()

    if (!marqueeCollapseBound && typeof document !== 'undefined') {
      marqueeCollapseBound = true
      document.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest?.('#marqueeCollapseBtn')) {
          void get().setMarqueeCollapsed(true)
        }
      })
    }

    if (bridge?.onChanged && !unsubscribeChanged) {
      unsubscribeChanged = bridge.onChanged((next) => {
        get().applySnapshot(next)
      })
    }

    if (bridge?.getPreferences) {
      try {
        const snap = await bridge.getPreferences()
        if (snap && typeof snap.effectiveZoomFactor === 'number') {
          get().applySnapshot(snap)
          return
        }
      } catch (err) {
        console.warn('[DisplayPrefs] Failed to load display preferences from main:', err)
      }
    }

    const fallback = loadLocalFallbackSnapshot()
    get().applySnapshot(fallback)
  },

  setZoomFactor: async (rawFactor) => {
    const factor = clampZoomFactor(rawFactor)
    const bridge = getDisplayBridge()
    const current = get().snapshot
    const optimistic: DisplayPreferencesSnapshot = {
      ...current,
      zoomFactor: factor,
      zoomMode: 'manual',
      effectiveZoomFactor: factor,
    }
    get().applySnapshot(optimistic)

    if (bridge?.setPreferences) {
      try {
        const updated = await bridge.setPreferences({ zoomFactor: factor, zoomMode: 'manual' })
        if (updated) get().applySnapshot(updated)
      } catch (err) {
        console.warn('[DisplayPrefs] setZoomFactor failed:', err)
      }
    }
  },

  setZoomMode: async (zoomMode) => {
    const bridge = getDisplayBridge()
    const current = get().snapshot
    const optimistic: DisplayPreferencesSnapshot = {
      ...current,
      zoomMode,
      effectiveZoomFactor: zoomMode === 'auto' ? current.recommendedZoomFactor : current.zoomFactor,
    }
    get().applySnapshot(optimistic)

    if (bridge?.setPreferences) {
      try {
        const updated = await bridge.setPreferences({ zoomMode })
        if (updated) get().applySnapshot(updated)
      } catch (err) {
        console.warn('[DisplayPrefs] setZoomMode failed:', err)
      }
    }
  },

  stepZoom: async (direction) => {
    const bridge = getDisplayBridge()
    const current = get().snapshot
    const nextZoom = stepZoomFactor(current.effectiveZoomFactor, direction)
    const optimistic: DisplayPreferencesSnapshot = {
      ...current,
      zoomFactor: nextZoom,
      zoomMode: 'manual',
      effectiveZoomFactor: nextZoom,
    }
    get().applySnapshot(optimistic)

    if (bridge?.stepZoom) {
      try {
        const updated = await bridge.stepZoom(direction)
        if (updated) get().applySnapshot(updated)
      } catch (err) {
        console.warn('[DisplayPrefs] stepZoom failed:', err)
      }
    }
  },

  setFontSize: async (rawSize) => {
    const fontSize = normalizeContentFontSize(rawSize)
    const bridge = getDisplayBridge()
    const current = get().snapshot
    get().applySnapshot({ ...current, fontSize })

    if (bridge?.setPreferences) {
      try {
        const updated = await bridge.setPreferences({ fontSize })
        if (updated) get().applySnapshot(updated)
      } catch (err) {
        console.warn('[DisplayPrefs] setFontSize failed:', err)
      }
    }
  },

  setMarqueeCollapsed: async (marqueeCollapsed) => {
    const bridge = getDisplayBridge()
    const current = get().snapshot
    get().applySnapshot({ ...current, marqueeCollapsed })

    if (bridge?.setPreferences) {
      try {
        const updated = await bridge.setPreferences({ marqueeCollapsed })
        if (updated) get().applySnapshot(updated)
      } catch (err) {
        console.warn('[DisplayPrefs] setMarqueeCollapsed failed:', err)
      }
    }
  },
}))

/** 仅单测用：清理订阅和状态 */
export function resetDisplayPrefsStoreForTests(): void {
  if (unsubscribeChanged) {
    unsubscribeChanged()
    unsubscribeChanged = null
  }
  marqueeCollapseBound = false
  const fresh = buildDisplayPreferencesSnapshot(DEFAULT_PERSISTED_DISPLAY_PREFERENCES)
  applyDisplayPrefsToDocument(fresh)
  useDisplayPrefsStore.setState({ snapshot: fresh, hydrated: false })
}
