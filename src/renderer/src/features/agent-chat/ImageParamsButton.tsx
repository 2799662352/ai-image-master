import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import { ImageParamFields } from './ImageParamFields'
import { IMAGE_PARAM_CHANNEL_ID, useImageParamPrefsStore } from './imageParamPrefs'
import { useFloatingPopoverPlacement } from './usePopoverPlacement'
import { useAgentChatStore } from './store'
import './imageParamsPopover.css'

const POPOVER_SIZE = { preferredWidth: 320, preferredHeight: 260 }

/** 出图渠道旁的「参数」按钮;只有选中带可调参数的渠道(千问 Image 3.5)时出现。 */
export function ImageParamsButton({ disabled }: { disabled?: boolean }) {
  const channelId = useAgentChatStore((state) => state.selectedImageChannel)
  const values = useImageParamPrefsStore((state) => state.values)
  const reset = useImageParamPrefsStore((state) => state.reset)

  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const placement = useFloatingPopoverPlacement(triggerRef, popoverRef, isOpen, POPOVER_SIZE)
  const supported = channelId === IMAGE_PARAM_CHANNEL_ID

  useEffect(() => {
    if (!supported) setIsOpen(false)
  }, [supported])

  useEffect(() => {
    if (!isOpen) return undefined
    function onDown(e: MouseEvent) {
      const node = e.target as Node
      if (!triggerRef.current?.contains(node) && !popoverRef.current?.contains(node)) setIsOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      setIsOpen(false)
      if (popoverRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [isOpen])

  if (!supported) return null

  const count = Object.keys(values).length

  // 挂到 body:聊天面板自己是一个层叠上下文(z-[40000]),弹层留在里面会被同级的
  // 会话栏 / 文件面板盖住,也会被面板裁掉。层级与模型选择器一致。
  const popover = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="出图参数"
      className="ipp"
      style={
        placement
          ? {
              position: 'fixed',
              left: placement.left,
              top: placement.top,
              bottom: placement.bottom,
              width: placement.width,
              maxHeight: placement.maxHeight,
            }
          : { position: 'fixed', left: 8, bottom: 64, width: POPOVER_SIZE.preferredWidth }
      }
    >
      <div className="ipp-head">
        <span className="ipp-head__title">千问 Image 3.5</span>
        <button type="button" className="ipp-reset" disabled={count === 0} onClick={reset}>
          <RotateCcw size={11} aria-hidden />
          恢复默认
        </button>
      </div>
      <ImageParamFields />
      <p className="ipp-note">作为 agent 出图的默认值；调用里写明的参数优先。没有参考图或要透明底时，连续编辑会跳过。</p>
    </div>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((v) => !v)}
        className={
          'flex h-[27px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border bg-zinc-900/70 px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-50 ' +
          (isOpen
            ? 'border-fuchsia-400/40 text-fuchsia-100'
            : 'border-zinc-700/80 text-zinc-200 hover:border-fuchsia-400/40 hover:text-fuchsia-100')
        }
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={count > 0 ? `出图参数（已设置 ${count} 项）` : '出图参数'}
        title="千问 Image 3.5 出图参数"
      >
        <SlidersHorizontal size={11} aria-hidden className="shrink-0 opacity-80" />
        <span className="font-medium group-data-[c1]/tb:hidden">参数</span>
        {count > 0 ? (
          <span className="rounded bg-fuchsia-500/20 px-1 text-[9px] leading-[14px] text-fuchsia-200">{count}</span>
        ) : null}
      </button>
      {isOpen ? createPortal(popover, document.body) : null}
    </>
  )
}
