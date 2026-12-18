import { useEffect, useState } from 'react'
import { MIC_LEVEL_BARS, useVoiceStore } from './voiceStore'

const SPACING = 5

/** 靠右显示最新采样。窄窗口裁掉旧采样，保持每条线的粗细和间距。 */
function LevelHistory() {
  const levels = useVoiceStore((state) => state.inputLevels)
  const bars = Array.from({ length: MIC_LEVEL_BARS }, (_, i) => {
    const level = levels[i - MIC_LEVEL_BARS + levels.length] ?? 0
    const half = 0.1 + Math.round(level * 7)
    return `M${i * SPACING + 2} ${9 - half}v${half * 2}`
  })
  return (
    <svg
      className="dictation-levels"
      viewBox={`0 0 ${MIC_LEVEL_BARS * SPACING} 18`}
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden
    >
      <path d={bars.join('')} stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
    </svg>
  )
}

export function MicWaveform() {
  const since = useVoiceStore((state) => state.listeningSince)
  const pending = useVoiceStore((state) => state.commitPending)
  const autoSend = useVoiceStore((state) => state.settings.autoSend)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, Math.floor((now - (since ?? now)) / 1000))
  // 新倒计时可能在上一次时钟刷新之后开始，剩余时间不应超出配置值。
  const remaining = pending && Math.max(0, Math.ceil((pending.delayMs - Math.max(0, now - pending.since)) / 1000))
  return (
    <div className="dictation-waveform" data-testid="mic-waveform">
      <LevelHistory />
      {remaining !== null && (
        <span className="dictation-pending">
          {remaining}秒后{autoSend ? '发送' : '填入'}
        </span>
      )}
      <span role="timer" aria-label="听写时长">
        {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
      </span>
    </div>
  )
}
