import type { WebContents } from 'electron'
import type { PageBounds } from '../../shared/agentBrowser'

// Mask the field, not the page. Dialogs, sign-in tabs, labels and other
// controls remain available for visual verification regardless of URL.
export function visualMasks() {
  if (!document.body || document.hidden || !innerWidth || !innerHeight || document.designMode === 'on') return
  const masks: PageBounds[] = []
  const nodes = document.querySelectorAll('input,textarea,select,iframe,object,embed,[contenteditable],[role=textbox],[role=searchbox],[data-private],[autocomplete]:not(form)')
  for (const el of nodes) {
    const b = el.getBoundingClientRect()
    if (!b.width || !b.height || b.right <= 0 || b.bottom <= 0 || b.left >= innerWidth || b.top >= innerHeight) continue
    if (masks.length >= 500) return
    masks.push({ x: b.x, y: b.y, width: b.width, height: b.height })
  }
  return { width: innerWidth, height: innerHeight, masks }
}

export async function visualCheck(wc: WebContents, active: () => boolean): Promise<string | undefined> {
  const inspect = (): Promise<ReturnType<typeof visualMasks>> => wc.executeJavaScriptInIsolatedWorld(1043, [
    { code: '(' + visualMasks.toString() + ')()' },
  ])
  const before = await inspect()
  if (!before || !active()) return
  const shot = await wc.capturePage()
  if (!active() || shot.isEmpty() || JSON.stringify(before) !== JSON.stringify(await inspect()) || !active()) return
  const { default: sharp } = await import('sharp')
  const bitmap = sharp(shot.toPNG())
  const { width, height } = await bitmap.metadata()
  if (!width || !height || width * height > 16000000 || !active()) return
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
  // sharp resizes before compositing, so apply masks at source resolution first.
  const masked = masks.length ? sharp(await bitmap.composite(masks).png().toBuffer()) : bitmap
  const jpeg = await masked.resize(1280, 960, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer()
  if (active() && jpeg.length <= 1024 * 1024) return jpeg.toString('base64')
}
