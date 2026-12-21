import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Maximize2, Minimize2, Plus, Undo2, X } from 'lucide-react'
import { useAgentChatStore as chat } from '../agent-chat/store'
import { removeTabs, useFileExplorerStore as files } from './store'
import { contextActions, quickOpen, tabIcon, tabList } from './tabActions'
import { restoreGroup, snapshotGroup, tabLocation, type ClosedGroup } from './tabHistory'
import { WorkspaceMenu, workspaceDialogVisible, anchorAt, type MenuAnchor, type MenuAction } from './WorkspaceMenu'
import type { FileTab } from './types'

type Popup = { kind: 'open' | 'tabs' | 'actions'; anchor: MenuAnchor; id?: string }
type Props = {
  owner?: string
  extra?: MenuAction[]
  full?: boolean
  toggleFull?: () => void
  showFiles?: () => void
  toChat?: () => void
}

export const workspaceTool = 'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white focus-visible:outline-zinc-300 aria-expanded:bg-zinc-800 aria-expanded:text-white disabled:opacity-40'

export function FileTabStrip({ owner, full, extra = [], toggleFull, showFiles = () => {}, toChat = () => {} }: Props = {}) {
  const all = files(s => s.tabs)
  const tabs = all.filter(t => !t.browser || t.browser.owner === owner)
  const active = files(s => s.activeTabId)
  const token = files(s => s.scrollActiveTabToken)
  const hidden = files(s => s.fxCollapsed || s.fxViewerCollapsed)
  const [popup, setPopup] = useState<Popup>()
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<FileTab>()
  const [undo, setUndo] = useState<ClosedGroup>()
  const [restoring, setRestoring] = useState(false)
  const [showUndo, setShowUndo] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const refs = useRef(new Map<string, HTMLButtonElement>())
  const mounted = useRef(true)
  const target = tabs.find(t => t.id === popup?.id)
  const selected = tabs.find(t => t.id === active)
  const dismiss = useCallback(() => setPopup(undefined), [])
  useEffect(() => { if (popup?.kind === 'actions' && !target) dismiss() }, [target, popup, dismiss])

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (hidden) { dismiss(); setPending(undefined) }
  }, [hidden, dismiss])
  useEffect(() => {
    if (!active || hidden) return
    // Scroll the complete pill, including the save and close controls.
    const el = refs.current.get(active)?.parentElement
    el?.scrollIntoView?.({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    if (!el || !list.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => el.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }))
    observer.observe(list.current)
    observer.observe(el)
    return () => observer.disconnect()
  }, [active, token, hidden])
  useEffect(() => {
    const strip = list.current!
    const scroll = (e: WheelEvent) => {
      if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || strip.scrollWidth <= strip.clientWidth) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? strip.clientWidth : 1
      strip.scrollLeft += e.deltaY * unit
    }
    strip.addEventListener('wheel', scroll, { passive: false })
    return () => strip.removeEventListener('wheel', scroll)
  }, [])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => { setMessage(''); setShowUndo(false) }, 5500)
    return () => clearTimeout(timer)
  }, [message, undo])
  function notify(text: string) { setShowUndo(false); setMessage(text) }
  function editing() {
    if (!document.querySelector('[data-browser-editor="active"]')) return false
    notify('请先完成或取消标注')
    return true
  }
  function open(kind: 'tabs' | 'open', trigger: HTMLElement) {
    if (editing() || pending) return
    setPopup(popup?.kind === kind ? undefined : { kind, anchor: anchorAt(trigger) })
  }
  function menu(t: FileTab, x?: number, y?: number) {
    const trigger = refs.current.get(t.id)
    if (!trigger || editing() || pending) return
    const anchor = anchorAt(trigger)
    if (x && y) { anchor.x = x + 224; anchor.y = y }
    setPopup({ kind: 'actions', anchor, id: t.id })
  }
  function activate(t: FileTab) {
    if (pending || (t.id !== active && editing())) return
    files.getState().setActiveTab(t.id)
  }
  function close(targets: FileTab[], bulk: boolean) {
    if (restoring || pending || !targets.length || editing()) return
    if (!bulk && targets[0].dirty) { setPending(targets[0]); return }
    const clean = targets.filter(t => !t.dirty)
    if (!clean.length) { notify('已保留未保存的标签'); return }
    const group = snapshotGroup(clean)
    const removed = removeTabs(new Set(clean.map(t => t.id)), owner)
    if (!removed.length) return
    setUndo(group)
    setShowUndo(true)
    setMessage('已关闭 ' + removed.length + ' 个标签' + (clean.length < targets.length ? '，已保留未保存项' : ''))
  }
  async function restore() {
    if (!undo || restoring || pending || editing()) return
    const seq = chat.getState().collabModeNavigationSequence
    const current = () => mounted.current && seq === chat.getState().collabModeNavigationSequence &&
      (owner === undefined || owner === (chat.getState().threadId ?? 'new-chat'))
    setRestoring(true)
    try {
      const count = await restoreGroup(undo, current)
      if (!current()) return
      setUndo(undefined)
      notify(count === undo.closed.length ? '已恢复 ' + count + ' 个标签' : '部分文件无法重新打开')
    } finally { setRestoring(false) }
  }
  async function confirmClose(saveDirty: boolean) {
    if (!pending) return
    const t = pending
    const group = snapshotGroup([t])
    setPending(undefined)
    try {
      const closed = await files.getState().closeTab(t.id, { saveDirty })
      if (!closed) { notify('文件有新修改，已保留标签'); return }
      setUndo(group)
      setShowUndo(true)
      setMessage(saveDirty ? '已保存并关闭' : '已关闭，撤销仅重新打开磁盘版本')
    } catch { notify('保存失败，已保留修改') }
  }
  useEffect(() => {
    if (hidden) return
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || popup || pending) return
      if (!(e.ctrlKey || e.metaKey) || workspaceDialogVisible()) return
      const target = e.target as HTMLElement
      if (target?.closest?.('input,textarea,[contenteditable=true]') && !target.closest('[aria-label="浏览器面板"]')) return
      const key = e.key.toLowerCase()
      if (key === 'k' && !e.shiftKey && add.current) { e.preventDefault(); open('open', add.current) }
      if (key === 'w' && !e.shiftKey && selected && !e.repeat) { e.preventDefault(); close([selected], false) }
      if (key === 't' && e.shiftKey && undo) { e.preventDefault(); void restore() }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  return <>
    <div ref={list} role="tablist" aria-label="工作区标签" className="workspace-tab-scroll flex h-10 min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain">
      {!tabs.length && <span className="truncate pl-2 text-[13px] text-zinc-400">工作区</span>}
      {tabs.map((t, i) => {
        const isActive = t.id === active
        return <div key={t.id} data-testid={'tab-' + t.id} data-active={isActive}
          onContextMenu={e => { e.preventDefault(); menu(t, e.clientX, e.clientY) }}
          onAuxClick={e => { if (e.button === 1) { e.preventDefault(); close([t], false) } }}
          className={'group flex h-8 shrink-0 items-center rounded-lg text-[13px] ' +
            (isActive ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100')}>
          <button type="button" ref={el => { if (el) refs.current.set(t.id, el); else refs.current.delete(t.id) }}
            role="tab" aria-selected={isActive} tabIndex={isActive || (!selected && !i) ? 0 : -1}
            title={tabLocation(t) || t.name} onClick={() => activate(t)}
            className="flex h-full shrink-0 items-center gap-1.5 rounded-lg pl-2 outline-offset-[-2px] focus-visible:outline-zinc-300"
            onKeyDown={e => {
              if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') { e.preventDefault(); menu(t); return }
              if (!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return
              e.preventDefault()
              const index = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 :
                (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
              activate(tabs[index])
              refs.current.get(tabs[index].id)?.focus()
            }}>
            {tabIcon(t)}
            <span className={isActive ? 'max-w-40 truncate @max-[360px]:max-w-24 @max-[250px]:max-w-14' : 'max-w-28 truncate'}>{t.name}</span>
            {t.dirty && <span data-testid={'tab-' + t.id + '-dirty'} className="size-1.5 rounded-full bg-current" />}
          </button>
          {t.dirty && <button type="button" aria-label={'Save ' + t.name} title="保存"
            className="ml-1 rounded px-1 text-xs hover:bg-zinc-700"
            onClick={() => void files.getState().saveTab(t.id).catch(() => notify('保存失败，已保留修改'))}>保存</button>}
          <button type="button" aria-label={'Close ' + t.name} title={'关闭 ' + t.name}
            onClick={() => close([t], false)}
            className={'mx-0.5 inline-flex size-6 items-center justify-center rounded-md hover:bg-white/10 ' +
              (isActive ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100')}>
            <X size={13} />
          </button>
        </div>
      })}
    </div>
    <div className="flex shrink-0 items-center border-l border-zinc-800 pl-1">
      {message && !hidden && <div role="status" className="flex shrink-0 items-center text-[13px] text-zinc-200">
        <button type="button" title={message} onClick={() => setMessage('')}
          className={'max-w-28 truncate px-1 @max-[300px]:max-w-14 ' + (showUndo ? '@max-[580px]:sr-only' : '')}>{message}</button>
        {showUndo && undo && <button type="button" disabled={restoring} title={message + ' · 撤销'}
          className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 hover:bg-zinc-800" onClick={() => void restore()}>
          <Undo2 size={14} /><span className="@max-[300px]:sr-only">撤销</span>
        </button>}
      </div>}
      <button type="button" className={workspaceTool} aria-label="全部标签" title="查看所有标签" disabled={!tabs.length}
        aria-expanded={popup?.kind === 'tabs'} onClick={e => open('tabs', e.currentTarget)}><ChevronDown size={16} /></button>
      <button type="button" ref={add} className={workspaceTool} aria-label="快速打开" title="快速打开 · Ctrl+K"
        aria-expanded={popup?.kind === 'open'} onClick={e => open('open', e.currentTarget)}><Plus size={17} /></button>
      {toggleFull && <button type="button" className={workspaceTool} aria-label={full ? '返回分屏' : '全宽展示'}
        title={full ? '返回分屏' : '全宽展示'} onClick={toggleFull}>
        {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>}
    </div>
    {popup && !hidden && (popup.kind !== 'actions' || target) && <WorkspaceMenu key={popup.kind + (popup.id ?? '')}
      anchor={popup.anchor} close={dismiss}
      label={popup.kind === 'open' ? '快速打开' : popup.kind === 'tabs' ? '全部标签' : target!.name}
      placeholder={popup.kind === 'open' ? '搜索文件、标签或输入网址' : popup.kind === 'tabs' ? '按名称或路径查找标签' : undefined}
      rows={q => popup.kind === 'open' ? quickOpen(tabs, q, showFiles, undo ? restore : undefined, extra)
        : popup.kind === 'tabs' ? tabList(tabs, q) : contextActions(target!, tabs, close, notify, toChat)} />}
    {pending && <div role="dialog" aria-label={'保存对 ' + pending.name + ' 的修改？'}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setPending(undefined) }}
      className="fixed left-1/2 top-16 z-[50000] w-[340px] max-w-full -translate-x-1/2 rounded-xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100">
      <p className="break-words text-sm">{pending.name} 有未保存的修改。关闭前要保存吗？</p>
      <div className="mt-4 flex justify-end gap-2 text-[13px]">
        <button type="button" autoFocus onClick={() => setPending(undefined)} className="h-10 px-3">取消</button>
        <button type="button" onClick={() => void confirmClose(false)} className="h-10 rounded-lg border border-zinc-700 px-3">不保存</button>
        <button type="button" onClick={() => void confirmClose(true)} className="h-10 rounded-lg bg-zinc-100 px-3 text-zinc-950">保存</button>
      </div>
    </div>}
  </>
}
