// 纯音频成功后要走和视频一样的落盘 + 上传，不能在拿到上游地址时直接标完成。

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetWorkbenchStoreForTest, useVideoWorkbenchStore } from '../store'
import { resetWorkbenchDbForTest } from '../WorkbenchDb'

const requestSeedAudio15 = vi.hoisted(() => vi.fn())

vi.mock('../seedAudio15Run', () => ({
  requestSeedAudio15: (...args: unknown[]) => requestSeedAudio15(...args),
  abortSeedAudio15: () => undefined,
}))

beforeEach(() => {
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  requestSeedAudio15.mockReset()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('Seed Audio 纯音频保存', () => {
  it('音频生成成功后下载并上传，卡片记下本地路径和桶地址', async () => {
    requestSeedAudio15.mockResolvedValue({
      success: true,
      audioUrl: 'https://upstream/clip.mp3',
    })
    const repersist = vi.fn(async () => ({
      ok: true,
      localPath: 'D:/save/a.mp3',
      remoteUrl: 'https://cos/a.mp3',
    }))
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      videoWorkbench: { repersist },
    }

    const [id] = useVideoWorkbenchStore.getState().addCards([{
      prompt: '雨声',
      model: 'seed-audio-1.5',
      mode: 'audio_text',
    }])
    const started = await useVideoWorkbenchStore.getState().startCards([id])
    expect(started.started).toEqual([id])

    await vi.waitFor(() => {
      const card = useVideoWorkbenchStore.getState().cards.find((c) => c.id === id)
      expect(card?.persistence).toBe('done')
    })

    expect(repersist).toHaveBeenCalledWith({
      model: 'seed-audio-1.5',
      audioUrl: 'https://upstream/clip.mp3',
    })
    const card = useVideoWorkbenchStore.getState().cards.find((c) => c.id === id)!
    expect(card.status).toBe('succeeded')
    expect(card.localPath).toBe('D:/save/a.mp3')
    expect(card.remoteUrl).toBe('https://cos/a.mp3')
    expect(card.resultAudioUrl).toBe('https://cos/a.mp3')
    expect(card.videoUrl).toBeUndefined()
  })

  it('只有 base64 时把内容交给保存，不假装已经存完', async () => {
    requestSeedAudio15.mockResolvedValue({
      success: true,
      audioBase64: 'aGVsbG8=',
    })
    const repersist = vi.fn(async () => ({ ok: false, error: '上传失败' }))
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      videoWorkbench: { repersist },
    }

    const [id] = useVideoWorkbenchStore.getState().addCards([{
      prompt: '雨声',
      model: 'seed-audio-1.5',
      mode: 'audio_text',
    }])
    await useVideoWorkbenchStore.getState().startCards([id])
    await vi.waitFor(() => {
      expect(useVideoWorkbenchStore.getState().cards.find((c) => c.id === id)?.persistence).toBe('failed')
    })
    expect(repersist).toHaveBeenCalledWith({
      model: 'seed-audio-1.5',
      audioBase64: 'aGVsbG8=',
    })
    const card = useVideoWorkbenchStore.getState().cards.find((c) => c.id === id)!
    expect(card.resultAudioUrl).toBe('data:audio/mpeg;base64,aGVsbG8=')
    expect(card.localPath).toBeUndefined()
  })
})
