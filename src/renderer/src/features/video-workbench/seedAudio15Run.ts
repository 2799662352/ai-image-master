// Seed Audio 1.5 的同步请求。工作台 store 负责改卡片状态，这里只发请求和取消。

import { buildSeedAudio15SpeechBody, type SeedAudio15SpeechBody } from '../../../../shared/seedAudio15'
import type { VideoWorkbenchCard } from '../../../../types/videoWorkbench'
import { getApiService } from '../../services/api/ApiService'

const aborters = new Map<string, AbortController>()

export function abortSeedAudio15(cardId: string): void {
  const controller = aborters.get(cardId)
  if (!controller) return
  controller.abort()
  aborters.delete(cardId)
}

export interface SeedAudio15RunResult {
  success: boolean
  videoUrl?: string
  audioUrl?: string
  audioBase64?: string
  error?: string
  cancelled?: boolean
}

export async function requestSeedAudio15(card: VideoWorkbenchCard): Promise<SeedAudio15RunResult> {
  const built = buildSeedAudio15SpeechBody(card)
  if (!built.ok) return { success: false, error: built.error }
  const controller = new AbortController()
  aborters.set(card.id, controller)
  try {
    const result = await getApiService().generateSeedAudio15({
      body: built.body,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return { success: false, cancelled: true, error: '已停止等待' }
    return result
  } finally {
    if (aborters.get(card.id) === controller) aborters.delete(card.id)
  }
}

export type { SeedAudio15SpeechBody }
