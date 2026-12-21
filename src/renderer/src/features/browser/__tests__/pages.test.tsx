import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFileExplorerStore as files } from '../../file-explorer/store'
import { useAgentChatStore as chat } from '../../agent-chat/store'
import { openBrowser, observePages, present, prefersExternal, setExternal } from '../pages'
import { MarkdownContent } from '../../agent-chat/MarkdownContent'
import { displayStatus, useReceipts } from '../receipts'
import { DeliveryCards } from '../DeliveryCards'
import { NoteChips } from '../annotations'
import { useBrowserNotes, submitNotes, type Note } from '../drafts'

const stat = vi.fn()
const request = vi.fn(async () => {})
const file = { path: '/work/film.html', description: '导演提案' }
let stop: () => void
beforeEach(() => {
  stat.mockResolvedValue({ ok: true, mtime: 123, size: 234 })
  Object.defineProperty(window, 'electronAPI', {
    configurable: true, value: { agentBrowser: { request }, fs: { stat } },
  })
  useReceipts.setState({ pages: {} })
  files.setState({ tabs: [], activeTabId: null, fxOpen: false })
  chat.setState({ threadId: 'a', isOpen: true, input: '', attachments: [] })
  stop = observePages()
})
afterEach(() => {
  cleanup()
  stop()
  vi.clearAllMocks()
  useBrowserNotes.setState({ notes: [] })
  Reflect.deleteProperty(window, 'electronAPI')
})

describe('chat web links', () => {
  afterEach(() => { localStorage.removeItem('catimation:open-web-links') })

  it('defaults to the system browser and respects an explicit choice in both directions', () => {
    const url = 'https://example.org/article'
    render(<MarkdownContent source={'[网页](' + url + ')'} />)
    const link = screen.getByRole('link', { name: '网页' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(fireEvent.click(link)).toBe(true)
    expect(files.getState().tabs).toHaveLength(0)

    setExternal(false)
    expect(fireEvent.click(link)).toBe(false)
    expect(files.getState().tabs[0]?.browser?.target).toEqual({ kind: 'web', url })

    setExternal(true)
    expect(fireEvent.click(link)).toBe(true)
    expect(files.getState().tabs).toHaveLength(1)
  })

  it('uses the same default if the preference cannot be read', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('unavailable') })
    try { expect(prefersExternal()).toBe(true) }
    finally { read.mockRestore() }
  })
})

describe('Agent presentations', () => {
  it('keeps background calls and unowned calls from touching the screen', async () => {
    const id = openBrowser()
    await expect(present('present', { files: [file], open: true })).rejects.toThrow('归属')
    expect((await present('browser_open', { url: 'https://example.org' }, 'b')).opened).toBe(false)
    const delivering = present('present', { files: [file], open: true }, 'a')
    chat.setState({ threadId: 'b' })
    expect((await delivering).opened).toBe(false)
    expect(files.getState().activeTabId).toBeNull()
    const b = openBrowser()
    expect(b).not.toBe(id)
    chat.setState({ threadId: 'a' })
    expect(files.getState().activeTabId).toBe(id)
    const nativeOwner = files.getState().tabs.find(t => t.id === id)!.browser!.nativeOwner
    await files.getState().closeTab(id)
    expect(request).toHaveBeenCalledWith({ id, owner: nativeOwner, action: 'close' })
    expect(files.getState().activeTabId).toBeNull()
  })

  it('preserves in-progress annotations when a tool finishes and leaves a manual card', async () => {
    const editor = document.createElement('div')
    editor.dataset.browserEditor = 'active'
    document.body.append(editor)
    try {
      const result = await present('present', { open: true, files: [file] }, 'a')
      expect(result.opened).toBe(false)
      expect(result.display?.state).toBe('hidden')
      expect(result.files[0].path).toBe(file.path)
      expect(files.getState().tabs).toHaveLength(0)
    } finally { editor.remove() }
  })

  it('retains the live view on first-send adoption and never transfers it on an unrelated switch', () => {
    chat.setState({ threadId: undefined, messages: [], isRunning: false })
    const id = openBrowser({ kind: 'web', url: 'http://localhost:4173/' })
    const nativeOwner = files.getState().tabs[0].browser!.nativeOwner
    chat.setState({ isRunning: true, messages: [{ id: 'first', role: 'user', items: [], createdAt: 10 }] })
    chat.setState({ threadId: 'new-id' })
    expect(files.getState().tabs[0].browser).toMatchObject({ nativeOwner, owner: 'new-id' })
    expect(files.getState().activeTabId).toBe(id)
    chat.setState({ threadId: 'b', isRunning: false })
    expect(files.getState().activeTabId).toBeNull()
    chat.setState({ threadId: 'new-id' })
    expect(files.getState().activeTabId).toBe(id)
  })

  it('validates the whole batch before opening and reuses an existing preview', async () => {
    stat.mockResolvedValueOnce({ ok: true, mtime: 1, size: 5 }).mockResolvedValueOnce({ ok: false })
    await expect(present('present', { files: [file, { path: '/no' }], open: true }, 'a')).rejects.toThrow()
    expect(files.getState().fxOpen).toBe(false)
    const args = { files: [file], open: true }
    const delivering = present('present', args, 'a')
    await waitFor(() => expect(files.getState().tabs).toHaveLength(1))
    const tab = files.getState().tabs[0]
    displayStatus({ id: tab.id, owner: tab.browser!.nativeOwner, requestId: tab.browser!.requestId,
      title: '', loading: false, ready: true, visible: true, revision: 1, url: '', back: false, forward: false }, true)
    const { opened, files: result, display } = await delivering
    expect(display?.state).toBe('displayed')
    expect(opened).toBe(true)
    expect(result[0]).toMatchObject({ ...file, mtime: 123 })
    await present('present', args, 'a')
    expect(files.getState().tabs).toHaveLength(1)
  })

  it('shows file changes before opening the current version from persisted history', async () => {
    const presentation = await present('present', { files: [file], open: false }, 'a')
    render(<DeliveryCards message={{ role: 'assistant', id: 'm', createdAt: 1, items: [{
      type: 'activity', kind: 'mcpToolCall', id: 'a', startedAt: 1, endedAt: 2, status: 'success', presentation,
    }] }} />)
    stat.mockResolvedValue({ ok: true, mtime: 456, size: 234 })
    fireEvent.click(screen.getByText('打开预览'))
    await screen.findByText('打开当前文件')
    expect(files.getState().tabs).toHaveLength(0)
    fireEvent.click(screen.getByText('打开当前文件'))
    await waitFor(() => expect(files.getState().tabs[0]?.browser?.target).toMatchObject({ mtime: 456 }))
  })

  it('submits only the owned screenshot, preserves edits and respects limits', async () => {
    const attachment = { name: 'other.png', mime: 'image/png', size: 10, buffer: new ArrayBuffer(10) }
    const note: Note = {
      id: 'n', owner: 'a', capture: { tabId: 'test', revision: 4, width: 600, height: 480 }, source: 'film.html', scope: 'regions', original: 'never sent',
      preview: 'data:image/png;base64,AQID',
      boxes: ['移到左侧', '标题'].map((comment, i) => ({
        id: String(i), comment, a: { x: 0, y: 0 }, b: { x: 1, y: 1 },
      })),
    }
    useBrowserNotes.setState({ notes: [note, { ...note, owner: 'b', id: 'other' }] })
    render(<NoteChips owner="a" />)
    fireEvent.change(screen.getByDisplayValue('标题'), { target: { value: '标题放大' } })
    const send = vi.fn(async ({ confirm }) => confirm())
    await expect(submitNotes('a', Array(20).fill(attachment), 20, send)).rejects.toThrow('上限')
    expect(send).not.toHaveBeenCalled()
    expect(useBrowserNotes.getState().notes).toHaveLength(2)
    await act(() => submitNotes('a', [attachment], 20, send))
    expect(send.mock.calls[0][0]).toMatchObject({
      text: expect.stringContaining('附图 2 · film.html · 仅选区\n1. 移到左侧\n2. 标题放大'),
      images: [{ size: 3, mime: 'image/png' }],
    })
    expect(useBrowserNotes.getState().notes.map(n => n.owner)).toEqual(['b'])
  })
})
