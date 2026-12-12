import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DisplayScaleControl } from '../DisplayScaleControl'
import { DisplayPrefsSection } from '../../../pages-react/settings/DisplayPrefsSection'
import { resetDisplayPrefsStoreForTests } from '../../../stores/useDisplayPrefsStore'
import type {
  DisplayPreferencesPatch,
  DisplayPreferencesSnapshot,
  ZoomStepDirection,
} from '../../../../../shared/displayPreferences'
import {
  DEFAULT_PERSISTED_DISPLAY_PREFERENCES,
  buildDisplayPreferencesSnapshot,
  stepZoomFactor,
} from '../../../../../shared/displayPreferences'

function installMockDisplayBridge(workArea = { width: 1280, height: 680 }) {
  let state = { ...DEFAULT_PERSISTED_DISPLAY_PREFERENCES }
  const listeners = new Set<(s: DisplayPreferencesSnapshot) => void>()

  const snap = () => buildDisplayPreferencesSnapshot(state, workArea)

  const api = {
    getPreferences: vi.fn(async () => snap()),
    setPreferences: vi.fn(async (patch: DisplayPreferencesPatch) => {
      state = {
        ...state,
        ...(patch.zoomMode !== undefined ? { zoomMode: patch.zoomMode } : {}),
        ...(patch.zoomFactor !== undefined
          ? { zoomFactor: patch.zoomFactor, zoomMode: patch.zoomMode ?? 'manual' }
          : {}),
        ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
        ...(patch.marqueeCollapsed !== undefined ? { marqueeCollapsed: patch.marqueeCollapsed } : {}),
      }
      const next = snap()
      listeners.forEach((cb) => cb(next))
      return next
    }),
    stepZoom: vi.fn(async (direction: ZoomStepDirection) => {
      const nextZoom = stepZoomFactor(snap().effectiveZoomFactor, direction)
      state = { ...state, zoomFactor: nextZoom, zoomMode: 'manual' }
      const next = snap()
      listeners.forEach((cb) => cb(next))
      return next
    }),
    onChanged: vi.fn((cb: (s: DisplayPreferencesSnapshot) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }),
  }

  ;(window as unknown as { electronAPI?: unknown }).electronAPI = { display: api }
  return { api, emitExternal: (next: DisplayPreferencesSnapshot) => listeners.forEach((cb) => cb(next)) }
}

afterEach(() => {
  cleanup()
  resetDisplayPrefsStoreForTests()
  localStorage.clear()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('DisplayScaleControl & DisplayPrefsSection', () => {
  it('hydrates from main, shows topbar Aa percentage, and syncs zoom / fontSize / marquee with Settings', async () => {
    const { api } = installMockDisplayBridge({ width: 1280, height: 680 })

    render(
      <div>
        <DisplayScaleControl />
        <DisplayPrefsSection />
      </div>,
    )

    // Recommended zoom on 1280x680 is 90%
    await waitFor(() => {
      expect(document.getElementById('displayScaleBtn')?.textContent).toContain('90%')
    })

    // Open topbar popover
    fireEvent.click(document.getElementById('displayScaleBtn')!)
    expect(document.getElementById('displayScalePopover')).not.toBeNull()

    // Select 110% inside popover
    const popover = document.getElementById('displayScalePopover')!
    const btn110 = Array.from(popover.querySelectorAll('button')).find((b) => b.textContent === '110%')!
    fireEvent.click(btn110)

    await waitFor(() => {
      expect(api.setPreferences).toHaveBeenCalledWith({ zoomFactor: 1.1, zoomMode: 'manual' })
      expect(document.getElementById('displayScaleBtn')?.textContent).toContain('110%')
    })

    // Switch font size to "大" from popover → document dataset updates immediately
    const largeBtn = Array.from(popover.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('大') && b.textContent?.includes('16px'),
    )!
    fireEvent.click(largeBtn)

    await waitFor(() => {
      expect(document.documentElement.dataset.fontSize).toBe('large')
    })

    // Toggle marquee collapse from Settings section → updates document dataset & popover button
    const settingsRoot = screen.getByTestId('settings-display-prefs')
    const marqueeSwitch = settingsRoot.querySelector<HTMLElement>('button[role="switch"]')!
    fireEvent.click(marqueeSwitch)

    await waitFor(() => {
      expect(document.documentElement.dataset.marqueeCollapsed).toBe('true')
    })

    // Press Escape closes popover cleanly
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.getElementById('displayScalePopover')).toBeNull()
  })
})
