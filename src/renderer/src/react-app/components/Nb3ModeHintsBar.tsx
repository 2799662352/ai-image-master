import { AlertTriangle, Info } from 'lucide-react'
import type { Nb3ModeHint } from '../../services/api/nb3ModeRules'

export function Nb3ModeHintsBar({ hints }: { hints: readonly Nb3ModeHint[] }) {
  if (hints.length === 0) return null
  return (
    <div className="space-y-1.5" data-testid="nb3-mode-hints">
      {hints.map((h, i) => (
        <div
          key={i}
          className={`flex items-start gap-2 border px-3 py-2 font-mono text-[11px] leading-snug ${
            h.level === 'warning'
              ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
              : 'border-zinc-700 bg-zinc-900/70 text-zinc-300'
          }`}
        >
          {h.level === 'warning' ? (
            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
          ) : (
            <Info size={13} className="mt-0.5 shrink-0 text-cyberpunk-yellow/80" aria-hidden />
          )}
          <span>{h.text}</span>
        </div>
      ))}
    </div>
  )
}
