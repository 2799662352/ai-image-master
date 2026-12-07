// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { AssetStorageRegionField } from '../AssetStorageRegionField'

describe('AssetStorageRegionField', () => {
  beforeEach(() => {
    delete (window as any).electronAPI
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as any).electronAPI
  })

  it('defaults to domestic COS CN and switches to overseas R2 via IPC', async () => {
    const getAssetStorageRegion = vi.fn(async () => ({ region: 'cos-cn' }))
    const setAssetStorageRegion = vi.fn(async (region: string) => ({
      ok: true as const,
      changed: true,
      region,
    }))
    ;(window as any).electronAPI = {
      cos: { getAssetStorageRegion, setAssetStorageRegion },
    }

    render(<AssetStorageRegionField />)

    const cnBtn = await screen.findByRole('radio', { name: /国内存储桶/ })
    const r2Btn = screen.getByRole('radio', { name: /国外存储桶/ })
    expect(cnBtn.getAttribute('aria-checked')).toBe('true')
    expect(r2Btn.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(/经腾讯云自动合规审核/)).toBeTruthy()

    fireEvent.click(r2Btn)

    await waitFor(() => {
      expect(setAssetStorageRegion).toHaveBeenCalledWith('r2-global')
      expect(r2Btn.getAttribute('aria-checked')).toBe('true')
    })
    expect(cnBtn.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(/assets\.catimation\.com/)).toBeTruthy()
  })

  it('hydrates persisted r2-global selection on mount', async () => {
    const getAssetStorageRegion = vi.fn(async () => ({ region: 'r2-global' }))
    ;(window as any).electronAPI = {
      cos: { getAssetStorageRegion },
    }

    render(<AssetStorageRegionField />)

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /国外存储桶/ }).getAttribute('aria-checked')).toBe('true')
    })
  })
})
