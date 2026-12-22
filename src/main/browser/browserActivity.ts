import type { WebContents } from 'electron'

// This surface is painted inside the guest. A React overlay in the host
// would be behind the native WebContentsView. Keep all work in world 1042.
export function activitySurface(show: boolean): Promise<boolean> | undefined {
  const world = globalThis as typeof globalThis & {
    __catActivity?: { close(stop: boolean): void; move(x: number, y: number): void; press(): void }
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
  const glow = box('position:absolute;inset:0;pointer-events:none')
  // Transparent centre. Soft blue and lilac bands fade inwards at each edge.
  const edge = 'rgb(123 186 249 / .33),rgb(178 169 250 / .17) 48%,transparent'
  const horizontal = '100% clamp(20px,5vh,46px)'
  const vertical = 'clamp(20px,5vw,46px) 100%'
  glow.style.background = [
    'linear-gradient(to bottom,' + edge + ') top/' + horizontal,
    'linear-gradient(to top,' + edge + ') bottom/' + horizontal,
    'linear-gradient(to right,' + edge + ') left/' + vertical,
    'linear-gradient(to left,' + edge + ') right/' + vertical,
  ].join(',')
  glow.style.backgroundRepeat = 'no-repeat'
  const ink = '#26251e', paper = '#ffffff'
  const pill = box('position:absolute;bottom:12px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;max-width:calc(100% - 28px);padding:3px 3px 3px 12px;border-radius:9999px;border:1px solid #e6e5e0;background:' + paper + ';color:' + ink + ';font:400 13px/1.4 system-ui,sans-serif;white-space:nowrap;pointer-events:none')
  const mark = document.createElement('span')
  mark.style.cssText = 'flex:none;width:14px;height:14px;border-radius:50%;background:conic-gradient(#74b6ef,#a999f5,#efb8ca,#99ded8,#74b6ef);mask:radial-gradient(transparent 32%,black 40%)'
  const message = document.createElement('span')
  message.style.cssText = 'overflow:hidden;text-overflow:ellipsis'
  message.textContent = '智能体正在使用浏览器'
  const stop = document.createElement('button')
  stop.type = 'button'
  stop.title = '停止操作并接管网页'
  stop.setAttribute('aria-label', stop.title)
  stop.style.cssText = 'all:unset;display:grid;place-items:center;width:40px;height:40px;flex:none;margin:-6px;cursor:pointer;pointer-events:auto;border-radius:50%;background:radial-gradient(circle,' + ink + ' 48%,transparent 51%)'
  const square = document.createElement('span')
  square.style.cssText = 'background:' + paper + ';width:10px;height:10px;border-radius:2px'
  stop.append(square)
  pill.append(mark, message, stop)
  const pointer = box('position:absolute;top:0;left:0;width:24px;height:22px;pointer-events:none;will-change:transform')
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 22')
  icon.style.cssText = 'display:block;width:100%;height:100%;transform-origin:88% 15%'
  const arrow = document.createElementNS(icon.namespaceURI, 'path')
  arrow.setAttribute('d', 'M3.5 4.6 19.9 2.7Q23 2.4 21.4 5.5L13 18.5Q11.1 21.4 10.2 18.2L8.6 12.3Q8.2 10.8 6.8 10.1L2.8 8.1Q-.3 5.5 3.5 4.6Z')
  arrow.setAttribute('fill', ink)
  arrow.setAttribute('stroke', paper)
  arrow.setAttribute('stroke-width', '2')
  arrow.setAttribute('stroke-linejoin', 'round')
  icon.append(arrow)
  pointer.append(icon)
  pointer.style.transform = 'translate(calc(50vw - 21px),calc(50vh - 3px))'
  document.documentElement.append(surface)
  if (!reduce) {
    surface.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' })
    pill.animate([{ bottom: '4px' }, { bottom: '12px' }], { duration: 250, easing: 'ease-out' })
    glow.animate([{ opacity: .85 }, { opacity: 1 }], { duration: 2200, direction: 'alternate', iterations: Infinity })
    mark.animate([{ transform: 'rotate(360deg)' }], { duration: 3200, iterations: Infinity })
  }
  return new Promise<boolean>(resolve => {
    const close = (takeOver: boolean) => {
      if (world.__catActivity?.close !== close) return
      delete world.__catActivity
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
      move(x, y) {
        const end = 'translate(' + (x - 21) + 'px,' + (y - 3) + 'px)'
        const start = getComputedStyle(pointer).transform
        pointer.style.transform = end
        if (!reduce) pointer.animate([{ transform: start }, { transform: end }],
          { duration: 380, easing: 'cubic-bezier(.2,.7,.2,1)' })
      },
      press() {
        if (!reduce) icon.animate([{ transform: 'scale(1)' }, { transform: 'scale(.78)' },
          { transform: 'scale(1)' }], { duration: 190 })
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
