import { beforeEach, describe, expect, it } from 'vitest'
import { seedAudio15FollowUpCard } from '../../../../../shared/seedAudio15'
import { buildCard, canStart, resetWorkbenchStoreForTest, useVideoWorkbenchStore } from '../store'
import { resetWorkbenchDbForTest } from '../WorkbenchDb'

beforeEach(() => {
  resetWorkbenchDbForTest()
  resetWorkbenchStoreForTest()
})

describe('Seed Audio 1.5 工作台', () => {
  it('默认模式是视频参考，翻配允许空提示词', () => {
    const card = buildCard({ model: 'seed-audio-1.5', prompt: '雨声' }, 0)
    expect(card.mode).toBe('audio_video')
    expect(canStart(card).ok).toBe(false)

    const dub = buildCard({
      model: 'seed-audio-1.5',
      mode: 'audio_dub',
      prompt: '',
      referenceVideos: [{ name: '参考视频', src: 'https://cdn.example/clip.mp4' }],
    }, 0)
    expect(canStart(dub)).toEqual({ ok: true })
  })

  it('配音按钮在原卡片下面新建视频参考卡', () => {
    const [source] = useVideoWorkbenchStore.getState().addCards([{ prompt: '原片', model: '2.0' }])
    const [created] = useVideoWorkbenchStore.getState().addCards(
      [seedAudio15FollowUpCard('score', { src: 'https://cdn.example/clip.mp4', name: '参考视频' })],
      { afterCardId: source },
    )
    const cards = useVideoWorkbenchStore.getState().cards
    expect(cards.map((card) => card.id)).toEqual([source, created])
    expect(cards[1]).toMatchObject({
      model: 'seed-audio-1.5',
      mode: 'audio_video',
      prompt: '',
    })
    expect(cards[1].referenceVideos[0]?.src).toBe('https://cdn.example/clip.mp4')
  })
})
