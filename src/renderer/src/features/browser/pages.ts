import { isHtml, webAddress, type BrowserBridge, type PreviewTarget, type Presentation } from '../../../../shared/agentBrowser'
import { statWorkspaceFile, useFileExplorerStore } from '../file-explorer/store'
import type { FileTab } from '../file-explorer/types'
import { useAgentChatStore } from '../agent-chat/store'
import { useBrowserNotes } from './drafts'
import { purgeSnapshots } from './snapshots'
import { beginDisplay, forgetDisplay, matchesTarget, useReceipts, waitForDisplay } from './receipts'

export const browserApi = () => (window as Window & { electronAPI?: { agentBrowser?: BrowserBridge } }).electronAPI?.agentBrowser
export const pageOwner = () => useAgentChatStore.getState().threadId ?? 'new-chat'
export const nameOf = (path: string) => path.split(/[\\/]/).pop() || path

const pref = 'catimation:open-web-links'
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
    if (retry || updated || state === 'hidden' || state === 'expired') {
      if (retry) closeNative(old)
      const requestId = beginDisplay(old.id, old.browser!.nativeOwner)
      patchTab(old.id, t => ({ ...t, browser: { ...t.browser!, requestId, target: retry || updated ? target : t.browser!.target } }))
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

/** Release native surfaces even if the chat panel is currently unmounted. */
export function observePages() {
  const unsubscribe = useFileExplorerStore.subscribe((next, prev) => {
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
  window.addEventListener('catimation:browser-dispose-thread', remove)
  const chat = useAgentChatStore.subscribe((next, prev) => {
    const resetDraft = !prev.threadId && !next.threadId && prev.collabModeNavigationSequence !== next.collabModeNavigationSequence
    if (!resetDraft && prev.threadId === next.threadId) return
    const old = prev.threadId ?? 'new-chat'
    const owner = next.threadId ?? 'new-chat'
    // The first send promotes the unsaved chat. Never discard the page (or its
    // unsent notes) while adopting this chat's real ID, or transfer it on switch.
    const adopt = !prev.threadId && !!next.threadId && prev.isRunning
      && next.messages.some(m => prev.messages.some(p => p.id === m.id && p.role === 'user'))
    if (!prev.threadId) {
      useBrowserNotes.setState(s => ({ notes: s.notes.flatMap(n => n.owner !== old ? [n] : adopt ? [{ ...n, owner }] : []) }))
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
    window.removeEventListener('catimation:browser-dispose-thread', remove)
  }
}

type FileBridge = { fs: { stat(path: string): Promise<{ ok: boolean; size: number; mtime: number }> } }

/** Separate the recorded result from the foreground navigation. No DOM or page contents go to MCP. */
export async function present(tool: string, params: Record<string, unknown>, owner?: string): Promise<Presentation> {
  if (!owner || !browserApi()) throw new Error('无法确认浏览器或对话归属')
  const foreground = () => {
    const chat = useAgentChatStore.getState()
    // A tool finishing while the user annotates must not unmount the editor.
    return chat.isOpen && chat.threadId === owner && params.open !== false
      && !document.querySelector('[data-browser-editor="active"]')
  }
  async function report(target: PreviewTarget) {
    if (!foreground()) return { display: { state: 'hidden' as const, requestId: crypto.randomUUID() } }
    const id = openBrowser(target)
    const active = () => {
      const fx = useFileExplorerStore.getState()
      return foreground() && fx.activeTabId === id && fx.fxOpen && !fx.fxCollapsed && !fx.fxViewerCollapsed
    }
    return { display: await waitForDisplay(id, target, active) }
  }
  if (tool === 'browser_open') {
    const url = webAddress(String(params.url ?? ''))
    if (!url) throw new Error('仅支持 HTTP(S) 网址')
    const opened = foreground()
    const target = { kind: 'web' as const, url }
    return { files: [], url, opened, ...await report(target) }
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
  const opened = !!preview && params.open === true && foreground()
  const receipt = preview && params.open === true
    ? await report({ kind: 'html', path: preview.path, mtime: preview.mtime }) : {}
  return { files, opened, ...receipt }
}
