import { useRef, useState, type CSSProperties } from 'react'

import { CanvasAnchoredPopover } from './CanvasAnchoredPopover'
import { PanelChevronIcon, panelPillStyle } from './panelChrome'

export interface Hy3dModelPickerProps {
  value: string
  onChange: (id: string) => void
  models: ReadonlyArray<{ id: string; label: string; description?: string }>
  disabled?: boolean
}

export function Hy3dModelPicker({
  value,
  onChange,
  models,
  disabled = false,
}: Hy3dModelPickerProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = models.find((item) => item.id === value) ?? models[0]

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        aria-label={`模型：${selected?.label ?? value}`}
        aria-expanded={open}
        data-testid="hy3d-model-picker"
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          setOpen((current) => !current)
        }}
        style={panelPillStyle({ disabled })}
      >

        <span style={TRIGGER_TEXT_STYLE}>{selected?.label ?? value}</span>
        <PanelChevronIcon />
      </button>
      <CanvasAnchoredPopover
        open={open && !disabled}
        anchorRef={rootRef}
        onClose={() => setOpen(false)}
        role="listbox"
        aria-label="3D 模型"
        style={POPOVER_STYLE}
      >
        {models.map((model) => {
          const active = model.id === value
          const bg = getMenuItemBackgrounds(active)
          return (
            <button
              key={model.id}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => {
                onChange(model.id)
                setOpen(false)
              }}
              onMouseEnter={(e) => {
                ;(e.currentTarget as HTMLButtonElement).style.background = bg.hover
              }}
              onMouseLeave={(e) => {
                ;(e.currentTarget as HTMLButtonElement).style.background = bg.base
              }}
              style={menuItemStyle(active)}
            >
              <span style={MENU_TITLE_ROW_STYLE}>
                <span style={MENU_TITLE_STYLE}>{model.label}</span>
                {model.description && <span style={MENU_DESC_STYLE}>{model.description}</span>}
              </span>
            </button>
          )
        })}
      </CanvasAnchoredPopover>
    </div>
  )
}

const TRIGGER_TEXT_STYLE: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const POPOVER_STYLE: CSSProperties = {
  minWidth: 265,
  padding: 6,
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 10,
  background: 'var(--Surface-Panel-background, #262626)',
  boxShadow: '0 12px 34px rgba(0,0,0,0.42)',
}

function getMenuItemBackgrounds(active: boolean) {
  return {
    base: active ? 'rgba(255,255,255,0.12)' : 'transparent',
    hover: active ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.06)',
  }
}

function menuItemStyle(active: boolean): CSSProperties {
  const bg = getMenuItemBackgrounds(active)
  return {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 3,
    border: 'none',
    borderRadius: 8,
    background: bg.base,
    color: active ? '#fff' : 'rgba(255,255,255,0.82)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    padding: '8px 10px',
    textAlign: 'left',
    transition: 'background 120ms ease',
  }
}

const MENU_TITLE_ROW_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
}

const MENU_TITLE_STYLE: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  lineHeight: 1.2,
}

const MENU_DESC_STYLE: CSSProperties = {
  color: 'rgba(255,255,255,0.42)',
  fontSize: 11,
  lineHeight: 1.2,
}
