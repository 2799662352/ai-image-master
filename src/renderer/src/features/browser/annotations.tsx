import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ArrowDown, ArrowUp, Check, LocateFixed, Pencil, Trash2, Undo2, X } from 'lucide-react'
import { useAgentChatStore } from '../agent-chat/store'
import { browserApi } from './pages'
import { useReceipts } from './receipts'
import { replaceNote, useBrowserNotes, type Note, type CaptureInfo } from './drafts'
import { bindEditor, stopAnnotation } from './annotationAssist'
import { SelectionSurface } from './SelectionSurface'
import { elementSummary, resolveRef, targetName } from './targets'
import { composeSelection, type Scope, type Selection } from './selectionImage'

function ElementDetails({ box, toggle, disabled }: { box: Selection; toggle: () => void; disabled?: boolean }) {
  if (!box.target?.element) return null
  return <div className="w-full min-w-0">
    <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-zinc-300">
      <input type="checkbox" checked={!!box.includeElement} onChange={toggle} disabled={disabled} />
      附带结构摘要
    </label>
    {box.includeElement && <pre className="mb-2 select-text whitespace-pre-wrap break-all rounded-md border border-zinc-800 bg-zinc-900 p-2 font-mono text-[13px] text-zinc-200">
      {elementSummary(box.target)}
    </pre>}
  </div>
}

function Draft({ note }: { note: Note }) {
  const [editing, setEditing] = useState(false)
  const [location, setLocation] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const page = useReceipts(s => s.pages[note.capture.tabId])
  const revision = page?.revision
  useEffect(() => { setLocation('') }, [revision])
  useEffect(() => {
    if (!location) return
    const timer = window.setTimeout(() => setLocation(''), 2200)
    return () => window.clearTimeout(timer)
  }, [location])
  const missing = note.boxes.some(b => b.target?.ref && resolveRef(b.target.ref, page?.shotRefs) === 'missing')
  const changed = note.boxes.some(b => b.target?.ref && resolveRef(b.target.ref, page?.shotRefs) === 'changed')
  const notice = missing ? '找不到唯一目标，请在新页面重新选择。'
    : changed ? '镜头版本已变化，请核对原图。'
      : revision === note.capture.revision ? '原始画面'
        : page?.shotRefs && note.boxes.every(b => b.target?.ref && resolveRef(b.target.ref, page.shotRefs) === 'matched')
          ? '已按镜头编号匹配 · 附图仍为原版'
          : '原页面已变化或关闭，保留原标注'
  useEffect(() => {
    if (!editing || !dialog.current) return
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [editing])
  return <details className="my-1 rounded-lg border border-cyan-500/25 px-2 text-zinc-200">
    <summary className="cursor-pointer truncate py-2 text-cyan-200">
      {(missing || changed) && <span className="mr-2 text-amber-200">需核对</span>}
      {note.boxes.length} 条网页标注 · {note.scope === 'regions' ? '仅选区' : '整张可见画面'} · {note.source}
    </summary>
    <div className="mb-1 text-zinc-400">{note.capture.width} × {note.capture.height} · <span className={missing || changed ? 'text-amber-200' : ''}>{notice}</span></div>
    <img src={note.preview} className="mx-auto max-h-36 max-w-full rounded" alt="即将发送的标注图" />
    {location && <div role="status" className="my-1 text-cyan-200">{location}</div>}
    {note.boxes.map((box, i) => <div key={box.id} className="my-2 flex flex-wrap items-center gap-1">
      <div className="flex w-full min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-zinc-300">{i + 1} · {box.target ? targetName(box.target) : '自由选区'}</span>
        {page?.state === 'displayed' && box.target?.ref && resolveRef(box.target.ref, page.shotRefs) === 'matched'
          && <button type="button" className="flex min-h-8 shrink-0 items-center gap-1 rounded px-2 text-cyan-200 hover:bg-zinc-800"
            aria-label={'定位 ' + targetName(box.target)}
            onClick={() => {
              if (!box.target?.ref) return
              setLocation('')
              void browserApi()?.request({ id: page.id, owner: page.owner, requestId: page.requestId,
                revision: page.revision, action: 'locate', ref: box.target.ref })
                .then(() => setLocation('已定位到标注 ' + (i + 1)))
                .catch(() => setLocation('目标已变化，请重新选择。'))
            }}>
            <LocateFixed size={14} />定位
          </button>}
      </div>
      <ElementDetails box={box} disabled={note.pending} toggle={() => replaceNote({ ...note,
        boxes: note.boxes.map(b => b === box ? { ...b, includeElement: !b.includeElement } : b) })} />
      <input className="min-w-0 flex-1 rounded bg-zinc-800 p-1" value={box.comment} disabled={note.pending} maxLength={500}
        aria-label={'修改意见 ' + (i + 1)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault() }}
        onChange={event => {
          const comment = event.currentTarget.value
          replaceNote({ ...note, boxes: note.boxes.map(b => b === box ? { ...b, comment } : b) })
        }} />
    </div>)}
    <div className="flex items-center justify-between">
      <button type="button" disabled={note.pending} className="flex min-h-8 items-center gap-1 text-cyan-200"
        onClick={() => setEditing(true)}><Pencil size={14} />调整选区与顺序</button>
      <button type="button" disabled={note.pending} className="flex min-h-8 items-center gap-1 text-red-300"
        onClick={() => useBrowserNotes.setState(s => ({ notes: s.notes.filter(n => n.id !== note.id) }))}>
        <Trash2 size={14} />移除整图
      </button>
    </div>
    {editing && createPortal(<dialog ref={dialog} role="dialog" aria-label="调整网页标注" aria-modal="true"
      onCancel={event => event.preventDefault()}
      className="fixed inset-0 z-[100000] m-auto h-[90vh] w-[90vw] rounded-xl bg-zinc-950 p-1"
      onKeyDown={e => e.stopPropagation()}>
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
  const [session, setSession] = useState(capture.sessionId)
  const [agentBox, setAgentBox] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const [message, setMessage] = useState('')
  const [removed, setRemoved] = useState<{ box: Selection; index: number }>()
  const [scope, setScope] = useState<Scope>(initial?.scope ?? 'regions')
  const [encoded, setPreview] = useState<{ key: string; data: string }>()
  const [loaded, setLoaded] = useState(false)
  const [focus, setFocus] = useState<string>()
  const inputs = useRef(new Map<string, HTMLInputElement>())
  const [discard, setDiscard] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [error, setError] = useState('')
  const img = useRef<HTMLImageElement>(null)
  const cancel = () => {
    if (dirty) setDiscard(true)
    else finish()
  }
  function select(box: Selection) {
    setZoomed(false)
    const existing = boxes.some(b => b.id === box.id)
    if (!existing) change([...boxes, box])
    setFocus(box.id)
    setDiscard(false)
    requestAnimationFrame(() => {
      const input = inputs.current.get(box.id)
      input?.focus({ preventScroll: true })
      input?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }
  function change(next: Selection[]) {
    setZoomed(false)
    setDiscard(false)
    setDirty(true)
    setBoxes(next)
    setPreview(undefined)
  }
  useLayoutEffect(() => {
    if (!session || initial) return
    const hide = () => { if (document.hidden) stopAnnotation(owner) }
    document.addEventListener('visibilitychange', hide)
    const release = bindEditor({
      id: session, owner, boxes, tabId: capture.tabId, areas: capture.areas ?? [],
      visible: () => {
        const el = root.current
        if (!el || !loaded || zoomed || discard || document.hidden || !el.isConnected || !document.hasFocus()) return false
        const b = el.getBoundingClientRect()
        return b.width > 0 && b.height > 0 && el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
      },
      revoke: () => { setSession(undefined); setAgentBox(undefined); setMessage('协作已停止，你可以继续编辑') },
      append: items => {
        if (items.length + boxes.length > 9 || items.some(item => item.target && boxes.some(b => b.target === item.target)))
          throw new Error('请勿重复选取，每张图最多 9 处。')
        const id = items[items.length - 1].id
        const editing = document.activeElement instanceof HTMLInputElement
        // External tool calls can arrive back-to-back. Publish this batch before
        // the next tool or user gesture reads the editor, preserving input focus.
        flushSync(() => {
          change([...boxes, ...items])
          if (!editing) setFocus(id)
          setAgentBox(id)
          setMessage('Agent 已添加 ' + items.length + ' 处标注')
        })
        if (!editing) requestAnimationFrame(() => {
          if (!(document.activeElement instanceof HTMLInputElement)) inputs.current.get(id)?.scrollIntoView({ block: 'nearest' })
        })
      },
    })
    return () => { release(); document.removeEventListener('visibilitychange', hide) }
  }, [session, initial, owner, capture, loaded, zoomed, discard, boxes])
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
    const note: Note = { id: initial?.id ?? crypto.randomUUID(), owner, source, capture: { ...capture, sessionId: undefined }, original: image, boxes, scope, preview }
    if (initial) replaceNote(note)
    else useBrowserNotes.setState({ notes: [...notes, note] })
    finish()
  }
  return <div ref={root} data-browser-editor="active"
    className="flex h-full min-h-0 flex-col gap-2 bg-zinc-950 p-3 text-xs text-zinc-200"
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (zoomed) setZoomed(false)
        else if (discard) setDiscard(false)
        else cancel()
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save() }
    }}>
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="发送范围" className="flex rounded-lg border border-zinc-700 p-0.5">
        {(['regions', 'viewport'] as const).map(value => <button type="button" key={value} aria-pressed={scope === value}
          className="min-h-8 rounded-md px-2 text-zinc-400 aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-100"
          onClick={() => { if (value !== scope) { setDirty(true); setPreview(undefined); setScope(value) } }}>
          {value === 'regions' ? '仅发送选区' : '整张可见画面'}
        </button>)}
      </div>
      <button type="button" onClick={cancel} className="ml-auto h-9 px-2 text-zinc-300 hover:text-white">取消</button>
      <button type="button" disabled={!preview || !boxes.length} title="Ctrl / ⌘ + Enter" onClick={save}
        className="flex h-10 shrink-0 items-center gap-1 rounded-lg bg-cyan-200 px-3 text-zinc-950 disabled:opacity-50">
        <Check size={14} />{initial ? '保存修改' : '加入草稿'} {boxes.length || ''}
      </button>
    </div>
    {!initial && <div className="flex min-h-10 items-center gap-2 border-y border-zinc-800 text-[13px]">
      <span role="status" className="min-w-0 flex-1 truncate text-zinc-300" title={message}>
        {message || (session ? '你和 Agent 都可以点选、框选和写意见' : '开启协作后共享元素名称和位置')}
      </span>
      <button type="button" className="h-10 shrink-0 rounded-lg px-2 hover:bg-zinc-800 focus-visible:outline-cyan-300"
        title="只允许在这张冻结画面添加标注。不会自动发送截图、意见或结构摘要。"
        onClick={() => {
          if (session) stopAnnotation(owner)
          else { setMessage(''); setSession(crypto.randomUUID()) }
        }}>{session ? '停止协作' : '允许 Agent 标注'}</button>
    </div>}
    {discard && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/30 px-3 text-amber-100">
      <span className="mr-auto">放弃未保存的修改？</span>
      <button type="button" className="min-h-8 px-2" onClick={() => setDiscard(false)}>继续编辑</button>
      <button type="button" className="min-h-8 px-2 text-red-200" onClick={finish}>放弃修改</button>
    </div>}
    {scope === 'viewport' && <p className="text-amber-200">整图包含未框选内容，请检查隐私后再发送。</p>}
    {!capture.areas?.length && <p className="text-zinc-400">当前画面没有可定位的对象，仍可自由框选。</p>}
    <div className={zoomed ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
    <SelectionSurface agentBox={agentBox} picking={capture.picking} image={image} areas={capture.areas ?? []} boxes={boxes} focus={focus} ready={loaded}
      onLoad={el => { img.current = el; setLoaded(!!el) }} onSelect={select} onCancel={cancel} />
    </div>
    {zoomed && <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center justify-between">
        <span>发送前核对 · {scope === 'regions' ? '只包含选中区域' : '包含未选中区域'}</span>
        <button type="button" className="min-h-8 rounded-lg bg-zinc-800 px-3" onClick={() => setZoomed(false)}>返回标注</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-lg bg-zinc-900 p-2">
        {preview && <img className="mx-auto max-w-none" src={preview} alt="实际发送图片原尺寸" />}
      </div>
    </div>}
    <div className="flex h-[clamp(128px,23vh,230px)] shrink-0 gap-3 border-t border-zinc-800 pt-2">
      <div className="min-w-0 flex-1 overflow-auto">
        <div className="flex min-h-8 items-center justify-between">
          <span className="font-medium text-zinc-200">修改意见</span>
          {removed && <button type="button" disabled={boxes.length >= 9 || !!removed.box.target && boxes.some(b => b.target === removed.box.target)} className="flex items-center gap-1 text-cyan-200"
            onClick={() => {
              const next = [...boxes]
              next.splice(removed.index, 0, removed.box)
              change(next)
              setRemoved(undefined)
            }}><Undo2 size={14} />撤销删除</button>}
        </div>
        {!boxes.length && <div className="mt-2 text-zinc-400">选择画面后，在这里写下修改意见。</div>}
        {boxes.map((box, i) => <div key={box.id} className="mb-2">
          <div className="flex min-w-0 items-center gap-1">
          <button type="button" className="mr-auto flex min-h-8 min-w-0 items-center gap-2 text-left text-cyan-200"
            title="定位原选区" onClick={() => select(box)}>
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-sky-700 text-white">{i + 1}</span>
            <span className="truncate">{box.target ? targetName(box.target) : '自由选区'}</span>
          </button>
          <button type="button" disabled={!i} className="p-1.5 disabled:opacity-30" aria-label={'上移标注 ' + (i + 1)}
            onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
          <button type="button" disabled={i === boxes.length - 1} className="p-1.5 disabled:opacity-30" aria-label={'下移标注 ' + (i + 1)}
            onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
          <button type="button" className="p-1.5" aria-label={'删除标注 ' + (i + 1)} onClick={() => {
            setRemoved({ box, index: i })
            change(boxes.filter(b => b !== box))
          }}><X size={15} /></button>
          </div>
          <ElementDetails box={box} toggle={() => {
            setDirty(true)
            setBoxes(prev => prev.map(b => b.id === box.id ? { ...b, includeElement: !b.includeElement } : b))
          }} />
          <input ref={el => { if (el) inputs.current.set(box.id, el); else inputs.current.delete(box.id) }}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-2 text-[13px] focus:border-cyan-300 focus:outline-none"
            value={box.comment} maxLength={500} aria-label={'标注 ' + (i + 1)}
            placeholder="想怎么改？" onFocus={() => setFocus(box.id)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.ctrlKey && !e.metaKey) e.preventDefault() }}
            onChange={e => { const comment = e.target.value; setDirty(true); setBoxes(prev => prev.map(b => b.id === box.id ? { ...b, comment } : b)) }} />
        </div>)}
      </div>
      <div className="flex w-1/3 max-w-56 flex-col gap-2 border-l border-zinc-800 pl-3">
        <span className="truncate font-medium text-zinc-200">发送预览 · {scope === 'regions' ? '仅选区' : '整图'}</span>
        {preview ? <button type="button" className="flex min-h-0 flex-1 flex-col items-start gap-1 text-cyan-200"
          aria-label={zoomed ? '关闭原尺寸预览' : '查看原尺寸预览'} onClick={() => setZoomed(!zoomed)}>
          <img className="min-h-0 max-w-full object-contain object-left-top" src={preview} alt="发送预览" />
          <span className="shrink-0">{zoomed ? '收起' : '原尺寸预览'}</span>
        </button>
          : <span className="text-zinc-500">{boxes.length ? '正在生成…' : '等待框选'}</span>}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
