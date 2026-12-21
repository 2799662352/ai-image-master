import type { HitArea } from '../../../../shared/agentBrowser'
import type { AgentAttachmentInput } from '../../../../types/agent'

export type Point = { x: number; y: number }
export type Selection = { id: string; a: Point; b: Point; comment: string; target?: HitArea; includeElement?: boolean }
export type Scope = 'regions' | 'viewport'

export function rectOf({ a, b }: Selection) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

// Only include whole source pixels inside each selection. Never sample the
// bounding rectangle of a group, even for adjacent or overlapping selections.
export function cropPixels(box: Selection, width: number, height: number) {
  const { a, b } = box
  const x = Math.max(0, Math.ceil(Math.min(a.x, b.x) * width))
  const y = Math.max(0, Math.ceil(Math.min(a.y, b.y) * height))
  const w = Math.min(width, Math.floor(Math.max(a.x, b.x) * width)) - x
  const h = Math.min(height, Math.floor(Math.max(a.y, b.y) * height)) - y
  if (!(w > 0 && h > 0)) throw new Error('选区太小，请重新框选。')
  return { x, y, w, h }
}

export function composeSelection(image: HTMLImageElement, boxes: Selection[], scope: Scope): string {
  if (!boxes.length || boxes.length > 9) throw new Error('请框选 1 到 9 个区域。')
  const sw = image.naturalWidth
  const sh = image.naturalHeight
  const crops = boxes.map(box => cropPixels(box, sw, sh))
  const all = scope === 'viewport'
  const scale = all ? Math.min(1, 2400 / sw, 3600 / sh) : Math.min(1,
    1800 / Math.max(...crops.map(c => c.w)), 3200 / crops.reduce((s, c) => s + c.h, 0))
  const dim = (v: number) => Math.max(1, Math.floor(v * scale))
  const canvas = document.createElement('canvas')
  const badge = 24
  const gap = 12
  const left = badge + 2 * gap
  canvas.width = all ? dim(sw) : left + gap + Math.max(...crops.map(c => dim(c.w)))
  canvas.height = all ? dim(sh) : gap + crops.reduce((s, c) => s + Math.max(dim(c.h), badge) + gap, 0)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法生成标注预览。')
  if (all) ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  else {
    ctx.fillStyle = 'rgb(244, 244, 245)'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    // Avoid browser-dependent interpolation across the boundaries of a crop.
    ctx.imageSmoothingEnabled = false
  }
  ctx.font = 'bold 16px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 3
  let row = gap
  crops.forEach(({ x, y, w, h }, i) => {
    const bx = all ? Math.floor(x * scale) : gap
    const by = all ? Math.floor(y * scale) : row
    ctx.strokeStyle = ctx.fillStyle = 'rgb(3, 105, 161)'
    if (all) ctx.strokeRect(bx, by, dim(w), dim(h))
    else ctx.drawImage(image, x, y, w, h, left, row, dim(w), dim(h))
    ctx.fillRect(bx, by, badge, badge)
    ctx.fillStyle = 'white'
    ctx.fillText(String(i + 1), bx + badge / 2, by + badge / 2)
    row += Math.max(dim(h), badge) + gap
  })
  const png = canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,')) throw new Error('无法编码截图，请缩小选区。')
  return png
}

/** Decode the exact bytes shown in the confirmation thumbnail. */
export function previewAttachment(id: string, png: string): AgentAttachmentInput {
  if (!png.startsWith('data:image/png;base64,')) throw new Error('请重新生成标注。')
  const raw = atob(png.slice('data:image/png;base64,'.length))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return { name: '网页标注-' + id.slice(0, 8) + '.png', mime: 'image/png', size: bytes.byteLength, buffer: bytes.buffer }
}
