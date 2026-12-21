import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { FileTabStrip } from '../FileTabStrip'
import { FileTreeNode } from '../FileTreeNode'
import { useFileExplorerStore as files, __resetSubscriptionsForTesting } from '../store'
import { useAgentChatStore as chat } from '../../agent-chat/store'
import { openBrowser, observePages } from '../../browser/pages'
import { useReceipts } from '../../browser/receipts'
import type { FileTab } from '../types'
import { attachFileByPath } from '../../agent-chat/attachFileByPath'

function file(name: string, dirty = false): FileTab {
  return { name, id: name, path: '/work/' + name, source: 'workspace', kind: 'text', dirty,
    diskContent: 'before', diskMtime: 1, state: null }
}
const fs = {
  stat: vi.fn(), readText: vi.fn(), watchStart: vi.fn(), watchStop: vi.fn(), writeText: vi.fn(), onWatchEvent: vi.fn(),
}
const request = vi.fn(async () => {})
let stop: () => void
beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { fs, agentBrowser: { request } } })
  fs.stat.mockResolvedValue({ ok: true, size: 40, mime: 'text/plain', mtime: 12 })
  fs.readText.mockResolvedValue({ content: 'from disk', mtime: 12 })
  files.setState(files.getInitialState(), true)
  files.setState({ fxOpen: true, fxCollapsed: false, fxViewerCollapsed: false,
    tabs: [file('a.md'), file('b.md', true), file('c.md')], activeTabId: 'c.md' })
  chat.setState({ threadId: 'here', attachments: [], pendingReferences: [], input: '草稿' })
  stop = observePages()
})
afterEach(() => {
  cleanup()
  stop()
  __resetSubscriptionsForTesting()
  useReceipts.setState({ pages: {} })
  Reflect.deleteProperty(window, 'electronAPI')
  vi.clearAllMocks()
})

describe('workspace tabs', () => {
  it('closes the right side of a background tab and reopens clean files from disk in place', async () => {
    render(<FileTabStrip owner="here" />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'a.md' }))
    expect(files.getState().activeTabId).toBe('c.md')
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭右侧标签' }))
    expect(files.getState().tabs.map(t => t.id)).toEqual(['a.md', 'b.md'])
    expect(fs.watchStop).toHaveBeenCalledTimes(1)
    expect(fs.watchStop).toHaveBeenCalledWith('/work/c.md')
    expect(fs.writeText).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('撤销'))
    await waitFor(() => expect(files.getState().tabs).toHaveLength(3))
    const { tabs, activeTabId } = files.getState()
    expect(tabs.map(t => t.name)).toEqual(['a.md', 'b.md', 'c.md'])
    expect(tabs[1].dirty).toBe(true)
    expect(tabs[2].diskContent).toBe('from disk')
    expect(activeTabId).toBe(tabs[2].id)
    expect(fs.watchStart).toHaveBeenCalledWith('/work/c.md')
  })

  it('isolates other conversations in the switcher, batch close and undo, restoring the committed URL', async () => {
    const here = openBrowser({ kind: 'web', url: 'https://example.org/' })
    const old = files.getState().tabs.at(-1)!
    useReceipts.setState(s => ({ pages: { [here]: { ...s.pages[here], address: 'https://example.org/after' } } }))
    const other = { ...old, name: 'private', id: 'foreign', browser: { ...old.browser!, owner: 'there' } }
    files.setState(s => ({ tabs: [...s.tabs, other] }))
    render(<FileTabStrip owner="here" />)
    fireEvent.click(screen.getByLabelText('全部标签'))
    expect(screen.queryByText('private')).toBeNull()
    expect(screen.getByText('https://example.org/after')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'example.org' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '全部关闭' }))
    expect(files.getState().tabs.map(t => t.id)).toEqual(['b.md', 'foreign'])
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ id: here, action: 'close' }))
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(files.getState().tabs).toHaveLength(5))
    const restored = files.getState().tabs[3]
    expect(restored.browser?.target).toEqual({ kind: 'web', url: 'https://example.org/after' })
    expect(restored.id).not.toBe(here)
    expect(restored.browser?.requestId).not.toBe(old.browser?.requestId)
    expect(files.getState().tabs[4]).toBe(other)
    expect(files.getState().activeTabId).toBe(restored.id)
  })

  it('opens a real blank tab from keyboard search and distinguishes web destinations from filenames', () => {
    files.setState({ workspaceTree: [{ kind: 'dir', source: 'workspace', name: 'work', path: '/work',
      children: [{ kind: 'file', source: 'workspace', name: 'story.md', path: '/work/story.md' }] }] })
    render(<FileTabStrip owner="here" />)
    const plus = screen.getByLabelText('快速打开')
    fireEvent.click(plus)
    const search = screen.getByRole('combobox')
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'story.md' } })
    expect(screen.getByRole('option', { name: 'story.md' })).toBeTruthy()
    expect(screen.queryByText('打开网址')).toBeNull()
    fireEvent.change(search, { target: { value: 'localhost:4173/film' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(files.getState().tabs.at(-1)?.browser?.target).toEqual({ kind: 'web', url: 'http://localhost:4173/film' })
    fireEvent.click(plus)
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    expect(files.getState().tabs.at(-1)?.browser?.target).toEqual({ kind: 'web', url: '' })
    fireEvent.contextMenu(screen.getByRole('tab', { name: '浏览器' }))
    expect(screen.queryByText('添加到对话')).toBeNull()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '浏览器' }))
  })

  it('stages a file once without changing draft text or sending, and leaves dirty files alone', async () => {
    const back = vi.fn()
    render(<FileTabStrip owner="here" toChat={back} />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'b.md' }))
    expect(screen.getByRole('menuitem', { name: '添加到对话' }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    for (let i = 1; i <= 2; i++) {
      fireEvent.contextMenu(screen.getByRole('tab', { name: 'a.md' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '添加到对话' }))
      await waitFor(() => expect(back).toHaveBeenCalledTimes(i))
    }
    expect(chat.getState().input).toBe('草稿')
    expect(chat.getState().attachments).toHaveLength(1)
    expect(chat.getState().pendingReferences[0].source).toEqual({ kind: 'localPath', path: '/work/a.md' })
  })

  it('does not attach a file after switching chat while stat is pending', async () => {
    const task = attachFileByPath('/work/b.md', 'b.md')
    chat.setState({ threadId: 'other' })
    expect(await task).toBe('对话已切换')
    expect(chat.getState().attachments).toHaveLength(0)
  })

  it('keeps edits typed during save and leaves the tab open', async () => {
    const fx = files.getState()
    fx.setTabState('b.md', EditorState.create({ doc: 'saving' }))
    fs.writeText.mockResolvedValue({ mtime: 14 })
    const closing = fx.closeTab('b.md', { saveDirty: true })
    fx.setTabState('b.md', EditorState.create({ doc: 'new edit' }))
    expect(await closing).toBe(false)
    expect(files.getState().tabs[1]).toMatchObject({ dirty: true, diskContent: 'saving' })
  })

  it('blocks menu and tab shortcuts while annotating', () => {
    render(<><FileTabStrip owner="here" /><div data-browser-editor="active" /></>)
    fireEvent.click(screen.getByRole('tab', { name: 'a.md' }))
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true })
    fireEvent.click(screen.getByLabelText('快速打开'))
    expect(files.getState().tabs).toHaveLength(3)
    expect(files.getState().activeTabId).toBe('c.md')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('请先完成或取消标注')).toBeTruthy()
  })

  it('does not replace newer typing with a save echo from the filesystem watcher', async () => {
    const fx = files.getState()
    fx.ensureSubscriptions()
    fx.setTabState('b.md', EditorState.create({ doc: 'changed' }))
    fs.readText.mockResolvedValueOnce({ content: 'before', mtime: 1 })
    const watcher = fs.onWatchEvent.mock.calls[0][0]
    await watcher({ type: 'change', path: '/work/b.md' })
    expect(files.getState().tabs[1].state?.doc.toString()).toBe('changed')
    expect(files.getState().tabs[1].dirty).toBe(true)
    expect(files.getState().conflict).toBeNull()
  })

  it('appends the last committed URL as editable text, without creating an unsupported media reference', () => {
    const id = openBrowser({ kind: 'web', url: 'https://example.org/first' })
    useReceipts.setState(s => ({ pages: { [id]: { ...s.pages[id], address: 'https://example.org/final' } } }))
    render(<FileTabStrip owner="here" />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'example.org' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '添加到对话' }))
    expect(chat.getState().pendingReferences).toHaveLength(0)
    expect(chat.getState().input).toBe('草稿\nhttps://example.org/final')
  })

  it('restores keyboard focus and can reach the last tab without a mouse', () => {
    render(<FileTabStrip owner="here" />)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'a.md' }), { key: 'End' })
    const last = screen.getByRole('tab', { name: 'c.md' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'F10', shiftKey: true })
    expect(screen.getByRole('menuitem', { name: '关闭右侧标签' }).hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(document.activeElement).toBe(last)
  })

  it('opens a known file even while the attachment list is still loading', async () => {
    const refreshAttachmentsTree = vi.fn(() => new Promise<void>(() => {}))
    files.setState({ refreshAttachmentsTree, attachmentsTree: [] })
    await files.getState().revealPath('/uploads/preview.md')
    expect(refreshAttachmentsTree).toHaveBeenCalled()
    const fx = files.getState()
    expect(fx.tabs.find(t => t.id === fx.activeTabId)?.path).toBe('/uploads/preview.md')
  })
})

describe('Workspace browser context menu', () => {
  const label = '在内置浏览器中打开'
  const html = { name: '提案.HTML', path: '/work/提案.HTML', source: 'workspace' as const, kind: 'file' as const }

  it('opens HTML in the shared viewer and reuses that preview even if web links use the system browser', async () => {
    render(<><FileTreeNode node={html} depth={1} /><FileTabStrip owner="here" /></>)
    const row = screen.getByRole('treeitem')
    fireEvent.contextMenu(row)
    expect(screen.getAllByRole('menuitem')[0].textContent).toBe(label)
    fireEvent.click(screen.getByRole('menuitem', { name: label }))
    await waitFor(() => expect(files.getState().tabs).toHaveLength(4))
    const id = files.getState().activeTabId
    expect(files.getState().tabs.at(-1)?.browser?.target).toEqual({ kind: 'html', path: html.path, mtime: 12 })
    fireEvent.click(row)
    await waitFor(() => expect(files.getState().tabs).toHaveLength(5))
    expect(files.getState().tabs.at(-1)?.kind).toBe('text')
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: label }))
    await waitFor(() => expect(files.getState().activeTabId).toBe(id))
    expect(files.getState().tabs).toHaveLength(5)
  })

  it.each(['sea.png', 'video.mp4', 'sound.wav', 'slides.pdf', 'notes.md', 'scene.ts', 'files.zip', 'raw.bin'])(
    'opens %s in a local browser tab from the file tree', async name => {
      const path = '/work/' + name
      render(<FileTreeNode node={{ ...html, name, path }} depth={1} />)
      fireEvent.contextMenu(screen.getByRole('treeitem'))
      fireEvent.click(screen.getByRole('menuitem', { name: label }))
      await waitFor(() => expect(files.getState().tabs.at(-1)?.browser?.target)
        .toEqual({ kind: 'file', path, mtime: 12 }))
    },
  )

  it('reuses a browser preview from the regular file tab and returns to its original file', async () => {
    render(<FileTabStrip owner="here" />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'a.md' }))
    fireEvent.click(screen.getByRole('menuitem', { name: label }))
    await waitFor(() => expect(files.getState().tabs).toHaveLength(4))
    const preview = files.getState().tabs[3]
    expect(preview.browser?.target).toMatchObject({ kind: 'file', path: '/work/a.md' })
    fireEvent.contextMenu(screen.getByTestId('tab-' + preview.id))
    fireEvent.click(screen.getByRole('menuitem', { name: '在文件查看器中打开' }))
    await waitFor(() => expect(files.getState().activeTabId).toBe('a.md'))
    fireEvent.contextMenu(screen.getByTestId('tab-a.md'))
    fireEvent.click(screen.getByRole('menuitem', { name: label }))
    await waitFor(() => expect(files.getState().activeTabId).toBe(preview.id))
    expect(files.getState().tabs).toHaveLength(4)
  })

  it('does not offer browser preview for folders or multiple selections', () => {
    render(<FileTreeNode node={{ ...html, kind: 'dir' }} depth={1} />)
    fireEvent.contextMenu(screen.getByRole('treeitem'))
    expect(screen.queryByText(label)).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    cleanup()
    files.setState({ selectedPaths: [html.path, '/work/notes.txt'] })
    render(<FileTreeNode node={html} depth={1} />)
    fireEvent.contextMenu(screen.getByRole('treeitem'))
    expect(screen.queryByText(label)).toBeNull()
  })

  it('keeps unsaved HTML source intact and explains why the disk preview is disabled', () => {
    files.setState({ tabs: [file('提案.htm', true)] })
    render(<FileTreeNode node={{ ...html, name: '提案.htm', path: '/work/提案.htm' }} depth={1} />)
    fireEvent.contextMenu(screen.getByRole('treeitem'))
    const action = screen.getByRole('menuitem', { name: /在内置浏览器中打开/ })
    expect(action.hasAttribute('disabled')).toBe(true)
    expect(action.textContent).toContain('请先保存')
    expect(fs.stat).not.toHaveBeenCalled()
  })
})
