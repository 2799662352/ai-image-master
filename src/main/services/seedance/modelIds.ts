// 模型别名 → Miau 网关上的上游模型 ID。
//
// 这个文件取代了原来的 `region.ts`:那里有「海外 GLOBAL(dreamina-*) / 国内(doubao-*)」两张表,
// 因为 vvdance 直连有两个站点。vvdance 直连删除后只剩网关这一份目录(`doubao-*`),
// 站点、Base URL 解析、灰度开关都没有存在的理由了。
// 「别名能不能在工作台里选」不再由这里算,见 `types/seedance.ts` 的 `isSeedanceModelAvailable`。

import type { SeedanceModelAlias, VideoResolution } from '../../../types/seedance'
import { DEPTH_UPSTREAM_MODEL_ID_BASE } from '../depth/model'
import { KLING_4_OMNI_UPSTREAM_MODEL_ID, KLING_4_UPSTREAM_MODEL_ID } from '../kling/model'
import { KLING_45_UPSTREAM_MODEL_ID } from '../kling45/model'
import {
  HAPPYWAN_PRIME_UPSTREAM_MODEL_ID,
  HAPPYWAN_UPSTREAM_MODEL_ID,
  WAN3_PRIME_UPSTREAM_MODEL_ID,
  WAN3_UPSTREAM_MODEL_ID,
} from '../wan3/model'

/**
 * 网关目录里的上游模型 ID。MCP 别名仍是 2.0 / 2.0-fast / 2.0-mini / 2.5 / 2.5-flash / 2.6 / 2.6-flash(火山方舟),
 * 以及 cn-seedance-*(Roneyun-cn)、dreamina-seedance-*(apihk),这两组别名与上游 id 同名。
 *
 * 万相 / 可灵 / 深度捕捉也登记在这里,是为了保住 `Record<VideoModelAlias, string>` 的穷尽性:
 * 正是这个穷尽性在加 wan3 时把「你还没决定这个模型的 id」直接编译报错报了出来。
 * 改成 Partial 会让下一个模型悄悄漏掉。深度捕捉填的只是**前缀**,真正的上游 id 带分辨率后缀
 * (`rh-video-depth-480p`…),由 `depth/model.depthUpstreamModelId` 在提交时拼 —— 别把这个值直接发出去。
 */
export const SEEDANCE_MODEL_IDS: Record<SeedanceModelAlias, string> = {
  '2.0': 'doubao-seedance-2-0-260128',
  '2.0-fast': 'doubao-seedance-2-0-fast-260128',
  '2.0-mini': 'doubao-seedance-2-0-mini-260615',
  '2.5': 'doubao-seedance-2-5-260628',
  // 带日期后缀才能调用;控制台页面 URL 里的 `doubao-seedance-2-5-flash` 不能直接调(会 404)。
  '2.5-flash': 'doubao-seedance-2-5-flash-261115',
  '2.6': 'doubao-seedance-2-6-261215',
  '2.6-flash': 'doubao-seedance-2-6-flash-261215',
  // Roneyun-cn 渠道:别名就是网关上的模型名(用户 2026-11-17 确认「模型名字就是这个」),原样发。
  // 没有日期后缀 —— 后缀是火山方舟自己的命名,这条渠道的名字由网关那边定。
  'cn-seedance-2.0': 'cn-seedance-2.0',
  'cn-seedance-2.0-fast': 'cn-seedance-2.0-fast',
  'cn-seedance-2.0-mini': 'cn-seedance-2.0-mini',
  'cn-seedance-2.5': 'cn-seedance-2.5',
  // apihk 渠道:同上,别名 = 网关 doubao 插件声明的模型名(= apihk 官网的名字),原样发。
  'dreamina-seedance-2-0': 'dreamina-seedance-2-0',
  'dreamina-seedance-2-0-fast': 'dreamina-seedance-2-0-fast',
  'dreamina-seedance-2-0-mini': 'dreamina-seedance-2-0-mini',
  'dreamina-seedance-2-5': 'dreamina-seedance-2-5',
  'dreamina-seedance-2-5-flash': 'dreamina-seedance-2-5-flash',
  // 百度：保留 bd- 前缀，去掉它会被网关分配到别的渠道并按别的模型计费。
  'bd-seedance-2.0': 'bd-seedance-2.0',
  'bd-seedance-2.0-fast': 'bd-seedance-2.0-fast',
  'bd-seedance-2.0-mini': 'bd-seedance-2.0-mini',
  'bd-seedance-2.5': 'bd-seedance-2.5',
  'bd-seedance-2.5-flash': 'bd-seedance-2.5-flash',
  'bd-kling-4.0': 'bd-kling-4.0',
  'bd-kling-4.0-flash': 'bd-kling-4.0-flash',
  'bd-kling-3.0-turbo': 'bd-kling-3.0-turbo',
  'bd-minimax-h3': 'bd-minimax-h3',
  'bd-minimax-h3-max': 'bd-minimax-h3-max',
  'bd-magi-2': 'bd-magi-2',
  'bd-wan3.0-video': 'bd-wan3.0-video',
  'bd-wan3.0-video-prime': 'bd-wan3.0-video-prime',
  'bd-happywan': 'bd-happywan',
  'bd-happywan-prime': 'bd-happywan-prime',
  wan3: WAN3_UPSTREAM_MODEL_ID,
  'wan3-prime': WAN3_PRIME_UPSTREAM_MODEL_ID,
  happywan: HAPPYWAN_UPSTREAM_MODEL_ID,
  'happywan-prime': HAPPYWAN_PRIME_UPSTREAM_MODEL_ID,
  kling4: KLING_4_UPSTREAM_MODEL_ID,
  'kling4-omni': KLING_4_OMNI_UPSTREAM_MODEL_ID,
  kling45: KLING_45_UPSTREAM_MODEL_ID,
  'seed-audio-1.5': 'doubao-seed-audio-1-5-261128',
  depth: DEPTH_UPSTREAM_MODEL_ID_BASE,
}

export function resolveSeedanceModelId(alias: SeedanceModelAlias): string {
  return SEEDANCE_MODEL_IDS[alias]
}

/** 缺省分辨率：百度 MiniMax 两款的网关默认值都是 768p，Magi 只收 1080p。 */
export function defaultVideoResolution(alias: SeedanceModelAlias): VideoResolution {
  if (alias === 'bd-minimax-h3' || alias === 'bd-minimax-h3-max') return '768p'
  if (alias === 'bd-magi-2') return '1080p'
  return '720p'
}
