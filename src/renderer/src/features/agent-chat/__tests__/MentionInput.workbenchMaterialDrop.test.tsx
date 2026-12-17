// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MentionInput } from '../MentionInput'
import { useAgentChatStore } from '../store'
import { useFileExplorerStore } from '../../file-explorer/store'
import {
  serializeWorkbenchMaterialDrag,
  type WorkbenchMaterialDragItem,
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
  } as unknown as DataTransfer
}

function makeMaterial(patch: Partial<WorkbenchMaterialDragItem> = {}): WorkbenchMaterialDragItem {
  return {
    cardId: 'card-0123456789',
    cardNumber: 1,
    projectId: 'proj-1',
    projectName: '未命名剧 25',
    boardId: 'board-1',
    boardName: '分段 1',
    kind: 'image',
    slotLabel: '参考图',
    index1: 2,
    totalCount: 5,
    name: 'hero.png',
    src: 'D:\\work\\hero.png',
    localPath: 'D:\\work\\hero.png',
    uploadedUrl: 'https://assets.catimation.com/image-history/2026/12/10/hero.png',
    cardStatus: 'succeeded',
    cardPromptHead: '00:11.0-00:15.0 与重甲骑士角力',
    ...patch,
  }
}

function decodeMarkdownAttachment(name: string): string {
  const att = useAgentChatStore.getState().attachments.find((a) => a.name === name)
  if (!att?.buffer) throw new Error(`missing markdown attachment ${name}`)
  return new TextDecoder().decode(new Uint8Array(att.buffer))
}

describe('MentionInput Video Workbench individual reference material drop', () => {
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

  it('sets dropEffect=copy on dragOver and attaches BOTH index .md and in-root local original image', async () => {
    const stat = vi.fn(async () => ({ ok: true as const, size: 42000, mime: 'image/png' }))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = { fs: { stat } }

    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeWorkbenchMaterialDrag(dt, makeMaterial())

    fireEvent.dragOver(form, { dataTransfer: dt })
    expect(dt.dropEffect).toBe('copy')

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().attachments).toHaveLength(2)
    })

    const attachments = useAgentChatStore.getState().attachments
    expect(attachments[0]).toMatchObject({
      name: 'workbench-ref-card-012-image2.md',
      mime: 'text/markdown',
    })
    expect(attachments[1]).toMatchObject({
      name: 'hero.png',
      path: 'D:\\work\\hero.png',
      mime: 'image/png',
    })

    const md = decodeMarkdownAttachment('workbench-ref-card-012-image2.md')
    expect(md).toContain('未命名剧 25')
    expect(md).toContain('分段 1')
    expect(md).toContain('#01 · `card-0123456789`')
    expect(md).toContain('@Image2')
    expect(md).toContain('D:\\work\\hero.png')

    // .md 索引芯片对用户可见且可移除
    expect(screen.getByText('workbench-ref-card-012-image2.md')).toBeTruthy()
  })

  it('falls back to durable https URL reference when localPath is outside allowed roots and uploadedUrl exists', async () => {
    const stat = vi.fn(async () => ({ ok: false as const, error: 'outside allowed roots' }))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = { fs: { stat } }

    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeWorkbenchMaterialDrag(
      dt,
      makeMaterial({
        src: 'E:\\external\\char.png',
        localPath: 'E:\\external\\char.png',
        uploadedUrl: 'https://assets.catimation.com/image-history/2026/12/10/char.png',
        name: 'char.png',
      }),
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().pendingReferences).toHaveLength(1)
    })

    expect(useAgentChatStore.getState().attachments.map((a) => a.name)).toEqual([
      'workbench-ref-card-012-image2.md',
    ])
    expect(useAgentChatStore.getState().pendingReferences[0]).toMatchObject({
      type: 'image',
      label: 'char.png',
      source: { kind: 'url', url: 'https://assets.catimation.com/image-history/2026/12/10/char.png' },
      openBehavior: 'image',
    })
    expect(useAgentChatStore.getState().error).toBeUndefined()
  })

  it('attaches out-of-root local image by path (without out-of-root pendingReference) when not yet uploaded', async () => {
    const stat = vi.fn(async () => ({ ok: false as const, error: 'outside allowed roots' }))
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = { fs: { stat } }

    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeWorkbenchMaterialDrag(
      dt,
      makeMaterial({
        src: 'E:\\external\\local-only.jpg',
        localPath: 'E:\\external\\local-only.jpg',
        uploadedUrl: undefined,
        resolvedSourceUrl: undefined,
        previewUrl: undefined,
        name: 'local-only.jpg',
      }),
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().attachments).toHaveLength(2)
    })

    expect(useAgentChatStore.getState().attachments[1]).toMatchObject({
      name: 'local-only.jpg',
      path: 'E:\\external\\local-only.jpg',
      mime: 'image/jpeg',
    })
    // 绝不 push 越界的本地 pendingReference（否则点 Send 会撞 allowedRoots 报错）
    expect(useAgentChatStore.getState().pendingReferences).toHaveLength(0)
    expect(useAgentChatStore.getState().error).toBeUndefined()
  })

  it('attaches index .md and decoded buffer for inline data:image when no localPath or https URL exists', async () => {
    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    serializeWorkbenchMaterialDrag(
      dt,
      makeMaterial({
        src: `data:image/png;base64,${tinyPngBase64}`,
        localPath: undefined,
        uploadedUrl: undefined,
        resolvedSourceUrl: undefined,
        previewUrl: undefined,
        name: 'pasted.png',
      }),
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().attachments).toHaveLength(2)
    })

    const imgAtt = useAgentChatStore.getState().attachments[1]
    expect(imgAtt.name).toBe('pasted.png')
    expect(imgAtt.mime).toBe('image/png')
    expect(imgAtt.buffer?.byteLength).toBeGreaterThan(0)
    expect(decodeMarkdownAttachment('workbench-ref-card-012-image2.md')).not.toContain(tinyPngBase64)
  })

  it('appends durable URL to input (plus .md doc) for remote-only reference video', async () => {
    const { container } = render(<MentionInput />)
    const form = container.querySelector('form') as HTMLFormElement
    const dt = makeDataTransfer()
    serializeWorkbenchMaterialDrag(
      dt,
      makeMaterial({
        kind: 'video',
        slotLabel: '视频素材',
        index1: 1,
        totalCount: 1,
        name: 'ref-clip.mp4',
        src: 'https://assets.catimation.com/videos/ref-clip.mp4',
        localPath: undefined,
        uploadedUrl: 'https://assets.catimation.com/videos/ref-clip.mp4',
      }),
    )

    fireEvent.drop(form, { dataTransfer: dt })

    await waitFor(() => {
      expect(useAgentChatStore.getState().attachments).toHaveLength(1)
    })
    expect(useAgentChatStore.getState().attachments[0].name).toBe('workbench-ref-card-012-video1.md')
    expect(useAgentChatStore.getState().input).toContain('https://assets.catimation.com/videos/ref-clip.mp4')
  })
})
