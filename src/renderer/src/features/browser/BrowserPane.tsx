import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, CodeXml, Ellipsis, ExternalLink, Globe, Monitor, MousePointer2, RotateCw, ScanLine, ScreenShare, ScreenShareOff, Smartphone } from 'lucide-react'
import { webAddress, MAX_LIVE_PAGES, type PageCommand, type PageStatus, type ShareChange } from '../../../../shared/agentBrowser'
import { useFileExplorerStore } from '../file-explorer/store'
import type { FileTab } from '../file-explorer/types'
import { anchorAt, WorkspaceMenu, workspaceDialogVisible, type MenuAnchor } from '../file-explorer/WorkspaceMenu'
import { browserApi, continueAfterResume, nameOf, pageOwner, patchTab, prefersExternal, setExternal } from './pages'
import { displayStatus, markDisplay, setAutoShare, useReceipts } from './receipts'
import { ShareBar } from './ShareBar'
import { AnnotationEditor } from './annotations'
import { bindOpener, type FrozenPage } from './annotationAssist'
import { rememberSnapshot, snapshotFor, snapshotKey } from './snapshots'

function PageLimit({ owner, current, retry }: { owner: string; current: string; retry: () => void }) {
  const tabs = useFileExplorerStore(s => s.tabs)
  return <div className="my-2 max-h-40 overflow-auto">
    <p>最多保留 {MAX_LIVE_PAGES} 个活动页面。请先保存表单，再关闭不需要的页面。其他会话的标签请回原会话关闭。</p>
    {tabs.filter(t => t.id !== current && t.browser?.owner === owner &&
      (t.browser.target.kind !== 'web' || t.browser.target.url)).map(t =>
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

function OpenPages({ owner, current }: { owner: string; current: string }) {
  const tabs = useFileExplorerStore(s => s.tabs)
  const receipts = useReceipts(s => s.pages)
  const pages = tabs.filter(t => t.id !== current && t.browser?.owner === owner &&
    (t.browser.target.kind !== 'web' || t.browser.target.url)).slice(-5).reverse()
  if (!pages.length) return <p className="text-sm">在对话旁打开网页或本地服务</p>
  return <section aria-label="本对话已打开" className="w-full text-left">
    <h3 className="mb-2 px-2 text-[13px] text-zinc-400">本对话已打开</h3>
    {pages.map(t => {
      const target = t.browser!.target
      const domain = target.kind === 'web' && webAddress(receipts[t.id]?.address || target.url)
      const hint = domain ? new URL(domain).host : '本地预览'
      return <button key={t.id} type="button" onClick={() => useFileExplorerStore.getState().setActiveTab(t.id)}
        className="flex h-10 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-zinc-800">
        <Globe size={15} className="shrink-0 text-zinc-400" />
        <span className="truncate">{t.name}</span>
        <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-zinc-400">{hint}</span>
      </button>
    })}
  </section>
}

export function BrowserPane({ tab, full, toggleFull }: { tab: FileTab; full: boolean; toggleFull: () => void }) {
  const { owner: conversation, nativeOwner: owner, requestId, target, phone } = tab.browser!
  const id = tab.id
  const api = browserApi()
  const initial = target.kind === 'web' ? target.url : ''
  const [status, setStatus] = useState<PageStatus>()
  const autoShare = useReceipts(s => s.pages[id]?.requestId === requestId ? s.pages[id]?.autoShare : false)
  const autoShareAttempt = useRef('')
  const [address, setAddress] = useState(initial)
  const [external, setPreference] = useState(prefersExternal)
  const [more, setMore] = useState<MenuAnchor>()
  const toolbar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!more || !toolbar.current) return
    const observer = new ResizeObserver(() => {
      if (!more.trigger.getClientRects().length) setMore(undefined)
    })
    observer.observe(toolbar.current)
    return () => observer.disconnect()
  }, [more])
  const [error, setError] = useState('')
  const shareRow = useRef<HTMLDivElement>(null)
  const [frozenHeight, setFrozenHeight] = useState<number>()
  const capturing = frozenHeight !== undefined
  const [shot, setShot] = useState<FrozenPage>()
  useLayoutEffect(() => {
    if (!shot && !capturing) return bindOpener({ tabId: id, owner: conversation, open: setShot })
  }, [id, conversation, shot, capturing])
  const viewport = useRef<HTMLDivElement>(null)
  const uncovered = useRef(false)
  const canShow = () => {
    const fx = useFileExplorerStore.getState()
    return uncovered.current && (!document.hidden || target.kind !== 'file') && fx.activeTabId === id && fx.fxOpen && !fx.fxCollapsed && !fx.fxViewerCollapsed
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
    const name = target.kind === 'file' ? nameOf(target.path) + ' · 预览'
      : next.title || (target.kind === 'html' ? nameOf(target.path) : next.url)
    if (name && name !== tab.name) patchTab(id, t => ({ ...t, name }))
  }), [id, owner, api, tab.name, target, requestId])

  // A browser opened by the user or Agent is shared in full by default. The
  // handshake remains local and explicit in the native bridge, but there is no
  // extra confirmation click. A user who presses Stop opts out until they
  // start sharing again in this tab.
  useEffect(() => {
    if (!autoShare || !api || blank || shot || capturing || !status || status.requestId !== requestId ||
      !status.ready || (!status.visible && !status.retained) || status.loading || status.error || status.share) return
    const attempt = requestId + ':' + status.revision
    if (autoShareAttempt.current === attempt) return
    autoShareAttempt.current = attempt
    void api.request({
      id, owner, action: 'share', change: target.kind === 'file' ? 'start' : 'startFull',
      requestId, revision: status.revision, threadId: conversation,
    }).then(() => {
      // Let a later revision retry after annotation capture deliberately revokes
      // the native grant. Until then status.share prevents another request.
      if (autoShareAttempt.current === attempt) autoShareAttempt.current = ''
    }, () => {
      // Loading and conversation switches race with this request. The next
      // ready/visible status retries without surfacing a transient warning.
      if (autoShareAttempt.current === attempt) autoShareAttempt.current = ''
    })
  }, [api, autoShare, blank, capturing, conversation, id, owner, requestId, shot, status, target.kind])

  useLayoutEffect(() => {
    const node = viewport.current
    if (!node || !api || blank || shot) return
    let previous = 'initial'
    let waitingForBounds = false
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
      const covered = (document.hidden && target.kind === 'file') || width < 4 || height < 4 ||
        Array.from(document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"],[hidden]),dialog[open],[data-workspace-menu]')).some(dialog => {
          const r = dialog.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && r.left < x + width && r.right > x
            && r.top < y + height && r.bottom > y && getComputedStyle(dialog).visibility !== 'hidden'
        }) ||
        [0.03, 0.5, 0.97].some(u => [0.03, 0.5, 0.97].some(v => {
          const hit = document.elementFromPoint(x + width * u, y + height * v)
          // Coordinates outside the window (for example while the workspace is
          // sliding closed) have no hit target and are necessarily covered.
          return !hit || (!node.contains(hit) && !hit.closest('[data-browser-passive-overlay]'))
        }))
      const key = covered ? '' : [x, y, width, height, window.devicePixelRatio].join(',')
      if (previous === key) return
      previous = key
      uncovered.current = !covered
      if (covered) markDisplay(id, requestId, 'hidden')
      const cmd: PageCommand = covered ? { id, owner, action: 'hide' }
        : { id, owner, requestId, action: 'show', target, bounds: { x, y, width, height } }
      void api.request(cmd).catch(err => {
        if (stopped || previous !== key) return
        // On startup or restore the native content size can lag the DOM for
        // one layout tick. Re-measure once on the next scheduled sync.
        if (cmd.action === 'show' && !waitingForBounds && String(err).includes('预览区域不可见')) {
          waitingForBounds = true
          previous = 'remeasure'
          uncovered.current = false
          return
        }
        failed(err)
        markDisplay(id, requestId, 'failed', err instanceof Error ? err.message : String(err))
      })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      if (document.hidden) sync()
      else frame = requestAnimationFrame(sync)
    }
    // When a previously occluded window is restored the DOM rectangle may
    // be identical. Push a new show receipt anyway, including its current DPI.
    const resync = () => {
      previous = 'restore'
      sync()
    }
    const resyncTab = (event: Event) => {
      if ((event as CustomEvent<string>).detail === id && useFileExplorerStore.getState().activeTabId === id) resync()
    }
    window.addEventListener('workspace:browser-resync', resyncTab)
    const resize = new ResizeObserver(schedule)
    resize.observe(node)
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', resync)
    window.addEventListener('focus', resync)
    window.addEventListener('workspace:overlay', sync)
    timer = window.setInterval(schedule, 180)
    sync()
    return () => {
      stopped = true
      uncovered.current = false
      markDisplay(id, requestId, 'hidden')
      window.removeEventListener('workspace:browser-resync', resyncTab)
      resize.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', resync)
      window.removeEventListener('focus', resync)
      window.removeEventListener('workspace:overlay', sync)
      window.clearInterval(timer)
      cancelAnimationFrame(frame)
      void api.request({ id, owner, action: 'hide' }).catch(() => {})
    }
  }, [api, id, owner, blank, target, shot, retry, requestId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || shot) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l' && !workspaceDialogVisible()) {
        e.preventDefault()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shot])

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

  function changeShare(change: ShareChange, sendContinue = false) {
    if (!api || !status || pageOwner() !== conversation || (change !== 'stop' && !canShow())) return
    setError('')
    setAutoShare(id, requestId, change !== 'stop')
    void api.request({ id, owner, action: 'share', change, requestId, revision: status.revision,
      viewId: status.share?.viewId, threadId: conversation }).then(async result => {
      if (!sendContinue || change !== 'resume' || !canShow() || pageOwner() !== conversation) return
      const accepted = typeof result === 'string' && await continueAfterResume(status, conversation, result)
      if (!accepted && canShow() && pageOwner() === conversation) setError('继续指令未发送，请核对共享状态。')
    }, () => setError('页面已变化，请重试当前操作。'))
  }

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
  async function capture(picking = false) {
    const bounds = viewport.current?.getBoundingClientRect()
    if (!status || !api || !bounds || !canShow()) return
    if (capturing) return
    // Revoking sharing emits a status before capturePage resolves. Keep the
    // native viewport at the measured size until the editor has its pixels.
    setFrozenHeight(shareRow.current?.getBoundingClientRect().height ?? 0)
    setError('')
    try {
      const result = await api.request({ id, owner, requestId, action: 'capture', revision: status.revision, viewId: status.share?.viewId })
      if (!result || typeof result === 'string' || !canShow()) return
      const capture = {
        tabId: id, revision: status.revision, width: Math.round(bounds.width), height: Math.round(bounds.height),
        areas: result.targets?.clipped ? undefined : result.targets?.areas, local: target.kind !== 'web', picking,
        sessionId: result.sessionId,
      }
      setShot({ image: result.image, capture, source: target.kind !== 'web'
        ? nameOf(target.path) + ' · ' + new Date(status.mtime!).toLocaleString()
        : new URL(status.url).origin })
    } catch (err) { failed(err) }
    finally { setFrozenHeight(undefined) }
  }
  const togglePhone = () => patchTab(id, t => ({ ...t, browser: { ...t.browser!, phone: !phone } }))
  const openOutside = () => {
    const shell = window.electronAPI?.shell
    void shell?.openExternal(last.current).then(result => {
      if (result?.success === false) setError('无法使用系统浏览器打开。')
    }).catch(failed)
  }
  const secondary = target.kind !== 'web'
    ? { label: target.kind === 'html' ? '查看源码' : '在文件查看器中打开', run: () => void useFileExplorerStore.getState().revealPath(target.path).catch(failed), icon: <CodeXml size={16} /> }
    : { label: '在系统浏览器中打开', run: openOutside, disabled: !last.current, icon: <ExternalLink size={15} /> }
  const device = { label: phone ? '桌面宽度' : '手机宽度', run: togglePhone,
    icon: phone ? <Monitor size={16} /> : <Smartphone size={16} /> }

  const sharing = status?.share
  const shareLabel = sharing ? '停止共享' : '共享当前页给 Agent'
  const source = target.kind === 'web' ? webAddress(status?.url || '') : null
  if (shot) return <AnnotationEditor {...shot} owner={conversation} finish={() => {
    setShot(undefined)
    if (full) toggleFull()
  }} />
  return <section className="flex h-full min-h-0 flex-col bg-zinc-900 text-zinc-200" aria-label="浏览器面板">
    <div ref={toolbar} data-testid="browser-toolbar" className="flex min-h-11 shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950 px-2 text-[13px] @max-[460px]:gap-0 @max-[460px]:px-1 @max-[280px]:flex-wrap">
      {target.kind === 'web' && <>
        <Control label="后退" disabled={!status?.back} onClick={() => command('back')}><ArrowLeft size={16} /></Control>
        <Control label="前进" disabled={!status?.forward} onClick={() => command('forward')}><ArrowRight size={16} /></Control>
      </>}
      <Control label="刷新页面" disabled={blank} onClick={() => command('reload')}>
        <RotateCw size={15} className={status?.loading ? 'motion-safe:animate-spin' : ''} />
      </Control>
      {target.kind === 'web' ? <form className="flex min-w-0 flex-1 items-center rounded-lg border border-transparent pl-2 @max-[280px]:order-first @max-[280px]:basis-full hover:bg-zinc-900 focus-within:border-zinc-600 focus-within:bg-zinc-900"
        onSubmit={e => { e.preventDefault(); go() }}>
        <Globe size={14} className="shrink-0 text-zinc-400" />
        <input ref={input} aria-label="网址" autoFocus={blank} spellCheck={false} autoComplete="off" value={address}
          onFocus={e => e.target.select()} onChange={e => setAddress(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setAddress(last.current) }}
          className="h-8 min-w-0 flex-1 bg-transparent px-2 outline-none" placeholder="输入网址或 localhost" />
        <button type="submit" className="shrink-0 px-2 py-1 text-zinc-300 @max-[540px]:sr-only">前往</button>
      </form> : <span className="min-w-0 flex-1 truncate @max-[280px]:order-first @max-[280px]:basis-full" title={target.path}>本地预览 · {nameOf(target.path)}</span>}
      <div className="flex shrink-0 items-center gap-1 @max-[410px]:hidden">
        <Control label={secondary.label} onClick={secondary.run} disabled={secondary.disabled}>{secondary.icon}</Control>
        <Control label={device.label} onClick={device.run}>{device.icon}</Control>
      </div>
      <button type="button" title="更多浏览器操作" aria-label="更多浏览器操作" aria-expanded={!!more}
        onClick={e => setMore(more ? undefined : anchorAt(e.currentTarget))}
        className="hidden size-8 shrink-0 items-center justify-center rounded-md text-zinc-300 hover:bg-zinc-800 @max-[410px]:inline-flex">
        <Ellipsis size={16} />
      </button>
      {more && <WorkspaceMenu label="浏览器操作" anchor={more} close={() => setMore(undefined)} rows={() => [secondary, device]} />}
      {!blank && <button type="button" title={shareLabel} aria-label={shareLabel}
        aria-expanded={!!sharing} disabled={capturing || (!sharing && (!status?.ready || status.loading || !!status.error))}
        onClick={() => sharing ? changeShare('stop') : changeShare(target.kind === 'file' ? 'start' : 'startFull')}
        className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 hover:bg-zinc-800 focus-visible:outline-cyan-300 disabled:opacity-40 aria-expanded:bg-zinc-800">
        {sharing ? <ScreenShareOff size={16} /> : <ScreenShare size={16} />}
        {sharing ? <span>停止<span className="@max-[520px]:sr-only">共享</span></span>
          : <span className="@max-[520px]:sr-only">共享</span>}
      </button>}
      {target.kind === 'web' && !blank && <Control label="点选元素" disabled={capturing || !status?.ready || status.loading || !!status.error}
        onClick={() => void capture(true)}><MousePointer2 size={15} /></Control>}
      <button type="button" disabled={capturing || !status?.ready || status.loading || !!status.error} onClick={() => void capture()}
        aria-label="标注" title="标注 · 冻结画面，单击选取或拖动框选"
        className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-zinc-100 hover:bg-zinc-800 disabled:opacity-40"><ScanLine size={15} />
        <span className="@max-[520px]:sr-only">{capturing ? '准备中…' : '标注'}</span>
      </button>
    </div>
    <div ref={shareRow} className="shrink-0" style={{ height: frozenHeight }}>
      {!capturing && sharing && <ShareBar canClick={target.kind !== 'file'} share={sharing} change={changeShare}
        resumeAndContinue={conversation === 'new-chat' ? undefined : () => changeShare('resume', true)}
        source={target.kind === 'web' ? source ? new URL(source).origin : '当前网页' : nameOf(target.path)} />}
    </div>
    {(error || status?.error || !api) && <div role="alert" className="shrink-0 bg-amber-950/50 px-3 py-2 text-xs text-amber-100">
      {error || status?.error || '请在 CATIMATION 桌面端预览。'}
      {api && !blank && <button type="button" className="ml-3 min-h-8 underline" onClick={() => command('reload')}>重新加载</button>}
      {error.includes('标签已达') && <PageLimit owner={conversation} current={id} retry={() => command('reload')} />}
    </div>}
    {blank ? <div className="mx-auto mt-[min(14vh,128px)] flex w-full max-w-md flex-col items-start gap-4 overflow-auto px-6 pb-6">
      <OpenPages owner={conversation} current={id} />
      <p className="text-xs text-zinc-400">打开网页后会自动共享给当前对话的 Agent，默认全部权限，可直接翻页、点击和协作标注，无需逐次确认。你可以随时暂停、接管或停止。</p>
      <label className="flex items-center gap-2 text-xs text-zinc-300">
        <input type="checkbox" checked={external} onChange={e => { setPreference(e.target.checked); setExternal(e.target.checked) }} />
        聊天中的网页链接默认用系统浏览器打开
      </label>
    </div> : <div ref={viewport} data-testid="browser-viewport" className={'mx-auto min-h-0 w-full flex-1 bg-zinc-900' + (phone ? ' max-w-[390px]' : '')} />}
  </section>
}
