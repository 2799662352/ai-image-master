import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DISPLAY_PREFERENCES_FILE,
  getDisplayPreferencesSnapshot,
  initDisplayPreferences,
  onDisplayPreferencesChange,
  resetDisplayPreferencesForTests,
  stepDisplayZoom,
  updateDisplayPreferences,
} from '../displayPreferences'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-display-prefs-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  resetDisplayPreferencesForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('main displayPreferences persistence', () => {
  it('defaults to auto mode when file is missing or corrupted', () => {
    const dir = makeTempDir()
    initDisplayPreferences(dir)
    const snap = getDisplayPreferencesSnapshot({ width: 1280, height: 680 })
    expect(snap.zoomMode).toBe('auto')
    expect(snap.effectiveZoomFactor).toBe(0.9)
    expect(snap.fontSize).toBe('normal')
    expect(snap.marqueeCollapsed).toBe(false)

    // Corrupted JSON recovers safely
    fs.writeFileSync(path.join(dir, DISPLAY_PREFERENCES_FILE), '{not-json', 'utf8')
    resetDisplayPreferencesForTests()
    initDisplayPreferences(dir)
    expect(getDisplayPreferencesSnapshot({ width: 1920, height: 1040 }).effectiveZoomFactor).toBe(1.0)
  })

  it('persists manual zoom, font size, and marquee collapse across restarts', async () => {
    const dir = makeTempDir()
    initDisplayPreferences(dir)

    const listener = vi.fn()
    const unsub = onDisplayPreferencesChange(listener)

    const updated = await updateDisplayPreferences(
      { zoomFactor: 1.1, fontSize: 'large', marqueeCollapsed: true },
      { width: 1280, height: 680 },
    )
    expect(updated.zoomMode).toBe('manual')
    expect(updated.effectiveZoomFactor).toBe(1.1)
    expect(updated.fontSize).toBe('large')
    expect(updated.marqueeCollapsed).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    // Identical write does not re-broadcast
    await updateDisplayPreferences(
      { zoomFactor: 1.1, fontSize: 'large', marqueeCollapsed: true },
      { width: 1280, height: 680 },
    )
    expect(listener).toHaveBeenCalledTimes(1)
    unsub()

    // Simulate cold restart from disk
    resetDisplayPreferencesForTests()
    initDisplayPreferences(dir)
    const reloaded = getDisplayPreferencesSnapshot({ width: 1280, height: 680 })
    expect(reloaded.zoomMode).toBe('manual')
    expect(reloaded.effectiveZoomFactor).toBe(1.1)
    expect(reloaded.fontSize).toBe('large')
    expect(reloaded.marqueeCollapsed).toBe(true)
  })

  it('steps zoom from current effective zoom and switches to manual mode', async () => {
    const dir = makeTempDir()
    initDisplayPreferences(dir)

    // Starting on a 1280x680 screen (auto = 0.9), stepping in moves to 1.0
    const steppedIn = await stepDisplayZoom('in', { width: 1280, height: 680 })
    expect(steppedIn.zoomMode).toBe('manual')
    expect(steppedIn.effectiveZoomFactor).toBe(1.0)

    const steppedOut = await stepDisplayZoom('out', { width: 1280, height: 680 })
    expect(steppedOut.effectiveZoomFactor).toBe(0.9)

    const reset = await stepDisplayZoom('reset', { width: 1280, height: 680 })
    expect(reset.effectiveZoomFactor).toBe(1.0)
  })
})
