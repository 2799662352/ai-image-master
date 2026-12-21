import { ClipboardPlus, Copy, FileCode2, FileText, FolderOpen, Globe, PanelsTopLeft, PencilRuler, Undo2, X } from 'lucide-react'
import { webAddress } from '../../../../shared/agentBrowser'
import { useAgentChatStore as chat } from '../agent-chat/store'
import { attachFileByPath } from '../agent-chat/attachFileByPath'
import { nameOf, openBrowser, previewWorkspaceFile, revealFile } from '../browser/pages'
import { flattenWorkspaceFiles, scoreFileMatch } from './fileSearch'
import { useFileExplorerStore as files } from './store'
import type { FileTab } from './types'
import { tabLocation } from './tabHistory'
import type { MenuAction } from './WorkspaceMenu'
import { VscodeIcon } from './vscodeIcons'

export function tabIcon(t: FileTab) {
  if (t.browser) return <Globe size={15} />
  if (t.kind === 'canvas') return <PencilRuler size={15} />
  if (t.kind === 'compare' || t.kind === 'reference') return <PanelsTopLeft size={15} />
  return <VscodeIcon name={t.name} kind="file" className="size-4 shrink-0 select-none" />
}

export function tabList(tabs: FileTab[], query: string): MenuAction[] {
  const fx = files.getState()
  return tabs.flatMap(t => {
    const detail = tabLocation(t)
    if (!scoreFileMatch(query, detail, t.name)) return []
    return [{
      label: t.name, icon: tabIcon(t), detail, hint: t.id === fx.activeTabId ? '当前' : undefined,
      run: () => { fx.setActiveTab(t.id); fx.requestScrollActiveTabIntoView() },
    }]
  })
}

export function quickOpen(tabs: FileTab[], query: string, showFiles: () => void, undo?: () => void,
  extra: MenuAction[] = []): MenuAction[] {
  const fx = files.getState()
  const actions: MenuAction[] = [
    { label: '文件', icon: <FolderOpen size={16} />, run: showFiles },
    { label: '浏览器', hint: 'Ctrl+T', icon: <Globe size={16} />, run: () => openBrowser(undefined, true) },
    { label: '画布', icon: <PencilRuler size={16} />, run: () => {
      fx.openCanvasTab()
      chat.getState().notifyCanvasOpened()
    } },
  ]
  if (undo) actions.push({ label: '恢复刚关闭的标签', hint: 'Ctrl+Shift+T', icon: <Undo2 size={16} />, run: undo })
  actions.push(...extra.map((action, i) => ({ ...action, divider: i === 0 })))
  if (!query) return actions
  const opened = new Set(tabs.map(t => t.path))
  const results: MenuAction[] = [
    ...actions.filter(a => a.label.includes(query)),
    ...tabList(tabs, query),
    ...flattenWorkspaceFiles([...fx.workspaceTree, ...fx.attachmentsTree])
      .filter(f => !opened.has(f.path))
      .map(f => ({ ...f, score: scoreFileMatch(query, f.path, f.name) }))
      .filter(f => f.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map(f => ({ label: f.name, detail: f.path, icon: <FileText size={16} />, run: () => revealFile(f.path) })),
  ]
  // Never turn an arbitrary filename or search term into a network request.
  const url = /^(?:https?:\/\/|localhost\b|127\.0\.0\.1\b|\[::1\])/i.test(query) && webAddress(query)
  if (url) results.unshift({ label: '打开网址', detail: url, icon: <Globe size={16} />,
    run: () => openBrowser({ kind: 'web', url }) })
  else if (/^(?:[a-z]:[\\/]|\/[^/])/i.test(query) && !results.some(r => r.detail === query)) {
    results.push({ label: '打开本地文件', detail: query, icon: <FileText size={16} />, run: () => revealFile(query) })
  }
  return results
}

export function contextActions(tab: FileTab, tabs: FileTab[], close: (targets: FileTab[], bulk: boolean) => void,
  notify: (text: string) => void, toChat: () => void): MenuAction[] {
  const fx = files.getState()
  const web = tab.browser?.target.kind === 'web'
  const location = tabLocation(tab)
  const items: MenuAction[] = []
  if (location && (tab.path || tab.browser)) {
    items.push({
      label: '添加到对话', icon: <ClipboardPlus size={16} />, disabled: tab.dirty,
      hint: tab.dirty ? '请先保存' : undefined,
      run: async () => {
        if (web) {
          // A web address is text. The media reference pipeline only accepts
          // HTTPS media and would silently omit an ordinary page URL.
          const { input, setInput } = chat.getState()
          if (!input.split('\n').includes(location)) setInput(input ? input + '\n' + location : location)
        } else {
          const reason = await attachFileByPath(location, nameOf(location))
          if (reason) { notify(reason); return }
        }
        toChat()
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-agent-composer]')?.focus({ preventScroll: true }))
      },
    }, {
      label: web ? '复制网址' : '复制路径', icon: <Copy size={16} />,
      run: async () => {
        try { await navigator.clipboard.writeText(location); notify('已复制') }
        catch { notify('无法写入剪贴板') }
      },
    })
    if (tab.browser && !web) items.push({
      label: tab.browser.target.kind === 'html' ? '查看源码' : '在文件查看器中打开',
      icon: <FileCode2 size={16} />, run: () => fx.revealPath(location),
    })
    if (tab.path) items.push({
      label: '在内置浏览器中打开', icon: <Globe size={16} />, disabled: tab.dirty,
      hint: tab.dirty ? '请先保存' : undefined, run: () => previewWorkspaceFile(tab.path),
    })
    if (!web && window.electronAPI?.shell?.showItemInFolder) items.push({
      label: '在文件夹中显示', icon: <FolderOpen size={16} />,
      run: () => void window.electronAPI?.shell?.showItemInFolder(location).catch(() => notify('无法定位文件')),
    })
  }
  const right = tabs.slice(tabs.indexOf(tab) + 1)
  items.push(
    { label: '关闭', icon: <X size={16} />, divider: items.length > 0, hint: fx.activeTabId === tab.id ? 'Ctrl+W' : '',
      run: () => close([tab], false) },
    { label: '关闭其他标签', disabled: tabs.length < 2, run: () => close(tabs.filter(t => t.id !== tab.id), true) },
    { label: '关闭右侧标签', disabled: !right.length, run: () => close(right, true) },
    { label: '全部关闭', run: () => close(tabs, true) },
  )
  return items
}
