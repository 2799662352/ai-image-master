// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentChatStore } from '../store'
import type { Message } from '../../../../../types/agent-timeline'

function imageMessage(id: string, uri: string): Message {
  const now = Date.now()
  return {
    id,
    role: 'user',
    createdAt: now,
    items: [{
      type: 'attachment',
      id: `${id}-item`,
      startedAt: now,
      attachments: [{
        id: `${id}-ref`,
        kind: 'image',
        name: 'a.png',
        mime: 'image/png',
        size: 4,
        uri,
      }],
    }],
  }
}

function blobUri(): string {
  return URL.createObjectURL(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }))
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

beforeEach(() => {
  useAgentChatStore.setState({
    threadId: 'thread-1',
    messages: [],
    threadSlices: {},
    rewoundTurns: [],
    isRunning: false,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('message blob URLs', () => {
  it('revokes a blob once its message is deleted and leaves a sibling alone', async () => {
    const gone = blobUri()
    const kept = blobUri()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    useAgentChatStore.setState({
      messages: [imageMessage('drop', gone), imageMessage('stay', kept)],
    })

    useAgentChatStore.getState().deleteMessage('drop')
    expect(revoke).not.toHaveBeenCalled()
    await nextFrame()

    expect(revoke).toHaveBeenCalledWith(gone)
    expect(revoke).not.toHaveBeenCalledWith(kept)
  })

  it('keeps the blob while the message sits in the rewind drawer', async () => {
    const uri = blobUri()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    useAgentChatStore.setState({ messages: [imageMessage('msg-0', uri)] })

    useAgentChatStore.getState().rewindMessageTurn('msg-0')
    await nextFrame()
    expect(revoke).not.toHaveBeenCalled()

    useAgentChatStore.getState().clearRewoundTurns()
    await nextFrame()
    expect(revoke).toHaveBeenCalledWith(uri)
  })

  it('keeps a blob that moved into a background thread and revokes one that only lived in the drawer', async () => {
    const moved = blobUri()
    const drawerOnly = blobUri()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const now = Date.now()
    useAgentChatStore.setState({
      threadId: 'thread-1',
      messages: [imageMessage('visible', moved)],
      rewoundTurns: [{
        id: 'turn-1',
        rewoundAt: now,
        originalIndex: 0,
        preview: 'drawer',
        messages: [imageMessage('drawer', drawerOnly)],
      }],
    })

    useAgentChatStore.getState().newThread()
    await nextFrame()

    const parked = useAgentChatStore.getState().threadSlices['thread-1']?.messages ?? []
    expect(parked.map((m) => m.id)).toEqual(['visible'])
    expect(revoke).toHaveBeenCalledWith(drawerOnly)
    expect(revoke).not.toHaveBeenCalledWith(moved)
  })

  it('does not revoke a blob still held by a background slice', async () => {
    const uri = blobUri()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const shared = imageMessage('same', uri)
    useAgentChatStore.setState({
      messages: [shared],
      threadSlices: {
        'thread-2': {
          messages: [imageMessage('copy', uri)],
          isRunning: false,
          tokenUsage: undefined,
          error: undefined,
        },
      },
    })

    useAgentChatStore.getState().deleteMessage('same')
    await nextFrame()
    expect(revoke).not.toHaveBeenCalled()
  })
})
