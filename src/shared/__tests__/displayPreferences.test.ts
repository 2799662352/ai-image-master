import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PERSISTED_DISPLAY_PREFERENCES,
  MAX_ZOOM_FACTOR,
  MIN_ZOOM_FACTOR,
  buildDisplayPreferencesSnapshot,
  clampZoomFactor,
  computeInitialWindowBounds,
  computeRecommendedZoomFactor,
  formatZoomPercent,
  stepZoomFactor,
} from '../displayPreferences'

describe('displayPreferences shared logic', () => {
  it('clamps and rounds zoom factors safely', () => {
    expect(clampZoomFactor(1)).toBe(1)
    expect(clampZoomFactor(0.9)).toBe(0.9)
    expect(clampZoomFactor(0.2)).toBe(MIN_ZOOM_FACTOR)
    expect(clampZoomFactor(3.5)).toBe(MAX_ZOOM_FACTOR)
    expect(clampZoomFactor(Number.NaN)).toBe(1)
    expect(clampZoomFactor(-1)).toBe(1)
    expect(clampZoomFactor(0.899999)).toBe(0.9)
    expect(formatZoomPercent(1.25)).toBe('125%')
  })

  it('steps zoom factor cleanly across standard stops and handles reset', () => {
    expect(stepZoomFactor(1.0, 'in')).toBe(1.1)
    expect(stepZoomFactor(1.1, 'in')).toBe(1.25)
    expect(stepZoomFactor(1.5, 'in')).toBe(1.5)
    expect(stepZoomFactor(1.0, 'out')).toBe(0.9)
    expect(stepZoomFactor(0.8, 'out')).toBe(0.75)
    expect(stepZoomFactor(0.75, 'out')).toBe(0.75)
    expect(stepZoomFactor(0.9001, 'in')).toBe(1.0)
    expect(stepZoomFactor(1.25, 'reset')).toBe(1.0)
  })

  it('computes recommended zoom based on logical screen workArea', () => {
    // 1920x1080 @ 100% DPI & 125% DPI & 1440x900 stay at 100%
    expect(computeRecommendedZoomFactor({ width: 1920, height: 1040 })).toBe(1.0)
    expect(computeRecommendedZoomFactor({ width: 1536, height: 824 })).toBe(1.0)
    expect(computeRecommendedZoomFactor({ width: 1440, height: 860 })).toBe(1.0)
    // 1366x768 @ 100% DPI or 1080p @ 150% DPI (~1280x680) recommend 90%
    expect(computeRecommendedZoomFactor({ width: 1366, height: 728 })).toBe(0.9)
    expect(computeRecommendedZoomFactor({ width: 1280, height: 680 })).toBe(0.9)
    // 1366x768 @ 125% DPI (~1093x582) recommends 80%
    expect(computeRecommendedZoomFactor({ width: 1093, height: 582 })).toBe(0.8)
    // invalid / missing workArea falls back to 100%
    expect(computeRecommendedZoomFactor(null)).toBe(1.0)
    expect(computeRecommendedZoomFactor({ width: 0, height: 0 })).toBe(1.0)
  })

  it('clamps initial BrowserWindow size to fit compact screens without overflowing', () => {
    expect(computeInitialWindowBounds({ width: 1920, height: 1040 })).toEqual({
      width: 1400,
      height: 900,
      minWidth: 1000,
      minHeight: 700,
    })
    expect(computeInitialWindowBounds({ width: 1366, height: 728 })).toEqual({
      width: 1366,
      height: 728,
      minWidth: 1000,
      minHeight: 700,
    })
    expect(computeInitialWindowBounds({ width: 1093, height: 600 })).toEqual({
      width: 1093,
      height: 600,
      minWidth: 1000,
      minHeight: 576,
    })
  })

  it('resolves effectiveZoomFactor from auto recommendation or manual override', () => {
    const autoSnap = buildDisplayPreferencesSnapshot(DEFAULT_PERSISTED_DISPLAY_PREFERENCES, {
      width: 1280,
      height: 680,
    })
    expect(autoSnap.zoomMode).toBe('auto')
    expect(autoSnap.recommendedZoomFactor).toBe(0.9)
    expect(autoSnap.effectiveZoomFactor).toBe(0.9)

    const manualSnap = buildDisplayPreferencesSnapshot(
      { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES, zoomMode: 'manual', zoomFactor: 1.1 },
      { width: 1280, height: 680 },
    )
    expect(manualSnap.effectiveZoomFactor).toBe(1.1)
    expect(manualSnap.recommendedZoomFactor).toBe(0.9)
  })
})
