/**
 * Seed Audio 1.5（`seed-audio-1.5` → 上游 `doubao-seed-audio-1-5-261128`）。
 *
 * 工作台不走视频任务。生成是同步的 `POST /v1/audio/speech`，请求体由这里组好，
 * 网关把 `metadata.content` / `include` / `dubbing_config` 原样交给方舟。
 *
 * 视频参考、音视频参考、视频翻配要成品视频时带 `include: ["video_url"]`。
 * 文生、音频参考、图片参考、分轨只出音频。不要在这里发 `speed`：语速只改音轨，
 * 会和画面错位。
 */

import type { VideoWorkbenchMode } from '../types/videoModes'

export const SEED_AUDIO_15_ALIAS = 'seed-audio-1.5' as const
export const SEED_AUDIO_15_UPSTREAM_MODEL_ID = 'doubao-seed-audio-1-5-261128'
export const SEED_AUDIO_15_PROMPT_MAX = 10_000

export const SEED_AUDIO_15_VIDEO_MODES = ['audio_video', 'audio_av', 'audio_dub'] as const

export function isSeedAudio15Alias(model: string | undefined | null): boolean {
  return model === SEED_AUDIO_15_ALIAS
}

export function seedAudio15ReturnsVideo(mode: VideoWorkbenchMode): boolean {
  return (SEED_AUDIO_15_VIDEO_MODES as readonly string[]).includes(mode)
}

export const SEED_AUDIO_15_LANGUAGES: readonly { code: string; label: string }[] = [
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'de', label: '德语' },
  { code: 'fr', label: '法语' },
  { code: 'pt-BR', label: '巴西葡萄牙语' },
  { code: 'th', label: '泰语' },
  { code: 'id', label: '印尼语' },
  { code: 'vi', label: '越南语' },
  { code: 'ms', label: '马来语' },
  { code: 'fil', label: '菲律宾语' },
  { code: 'it', label: '意大利语' },
  { code: 'ru', label: '俄语' },
  { code: 'nl', label: '荷兰语' },
  { code: 'pl', label: '波兰语' },
  { code: 'tr', label: '土耳其语' },
  { code: 'sv', label: '瑞典语' },
  { code: 'es-ES', label: '西班牙语（西班牙）' },
  { code: 'es-MX', label: '西班牙语（墨西哥）' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'pt-PT', label: '葡萄牙语（葡萄牙）' },
  { code: 'fi', label: '芬兰语' },
  { code: 'da', label: '丹麦语' },
  { code: 'no', label: '挪威语' },
  { code: 'cs', label: '捷克语' },
  { code: 'hu', label: '匈牙利语' },
  { code: 'el', label: '希腊语' },
  { code: 'ro', label: '罗马尼亚语' },
  { code: 'hi', label: '印地语' },
]

const LANGUAGE_CODES = new Set(SEED_AUDIO_15_LANGUAGES.map((item) => item.code))

export function seedAudio15LanguageLabel(code: string | undefined): string {
  const hit = SEED_AUDIO_15_LANGUAGES.find((item) => item.code === (code || 'zh'))
  return hit?.label ?? '中文'
}

export function normalizeSeedAudio15Language(code: string | undefined): string {
  return code && LANGUAGE_CODES.has(code) ? code : 'zh'
}

export interface SeedAudio15MaterialRef {
  src: string
  uploadedUrl?: string
  name?: string
}

export interface SeedAudio15ContentItem {
  type: 'text' | 'audio_url' | 'image_url' | 'video_url'
  text?: string
  role?: 'reference_audio' | 'reference_image' | 'reference_video' | 'dubbing_video' | 'separate_audio'
  audio_url?: { url: string }
  image_url?: { url: string }
  video_url?: { url: string }
}

export interface SeedAudio15SpeechBody {
  model: typeof SEED_AUDIO_15_ALIAS
  input: string
  response_format: 'mp3'
  metadata: {
    content: SeedAudio15ContentItem[]
    include?: ['video_url']
    dubbing_config?: {
      target_language: string
      dialogue_enhancement?: 'medium'
    }
  }
}

export interface SeedAudio15BuildInput {
  mode: VideoWorkbenchMode
  prompt: string
  referenceImages: readonly SeedAudio15MaterialRef[]
  referenceVideos: readonly SeedAudio15MaterialRef[]
  referenceAudios: readonly SeedAudio15MaterialRef[]
  seedAudioLanguage?: string
  seedAudioClarity?: boolean
}

export type SeedAudio15BuildResult =
  | { ok: true; body: SeedAudio15SpeechBody }
  | { ok: false; error: string }

/** 公网 http(s)。本地路径、asset://、data: 都不能交给方舟去拉。 */
export function seedAudio15PublicUrl(material: SeedAudio15MaterialRef | undefined): string | null {
  if (!material) return null
  for (const candidate of [material.uploadedUrl, material.src]) {
    const url = candidate?.trim() ?? ''
    if (/^https?:\/\//i.test(url)) return url
  }
  return null
}

function publicList(
  list: readonly SeedAudio15MaterialRef[],
  label: string,
): { ok: true; urls: string[] } | { ok: false; error: string } {
  const urls: string[] = []
  for (const item of list) {
    const url = seedAudio15PublicUrl(item)
    if (!url) {
      return { ok: false, error: `${label}还没有公网地址。等上传完成，或先在原卡片上点重新保存。` }
    }
    urls.push(url)
  }
  return { ok: true, urls }
}

function textItem(prompt: string): SeedAudio15ContentItem {
  return { type: 'text', text: prompt }
}

/**
 * 音视频参考 / 音频参考会把参考音频传上去。方舟要求提示词点名用哪一段，
 * 否则直接 400：`Reference audio was uploaded, but the prompt does not refer to it`，
 * 示例是 `reference audio 1` 或 `@Audio1`。用户只写「换一个音色」时在这里补上，
 * 不改卡片上看到的原文。已经写了 `@AudioN`、`@音频N` 或 `reference audio N` 的不重复补。
 */
export function seedAudio15PromptWithAudioRefs(prompt: string, audioCount: number): string {
  const cited = new Set<number>()
  const patterns = [/@\s*audio\s*(\d+)/gi, /@\s*音频\s*(\d+)/g, /reference\s+audio\s+(\d+)/gi]
  for (const pattern of patterns) {
    for (const match of prompt.matchAll(pattern)) {
      const index = Number(match[1])
      if (index >= 1) cited.add(index)
    }
  }
  const missing: string[] = []
  for (let index = 1; index <= audioCount; index += 1) {
    if (!cited.has(index)) missing.push(`@Audio${index}`)
  }
  if (missing.length === 0) return prompt
  return `${prompt}\n${missing.join(' ')}`
}

function mediaItem(
  kind: 'audio_url' | 'image_url' | 'video_url',
  role: NonNullable<SeedAudio15ContentItem['role']>,
  url: string,
): SeedAudio15ContentItem {
  if (kind === 'audio_url') return { type: kind, role, audio_url: { url } }
  if (kind === 'image_url') return { type: kind, role, image_url: { url } }
  return { type: kind, role, video_url: { url } }
}

/**
 * 组 `/v1/audio/speech` 的请求体。模式不对、条数不对、地址不是公网，都在这里拒绝，
 * 不发请求。视频翻配不带提示词、不带语速。
 */
function seedAudio15EnglishAtTokens(prompt: string): string {
  const word: Record<string, string> = { 图片: 'Image', 视频: 'Video', 音频: 'Audio' }
  return prompt.replace(/【@(图片|视频|音频)(\d+)】/g, (match, zh: string, index: string, offset: number, source: string) => {
    const token = `@${word[zh] ?? 'Image'}${index}`
    const before = offset > 0 ? source[offset - 1] : ''
    const after = source[offset + match.length] ?? ''
    const lead = before && !/\s/.test(before) ? ' ' : ''
    const trail = after && !/\s/.test(after) ? ' ' : ''
    return `${lead}${token}${trail}`
  })
}

export function buildSeedAudio15SpeechBody(input: SeedAudio15BuildInput): SeedAudio15BuildResult {
  const prompt = seedAudio15EnglishAtTokens(input.prompt.trim())
  const dub = input.mode === 'audio_dub'
  if (!dub && !prompt) return { ok: false, error: '提示词为空' }
  if (prompt.length > SEED_AUDIO_15_PROMPT_MAX) {
    return { ok: false, error: `提示词超过 ${SEED_AUDIO_15_PROMPT_MAX} 字` }
  }

  const images = publicList(input.referenceImages, '参考图')
  const videos = publicList(input.referenceVideos, '参考视频')
  const audios = publicList(input.referenceAudios, '参考音频')
  if (!images.ok) return images
  if (!videos.ok) return videos
  if (!audios.ok) return audios

  const content: SeedAudio15ContentItem[] = []
  const wantVideo = seedAudio15ReturnsVideo(input.mode)

  switch (input.mode) {
    case 'audio_text':
      if (images.urls.length || videos.urls.length || audios.urls.length) {
        return { ok: false, error: '音频生成不使用参考素材' }
      }
      content.push(textItem(prompt))
      break
    case 'audio_ref':
      if (audios.urls.length < 1 || audios.urls.length > 6) {
        return { ok: false, error: '音频参考需要 1–6 段参考音频' }
      }
      if (videos.urls.length || images.urls.length) {
        return { ok: false, error: '音频参考只收参考音频' }
      }
      for (const url of audios.urls) content.push(mediaItem('audio_url', 'reference_audio', url))
      content.push(textItem(seedAudio15PromptWithAudioRefs(prompt, audios.urls.length)))
      break
    case 'audio_video':
      if (videos.urls.length !== 1) return { ok: false, error: '视频参考需要 1 段视频' }
      if (audios.urls.length) return { ok: false, error: '视频参考不收额外音频。要配参考音频请改成音视频参考' }
      if (images.urls.length) return { ok: false, error: '视频参考不收图片' }
      content.push(mediaItem('video_url', 'reference_video', videos.urls[0]))
      content.push(textItem(prompt))
      break
    case 'audio_av':
      if (videos.urls.length !== 1) return { ok: false, error: '音视频参考需要 1 段视频' }
      if (audios.urls.length < 1 || audios.urls.length > 6) {
        return { ok: false, error: '音视频参考至少要 1 段参考音频，最多 6 段' }
      }
      if (images.urls.length) return { ok: false, error: '音视频参考不收图片' }
      content.push(mediaItem('video_url', 'reference_video', videos.urls[0]))
      for (const url of audios.urls) content.push(mediaItem('audio_url', 'reference_audio', url))
      content.push(textItem(seedAudio15PromptWithAudioRefs(prompt, audios.urls.length)))
      break
    case 'audio_image':
      if (images.urls.length !== 1) return { ok: false, error: '图片参考需要 1 张图片' }
      if (videos.urls.length || audios.urls.length) return { ok: false, error: '图片参考不能同时带视频或音频' }
      content.push(mediaItem('image_url', 'reference_image', images.urls[0]))
      content.push(textItem(prompt))
      break
    case 'audio_separate':
      if (audios.urls.length !== 1) return { ok: false, error: '分轨需要 1 段音频' }
      if (videos.urls.length || images.urls.length) return { ok: false, error: '分轨只收 1 段音频' }
      content.push(mediaItem('audio_url', 'separate_audio', audios.urls[0]))
      content.push(textItem(prompt))
      break
    case 'audio_dub':
      if (videos.urls.length !== 1) return { ok: false, error: '视频翻配需要 1 段视频' }
      if (audios.urls.length || images.urls.length) return { ok: false, error: '视频翻配不收额外音频或图片' }
      content.push(mediaItem('video_url', 'dubbing_video', videos.urls[0]))
      break
    default:
      return { ok: false, error: '这个模式不是 Seed Audio' }
  }

  const language = normalizeSeedAudio15Language(input.seedAudioLanguage)
  const text = content.find((item) => item.type === 'text')?.text ?? ''
  const body: SeedAudio15SpeechBody = {
    model: SEED_AUDIO_15_ALIAS,
    input: dub ? '' : text,
    response_format: 'mp3',
    metadata: {
      content,
      ...(wantVideo ? { include: ['video_url'] as ['video_url'] } : {}),
      ...(dub
        ? {
            dubbing_config: {
              target_language: language,
              ...(input.seedAudioClarity ? { dialogue_enhancement: 'medium' as const } : {}),
            },
          }
        : {}),
    },
  }
  return { ok: true, body }
}

export type SeedAudio15FollowUpIntent = 'score' | 'dub'

/** 成功视频卡片下面新建的那张卡。默认视频参考；翻配另开一张，语言默认中文。 */
export function seedAudio15FollowUpCard(
  intent: SeedAudio15FollowUpIntent,
  video: { src: string; name?: string },
): {
  model: typeof SEED_AUDIO_15_ALIAS
  mode: 'audio_video' | 'audio_dub'
  prompt: string
  referenceVideos: Array<{ name: string; src: string }>
  seedAudioLanguage?: string
  seedAudioClarity?: boolean
} {
  const src = video.src.trim()
  const referenceVideos = [{ name: video.name?.trim() || '参考视频', src }]
  if (intent === 'dub') {
    return {
      model: SEED_AUDIO_15_ALIAS,
      mode: 'audio_dub',
      prompt: '',
      referenceVideos,
      seedAudioLanguage: 'zh',
      seedAudioClarity: false,
    }
  }
  return {
    model: SEED_AUDIO_15_ALIAS,
    mode: 'audio_video',
    prompt: '',
    referenceVideos,
  }
}

/** 能拿去配音的公网地址：优先已经落在自己桶里的，其次上游 https。 */
export function seedAudio15SourceVideoUrl(card: {
  remoteUrl?: string
  videoUrl?: string
}): string | null {
  for (const candidate of [card.remoteUrl, card.videoUrl]) {
    const url = candidate?.trim() ?? ''
    if (/^https?:\/\//i.test(url)) return url
  }
  return null
}
