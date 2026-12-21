import type { HitArea } from '../../../../shared/agentBrowser'
import type { CaptureInfo } from './drafts'
import type { Selection } from './selectionImage'
import { targetName, targetSelection } from './targets'

export type FrozenPage = { image: string; source: string; capture: CaptureInfo }
type Editor = {
  id: string
  owner: string
  tabId: string
  areas: HitArea[]
  boxes: Selection[]
  append: (items: Selection[]) => void
  visible: () => boolean
  revoke: () => void
}
type Opener = { tabId: string; owner: string; open: (shot: FrozenPage) => void }
let opener: Opener | undefined
let editor: Editor | undefined

// A frozen image is a separate, explicitly shared surface. After mount
// the native guest is hidden and its live grant is no longer usable.
export function bindOpener(value: Opener) {
  opener = value
  return () => { if (opener === value) opener = undefined }
}
export function bindEditor(value: Editor) {
  editor = value
  return () => { if (editor === value) editor = undefined }
}
export function stopAnnotation(owner?: string) {
  if (editor && (!owner || editor.owner === owner)) {
    const old = editor
    editor = undefined
    old.revoke()
  }
}
function activeEditor(owner: string, tabId: string) {
  return editor && editor.owner === owner && editor.tabId === tabId && editor.visible() ? editor : undefined
}

export function listSelection(owner: string, tabId: string) {
  const current = activeEditor(owner, tabId)
  if (!current) return
  const areas = current.areas.slice(0, 100)
  return {
    selectionId: current.id, mode: 'annotation', truncated: areas.length < current.areas.length,
    remaining: 9 - current.boxes.length,
    objects: areas.map((t, i) => ({
      ref: 'a' + (i + 1), selected: current.boxes.some(box => box.target === t),
      label: (t.element ? t.element.name || t.element.tag : targetName(t)).slice(0, 100),
      bounds: { x: t.x, y: t.y, width: t.width, height: t.height },
    })),
  }
}
export async function openSelection(owner: string, shot: FrozenPage) {
  const { tabId, sessionId } = shot.capture
  if (!sessionId || !opener || opener.owner !== owner || opener.tabId !== tabId || editor)
    throw new Error('当前页面无法打开标注。')
  opener.open(shot)
  // Acknowledge only after the editor is visible and bound to the same image.
  for (let i = 0; i < 60; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
    const result = listSelection(owner, tabId)
    if (result?.selectionId === sessionId) return result
    if (result) break
  }
  throw new Error('标注画面尚未就绪，或用户已接管。请先核对画面。')
}

// Only new boxes are appended. Coordinates are fractions of the immutable
// image, never routed to the live page or to native input.
export function annotateSelection(owner: string, tabId: string, params: Record<string, unknown>) {
  const current = activeEditor(owner, tabId)
  if (!current || params.selectionId !== current.id) throw new Error('标注已关闭或过期，请等待用户重新授权。')
  if (!Array.isArray(params.marks) || !params.marks.length || params.marks.length > 9)
    throw new Error('每次请添加 1 到 9 个标注。')
  const seen = new Set<string>()
  const items = params.marks.map((mark): Selection => {
    if (!mark || typeof mark !== 'object' || (mark.comment !== undefined && (typeof mark.comment !== 'string' || mark.comment.length > 500)) ||
        (mark.target !== undefined) === (mark.region !== undefined))
      throw new Error('每条标注需要选定一个元素或矩形。')
    const comment = mark.comment?.trim() ?? ''
    if (mark.target !== undefined) {
      const ref = mark.target
      const area = typeof ref === 'string' && /^a([1-9]\d?|100)$/.test(ref) && current.areas[Number(ref.slice(1)) - 1]
      if (!area || seen.has(ref)) throw new Error('元素编号无效或重复。')
      seen.add(ref)
      return { ...targetSelection(area), comment }
    }
    const { x, y, width, height } = mark.region ?? {}
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
        width <= .005 || height <= .005 || x + width > 1 || y + height > 1)
      throw new Error('标注矩形应位于可见画面内。')
    return { id: crypto.randomUUID(), comment, a: { x, y }, b: { x: x + width, y: y + height } }
  })
  current.append(items)
  return { added: items.length, state: 'inEditor', sent: false }
}
