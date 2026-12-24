/**
 * panelChrome — 画布节点「浮动控制面板」底部参数行的共用样式与图标。
 *
 * 真源是视频节点(VideoControlPanel)：行容器、胶囊按钮、白色圆形发送按钮、
 * 费用小字，原先都是视频面板里的私有常量。图片 / 音频面板各自又写了一份
 * 32px、10px 圆角、带描边的另一套，同一个画布里三种节点的底栏长得不一样。
 *
 * 现在三者共用这一份：
 *  - 视频面板 import 这里的常量(取值与抽出之前逐字相同，视频外观零变化)；
 *  - 图片 / 音频的模型、比例、数量、风格、预设、相机、发送按钮都从这里取几何；
 *  - 以后新增节点类型的底栏，直接用这里的常量，不要再写第四套。
 *
 * 只放「长相」，不放行为：点击、冷却、禁用原因这些仍由各面板 / 组件自己管。
 */
import type { CSSProperties } from 'react';

/**
 * 视频 / 图片 / 音频节点浮动控制面板的统一宽度(px)。
 * 原先视频 720、图片 560、音频跟随节点宽(≥420)，同一画布里三种面板宽窄不一，
 * 参数胶囊在窄面板里更早折行。
 */
export const MEDIA_PANEL_FLOATING_WIDTH = 720;

/** 底栏整行：左边参数胶囊(可换行)，右边发送区贴最后一排底部。 */
export const PANEL_ROW_STYLE: CSSProperties = {
  display: 'flex',
  // 左侧胶囊组可换行，顶层用 flex-end 让发送 / 字号组始终贴在最后一排那一行的底部，
  // 避免左组折成两排时右组悬在中间。
  alignItems: 'flex-end',
  justifyContent: 'space-between',
  gap: 6,
  paddingTop: 4,
  minWidth: 0,
  flexWrap: 'nowrap',
};

/** 左侧参数胶囊组：自动换行(不横向滚动)，行距拉开。 */
export const PANEL_ROW_LEFT_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  rowGap: 6,
  flexWrap: 'wrap',
  minWidth: 0,
};

/** 右侧发送区：不换行、不收缩，发送按钮固定在最右。 */
export const PANEL_ROW_RIGHT_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  flexWrap: 'nowrap',
  flexShrink: 0,
};

/** 参数胶囊：28px 高、6px 圆角、透明底，无描边(描边位保留透明，选中态才显色)。 */
export const PANEL_PILL_STYLE: CSSProperties = {
  display: 'inline-flex',
  height: 28,
  alignItems: 'center',
  gap: 4,
  flexShrink: 0,
  borderRadius: 6,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'transparent',
  background: 'transparent',
  color: 'rgba(255,255,255,0.86)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 12,
  padding: '0 6px',
  whiteSpace: 'nowrap',
};

/** 选中 / 已设置的胶囊：只换描边与字色，几何不变(不让行宽跳)。 */
export const PANEL_PILL_ACTIVE_STYLE: CSSProperties = {
  borderColor: 'rgba(96,165,250,0.38)',
  color: '#93c5fd',
};

export interface PanelPillOptions {
  /** 已选 / 已启用：描边与字色提亮。 */
  active?: boolean;
  disabled?: boolean;
}

/** 取一颗胶囊的样式：基础几何 + 可选的选中态 + 可选的禁用态。 */
export function panelPillStyle({ active = false, disabled = false }: PanelPillOptions = {}): CSSProperties {
  return {
    ...PANEL_PILL_STYLE,
    ...(active ? PANEL_PILL_ACTIVE_STYLE : null),
    ...(disabled ? { opacity: 0.55, cursor: 'not-allowed' } : null),
  };
}

/** 费用小字：贴在发送按钮左边，不抢视觉。 */
export const PANEL_COST_PILL_STYLE: CSSProperties = {
  display: 'inline-flex',
  height: 28,
  alignItems: 'center',
  gap: 4,
  flexShrink: 0,
  color: 'rgba(255,255,255,0.82)',
  fontFamily: 'inherit',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
  padding: '0 4px',
  whiteSpace: 'nowrap',
};

/** 发送按钮：28px 白色圆形，黑色向上箭头。 */
export const PANEL_SEND_BUTTON_STYLE: CSSProperties = {
  display: 'inline-flex',
  width: 28,
  height: 28,
  alignItems: 'center',
  justifyContent: 'center',
  border: 'none',
  borderRadius: '50%',
  background: '#f7f7f7',
  color: '#111',
  cursor: 'pointer',
  flexShrink: 0,
};

/** 胶囊右侧的下拉小箭头。 */
export function PanelChevronIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** 发送按钮里的向上箭头。 */
export function PanelSendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  );
}
