// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ArtifactItem } from '../../../../../types/agent-timeline'
import { ArtifactCard } from '../cards/ArtifactCard'
import { MentionInput } from '../MentionInput'
import { useAgentChatStore } from '../store'
import { useFileExplorerStore } from '../../file-explorer/store'
import {
  buildChatMediaDragItem,
  serializeChatMediaDrag,
} from '../../file-explorer/dragHelpers'

function makeDataTransfer() {
  const store = new Map<string, string>()
  return {
    dropEffect: 'none',
    effectAllowed: 'all',
    files: [] as unknown as FileList,
    get types() {
      return [...store.keys()]
    },
    setData(type: string, value: string) {
      store.set(type, value)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
    clearData(type?: string) {
      if (type) store.delete(type)
      else store.clear()
    },
  } as unknown as DataTransfer
}

describe('Codex chat image drag-out & drop-into MentionInput', () => {
  beforeEach(() => {
    useAgentChatStore.setState({
      input: '',
      attachments: [],
      pendingReferences: [],
      isRunning: false,
      modelSelectionPending: undefined,
      error: undefined,
    } as never)
    useFileExplorerStore.setState({
      workspaceRoot: 'D:/work',
      workspaceTree: [],
      openReference: vi.fn(async () => undefined),
    } as never)
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = undefined
  })

  afterEach(() => {
    cleanup()
  })

  it('ArtifactCard drags original image URL (not .thumb512.webp) and local fallback path', () => {
    const originalUrl = 'https://assets.catimation.com/image-history/2026/12/09/hero.png'
    const item: ArtifactItem = {
      id: 'art-1',
      type: 'artifact',
      startedAt: Date.now(),
      artifacts: [
        {
          id: 'img-1',
          kind: 'image',
          name: 'hero.png',
          mime: 'image/png',
          size: 0,
          uri: originalUrl,
          fallbackUris: ['file:///D:/work/hero.png'],
        },
      ],
    }

    const { container } = render(<ArtifactCard item={item} />)
    const thumb = container.querySelector('[data-media-kind="image"]') as HTMLElement
    expect(thumb).toBeTruthy()
    expect(thumb.getAttribute('draggable')).toBe('true')

    // 渲染的缩略图 src 是持久化 512 缩略图,但 DOM 元数据标注原图、内部 <img> 禁止原生拖拽,
    // 拖出时写入 dataTransfer 的必须是原图而非 512px 缩略图
    const img = thumb.querySelector('img')
    expect(img?.getAttribute('src')).toContain('.thumb512.webp')
    expect(img?.getAttribute('draggable')).toBe('false')
    expect(img?.getAttribute('data-original-src')).toBe(originalUrl)
    expect(img?.getAttribute('data-original-name')).toBe('hero.png')
    expect(img?.getAttribute('data-original-fallbacks')).toContain('D:/work/hero.png')

    const dt = makeDataTransfer()
    fireEvent.dragStart(thumb, { dataTransfer: dt })

    expect(dt.getData('text/uri-list')).toBe(originalUrl)
    expect(dt.getData('text/plain')).toBe(originalUrl)
    const raw = dt.getData('application/x-catimation-chat-media')
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw)).toMatchObject({
      uri: originalUrl,
      localPath: 'D:/work/hero.png',
      kind: 'image',
      name: 'hero.png',
    })
  })

  it('MentionInput accepts dragged chat image via localPath when stat succeeds', async () => {
    const stat = vi.fn(async () => ({ ok: true as const, size: 12345, mime: 'image/png' }))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      fs: { stat },
    }

    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeChatMediaDrag(
      dt,
      buildChatMediaDragItem({
        uri: 'https://assets.catimation.com/image-history/2026/12/09/hero.png',
        fallbackUris: ['file:///D:/work/hero.png'],
        kind: 'image',
        name: 'hero.png',
        mime: 'image/png',
      }),
    )

    fireEvent.dragOver(form, { dataTransfer: dt })
    expect(dt.dropEffect).toBe('copy')

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().attachments).toHaveLength(1)
    })
    expect(stat).toHaveBeenCalledWith('D:/work/hero.png')
    expect(useAgentChatStore.getState().attachments[0]).toMatchObject({
      name: 'hero.png',
      path: 'D:/work/hero.png',
      mime: 'image/png',
    })
  })

  it('MentionInput falls back to https URL image reference and enables Send when local copy is unavailable', async () => {
    const originalUrl = 'https://assets.catimation.com/image-history/2026/12/09/remote-only.png'
    const stat = vi.fn(async () => ({ ok: false as const, error: 'ENOENT' }))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      fs: { stat },
    }

    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeChatMediaDrag(
      dt,
      buildChatMediaDragItem({
        uri: originalUrl,
        fallbackUris: ['file:///D:/work/deleted.png'],
        kind: 'image',
        name: 'remote-only.png',
        mime: 'image/png',
      }),
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().pendingReferences).toHaveLength(1)
    })
    expect(useAgentChatStore.getState().pendingReferences[0]).toMatchObject({
      type: 'image',
      label: 'remote-only.png',
      source: { kind: 'url', url: originalUrl },
      openBehavior: 'image',
    })

    // 只有远程图片引用、尚未打字时,Send 按钮也要可点
    const sendBtn = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)
  })

  it('MentionInput strips COS imageMogr2 thumb query when dropping external text/uri-list image', async () => {
    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    dt.setData(
      'text/uri-list',
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/09/a.png?imageMogr2/thumbnail/512x512%3E/format/webp/quality/85/ignore-error/1',
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().pendingReferences).toHaveLength(1)
    })
    expect(useAgentChatStore.getState().pendingReferences[0].source).toEqual({
      kind: 'url',
      url: 'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/09/a.png',
    })
  })
})
