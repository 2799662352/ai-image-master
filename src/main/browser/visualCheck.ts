import { setTimeout, clearTimeout } from 'node:timers'
import type { WebContents } from 'electron'
import type { PageBounds } from '../../shared/agentBrowser'

// Mask the field, not the page. Dialogs, sign-in tabs, labels and other
// controls remain available for visual verification regardless of URL.
export function visualMasks(fullPage = false) {
  if (!document.body || document.hidden || !innerWidth || !innerHeight || document.designMode === 'on') return
  const width = fullPage ? Math.max(innerWidth, document.documentElement.scrollWidth) : innerWidth
  const height = fullPage ? Math.max(innerHeight, document.documentElement.scrollHeight) : innerHeight
  const dx = fullPage ? scrollX : 0
  const dy = fullPage ? scrollY : 0
  const masks: PageBounds[] = []
  const nodes = document.querySelectorAll('input,textarea,select,iframe,object,embed,[contenteditable],[role=textbox],[role=searchbox],[data-private],[autocomplete]:not(form)')
  for (const el of nodes) {
    const b = el.getBoundingClientRect()
    if (!b.width || !b.height || b.right + dx <= 0 || b.bottom + dy <= 0 || b.left + dx >= width || b.top + dy >= height) continue
    if (masks.length >= 500) return
    masks.push({ x: b.x + dx, y: b.y + dy, width: b.width, height: b.height })
    // Fixed and sticky controls may be painted at a different document
    // offset when Chromium captures beyond the current viewport.
    if (fullPage) {
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (!['fixed', 'sticky'].includes(getComputedStyle(node).position)) continue
        if (b.right > 0 && b.left < width) masks.push({ x: b.x, y: 0, width: b.width, height })
        break
      }
    }
  }
  return { width, height, dx, dy, masks, dpr: window.devicePixelRatio }
}

async function documentPng(wc: WebContents, frame: NonNullable<ReturnType<typeof visualMasks>>) {
  const { width, height, dpr } = frame
  const client = wc.debugger
  if (client.isAttached() || width > 32768 || height > 65536) return
  const scale = Math.min(1, 1600 / width, 8192 / height) / dpr
  let timeout: ReturnType<typeof setTimeout> | undefined
  client.attach('1.3')
  try {
    const result = await Promise.race([
      client.sendCommand('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale },
      }),
      new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 7000) }),
    ])
    if (result?.data) return Buffer.from(result.data, 'base64')
  } finally {
    clearTimeout(timeout)
    if (!wc.isDestroyed() && client.isAttached()) client.detach()
  }
}

export async function visualCheck(wc: WebContents, active: () => boolean, fullPage = false, retryShift = true): Promise<string | undefined> {
  const inspect = (): Promise<ReturnType<typeof visualMasks>> => wc.executeJavaScriptInIsolatedWorld(1043, [
    { code: '(' + visualMasks.toString() + ')(' + (fullPage === true) + ')' },
  ])
  const before = await inspect()
  if (!before || !active()) return
  const png = fullPage ? await documentPng(wc, before) :
    await wc.capturePage().then(shot => shot.isEmpty() ? undefined : shot.toPNG())
  if (!active() || !png) return
  const after = await inspect()
  if (!active()) return
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    // A player can move its controls during startup. Discard those pixels.
    // Retry only the passive viewport capture, once, on the very same grant.
    if (retryShift && !fullPage && after) return visualCheck(wc, active, false, false)
    return
  }
  const { default: sharp } = await import('sharp')
  const bitmap = sharp(png)
  const { width, height } = await bitmap.metadata()
  if (!width || !height || width * height > 16000000 || !active()) return
  if (fullPage && Math.abs(width * before.height - height * before.width) > before.width + before.height) return
  const sx = width / before.width, sy = height / before.height
  const masks = before.masks.map(b => {
    const left = Math.max(0, Math.floor((b.x - 6) * sx))
    const top = Math.max(0, Math.floor((b.y - 6) * sy))
    return {
      left, top, input: { create: {
        width: Math.min(width, Math.ceil((b.x + b.width + 6) * sx)) - left,
        height: Math.min(height, Math.ceil((b.y + b.height + 6) * sy)) - top,
        channels: 3 as const, background: 'black',
      } },
    }
  })
  // Avoid allocating a large stack of overlapping, full-height masks.
  if (masks.reduce((n, m) => n + m.input.create.width * m.input.create.height, 0) > 32_000_000) return
  // sharp resizes before compositing, so apply masks at source resolution first.
  const masked = masks.length ? sharp(await bitmap.composite(masks).png().toBuffer()) : bitmap
  for (const h of fullPage ? [8192, 5120, 3072] : [960]) {
    if (!active()) return
    const jpeg = await masked.clone().resize(1280, h, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer()
    if (active() && jpeg.length <= 1024 * 1024) return jpeg.toString('base64')
  }
}
