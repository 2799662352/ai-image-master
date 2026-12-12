import React, { useEffect } from 'react'
import {
  CONTENT_FONT_SIZES,
  MAX_ZOOM_FACTOR,
  MIN_ZOOM_FACTOR,
  ZOOM_QUICK_PRESETS,
  formatZoomPercent,
  type ContentFontSize,
} from '../../../../shared/displayPreferences'
import { useDisplayPrefsStore } from '../../stores/useDisplayPrefsStore'

const FONT_SIZE_OPTIONS: Record<ContentFontSize, { label: string; px: string }> = {
  small: { label: '小', px: '13px' },
  normal: { label: '标准', px: '14px' },
  large: { label: '大', px: '16px' },
}

/**
 * 设置页「界面偏好」中的显示比例、正文字号与顶部横幅控制区。
 * 与顶栏 `DisplayScaleControl` 共用 `useDisplayPrefsStore` + 主进程 IPC，实时双向同步。
 */
export function DisplayPrefsSection() {
  const snapshot = useDisplayPrefsStore((s) => s.snapshot)
  const hydrated = useDisplayPrefsStore((s) => s.hydrated)
  const hydrate = useDisplayPrefsStore((s) => s.hydrate)
  const setZoomFactor = useDisplayPrefsStore((s) => s.setZoomFactor)
  const setZoomMode = useDisplayPrefsStore((s) => s.setZoomMode)
  const stepZoom = useDisplayPrefsStore((s) => s.stepZoom)
  const setFontSize = useDisplayPrefsStore((s) => s.setFontSize)
  const setMarqueeCollapsed = useDisplayPrefsStore((s) => s.setMarqueeCollapsed)

  useEffect(() => {
    if (!hydrated) {
      void hydrate()
    }
  }, [hydrated, hydrate])

  const pct = formatZoomPercent(snapshot.effectiveZoomFactor)
  const recPct = formatZoomPercent(snapshot.recommendedZoomFactor)
  const canZoomOut = snapshot.effectiveZoomFactor > MIN_ZOOM_FACTOR + 0.005
  const canZoomIn = snapshot.effectiveZoomFactor < MAX_ZOOM_FACTOR - 0.005

  return (
    <div className="space-y-4 pb-3 border-b border-zinc-800" data-testid="settings-display-prefs">
      {/* 界面比例 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm text-white font-medium">界面缩放比例</div>
            <div className="text-xs text-zinc-500">
              适配不同屏幕分辨率与系统 DPI（快捷键 Ctrl + / - / 0）
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {snapshot.zoomMode === 'auto' && (
              <span className="px-1.5 py-0.5 text-[11px] font-bold bg-zinc-800 border border-zinc-600 text-zinc-300">
                自动
              </span>
            )}
            <span className="font-mono text-sm font-bold text-[#FCE300]">{pct}</span>
          </div>
        </div>

        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="设置页界面比例档位">
          {ZOOM_QUICK_PRESETS.map((preset) => {
            const active = Math.abs(snapshot.effectiveZoomFactor - preset) < 0.005
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => void setZoomFactor(preset)}
                className={`py-1.5 text-xs font-mono font-bold border transition-colors ${
                  active
                    ? 'bg-[#FCE300] text-black border-[#FCE300]'
                    : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-[#FCE300] hover:text-white'
                }`}
              >
                {formatZoomPercent(preset)}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canZoomOut}
            onClick={() => void stepZoom('out')}
            className="px-2.5 py-1 text-xs bg-zinc-900 border border-zinc-700 text-zinc-200 hover:border-[#FCE300] disabled:opacity-40"
            aria-label="设置页缩小界面"
          >
            <i className="fas fa-minus" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void stepZoom('reset')}
            className="px-3 py-1 text-xs font-bold bg-zinc-900 border border-zinc-700 text-zinc-200 hover:border-[#FCE300]"
          >
            重置 100%
          </button>
          <button
            type="button"
            disabled={!canZoomIn}
            onClick={() => void stepZoom('in')}
            className="px-2.5 py-1 text-xs bg-zinc-900 border border-zinc-700 text-zinc-200 hover:border-[#FCE300] disabled:opacity-40"
            aria-label="设置页放大界面"
          >
            <i className="fas fa-plus" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void setZoomMode('auto')}
            className={`ml-auto px-2.5 py-1 text-xs border transition-colors ${
              snapshot.zoomMode === 'auto'
                ? 'bg-zinc-800 border-[#FCE300] text-[#FCE300]'
                : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-[#FCE300]'
            }`}
          >
            <i className="fas fa-desktop mr-1.5" aria-hidden="true" />
            自动适配 ({recPct})
          </button>
        </div>
      </div>

      {/* 正文字号 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm text-white font-medium">正文与提示词字号</div>
            <div className="text-xs text-zinc-500">独立调节提示词、卡片与对话阅读字号，不改变窗口比例</div>
          </div>
          <span className="text-xs font-mono text-zinc-400">
            {FONT_SIZE_OPTIONS[snapshot.fontSize].label} · {FONT_SIZE_OPTIONS[snapshot.fontSize].px}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="设置页正文字号档位">
          {CONTENT_FONT_SIZES.map((size) => {
            const active = snapshot.fontSize === size
            const opt = FONT_SIZE_OPTIONS[size]
            return (
              <button
                key={size}
                type="button"
                aria-pressed={active}
                onClick={() => void setFontSize(size)}
                className={`py-1.5 px-2 text-xs font-bold border transition-colors flex items-center justify-center gap-1.5 ${
                  active
                    ? 'bg-[#FCE300] text-black border-[#FCE300]'
                    : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-[#FCE300] hover:text-white'
                }`}
              >
                <span>{opt.label}</span>
                <span className={active ? 'text-black/70 font-mono' : 'text-zinc-500 font-mono'}>
                  {opt.px}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 顶部赛博横幅显示 */}
      <label className="flex items-center justify-between gap-4 cursor-pointer">
        <div>
          <div className="text-sm text-white font-medium">顶部赛博横幅</div>
          <div className="text-xs text-zinc-500">
            小屏设备可收起顶部黄色跑马灯，释放更多纵向工作区
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={!snapshot.marqueeCollapsed}
          onClick={() => void setMarqueeCollapsed(!snapshot.marqueeCollapsed)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            !snapshot.marqueeCollapsed ? 'bg-cyberpunk-yellow' : 'bg-zinc-600'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              !snapshot.marqueeCollapsed ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </label>
    </div>
  )
}
