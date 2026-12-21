import { useEffect, useLayoutEffect, useRef } from 'react'
import { Globe } from 'lucide-react'

export type FileMenuAction =
  | 'open'
  | 'openInBrowser'
  | 'newFile'
  | 'newFolder'
  | 'reveal'
  | 'openTerminal'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'copyPath'
  | 'copyRelativePath'
  | 'rename'
  | 'trash'
  | 'compareSelected'

export interface MenuItemDescriptor {
  id: FileMenuAction
  label: string
  shortcut?: string
  danger?: boolean
  separatorAfter?: boolean
  disabled?: boolean
}

export interface FileContextMenuProps {
  x: number
  y: number
  items: MenuItemDescriptor[]
  onSelect: (action: FileMenuAction) => void
  onClose: () => void
}

export function FileContextMenu({ x, y, items, onSelect, onClose }: FileContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = ref.current!
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + 'px'
    const sync = () => window.dispatchEvent(new Event('workspace:overlay'))
    sync()
    return () => { window.requestAnimationFrame(sync) }
  }, [x, y, items.length])

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('resize', onClose)
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', onClose)
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      role="menu"
      data-workspace-menu=""
      aria-label="File actions"
      style={{ position: 'fixed', left: x, top: y, zIndex: 50000 }}
      className="max-h-[calc(100dvh-16px)] w-60 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[13px] text-zinc-100"
    >
      {items.map((it) => (
        <div key={it.id}>
          <button
            type="button"
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              if (it.disabled) return
              onSelect(it.id)
              onClose()
            }}
            className={
              'flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-1 text-left focus-visible:outline-zinc-300 ' +
              (it.disabled
                ? 'cursor-not-allowed text-zinc-500'
                : it.danger
                  ? 'text-red-300 hover:bg-red-500/15 hover:text-red-200'
                  : 'hover:bg-zinc-700/80')
            }
          >
            <span className="flex items-center gap-2">
              {it.id === 'openInBrowser' && <Globe size={15} aria-hidden />}
              {it.label}
            </span>
            {it.shortcut && (
              <span className="text-xs text-zinc-400">{it.shortcut}</span>
            )}
          </button>
          {it.separatorAfter && <div className="mx-2 my-1 h-px bg-zinc-700" />}
        </div>
      ))}
    </div>
  )
}
