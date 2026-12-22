import { isHtml, webAddress, type AssistCommand, type PageStatus, type BrowserBridge, type PreviewTarget, type Presentation } from '../../../../shared/agentBrowser'
import { statWorkspaceFile, useFileExplorerStore } from '../file-explorer/store'
import type { FileTab } from '../file-explorer/types'
import { useAgentChatStore } from '../agent-chat/store'
import { useBrowserNotes } from './drafts'
import { annotateSelection, listSelection, openSelection, stopAnnotation } from './annotationAssist'
import { purgeSnapshots } from './snapshots'
import { beginDisplay, forgetDisplay, matchesTarget, resumeDisplay, useReceipts, waitForDisplay } from './receipts'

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
  const id = 'browser-' + crypto.randomUUID()
  const nativeOwner = fx.tabs.find(t => t.browser?.owner === owner)?.browser?.nativeOwner ?? crypto.randomUUID()
  const name = target.kind === 'web'
    ? (target.url && webAddress(target.url) ? new URL(webAddress(target.url)!).hostname : '浏览器')
    : nameOf(target.path) + (target.kind === 'file' ? ' · 预览' : '')
  const requestId = beginDisplay(id, nativeOwner)
  const tab: FileTab = {
    kind: 'browser', id, name, path: '', source: 'workspace', diskContent: '', diskMtime: 0,
    state: null, dirty: false, browser: { owner, nativeOwner, requestId, target },
  }
  useFileExplorerStore.setState(s => ({
    tabs: [...s.tabs, tab], activeTabId: id, openError: null, scrollActiveTabToken: s.scrollActiveTabToken + 1,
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

/** Release native surfaces even if the chat panel is currently unmounted. */
export function observePages() {
  const unsubscribe = useFileExplorerStore.subscribe((next, prev) => {
    if (next.activeTabId !== prev.activeTabId || (!next.fxOpen && prev.fxOpen) ||
      (next.fxCollapsed && !prev.fxCollapsed) || (next.fxViewerCollapsed && !prev.fxViewerCollapsed)) {
      foregroundEpoch++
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
    if (owner !== pageOwner()) return
    stopAnnotation(owner)
    const page = sharedPage()
    if (page?.share && page.share.access === 'full' && page.share.control === 'active') interruptSharing(page.id, owner)
  }
  window.addEventListener('catimation:browser-stop-turn', stopTurn)
  window.addEventListener('catimation:browser-dispose-thread', remove)
  const chat = useAgentChatStore.subscribe((next, prev) => {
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
      if (page && page.share && page.state === 'displayed') {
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
    unsubscribe()
    chat()
    window.removeEventListener('catimation:browser-stop-turn', stopTurn)
    window.removeEventListener('catimation:browser-dispose-thread', remove)
  }
}

function sharedPage() {
  const fx = useFileExplorerStore.getState()
  const tab = fx.tabs.find(t => t.id === fx.activeTabId)
  if (!tab?.browser || tab.browser.owner !== pageOwner()) return
  const page = useReceipts.getState().pages[tab.id]
  if (page?.share && page.owner === tab.browser.nativeOwner && page.requestId === tab.browser.requestId) return page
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

/** The tool supplies no tab, owner or authority. Re-check foreground after IPC
 * too, as a thread switch can beat React's native-view cleanup. */
export async function assistBrowser(tool: 'browser_read' | 'browser_scroll' | 'browser_handoff' | 'browser_snapshot' | 'browser_click' | 'browser_select' | 'browser_annotate',
  params: Record<string, unknown>, threadId?: string) {
  const api = browserApi()
  const epoch = foregroundEpoch
  const current = () => {
    const chat = useAgentChatStore.getState()
    const fx = useFileExplorerStore.getState()
    if (epoch !== foregroundEpoch || !threadId || threadId === 'new-chat' || chat.threadId !== threadId || !chat.isOpen || !fx.fxOpen ||
      fx.fxCollapsed || fx.fxViewerCollapsed || document.hidden || document.querySelector('[data-browser-editor="active"]')) return
    const page = sharedPage()
    return page?.state === 'displayed' ? page : undefined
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
  const page = current()
  if (!api || !threadId || !page?.share) throw new Error('本对话未共享可见网页。请用户在浏览器工具栏选择「共享」。')
  const { access, control, viewId } = page.share
  if (control !== 'active') throw new Error('用户已暂停或接管，请等待用户交还，不要重试。')
  if (tool !== 'browser_read' && params.viewId !== viewId) throw new Error('共享已变化，请重新读取当前页。')
  let operation: AssistCommand['operation']
  let click: Pick<AssistCommand, 'target' | 'snapshotId'> | undefined
  if (tool === 'browser_read') operation = 'read'
  else if (tool === 'browser_handoff') operation = 'handoff'
  else if (tool === 'browser_select') {
    if (access !== 'full') throw new Error('请用户在共享栏开启「全部权限」，或在标注编辑器内允许 Agent 标注。')
    operation = 'select'
  }
  else if (tool === 'browser_snapshot' || tool === 'browser_click') {
    if (access !== 'full') throw new Error('需要用户在共享栏选择「全部权限」。')
    if (tool === 'browser_click') {
      if (!useAgentChatStore.getState().isRunning) throw new Error('当前回复已结束，无法请求点击。')
      const { target, snapshotId } = params
      if (typeof target !== 'string' || !/^e[1-9]\d{0,2}$/.test(target) || typeof snapshotId !== 'string' || !snapshotId)
        throw new Error('请先获取当前网页的控件快照。')
      click = { target, snapshotId }
      operation = 'click'
    } else operation = 'snapshot'
  }
  else if (tool === 'browser_scroll' && access !== 'read' && (params.direction === 'up' || params.direction === 'down')) operation = params.direction
  else {
    throw new Error('需要用户允许翻页，仅支持向上或向下。')
  }
  const { id, owner, revision, requestId } = page
  // A terminal event can arrive before the native preview is even on screen.
  // Watch only during native dispatch or capture, leaving ordinary turns shared.
  const unsubscribe = operation === 'click' || operation === 'select' ? useAgentChatStore.subscribe((next, prev) => {
    if (prev.isRunning && !next.isRunning && next.threadId === threadId && current()?.share?.viewId === viewId)
      interruptSharing(id, threadId)
  }) : undefined
  let result
  try {
    result = await api.assist({ id, owner, revision, requestId, threadId, action: 'assist', operation, viewId, ...click })
  } finally {
    unsubscribe?.()
  }
  const next = current()
  if (next?.id !== id || next.revision !== revision || next.requestId !== requestId ||
    (next.share?.viewId !== viewId && !(result.handedOff && next.share?.control === 'manual'))) {
    if (operation === 'click') return { status: result.status === 'blocked' ? 'blocked' : 'unverified' }
    throw new Error('共享已结束或页面已切换。')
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
  const { selection: _private, ...publicResult } = result
  return { ...publicResult, viewId, access }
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
    const active = () => {
      const fx = useFileExplorerStore.getState()
      return foreground(allowShared) && fx.activeTabId === id && fx.fxOpen && !fx.fxCollapsed && !fx.fxViewerCollapsed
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
