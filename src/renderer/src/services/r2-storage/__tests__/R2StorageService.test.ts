import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createR2StorageService } from '../R2StorageService'

describe('R2StorageService — uploadFromUrl & isR2Url', () => {
  const originalElectronAPI = (window as any).electronAPI
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
    delete (window as any).electronAPI
  })

  afterEach(() => {
    if (originalElectronAPI === undefined) {
      delete (window as any).electronAPI
    } else {
      ;(window as any).electronAPI = originalElectronAPI
    }
    globalThis.fetch = originalFetch
  })

  it('recognizes https://assets.catimation.com without requiring legacy workerUrl', () => {
    const svc = createR2StorageService()
    expect(svc.isR2Url('https://assets.catimation.com/image-history/2026/12/05/a.png')).toBe(true)
    expect(svc.isR2Url('https://ASSETS.CATIMATION.COM/image-history/a.png')).toBe(true)
    expect(svc.isR2Url('http://assets.catimation.com/image-history/a.png')).toBe(false)
    expect(svc.isR2Url('https://assets.catimation.com.evil.com/a.png')).toBe(false)
    expect(svc.isR2Url('https://example.com/a.png')).toBe(false)
  })

  it('routes uploadFromUrl through electronAPI.cos.uploadImageFromUrl in Electron instead of legacy worker', async () => {
    const uploadImageFromUrl = vi.fn(async () => ({
      success: true,
      url: 'https://assets.catimation.com/image-history/2026/12/05/cached.png',
      key: 'image-history/2026/12/05/cached.png',
    }))
    ;(window as any).electronAPI = { cos: { uploadImageFromUrl } }
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    const svc = createR2StorageService()
    const res = await svc.uploadFromUrl('https://temp-upstream.example.com/out.png', { prompt: 'cat' })

    expect(res).toEqual({
      success: true,
      url: 'https://assets.catimation.com/image-history/2026/12/05/cached.png',
      key: 'image-history/2026/12/05/cached.png',
    })
    expect(uploadImageFromUrl).toHaveBeenCalledTimes(1)
    expect(uploadImageFromUrl).toHaveBeenCalledWith(
      'https://temp-upstream.example.com/out.png',
      undefined,
      expect.objectContaining({ prompt: 'cat', source: 'ai-image-master' }),
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('short-circuits uploadFromUrl when URL is already on https://assets.catimation.com', async () => {
    const uploadImageFromUrl = vi.fn()
    ;(window as any).electronAPI = { cos: { uploadImageFromUrl } }

    const svc = createR2StorageService()
    const existing = 'https://assets.catimation.com/image-history/2026/12/05/already.png'
    const res = await svc.uploadFromUrl(existing)

    expect(res).toEqual({ success: true, url: existing })
    expect(uploadImageFromUrl).not.toHaveBeenCalled()
  })

  it('surfaces error cleanly when electronAPI.cos.uploadImageFromUrl fails', async () => {
    const uploadImageFromUrl = vi.fn(async () => ({ success: false, error: 'fetch 502' }))
    ;(window as any).electronAPI = { cos: { uploadImageFromUrl } }

    const svc = createR2StorageService()
    const res = await svc.uploadFromUrl('https://temp-upstream.example.com/bad.png')

    expect(res).toEqual({ success: false, error: 'fetch 502' })
  })
})
