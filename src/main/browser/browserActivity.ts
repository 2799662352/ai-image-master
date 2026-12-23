import type { WebContents } from 'electron'

// Standalone in guest world 1042. The host's React tree sits below Chromium.
// Use a closed shadow root so page styles cannot reach the chrome inside it.
export function activitySurface(show: boolean): Promise<boolean> | undefined {
  const world = globalThis as typeof globalThis & {
    __catActivity?: {
      close(stop: boolean): void
      stopAt(x: number, y: number): void
      hit(x: number, y: number): Element | null
      move(x: number, y: number, label: string): void
      scroll(direction: string): void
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
  // Widen the pastel perimeter while keeping the centre completely clear.
  const depth = 'clamp(41px,9.9vmin,77px)'
  const fade = 'black 0%,rgb(0 0 0 / .98) 24%,rgb(0 0 0 / .69) 54%,rgb(0 0 0 / .22) 83%,transparent'
  const glow = box('position:absolute;inset:0;pointer-events:none')
  glow.style.mask = [
    'linear-gradient(to bottom,' + fade + ') top/100% ' + depth,
    'linear-gradient(to top,' + fade + ') bottom/100% ' + depth,
    'linear-gradient(to right,' + fade + ') left/' + depth + ' 100%',
    'linear-gradient(to left,' + fade + ') right/' + depth + ' 100%',
  ].map(layer => layer + ' no-repeat').join(',')
  glow.style.background = 'rgb(255 160 174 / .23)'
  const wash = document.createElement('div')
  wash.style.cssText = 'position:absolute;inset:0;background:rgb(179 155 224 / .26)'
  const blue = 'rgb(104 205 247 / .29)'
  wash.style.backgroundImage = [
    'radial-gradient(ellipse 25% 9% at 46% 0%,' + blue + ',transparent)',
    'radial-gradient(ellipse 28% 10% at 30% 100%,' + blue + ',transparent)',
    'radial-gradient(ellipse 8% 29% at 0% 52%,' + blue + ',transparent)',
    'radial-gradient(ellipse 8% 29% at 100% 44%,' + blue + ',transparent)',
  ].join(',')
  glow.append(wash)
  // Leave enough space in each gradient image for the sweep so its
  // natural repeat edge never crosses a visible corner.
  wash.style.backgroundSize = '180% 100%,180% 100%,100% 180%,100% 180%'
  wash.style.backgroundRepeat = 'no-repeat'
  wash.style.backgroundPosition = '-37vw 0,-27vw 0,0 -42vh,0 -38vh'
  if (!reduce) {
    glow.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 80 })
    wash.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 50, delay: 68, fill: 'backwards' })
    wash.animate([
      { backgroundPosition: wash.style.backgroundPosition },
      { backgroundPosition: '-12vw 0,-2vw 0,0 -66vh,0 -10vh' },
    ], { duration: 5400, direction: 'alternate', easing: 'ease-in-out', iterations: Infinity })
  }
  glow.animate([{ backgroundColor: 'rgb(255 160 174 / .23)' }, { backgroundColor: 'transparent' }],
    { duration: reduce ? 0 : 50, delay: reduce ? 0 : 68, fill: 'forwards' })

  const ink = '#26251e', paper = '#ffffff'
  const font = '400 12px/1.4 system-ui,"Microsoft YaHei",sans-serif'
  const pill = box('position:absolute;bottom:10px;left:50%;display:flex;align-items:center;gap:9px;box-sizing:border-box;height:31px;max-width:calc(100vw - 16px);padding:0 3px 0 10px;border-radius:9999px;border:1px solid rgb(38 37 30 / .1);background:rgb(255 255 255 / .94);color:' + ink + ';font:' + font + ';white-space:nowrap;pointer-events:none;transform-origin:bottom center')
  // Reuse a small inline favicon when available.
  // Never add a cross-site image request for browser decoration.
  const mark = document.createElement('span')
  mark.style.cssText = 'flex:none;width:11px;height:11px;border-radius:50%;background:conic-gradient(from 45deg,#3984ed 0 28%,#39a96b 28% 51%,#f9bb31 51% 66%,#ef6159 66% 100%);mask:radial-gradient(transparent 37%,black 45%)'
  const favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon" i]')
  if (favicon?.href && favicon.href.startsWith('data:image/') && favicon.href.length < 32768) {
    const img = document.createElement('img')
    img.alt = ''
    img.style.cssText = 'width:11px;height:11px;display:block;object-fit:contain'
    img.onload = () => {
      mark.style.background = 'none'
      mark.style.mask = 'none'
      mark.append(img)
    }
    img.src = favicon.href
  }
  const message = document.createElement('span')
  message.style.cssText = 'overflow:hidden;text-overflow:ellipsis;-webkit-font-smoothing:antialiased'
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
  arrow.setAttribute('d', 'M9.8 4 Q13 -1.6 16.2 4 L24 19.1 C25.9 23 23.4 25.6 19.4 23.7 L15.6 21.9 Q13 20.6 10.4 21.9 L6.6 23.7 C2.6 25.6 .1 23 2 19.1Z')
  arrow.setAttribute('fill', ink)
  arrow.setAttribute('stroke', paper)
  arrow.setAttribute('stroke-width', '2.5')
  arrow.setAttribute('stroke-linejoin', 'round')
  // Soft outer contrast keeps the white keyline legible on white pages.
  const rim = arrow.cloneNode() as SVGPathElement
  rim.setAttribute('stroke', 'rgb(38 37 30 / .09)')
  rim.setAttribute('stroke-width', '4')
  icon.append(rim, arrow)
  pointer.append(icon)
  const hint = box('position:absolute;top:0;left:0;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:isolate;background:' + paper + ';color:' + ink + ';border:1px solid #e6e5e0;border-radius:6px;padding:4px 8px;font:' + font + ';pointer-events:none;transform-origin:0 0')
  hint.hidden = true
  document.documentElement.append(surface)
  let scale = 1
  let angle = 57
  let x = innerWidth / 2, y = innerHeight / 2
  let moving: Animation[] = []
  let hideHint = 0
  let lastTarget: { x: number; y: number } | undefined
  let hintWidth = 0, hintHeight = 0
  const paint = () => {
    pointer.style.transform = 'translate(' + x + 'px,' + y + 'px) rotate(' + angle + 'deg) scale(' + scale + ')'
    if (hint.hidden) return
    const left = Math.max(4, Math.min(x + 6 * scale, innerWidth - hintWidth - 2))
    const offset = (30 + 11 * Math.cos(angle * Math.PI / 180)) * scale
    const top = y + offset + hintHeight < innerHeight - 5
      ? y + offset : y - 22 * scale - hintHeight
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
    // Keep the stop target reachable without obscuring a bottom-row action.
    const nearBottom = lastTarget && lastTarget.y > innerHeight - 60 &&
      Math.abs(lastTarget.x - innerWidth / 2) < pill.offsetWidth * scale / 2 + 24
    pill.style.bottom = nearBottom ? 'auto' : '10px'
    pill.style.top = nearBottom ? '10px' : 'auto'
    pill.style.transformOrigin = nearBottom ? 'top center' : 'bottom center'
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
      for (const animation of moving) animation.cancel()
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
      stopAt(x, y) {
        const box = stop.getBoundingClientRect()
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) close(true)
      },
      hit(x, y) {
        const top = document.elementFromPoint(x, y)
        return top === surface ? document.elementsFromPoint(x, y).find(el => el !== surface) ?? null : top
      },
      scroll(direction) {
        const dx = direction === 'left' ? -1 : direction === 'right' ? 1 : 0
        const dy = direction === 'up' ? -1 : direction === 'down' ? 1 : 0
        const step = (value: number, extent: number, delta: number) => {
          const next = value + delta * Math.min(120, extent * .18)
          return next < extent * .12 || next > extent * .88 ? extent * (.5 + delta * .07) : next
        }
        this.move(step(x, innerWidth, dx), step(y, innerHeight, dy), 'Scroll ' + direction)
      },
      move(tx, ty, label) {
        if (moving[0]?.playState === 'running') {
          // A second action may arrive mid-scroll. Start at the rendered tip.
          const matrix = new DOMMatrixReadOnly(getComputedStyle(pointer).transform)
          x = matrix.e
          y = matrix.f
          angle = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
        }
        for (const animation of moving) animation.cancel()
        clearTimeout(hideHint)
        lastTarget = { x: tx, y: ty }
        hint.textContent = label
        hint.hidden = false
        layout()
        hideHint = window.setTimeout(() => {
          hint.hidden = true
          lastTarget = undefined
          layout()
        }, 2300)
        const sx = x, sy = y
        const dx = tx - sx, dy = ty - sy
        const length = Math.hypot(dx, dy)
        const duration = Math.min(690, 370 + length * .68)
        // Bend towards the longer axis. The tip follows the tangent of the
        // path, then settles into the target. Only the tip is the hotspot.
        const cx = sx + dx * .97, cy = sy + dy * .15
        // Use a compositor animation for motion. A just-resumed guest can
        // paint at a lower frame rate than the host during its first frames.
        const frames: Keyframe[] = [], labels: Keyframe[] = []
        const samples = reduce || length < 3 ? 1 : 42
        for (let index = 0; index <= samples; index++) {
          const elapsed = index / samples
          const t = elapsed * elapsed * (3 - 2 * elapsed)
          const u = 1 - t
          x = u * u * sx + 2 * u * t * cx + t * t * tx
          y = u * u * sy + 2 * u * t * cy + t * t * ty
          if (length > 3) {
            const heading = Math.atan2(u * (cx - sx) + t * (tx - cx), u * (sy - cy) + t * (cy - ty)) * 180 / Math.PI
            angle += (((heading - angle) % 360 + 540) % 360 - 180) * Math.min(1, t * 3)
          }
          paint()
          frames.push({ transform: pointer.style.transform })
          labels.push({ transform: hint.style.transform })
        }
        moving = samples > 1 ? [pointer.animate(frames, { duration, fill: 'backwards' }), hint.animate(labels, { duration, fill: 'backwards' })] : []
      },
      press() {
        // A newly woken renderer may have skipped some compositor frames.
        // Snap to the validated tip before showing contact feedback.
        for (const animation of moving) animation.cancel()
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

  stopAt(x: number, y: number) {
    if (!this.visible || this.wc.isDestroyed()) return
    const zoom = this.wc.getZoomFactor()
    void this.wc.executeJavaScriptInIsolatedWorld(1042, [{
      code: 'globalThis.__catActivity?.stopAt(' + Number(x / zoom) + ',' + Number(y / zoom) + ')',
    }]).catch(() => {})
  }

  move(x: number, y: number, label: string) {
    if (!this.visible || this.wc.isDestroyed()) return
    void this.wc.executeJavaScriptInIsolatedWorld(1042, [{
      code: 'globalThis.__catActivity?.move(...' + JSON.stringify([x, y, label]) + ')',
    }]).catch(() => {})
  }

  scroll(direction: string) {
    if (!this.visible || this.wc.isDestroyed()) return
    void this.wc.executeJavaScriptInIsolatedWorld(1042, [{
      code: 'globalThis.__catActivity?.scroll(' + JSON.stringify(direction) + ')',
    }]).catch(() => {})
  }

  press() {
    if (!this.visible || this.wc.isDestroyed()) return
    void this.wc.executeJavaScriptInIsolatedWorld(1042, [{ code: 'globalThis.__catActivity?.press()' }]).catch(() => {})
  }

  isActive() { return this.visible }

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
