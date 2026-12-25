import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFileExplorerStore as files } from '../../file-explorer/store'
import { useAgentChatStore as chat } from '../../agent-chat/store'
import { assistBrowser, continueAfterResume, openBrowser, observePages, present, prefersExternal, setExternal } from '../pages'
import { MarkdownContent } from '../../agent-chat/MarkdownContent'
import { displayStatus, useReceipts } from '../receipts'
import { DeliveryCards } from '../DeliveryCards'
import { NoteChips } from '../annotations'
import { useBrowserNotes, submitNotes, type Note } from '../drafts'

let nativeTab: (event: import('../../../../../shared/agentBrowser').BrowserTabEvent) => void
const onTab = (callback: typeof nativeTab) => { nativeTab = callback; return () => {} }
const assist = vi.fn()
const stat = vi.fn()
const request = vi.fn(async () => {})
const file = { path: '/work/film.html', description: '导演提案' }
let stop: () => void
beforeEach(() => {
  stat.mockResolvedValue({ ok: true, mtime: 123, size: 234 })
  Object.defineProperty(window, 'electronAPI', {
    configurable: true, value: { agentBrowser: { request, assist, onTab }, fs: { stat } },
  })
  useReceipts.setState({ pages: {} })
  files.setState({ tabs: [], activeTabId: null, fxOpen: false })
  chat.setState({ threadId: 'a', isOpen: true, isRunning: false, messages: [], input: '', attachments: [] })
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

describe('foreground shared browser', () => {
  const share = { viewId: 'view', control: 'active' as const, access: 'read' as const }
  function open() {
    const url = 'https://example.org/'
    const id = openBrowser({ kind: 'web', url })
    const { requestId, nativeOwner: owner } = files.getState().tabs[0].browser!
    const status = { id, owner, requestId, title: '', url, revision: 2, loading: false,
      ready: true, visible: true, back: false, forward: false }
    displayStatus(status, true)
    return status
  }

  it('binds to the actual caller and active tab, ignoring any routing data in tool arguments', async () => {
    const status = open()
    const read = (thread?: string) => assistBrowser('browser_read', { threadId: 'a', id: 'other', operation: 'down' }, thread)
    await expect(read('a')).rejects.toThrow()
    displayStatus({ ...status, share }, true)
    await expect(read('b')).rejects.toThrow()
    await expect(read()).rejects.toThrow()
    await expect(assistBrowser('browser_scroll', { direction: 'down', viewId: share.viewId }, 'a')).rejects.toThrow()
    expect(assist).not.toHaveBeenCalled()
    assist.mockResolvedValueOnce({ untrustedText: 'hello' })
    await expect(read('a')).resolves.toEqual({ untrustedText: 'hello', access: 'read', viewId: 'view' })
    expect(assist).toHaveBeenCalledWith({ action: 'assist', id: status.id, owner: status.owner, revision: 2,
      viewId: 'view', operation: 'read', requestId: status.requestId, threadId: 'a' })
    expect((await present('browser_open', { url: 'https://example.com' }, 'b')).opened).toBe(false)
    expect(files.getState().tabs).toHaveLength(1)
  })

  it('routes only live chat tabs by stable ID and omits paths, stopped tabs and frozen pages', async () => {
    chat.setState({ isRunning: true })
    const status = open()
    displayStatus({ ...status, url: 'https://example.org/page?private=1', share: { ...share, access: 'full' } }, true)
    const tabs = (action: string, tabId?: string) => assistBrowser('browser_tabs', { action, tabId }, 'a')
    const local = openBrowser({ kind: 'html', path: '/file.html' })
    await expect(tabs('list')).resolves.toEqual({ tabs: [{ tabId: status.id, active: false, origin: 'https://example.org', state: 'displayed' }] })
    await expect(tabs('close', local)).rejects.toThrow()
    await expect(assistBrowser('browser_tabs', { action: 'close', tabId: status.id }, 'b')).rejects.toThrow()
    await tabs('select', status.id)
    displayStatus({ ...status, share: { ...share, control: 'manual' } }, true)
    await expect(tabs('list')).resolves.toEqual({ tabs: [] })
    await expect(tabs('close', status.id)).rejects.toThrow()
    displayStatus({ ...status, share: { ...share, access: 'full' } }, true)
    await expect(tabs('close', status.id)).resolves.toMatchObject({ closed: true })
    expect(files.getState().tabs.map(t => t.id)).toEqual([local])
  })

  it('waits for the sharing handshake but does not restart stopped access', async () => {
    const status = open()
    assist.mockResolvedValueOnce({ untrustedText: 'Ready' })
    const pending = assistBrowser('browser_read', {}, 'a')
    expect(assist).not.toHaveBeenCalled()
    displayStatus({ ...status, share }, true)
    await expect(pending).resolves.toMatchObject({ untrustedText: 'Ready' })
    const { setAutoShare } = await import('../receipts')
    setAutoShare(status.id, status.requestId, false)
    displayStatus(status, true)
    await expect(assistBrowser('browser_read', {}, 'a')).rejects.toThrow('停止共享')
    expect(request).not.toHaveBeenCalled()
  })

  it('waits for the retained snapshot view after temporary occlusion, without queueing a click', async () => {
    const status = { ...open(), share: { ...share, access: 'full' as const } }
    chat.setState({ isRunning: true })
    displayStatus(status, true)
    displayStatus(status, false)
    const args = { viewId: share.viewId }
    const pending = assistBrowser('browser_snapshot', args, 'a')
    await expect(assistBrowser('browser_click', { ...args, snapshotId: 'last', target: 'e1' }, 'a')).rejects.toThrow('遮挡')
    expect(assist).not.toHaveBeenCalled()
    assist.mockResolvedValueOnce({ elements: [], snapshotId: 'fresh' })
    displayStatus(status, true)
    await expect(pending).resolves.toMatchObject({ snapshotId: 'fresh' })
    expect(assist).toHaveBeenCalledOnce()
  })

  it('retains a minimized tab, sending pixels only on request and never after takeover', async () => {
    const full = { ...share, access: 'full' as const }
    const status = { ...open(), visible: false, retained: true, share: full }
    displayStatus(status, true)
    const result = { elements: [], screenshotJpeg: 'jpeg' }
    const args = { viewId: share.viewId, take_screenshot_afterwards: true }
    assist.mockResolvedValueOnce(result)
    expect(await assistBrowser('browser_snapshot', { viewId: share.viewId }, 'a')).not.toHaveProperty('screenshotJpeg')
    assist.mockResolvedValueOnce(result)
    expect(await assistBrowser('browser_snapshot', args, 'a')).toMatchObject(result)
    expect(assist).toHaveBeenLastCalledWith(expect.objectContaining({ screenshot: true }))
    assist.mockResolvedValueOnce(result)
    const pending = assistBrowser('browser_snapshot', args, 'a')
    displayStatus({ ...status, share: { ...full, viewId: 'manual', control: 'manual' } }, true)
    await expect(pending).rejects.toThrow('切换')
    await expect(assistBrowser('browser_read', {}, 'a')).rejects.toThrow('接管')
  })

  it('does not wait for a live page during frozen annotation or continue a stopped turn', async () => {
    const status = open()
    chat.setState({ isRunning: true })
    displayStatus(status, false)
    const frozen = document.createElement('div')
    frozen.dataset.browserEditor = 'active'
    document.body.append(frozen)
    try {
      await expect(assistBrowser('browser_read', {}, 'a')).rejects.toThrow('标注')
    } finally { frozen.remove() }
    const pending = assistBrowser('browser_read', {}, 'a')
    chat.setState({ isRunning: false })
    displayStatus({ ...status, share }, true)
    await expect(pending).rejects.toThrow('回复已结束')
    expect(assist).not.toHaveBeenCalled()
  })

  it('rejects a different view on restore and never follows another tab while waiting', async () => {
    const status = { ...open(), share: { ...share, access: 'full' as const } }
    displayStatus(status, false)
    const pending = assistBrowser('browser_snapshot', { viewId: share.viewId }, 'a')
    displayStatus({ ...status, share: { ...status.share, viewId: 'new' } }, true)
    await expect(pending).rejects.toThrow('重新读取')
    displayStatus(status, false)
    const read = assistBrowser('browser_read', {}, 'a')
    files.setState({ activeTabId: null })
    files.setState({ activeTabId: status.id })
    displayStatus(status, true)
    await expect(read).rejects.toThrow('切换')
    expect(assist).not.toHaveBeenCalled()
  })

  it('follows the actual child, returns to its opener, and drops unrelated native events', async () => {
    const status = open()
    const full = { ...share, access: 'full' as const }
    displayStatus({ ...status, share: full }, true)
    chat.setState({ isRunning: true })
    const event = { action: 'opened' as const, openerId: status.id, openerRequestId: status.requestId,
      owner: status.owner, id: 'video', requestId: 'video-request', url: 'https://example.org/video',
      background: false, autoShare: true }
    nativeTab({ ...event, owner: 'another-owner' })
    expect(files.getState().tabs).toHaveLength(1)
    assist.mockResolvedValueOnce({ status: 'navigated', navigation: 'newTab', destinationId: event.id })
    const pending = assistBrowser('browser_click', { viewId: full.viewId, target: 'e1', snapshotId: 's' }, 'a')
    nativeTab(event)
    await expect(pending).resolves.toEqual({ status: 'navigated', navigation: 'newTab' })
    expect(files.getState().activeTabId).toBe('video')
    displayStatus({ ...status, id: event.id, requestId: event.requestId, share: { ...full, viewId: 'child' } }, true)
    await expect(assistBrowser('browser_back', { viewId: 'other' }, 'a')).rejects.toThrow()
    assist.mockResolvedValueOnce({ returnToOpener: true })
    await expect(assistBrowser('browser_back', { viewId: 'child' }, 'a')).resolves.toMatchObject({ navigation: 'opener' })
    expect(files.getState().activeTabId).toBe(status.id)
    expect(files.getState().tabs).toHaveLength(2)
    nativeTab({ ...event, action: 'closed' })
    expect(files.getState().tabs).toHaveLength(1)
  })

  it('requires a matching foreground resume receipt before sending the continuation', async () => {
    const status = open()
    const previous = { ...status, share: { ...share, viewId: 'old', control: 'manual' as const } }
    const send = vi.spyOn(chat.getState(), 'send').mockImplementation(async batch => batch?.confirm())
    try {
      displayStatus({ ...status, share }, true)
      expect(await continueAfterResume(previous, 'a', 'old')).toBe(false)
      expect(await continueAfterResume(previous, 'b', 'view')).toBe(false)
      expect(await continueAfterResume({ ...previous, revision: 1 }, 'a', 'view')).toBe(false)
      expect(send).not.toHaveBeenCalled()
      expect(await continueAfterResume(previous, 'a', 'view')).toBe(true)
      expect(send).toHaveBeenCalledOnce()
    } finally { send.mockRestore() }
  })

  it('keeps permission changes, arbitrary coordinates and ownership out of the tool arguments', async () => {
    const status = open()
    const args = { viewId: share.viewId, snapshotId: 'snap', target: 'e2' }
    displayStatus({ ...status, share }, true)
    await expect(assistBrowser('browser_snapshot', args, 'a')).rejects.toThrow('全部权限')
    displayStatus({ ...status, share: { ...share, access: 'full' } }, true)
    await expect(assistBrowser('browser_click', args, 'a')).rejects.toThrow('回复已结束')
    chat.setState({ isRunning: true })
    await expect(assistBrowser('browser_click', { ...args, target: 'button' }, 'a')).rejects.toThrow()
    await expect(assistBrowser('browser_click', args, 'other')).rejects.toThrow()
    expect(assist).not.toHaveBeenCalled()
    assist.mockResolvedValueOnce({ status: 'verified', observedState: 'open=true' })
    const pending = assistBrowser('browser_click', { ...args, x: 0.5, access: 'full', threadId: 'other' }, 'a')
    expect(assist).toHaveBeenCalledWith({ action: 'assist', operation: 'click', autoLock: true, ...args, id: status.id,
      owner: status.owner, requestId: status.requestId, revision: status.revision, threadId: 'a' })
    displayStatus({ ...status, revision: 3 }, true)
    await expect(pending).resolves.toEqual({ status: 'unverified' })
  })

  it('withdraws a pending request on a terminal event, even before the click preview renders', async () => {
    const status = open()
    const args = { viewId: share.viewId, snapshotId: 'snap', target: 'e2' }
    displayStatus({ ...status, share: { ...share, access: 'full' } }, true)
    chat.setState({ isRunning: true })
    assist.mockResolvedValueOnce({ status: 'blocked' })
    const pending = assistBrowser('browser_click', args, 'a')
    chat.setState({ isRunning: false })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ change: 'interrupt', id: status.id, viewId: share.viewId }))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ change: 'stop' }))
    await expect(pending).resolves.toMatchObject({ status: 'blocked', access: 'full', viewId: share.viewId })
  })

  it('keeps sharing on ordinary turn completion and ignores a stop in another thread', async () => {
    const status = open()
    displayStatus({ ...status, share: { ...share, access: 'full' } }, true)
    chat.setState({ isRunning: true })
    assist.mockResolvedValueOnce({ status: 'verified' })
    await assistBrowser('browser_click', { viewId: share.viewId, snapshotId: 'snap', target: 'e2' }, 'a')
    window.dispatchEvent(new CustomEvent('catimation:browser-stop-turn', { detail: 'other' }))
    expect(request).not.toHaveBeenCalled()
    chat.setState({ isRunning: false })
    expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'endTurn', id: status.id, owner: status.owner, threadId: 'a' })
    expect(useReceipts.getState().pages[status.id].share?.access).toBe('full')
    window.dispatchEvent(new CustomEvent('catimation:browser-stop-turn', { detail: 'a' }))
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ change: 'interrupt', id: status.id }))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ change: 'stop' }))
    expect(useReceipts.getState().pages[status.id].share?.access).toBe('full')
  })

  it('suspends in-flight access across a rapid switch while keeping the grant', async () => {
    const status = open()
    displayStatus({ ...status, share }, true)
    assist.mockResolvedValueOnce({ untrustedText: 'discard me' })
    const pending = assistBrowser('browser_read', {}, 'a')
    files.setState({ activeTabId: null })
    files.setState({ activeTabId: status.id })
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'share', change: 'stop' }))
    await expect(pending).rejects.toThrow()
    assist.mockResolvedValueOnce({ untrustedText: 'kept' })
    await expect(assistBrowser('browser_read', {}, 'a')).resolves.toMatchObject({ untrustedText: 'kept' })
    expect(assist).toHaveBeenCalledTimes(2)
  })

  it.each(['switch', 'pause', 'hide', 'close', 'next', 'revoke'] as const)(
    'never forwards a late page read on %s', async reason => {
      const status = open()
      displayStatus({ ...status, share }, true)
      assist.mockResolvedValueOnce({ untrustedText: 'discard me' })
      const pending = assistBrowser('browser_read', {}, 'a')
      if (reason === 'switch') chat.setState({ threadId: 'b' })
      if (reason === 'pause') displayStatus({ ...status, share: { ...share, viewId: 'new', control: 'paused' } }, true)
      if (reason === 'hide') displayStatus({ ...status, share }, false)
      if (reason === 'close') files.setState({ tabs: [], activeTabId: null })
      if (reason === 'next') displayStatus({ ...status, revision: 3 }, true)
      if (reason === 'revoke') displayStatus(status, true)
      await expect(pending).rejects.toThrow()
      expect(assist).toHaveBeenCalledOnce()
    })
})

describe('Agent presentations', () => {
  it('can present a web destination while the current page remains shared', async () => {
    const url = 'https://example.org/shared'
    const id = openBrowser({ kind: 'web', url })
    const browser = files.getState().tabs.find(t => t.id === id)!.browser!
    const status = { id, owner: browser.nativeOwner, requestId: browser.requestId, title: '', url,
      revision: 2, loading: false, ready: true, visible: true, back: false, forward: false }
    displayStatus(status, true)
    displayStatus({ ...status, share: { viewId: 'view', access: 'full', control: 'active' } }, true)
    const delivered = await present('browser_open', { url: status.url }, 'a')
    expect(delivered).toMatchObject({ opened: true, display: { state: 'displayed' } })
    expect(files.getState().tabs).toHaveLength(1)
  })

  it('does not let a redirected page claim delivery for its final URL', () => {
    const originalUrl = 'https://example.org/start'
    const finalUrl = 'https://example.org/redirected'
    const first = openBrowser({ kind: 'web', url: originalUrl })
    const browser = files.getState().tabs.find(t => t.id === first)!.browser!
    displayStatus({ id: first, owner: browser.nativeOwner, requestId: browser.requestId, title: '', url: finalUrl,
      revision: 2, loading: false, ready: true, visible: true, back: false, forward: false }, true)
    expect(openBrowser({ kind: 'web', url: originalUrl })).toBe(first)
    expect(openBrowser({ kind: 'web', url: finalUrl })).not.toBe(first)
    expect(files.getState().tabs).toHaveLength(2)
  })

  it('restores a hidden web tab without rotating its native display request', async () => {
    const url = 'https://example.org/hidden'
    const id = openBrowser({ kind: 'web', url })
    const browser = files.getState().tabs.find(t => t.id === id)!.browser!
    const status = { id, owner: browser.nativeOwner, requestId: browser.requestId, title: '', url,
      revision: 2, loading: false, ready: true, visible: true, back: false, forward: false }
    displayStatus(status, true)
    displayStatus(status, false)
    const delivered = present('browser_open', { url }, 'a')
    expect(useReceipts.getState().pages[id]).toMatchObject({ requestId: browser.requestId, state: 'requested' })
    displayStatus(status, true)
    await expect(delivered).resolves.toMatchObject({ opened: true, display: { state: 'displayed' } })
    expect(files.getState().tabs.find(t => t.id === id)?.browser?.requestId).toBe(browser.requestId)
  })

  it('can deliver an HTML preview while automatic full sharing is active', async () => {
    const id = openBrowser({ kind: 'html', path: file.path, mtime: 123 })
    const browser = files.getState().tabs.find(t => t.id === id)!.browser!
    const status = { id, owner: browser.nativeOwner, requestId: browser.requestId, title: '', url: '',
      revision: 2, loading: false, ready: true, visible: true, back: false, forward: false,
      mtime: 123, share: { viewId: 'view', access: 'full' as const, control: 'active' as const } }
    displayStatus(status, true)
    const delivered = await present('present', { files: [file], open: true }, 'a')
    expect(delivered).toMatchObject({ opened: true, display: { state: 'displayed' } })
    expect(files.getState().tabs).toHaveLength(1)
    expect(useReceipts.getState().pages[id].share).toEqual(status.share)
  })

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

  it('always shows and sends selected element structure without an opt-in checkbox', async () => {
    const pixels = { x: 8, y: -2197, width: 778, height: 3924 }
    const note: Note = {
      id: 'n', owner: 'a', capture: { tabId: 'test', revision: 4, width: 800, height: 600 },
      source: 'https://example.org', scope: 'regions', original: 'local only', preview: 'data:image/png;base64,AQID',
      boxes: ['pre', 'button'].map((tag, i) => ({
        id: String(i), comment: '核对', a: { x: 0, y: 0 }, b: { x: 1, y: 1 },
        target: { field: 'element', x: 0, y: 0, width: 1, height: 1,
          element: { tag, name: 'note', position: pixels, path: tag, html: '<' + tag + '>note</' + tag + '>' } },
      })),
    }
    useBrowserNotes.setState({ notes: [note] })
    const { container } = render(<NoteChips owner="a" />)
    expect(screen.queryByLabelText('附带结构摘要')).toBeNull()
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    const previews = Array.from(container.querySelectorAll('pre'), el => el.textContent ?? '')
    expect(previews).toHaveLength(2)
    expect(previews[0]).toContain('DOM Path: pre')
    expect(previews[0]).toContain('Position: top=-2197px, left=8px, width=778px, height=3924px')
    expect(previews[0]).toContain('HTML Element: <pre>note</pre>')
    expect(previews[1]).toContain('DOM Path: button')
    expect(previews[1]).toContain('HTML Element: <button>note</button>')
    const texts: string[] = []
    const send = async ({ text }: { text: string }) => { texts.push(text) }
    await act(() => submitNotes('a', [], 10, send))
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('DOM Path: pre')
    expect(texts[0]).toContain('Position: top=-2197px, left=8px, width=778px, height=3924px')
    expect(texts[0]).toContain('HTML Element: <pre>note</pre>')
    expect(texts[0]).toContain('DOM Path: button')
    expect(texts[0]).toContain('HTML Element: <button>note</button>')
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
    expect(send.mock.calls[0][0].text).not.toContain('DOM Path')
    expect(useBrowserNotes.getState().notes.map(n => n.owner)).toEqual(['b'])
  })
})
