import { isHtml, webAddress, type AssistCommand, type BrowserTabEvent, type PageStatus, type BrowserBridge, type PreviewTarget, type Presentation } from '../../../../shared/agentBrowser'
import { statWorkspaceFile, useFileExplorerStore } from '../file-explorer/store'
import type { FileTab } from '../file-explorer/types'
import { useAgentChatStore } from '../agent-chat/store'
import { useBrowserNotes } from './drafts'
import { annotateSelection, listSelection, openSelection, stopAnnotation } from './annotationAssist'
import { purgeSnapshots } from './snapshots'
import { displayStatus, beginDisplay, forgetDisplay, matchesTarget, resumeDisplay, useReceipts, waitForDisplay } from './receipts'

export const browserApi = () => (window as Window & { electronAPI?: { agentBrowser?: BrowserBridge } }).electronAPI?.agentBrowser
export const pageOwner = () => useAgentChatStore.getState().threadId ?? 'new-chat'
export const nameOf = (path: string) => path.split(/[\\/]/).pop() || path

const pref = 'catimation:open-web-links'
let foregroundEpoch = 0
export function prefersExternal() {
  try { return localStorage.getItem(pref) !== 'internal' } catch { return true }
}
export function setExternal(enabled: boolean) {
  try { localStorage.setItem(pref, enabled ? 'external' : 'internal') } catch { /* optional preference */ }
}

export function patchTab(id: string, update: (t: FileTab) => FileTab) {
  useFileExplorerStore.setState(s => ({ tabs: s.tabs.map(t => t.id === id ? update(t) : t) }))
}

export function openBrowser(target: PreviewTarget = { kind: 'web', url: '' }, fresh = false) {
  const owner = pageOwner()
  const fx = useFileExplorerStore.getState()
  const old = !fresh && fx.tabs.find(tab => {
    const b = tab.browser
    if (!b || b.owner !== owner) return false
    if (target.kind === 'web' && !target.url) return b.target.kind === 'web'
    // Re-opening a local document keeps the browser tab and its width.
    if (target.kind !== 'web' && b.target.kind === target.kind) {
      return b.target.path === target.path
    }
    return matchesTarget(b.target, target, useReceipts.getState().pages[tab.id])
  })
  fx.setFxOpen(true)
  if (old) {
    const state = useReceipts.getState().pages[old.id]?.state
    const retry = state === 'failed' && (target.kind !== 'web' || !!target.url)
    const updated = target.kind !== 'web' && old.browser?.target.kind === target.kind
      && target.mtime !== undefined && (useReceipts.getState().pages[old.id]?.mtime ?? old.browser.target.mtime) !== target.mtime
    if (retry || updated || state === 'expired') {
      if (retry) closeNative(old)
      const requestId = beginDisplay(old.id, old.browser!.nativeOwner)
      patchTab(old.id, t => ({ ...t, browser: { ...t.browser!, requestId, target: retry || updated ? target : t.browser!.target } }))
    } else if (state === 'hidden') {
      // Another tab, a collapsed workspace or a temporary overlay only hid the
      // page. Keep its native request and grant; the show call will restore it.
      resumeDisplay(old.id)
    }
    fx.setActiveTab(old.id)
    fx.requestScrollActiveTabIntoView()
    return old.id
  }
  return addBrowserTab(target, owner, fx.tabs.find(t => t.browser?.owner === owner)?.browser?.nativeOwner ?? crypto.randomUUID())
}

function addBrowserTab(target: PreviewTarget, owner: string, nativeOwner: string, child?: Extract<BrowserTabEvent, { action: 'opened' }>) {
  const id = child?.id ?? 'browser-' + crypto.randomUUID()
  const active = !child || (!child.background && owner === pageOwner() &&
    useFileExplorerStore.getState().activeTabId === child.openerId &&
    !document.querySelector('[data-browser-editor="active"]'))
  const name = target.kind === 'web'
    ? (target.url && webAddress(target.url) ? new URL(webAddress(target.url)!).hostname : '浏览器')
    : nameOf(target.path) + (target.kind === 'file' ? ' · 预览' : '')
  const requestId = beginDisplay(id, nativeOwner, child?.requestId, child?.autoShare)
  const tab: FileTab = {
    kind: 'browser', id, name, path: '', source: 'workspace', diskContent: '', diskMtime: 0,
    state: null, dirty: false, browser: { owner, nativeOwner, requestId, target, openerId: child?.openerId },
  }
  useFileExplorerStore.setState(s => ({
    tabs: [...s.tabs, tab],
    ...(active && { activeTabId: id, openError: null, scrollActiveTabToken: s.scrollActiveTabToken + 1 }),
  }))
  return id
}

// Workspace tree and tab menus share a single, explicit browser action.
// Ordinary clicks keep using the original file viewer.
export async function previewWorkspaceFile(path: string) {
  const owner = pageOwner()
  const { activeTabId } = useFileExplorerStore.getState()
  const canOpen = () => {
    const fx = useFileExplorerStore.getState()
    return owner === pageOwner() && activeTabId === fx.activeTabId && fx.fxOpen && !fx.fxCollapsed &&
      !fx.tabs.some(t => t.path === path && t.dirty) && !document.querySelector('[data-browser-editor="active"]')
  }
  if (!path || !canOpen()) return
  const stat = await statWorkspaceFile(path).catch(() => null)
  if (!canOpen()) return
  if (!stat?.ok) {
    useFileExplorerStore.setState(s => ({
      openError: { path, reason: stat?.reason ?? '', token: (s.openError?.token ?? 0) + 1 },
    }))
    return
  }
  return openBrowser({ kind: isHtml(path) ? 'html' : 'file', path, mtime: stat.mtime })
}

export function revealFile(path: string, at?: { line: number; col?: number }) {
  if (!at && isHtml(path) && browserApi()) {
    openBrowser({ kind: 'html', path })
    return
  }
  return useFileExplorerStore.getState().revealPath(path, at)
}

export function closeNative(tab: FileTab) {
  if (!tab.browser) return
  forgetDisplay(tab.id)
  void browserApi()?.request({ id: tab.id, owner: tab.browser.nativeOwner, action: 'close' }).catch(() => {})
}

// Stopping a response cancels only its in-flight browser action. The page
// remains shared with the same full grant, so the control row never flickers
// through an unshared state and the next turn needs no new confirmation.
function interruptSharing(id: string | null, threadId: string) {
  const page = id && useReceipts.getState().pages[id]
  if (!page || !page.share) return
  const { owner, requestId, revision } = page
  void browserApi()?.request({ action: 'share', change: 'interrupt', viewId: page.share.viewId, id: page.id,
    threadId, owner, requestId, revision }).catch(() => {})
}

function handleNativeTab(event: BrowserTabEvent) {
  const fx = useFileExplorerStore.getState()
  if (event.action === 'closed') {
    const tab = fx.tabs.find(t => t.id === event.id)?.browser
    if (tab?.nativeOwner === event.owner && tab.requestId === event.requestId) void fx.closeTab(event.id)
    return
  }
  const parent = fx.tabs.find(t => t.id === event.openerId)?.browser
  if (fx.tabs.some(t => t.id === event.id)) return
  if (!parent || parent.nativeOwner !== event.owner || parent.requestId !== event.openerRequestId ||
    (event.url !== 'about:blank' && webAddress(event.url) !== event.url)) {
    void browserApi()?.request({ action: 'close', id: event.id, owner: event.owner }).catch(() => {})
    return
  }
  addBrowserTab({ kind: 'web', url: event.url }, parent.owner, parent.nativeOwner, event)
}

/** Release native surfaces even if the chat panel is currently unmounted. */
export function observePages() {
  const offTab = browserApi()?.onTab?.(handleNativeTab)
  // A parked guest continues to publish receipts without a mounted pane.
  const offRuntime = browserApi()?.subscribe?.(status => {
    if (status.retained && status.share?.locked) displayStatus(status, true)
    else if (!status.visible && !status.retained) displayStatus(status, false)
  })
  const endTurn = (threadId: string) => {
    const tab = useFileExplorerStore.getState().tabs.find(t => t.browser?.owner === threadId)
    if (tab?.browser) void browserApi()?.request({ action: 'endTurn', id: tab.id,
      owner: tab.browser.nativeOwner, threadId }).catch(() => {})
  }
  const unsubscribe = useFileExplorerStore.subscribe((next, prev) => {
    if (next.activeTabId !== prev.activeTabId || (!next.fxOpen && prev.fxOpen) ||
      (next.fxCollapsed && !prev.fxCollapsed) || (next.fxViewerCollapsed && !prev.fxViewerCollapsed)) {
      if (next.activeTabId !== prev.activeTabId || !sharedPage()?.share?.locked) foregroundEpoch++
      stopAnnotation()
    }
    if (next.tabs === prev.tabs) return
    const active = next.tabs.find(t => t.id === next.activeTabId)
    if (active?.browser && active.browser.owner !== pageOwner()) {
      const fallback = next.tabs.find(t => t.browser?.owner === pageOwner() || !t.browser)
      useFileExplorerStore.setState({ activeTabId: fallback?.id ?? null })
    }
    for (const t of prev.tabs) {
      if (t.browser && !next.tabs.some(tab => tab.id === t.id)) closeNative(t)
    }
  })
  const focus = new Map<string, string>()
  const remove = (e: Event) => {
    const owner = (e as CustomEvent<string>).detail
    if (!owner) return
    focus.delete(owner)
    void purgeSnapshots(owner)
    useBrowserNotes.setState(s => ({ notes: s.notes.filter(n => n.owner !== owner) }))
    useFileExplorerStore.setState(s => {
      const tabs = s.tabs.filter(t => t.browser?.owner !== owner)
      return { tabs, activeTabId: tabs.some(t => t.id === s.activeTabId) ? s.activeTabId : null }
    })
  }
  const stopTurn = (event: Event) => {
    const owner = (event as CustomEvent<string>).detail
    endTurn(owner)
    if (owner !== pageOwner()) return
    stopAnnotation(owner)
    const page = sharedPage()
    if (page?.share && page.share.access === 'full' && page.share.control === 'active') interruptSharing(page.id, owner)
  }
  window.addEventListener('catimation:browser-stop-turn', stopTurn)
  window.addEventListener('catimation:browser-dispose-thread', remove)
  const chat = useAgentChatStore.subscribe((next, prev) => {
    if (prev.threadId && ((prev.isRunning && !next.isRunning) || next.threadId !== prev.threadId ||
      (prev.isOpen && !next.isOpen))) endTurn(prev.threadId)
    if (prev.isRunning && !next.isRunning && next.threadId && next.threadId === prev.threadId) {
      const page = sharedPage()
      if (page?.share?.lastAction && page.share.control === 'active') interruptSharing(page.id, next.threadId)
    }
    if (prev.isOpen && !next.isOpen) {
      stopAnnotation()
    }
    const resetDraft = !prev.threadId && !next.threadId && prev.collabModeNavigationSequence !== next.collabModeNavigationSequence
    if (!resetDraft && prev.threadId === next.threadId) return
    const old = prev.threadId ?? 'new-chat'
    const owner = next.threadId ?? 'new-chat'
    if (old !== owner || prev.isOpen !== next.isOpen) foregroundEpoch++
    // The first send promotes the unsaved chat. Never discard the page (or its
    // unsent notes) while adopting this chat's real ID, or transfer it on switch.
    const adopt = !prev.threadId && !!next.threadId && prev.isRunning
      && next.messages.some(m => prev.messages.some(p => p.id === m.id && p.role === 'user'))
    if (!adopt) stopAnnotation()
    if (!prev.threadId) {
      useBrowserNotes.setState(s => ({ notes: s.notes.flatMap(n => n.owner !== old ? [n] : adopt ? [{ ...n, owner }] : []) }))
    }
    if (adopt) {
      const id = useFileExplorerStore.getState().activeTabId
      const page = id && useReceipts.getState().pages[id]
      if (page && page.share && (page.state === 'displayed' || page.retained)) {
        const { owner: nativeOwner, requestId, revision, share } = page
        const scope = { id: page.id, owner: nativeOwner, action: 'share' as const, threadId: owner, requestId, revision }
        void browserApi()?.request({ ...scope, change: 'adopt', viewId: share.viewId }).catch(() => {
          void browserApi()?.request({ ...scope, change: 'stop' }).catch(() => {})
        })
      }
    }
    useFileExplorerStore.setState(s => {
      if (adopt) return { tabs: s.tabs.map(t => t.browser?.owner === old
        ? { ...t, browser: { ...t.browser, owner } } : t) }
      const selected = s.tabs.find(t => t.id === s.activeTabId)
      if (selected?.browser) focus.set(old, selected.id)
      const tabs = old === 'new-chat' ? s.tabs.filter(t => t.browser?.owner !== old) : s.tabs
      const pick = tabs.find(t => t.browser?.owner === owner && t.id === focus.get(owner))
      return { tabs, activeTabId: pick?.id ?? (selected && !selected.browser ? selected.id : null) }
    })
  })
  return () => {
    offTab?.()
    offRuntime?.()
    unsubscribe()
    chat()
    window.removeEventListener('catimation:browser-stop-turn', stopTurn)
    window.removeEventListener('catimation:browser-dispose-thread', remove)
  }
}

function foregroundPage() {
  const fx = useFileExplorerStore.getState()
  const tab = fx.tabs.find(t => t.id === fx.activeTabId)
  if (!tab?.browser || tab.browser.owner !== pageOwner()) return
  const page = useReceipts.getState().pages[tab.id]
  if (page && page.owner === tab.browser.nativeOwner && page.requestId === tab.browser.requestId) return page
}

function sharedPage() {
  const page = foregroundPage()
  if (page?.share) return page
}

// A display receipt can precede the auto-share IPC. Wait only for this exact
// tab and request. Never follow focus changes or try to start a new grant.
async function waitForAccess(threadId: string, epoch: number) {
  const start = foregroundPage()
  const fx = useFileExplorerStore.getState()
  if (!start || start.share || !start.autoShare || pageOwner() !== threadId || !fx.fxOpen ||
    fx.fxCollapsed || fx.fxViewerCollapsed || document.querySelector('[data-browser-editor="active"]')) return
  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer)
      unsubscribe()
      offStop()
      offTab()
      resolve()
    }
    const check = () => {
      const page = foregroundPage()
      if (foregroundEpoch !== epoch || pageOwner() !== threadId || page?.id !== start.id ||
        page.requestId !== start.requestId || page.share || !page.autoShare ||
        page.state === 'failed' || page.state === 'expired') done()
    }
    const timer = setTimeout(done, start.state === 'displayed' ? 650 : 5000)
    const unsubscribe = useReceipts.subscribe(check)
    const offStop = useAgentChatStore.subscribe((next, prev) => {
      if (next.threadId !== threadId || !next.isOpen || (prev.isRunning && !next.isRunning)) done()
    })
    const offTab = useFileExplorerStore.subscribe(check)
    check()
    // Re-measure a retained pane even when no resize or focus event fired.
    if (start.state === 'hidden' && !document.hidden) {
      window.dispatchEvent(new CustomEvent('workspace:browser-resync', { detail: start.id }))
    }
  })
}

// Only the locally clicked hand-back control can send this fixed instruction.
// Match both the old manual grant and the new native receipt before sending.
export async function continueAfterResume(previous: PageStatus, owner: string, viewId: string) {
  const chat = useAgentChatStore.getState()
  const page = sharedPage()
  const fx = useFileExplorerStore.getState()
  if (!viewId || owner === 'new-chat' || chat.threadId !== owner || !chat.isOpen || !fx.fxOpen ||
      fx.fxCollapsed || fx.fxViewerCollapsed || document.hidden || previous.share?.control !== 'manual' ||
      previous.share.viewId === viewId || page?.id !== previous.id || page.state !== 'displayed' ||
      page.owner !== previous.owner || page.revision !== previous.revision || page.requestId !== previous.requestId ||
      page.share?.viewId !== viewId || page.share.control !== 'active') return false
  let accepted = false
  const submit = chat.isRunning ? chat.steer : chat.send
  await submit({
    resumeOnly: true, text: '我已交还当前网页，请重新读取页面并继续之前的任务。', images: [],
    confirm: () => { accepted = true },
  })
  return accepted
}

function prepareWebTab(id: string, threadId: string) {
  const b = useFileExplorerStore.getState().tabs.find(t => t.id === id)?.browser
  const page = useReceipts.getState().pages[id]
  if (b?.target.kind !== 'web' || b.owner !== threadId || !page?.autoShare || page.revision >= 0) return
  return browserApi()?.request({ action: 'prepare', id, requestId: b.requestId, threadId,
    owner: b.nativeOwner, target: b.target })
}

async function manageTabs(params: Record<string, unknown>, threadId?: string) {
  const chat = useAgentChatStore.getState()
  const fx = useFileExplorerStore.getState()
  if (!browserApi() || !threadId || threadId === 'new-chat' || chat.threadId !== threadId || !chat.isOpen ||
      !chat.isRunning || document.querySelector('[data-browser-editor="active"]')) throw new Error('需要当前对话和正在进行的回复。')
  const tabs = fx.tabs.flatMap(t => {
    const b = t.browser
    const p = useReceipts.getState().pages[t.id]
    if (b?.owner !== threadId || b.target.kind !== 'web' || !b.target.url || !p?.autoShare ||
        p.owner !== b.nativeOwner || p.requestId !== b.requestId || p.sharing === false) return []
    const url = webAddress(p.address ?? b.target.url)
    return [{ tabId: t.id, active: t.id === fx.activeTabId, origin: url ? new URL(url).origin : '', state: p.state,
      ...(p.retained && { retained: true }) }]
  })
  const { action, tabId } = params
  if (action === 'list') return { tabs }
  const active = foregroundPage()
  if (active && (!active.autoShare || active.share && active.share.control !== 'active')) throw new Error('用户已暂停、接管或停止共享。')
  if (action === 'new') {
    const url = typeof params.url === 'string' && webAddress(params.url)
    if (!url) throw new Error('新建标签需要 HTTP(S) 网址')
    const id = openBrowser({ kind: 'web', url }, true)
    try { await prepareWebTab(id, threadId) } catch (error) {
      await fx.closeTab(id)
      throw error
    }
    return { tabId: id, opened: true }
  }
  if (typeof tabId !== 'string' || !tabs.some(t => t.tabId === tabId)) throw new Error('请从当前对话的共享标签列表选择。')
  if (action === 'close') return { tabId, closed: await fx.closeTab(tabId) }
  if (action !== 'select') throw new Error('不支持的标签操作。')
  fx.setFxOpen(true)
  if (fx.activeTabId !== tabId) {
    resumeDisplay(tabId)
    fx.setActiveTab(tabId)
    fx.requestScrollActiveTabIntoView()
  }
  return { tabId, selected: true }
}

/** The tool supplies no owner or authority. Re-check foreground after IPC
 * too, as a thread switch can beat React's native-view cleanup. */
export async function assistBrowser(tool: 'browser_tabs' | 'browser_lock' | 'browser_take_screenshot' | 'browser_read' | 'browser_fill' | 'browser_back' | 'browser_scroll' | 'browser_handoff' | 'browser_snapshot' | 'browser_click' | 'browser_select' | 'browser_annotate',
  params: Record<string, unknown>, threadId?: string) {
  if (tool === 'browser_tabs') return manageTabs(params, threadId)
  const api = browserApi()
  const epoch = foregroundEpoch
  const current = () => {
    const chat = useAgentChatStore.getState()
    const fx = useFileExplorerStore.getState()
    if (epoch !== foregroundEpoch || !threadId || threadId === 'new-chat' || chat.threadId !== threadId || !chat.isOpen ||
      document.querySelector('[data-browser-editor="active"]')) return
    const page = sharedPage()
    if ((!fx.fxOpen || fx.fxCollapsed || fx.fxViewerCollapsed) && !(page?.share?.locked && page.retained && chat.isRunning)) return
    return page?.retained || (page?.state === 'displayed' && !document.hidden) ? page : undefined
  }
  if (tool === 'browser_annotate' || tool === 'browser_select') {
    const chat = useAgentChatStore.getState()
    const fx = useFileExplorerStore.getState()
    const id = fx.activeTabId
    if (!id || !threadId || threadId === 'new-chat' || chat.threadId !== threadId || !chat.isOpen || !chat.isRunning ||
        !fx.fxOpen || fx.fxCollapsed || fx.fxViewerCollapsed || document.hidden ||
        !fx.tabs.some(t => t.id === id && t.browser?.owner === threadId))
      throw new Error('请先打开当前对话的浏览器并共享标注。')
    if (tool === 'browser_annotate') return annotateSelection(threadId, id, params)
    const selection = listSelection(threadId, id)
    if (selection && params.viewId === undefined) return selection
    if (!params.viewId) throw new Error('请用户允许 Agent 标注，或用全部权限共享网页并提供 viewId。')
  }
  // Only passive requests may wait across transient occlusion. Never queue
  // an input event, follow a tab switch or substitute a different viewId.
  if ((tool === 'browser_read' || tool === 'browser_take_screenshot' || tool === 'browser_snapshot') && threadId && !sharedPage()) {
    const running = useAgentChatStore.getState().isRunning
    await waitForAccess(threadId, epoch)
    if (running && !useAgentChatStore.getState().isRunning) throw new Error('当前回复已结束，网页请求已取消。')
  }
  const page = current()
  if (!api || !threadId || !page?.share) {
    const tab = threadId === pageOwner() && epoch === foregroundEpoch && foregroundPage()
    if (!tab) throw new Error('当前对话的浏览器标签已切换或关闭，请重新读取当前页。')
    if (document.querySelector('[data-browser-editor="active"]')) throw new Error('当前正在标注，请先退出标注再操作网页。')
    if (tab.state === 'failed') throw new Error('网页加载失败，请检查页面提示。')
    if (!tab.autoShare && !tab.share) throw new Error('当前标签已停止共享，请等待用户重新开启。')
    if (document.hidden) throw new Error('后台网页尚未就绪，请稍后重新读取当前页。')
    if (tab.state === 'hidden') throw new Error('浏览器面板被遮挡或尚未恢复显示，请检查弹窗或展开面板。')
    if (tab.state !== 'displayed' || (tab.autoShare && !tab.share)) throw new Error('网页正在加载或同步共享，请稍后重新读取。')
    if (tab.share) throw new Error('当前对话的网页暂不可操作，请恢复可见窗口。')
    throw new Error('当前标签已停止共享，请等待用户重新开启。')
  }
  const { access, control, viewId } = page.share
  if (control !== 'active') throw new Error('用户已暂停或接管，请等待用户交还，不要重试。')
  if (tool !== 'browser_read' && params.viewId !== viewId) throw new Error('共享已变化，请重新读取当前页。')
  let operation: AssistCommand['operation']
  let click: Pick<AssistCommand, 'target' | 'snapshotId' | 'text'> | undefined
  if (tool === 'browser_read') operation = 'read'
  else if (tool === 'browser_lock') {
    if (access !== 'full' || !useAgentChatStore.getState().isRunning ||
        (params.action !== 'lock' && params.action !== 'unlock')) throw new Error('独占操作需要当前回复和全部权限。')
    operation = params.action
  }
  else if (tool === 'browser_take_screenshot') {
    if (access !== 'full') throw new Error('截图需要全部权限。')
    operation = 'screenshot'
  }
  else if (tool === 'browser_back') {
    if (access !== 'full' || !useAgentChatStore.getState().isRunning) throw new Error('返回需要当前回复和全部权限。')
    operation = 'back'
  }
  else if (tool === 'browser_handoff') operation = 'handoff'
  else if (tool === 'browser_select') {
    if (access !== 'full') throw new Error('请用户在共享栏开启「全部权限」，或在标注编辑器内允许 Agent 标注。')
    operation = 'select'
  }
  else if (tool === 'browser_snapshot' || tool === 'browser_click' || tool === 'browser_fill') {
    if (access !== 'full') throw new Error('需要用户在共享栏选择「全部权限」。')
    if (tool === 'browser_click' || tool === 'browser_fill') {
      if (!useAgentChatStore.getState().isRunning) throw new Error('当前回复已结束，无法请求点击。')
      const { target, snapshotId } = params
      if (typeof target !== 'string' || !/^e[1-9]\d{0,2}$/.test(target) || typeof snapshotId !== 'string' || !snapshotId)
        throw new Error('请先获取当前网页的控件快照。')
      click = { target, snapshotId }
      if (tool === 'browser_fill') {
        if (typeof params.text !== 'string' || params.text.length > 50000) throw new Error('请输入不超过50000字符的文字。')
        click.text = params.text
        operation = 'fill'
      } else operation = 'click'
    } else operation = 'snapshot'
  }
  else if (tool === 'browser_scroll' && access !== 'read' && (params.direction === 'up' || params.direction === 'down' || params.direction === 'left' || params.direction === 'right')) operation = params.direction
  else {
    throw new Error('需要用户允许翻页，可向上、下、左、右翻页。')
  }
  const { id, owner, revision, requestId } = page
  // Permission alone never captures the page. Start exclusive input on the
  // first control inspection or action in an active full-access turn.
  const autoLock = access === 'full' && useAgentChatStore.getState().isRunning &&
    ['snapshot', 'click', 'fill', 'up', 'down', 'left', 'right', 'back'].includes(operation)
  // A terminal event can arrive before the native preview is even on screen.
  // Watch only during native dispatch or capture, leaving ordinary turns shared.
  const unsubscribe = operation === 'click' || operation === 'fill' || operation === 'select' ? useAgentChatStore.subscribe((next, prev) => {
    if (prev.isRunning && !next.isRunning && next.threadId === threadId && current()?.share?.viewId === viewId)
      interruptSharing(id, threadId)
  }) : undefined
  let result
  try {
    result = await api.assist({ id, owner, revision, requestId, threadId, action: 'assist', operation, viewId, ...click, ...(autoLock && { autoLock: true }),
      ...(operation === 'screenshot' && { fullPage: params.fullPage === true }),
      ...(operation === 'snapshot' && params.take_screenshot_afterwards === true && { screenshot: true }) })
  } finally {
    unsubscribe?.()
  }
  if ((operation === 'click' || operation === 'back') && result.status === 'navigated') {
    const dest = foregroundPage()
    const child = useFileExplorerStore.getState().tabs.find(t => t.id === dest?.id)?.browser
    const expected = result.navigation === 'newTab'
      ? dest?.id === result.destinationId && child?.openerId === id && foregroundEpoch === epoch + 1
      : dest?.id === id && dest.requestId === requestId && foregroundEpoch === epoch
    if (expected && dest && dest.owner === owner && pageOwner() === threadId &&
      dest.autoShare && (!dest.share || dest.share.control === 'active')) {
      return { status: 'navigated', navigation: result.navigation }
    }
    return { status: 'unverified' }
  }
  if (operation === 'unlock' && result.locked === false) return { locked: false }
  const next = current()
  if (next?.id !== id || next.revision !== revision || next.requestId !== requestId ||
    (next.share?.viewId !== viewId && !(result.handedOff && next.share?.control === 'manual'))) {
    if (operation === 'click' || operation === 'fill') return { status: result.status === 'blocked' ? 'blocked' : 'unverified' }
    throw new Error('共享已结束或页面已切换。')
  }
  if (operation === 'back' && result.returnToOpener) {
    const fx = useFileExplorerStore.getState()
    const openerId = fx.tabs.find(t => t.id === id)?.browser?.openerId
    const opener = fx.tabs.find(t => t.id === openerId)
    if (!opener?.browser || opener.browser.owner !== threadId || opener.browser.nativeOwner !== owner ||
      !useAgentChatStore.getState().isRunning) throw new Error('来源页面已关闭或切换。')
    resumeDisplay(opener.id)
    fx.setActiveTab(opener.id)
    fx.requestScrollActiveTabIntoView()
    return { status: 'navigated', navigation: 'opener' }
  }
  if (result.handedOff) return { handedOff: true }
  if (operation === 'select') {
    const target = useFileExplorerStore.getState().tabs.find(t => t.id === id)?.browser?.target
    const frozen = result.selection
    if (!frozen || !target || !useAgentChatStore.getState().isRunning) throw new Error('无法进入标注。')
    const { image, width, height, targets } = frozen
    const source = target.kind === 'web' ? new URL(page.address || target.url).origin : nameOf(target.path)
    return openSelection(threadId, { image, source, capture: {
      tabId: id, revision, width, height, local: target.kind !== 'web', picking: false,
      sessionId: crypto.randomUUID(), areas: targets?.clipped ? undefined : targets?.areas,
    } })
  }
  // Never forward a host-only capture (even on an unexpected IPC response).
  const { screenshotJpeg, selection: _private, destinationId: _tab, returnToOpener: _opener, ...publicResult } = result
  return { ...publicResult, viewId, access,
    ...(operation === 'read' && page.share.locked && { locked: true }),
    ...((operation === 'screenshot' || operation === 'snapshot' && params.take_screenshot_afterwards === true) && screenshotJpeg && { screenshotJpeg }) }
}

type FileBridge = { fs: { stat(path: string): Promise<{ ok: boolean; size: number; mtime: number }> } }

/** Separate the recorded result from the foreground navigation. No DOM or page contents go to MCP. */
export async function present(tool: string, params: Record<string, unknown>, owner?: string): Promise<Presentation> {
  if (!owner || !browserApi()) throw new Error('无法确认浏览器或对话归属')
  const foreground = (allowShared = false) => {
    const chat = useAgentChatStore.getState()
    // Don't let file delivery replace the user's annotation editor or a page
    // that the Agent is actively using. browser_open is different: it is the
    // explicit navigation path, so it may reuse or add a tab while the old
    // conversation page remains shared in the background.
    return chat.isOpen && chat.threadId === owner && params.open !== false
      && (allowShared || !sharedPage()) && !document.querySelector('[data-browser-editor="active"]')
  }
  async function report(target: PreviewTarget, allowShared = false) {
    if (!foreground(allowShared)) return { display: { state: 'hidden' as const, requestId: crypto.randomUUID() } }
    const id = openBrowser(target)
    if (target.kind === 'web' && owner && owner !== 'new-chat') {
      try { await prepareWebTab(id, owner) } catch (error) {
        await useFileExplorerStore.getState().closeTab(id)
        throw error
      }
    }
    const active = () => {
      const fx = useFileExplorerStore.getState()
      return !document.hidden && foreground(allowShared) && fx.activeTabId === id && fx.fxOpen && !fx.fxCollapsed && !fx.fxViewerCollapsed
    }
    return { display: await waitForDisplay(id, target, active) }
  }
  if (tool === 'browser_open') {
    const url = webAddress(String(params.url ?? ''))
    if (!url) throw new Error('仅支持 HTTP(S) 网址')
    const opened = foreground(true)
    const target = { kind: 'web' as const, url }
    return { files: [], url, opened, ...await report(target, true) }
  }
  const fs = (window as unknown as { electronAPI: FileBridge }).electronAPI.fs
  const list = params.files as Array<{ path: string; description?: string }>
  if (!Array.isArray(list) || !list.length || list.length > 8) throw new Error('请提供 1–8 个工作区文件')
  const files = await Promise.all(list.map(async file => {
    if (!/^(?:[a-z]:[\\/]|\/)/i.test(file.path)) throw new Error('请提供绝对路径')
    const stat = await fs.stat(file.path)
    if (!stat.ok) throw new Error('文件不存在或不在工作区内 · ' + nameOf(file.path))
    return { path: file.path, description: file.description, size: stat.size, mtime: stat.mtime }
  }))
  const preview = files.find(file => isHtml(file.path))
  const opened = !!preview && params.open === true && foreground(true)
  const receipt = preview && params.open === true
    ? await report({ kind: 'html', path: preview.path, mtime: preview.mtime }, true) : {}
  return { files, opened, ...receipt }
}
