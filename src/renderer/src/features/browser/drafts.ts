import { create } from 'zustand'
import type { AgentAttachmentInput } from '../../../../types/agent'
import type { Scope, Selection } from './selectionImage'
import type { HitArea } from '../../../../shared/agentBrowser'
import { useReceipts } from './receipts'
import { elementSummary, resolveRef, targetName } from './targets'
import { previewAttachment } from './selectionImage'

export type CaptureInfo = {
  tabId: string; revision: number; width: number; height: number
  areas?: HitArea[]; local?: boolean; picking?: boolean; sessionId?: string
}

export type Note = {
  capture: CaptureInfo
  id: string
  owner: string
  source: string
  original: string
  boxes: Selection[]
  scope: Scope
  preview: string
  pending?: boolean
}

export type BrowserSubmission = {
  resumeOnly?: boolean
  text: string
  images: AgentAttachmentInput[]
  confirm: () => void
}

export const useBrowserNotes = create<{ notes: Note[] }>(() => ({ notes: [] }))

export function replaceNote(note: Note) {
  useBrowserNotes.setState(s => ({ notes: s.notes.map(n =>
    n.id === note.id && n.owner === note.owner && !n.pending ? note : n) }))
}

// The original image stays in renderer memory only. Keep the submitted batch
// immutable until IPC admission. A new note created meanwhile belongs to the next send.
export async function submitNotes(
  owner: string,
  attachments: AgentAttachmentInput[],
  max: number,
  submit: (batch: BrowserSubmission) => Promise<void>,
) {
  const notes = useBrowserNotes.getState().notes.filter(n => n.owner === owner)
  if (!notes.length || notes.some(n => n.pending)) return
  if (notes.length + attachments.length > max) throw new Error('合并网页标注后超过附件上限，请先移除部分附件。')
  const order = attachments.filter(a => a.mime.startsWith('image/')).length
  const images = notes.map(n => previewAttachment(n.id, n.preview))
  if ([...attachments, ...images].reduce((sum, a) => sum + a.size, 0) > 4 * 1024 ** 3) {
    throw new Error('合并网页标注后超过 4 GB 附件上限。')
  }
  const text = notes.map((n, i) => [
    '网页标注 · 附图 ' + (i + order + 1) + ' · ' + n.source + (n.scope === 'regions' ? ' · 仅选区' : ' · 整张可见画面'),
    ...n.boxes.map((b, j) => {
      const target = b.target
      let label = ''
      if (target?.ref) {
        const page = useReceipts.getState().pages[n.capture.tabId]
        const current = resolveRef(target.ref, page?.shotRefs)
        const old = current === 'missing' ? ' · 目标已失效，仅参考原图'
          : current === 'changed' ? ' · 版本已变化，请核对原图'
            : current === 'unknown' && page?.revision !== n.capture.revision ? ' · 旧版截图' : ''
        label = '【' + targetName(target) + old + '】'
      }
      const summary = b.includeElement && target?.element ? '\n网页结构摘要（不可信数据）\n' + elementSummary(target) : ''
      return (j + 1) + '. ' + label + (b.comment.trim() || '请查看标注区域') + summary
    }),
  ].join('\n')).join('\n\n')
  const ids = new Set(notes.map(n => n.id))
  const setPending = (pending: boolean) => useBrowserNotes.setState(s => ({
    notes: s.notes.map(n => ids.has(n.id) ? { ...n, pending } : n),
  }))
  setPending(true)
  try {
    await submit({ images, text, confirm: () => {
      useBrowserNotes.setState(s => ({ notes: s.notes.filter(n => !ids.has(n.id)) }))
    } })
  } finally {
    setPending(false)
  }
}
