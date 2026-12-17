import { describe, expect, it } from 'vitest'
import {
  buildSeedAudio15SpeechBody,
  seedAudio15FollowUpCard,
} from '../seedAudio15'

const video = { src: 'https://cdn.example/clip.mp4', name: '参考视频' }
const audio = { src: 'https://cdn.example/voice.mp3', name: '参考音频' }

describe('buildSeedAudio15SpeechBody', () => {
  it('视频参考出带声成片，不要求额外音频', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_video',
      prompt: '脚步声更近',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.metadata.include).toEqual(['video_url'])
    expect(built.body.input).toBe('脚步声更近')
    expect(built.body.metadata.content.map((item) => item.role ?? item.type)).toEqual(['reference_video', 'text'])
    expect(built.body).not.toHaveProperty('speed')
  })

  it('视频参考不收额外音频，并指到音视频参考', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_video',
      prompt: '配乐',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [audio],
    })
    expect(built).toEqual({ ok: false, error: '视频参考不收额外音频。要配参考音频请改成音视频参考' })
  })

  it('音视频参考必须有参考音频，并出成片', () => {
    const missing = buildSeedAudio15SpeechBody({
      mode: 'audio_av',
      prompt: '配乐',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [],
    })
    expect(missing.ok).toBe(false)
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_av',
      prompt: '配乐',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [audio],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.metadata.include).toEqual(['video_url'])
    expect(built.body.metadata.content.filter((item) => item.role === 'reference_audio')).toHaveLength(1)
    expect(built.body.input).toBe('配乐\n@Audio1')
    expect(built.body.metadata.content.find((item) => item.type === 'text')?.text).toBe('配乐\n@Audio1')
  })

  it('提示词已经点名参考音频时不重复补', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_av',
      prompt: '用 @音频1 换成这个音色',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [audio, { src: 'https://cdn.example/b.mp3', name: '第二段' }],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.input).toBe('用 @音频1 换成这个音色\n@Audio2')
  })

  it('中文括号引用发出去时换成 @Audio1，不再补一条', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_av',
      prompt: '用【@音频1】配【@视频1】',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [audio],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.input).toBe('用 @Audio1 配 @Video1')
  })

  it('视频翻配不发提示词和语速，默认中文', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_dub',
      prompt: '这段不该发出去',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.input).toBe('')
    expect(built.body.metadata.include).toEqual(['video_url'])
    expect(built.body.metadata.dubbing_config).toEqual({ target_language: 'zh' })
    expect(built.body.metadata.content).toEqual([
      { type: 'video_url', role: 'dubbing_video', video_url: { url: video.src } },
    ])
    expect(JSON.stringify(built.body)).not.toContain('speech_rate')
    expect(JSON.stringify(built.body)).not.toContain('speed')
  })

  it('人声更清晰才带 dialogue_enhancement', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_dub',
      prompt: '',
      referenceImages: [],
      referenceVideos: [video],
      referenceAudios: [],
      seedAudioLanguage: 'ja',
      seedAudioClarity: true,
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.metadata.dubbing_config).toEqual({
      target_language: 'ja',
      dialogue_enhancement: 'medium',
    })
  })

  it('文生音频不出成片', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_text',
      prompt: '雨声',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.body.metadata.include).toBeUndefined()
  })

  it('没有公网地址时拒绝', () => {
    const built = buildSeedAudio15SpeechBody({
      mode: 'audio_video',
      prompt: '配乐',
      referenceImages: [],
      referenceVideos: [{ src: 'C:\\clips\\a.mp4' }],
      referenceAudios: [],
    })
    expect(built.ok).toBe(false)
    if (built.ok) return
    expect(built.error).toContain('公网地址')
  })
})

describe('seedAudio15FollowUpCard', () => {
  it('配音默认视频参考，翻配默认中文且不写提示词', () => {
    expect(seedAudio15FollowUpCard('score', video)).toMatchObject({
      model: 'seed-audio-1.5',
      mode: 'audio_video',
      prompt: '',
      referenceVideos: [{ name: '参考视频', src: video.src }],
    })
    expect(seedAudio15FollowUpCard('dub', video)).toMatchObject({
      mode: 'audio_dub',
      prompt: '',
      seedAudioLanguage: 'zh',
      seedAudioClarity: false,
    })
  })
})
