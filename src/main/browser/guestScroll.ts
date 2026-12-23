import type { WebContents } from 'electron'

// Keep the gutter the same size when the thumb appears, including on Windows.
// Limit styling to the viewport, leaving page-owned editors and lists alone.
const style = `
:root { scrollbar-width: auto !important; scrollbar-color: auto !important }
:root::-webkit-scrollbar { width: 8px !important; height: 8px !important; background: transparent !important }
:root::-webkit-scrollbar-button { display: none !important; width: 0 !important; height: 0 !important }
:root::-webkit-scrollbar-track, :root::-webkit-scrollbar-corner { background: transparent !important }
:root::-webkit-scrollbar-thumb {
  background: rgb(128 128 128 / var(--cat-thumb-opacity, 0)) !important; border: 1px solid transparent !important;
  background-clip: padding-box !important; border-radius: 999px !important
}
:root[data-cat-scroll-lock]::-webkit-scrollbar-thumb { background-color: transparent !important }
`

// Runs once per document in an isolated world. Keep the input guard in the
// closure. The data attributes are visual hints only, never authority.
function install(locked: boolean) {
  const world = globalThis as typeof globalThis & { __catScroll?: (value: boolean) => void }
  const root = document.documentElement
  let frame = 0, alpha = 0, target = 0
  const reveal = (show: boolean) => {
    const next = show && !locked ? .68 : 0
    if (next === target && !locked) return
    target = next
    cancelAnimationFrame(frame)
    const start = performance.now(), from = alpha
    const duration = locked || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : show ? 100 : 160
    const paint = () => {
      const t = duration ? Math.min(1, (performance.now() - start) / duration) : 1
      alpha = from + (target - from) * t
      root.style.setProperty('--cat-thumb-opacity', String(alpha))
      if (t < 1) frame = requestAnimationFrame(paint)
    }
    paint()
  }
  const hide = () => reveal(false)
  const prevent = (event: Event) => {
    if (locked) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }
  for (const name of ['wheel', 'touchmove']) {
    window.addEventListener(name, prevent, { capture: true, passive: false })
  }
  window.addEventListener('mousemove', event => {
    if (locked) return
    const edge = event.clientX >= innerWidth - 18 || event.clientY >= innerHeight - 18 ||
      (event.clientX < 18 && getComputedStyle(root).direction === 'rtl')
    reveal(edge)
  }, true)
  window.addEventListener('mouseout', event => { if (!event.relatedTarget) hide() })
  root.addEventListener('mouseleave', hide)
  window.addEventListener('blur', hide)
  world.__catScroll = value => {
    locked = value
    hide()
    root.toggleAttribute('data-cat-scroll-lock', value)
  }
  world.__catScroll(locked)
}

export class GuestScroll {
  private locked = false

  constructor(private wc: WebContents) {
    wc.on('dom-ready', () => {
      void wc.insertCSS(style, { cssOrigin: 'user' }).catch(() => {})
      this.run('(' + install.toString() + ')(' + this.locked + ')')
    })
  }

  setLocked(value: boolean) {
    if (value === this.locked) return
    this.locked = value
    this.run('globalThis.__catScroll?.(' + value + ')')
  }

  private run(code: string) {
    if (!this.wc.isDestroyed()) void this.wc.executeJavaScriptInIsolatedWorld(1043, [{ code }]).catch(() => {})
  }
}
