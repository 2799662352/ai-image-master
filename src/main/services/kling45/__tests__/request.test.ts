import { describe, expect, it } from 'vitest'
import type { SeedanceContentItem } from '../../seedance/types'
import { KLING_45_UPSTREAM_MODEL_ID } from '../model'
import {
  KLING45_DRAFT_FINAL_PATH,
  KLING45_IMAGE_PATH,
  KLING45_TEXT_PATH,
  Kling45RequestError,
  buildKling45CreateBody,
  buildKling45DraftFinalBody,
  normalizeKling45Poll,
} from '../request'

const text = (value = '一只橘猫'): SeedanceContentItem => ({ type: 'text', text: value })
const frame = (role: 'first_frame' | 'last_frame', url: string): SeedanceContentItem => ({
  type: 'image_url',
  role,
  image_url: { url },
})

function build(over: Partial<Parameters<typeof buildKling45CreateBody>[0]> = {}) {
  return buildKling45CreateBody({
    content: [text()],
    ratio: '16:9',
    resolution: '1080p',
    duration: 5,
    ...over,
  })
}

describe('buildKling45CreateBody', () => {
  it('文生：prompt + 画幅，走 text-to-video', () => {
    const built = build()
    expect(built.path).toBe(KLING45_TEXT_PATH)
    expect(built.body).toEqual({
      model: KLING_45_UPSTREAM_MODEL_ID,
      prompt: '一只橘猫',
      settings: { resolution: '1080p', aspect_ratio: '16:9', duration: 5 },
    })
  })

  it('图生：contents 里是 prompt / 首帧 / 尾帧，不传 aspect_ratio', () => {
    const built = build({
      content: [
        text('从这张图开始'),
        frame('first_frame', 'https://cdn.example/a.png'),
        frame('last_frame', 'data:image/png;base64,aaaa'),
      ],
      ratio: '9:16',
      resolution: '480p',
      duration: 45,
    })
    expect(built.path).toBe(KLING45_IMAGE_PATH)
    expect(built.body).toEqual({
      model: KLING_45_UPSTREAM_MODEL_ID,
      contents: [
        { type: 'prompt', text: '从这张图开始' },
        { type: 'first_frame', url: 'https://cdn.example/a.png' },
        { type: 'last_frame', url: 'data:image/png;base64,aaaa' },
      ],
      settings: { resolution: '480p', duration: 45 },
    })
    expect(built.body).not.toHaveProperty('settings.aspect_ratio')
    expect(JSON.stringify(built.body)).not.toContain('aspect_ratio')
  })

  const refer = (url: string): SeedanceContentItem => ({
    type: 'image_url',
    role: 'reference_image',
    image_url: { url },
  })

  it('图片参考：refer_image 带 image_N 编号和画幅，应用的引用写法翻成 @image_N', () => {
    const built = build({
      content: [
        text('@Image1 是主演，走进 @图片2 的场景，@Image3 不存在'),
        refer('https://cdn.example/actor.png'),
        refer('data:image/png;base64,aaaa'),
      ],
      ratio: '9:16',
    })
    expect(built.path).toBe(KLING45_IMAGE_PATH)
    expect(built.body).toEqual({
      model: KLING_45_UPSTREAM_MODEL_ID,
      contents: [
        { type: 'prompt', text: '@image_1 是主演，走进 @image_2 的场景，@Image3 不存在' },
        { type: 'refer_image', url: 'https://cdn.example/actor.png', id: 'image_1' },
        { type: 'refer_image', url: 'data:image/png;base64,aaaa', id: 'image_2' },
      ],
      settings: { resolution: '1080p', aspect_ratio: '9:16', duration: 5 },
    })
  })

  it('图片参考：超过 9 张、和首尾帧混用、人像库、adaptive 画幅都在本地拒绝', () => {
    const nine = Array.from({ length: 9 }, (_, i) => refer(`https://cdn.example/${i}.png`))
    expect(() => build({ content: [text(), ...nine] })).not.toThrow()
    expect(() => build({ content: [text(), ...nine, refer('https://cdn.example/x.png')] })).toThrow(/最多 9 张/)
    expect(() =>
      build({ content: [text(), frame('first_frame', 'https://a/a.png'), refer('https://a/b.png')] }),
    ).toThrow(/不能和首帧或尾帧/)
    expect(() => build({ content: [text(), refer('asset://abc')] })).toThrow(/人像库/)
    expect(() => build({ content: [text(), refer('https://a/a.png')], ratio: 'adaptive' })).toThrow(/画幅/)
  })

  it('720p、越界时长、音频、视频、人像库、空提示词都在本地拒绝', () => {
    expect(() => build({ resolution: '720p' })).toThrow(/480p 和 1080p/)
    expect(() => build({ duration: 2 })).toThrow(Kling45RequestError)
    expect(() => build({ duration: 46 })).toThrow(/45/)
    expect(() => build({ duration: 5.5 })).toThrow(/整数/)
    expect(() =>
      build({ content: [text(), { type: 'audio_url', audio_url: { url: 'https://a/a.mp3' } }] }),
    ).toThrow(/音频/)
    expect(() =>
      build({ content: [text(), { type: 'video_url', video_url: { url: 'https://a/a.mp4' } }] }),
    ).toThrow(/视频/)
    expect(() => build({ content: [text(), frame('first_frame', 'asset://abc')] })).toThrow(/人像库/)
    expect(() => build({ content: [text(), frame('last_frame', 'https://a/b.png')] })).toThrow(/尾帧必须配首帧/)
    expect(() => build({ content: [{ type: 'text', text: '  ' }], promptFallback: '' })).toThrow(/提示词/)
    expect(() => build({ ratio: 'adaptive' })).toThrow(/画幅/)
  })

  it('文生开放 4:3 与 3:4 画幅', () => {
    for (const ratio of ['4:3', '3:4'] as const) {
      const built = build({ ratio, resolution: '480p', duration: 3 })
      expect(built.path).toBe(KLING45_TEXT_PATH)
      expect(built.body).toEqual({
        model: KLING_45_UPSTREAM_MODEL_ID,
        prompt: '一只橘猫',
        settings: { resolution: '480p', aspect_ratio: ratio, duration: 3 },
      })
    }
  })
})

describe('buildKling45DraftFinalBody', () => {
  it('样片转正片：打 /kling-tokenhub/draft-to-video，只带 model / draft_id / 1080p', () => {
    const built = buildKling45DraftFinalBody({ draftTaskId: ' task_draft_1 ', resolution: '1080p' })
    expect(built.path).toBe(KLING45_DRAFT_FINAL_PATH)
    expect(built.body).toEqual({
      model: KLING_45_UPSTREAM_MODEL_ID,
      draft_id: 'task_draft_1',
      settings: { resolution: '1080p' },
    })
  })

  it('缺省分辨率为 1080p；空任务号或 4k/720p 在本地拒绝', () => {
    expect(buildKling45DraftFinalBody({ draftTaskId: 'task_d2' }).body.settings.resolution).toBe('1080p')
    expect(() => buildKling45DraftFinalBody({ draftTaskId: '   ' })).toThrow(/样片任务号/)
    expect(() => buildKling45DraftFinalBody({ draftTaskId: 'task_d2', resolution: '4k' })).toThrow(/1080p/)
    expect(() => buildKling45DraftFinalBody({ draftTaskId: 'task_d2', resolution: '720p' })).toThrow(/1080p/)
  })
})

describe('normalizeKling45Poll', () => {
  it('把 data.outputs[].url 收成 content.video_url', () => {
    expect(
      normalizeKling45Poll({
        data: { id: 'kt_1', status: 'succeeded', outputs: [{ url: 'https://cdn.example/out.mp4' }] },
      }),
    ).toEqual({
      id: 'kt_1',
      status: 'succeeded',
      content: { video_url: 'https://cdn.example/out.mp4' },
    })
  })

  it('排队、失败、取消各归到网关客户端认识的状态', () => {
    expect(normalizeKling45Poll({ data: { status: 'submitted' } })).toMatchObject({ status: 'queued' })
    expect(normalizeKling45Poll({ data: { status: 'processing' } })).toMatchObject({ status: 'running' })
    expect(normalizeKling45Poll({ data: { status: 'failed', error: { message: '上游拒绝' } } })).toEqual({
      status: 'failed',
      error: { message: '上游拒绝' },
    })
    expect(normalizeKling45Poll({ data: { status: 'cancelled' } })).toMatchObject({ status: 'cancelled' })
  })
})
