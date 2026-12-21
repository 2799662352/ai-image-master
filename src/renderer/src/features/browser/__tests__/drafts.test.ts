import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentChatStore as chat } from '../../agent-chat/store'
import { useReceipts, beginDisplay, displayStatus, forgetDisplay } from '../receipts'
import { observePages } from '../pages'
import { submitNotes, useBrowserNotes as draft, type Note, type BrowserSubmission } from '../drafts'
import { composeSelection, cropPixels, type Selection } from '../selectionImage'

const box = (id: string, x = 0.1, y = 0.1): Selection => ({
  id, comment: '缩小标题', a: { x, y }, b: { x: x + 0.25, y: y + 0.25 },
})
const note = (id: string, owner = 'A'): Note => ({
  id, owner, capture: { tabId: 'test', revision: 4, width: 600, height: 480 }, source: '标题.html', original: 'private-source', preview: 'data:image/png;base64,AQID',
  boxes: [box(id)], scope: 'regions',
})
const sendMessage = vi.fn()
const steer = vi.fn()
const notes = () => draft.getState().notes
let stop: () => void

beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { agent: { sendMessage, steer }, attachments: { listTree: vi.fn(async () => []) } },
  })
  chat.setState({ threadId: 'A', messages: [], threadSlices: {}, attachments: [], pendingReferences: [],
    pendingCanvasContext: null, pendingWorkbenchNoticesByThread: {},
    input: '请按批注调整', isRunning: false, runningByThread: {}, failedSendSnapshots: {}, error: undefined })
  draft.setState({ notes: [note('n')] })
  stop = observePages()
})
afterEach(() => {
  stop()
  vi.restoreAllMocks()
  sendMessage.mockReset()
  steer.mockReset()
  draft.setState({ notes: [] })
  Reflect.deleteProperty(window, 'electronAPI')
})

describe('browser draft admission', () => {
  it.each(['send', 'steer'] as const)('isolates resume from unsent drafts on successful and rejected %s', async method => {
    const api = method === 'steer' ? steer : sendMessage
    const unsent = {
      input: '保留输入', attachments: [{ name: 'private.png' } as never], pendingReferences: [{ path: 'private' } as never],
      pendingCanvasContext: 'private canvas', pendingWorkbenchNoticesByThread: { A: ['private notice'] },
    }
    chat.setState({ ...unsent, isRunning: method === 'steer' })
    const confirm = vi.fn()
    const batch = { resumeOnly: true, text: '继续', images: [], confirm }
    api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ threadId: 'A' })
    await chat.getState()[method](batch)
    expect(confirm).not.toHaveBeenCalled()
    expect(chat.getState()).toMatchObject({ ...unsent, messages: [] })
    await chat.getState()[method](batch)
    expect(confirm).toHaveBeenCalledOnce()
    expect(notes()).toHaveLength(1)
    expect(chat.getState()).toMatchObject(unsent)
    for (const [params] of api.mock.calls)
      expect(params).toMatchObject({ threadId: 'A', content: '继续', attachments: [], references: [] })
  })

  it('keeps the original batch editable on failure, never attaches the original and retries once', async () => {
    sendMessage.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ threadId: 'A' })
    await submitNotes('A', [], 20, chat.getState().send)
    expect(chat.getState()).toMatchObject({ input: '请按批注调整', error: 'offline', attachments: [], messages: [] })
    expect(notes()[0].pending).toBe(false)
    expect(Object.keys(chat.getState().failedSendSnapshots)).toHaveLength(0)
    await submitNotes('A', [], 20, chat.getState().send)
    expect(notes()).toHaveLength(0)
    for (const [params] of sendMessage.mock.calls) {
      expect(params.attachments).toHaveLength(1)
      expect(Array.from(new Uint8Array(params.attachments[0].buffer))).toEqual([1, 2, 3])
      expect(params.content.match(/缩小标题/g)).toHaveLength(1)
      expect(JSON.stringify(params)).not.toContain('private-source')
    }
  })

  it('prevents a double submit and clears only the batch acknowledged after a thread change', async () => {
    let admit!: () => void
    const send = vi.fn((batch: BrowserSubmission) => new Promise<void>(resolve => {
      admit = () => { batch.confirm(); resolve() }
    }))
    const first = submitNotes('A', [], 20, send)
    await submitNotes('A', [], 20, send)
    expect(send).toHaveBeenCalledTimes(1)
    draft.setState({ notes: [...notes(), note('added'), note('n2', 'B')] })
    chat.setState({ threadId: 'B' })
    admit()
    await first
    expect(notes().map(n => n.id)).toEqual(['added', 'n2'])
  })

  it('recovers both steer text and screenshot without merging them twice', async () => {
    chat.setState({ isRunning: true })
    steer.mockRejectedValueOnce(new Error('interrupted')).mockResolvedValueOnce({ threadId: 'A' })
    await submitNotes('A', [], 20, chat.getState().steer)
    expect(chat.getState().input).toBe('请按批注调整')
    expect(chat.getState().attachments).toHaveLength(0)
    expect(notes()).toHaveLength(1)
    await submitNotes('A', [], 20, chat.getState().steer)
    expect(steer.mock.calls[1][0].attachments).toHaveLength(1)
    expect(notes()).toHaveLength(0)
  })

  it('submits only the selected shot reference and flags a removed target after a new delivery', async () => {
    const item = note('proposal')
    const ref = { shot: '03', version: 'v1', field: 'title' as const }
    item.boxes[0].target = { x: 0.1, y: 0.1, width: 0.25, height: 0.25, field: 'title', ref }
    draft.setState({ notes: [item] })
    const requestId = beginDisplay('test', 'owner')
    const base = { id: 'test', owner: 'owner', requestId, ready: true, loading: false,
      visible: true, title: 'private', url: '', back: false, forward: false }
    displayStatus({ ...base, revision: 5, shotRefs: [{ ...ref, shot: '04' }, ref] }, true)
    const send = vi.fn(async (_batch: BrowserSubmission) => {})
    await submitNotes('A', [], 20, send)
    expect(send.mock.calls[0][0].text).toContain('【镜头 03 · 标题 · v1】缩小标题')
    expect(send.mock.calls[0][0].text).not.toContain('04')
    displayStatus({ ...base, revision: 6, shotRefs: [] }, true)
    await submitNotes('A', [], 20, send)
    expect(send.mock.calls[1][0].text).toContain('目标已失效，仅参考原图')
    expect(useReceipts.getState().pages.test.revision).toBe(6)
    forgetDisplay('test')
  })

  it('does not restore a failed annotation into a different chat', async () => {
    let reject!: (err: Error) => void
    sendMessage.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    const pending = submitNotes('A', [], 20, chat.getState().send)
    chat.setState({ threadSlices: { B: { messages: [], isRunning: false } } })
    await chat.getState().switchThread('B')
    chat.getState().setInput('B 草稿')
    reject(new Error('offline'))
    await pending
    expect(chat.getState().input).toBe('B 草稿')
    expect(chat.getState().attachments).toHaveLength(0)
    expect(notes()[0]).toMatchObject({ owner: 'A', pending: false })
    expect(chat.getState().threadSlices.A?.messages).toHaveLength(0)
  })
})

describe('region-only output', () => {
  it('rounds inward, handles reverse drags and refuses empty space', () => {
    const sample = { ...box('x'), a: { x: 0.815, y: 0.925 }, b: { x: 0.015, y: 0.025 } }
    expect(cropPixels(sample, 100, 100)).toEqual({ x: 2, y: 3, w: 79, h: 89 })
    expect(() => cropPixels(sample, 1, 1)).toThrow('选区太小')
  })

  it.each([1, 2, 9])('draws %i separate source rectangles even on overlap', n => {
    const drawImage = vi.fn()
    const ctx = { drawImage, fillRect: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AQID')
    const image = { naturalWidth: 800, naturalHeight: 400 } as HTMLImageElement
    const regions = Array.from({ length: n }, (_, i) => box(String(i), 0.125 + i / 16, 0.25))
    composeSelection(image, regions, 'regions')
    expect(drawImage).toHaveBeenCalledTimes(n)
    expect(ctx.fillText.mock.calls.map(c => c[0])).toEqual(regions.map((_, i) => String(i + 1)))
    drawImage.mock.calls.forEach((args, i) => {
      expect(args).toHaveLength(9)
      expect(args.slice(1, 5)).toEqual([100 + 50 * i, 100, 200, 100])
    })
  })
})
