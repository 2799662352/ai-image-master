// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkbenchCard } from '../WorkbenchCard'
import { useVideoWorkbenchStore } from '../../../features/video-workbench/store'
import {
  buildChatMediaDragItem,
  parseWorkbenchMaterialDrop,
  serializeChatMediaDrag,
} from '../../../features/file-explorer/dragHelpers'
import type { VideoWorkbenchCard } from '../../../../../types/videoWorkbench'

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

function makeCard(patch: Partial<VideoWorkbenchCard> = {}): VideoWorkbenchCard {
  return {
    id: 'card-1',
    boardId: 'board-1',
    order: 0,
    status: 'succeeded',
    createdAt: 1,
    updatedAt: 2,
    prompt: '雨夜走廊',
    model: '2.5',
    resolution: '1080p',
    ratio: '16:9',
    duration: 5,
    generateAudio: true,
    mode: 'multimodal_ref',
    webSearch: false,
    referenceImages: [],
    referenceVideos: [],
    referenceAudios: [],
    localPath: 'D:\\videos\\seedance-2_5-7xs96.mp4',
    remoteUrl: 'https://assets.catimation.com/videos/clip.mp4',
    persistence: 'done',
    ...patch,
  }
}

describe('WorkbenchCard chat media drop & indexed video download naming', () => {
  beforeEach(() => {
    const card = makeCard()
    useVideoWorkbenchStore.setState({
      projects: [{ id: 'proj-1', name: '雨夜走廊', order: 0, createdAt: 1, updatedAt: 1 }],
      boards: [{ id: 'board-1', projectId: 'proj-1', name: '分段 1', order: 0, createdAt: 1 }],
      activeProjectId: 'proj-1',
      activeBoardId: 'board-1',
      cards: [card],
      selectedCardIds: [],
    } as never)
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      shell: {
        saveAs: vi.fn(async () => ({ success: true, path: 'D:\\export\\saved.mp4' })),
      },
    }
  })

  afterEach(() => {
    cleanup()
  })

  it('drops Codex chat image using original URL rather than thumbnail', () => {
    const originalUrl = 'https://assets.catimation.com/image-history/2026/12/09/scene.png'
    const card = useVideoWorkbenchStore.getState().cards[0]
    render(<WorkbenchCard card={card} index={0} onDragStateChange={() => {}} />)

    const cardEl = screen.getByTestId('vw-card-card-1')
    const dt = makeDataTransfer()
    serializeChatMediaDrag(
      dt,
      buildChatMediaDragItem({
        uri: originalUrl,
        fallbackUris: ['file:///D:/work/scene.png'],
        kind: 'image',
        name: 'scene.png',
        mime: 'image/png',
      }),
    )

    fireEvent.drop(cardEl, { dataTransfer: dt })

    const updated = useVideoWorkbenchStore.getState().cards[0]
    expect(updated.referenceImages).toHaveLength(1)
    expect(updated.referenceImages[0]).toMatchObject({
      name: 'scene.png',
      src: originalUrl,
    })
  })

  it('prefers chatMedia original over synthetic Chromium thumbnail File in dataTransfer.files', () => {
    const originalUrl = 'https://assets.catimation.com/image-history/2026/12/10/full-res.png'
    const card = useVideoWorkbenchStore.getState().cards[0]
    render(<WorkbenchCard card={card} index={0} onDragStateChange={() => {}} />)

    const cardEl = screen.getByTestId('vw-card-card-1')
    const dt = makeDataTransfer()
    // 模拟真实 Chromium 拖 <img> 时在 dataTransfer.files 里顺手塞入的 512px 缩略图合成 File
    const syntheticThumbFile = new File([new Uint8Array([1, 2, 3])], 'full-res.thumb512.webp', {
      type: 'image/webp',
    })
    Object.defineProperty(dt, 'files', { value: [syntheticThumbFile] })
    serializeChatMediaDrag(
      dt,
      buildChatMediaDragItem({
        uri: originalUrl,
        fallbackUris: ['file:///D:/work/full-res.png'],
        kind: 'image',
        name: 'full-res.png',
        mime: 'image/png',
      }),
    )

    fireEvent.drop(cardEl, { dataTransfer: dt })

    const updated = useVideoWorkbenchStore.getState().cards[0]
    expect(updated.referenceImages).toHaveLength(1)
    expect(updated.referenceImages[0]).toMatchObject({
      name: 'full-res.png',
      src: originalUrl,
    })
  })

  it('drags an individual reference image out of MaterialStack with origin metadata and copyMove effectAllowed', () => {
    const card = makeCard({
      referenceImages: [
        {
          name: 'role-a.png',
          src: 'D:\\refs\\role-a.png',
          uploadedUrl: 'https://assets.catimation.com/image-history/2026/12/10/role-a.png',
        },
        {
          name: 'role-b.png',
          src: 'D:\\refs\\role-b.png',
        },
      ],
    })
    useVideoWorkbenchStore.setState({ cards: [card] } as never)

    render(<WorkbenchCard card={card} index={2} onDragStateChange={() => {}} />)

    const refTile = screen.getByTestId('vw-stack-item-image-0')
    expect(refTile.getAttribute('draggable')).toBe('true')

    const dt = makeDataTransfer()
    fireEvent.dragStart(refTile, { dataTransfer: dt })

    expect(dt.effectAllowed).toBe('copyMove')
    const payload = parseWorkbenchMaterialDrop(dt)
    expect(payload).toMatchObject({
      cardId: 'card-1',
      cardNumber: 3,
      projectId: 'proj-1',
      projectName: '雨夜走廊',
      boardId: 'board-1',
      boardName: '分段 1',
      kind: 'image',
      slotLabel: '参考图',
      index1: 1,
      totalCount: 2,
      name: 'role-a.png',
      localPath: 'D:\\refs\\role-a.png',
      uploadedUrl: 'https://assets.catimation.com/image-history/2026/12/10/role-a.png',
      cardPromptHead: '雨夜走廊',
    })
  })

  it('still allows dragging reference image out to Codex (effectAllowed=copy) while card is running', () => {
    const card = makeCard({
      status: 'running',
      referenceImages: [{ name: 'busy-ref.png', src: 'D:\\refs\\busy-ref.png' }],
    })
    useVideoWorkbenchStore.setState({ cards: [card] } as never)

    render(<WorkbenchCard card={card} index={0} onDragStateChange={() => {}} />)

    const refTile = screen.getByTestId('vw-stack-item-image-0')
    expect(refTile.getAttribute('draggable')).toBe('true')

    const dt = makeDataTransfer()
    fireEvent.dragStart(refTile, { dataTransfer: dt })

    expect(dt.effectAllowed).toBe('copy')
    // 运行中不允许卡内换位，所以不写换位 MIME
    expect(dt.getData('application/x-vw-material-image')).toBe('')
    expect(parseWorkbenchMaterialDrop(dt)).toMatchObject({
      cardId: 'card-1',
      name: 'busy-ref.png',
      localPath: 'D:\\refs\\busy-ref.png',
    })
  })

  it('embeds full hierarchy index name into local <video> stream URL and download button saveAs', async () => {
    const versionSpec = {
      prompt: '雨夜走廊',
      model: '2.5' as const,
      resolution: '1080p' as const,
      ratio: '16:9' as const,
      duration: 5,
      generateAudio: true,
      mode: 'multimodal_ref' as const,
      webSearch: false,
      referenceBrief: { images: [], videos: [], audios: [] },
    }
    const card = makeCard({
      versions: [
        {
          id: 'v1',
          seq: 1,
          createdAt: 10,
          spec: { ...versionSpec, draft: true },
          localPath: 'D:\\videos\\seedance-v1.mp4',
        },
        {
          id: 'v2',
          seq: 2,
          createdAt: 20,
          spec: versionSpec,
          localPath: 'D:\\videos\\seedance-v2.mp4',
        },
      ],
      localPath: 'D:\\videos\\seedance-v2.mp4',
    })
    useVideoWorkbenchStore.setState({ cards: [card] } as never)

    const { container } = render(<WorkbenchCard card={card} index={1} onDragStateChange={() => {}} />)

    const video = container.querySelector('video') as HTMLVideoElement
    expect(video).toBeTruthy()
    const expectedName = '雨夜走廊_分段 1_#02_v2.mp4'
    expect(video.getAttribute('src')).toBe(
      `local-file://media/${encodeURIComponent(expectedName)}?p=${encodeURIComponent('D:\\videos\\seedance-v2.mp4')}`,
    )

    const saveAs = (
      window as unknown as { electronAPI: { shell: { saveAs: ReturnType<typeof vi.fn> } } }
    ).electronAPI.shell.saveAs

    const dlBtn = screen.getByTestId('vw-download-video')
    fireEvent.click(dlBtn)

    await waitFor(() => {
      expect(saveAs).toHaveBeenCalledWith('D:\\videos\\seedance-v2.mp4', expectedName)
    })
  })

  it('download button falls back to remoteUrl when localPath is absent', async () => {
    const card = makeCard({
      localPath: undefined,
      persistence: 'failed',
      remoteUrl: 'https://assets.catimation.com/videos/final.mp4',
      draftRun: true,
    })
    useVideoWorkbenchStore.setState({ cards: [card] } as never)

    render(<WorkbenchCard card={card} index={0} onDragStateChange={() => {}} />)
    const saveAs = (
      window as unknown as { electronAPI: { shell: { saveAs: ReturnType<typeof vi.fn> } } }
    ).electronAPI.shell.saveAs

    fireEvent.click(screen.getByTestId('vw-download-video'))
    await waitFor(() => {
      expect(saveAs).toHaveBeenCalledWith(
        'https://assets.catimation.com/videos/final.mp4',
        '雨夜走廊_分段 1_#01_样片.mp4',
      )
    })
  })
})
