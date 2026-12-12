import React, { useEffect, useRef, useState } from 'react'
import {
  CONTENT_FONT_SIZES,
  MAX_ZOOM_FACTOR,
  MIN_ZOOM_FACTOR,
  ZOOM_QUICK_PRESETS,
  formatZoomPercent,
  type ContentFontSize,
} from '../../../../shared/displayPreferences'
import { useDisplayPrefsStore } from '../../stores/useDisplayPrefsStore'

const FONT_SIZE_META: Record<ContentFontSize, { label: string; hint: string }> = {
  small: { label: '小', hint: '13px' },
  normal: { label: '标准', hint: '14px' },
  large: { label: '大', hint: '16px' },
}

export function DisplayScaleControl() {
  const snapshot = useDisplayPrefsStore((s) => s.snapshot)
  const hydrate = useDisplayPrefsStore((s) => s.hydrate)
  const setZoomFactor = useDisplayPrefsStore((s) => s.setZoomFactor)
  const setZoomMode = useDisplayPrefsStore((s) => s.setZoomMode)
  const stepZoom = useDisplayPrefsStore((s) => s.stepZoom)
  const setFontSize = useDisplayPrefsStore((s) => s.setFontSize)
  const setMarqueeCollapsed = useDisplayPrefsStore((s) => s.setMarqueeCollapsed)

  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const pct = formatZoomPercent(snapshot.effectiveZoomFactor)
  const recPct = formatZoomPercent(snapshot.recommendedZoomFactor)
  const fontLabel = FONT_SIZE_META[snapshot.fontSize].label
  const canZoomOut = snapshot.effectiveZoomFactor > MIN_ZOOM_FACTOR + 0.005
  const canZoomIn = snapshot.effectiveZoomFactor < MAX_ZOOM_FACTOR - 0.005

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        id="displayScaleBtn"
        type="button"
        className={`nav-ctl display-scale-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="displayScalePopover"
        title={`界面比例 ${pct} · 正文字号 ${fontLabel}（Ctrl + / - / 0）`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="display-scale-glyph" aria-hidden="true">
          Aa
        </span>
        <span className="nav-ctl__num display-scale-pct">{pct}</span>
        <i className="fas fa-chevron-down display-scale-caret" aria-hidden="true" />
      </button>

      {open && (
        <div
          id="displayScalePopover"
          role="dialog"
          aria-label="界面比例与字号设置"
          className="display-scale-popover"
        >
          {/* 界面比例 */}
          <div className="display-scale-section">
            <div className="display-scale-header">
              <span className="display-scale-title">
                <i className="fas fa-expand-arrows-alt" aria-hidden="true" />
                界面比例
              </span>
              <span className="display-scale-value-wrap">
                {snapshot.zoomMode === 'auto' && (
                  <span className="display-scale-tag">自动</span>
                )}
                <span className="display-scale-value">{pct}</span>
              </span>
            </div>

            <div className="display-scale-stepper">
              <button
                type="button"
                className="display-scale-btn display-scale-btn--step"
                disabled={!canZoomOut}
                title="缩小界面（Ctrl -）"
                aria-label="缩小界面"
                onClick={() => void stepZoom('out')}
              >
                <i className="fas fa-minus" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="display-scale-btn display-scale-btn--reset"
                title="重置为 100%（Ctrl 0）"
                onClick={() => void stepZoom('reset')}
              >
                <i className="fas fa-undo" aria-hidden="true" />
                重置 100%
              </button>
              <button
                type="button"
                className="display-scale-btn display-scale-btn--step"
                disabled={!canZoomIn}
                title="放大界面（Ctrl +）"
                aria-label="放大界面"
                onClick={() => void stepZoom('in')}
              >
                <i className="fas fa-plus" aria-hidden="true" />
              </button>
            </div>

            <div className="display-scale-presets" role="group" aria-label="快捷比例档位">
              {ZOOM_QUICK_PRESETS.map((preset) => {
                const active = Math.abs(snapshot.effectiveZoomFactor - preset) < 0.005
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    className={`display-scale-preset${active ? ' is-active' : ''}`}
                    onClick={() => void setZoomFactor(preset)}
                  >
                    {formatZoomPercent(preset)}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              className={`display-scale-auto-btn${snapshot.zoomMode === 'auto' ? ' is-active' : ''}`}
              onClick={() => void setZoomMode('auto')}
            >
              <i className="fas fa-desktop" aria-hidden="true" />
              <span>按当前屏幕自动适配（推荐 {recPct}）</span>
            </button>
          </div>

          <div className="display-scale-divider" />

          {/* 正文与提示词字号 */}
          <div className="display-scale-section">
            <div className="display-scale-header">
              <span className="display-scale-title">
                <i className="fas fa-font" aria-hidden="true" />
                正文字号
              </span>
              <span className="display-scale-sub">
                {FONT_SIZE_META[snapshot.fontSize].label} · {FONT_SIZE_META[snapshot.fontSize].hint}
              </span>
            </div>
            <div className="display-scale-font-grid" role="group" aria-label="正文字号档位">
              {CONTENT_FONT_SIZES.map((size) => {
                const active = snapshot.fontSize === size
                const meta = FONT_SIZE_META[size]
                return (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={active}
                    className={`display-scale-font-btn${active ? ' is-active' : ''}`}
                    onClick={() => void setFontSize(size)}
                  >
                    <span className="display-scale-font-btn__label">{meta.label}</span>
                    <span className="display-scale-font-btn__hint">{meta.hint}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="display-scale-divider" />

          {/* 顶部赛博横幅显示开关 */}
          <div className="display-scale-footer-row">
            <span className="display-scale-footer-label">
              <i className="fas fa-bars" aria-hidden="true" />
              顶部赛博横幅
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={!snapshot.marqueeCollapsed}
              className={`display-scale-toggle-btn${!snapshot.marqueeCollapsed ? ' is-on' : ''}`}
              onClick={() => void setMarqueeCollapsed(!snapshot.marqueeCollapsed)}
            >
              {snapshot.marqueeCollapsed ? '已收起 · 恢复' : '显示中 · 收起'}
            </button>
          </div>

          <div className="display-scale-shortcut-note">
            <i className="fas fa-keyboard" aria-hidden="true" />
            <span>快捷键：Ctrl + / Ctrl - / Ctrl 0（macOS 用 Cmd）</span>
          </div>
        </div>
      )}
    </div>
  )
}
