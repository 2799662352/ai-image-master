import { useAgentChatStore } from './store'
import { resolveModelSelection } from './models'
import { isModelReasoningEffort } from '../../../../shared/modelSettings'
import { PERSISTENT_EFFORT } from './persistentEffort'

/** Header control for Codex 0.178 persistent reasoning. Hidden when the active
 *  model's catalog does not advertise the effort. */
export function PersistentChip(): React.JSX.Element | null {
  const selectedModelId = useAgentChatStore((state) => state.selectedModelId)
  const efforts = useAgentChatStore((state) => state.modelReasoningEffortByModel)
  const catalog = useAgentChatStore((state) => state.modelSettingsCatalog)
  const toggle = useAgentChatStore((state) => state.togglePersistentMode)
  const modelId = resolveModelSelection(selectedModelId).model
  const supported = catalog?.models.find((entry) => entry.id === modelId)
    ?.capabilities.supportedReasoningEfforts ?? []
  if (!supported.includes(PERSISTENT_EFFORT)) return null
  const current = efforts[modelId]
  const on = isModelReasoningEffort(current) && current === PERSISTENT_EFFORT
  return (
    <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-fuchsia-400/30 bg-fuchsia-400/[0.06] px-3 py-2 text-xs">
      <span className="text-fuchsia-100">
        {on ? '∞ 持久推理已开。休眠时直接发送会插入当前回合。' : '这个模型可以开持久推理。休眠时仍可插话。'}
      </span>
      <button
        type="button"
        onClick={() => toggle()}
        className="cursor-pointer font-mono text-[11px] text-fuchsia-200 hover:text-fuchsia-50"
      >
        {on ? '关闭' : '开启'}
      </button>
    </div>
  )
}
