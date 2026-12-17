import {
  isModelReasoningEffort,
  type ModelReasoningEffort,
} from '../../../../shared/modelSettings'

export const PERSISTENT_EFFORT = 'persistent' satisfies ModelReasoningEffort

const UNSUPPORTED_MESSAGE =
  '当前模型没有持久推理。模型目录公布 Persistent 档位后，可在推理菜单或 /persistent 打开。GPT-6.3 Astra 的内置目录带这个档位。'

export interface PersistentToggleInput {
  supported: readonly string[]
  current: ModelReasoningEffort | undefined
  restore: ModelReasoningEffort | undefined
  fallback: string | undefined
}

export type PersistentToggleResult =
  | {
      ok: true
      effort: ModelReasoningEffort
      restore: ModelReasoningEffort | undefined
    }
  | { ok: false; message: string }

function supportedEffort(
  supported: readonly string[],
  value: string | undefined,
): ModelReasoningEffort | undefined {
  if (!value || value === PERSISTENT_EFFORT || !supported.includes(value)) return undefined
  return isModelReasoningEffort(value) && value !== 'auto' ? value : undefined
}

/**
 * Toggle Codex 0.178 persistent reasoning for one model.
 * Turning it on remembers the previous effort; turning it off restores that
 * effort when the model still advertises it.
 */
export function togglePersistentEffort(input: PersistentToggleInput): PersistentToggleResult {
  if (!input.supported.includes(PERSISTENT_EFFORT)) {
    return { ok: false, message: UNSUPPORTED_MESSAGE }
  }
  const current = input.current && input.current !== 'auto' ? input.current : undefined
  if (current === PERSISTENT_EFFORT) {
    const restored = supportedEffort(input.supported, input.restore)
      ?? supportedEffort(input.supported, input.fallback)
      ?? supportedEffort(input.supported, 'high')
      ?? input.supported.find((effort) => effort !== PERSISTENT_EFFORT && isModelReasoningEffort(effort) && effort !== 'auto')
    if (!restored || !isModelReasoningEffort(restored) || restored === 'auto') {
      return { ok: false, message: '没有可恢复的推理档位。' }
    }
    return { ok: true, effort: restored, restore: undefined }
  }
  return {
    ok: true,
    effort: PERSISTENT_EFFORT,
    restore: current,
  }
}
