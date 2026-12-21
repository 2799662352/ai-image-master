import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'

// Some pages leave their dialogs mounted when hidden. They must not
// intercept tab shortcuts in the foreground workspace.
export function workspaceDialogVisible() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],dialog[open]'))
    .some(el => !el.closest('[hidden],[aria-hidden="true"]') &&
      (el.checkVisibility?.({ visibilityProperty: true }) ?? getComputedStyle(el).display !== 'none'))
}

export type MenuAction = {
  label: string
  run: () => void
  detail?: string
  icon?: ReactNode
  hint?: string
  disabled?: boolean
  divider?: boolean
}

export type MenuAnchor = { x: number; y: number; trigger: HTMLElement }
export function anchorAt(button: HTMLElement): MenuAnchor {
  const rect = button.getBoundingClientRect()
  return { x: rect.right, y: rect.bottom + 4, trigger: button }
}

export function WorkspaceMenu({ anchor, label, placeholder, rows, close }: {
  anchor: MenuAnchor
  label: string
  placeholder?: string
  rows: (query: string) => MenuAction[]
  close: () => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const actions = rows(query.trim())
  const selected = actions[index] && !actions[index].disabled ? index : actions.findIndex(a => !a.disabled)
  const dismiss = () => { close(); anchor.trigger.focus({ preventScroll: true }) }
  useLayoutEffect(() => {
    const el = root.current!
    el.style.left = Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, anchor.x - el.offsetWidth)) + 'px'
    const focus = el.querySelector('input') ?? el
    focus.focus({ preventScroll: true })
    // A native WebContentsView paints above the renderer even at a higher z-index.
    return () => { window.requestAnimationFrame(() => window.dispatchEvent(new Event('workspace:overlay'))) }
  }, [anchor])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !anchor.trigger.contains(e.target as Node)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', close)
    }
  }, [anchor, close])
  useLayoutEffect(() => {
    const el = root.current!
    el.style.top = Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, anchor.y)) + 'px'
    el.querySelector('[role="listbox"]')?.scrollTo?.(0, 0)
    window.dispatchEvent(new Event('workspace:overlay'))
  }, [anchor, query])
  function choose(item?: MenuAction) {
    if (!item || item.disabled) return
    close()
    item.run()
  }
  return <div ref={root} role="dialog" aria-label={label} tabIndex={-1}
    className="fixed z-[50000] flex max-h-[min(440px,calc(100dvh-16px))] max-w-[calc(100vw-16px)] flex-col rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[13px] text-zinc-100 outline-none"
    style={{ width: placeholder ? 328 : 244 }}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); dismiss(); return }
      if (e.key === 'Enter') { e.preventDefault(); choose(actions[selected]); return }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key) || selected < 0) return
      e.preventDefault()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      let next = selected
      do { next = (next + delta + actions.length) % actions.length } while (actions[next].disabled)
      setIndex(next)
      document.getElementById(id + next)?.scrollIntoView?.({ block: 'nearest' })
    }}>
    {placeholder ? <label className="mb-1 flex h-11 shrink-0 items-center gap-2 border-b border-zinc-700 px-3 text-zinc-400">
      <Search size={16} />
      <input role="combobox" aria-label={label} aria-controls={id} aria-expanded aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? id + selected : undefined} autoComplete="off" spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 outline-none placeholder:text-zinc-400"
        value={query} placeholder={placeholder} onChange={e => { setIndex(0); setQuery(e.target.value) }} />
    </label> : <div className="truncate px-3 py-2 text-xs text-zinc-400" title={label}>{label}</div>}
    <div id={id} role={placeholder ? 'listbox' : 'menu'} aria-label={label} className="min-h-0 overflow-auto"
      aria-activedescendant={!placeholder && selected >= 0 ? id + selected : undefined}>
      {!actions.length && <p className="px-3 py-4 text-zinc-400">没有匹配项</p>}
      {actions.map((row, i) => <div key={i} role="presentation"
        className={row.divider ? 'mt-1 border-t border-zinc-700 pt-1' : undefined}>
        <button type="button" tabIndex={-1} role={placeholder ? 'option' : 'menuitem'} id={id + i}
          aria-selected={placeholder ? i === selected : undefined} disabled={row.disabled}
          aria-label={row.label} title={row.detail || row.label} onPointerMove={() => !row.disabled && setIndex(i)}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(row)}
          className={'flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left disabled:opacity-40 ' +
            (i === selected ? 'bg-zinc-700/80 text-white' : 'text-zinc-200')}>
          <span className="flex w-4 shrink-0 justify-center text-zinc-300">{row.icon}</span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {row.label}
            {row.detail && <span className="mt-0.5 block text-xs text-zinc-400">{row.detail}</span>}
          </span>
          {row.hint && <span className="shrink-0 text-xs text-zinc-300">{row.hint}</span>}
        </button>
      </div>)}
    </div>
  </div>
}
