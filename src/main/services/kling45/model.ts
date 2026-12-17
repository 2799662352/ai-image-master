/**
 * 可灵 4.5 Preview 的上游身份。
 *
 * 这不是可灵 4.0（`kling-v4-vod` / 腾讯云 VOD，渠道类型 76）。4.5 是 TokenHub，
 * 网关插件 `kling-tokenhub`，渠道类型 66，模型名 `kling-video-v4.5-preview`。
 * 类型 66 不进 `/v1/video/generations`，提交和轮询都走插件原生路由。
 */
export const KLING_45_UPSTREAM_MODEL_ID = 'kling-video-v4.5-preview'

export type Kling45Alias = 'kling45'

export function isKling45Alias(model: string | undefined): model is Kling45Alias {
  return model === 'kling45'
}
