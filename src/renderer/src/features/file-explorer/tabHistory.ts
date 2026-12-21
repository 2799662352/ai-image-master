import { beginDisplay, useReceipts } from '../browser/receipts'
import { ensureWatchSubscription, loadFileTab, stopTabWatch, useFileExplorerStore as files } from './store'
import type { FileTab } from './types'
import { webAddress } from '../../../../shared/agentBrowser'

export function tabLocation(tab: FileTab) {
  const target = tab.browser?.target
  if (target && target.kind !== 'web') return target.path
  if (target?.kind === 'web') return webAddress(useReceipts.getState().pages[tab.id]?.address || target.url) || ''
  return tab.path || tab.aiChange?.change.path || (tab.compare ? tab.compare.left + ' ↔ ' + tab.compare.right : '')
}

export type ClosedGroup = {
  order: string[]
  active: string | null
  closed: FileTab[]
}

// Keep one group in this mounted conversation only. Never retain a CodeMirror
// history, file contents or DOM handle for a closed regular file.
export function snapshotGroup(closing: FileTab[]): ClosedGroup {
  const { tabs, activeTabId } = files.getState()
  const closed = closing.map(tab => {
    if (tab.browser?.target.kind === 'web') {
      return { ...tab, browser: { ...tab.browser, target: { ...tab.browser.target, url: tabLocation(tab) } } }
    }
    return { ...tab, state: null, diskContent: '', dirty: false }
  })
  return { order: tabs.map(t => t.id), active: activeTabId, closed }
}

export async function restoreGroup(group: ClosedGroup, current: () => boolean) {
  // Re-read files before publishing anything. A rename, removal or external
  // edit during the undo interval must never resurrect stale editor contents.
  const loaded = new Map<string, FileTab>()
  for (const t of group.closed) {
    if (!current()) break
    if (!t.path || files.getState().tabs.some(x => x.path === t.path)) continue
    const file = await loadFileTab(t.path, t.source).catch(() => null)
    if (file) loaded.set(t.id, file)
  }
  const state = files.getState()
  if (!current()) {
    for (const t of loaded.values()) if (!state.tabs.some(x => x.path === t.path)) stopTabWatch(t)
    return 0
  }
  const byId = new Map<string, FileTab>(state.tabs.map(t => [t.id, t] as const))
  const restored = new Map<string, FileTab>()
  for (const tab of group.closed) {
    let t = tab
    if (tab.path) {
      const existing = state.tabs.find(x => x.path === tab.path) ?? loaded.get(tab.id)
      if (!existing) continue
      t = existing
    } else if (tab.browser) {
      // The old native view has been released. Start a fresh display request
      // using the last committed URL and the live conversation's partition.
      const b = tab.browser
      const nativeOwner = state.tabs.find(x => x.browser?.owner === b.owner)?.browser?.nativeOwner ?? b.nativeOwner
      const id = 'browser-' + crypto.randomUUID()
      t = { ...tab, id, browser: { ...b, nativeOwner, requestId: beginDisplay(id, nativeOwner) } }
    } else {
      t = byId.get(tab.id) ?? state.tabs.find(x =>
        (tab.referenceKey && x.referenceKey === tab.referenceKey) ||
        (tab.aiChangeKey && x.aiChangeKey === tab.aiChangeKey)) ?? tab
    }
    restored.set(tab.id, t)
  }
  const ordered = new Map<string, FileTab>()
  for (const id of group.order) {
    const t = restored.get(id) ?? byId.get(id)
    if (t) ordered.set(t.id, t)
  }
  for (const t of state.tabs) ordered.set(t.id, t)
  const active = group.active && (restored.get(group.active) ?? byId.get(group.active))
  files.setState({
    tabs: [...ordered.values()], activeTabId: active ? active.id : state.activeTabId ?? restored.values().next().value?.id ?? null,
    scrollActiveTabToken: state.scrollActiveTabToken + 1,
  })
  if (loaded.size) ensureWatchSubscription(files.getState)
  return restored.size
}
