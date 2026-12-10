import { AlertTriangle, Brain, Info, Sparkles } from 'lucide-react'
import {
  NB3_WORKFLOW_LIST,
  getNb3AxisConstraints,
  type Nb3ModeHint,
  type Nb3WorkflowMode,
} from '../../services/api/nb3ModeRules'

export type Nb3ThinkingPill = 'minimal' | 'medium' | 'high'

interface Nb3WorkflowBarProps {
  activeMode: Nb3WorkflowMode
  onSelectMode: (mode: Nb3WorkflowMode) => void
  /** 当前 thinkingLevel；缺省视为 'medium'（Google 官方默认） */
  thinkingLevel?: string
  onThinkingLevelChange: (level: Nb3ThinkingPill) => void
  /** Google 官方防坑 / 实时校验提示条 */
  hints?: Nb3ModeHint[]
  /** 可选：点击「填入官方提示词骨架」时回调 */
  onApplyPromptStarter?: (starter: string) => void
  /** 紧凑模式（Batch 右栏宽度较窄时 3 列×2 行，Generate 宽栏 6 列×1 行） */
  compact?: boolean
}

const THINKING_OPTIONS: ReadonlyArray<{ value: Nb3ThinkingPill; label: string }> = [
  { value: 'minimal', label: '快速' },
  { value: 'medium', label: '默认' },
  { value: 'high', label: '深度' },
]

/**
 * Nano Banana 3 专属工作流切换面板（对齐 Google Cloud 官方 6 大工作流最佳实践）。
 *
 * 将原本分散在三个区域的 6 种互斥模式（标准生图 / 透明底 / 直接放大 / 多层拆解 /
 * 分层 SVG / 蒙版编辑）收拢为单一分段工作流入口，内置官方 thinkingLevel 档位、
 * 分辨率/耗时/计费速览、防 400/413 实时预警与一键提示词骨架。
 */
export function Nb3WorkflowBar({
  activeMode,
  onSelectMode,
  thinkingLevel,
  onThinkingLevelChange,
  hints = [],
  onApplyPromptStarter,
  compact = false,
}: Nb3WorkflowBarProps) {
  const activeMeta =
    NB3_WORKFLOW_LIST.find((m) => m.id === activeMode) ?? NB3_WORKFLOW_LIST[0]
  const constraints = getNb3AxisConstraints(activeMode)
  const normalizedThinking: Nb3ThinkingPill =
    thinkingLevel === 'minimal' || thinkingLevel === 'high' ? thinkingLevel : 'medium'

  return (
    <div
      className="border-2 border-zinc-700 bg-zinc-900/70 p-3 space-y-2.5"
      data-testid="nb3-workflow-bar"
    >
      {/* 顶栏：工作流标题 + Google 官方 thinkingLevel 三档速切 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-cyberpunk-yellow/85">
          <Sparkles size={12} className="text-cyberpunk-yellow/80" aria-hidden />
          <span>// NB3_WORKFLOW</span>
        </div>

        <div className="flex items-center gap-1.5" role="group" aria-label="思考深度">
          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
            <Brain size={11} className="text-zinc-500" aria-hidden />
            思考
          </span>
          <div className="inline-flex border border-zinc-700 bg-zinc-950/80">
            {THINKING_OPTIONS.map((opt) => {
              const active = normalizedThinking === opt.value
              const recommended = constraints.recommendedThinking === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onThinkingLevelChange(opt.value)}
                  aria-pressed={active}
                  data-testid={`nb3-thinking-${opt.value}`}
                  className={`px-2 py-0.5 font-mono text-[10px] font-bold transition-colors ${
                    active
                      ? 'bg-cyberpunk-yellow text-cyberpunk-black'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                  {recommended && !active && (
                    <span className="ml-0.5 text-[9px] text-cyberpunk-yellow/80">★</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* 6 大工作流分段选择按钮 */}
      <div
        className={`grid gap-1.5 ${
          compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'
        }`}
        role="radiogroup"
        aria-label="Nano Banana 3 工作流模式"
      >
        {NB3_WORKFLOW_LIST.map((wf) => {
          const active = wf.id === activeMode
          return (
            <button
              key={wf.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`nb3-wf-${wf.id}`}
              onClick={() => onSelectMode(wf.id)}
              className={`flex flex-col items-start gap-0.5 border-2 px-2.5 py-1.5 text-left transition-colors ${
                active
                  ? 'border-cyberpunk-yellow bg-cyberpunk-yellow text-cyberpunk-black'
                  : 'border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:border-zinc-500'
              }`}
            >
              <span className="text-xs font-bold leading-tight">{wf.label}</span>
              <span
                className={`font-mono text-[9px] uppercase tracking-wider ${
                  active ? 'text-black/75 font-semibold' : 'text-zinc-400'
                }`}
              >
                {wf.shortTag}
              </span>
            </button>
          )
        })}
      </div>

      {/* 当前模式速览（说明 + 耗时/分辨率边界 + 可选一键官方提示词骨架） */}
      <div className="flex flex-wrap items-center justify-between gap-2 border border-zinc-800 bg-zinc-950/60 px-2.5 py-2 text-[11px]">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-zinc-200 leading-snug">{activeMeta.summary}</div>
          <div className="font-mono text-[10px] text-zinc-400">{activeMeta.timingAndCost}</div>
        </div>
        {activeMeta.promptStarter && onApplyPromptStarter && (
          <button
            type="button"
            data-testid="nb3-apply-starter"
            onClick={() => onApplyPromptStarter(activeMeta.promptStarter!)}
            className="shrink-0 border border-cyberpunk-yellow/60 bg-cyberpunk-yellow/10 px-2 py-1 font-mono text-[10px] font-bold text-cyberpunk-yellow hover:bg-cyberpunk-yellow hover:text-cyberpunk-black transition-colors"
          >
            + 填入官方提示词骨架
          </button>
        )}
      </div>

      {/* 实时防坑提示（缺少原图 / 1K→8K 拦截预警 / 重任务耗时） */}
      {hints.length > 0 && (
        <div className="space-y-1" data-testid="nb3-mode-hints">
          {hints.map((hint, idx) => {
            const isWarn = hint.level === 'warning'
            return (
              <div
                key={`${hint.level}-${idx}`}
                className={`flex items-start gap-2 border px-2.5 py-1.5 text-[11px] leading-snug ${
                  isWarn
                    ? 'border-amber-500/60 bg-amber-950/40 text-amber-200'
                    : 'border-zinc-700/80 bg-zinc-950/40 text-zinc-300'
                }`}
              >
                {isWarn ? (
                  <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
                ) : (
                  <Info size={13} className="mt-0.5 shrink-0 text-cyberpunk-yellow/80" aria-hidden />
                )}
                <span>{hint.text}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
