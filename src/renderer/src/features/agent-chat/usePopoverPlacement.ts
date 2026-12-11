import { useLayoutEffect, useState, type RefObject } from 'react'
import {
  computeFloatingPopoverPlacement,
  computePopoverPlacement,
  type FloatingPopoverPlacement,
  type PopoverPlacement,
} from './popoverPlacement'

/**
 * 输入框工具条里向上弹出的面板(模型 / 出图渠道)的左右位置。
 *
 * 面板默认 `left-0` 贴着触发按钮左缘,聊天面板被缩窄时会冲出右边界被裁掉。这里在面板打开期间
 * 量一次「输入框(form)边界 + 触发按钮左缘」并随窗口缩放更新,把面板整块夹在输入框内。
 * 没有布局能力(jsdom)时返回 null,调用方回落到各自 CSS 里的默认宽度。
 */
export function usePopoverPlacement(
  rootRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  maxWidth?: number
): PopoverPlacement | null {
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null)

  useLayoutEffect(() => {
    if (!isOpen) return undefined
    const measure = (): void => {
      const root = rootRef.current
      if (!root) return
      const bounds = (root.closest('form') ?? root.parentElement ?? root).getBoundingClientRect()
      setPlacement(
        computePopoverPlacement({
          boundsLeft: bounds.left,
          boundsWidth: bounds.width,
          anchorLeft: root.getBoundingClientRect().left,
          maxWidth
        })
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [isOpen, maxWidth, rootRef])

  return placement
}

/**
 * Portal 浮动弹层定位 Hook：实时测量触发器视口坐标，在上方空间不足时自动翻转向下展开，
 * 并根据可用空间计算 maxHeight 供滚轮列表使用。滚动发生在弹层内部时忽略，避免滚轮抖动。
 */
export function useFloatingPopoverPlacement(
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  options: {
    preferredWidth: number
    preferredHeight: number
    preferredDirection?: 'up' | 'down'
  },
): FloatingPopoverPlacement | null {
  const { preferredWidth, preferredHeight, preferredDirection = 'up' } = options
  const [placement, setPlacement] = useState<FloatingPopoverPlacement | null>(null)

  useLayoutEffect(() => {
    if (!isOpen) {
      setPlacement(null)
      return undefined
    }
    const measure = (): void => {
      const anchor = anchorRef.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      setPlacement(
        computeFloatingPopoverPlacement({
          anchorTop: rect.top,
          anchorBottom: rect.bottom,
          anchorLeft: rect.left,
          anchorWidth: rect.width,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          preferredWidth,
          preferredHeight,
          preferredDirection,
        }),
      )
    }
    const onScroll = (event: Event): void => {
      const target = event.target
      if (target instanceof Node && popoverRef.current?.contains(target)) return
      measure()
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [anchorRef, popoverRef, isOpen, preferredWidth, preferredHeight, preferredDirection])

  return placement
}
