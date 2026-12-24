/**
 * CanvasAnchoredPopover — 画布浮层弹出菜单（portal 到 document.body）
 *
 * 背景（2026-06-23 修复「节点四角小蓝色方块置顶覆盖菜单」）
 * ================================================================
 * tldraw v5 的 `.tl-canvas` 带 `contain: strict`，自成 stacking context；其内部
 * overlays 层（z-index 500，画选区/缩放手柄的小蓝方块就在这层）排在 HTML shapes
 * 层（z-index 300）之上。节点 floatingPanel 里的 picker 弹层即便写 `z-index: 10000`
 * 也被 shapes 层（300）的 stacking context 框住，仍被 overlays(500) 的缩放手柄盖住，
 * 点击其他菜单项时被小蓝方块挡住。
 *
 * 解法：把弹层 `createPortal` 到 `document.body`（彻底逃出 `.tl-canvas` 的 stacking
 * context），用 `position: fixed` + 锚点 `getBoundingClientRect()` 计算坐标。这与本
 * 仓库既有 `SmartPromptInput` 灯箱预览 portal 到 body 的做法同源。
 *
 * 行为
 * ----
 *  - 默认在 anchor 上方弹出（匹配旧 `bottom: calc(100% + 6px)`），上方空间不足自动翻到下方
 *  - 视口边缘 clamp（左右 / 上下都留 8px 边距）
 *  - 外部点击（pointerdown，不在 anchor 也不在 popover 内）/ Esc → onClose
 *  - 滚动（capture）/ resize 时重新定位
 *  - getBoundingClientRect 返回的是 transform 之后的视口坐标，因此画布缩放下定位依旧准确
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

const VIEWPORT_MARGIN = 8;

export interface CanvasAnchoredPopoverProps {
  open: boolean;
  /** 锚点元素（trigger 按钮或其 wrapper） */
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  /** 弹层视觉样式（宽度 / padding / 背景等）；定位相关属性由本组件覆盖 */
  style?: CSSProperties;
  role?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  /** 优先在 anchor 上方弹出（默认 true） */
  preferAbove?: boolean;
  /** anchor 与 popover 之间的间距（默认 6） */
  gap?: number;
}

interface Position {
  top: number;
  left: number;
}

export function CanvasAnchoredPopover({
  open,
  anchorRef,
  onClose,
  children,
  style,
  role,
  preferAbove = true,
  gap = 6,
  ...rest
}: CanvasAnchoredPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<Position | null>(null);

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (!anchor || !popover) return;
    const anchorRect = anchor.getBoundingClientRect();
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    // 横向：与 anchor 左对齐，右溢出则左移，最后 clamp 到左边距。
    let left = anchorRect.left;
    if (left + width > viewportW - VIEWPORT_MARGIN) {
      left = viewportW - VIEWPORT_MARGIN - width;
    }
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;

    // 纵向：优先上方，空间不足翻下方，再不够则 clamp。
    const aboveTop = anchorRect.top - gap - height;
    const belowTop = anchorRect.bottom + gap;
    let top: number;
    if (preferAbove) {
      top = aboveTop >= VIEWPORT_MARGIN ? aboveTop : belowTop;
    } else {
      top = belowTop + height <= viewportH - VIEWPORT_MARGIN ? belowTop : aboveTop;
    }
    if (top + height > viewportH - VIEWPORT_MARGIN) {
      top = viewportH - VIEWPORT_MARGIN - height;
    }
    if (top < VIEWPORT_MARGIN) top = VIEWPORT_MARGIN;

    setPos({ top, left });
  }, [anchorRef, gap, preferAbove]);

  // 打开后测量并定位（useLayoutEffect 避免首帧错位闪烁）。
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    reposition();
  }, [open, reposition]);

  // 滚动 / resize 重新定位；外部点击 / Esc 关闭。
  useEffect(() => {
    if (!open) return;
    const handleReposition = () => reposition();
    window.addEventListener('scroll', handleReposition, true);
    window.addEventListener('resize', handleReposition);

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      // 嵌套浮层（如 3D 高级设置里的参数胶囊再弹单选列表）也 portal 到 body，
      // 不在本层 DOM 里；点在任何一个画布浮层内部时不关外层，否则内层一开
      // 外层就塌、内层选项跟着卸载，永远点不中。
      if (target instanceof Element && target.closest('[data-canvas-anchored-popover]')) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('scroll', handleReposition, true);
      window.removeEventListener('resize', handleReposition);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, anchorRef, onClose, reposition]);

  if (!open || typeof document === 'undefined') return null;

  const mergedStyle: CSSProperties = {
    ...style,
    position: 'fixed',
    top: pos?.top ?? -9999,
    left: pos?.left ?? -9999,
    // overlays 层在 .tl-canvas 内部 z-index 500；portal 到 body 后用一个高值压住
    // 所有画布层（含 .tl-canvas-blocker 10000 与 UI 层 300）。
    zIndex: 2_000_000,
    visibility: pos ? 'visible' : 'hidden',
  };

  return createPortal(
    <div
      ref={popoverRef}
      data-canvas-anchored-popover=""
      role={role}
      aria-label={rest['aria-label']}
      data-testid={rest['data-testid']}
      style={mergedStyle}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}
