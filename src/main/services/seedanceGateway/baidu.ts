import {
  capabilitiesFor,
  isBaiduContentVideoModel,
  validateSeedanceRequest,
} from '../../../types/seedance'
import type { SeedanceContentItem } from '../seedance/types'
import type { VideoSubmitContext } from '../videoTransport'

/** 百度可灵、MiniMax 与 Magi 都用网关的 content 信封，不是腾讯可灵或 TokenHub 的协议。 */
export interface BaiduContentVideoBody {
  model: string
  prompt: string
  metadata: {
    content: SeedanceContentItem[]
    duration: number
    resolution: string
    ratio: string
    generate_audio?: boolean
  }
}

/** 只校验已经解析过的素材。未标角色的图按网关规则算首帧，不能混进参考图。 */
export function buildBaiduContentVideoBody(ctx: VideoSubmitContext): BaiduContentVideoBody {
  const { model, input, content, duration, resolution, ratio } = ctx
  if (!isBaiduContentVideoModel(model)) throw new Error(`模型 ${model} 不走百度 content 通道`)
  const caps = capabilitiesFor(model)
  const images = content.filter((item) => item.type === 'image_url')
  const prompt = content.find((item) => item.type === 'text')?.text ?? input.prompt
  const errors = validateSeedanceRequest(model, {
    duration,
    resolution,
    images: images.length,
    videos: content.filter((item) => item.type === 'video_url').length,
    audios: content.filter((item) => item.type === 'audio_url').length,
    taskMode: ctx.taskMode ?? input.taskMode,
    multiShot: input.multiShot,
    prompt,
  })
  if (errors.length) throw new Error(errors.join('；'))
  if (input.webSearch) throw new Error(`${model} 不支持联网搜索`)
  if (input.draft || input.fromDraftTaskId) throw new Error(`${model} 不支持样片模式`)
  if (ratio && ratio !== 'adaptive' && !caps.ratios.includes(ratio)) {
    throw new Error(`${model} 仅支持 ${caps.ratios.join('、')} 画幅`)
  }

  const kling = model.startsWith('bd-kling-')
  if (!prompt.trim() && !(kling && images.length)) throw new Error(`${model} 提示词不能为空`)
  const roles = images.map((item) => item.role ?? 'first_frame')
  if (roles.includes('reference_image')) {
    if (kling) throw new Error(`${model} 不支持参考图，仅支持首帧 / 首尾帧`)
    if (roles.some((role) => role !== 'reference_image')) throw new Error(`${model} 首尾帧与参考图不能混用`)
  }
  for (const frame of ['first_frame', 'last_frame'] as const) {
    if (roles.filter((role) => role === frame).length > 1) throw new Error(`${model} 首帧、尾帧各只能有一张`)
  }
  if (kling && roles.includes('last_frame') && !roles.includes('first_frame')) {
    throw new Error(`${model} 设置尾帧时必须同时提供首帧`)
  }
  if (images.some((item) => Buffer.byteLength(item.image_url.url.trim()) > 8182)) {
    throw new Error(`${model} 输入图片链接过长（最多 8182 字节）`)
  }

  return {
    model,
    prompt,
    metadata: {
      content,
      duration,
      resolution,
      // 文生没有可跟随的素材，Magi 尤其要求显式画幅。MiniMax 参考图允许 adaptive。
      ratio: !ratio || (ratio === 'adaptive' && !images.length) ? caps.defaultRatio : ratio,
      // 与 BFF 一样，Magi 只送上面四个字段，尤其不能带 generate_audio、seed、tools。
      ...(model !== 'bd-magi-2' ? { generate_audio: input.generateAudio ?? true } : {}),
    },
  }
}
