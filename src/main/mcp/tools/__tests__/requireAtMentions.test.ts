import { describe, expect, it } from 'vitest'
import { missingRequiredAtMentions } from '../requireAtMentions'

describe('missingRequiredAtMentions', () => {
  it('要求每一条已附素材都写成 @ImageN / @VideoN / @AudioN', () => {
    expect(missingRequiredAtMentions({
      prompt: '猫在跑',
      referenceImages: ['a.png', 'b.png'],
      referenceVideos: ['c.mp4'],
    })).toBe(
      '带了参考素材就必须在提示词里写 @Image1、@Image2、@Video1，前后各留一个空格。不写 @、写 @图片1 / @视频1 / @音频1，或裸写 图片1，都不算引用。',
    )
  })

  it('前后紧挨文字也认 @Image1，@Image10 不算 @Image1', () => {
    expect(missingRequiredAtMentions({
      prompt: '看@Image1和@Video1',
      referenceImages: ['a.png'],
      referenceVideos: ['c.mp4'],
    })).toBeNull()
    expect(missingRequiredAtMentions({
      prompt: '看 @Image10',
      referenceImages: ['a.png'],
    })).toContain('@Image1')
  })

  it('旧 chip 【@图片1】 算已引用，裸 @图片1 不算', () => {
    expect(missingRequiredAtMentions({
      prompt: '看【@图片1】',
      referenceImages: ['a.png'],
    })).toBeNull()
    expect(missingRequiredAtMentions({
      prompt: '看 @图片1',
      referenceImages: ['a.png'],
    })).toContain('@Image1')
  })

  it('没写提示词、没带素材、视频翻配，都不拦', () => {
    expect(missingRequiredAtMentions({ prompt: '只要文字' })).toBeNull()
    expect(missingRequiredAtMentions({ prompt: '   ', referenceImages: ['a.png'] })).toBeNull()
    expect(missingRequiredAtMentions({
      mode: 'audio_dub',
      prompt: '这段不该发出去',
      referenceVideos: ['c.mp4'],
    })).toBeNull()
    expect(missingRequiredAtMentions({ referenceImages: ['a.png'] })).toBeNull()
    expect(missingRequiredAtMentions({
      model: 'depth',
      prompt: '深度捕捉',
      referenceVideos: ['c.mp4'],
    })).toBeNull()
  })
})
