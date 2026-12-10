// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import BatchRefDrop from '../BatchRefDrop'
import {
  buildChatMediaDragItem,
  serializeChatMediaDrag,
} from '../../../features/file-explorer/dragHelpers'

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

describe('BatchRefDrop accepts original images dragged from Codex chat', () => {
  const OriginalImage = globalThis.Image

  beforeEach(() => {
    class MockImage {
      naturalWidth = 1024
      naturalHeight = 1024
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as unknown as { Image: unknown }).Image = MockImage
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = undefined
  })

  afterEach(() => {
    cleanup()
    ;(globalThis as unknown as { Image: unknown }).Image = OriginalImage
  })

  it('adds original https URL directly when preferBase64=false', async () => {
    const onAdd = vi.fn()
    const originalUrl = 'https://assets.catimation.com/image-history/2026/12/09/orig.png'

    render(
      <BatchRefDrop
        images={[]}
        onAdd={onAdd}
        onRemove={() => {}}
        onClear={() => {}}
      />,
    )

    const dropzone = screen.getByRole('button', { name: /点击或拖拽上传参考图/ })
    const dt = makeDataTransfer()
    serializeChatMediaDrag(
      dt,
      buildChatMediaDragItem({
        uri: originalUrl,
        kind: 'image',
        name: 'orig.png',
        mime: 'image/png',
      }),
    )

    fireEvent.drop(dropzone, { dataTransfer: dt })

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1)
    })
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({
      base64: originalUrl,
      fileName: 'orig.png',
    })
  })

  it('strips COS imageMogr2 thumb query on plain text/uri-list drop', async () => {
    const onAdd = vi.fn()
    render(
      <BatchRefDrop
        images={[]}
        onAdd={onAdd}
        onRemove={() => {}}
        onClear={() => {}}
      />,
    )

    const dropzone = screen.getByRole('button', { name: /点击或拖拽上传参考图/ })
    const dt = makeDataTransfer()
    dt.setData(
      'text/uri-list',
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/09/pic.png?imageMogr2/thumbnail/512x512%3E/format/webp/quality/85/ignore-error/1',
    )

    fireEvent.drop(dropzone, { dataTransfer: dt })

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1)
    })
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({
      base64: 'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/09/pic.png',
    })
  })
})
