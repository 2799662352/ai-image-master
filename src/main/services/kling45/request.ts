/**
 * 可灵 4.5 Preview 的请求组包。
 *
 * 网关契约（new-api 插件 kling-tokenhub ≥ 1.2.0，与网页端同一份）：
 *   POST /kling-tokenhub/text-to-video
 *     { model, prompt, settings: { resolution, aspect_ratio, duration } }
 *   POST /kling-tokenhub/image-to-video
 *     首帧 / 首尾帧：{ model, contents: [prompt, first_frame, last_frame?], settings: { resolution, duration } }
 *     图片参考：{ model, contents: [prompt, refer_image × 1–9], settings: { resolution, aspect_ratio, duration } }
 *   POST /kling-tokenhub/draft-to-video
 *     { model, draft_id, settings: { resolution: "1080p" } }
 *   GET  /kling-tokenhub/tasks/:task_id
 *
 * 首帧 / 首尾帧不传 aspect_ratio，画幅跟着输入图；图片参考和文生一样要画幅，且不能和首尾帧混用。
 * 没有 720p / 2K / 4K，没有参考视频、全能参考、分镜、联网搜索、音频开关。
 * 480p 样片 14 天内可一键转 1080p 正片。
 */

import type { SeedanceContentItem } from '../seedance/types'
import { KLING_45_UPSTREAM_MODEL_ID } from './model'

export const KLING45_TEXT_PATH = '/kling-tokenhub/text-to-video'
export const KLING45_IMAGE_PATH = '/kling-tokenhub/image-to-video'
export const KLING45_DRAFT_FINAL_PATH = '/kling-tokenhub/draft-to-video'
export const KLING45_QUERY_PATH = '/kling-tokenhub/tasks'

const RATIOS = ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'] as const
const MIN_DURATION = 3
const MAX_DURATION = 45
const MAX_REFER_IMAGES = 9

export class Kling45RequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Kling45RequestError'
  }
}

export interface Kling45TextBody {
  model: typeof KLING_45_UPSTREAM_MODEL_ID
  prompt: string
  settings: {
    resolution: '480p' | '1080p'
    aspect_ratio: (typeof RATIOS)[number]
    duration: number
  }
}

export interface Kling45ImageBody {
  model: typeof KLING_45_UPSTREAM_MODEL_ID
  contents: Array<
    | { type: 'prompt'; text: string }
    | { type: 'first_frame'; url: string }
    | { type: 'last_frame'; url: string }
  >
  settings: {
    resolution: '480p' | '1080p'
    duration: number
  }
}

export interface Kling45ReferBody {
  model: typeof KLING_45_UPSTREAM_MODEL_ID
  contents: Array<
    | { type: 'prompt'; text: string }
    | { type: 'refer_image'; url: string; id: string }
  >
  settings: {
    resolution: '480p' | '1080p'
    aspect_ratio: (typeof RATIOS)[number]
    duration: number
  }
}

export interface Kling45DraftFinalBody {
  model: typeof KLING_45_UPSTREAM_MODEL_ID
  draft_id: string
  settings: {
    resolution: '1080p'
  }
}

export type Kling45CreateBody =
  | Kling45TextBody
  | Kling45ImageBody
  | Kling45ReferBody
  | Kling45DraftFinalBody

export interface Kling45Submission {
  path: typeof KLING45_TEXT_PATH | typeof KLING45_IMAGE_PATH | typeof KLING45_DRAFT_FINAL_PATH
  body: Kling45CreateBody
}

export interface Kling45DraftFinalSubmission {
  path: typeof KLING45_DRAFT_FINAL_PATH
  body: Kling45DraftFinalBody
}

export function buildKling45DraftFinalBody(input: {
  draftTaskId: string
  resolution?: string
}): Kling45DraftFinalSubmission {
  const draftId = input.draftTaskId.trim()
  if (!draftId) throw new Kling45RequestError('样片任务号不能为空')
  const resolution = (input.resolution ?? '1080p').trim().toLowerCase()
  if (resolution !== '1080p') {
    throw new Kling45RequestError('可灵 4.5 样片转成片只支持 1080p')
  }
  return {
    path: KLING45_DRAFT_FINAL_PATH,
    body: {
      model: KLING_45_UPSTREAM_MODEL_ID,
      draft_id: draftId,
      settings: { resolution: '1080p' },
    },
  }
}

export interface Kling45RequestInput {
  content: SeedanceContentItem[]
  ratio: string
  resolution: string
  duration: number
  promptFallback?: string
}

function textOf(content: SeedanceContentItem[], fallback: string | undefined): string {
  for (const item of content) {
    if (item.type === 'text' && item.text.trim()) return item.text.trim()
  }
  return (fallback ?? '').trim()
}

function imageUrl(item: SeedanceContentItem): string {
  return item.type === 'image_url' ? item.image_url.url.trim() : ''
}

function requirePublicImage(url: string, label: string): string {
  if (!url) throw new Kling45RequestError(`${label}不能为空`)
  if (url.startsWith('asset://')) {
    throw new Kling45RequestError(`可灵 4.5 不支持人像库素材（${label}），请改用本地文件或图片链接`)
  }
  if (/^https?:\/\//i.test(url) || /^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return url
  throw new Kling45RequestError(`${label}必须是可公开访问的 http(s) 图片或 data:image`)
}

/**
 * 把应用里的图片引用（`@Image1`、旧写法 `@图片1`）翻成上游的 `@image_1`。
 * 网关按大小写精确匹配 `@image_N`，不翻的话引用对不上图，它只会在句尾再补一遍。
 * 超出张数的编号原样保留。
 */
function citeReferImages(prompt: string, count: number): string {
  return prompt.replace(/@(?:image|图片)(\d+)/gi, (match, raw: string) => {
    const index = Number(raw)
    return index >= 1 && index <= count ? `@image_${index}` : match
  })
}

function textRatio(value: string, label: string): (typeof RATIOS)[number] {
  const ratio = value.trim() || '16:9'
  if (!(RATIOS as readonly string[]).includes(ratio)) {
    throw new Kling45RequestError(`可灵 4.5 ${label}画幅只支持 16:9、9:16、1:1、21:9、4:3、3:4`)
  }
  return ratio as (typeof RATIOS)[number]
}

export function buildKling45CreateBody(input: Kling45RequestInput): Kling45Submission {
  const resolution = input.resolution.trim().toLowerCase()
  if (resolution !== '480p' && resolution !== '1080p') {
    throw new Kling45RequestError('可灵 4.5 分辨率只支持 480p 和 1080p')
  }
  if (!Number.isInteger(input.duration) || input.duration < MIN_DURATION || input.duration > MAX_DURATION) {
    throw new Kling45RequestError(`可灵 4.5 时长须为 ${MIN_DURATION} 到 ${MAX_DURATION} 秒的整数，收到 ${input.duration}`)
  }
  const prompt = textOf(input.content, input.promptFallback)
  if (!prompt) throw new Kling45RequestError('请填写提示词')

  let first = ''
  let last = ''
  const refer: string[] = []
  for (const item of input.content) {
    if (item.type === 'text') continue
    if (item.type === 'audio_url') throw new Kling45RequestError('可灵 4.5 不支持参考音频')
    if (item.type === 'video_url') throw new Kling45RequestError('可灵 4.5 不支持参考视频')
    if (item.type !== 'image_url') throw new Kling45RequestError('可灵 4.5 只接受图片素材')
    const role = item.role
    if (role !== 'first_frame' && role !== 'last_frame') {
      refer.push(requirePublicImage(imageUrl(item), `参考图 ${refer.length + 1}`))
      continue
    }
    const url = requirePublicImage(imageUrl(item), role === 'last_frame' ? '尾帧' : '首帧')
    if (role === 'first_frame') {
      if (first) throw new Kling45RequestError('可灵 4.5 只接受一张首帧')
      first = url
    } else {
      if (last) throw new Kling45RequestError('可灵 4.5 只接受一张尾帧')
      last = url
    }
  }
  if (refer.length > 0) {
    if (first || last) throw new Kling45RequestError('可灵 4.5 的图片参考不能和首帧或尾帧一起用')
    if (refer.length > MAX_REFER_IMAGES) {
      throw new Kling45RequestError(`可灵 4.5 图片参考最多 ${MAX_REFER_IMAGES} 张，收到 ${refer.length}`)
    }
    return {
      path: KLING45_IMAGE_PATH,
      body: {
        model: KLING_45_UPSTREAM_MODEL_ID,
        contents: [
          { type: 'prompt', text: citeReferImages(prompt, refer.length) },
          ...refer.map((url, i) => ({ type: 'refer_image' as const, url, id: `image_${i + 1}` })),
        ],
        settings: { resolution, aspect_ratio: textRatio(input.ratio, '图片参考'), duration: input.duration },
      },
    }
  }
  if (last && !first) throw new Kling45RequestError('可灵 4.5 的尾帧必须配首帧一起使用')

  if (!first) {
    return {
      path: KLING45_TEXT_PATH,
      body: {
        model: KLING_45_UPSTREAM_MODEL_ID,
        prompt,
        settings: {
          resolution,
          aspect_ratio: textRatio(input.ratio, '文生视频'),
          duration: input.duration,
        },
      },
    }
  }

  const contents: Kling45ImageBody['contents'] = [
    { type: 'prompt', text: prompt },
    { type: 'first_frame', url: first },
  ]
  if (last) contents.push({ type: 'last_frame', url: last })
  return {
    path: KLING45_IMAGE_PATH,
    body: {
      model: KLING_45_UPSTREAM_MODEL_ID,
      contents,
      settings: { resolution, duration: input.duration },
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 把 TokenHub 轮询包成网关视频客户端已经认识的形状。
 * 成片在 `data.outputs[].url`，现有解析器不读这个数组。
 */
export function normalizeKling45Poll(raw: unknown): unknown {
  const root = asRecord(raw)
  const inner = asRecord(root.data)
  const record = asString(inner.status) || Array.isArray(inner.outputs) ? inner : root
  const statusRaw = asString(record.status).toLowerCase()
  const status =
    statusRaw === 'submitted' || statusRaw === 'queued' || statusRaw === 'pending' || statusRaw === 'waiting'
      ? 'queued'
      : statusRaw === 'failed' || statusRaw === 'failure' || statusRaw === 'expired' || statusRaw === 'error'
        ? 'failed'
        : statusRaw === 'succeeded' || statusRaw === 'succeed' || statusRaw === 'success' || statusRaw === 'completed' || statusRaw === 'complete'
          ? 'succeeded'
          : statusRaw === 'cancelled' || statusRaw === 'canceled'
            ? 'cancelled'
            : 'running'
  const outputs = Array.isArray(record.outputs) ? record.outputs : []
  const videoUrl = outputs
    .map((item) => asString(asRecord(item).url))
    .find((url) => /^https?:\/\//i.test(url)) ?? ''
  const message = asString(asRecord(record.error).message) || (status === 'failed' ? '生成失败' : '')
  const id = asString(record.id) || asString(record.task_id) || asString(root.id) || asString(root.task_id)
  return {
    ...(id ? { id } : {}),
    status,
    ...(videoUrl ? { content: { video_url: videoUrl } } : {}),
    ...(message ? { error: { message } } : {}),
  }
}
