// @vitest-environment jsdom
import type { WebContents } from 'electron'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { visualCheck, visualMasks } from '../visualCheck'

afterEach(() => {
  history.replaceState(null, '', '/')
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

it('keeps surrounding controls on sign-in and dialog pages, masking only field rectangles', () => {
  history.replaceState(null, '', '/passport/login')
  document.body.innerHTML = '<dialog open><form autocomplete="off"><button>短信登录</button>' +
    '<input type="password"><input autocomplete="one-time-code"></form></dialog>'
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(11, 12, 40, 22))
  expect(visualMasks()?.masks).toEqual(Array(2).fill({ x: 11, y: 12, width: 40, height: 22 }))
})

it('applies scaled masks before encoding the screenshot and discards changed frames', async () => {
  const png = await sharp({ create: { width: 200, height: 160, channels: 3, background: 'white' } }).png().toBuffer()
  const frame = { width: 100, height: 80, masks: [{ x: 40, y: 20, width: 20, height: 20 }] }
  const inspect = vi.fn().mockResolvedValue(frame)
  const wc = {
    executeJavaScriptInIsolatedWorld: inspect,
    capturePage: async () => ({ isEmpty: () => false, toPNG: () => png }),
  } as unknown as WebContents
  const encoded = await visualCheck(wc, () => true)
  const rgb = await sharp(Buffer.from(encoded!, 'base64')).raw().toBuffer()
  expect(rgb[(30 * 2 * 200 + 50 * 2) * 3]).toBeLessThan(5)
  expect(rgb[0]).toBeGreaterThan(250)
  inspect.mockResolvedValueOnce({ ...frame, masks: [] })
  expect(await visualCheck(wc, () => true)).toBeUndefined()
  expect(await visualCheck(wc, vi.fn().mockReturnValueOnce(true).mockReturnValue(false))).toBeUndefined()
})