// Seedance 2.5 Draft 样片模式 · 工作台规则(与 sora-ui `utils/seedanceDraft.ts` 同口径)。
//
// 样片:480p 预览,按普通 480p 计费;满意后在卡上「生成 1080P 成片」或「生成 4K 成片」——
// 方舟沿用样片的提示词、参考素材、seed、比例、时长与音频开关,只换分辨率(1080p / 4k)。
// 样片从创建起 7 天内有效。钱包:缺省只在平台余额(经网关)开放;apihk 的 2.5 两个钱包都行,但成片必须与样片
// 同一个钱包(两个钱包是两个网关账号,换了就查不到样片)。见 types/seedance 的 seedanceDraftBillingAllowed。
// 成片档位按模型能力表:目前 2.5 全渠道(火山 / Roneyun-cn / apihk)均为 1080P / 4K。

import {
  SEEDANCE_DRAFT_RESOLUTION,
  coerceDraftFinalResolution,
  draftFinalResolutionsFor,
  draftTtlDaysFor,
  seedanceDraftBillingAllowed,
  seedanceDraftExpired,
  supportsSeedanceDraft,
} from '../../../../types/seedance'
import type {
  SeedanceDraftFinalResolution,
  SeedanceModelAlias,
  VideoBillingSource,
} from '../../../../types/seedance'
import type { VideoWorkbenchCard, VideoWorkbenchSpec } from '../../../../types/videoWorkbench'

/** 这张卡这次提交会不会出样片:开关开着 + 模型是 2.5。换到别的模型时开关保留但不生效。 */
export function effectiveDraft(spec: Pick<VideoWorkbenchSpec, 'draft' | 'model'>): boolean {
  return spec.draft === true && supportsSeedanceDraft(spec.model)
}

/** 实际发给上游的分辨率:样片固定 480p,其余照卡片设置。 */
export function submitResolution(
  spec: Pick<VideoWorkbenchSpec, 'draft' | 'model' | 'resolution'>,
): VideoWorkbenchSpec['resolution'] {
  return effectiveDraft(spec) ? SEEDANCE_DRAFT_RESOLUTION : spec.resolution
}

/**
 * 成片分辨率:缺省(4K 之前出的旧成片没有这个字段)与不认识的一律 1080p。
 * 给了 `model` 就按那个模型开放的档位认(apihk 的 2.5 认 720p);不给就是缺省口径(1080p / 4k)。
 */
export function draftFinalResolutionOf(card: {
  draftFinalResolution?: unknown
  model?: SeedanceModelAlias
}): SeedanceDraftFinalResolution {
  const raw = typeof card.draftFinalResolution === 'string' ? card.draftFinalResolution.trim().toLowerCase() : ''
  if (card.model && (draftFinalResolutionsFor(card.model) as readonly string[]).includes(raw)) {
    return raw as SeedanceDraftFinalResolution
  }
  return coerceDraftFinalResolution(card.draftFinalResolution)
}

/** 成片档位在界面上的叫法(按钮 / 提示):`720P`、`1080P`、`4K`。 */
export function draftFinalLabel(resolution: SeedanceDraftFinalResolution): string {
  return resolution === '4k' ? '4K' : resolution === '720p' ? '720P' : '1080P'
}

/**
 * 这一轮**实际出片**的分辨率(计费估算 / 展示用):样片 480p、成片按所选档位(1080p / 4k),
 * 其余照卡片设置。
 * 与 submitResolution 的区别:这里看的是已经提交的那一轮,不是开关现在的状态。
 */
export function runResolution<R extends string>(card: {
  draftRun?: boolean
  fromDraftTaskId?: string
  /** 卡片上设置的分辨率(只有普通卡会用到)。 */
  resolution: R
  draftFinalResolution?: SeedanceDraftFinalResolution
  /** 给了它,成片档位按这个模型开放的认(apihk 的 720p)。 */
  model?: SeedanceModelAlias
}): R | typeof SEEDANCE_DRAFT_RESOLUTION | SeedanceDraftFinalResolution {
  if (card.fromDraftTaskId) return draftFinalResolutionOf(card)
  if (card.draftRun) return SEEDANCE_DRAFT_RESOLUTION
  return card.resolution
}

/** 样片模式能不能打开;不能时给出原因(开关置灰 + 提示)。 */
export function draftToggleAvailability(
  model: VideoWorkbenchSpec['model'],
  billing: VideoBillingSource,
): { available: boolean; reason?: string } {
  if (!supportsSeedanceDraft(model)) return { available: false, reason: '样片模式只有 Seedance 2.5 支持' }
  if (!seedanceDraftBillingAllowed(model, billing)) {
    return { available: false, reason: '样片模式只在平台余额下可用' }
  }
  return { available: true }
}

export type DraftFinalAvailability =
  | { show: false }
  | { show: true; enabled: true }
  | { show: true; enabled: false; reason: string }

/**
 * 卡上「生成 1080P / 4K 成片」按钮:只在这一轮是**成功的样片**时出现;
 * 超过 7 天、当前钱包不能出成片、或不是出样片的那个钱包时置灰并说明原因(网关只认同一账号、同一计费池里
 * 生成的样片)。
 *
 * `card.model` / `card.billing` 缺省(旧调用方、旧卡)按缺省口径:只有平台余额、不核对出样片的钱包。
 */
export function draftFinalAvailability(
  card: Pick<VideoWorkbenchCard, 'draftRun' | 'status' | 'taskId' | 'startedAt'> &
    Partial<Pick<VideoWorkbenchCard, 'model' | 'billing'>>,
  billing: VideoBillingSource,
  now: number = Date.now(),
): DraftFinalAvailability {
  if (!card.draftRun || card.status !== 'succeeded' || !card.taskId) return { show: false }
  if (seedanceDraftExpired(card.startedAt, now, card.model)) {
    const ttlDays = draftTtlDaysFor(card.model)
    return { show: true, enabled: false, reason: `样片已超过 ${ttlDays} 天有效期,请重新生成样片` }
  }
  const walletAllowed = card.model ? seedanceDraftBillingAllowed(card.model, billing) : billing === 'platform'
  if (!walletAllowed) {
    return { show: true, enabled: false, reason: '成片只在平台余额下可用,请切回生成样片时用的计费池' }
  }
  // 两个钱包都开样片的模型(apihk 的 2.5):成片必须与样片同一个钱包,否则网关按「本人」查不到样片。
  if (card.billing && card.billing !== billing) {
    return {
      show: true,
      enabled: false,
      reason: `成片必须与样片同一个计费池(这条样片是用${card.billing === 'platform' ? '平台余额' : '自填 Key'}生成的),请切回`,
    }
  }
  return { show: true, enabled: true }
}
