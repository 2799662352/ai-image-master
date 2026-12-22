import type { WebContents } from 'electron'

// Standalone in guest world 1042. The host's React tree sits below Chromium.
// Use a closed shadow root so page styles cannot reach the chrome inside it.
export function activitySurface(show: boolean): Promise<boolean> | undefined {
  const world = globalThis as typeof globalThis & {
    __catActivity?: {
      close(stop: boolean): void
      move(x: number, y: number, label: string): void
      press(): void
    }
  }
  world.__catActivity?.close(false)
  if (!show || document.hidden || !document.body) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  const surface = document.createElement('aside')
  surface.setAttribute('aria-label', '智能体浏览器操作')
  surface.style.cssText = 'all:initial;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;overflow:hidden;contain:strict'
  const shadow = surface.attachShadow({ mode: 'closed' })
  const box = (style: string) => {
    const el = document.createElement('div')
    el.style.cssText = style
    shadow.append(el)
    return el
  }
  // The reference at 756 × 602 has a 44px falloff. The corners are lilac,
  // not four superimposed, opaque blue bands. Mask the perimeter only once.
  const depth = 'clamp(32px,7.5vmin,64px)'
  const fade = 'black 0%,rgb(0 0 0 / .94) 24%,rgb(0 0 0 / .64) 54%,rgb(0 0 0 / .18) 83%,transparent'
  const glow = box('position:absolute;inset:0;pointer-events:none')
  glow.style.mask = [
    'linear-gradient(to bottom,' + fade + ') top/100% ' + depth,
    'linear-gradient(to top,' + fade + ') bottom/100% ' + depth,
    'linear-gradient(to right,' + fade + ') left/' + depth + ' 100%',
    'linear-gradient(to left,' + fade + ') right/' + depth + ' 100%',
  ].map(layer => layer + ' no-repeat').join(',')
  glow.style.background = 'rgb(255 160 174 / .23)'
  const wash = document.createElement('div')
  wash.style.cssText = 'position:absolute;inset:0;background:rgb(185 158 237 / .23)'
  const blue = 'rgb(109 189 255 / .21)'
  wash.style.backgroundImage = [
    'radial-gradient(ellipse 45% 9% at 45% 0%,' + blue + ',transparent)',
    'radial-gradient(ellipse 50% 10% at 26% 100%,' + blue + ',transparent)',
    'radial-gradient(ellipse 8% 51% at 0% 52%,' + blue + ',transparent)',
    'radial-gradient(ellipse 8% 51% at 100% 44%,' + blue + ',transparent)',
  ].join(',')
  glow.append(wash)
  wash.style.backgroundSize = '100% 100%'
  if (!reduce) {
    glow.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 80 })
    wash.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 50, delay: 68, fill: 'backwards' })
    wash.animate([
      { backgroundPosition: '0 0,0 0,0 0,0 0' },
      { backgroundPosition: '25vw 0,38vw 0,0 -24vh,0 28vh' },
    ], { duration: 5400, direction: 'alternate', easing: 'ease-in-out', iterations: Infinity })
  }
  glow.animate([{ backgroundColor: 'rgb(255 160 174 / .23)' }, { backgroundColor: 'transparent' }],
    { duration: reduce ? 0 : 50, delay: reduce ? 0 : 68, fill: 'forwards' })

  const ink = '#26251e', paper = '#ffffff'
  const font = '400 12px/1.4 system-ui,"Microsoft YaHei",sans-serif'
  const pill = box('position:absolute;bottom:10px;left:50%;display:flex;align-items:center;gap:7px;box-sizing:border-box;height:30px;max-width:calc(100vw - 16px);padding:0 3px 0 10px;border-radius:9999px;border:1px solid rgb(38 37 30 / .1);background:rgb(255 255 255 / .94);color:' + ink + ';font:' + font + ';white-space:nowrap;pointer-events:none;transform-origin:bottom center')
  const mark = document.createElement('span')
  mark.style.cssText = 'flex:none;width:11px;height:11px;border-radius:50%;background:conic-gradient(from 45deg,#3984ed 0 28%,#39a96b 28% 51%,#f9bb31 51% 66%,#ef6159 66% 100%);mask:radial-gradient(transparent 37%,black 45%)'
  const message = document.createElement('span')
  message.style.cssText = 'overflow:hidden;text-overflow:ellipsis'
  message.textContent = '智能体正在使用浏览器'
  message.setAttribute('role', 'status')
  const stop = document.createElement('button')
  stop.type = 'button'
  stop.title = '停止操作并接管网页'
  stop.setAttribute('aria-label', stop.title)
  stop.style.cssText = 'all:unset;display:grid;place-items:center;flex:none;cursor:pointer;pointer-events:auto;border-radius:50%;outline-offset:1px'
  const circle = document.createElement('span')
  circle.style.cssText = 'width:23px;height:23px;border-radius:50%;display:grid;place-items:center;background:' + ink
  const square = document.createElement('span')
  square.style.cssText = 'background:' + paper + ';width:8px;height:8px;border-radius:1px'
  circle.append(square)
  stop.append(circle)
  stop.onfocus = () => { stop.style.outline = '2px solid Highlight' }
  stop.onblur = () => { stop.style.outline = '' }
  pill.append(mark, message, stop)

  const pointer = box('position:absolute;top:0;left:0;width:26px;height:26px;pointer-events:none;transform-origin:0 0;will-change:transform')
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 26 26')
  icon.style.cssText = 'display:block;width:100%;height:100%;transform:translate(-13px,-2px);overflow:visible'
  const arrow = document.createElementNS(icon.namespaceURI, 'path')
  arrow.setAttribute('d', 'M10.5 3.7 Q13 -1.6 15.5 3.7 L24 20 Q25.8 24.8 21 23.3 L15.2 20.8 Q13 19.7 10.8 20.8 L5 23.3 Q.2 24.8 2 20Z')
  arrow.setAttribute('fill', ink)
  arrow.setAttribute('stroke', paper)
  arrow.setAttribute('stroke-width', '2.5')
  arrow.setAttribute('stroke-linejoin', 'round')
  icon.append(arrow)
  pointer.append(icon)
  const hint = box('position:absolute;top:0;left:0;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:isolate;background:' + paper + ';color:' + ink + ';border:1px solid #e6e5e0;border-radius:6px;padding:4px 8px;font:' + font + ';pointer-events:none;transform-origin:0 0')
  hint.hidden = true
  document.documentElement.append(surface)
  let scale = 1
  let angle = 58
  let x = innerWidth / 2, y = innerHeight / 2
  let moving = 0, hideHint = 0
  let hintWidth = 0, hintHeight = 0
  const paint = () => {
    pointer.style.transform = 'translate(' + x + 'px,' + y + 'px) rotate(' + angle + 'deg) scale(' + scale + ')'
    if (hint.hidden) return
    const left = Math.max(4, Math.min(x + 6 * scale, innerWidth - hintWidth - 4))
    const top = y + 30 * scale + hintHeight < innerHeight - 5
      ? y + 30 * scale : y - 22 * scale - hintHeight
    hint.style.transform = 'translate(' + left + 'px,' + Math.max(4, top) + 'px) scale(' + scale + ')'
  }
  const layout = () => {
    // Keep the reference proportions at video scale and a 40px hit target.
    scale = Math.max(.76, Math.min(1, innerWidth / 995))
    pill.style.transform = 'translateX(-50%) scale(' + scale + ')'
    const size = 40 / scale
    stop.style.width = stop.style.height = size + 'px'
    stop.style.margin = (23 - size) / 2 + 'px'
    hint.style.maxWidth = Math.min(260, (innerWidth - 12) / scale) + 'px'
    hintWidth = hint.offsetWidth * scale
    hintHeight = hint.offsetHeight * scale
    x = Math.min(x, innerWidth - 2)
    y = Math.min(y, innerHeight - 2)
    paint()
  }
  layout()
  window.addEventListener('resize', layout)
  if (!reduce) {
    pill.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 130, easing: 'ease-out' })
    pointer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 45, delay: 75, fill: 'backwards' })
  }
  return new Promise<boolean>(resolve => {
    const close = (takeOver: boolean) => {
      if (world.__catActivity?.close !== close) return
      delete world.__catActivity
      cancelAnimationFrame(moving)
      clearTimeout(hideHint)
      window.removeEventListener('resize', layout)
      surface.remove()
      resolve(takeOver)
    }
    stop.addEventListener('click', e => {
      if (!e.isTrusted) return
      e.preventDefault()
      e.stopPropagation()
      close(true)
    })
    world.__catActivity = {
      close,
      move(tx, ty, label) {
        cancelAnimationFrame(moving)
        clearTimeout(hideHint)
        hint.textContent = label
        hint.hidden = false
        layout()
        hideHint = window.setTimeout(() => { hint.hidden = true }, 2300)
        const sx = x, sy = y
        const dx = tx - sx, dy = ty - sy
        const length = Math.hypot(dx, dy)
        const duration = Math.min(530, 220 + length * .59)
        // Bend towards the longer axis. The tip follows the tangent of the
        // path, then settles into the target. Only the tip is the hotspot.
        const cx = sx + dx * .87, cy = sy + dy * .15
        const start = performance.now()
        const tick = (time: number) => {
          const elapsed = Math.max(0, (time - start) / duration)
          const t = 1 - Math.pow(1 - Math.min(1, elapsed), 2.4)
          const u = 1 - t
          x = u*u*sx + 2*u*t*cx + t*t*tx
          y = u*u*sy + 2*u*t*cy + t*t*ty
          if (length > 3) {
            const heading = Math.atan2(u*(cx-sx) + t*(tx-cx), u*(sy-cy) + t*(cy-ty)) * 180 / Math.PI
            angle += (((heading - angle) % 360 + 540) % 360 - 180) * Math.min(1, t * 3)
          }
          paint()
          if (elapsed < 1) moving = requestAnimationFrame(tick)
        }
        if (reduce || length < 3) tick(start + duration)
        else moving = requestAnimationFrame(tick)
      },
      press() {
        if (!reduce) icon.animate([{ scale: '1' }, { scale: '.8' }, { scale: '1' }],
          { duration: 170, easing: 'ease-out' })
      },
    }
  })
}

export class BrowserActivity {
  private sequence = 0
  private visible = false

  constructor(private wc: WebContents, private takeOver: () => void) {}

  set(show: boolean) {
    if (this.visible === show || this.wc.isDestroyed()) return
    this.visible = show
    const seq = ++this.sequence
    void this.wc.executeJavaScriptInIsolatedWorld(1042, [{
      code: '(' + activitySurface.toString() + ')(' + show + ')',
    }]).then(stop => {
      if (seq !== this.sequence) return
      this.visible = false
      if (stop === true) this.takeOver()
    }, () => { if (seq === this.sequence) this.visible = false })
  }
}
