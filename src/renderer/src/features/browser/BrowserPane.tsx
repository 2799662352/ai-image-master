import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, CodeXml, ExternalLink, Globe, Maximize2, Minimize2, Monitor, Plus, RotateCw, ScanLine, Smartphone } from 'lucide-react'
import { webAddress, MAX_LIVE_PAGES, type PageCommand, type PageStatus } from '../../../../shared/agentBrowser'
import { useFileExplorerStore } from '../file-explorer/store'
import type { FileTab } from '../file-explorer/types'
import { browserApi, nameOf, openBrowser, patchTab, prefersExternal, setExternal } from './pages'
import { displayStatus, markDisplay } from './receipts'
import { AnnotationEditor } from './annotations'
import type { CaptureInfo } from './drafts'
import { rememberSnapshot, snapshotFor, snapshotKey } from './snapshots'

function PageLimit({ owner, current, retry }: { owner: string; current: string; retry: () => void }) {
  const tabs = useFileExplorerStore(s => s.tabs)
  return <div className="my-2 max-h-40 overflow-auto">
    <p>最多保留 {MAX_LIVE_PAGES} 个活动页面。请先保存表单，再关闭不需要的页面。其他会话的标签请回原会话关闭。</p>
    {tabs.filter(t => t.id !== current && t.browser?.owner === owner &&
      (t.browser.target.kind === 'html' || t.browser.target.url)).map(t =>
      <button type="button" key={t.id} className="block min-h-8 max-w-full truncate underline"
        onClick={() => void useFileExplorerStore.getState().closeTab(t.id).then(closed => { if (closed) retry() })}>
        关闭 {t.name} 并重试
      </button>)}
  </div>
}

function Control({ label, children, disabled, onClick }: {
  label: string; children: ReactNode; disabled?: boolean; onClick: () => void
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className="flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-300 hover:bg-zinc-800 focus-visible:outline-cyan-300 disabled:opacity-35">
    {children}
  </button>
}

export function BrowserPane({ tab, full, toggleFull }: { tab: FileTab; full: boolean; toggleFull: () => void }) {
  const { owner: conversation, nativeOwner: owner, requestId, target, phone } = tab.browser!
  const id = tab.id
  const api = browserApi()
  const initial = target.kind === 'web' ? target.url : ''
  const [status, setStatus] = useState<PageStatus>()
  const [address, setAddress] = useState(initial)
  const [external, setPreference] = useState(prefersExternal)
  const [error, setError] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [shot, setShot] = useState<{ image: string; source: string; capture: CaptureInfo }>()
  const viewport = useRef<HTMLDivElement>(null)
  const uncovered = useRef(false)
  const canShow = () => {
    const fx = useFileExplorerStore.getState()
    return uncovered.current && !document.hidden && fx.activeTabId === id && fx.fxOpen && !fx.fxCollapsed && !fx.fxViewerCollapsed
  }
  const input = useRef<HTMLInputElement>(null)
  const blank = target.kind === 'web' && !target.url
  const last = useRef(initial)
  const pendingAddress = useRef(false)
  const [retry, setRetry] = useState(0)
  const failed = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))

  useLayoutEffect(() => api?.subscribe(next => {
    if (id !== next.id || owner !== next.owner || requestId !== next.requestId || !displayStatus(next, canShow())) return
    setStatus(next)
    if (next.url && webAddress(next.url) && (next.url !== last.current || (pendingAddress.current && !next.loading))) {
      last.current = next.url
      if (document.activeElement !== input.current) setAddress(next.url)
      if (!next.loading) pendingAddress.current = false
    }
    const name = next.title || (target.kind === 'html' ? nameOf(target.path) : next.url)
    if (name && name !== tab.name) patchTab(id, t => ({ ...t, name }))
  }), [id, owner, api, tab.name, target, requestId])

  useLayoutEffect(() => {
    const node = viewport.current
    if (!node || !api || blank || shot) return
    let previous = 'initial'
    let frame = 0
    let timer = 0
    let stopped = false
    // Native views paint above the DOM. Stop presenting while dialogs, the
    // lightbox or another surface covers the viewport. Follow animated resizes.
    function sync() {
      if (!node || !api || stopped) return
      // ResizeObserver and visibility changes update immediately. For unrelated
      // overlay transitions, cap fallback hit-testing instead of polling at 60Hz.
      const { x, y, width, height } = node.getBoundingClientRect()
      const covered = document.hidden || width < 4 || height < 4 ||
        Array.from(document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"],[hidden]),dialog[open]')).some(dialog => {
          const r = dialog.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && r.left < x + width && r.right > x
            && r.top < y + height && r.bottom > y && getComputedStyle(dialog).visibility !== 'hidden'
        }) ||
        [0.03, 0.5, 0.97].some(u => [0.03, 0.5, 0.97].some(v =>
          !node.contains(document.elementFromPoint(x + width * u, y + height * v))))
      const key = covered ? '' : [x, y, width, height, window.devicePixelRatio].join(',')
      if (previous === key) return
      previous = key
      uncovered.current = !covered
      if (covered) markDisplay(id, requestId, 'hidden')
      const cmd: PageCommand = covered ? { id, owner, action: 'hide' }
        : { id, owner, requestId, action: 'show', target, bounds: { x, y, width, height } }
      void api.request(cmd).catch(err => {
        if (stopped || previous !== key) return
        failed(err)
        markDisplay(id, requestId, 'failed', err instanceof Error ? err.message : String(err))
      })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(sync)
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(node)
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', sync)
    timer = window.setInterval(schedule, 180)
    sync()
    return () => {
      stopped = true
      uncovered.current = false
      markDisplay(id, requestId, 'hidden')
      resize.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', sync)
      window.clearInterval(timer)
      cancelAnimationFrame(frame)
      void api.request({ id, owner, action: 'hide' }).catch(() => {})
    }
  }, [api, id, owner, blank, target, shot, retry, requestId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && full) toggleFull()
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); input.current?.select() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full, toggleFull])

  useEffect(() => {
    if (!api || !status?.ready || !status.visible || status.loading || status.error || shot || target.kind !== 'html'
      || target.mtime === undefined || target.mtime !== status.mtime || conversation === 'new-chat') return
    const key = snapshotKey(conversation, { path: target.path, mtime: target.mtime })
    let disposed = false
    const timer = window.setTimeout(async () => {
      if (await snapshotFor(key) || disposed) return
      const data = await api.request({ id, owner, requestId, action: 'thumbnail', revision: status.revision }).catch(() => {})
      if (!disposed && typeof data === 'string') void rememberSnapshot(key, data)
    }, 650)
    return () => { disposed = true; window.clearTimeout(timer) }
  }, [api, owner, id, target, status, shot, conversation, requestId])

  function command(action: 'reload' | 'back' | 'forward') {
    setError('')
    if (!status) { setRetry(v => v + 1); return }
    void api?.request({ id, owner, action }).catch(err => {
      failed(err)
      markDisplay(id, requestId, 'failed', '请检查文件或本地服务。')
    })
  }
  function go() {
    const url = webAddress(address)
    if (!url) { setError('请输入 HTTP(S) 网址或 localhost 地址'); return }
    setError('')
    setAddress(url)
    pendingAddress.current = true
    input.current?.blur()
    if (blank) patchTab(id, t => ({ ...t, name: new URL(url).hostname, browser: { ...t.browser!, target: { kind: 'web', url } } }))
    else void api?.request({ id, owner, action: 'navigate', url }).catch(failed)
  }
  async function capture() {
    const bounds = viewport.current?.getBoundingClientRect()
    if (!status || !api || !bounds || !canShow()) return
    if (capturing) return
    setCapturing(true)
    setError('')
    try {
      const result = await api.request({ id, owner, requestId, action: 'capture', revision: status.revision })
      if (!result || typeof result === 'string' || !canShow()) return
      const capture = {
        tabId: id, revision: status.revision, width: Math.round(bounds.width), height: Math.round(bounds.height),
        areas: result.targets?.areas, local: target.kind === 'html',
      }
      setShot({ image: result.image, capture, source: target.kind === 'html'
        ? nameOf(target.path) + ' · ' + new Date(status.mtime!).toLocaleString()
        : new URL(status.url).origin })
    } catch (err) { failed(err) }
    finally { setCapturing(false) }
  }
  if (shot) return <AnnotationEditor {...shot} owner={conversation} finish={() => {
    setShot(undefined)
    if (full) toggleFull()
  }} />
  return <section className="flex h-full min-h-0 flex-col bg-zinc-900 text-zinc-200" aria-label="浏览器面板">
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs">
      <Control label="新建浏览器标签" onClick={() => openBrowser(undefined, true)}><Plus size={16} /></Control>
      {target.kind === 'web' && <>
        <Control label="后退" disabled={!status?.back} onClick={() => command('back')}><ArrowLeft size={16} /></Control>
        <Control label="前进" disabled={!status?.forward} onClick={() => command('forward')}><ArrowRight size={16} /></Control>
      </>}
      <Control label="刷新页面" disabled={blank} onClick={() => command('reload')}>
        <RotateCw size={15} className={status?.loading ? 'motion-safe:animate-spin' : ''} />
      </Control>
      {target.kind === 'web' ? <form className="flex min-w-32 flex-1 items-center rounded-lg border border-zinc-700 bg-zinc-900 pl-2 focus-within:border-cyan-300"
        onSubmit={e => { e.preventDefault(); go() }}>
        <Globe size={14} className="shrink-0 text-zinc-400" />
        <input ref={input} aria-label="网址" autoFocus={blank} spellCheck={false} autoComplete="off" value={address}
          onFocus={e => e.target.select()} onChange={e => setAddress(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setAddress(last.current) }}
          className="h-8 min-w-0 flex-1 bg-transparent px-2 outline-none" placeholder="输入网址或 localhost:5173" />
        <button type="submit" className="px-2 py-1 text-cyan-200">前往</button>
      </form> : <span className="min-w-0 flex-1 truncate" title={target.path}>本地预览 · {nameOf(target.path)}</span>}
      {target.kind === 'html'
        ? <Control label="查看源码" onClick={() => void useFileExplorerStore.getState().revealPath(target.path).catch(failed)}><CodeXml size={16} /></Control>
        : <Control label="在系统浏览器中打开" disabled={!last.current} onClick={() => {
          const shell = (window as any).electronAPI?.shell
          void shell?.openExternal(last.current).then((result: { success?: boolean }) => {
            if (result?.success === false) setError('无法使用系统浏览器打开。')
          }).catch(failed)
        }}><ExternalLink size={15} /></Control>}
      <Control label={phone ? '桌面宽度' : '手机宽度'} onClick={() => patchTab(id, t => ({ ...t, browser: { ...t.browser!, phone: !phone } }))}>
        {phone ? <Monitor size={16} /> : <Smartphone size={16} />}
      </Control>
      <button type="button" disabled={capturing || !status?.ready || status.loading || !!status.error} onClick={() => void capture()}
        className="flex h-8 items-center gap-1 rounded-md px-2 text-cyan-200 hover:bg-zinc-800 disabled:opacity-40"><ScanLine size={15} />{capturing ? '准备中…' : '标注'}</button>
      <Control label={full ? '返回分屏' : '全宽展示'} onClick={toggleFull}>{full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</Control>
    </div>
    {(error || status?.error || !api) && <div role="alert" className="shrink-0 bg-amber-950/50 px-3 py-2 text-xs text-amber-100">
      {error || status?.error || '请在 CATIMATION 桌面端预览。'}
      {api && !blank && <button type="button" className="ml-3 min-h-8 underline" onClick={() => command('reload')}>重新加载</button>}
      {error.includes('标签已达') && <PageLimit owner={conversation} current={id} retry={() => command('reload')} />}
    </div>}
    {blank ? <div className="m-auto flex max-w-sm flex-col items-center gap-4 px-4 text-center">
      <Globe size={32} strokeWidth={1.4} className="text-cyan-200" />
      <p className="text-sm">在对话旁打开网页或本地服务</p>
      <p className="text-xs text-zinc-400">浏览内容不会自动发给 Agent。使用「标注」选择要分享的画面。</p>
      <label className="flex items-center gap-2 text-xs text-zinc-300">
        <input type="checkbox" checked={external} onChange={e => { setPreference(e.target.checked); setExternal(e.target.checked) }} />
        聊天中的网页链接默认用系统浏览器打开
      </label>
    </div> : <div ref={viewport} data-testid="browser-viewport" className={'mx-auto min-h-0 w-full flex-1 bg-zinc-900' + (phone ? ' max-w-[390px]' : '')} />}
  </section>
}
