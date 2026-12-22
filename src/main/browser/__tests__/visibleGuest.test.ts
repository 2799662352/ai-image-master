// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { ensureVisibleGuest, sameBounds } from '../visibleGuest'

function fixture() {
  return {
    current: vi.fn(() => true),
    attached: vi.fn(() => true),
    measure: vi.fn(async () => true),
    mount: vi.fn(),
    refresh: vi.fn(),
  }
}

describe('foreground guest synchronization', () => {
  it('leaves matching surfaces alone and remounts a displaced view before its first measurement', async () => {
    const view = fixture()
    await ensureVisibleGuest(view)
    expect(view.mount).not.toHaveBeenCalled()
    expect(view.refresh).not.toHaveBeenCalled()
    view.attached.mockReturnValueOnce(false)
    await ensureVisibleGuest(view)
    expect(view.mount).toHaveBeenCalledOnce()
    expect(view.refresh).not.toHaveBeenCalled()
    const b = { x: 10, y: 5, width: 300, height: 200 }
    expect(sameBounds(b, { ...b })).toBe(true)
    for (const key of Object.keys(b)) expect(sameBounds(b, { ...b, [key]: 100 })).toBe(false)
  })

  it('waits for a normal layout tick, then repairs persistent renderer-hidden state only once', async () => {
    const view = fixture()
    view.measure.mockResolvedValueOnce(false)
    await ensureVisibleGuest(view)
    expect(view.refresh).not.toHaveBeenCalled()
    view.measure.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    await ensureVisibleGuest(view)
    expect(view.refresh).toHaveBeenCalledOnce()
    expect(view.measure).toHaveBeenCalledTimes(5)
  })

  it('does not unhide or use a guest after takeover, a switch, blur or navigation', async () => {
    const view = fixture()
    view.measure.mockImplementationOnce(async () => {
      view.current.mockReturnValue(false)
      return false
    })
    await expect(ensureVisibleGuest(view)).rejects.toThrow('取消')
    await expect(ensureVisibleGuest(view)).rejects.toThrow('取消')
    expect(view.mount).not.toHaveBeenCalled()
    expect(view.refresh).not.toHaveBeenCalled()
    expect(view.measure).toHaveBeenCalledOnce()
  })

  it('stops when Chromium never confirms a valid viewport', async () => {
    const view = fixture()
    view.measure.mockResolvedValue(false)
    await expect(ensureVisibleGuest(view)).rejects.toThrow('未执行操作')
    expect(view.refresh).toHaveBeenCalledOnce()
    expect(view.measure).toHaveBeenCalledTimes(5)
  })
})
