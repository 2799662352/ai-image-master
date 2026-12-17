import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Message, TimelineItem } from '../../../../../types/agent-timeline'
import {
  captureImageInsertCursor,
  clearCodexArtifacts,
  getCodexArtifacts,
  mergeCodexArtifacts,
  recordCodexArtifact,
} from '../codexArtifactPersistence'

const THREAD = 'thread-1'

function userMsg(id: string, createdAt: number): Message {
  return {
    id,
    role: 'user',
    createdAt,
    items: [{ type: 'text', id: `${id}-t`, startedAt: createdAt, content: 'hi' }],
  }
}

function assistantMsg(id: string, createdAt: number): Message {
  return {
    id,
    role: 'assistant',
    createdAt,
    items: [{ type: 'text', id: `${id}-t`, startedAt: createdAt, content: 'reply' }],
  }
}

function textItem(id: string, content: string): TimelineItem {
  return { type: 'text', id, startedAt: 1, content }
}

function textOf(message: Message): string[] {
  return message.items.flatMap((item) => (item.type === 'text' ? [item.content] : []))
}

describe('codexArtifactPersistence', () => {
  beforeEach(() => globalThis.localStorage?.clear())
  afterEach(() => globalThis.localStorage?.clear())

  it('records and reads anchors per thread', () => {
    recordCodexArtifact(THREAD, { id: 'codex-artifact-1', createdAt: 100, prompt: 'cat', historyId: 1 })
    const anchors = getCodexArtifacts(THREAD)
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toMatchObject({ id: 'codex-artifact-1', historyId: 1, prompt: 'cat' })
    expect(getCodexArtifacts('other')).toEqual([])
  })

  it('replaces an anchor on id collision (idempotent re-record)', () => {
    recordCodexArtifact(THREAD, { id: 'a', createdAt: 1, historyId: 1 })
    recordCodexArtifact(THREAD, { id: 'a', createdAt: 2, historyId: 1, prompt: 'updated' })
    const anchors = getCodexArtifacts(THREAD)
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toMatchObject({ createdAt: 2, prompt: 'updated' })
  })

  it('clears anchors for a thread', () => {
    recordCodexArtifact(THREAD, { id: 'a', createdAt: 1, historyId: 1 })
    clearCodexArtifacts(THREAD)
    expect(getCodexArtifacts(THREAD)).toEqual([])
  })

  it('rebuilds an artifact bubble from the history URLs and puts it back on its turn', () => {
    recordCodexArtifact(THREAD, { id: 'codex-artifact-7', createdAt: 150, prompt: 'orange cat', historyId: 7 })
    const server = [userMsg('u1', 100), userMsg('u2', 200)]

    const merged = mergeCodexArtifacts(THREAD, server, (id) =>
      id === 7 ? ['https://cdn.example/cat.png'] : undefined,
    )

    // The image finished during the first turn, so it sits before the next
    // user message instead of sliding to the bottom of the thread.
    expect(merged.map((m) => m.id)).toEqual(['u1', 'msg-codex-artifact-7', 'u2'])
    const bubble = merged[1]
    expect(bubble.role).toBe('assistant')
    const item = bubble.items[0]
    expect(item.type).toBe('artifact')
    if (item.type === 'artifact') {
      expect(item.status).toBe('done')
      expect(item.artifacts[0].uri).toBe('https://cdn.example/cat.png')
      expect(item.artifacts[0].name).toBe('cat.png')
      expect(item.prompt).toBe('orange cat')
    }
  })

  it('carries the tool-saved local copies as fallbackUris so an unreachable COS url still renders', () => {
    recordCodexArtifact(THREAD, {
      id: 'a',
      createdAt: 1,
      historyId: 9,
      paths: ['D:\\out\\a-1.png', 'D:\\out\\a-2.png'],
    })
    const merged = mergeCodexArtifacts(THREAD, [], () => [
      'https://bucket.cos.ap-guangzhou.myqcloud.com/a-1.png',
      'https://bucket.cos.ap-guangzhou.myqcloud.com/a-2.png',
    ])
    const item = merged[0].items[0]
    expect(item.type).toBe('artifact')
    if (item.type !== 'artifact') return
    // Copy #i backs url #i first, the rest trail behind it.
    expect(item.artifacts[0].fallbackUris).toEqual(['file:///D:/out/a-1.png', 'file:///D:/out/a-2.png'])
    expect(item.artifacts[1].fallbackUris).toEqual(['file:///D:/out/a-2.png', 'file:///D:/out/a-1.png'])
  })

  it('drops an expired presigned model url from history and falls back to the local copies', () => {
    const expired =
      'https://aigc-output-image-1326893053.cos.ap-guangzhou.myqcloud.com/x.png?q-sign-algorithm=sha1&q-ak=AKID&q-sign-time=1700000000;1700003600&q-key-time=1700000000;1700003600&q-header-list=host&q-url-param-list=&q-signature=abc'
    recordCodexArtifact(THREAD, { id: 'a', createdAt: 1, historyId: 9, paths: ['D:\\out\\x.png'] })
    const merged = mergeCodexArtifacts(THREAD, [], () => [expired])
    const item = merged[0].items[0]
    if (item.type !== 'artifact') throw new Error('expected artifact')
    expect(item.artifacts).toHaveLength(1)
    expect(item.artifacts[0].uri).toBe('file:///D:/out/x.png')
    expect(item.artifacts[0].fallbackUris).toBeUndefined()
  })

  it('skips the bubble entirely when the history url expired and no local copy exists', () => {
    const expired = 'https://x.cos.ap-guangzhou.myqcloud.com/x.png?q-sign-time=1700000000;1700003600&q-signature=abc'
    recordCodexArtifact(THREAD, { id: 'a', createdAt: 1, historyId: 9 })
    expect(mergeCodexArtifacts(THREAD, [], () => [expired])).toEqual([])
  })

  it('never floats a rebuilt bubble above the server messages, even when server times read newer (reload clock skew)', () => {
    // Reproduces the reported bug: after closing/reopening, server messages can
    // come back stamped with the reopen time (newer than the anchor). The image
    // must stay at the bottom where it was generated, not drift to the top.
    recordCodexArtifact(THREAD, { id: 'codex-artifact-7', createdAt: 150, prompt: 'cat', historyId: 7 })
    const reopenedAt = 9_000_000_000_000
    const server = [userMsg('u1', reopenedAt), userMsg('u2', reopenedAt)]

    const merged = mergeCodexArtifacts(THREAD, server, () => ['https://cdn.example/cat.png'])

    expect(merged.map((m) => m.id)).toEqual(['u1', 'u2', 'msg-codex-artifact-7'])
  })

  it('puts each image under the turn that produced it, after that turn’s reply', () => {
    recordCodexArtifact(THREAD, { id: 'late', createdAt: 350, historyId: 2 })
    recordCodexArtifact(THREAD, { id: 'early', createdAt: 150, historyId: 1 })
    const server = [
      userMsg('u1', 100),
      assistantMsg('a1', 180),
      userMsg('u2', 300),
      assistantMsg('a2', 400),
    ]

    const merged = mergeCodexArtifacts(THREAD, server, (id) => [`https://cdn.example/${id}.png`])

    // Anchor time is before turn_completed, but the bubble still stays under
    // that turn’s assistant text — not above it, and not piled at the bottom.
    expect(merged.map((m) => m.id)).toEqual([
      'u1',
      'a1',
      'msg-early',
      'u2',
      'a2',
      'msg-late',
    ])
  })

  it('keeps two images from the same turn together, in the order they finished', () => {
    recordCodexArtifact(THREAD, { id: 'second', createdAt: 160, historyId: 2 })
    recordCodexArtifact(THREAD, { id: 'first', createdAt: 140, historyId: 1 })
    const server = [userMsg('u1', 100), assistantMsg('a1', 200), userMsg('u2', 300)]

    const merged = mergeCodexArtifacts(THREAD, server, (id) => [`https://cdn.example/${id}.png`])

    expect(merged.map((m) => m.id)).toEqual([
      'u1',
      'a1',
      'msg-first',
      'msg-second',
      'u2',
    ])
  })

  it('remembers the insert cursor on the anchor', () => {
    recordCodexArtifact(THREAD, {
      id: 'mid',
      createdAt: 150,
      historyId: 1,
      afterItemId: 'before',
      afterOffset: 5,
    })
    expect(getCodexArtifacts(THREAD)[0]).toMatchObject({ afterItemId: 'before', afterOffset: 5 })
  })

  it('puts an image back between the two text items it interrupted', () => {
    recordCodexArtifact(THREAD, {
      id: 'mid',
      createdAt: 150,
      historyId: 1,
      afterItemId: 'before',
      afterOffset: 'hello'.length,
    })
    const server: Message[] = [
      userMsg('u1', 100),
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 9_000_000_000_000,
        items: [textItem('before', 'hello'), textItem('after', 'world')],
      },
      userMsg('u2', 9_000_000_000_000),
    ]

    const merged = mergeCodexArtifacts(THREAD, server, () => ['https://cdn.example/mid.png'])

    // Server timestamps are the reopen clock. The cursor still wins, so the
    // image does not drop to the bottom of the thread or sit under the reply.
    expect(merged.map((m) => m.id)).toEqual(['u1', 'a1', 'msg-mid', 'a1:after:1', 'u2'])
    expect(textOf(merged[1])).toEqual(['hello'])
    expect(merged[2].items[0].type).toBe('artifact')
    expect(textOf(merged[3])).toEqual(['world'])
  })

  it('splits one text item where the image was opened, and keeps a second image in order', () => {
    recordCodexArtifact(THREAD, {
      id: 'later',
      createdAt: 180,
      historyId: 2,
      afterItemId: 'body',
      afterOffset: 8,
    })
    recordCodexArtifact(THREAD, {
      id: 'earlier',
      createdAt: 140,
      historyId: 1,
      afterItemId: 'body',
      afterOffset: 3,
    })
    const server: Message[] = [
      userMsg('u1', 100),
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 200,
        items: [textItem('body', 'abcdefghij')],
      },
    ]

    const merged = mergeCodexArtifacts(THREAD, server, (id) => [`https://cdn.example/${id}.png`])

    expect(merged.map((m) => m.id)).toEqual(['u1', 'a1', 'msg-earlier', 'a1:after:1', 'msg-later', 'a1:after:2'])
    expect(textOf(merged[1])).toEqual(['abc'])
    expect(textOf(merged[3])).toEqual(['defgh'])
    expect(textOf(merged[5])).toEqual(['ij'])
    expect(merged[3].items[0]).toMatchObject({ type: 'text', id: 'body:c3' })
    expect(merged[5].items[0]).toMatchObject({ type: 'text', id: 'body:c8' })
  })

  it('keeps an image that opened before any assistant text above that text', () => {
    recordCodexArtifact(THREAD, {
      id: 'first',
      createdAt: 120,
      historyId: 1,
      afterItemId: 'u1-t',
      afterOffset: 2,
    })
    const server = [userMsg('u1', 100), assistantMsg('a1', 200)]

    const merged = mergeCodexArtifacts(THREAD, server, () => ['https://cdn.example/first.png'])

    expect(merged.map((m) => m.id)).toEqual(['u1', 'msg-first', 'a1'])
    expect(textOf(merged[0])).toEqual(['hi'])
    expect(textOf(merged[2])).toEqual(['reply'])
  })

  it('falls back to the bottom of the turn when the recorded item is gone', () => {
    recordCodexArtifact(THREAD, {
      id: 'orphan',
      createdAt: 150,
      historyId: 1,
      afterItemId: 'missing',
      afterOffset: 3,
    })
    const server = [userMsg('u1', 100), assistantMsg('a1', 180), userMsg('u2', 300)]

    const merged = mergeCodexArtifacts(THREAD, server, () => ['https://cdn.example/orphan.png'])

    expect(merged.map((m) => m.id)).toEqual(['u1', 'a1', 'msg-orphan', 'u2'])
  })

  it('captureImageInsertCursor skips a live artifact bubble and records the text in front of it', () => {
    const cursor = captureImageInsertCursor([
      {
        id: 'a',
        role: 'assistant',
        createdAt: 1,
        items: [
          textItem('t', 'hello'),
          { type: 'artifact', id: 'img', startedAt: 2, artifacts: [], status: 'generating' },
        ],
      },
    ])
    expect(cursor).toEqual({ afterItemId: 't', afterOffset: 5 })
    expect(captureImageInsertCursor([])).toBeUndefined()
  })

  it('skips anchors whose history record no longer resolves to a URL', () => {
    recordCodexArtifact(THREAD, { id: 'gone', createdAt: 150, historyId: 99 })
    const server = [userMsg('u1', 100)]
    const merged = mergeCodexArtifacts(THREAD, server, () => undefined)
    expect(merged).toEqual(server)
  })

  it('drops pending placeholder URLs (upload not yet settled)', () => {
    recordCodexArtifact(THREAD, { id: 'p', createdAt: 150, historyId: 5 })
    const server = [userMsg('u1', 100)]
    const merged = mergeCodexArtifacts(THREAD, server, () => ['pending:123'])
    expect(merged).toEqual(server)
  })

  it('falls back to saved local paths when history still has pending placeholders', () => {
    const savedPath = 'C:\\Users\\me\\AppData\\Roaming\\app\\agent\\uploads\\deadbeef.png'
    recordCodexArtifact(THREAD, {
      id: 'p',
      createdAt: 150,
      historyId: 5,
      paths: [savedPath],
    })
    const server = [userMsg('u1', 100)]
    const merged = mergeCodexArtifacts(THREAD, server, () => ['pending:123'])
    const item = merged[1].items[0]
    expect(item.type).toBe('artifact')
    if (item.type === 'artifact') {
      expect(item.artifacts[0].uri).toBe('file:///C:/Users/me/AppData/Roaming/app/agent/uploads/deadbeef.png')
    }
  })

  it('prefers durable history URLs over local fallback paths once upload settles', () => {
    recordCodexArtifact(THREAD, {
      id: 'p',
      createdAt: 150,
      historyId: 5,
      paths: ['C:\\Users\\me\\local.png'],
    })
    const server = [userMsg('u1', 100)]
    const merged = mergeCodexArtifacts(THREAD, server, () => ['https://cdn.example/durable.png'])
    const item = merged[1].items[0]
    expect(item.type).toBe('artifact')
    if (item.type === 'artifact') {
      expect(item.artifacts[0].uri).toBe('https://cdn.example/durable.png')
    }
  })

  it('returns server messages untouched when no anchors exist', () => {
    const server = [userMsg('u1', 100)]
    expect(mergeCodexArtifacts(THREAD, server, () => ['x'])).toBe(server)
  })
})
