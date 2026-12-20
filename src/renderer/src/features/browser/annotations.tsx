import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Check, Pencil, Trash2, Undo2, X } from 'lucide-react'
import { useAgentChatStore } from '../agent-chat/store'
import { useReceipts } from './receipts'
import { replaceNote, useBrowserNotes, type Note, type CaptureInfo } from './drafts'
import { composeSelection, rectOf, type Point, type Scope, type Selection } from './selectionImage'

function Draft({ note }: { note: Note }) {
  const [editing, setEditing] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const revision = useReceipts(s => s.pages[note.capture.tabId]?.revision)
  useEffect(() => {
    if (!editing || !dialog.current) return
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [editing])
  return <details className="my-1 rounded-lg border border-cyan-500/25 px-2 text-zinc-200">
    <summary className="cursor-pointer truncate py-2 text-cyan-200">
      {note.boxes.length} 条网页标注 · {note.scope === 'regions' ? '仅选区' : '整张可见画面'} · {note.source}
    </summary>
    <div className="mb-1 text-zinc-400">{note.capture.width} × {note.capture.height} · {revision === note.capture.revision ? '标注时的画面' : '原页面已变化或关闭，保留原标注'}</div>
    <img src={note.preview} className="mx-auto max-h-36 max-w-full rounded" alt="即将发送的标注图" />
    {note.boxes.map((box, i) => <label key={box.id} className="my-1 flex items-center gap-2">
      {i + 1}
      <input className="min-w-0 flex-1 rounded bg-zinc-800 p-1" value={box.comment} disabled={note.pending} maxLength={500}
        aria-label={'修改意见 ' + (i + 1)}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
        onChange={event => {
          const comment = event.currentTarget.value
          replaceNote({ ...note, boxes: note.boxes.map(b => b === box ? { ...b, comment } : b) })
        }} />
    </label>)}
    <div className="flex items-center justify-between">
      <button type="button" disabled={note.pending} className="flex min-h-8 items-center gap-1 text-cyan-200"
        onClick={() => setEditing(true)}><Pencil size={14} />调整选区与顺序</button>
      <button type="button" disabled={note.pending} className="flex min-h-8 items-center gap-1 text-red-300"
        onClick={() => useBrowserNotes.setState(s => ({ notes: s.notes.filter(n => n.id !== note.id) }))}>
        <Trash2 size={14} />移除整图
      </button>
    </div>
    {editing && createPortal(<dialog ref={dialog} role="dialog" aria-label="调整网页标注" aria-modal="true"
      onCancel={() => setEditing(false)}
      className="fixed inset-0 z-[100000] m-auto h-[90vh] w-[90vw] rounded-xl bg-zinc-950 p-1"
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(false) } }}>
      <AnnotationEditor initial={note} capture={note.capture} image={note.original} source={note.source} owner={note.owner} finish={() => setEditing(false)} />
    </dialog>, document.body)}
  </details>
}

export function NoteChips({ owner }: { owner: string }) {
  const notes = useBrowserNotes(s => s.notes).filter(n => n.owner === owner)
  if (!notes.length) return null
  return <section className="mb-2 max-h-[28vh] overflow-auto text-xs" aria-label="网页批注草稿">
    {notes.map(note => <Draft note={note} key={note.id} />)}
  </section>
}

export function AnnotationEditor({ image, source, owner, finish, initial, capture }: {
  image: string; source: string; owner: string; finish: () => void; initial?: Note; capture: CaptureInfo
}) {
  const [boxes, setBoxes] = useState<Selection[]>(initial?.boxes ?? [])
  const [removed, setRemoved] = useState<{ box: Selection; index: number }>()
  const [scope, setScope] = useState<Scope>(initial?.scope ?? 'regions')
  const [encoded, setPreview] = useState<{ key: string; data: string }>()
  const [loaded, setLoaded] = useState(false)
  const [focus, setFocus] = useState<string>()
  const [drag, setDrag] = useState<Selection>()
  const start = useRef<Point | null>(null)
  const [error, setError] = useState('')
  const img = useRef<HTMLImageElement>(null)
  const point = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
  }
  function change(next: Selection[]) {
    setBoxes(next)
    setPreview(undefined)
  }
  function move(index: number, step: number) {
    const items = [...boxes]
    const [box] = items.splice(index, 1)
    items.splice(index + step, 0, box)
    change(items)
  }
  // Comments are separate from image content. Typing must not re-encode the bitmap.
  const geometry = JSON.stringify(boxes.map(({ id, a, b }) => ({ id, a, b, comment: '' })))
  const key = scope + geometry
  const preview = encoded?.key === key ? encoded.data : undefined
  useEffect(() => {
    setError('')
    if (!loaded || !img.current || geometry === '[]') return
    const timer = window.setTimeout(() => {
      if (!img.current) return
      try { setPreview({ key, data: composeSelection(img.current, JSON.parse(geometry), scope) }) }
      catch (e) { setError((e as Error).message || '无法生成预览。') }
    }, 50)
    return () => window.clearTimeout(timer)
  }, [geometry, scope, loaded, key])

  function save() {
    if (!preview || !boxes.length || (useAgentChatStore.getState().threadId ?? 'new-chat') !== owner) return
    const notes = useBrowserNotes.getState().notes
    if (!initial && notes.length >= 20) { setError('请先处理已有的标注草稿。'); return }
    const note: Note = { id: initial?.id ?? crypto.randomUUID(), owner, source, capture, original: image, boxes, scope, preview }
    if (initial) replaceNote(note)
    else useBrowserNotes.setState({ notes: [...notes, note] })
    finish()
  }
  return <div className="flex h-full min-h-0 flex-col gap-2 bg-zinc-950 p-3 text-xs text-zinc-200">
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="发送范围" className="flex rounded-lg border border-zinc-700 p-0.5">
        {(['regions', 'viewport'] as const).map(value => <button type="button" key={value} aria-pressed={scope === value}
          className="min-h-8 rounded-md px-2 text-zinc-400 aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-100"
          onClick={() => { if (value !== scope) { setPreview(undefined); setScope(value) } }}>
          {value === 'regions' ? '仅发送选区' : '整张可见画面'}
        </button>)}
      </div>
      <button type="button" onClick={finish} className="ml-auto h-9 px-2">取消</button>
      <button type="button" disabled={!preview || !boxes.length} onClick={save}
        className="flex h-10 shrink-0 items-center gap-1 rounded-lg bg-cyan-200 px-3 text-zinc-950 disabled:opacity-50">
        <Check size={14} />{initial ? '保存修改' : '加入草稿'} {boxes.length || ''}
      </button>
    </div>
    {scope === 'viewport'
      ? <p className="text-amber-200">整图包含未框选内容，请检查隐私后再发送。</p>
      : <p className="text-zinc-400">拖动框选，最多 9 处。仅发送编号选区，框外内容留在本机。</p>}
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
      <div className="relative max-w-full touch-none cursor-crosshair select-none" data-testid="region-surface"
        draggable={false}
        onDragStart={e => e.preventDefault()}
        onPointerDown={e => {
          // Suppress native selection/drag: Chromium otherwise cancels a second quick drag.
          e.preventDefault()
          if (e.button || !e.isPrimary || !loaded || boxes.length >= 9) return
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = point(e)
          setDrag({ id: 'drag', a: start.current, b: start.current, comment: '' })
        }}
        onPointerMove={e => { if (start.current) setDrag({ id: 'drag', a: start.current, b: point(e), comment: '' }) }}
        onPointerCancel={() => { start.current = null; setDrag(undefined) }}
        onPointerUp={e => {
          if (!start.current) return
          const box = { id: crypto.randomUUID(), a: start.current, b: point(e), comment: '' }
          start.current = null
          const r = rectOf(box)
          if (r.w > 0.01 && r.h > 0.01) {
            setPreview(undefined)
            setBoxes(prev => [...prev, box])
            setFocus(box.id)
          }
          setDrag(undefined)
        }}>
        <img ref={img} onLoad={() => setLoaded(true)} draggable={false} src={image} alt="正在标注的可见页面" className="pointer-events-none block max-h-[38vh] max-w-full" />
        {[...boxes, ...(drag ? [drag] : [])].map((box, i) => {
          const r = rectOf(box)
          return <div key={box.id} className={'pointer-events-none absolute border-2 border-sky-500 bg-sky-500/10' +
            (focus === box.id ? ' ring-2 ring-white' : '')}
            style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }}>
            <span className="bg-sky-700 px-1 text-white">{i + 1}</span>
          </div>
        })}
      </div>
    </div>
    <div className="flex h-[26vh] shrink-0 gap-3 border-t border-zinc-800 pt-2">
      <div className="min-w-0 flex-1 overflow-auto">
        <div className="flex min-h-8 items-center justify-between">
          <span className="text-zinc-400">修改意见 · {boxes.length}/9</span>
          {removed && <button type="button" disabled={boxes.length >= 9} className="flex items-center gap-1 text-cyan-200"
            onClick={() => {
              const next = [...boxes]
              next.splice(removed.index, 0, removed.box)
              change(next)
              setRemoved(undefined)
            }}><Undo2 size={14} />撤销删除</button>}
        </div>
        {boxes.map((box, i) => <div key={box.id} className="my-1 flex items-center gap-1">
          <button type="button" className="size-7 text-cyan-200" title="定位原选区" onClick={() => setFocus(box.id)}>{i + 1}</button>
          <input className="min-w-0 flex-1 rounded bg-zinc-800 px-2 py-2" value={box.comment} maxLength={500}
            aria-label={'标注 ' + (i + 1)} placeholder="写下修改意见" onFocus={() => setFocus(box.id)}
            onChange={e => setBoxes(boxes.map(b => b === box ? { ...b, comment: e.target.value } : b))} />
          <button type="button" disabled={!i} className="p-1.5 disabled:opacity-30" aria-label={'上移标注 ' + (i + 1)}
            onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
          <button type="button" disabled={i === boxes.length - 1} className="p-1.5 disabled:opacity-30" aria-label={'下移标注 ' + (i + 1)}
            onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
          <button type="button" className="p-1.5" aria-label={'删除标注 ' + (i + 1)} onClick={() => {
            setRemoved({ box, index: i })
            change(boxes.filter(b => b !== box))
          }}><X size={15} /></button>
        </div>)}
      </div>
      <div className="flex w-1/3 max-w-56 flex-col gap-2 border-l border-zinc-800 pl-3">
        <span className="text-zinc-400">发送预览</span>
        {preview ? <img className="min-h-0 flex-1 object-contain object-left-top" src={preview} alt="发送预览" />
          : <span className="text-zinc-500">{boxes.length ? '正在生成…' : '等待框选'}</span>}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
