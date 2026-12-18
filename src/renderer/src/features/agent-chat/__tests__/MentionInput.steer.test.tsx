import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MentionInput } from '../MentionInput'
import { makeFileReference } from '../references/referenceUtils'
import { useAgentChatStore } from '../store'

const initial = useAgentChatStore.getState()

afterEach(() => {
  cleanup()
  useAgentChatStore.setState(initial, true)
})

beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    value: {
      agent: { sendMessage: vi.fn(), steer: vi.fn(), cancel: vi.fn() },
      fs: { stat: vi.fn(async () => ({ ok: true, size: 1, mime: 'text/plain', mtime: 1 })) },
    },
    configurable: true,
  })
  useAgentChatStore.setState({
    input: '',
    attachments: [],
    pendingReferences: [],
    editingMessageId: null,
    isRunning: false,
    threadId: undefined,
  } as never)
})

describe('MentionInput — 运行中插话 (turn/steer) routing', () => {
  it('never maps an empty Enter or an implicit submit to Stop', () => {
    const steer = vi.fn()
    const cancel = vi.fn()
    useAgentChatStore.setState({ isRunning: true, threadId: 't', input: ' \n ', steer, cancel })
    render(<MentionInput />)
    const field = screen.getByRole('textbox')
    expect(screen.getByRole('button', { name: 'Stop' }).getAttribute('type')).toBe('button')
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.submit(field.closest('form')!)
    expect(steer).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '补充' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
    expect(steer).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('offers Steer for attachments or references alone and goes back to Stop when removed', () => {
    const file = { path: 'D:/script.txt', name: 'script.txt', mime: 'text/plain' }
    useAgentChatStore.setState({ isRunning: true, threadId: 't', attachments: [{ ...file, size: 4 }] })
    render(<MentionInput />)
    expect(screen.getByRole('button', { name: 'Steer' })).toBeTruthy()
    act(() => useAgentChatStore.setState({ attachments: [], pendingReferences: [makeFileReference(file)] }))
    expect(screen.getByRole('button', { name: 'Steer' })).toBeTruthy()
    act(() => useAgentChatStore.setState({ pendingReferences: [] }))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
  })

  it('stops via the Steer menu without submitting or deleting the draft', () => {
    const cancel = vi.fn()
    const steer = vi.fn()
    const send = vi.fn()
    const input = '  先等等，再改这里'
    useAgentChatStore.setState({ isRunning: true, threadId: 't', input, cancel, steer, send })
    render(<MentionInput />)
    const toggle = screen.getByRole('button', { name: '更多回复操作' })
    fireEvent.click(toggle)
    const stop = screen.getByRole('menuitem', { name: '停止回复，保留草稿' })
    expect(document.activeElement).toBe(stop)
    fireEvent.click(stop)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(steer).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('textbox'))
    expect(useAgentChatStore.getState().input).toBe(input)
    expect(screen.queryByRole('menu')).toBeNull()
    act(() => useAgentChatStore.setState({ isRunning: false }))
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('dismisses the menu with Escape, outside focus, a chat switch or the end of a turn', () => {
    const cancel = vi.fn()
    useAgentChatStore.setState({ isRunning: true, threadId: 'A', input: '改', cancel })
    render(<MentionInput />)
    const toggle = screen.getByRole('button', { name: '更多回复操作' })
    fireEvent.keyDown(toggle, { key: 'ArrowUp' })
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' })
    expect(document.activeElement).toBe(toggle)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(toggle)
    act(() => screen.getByRole('textbox').focus())
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(toggle)
    act(() => useAgentChatStore.setState({ threadId: 'B' }))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多回复操作' }))
    act(() => useAgentChatStore.setState({ isRunning: false }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('keeps Stop available until the draft can actually be steered', () => {
    const steer = vi.fn()
    useAgentChatStore.setState({ isRunning: true, input: '等会再说', steer })
    render(<MentionInput />)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    act(() => useAgentChatStore.setState({
      threadId: 't',
      modelSelectionPending: {
        gatewayId: 'rightcode', modelId: 'gpt-5.5', contextWindow: 272_000,
        catalogRevision: 'catalog-1', requestVersion: 1,
      },
    }))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(steer).not.toHaveBeenCalled()
    act(() => useAgentChatStore.setState({ modelSelectionPending: undefined }))
    expect(screen.getByRole('button', { name: 'Steer' })).toBeTruthy()
  })

  it('keeps edit actions independent from the running slot', () => {
    const submitEditMessage = vi.fn()
    useAgentChatStore.setState({ isRunning: true, editingMessageId: 'm', input: '修订', submitEditMessage })
    render(<MentionInput />)
    expect(screen.queryByRole('button', { name: /^(Stop|Steer)$/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save & Submit' }))
    expect(submitEditMessage).toHaveBeenCalledTimes(1)
  })

  it('routes Enter/submit to steer (not send) while a turn is running', () => {
    const steer = vi.fn(async () => undefined)
    const send = vi.fn(async () => undefined)
    useAgentChatStore.setState({
      isRunning: true,
      threadId: 'thread-1',
      input: 'actually, focus on the failing test',
      steer,
      send,
    } as never)

    render(<MentionInput />)
    // While running the primary button is a live "Steer" submit, not a disabled "Running".
    const btn = screen.getByRole('button', { name: 'Steer' })
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(btn)

    expect(steer).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps the composer input enabled while running so the user can type an interjection', () => {
    useAgentChatStore.setState({ isRunning: true, threadId: 'thread-1', input: '' } as never)
    render(<MentionInput />)
    const textarea = screen.getByRole('textbox')
    expect((textarea as HTMLTextAreaElement).disabled).toBe(false)
  })

  it('orders and disables the model, collaboration, and image controls while running', () => {
    useAgentChatStore.setState({
      isRunning: true,
      threadId: 'thread-1',
      input: '',
      collabModeKind: 'default',
      collabModeByThread: { 'thread-1': 'default' },
      collabModePendingByThread: {},
    } as never)
    render(<MentionInput />)

    const model = screen.getByRole('button', { name: /GPT-/ })
    const collaboration = screen.getByRole('button', { name: '切换到 Plan' })
    const image = screen.getByRole('button', { name: /出图渠道/ })

    expect(model.compareDocumentPosition(collaboration) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
    expect(collaboration.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
    expect((model as HTMLButtonElement).disabled).toBe(true)
    expect((collaboration as HTMLButtonElement).disabled).toBe(true)
    expect((image as HTMLButtonElement).disabled).toBe(true)
  })

  it('still routes to send when idle', () => {
    const steer = vi.fn(async () => undefined)
    const send = vi.fn(async () => undefined)
    useAgentChatStore.setState({
      isRunning: false,
      threadId: 'thread-1',
      input: 'a brand new request',
      steer,
      send,
    } as never)

    render(<MentionInput />)
    const btn = screen.getByRole('button', { name: 'Send' })
    fireEvent.click(btn)

    expect(send).toHaveBeenCalledTimes(1)
    expect(steer).not.toHaveBeenCalled()
  })

  it('plain Enter sends (submitAction); Shift+Enter does not', () => {
    const send = vi.fn(async () => undefined)
    useAgentChatStore.setState({
      isRunning: false,
      threadId: 'thread-1',
      input: 'hello there',
      send,
    } as never)

    render(<MentionInput />)
    const textarea = screen.getByRole('textbox')

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(send).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not send on Enter while an IME composition is active', () => {
    const send = vi.fn(async () => undefined)
    useAgentChatStore.setState({ isRunning: false, threadId: 'thread-1', input: '你好', send } as never)

    render(<MentionInput />)
    const textarea = screen.getByRole('textbox')
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
  })

  it('does not turn the second click of a double-click on Steer into Stop', () => {
    const cancel = vi.fn()
    const steer = vi.fn(async () => { useAgentChatStore.setState({ input: '' }) })
    useAgentChatStore.setState({ isRunning: true, threadId: 't', input: '补充', steer, cancel })
    render(<MentionInput />)
    fireEvent.click(screen.getByRole('button', { name: 'Steer' }), { detail: 1 })
    const stop = screen.getByRole('button', { name: 'Stop' })
    fireEvent.click(stop, { detail: 2 })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(cancel).not.toHaveBeenCalled()
    fireEvent.click(stop, { detail: 1 })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('keeps a Stop button available to interrupt while running', () => {
    const cancel = vi.fn(async () => undefined)
    useAgentChatStore.setState({ isRunning: true, threadId: 'thread-1', input: '', cancel } as never)
    render(<MentionInput />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(cancel).toHaveBeenCalledTimes(1)
  })
})
