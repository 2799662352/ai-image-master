// src/renderer/src/features/voice/MicWaveform.tsx
/**
 * 收听时铺在输入框底部的音量条。高度跟麦克风响度走，点击会穿过它落到文字上。
 */

import { useEffect, useState } from 'react'
import { MIC_LEVEL_BARS, useVoiceStore } from './voiceStore'

export function MicWaveform() {
  const levels = useVoiceStore((state) => state.inputLevels)
  const since = useVoiceStore((state) => state.listeningSince)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  const elapsed = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0
  const bars = levels.length > 0 ? levels : [0.08]
  const padded = bars.length < MIC_LEVEL_BARS
    ? [...Array(MIC_LEVEL_BARS - bars.length).fill(0.04), ...bars]
    : bars
  return (
    <div
      data-testid="mic-waveform"
      className="pointer-events-none absolute inset-x-3 bottom-1.5 flex h-7 items-end gap-1"
      aria-hidden
    >
      <span className="mb-0.5 w-7 shrink-0 font-mono text-[10px] tabular-nums text-cyan-200/80">
        {elapsed}s
      </span>
      <span className="flex h-full min-w-0 flex-1 items-center gap-px">
        {padded.map((level, index) => (
          <span
            key={index}
            className="mic-level-bar min-w-0 flex-1 rounded-full bg-cyan-300/80"
            style={{
              height: `${Math.max(12, Math.round(level * 100))}%`,
              opacity: 0.35 + level * 0.65,
            }}
          />
        ))}
      </span>
    </div>
  )
}
