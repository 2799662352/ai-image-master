import { useRef, useState, type PointerEvent } from 'react'
import { Check, Trash2, X } from 'lucide-react'
import { create } from 'zustand'
import { useAgentChatStore } from '../agent-chat/store'
import type { AgentAttachmentInput } from '../../../../types/agent'

type Point = { x: number; y: number }
type Selection = { a: Point; b: Point; comment: string }
export type Note = { id: string; owner: string; source: string; comments: string[]; attachment: AgentAttachmentInput }

export const useBrowserNotes = create<{ notes: Note[] }>(() => ({ notes: [] }))

export function addNotesToMessage(owner: string, max: number) {
  const chat = useAgentChatStore.getState()
  const notes = useBrowserNotes.getState().notes.filter(n => n.owner === owner)
  if (!notes.length) return true
  if ((chat.threadId ?? 'new-chat') !== owner || chat.editingMessageId) return false
  if (chat.attachments.length + notes.length > max) {
    chat.setError('合并网页标注后超过附件上限，请先移除部分附件。')
    return false
  }
  const order = chat.attachments.filter(a => a.mime.startsWith('image/')).length
  const lines = notes.map((n, i) => [
    '网页标注 · 附图 ' + (i + order + 1) + ' · ' + n.source,
    ...n.comments.map((text, j) => (j + 1) + '. ' + text),
  ].join('\n'))
  for (const n of notes) chat.addAttachment(n.attachment)
  chat.setInput([chat.input.trim(), ...lines].filter(Boolean).join('\n\n'))
  useBrowserNotes.setState(state => ({ notes: state.notes.filter(n => !notes.includes(n)) }))
  return true
}

export function NoteChips({ owner }: { owner: string }) {
  const notes = useBrowserNotes(s => s.notes).filter(n => n.owner === owner)
  if (!notes.length) return null
  return <section className="mb-2 max-h-40 overflow-auto text-xs">
    {notes.map(note => <details key={note.id} className="my-1 rounded-lg border border-cyan-500/25 px-2 text-zinc-200">
      <summary className="cursor-pointer truncate py-2 text-cyan-200">{note.comments.length} 条网页标注 · {note.source}</summary>
      {note.comments.map((text, i) => <label key={i} className="my-1 flex items-center gap-2">
        {i + 1}
        <input className="min-w-0 flex-1 rounded bg-zinc-800 p-1" value={text} maxLength={500}
          onChange={event => {
            const value = event.currentTarget.value
            useBrowserNotes.setState(s => ({ notes: s.notes.map(n => n !== note ? n : {
              ...n, comments: n.comments.map((c, j) => i === j ? value : c),
            }) }))
          }} />
      </label>)}
      <button type="button" className="my-2 flex items-center gap-2 text-red-300"
        onClick={() => useBrowserNotes.setState(s => ({ notes: s.notes.filter(n => n !== note) }))}>
        <Trash2 size={14} />移除这张标注图
      </button>
    </details>)}
  </section>
}

function rectOf({ a, b }: Selection) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

export function AnnotationEditor({ image, source, owner, finish }: {
  image: string; source: string; owner: string; finish: () => void
}) {
  const [boxes, setBoxes] = useState<Selection[]>([])
  const [drag, setDrag] = useState<Selection>()
  const start = useRef<Point | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const img = useRef<HTMLImageElement>(null)
  const point = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
  }
  async function save() {
    if (!img.current || !boxes.length || busy) return
    setBusy(true)
    try {
      const canvas = document.createElement('canvas')
      const w = canvas.width = Math.min(2400, img.current.naturalWidth)
      const h = canvas.height = Math.round(w * img.current.naturalHeight / img.current.naturalWidth)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error()
      ctx.drawImage(img.current, 0, 0, w, h)
      const size = Math.max(18, Math.round(w / 55))
      ctx.lineWidth = Math.max(2, size / 8)
      ctx.font = 'bold ' + Math.round(size * 0.72) + 'px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      boxes.forEach((box, i) => {
        const { x, y, w: bw, h: bh } = rectOf(box)
        ctx.strokeStyle = ctx.fillStyle = 'rgb(3, 105, 161)'
        ctx.strokeRect(x * w, y * h, bw * w, bh * h)
        ctx.fillRect(x * w, y * h, size, size)
        ctx.fillStyle = 'white'
        ctx.fillText(String(i + 1), x * w + size / 2, y * h + size / 2)
      })
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error()
      const buffer = await blob.arrayBuffer()
      if (!img.current || (useAgentChatStore.getState().threadId ?? 'new-chat') !== owner) return
      const notes = useBrowserNotes.getState().notes
      if (notes.length >= 20) throw new Error('请先处理已有的标注草稿。')
      const id = crypto.randomUUID()
      useBrowserNotes.setState({ notes: [...notes, {
        id, owner, source, comments: boxes.map(b => b.comment.trim() || '请查看标注区域'),
        attachment: { name: '网页标注-' + id.slice(0, 8) + '.png', mime: 'image/png', size: buffer.byteLength, buffer },
      }] })
      finish()
    } catch (e) { setError((e as Error).message || '无法保存截图，请重试。') }
    finally { setBusy(false) }
  }
  return <div className="flex h-full min-h-0 flex-col gap-2 bg-zinc-950 p-3 text-xs text-zinc-200">
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate">拖动框选 · 加入草稿将附上当前可见区域整图，请先检查隐私</span>
      <button type="button" onClick={finish} className="h-9 px-2">取消</button>
      <button type="button" disabled={!boxes.length || busy} onClick={() => void save()}
        className="flex h-10 shrink-0 items-center gap-1 rounded-lg bg-cyan-200 px-3 text-zinc-950 disabled:opacity-50">
        <Check size={14} />加入草稿 {boxes.length || ''}
      </button>
    </div>
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
      <div className="relative max-w-full touch-none cursor-crosshair select-none" data-testid="region-surface"
        draggable={false}
        onDragStart={e => e.preventDefault()}
        onPointerDown={e => {
          // Suppress native selection/drag: Chromium otherwise cancels a second quick drag.
          e.preventDefault()
          if (e.button || busy || boxes.length >= 9) return
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = point(e)
          setDrag({ a: start.current, b: start.current, comment: '' })
        }}
        onPointerMove={e => { if (start.current) setDrag({ a: start.current, b: point(e), comment: '' }) }}
        onPointerCancel={() => { start.current = null; setDrag(undefined) }}
        onPointerUp={e => {
          if (!start.current) return
          const box = { a: start.current, b: point(e), comment: '' }
          start.current = null
          const r = rectOf(box)
          if (r.w > 0.01 && r.h > 0.01) setBoxes(prev => [...prev, box])
          setDrag(undefined)
        }}>
        <img ref={img} draggable={false} src={image} alt="正在标注的可见页面" className="pointer-events-none block max-h-[42vh] max-w-full" />
        {[...boxes, ...(drag ? [drag] : [])].map((box, i) => {
          const r = rectOf(box)
          return <div key={i} className="pointer-events-none absolute border-2 border-sky-500 bg-sky-500/10"
            style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }}>
            <span className="bg-sky-700 px-1 text-white">{i + 1}</span>
          </div>
        })}
      </div>
    </div>
    <div className="h-[24vh] shrink-0 overflow-auto">
      {boxes.map((box, i) => <div key={i} className="my-1 flex items-center gap-2">
        <span>{i + 1}</span>
        <input className="min-w-0 flex-1 rounded bg-zinc-800 px-2 py-2" value={box.comment} maxLength={500}
          aria-label={'标注 ' + (i + 1)} placeholder="写下这里需要调整的地方"
          onChange={e => setBoxes(boxes.map(b => b === box ? { ...b, comment: e.target.value } : b))} />
        <button type="button" className="p-2" aria-label="删除标注" onClick={() => setBoxes(boxes.filter(b => b !== box))}><X size={16} /></button>
      </div>)}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
