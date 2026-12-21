import type { WebContents } from 'electron'
import type { BrowserElement, HitArea, TargetMap } from '../../shared/agentBrowser'

type Operation = 'annotate' | 'snapshot' | 'preview' | 'check' | 'arm' | 'result' | 'clear'
type Input = { operation: Operation; snapshotId?: string; target?: string; zoom?: number }
type Entry = { node: HTMLElement; item: BrowserElement; url?: string; path: string; hit: Element }
type Frame = {
  id: string; viewport: string; entries: Map<string, Entry>
  highlight?: Animation; cursor?: HTMLElement; cancel?: () => void; received?: boolean
}
type Observation = {
  areas?: HitArea[]; elements?: BrowserElement[]; clipped?: boolean
  item?: BrowserElement; destination?: string; observedState?: string
  point?: { x: number; y: number }
}

// Runs as a standalone function. Only the isolated world retains actual DOM
// references. Neither the page nor the model supplies code or a selector.
export function inspectElements({ operation, snapshotId, target, zoom }: Input): Observation | undefined {
  const world = globalThis as typeof globalThis & { __catFrame?: Frame }
  const frame = world.__catFrame
  if (operation === 'clear' || operation === 'snapshot') {
    if (operation === 'clear' && frame?.id !== snapshotId) return
    frame?.cursor?.remove()
    frame?.highlight?.cancel()
    frame?.cancel?.()
    delete world.__catFrame
    if (operation === 'clear') return
  }
  if (!document.body || document.hidden || document.designMode === 'on' || !innerWidth || !innerHeight) return
  const excluded = 'form,input,textarea,select,option,fieldset,label,iframe,object,embed,canvas,video,audio,' +
    'script,style,template,noscript,[hidden],[inert],[contenteditable],[data-private],[aria-hidden="true" i],' +
    '[role="textbox"],[role="searchbox"],[role="combobox"],[role="slider"],[role="spinbutton"]'
  const control = 'a[href],button,summary,[role="button"],[role="tab"]'
  const selector = control + ',h1,h2,h3,h4,h5,h6,p,pre,code,li,img,blockquote,figcaption,th,td,dt,dd,div,span'
  const w = innerWidth, h = innerHeight
  const viewport = JSON.stringify([location.href, w, h, scrollX, scrollY, devicePixelRatio, window.visualViewport?.scale])
  if (operation !== 'annotate' && (window.visualViewport?.scale ?? 1) !== 1) return
  const visible = (el: Element) => !el.closest(excluded) &&
    (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  const pathOf = (node: Element) => {
    const parts: string[] = []
    for (let n: Element | null = node; n && n !== document.body && parts.length < 6; n = n.parentElement) {
      let i = 1
      let scanned = 0
      for (let s = n.previousElementSibling; s && scanned++ < 1200; s = s.previousElementSibling) {
        if (s.localName === n.localName) i++
      }
      const tag = /^[a-z][a-z0-9]{0,20}$/.test(n.localName) ? n.localName : '*'
      parts.unshift(tag + (i > 1 ? ':nth-of-type(' + i + ')' : ''))
    }
    return parts.join(' > ').slice(-160)
  }
  // Use rendered, hit-tested text only. Never copy arbitrary attributes,
  // hidden descendants, field values, URLs, ids, classes or raw outerHTML.
  let checks = 0
  const budget = 12000
  const labelOf = (node: Element) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let label = '', count = 0
    for (let t = walker.nextNode(); t && count++ < 32 && label.length < 80; t = walker.nextNode()) {
      const parent = t.parentElement
      if (!parent || !visible(parent)) continue
      const css = getComputedStyle(parent)
      const mask = css.getPropertyValue('-webkit-text-security')
      if ((mask && mask !== 'none') || css.fontSize === '0px' ||
        [css.color, css.webkitTextFillColor].some(c => c === 'transparent' || /^rgba\(.*?, 0\)$/.test(c))) continue
      const text = t as Text
      if (text.length > (operation === 'annotate' ? 65536 : 256)) continue
      // Skip entire offscreen ranges (especially scrolled <pre> documents).
      // A visible parent alone never makes any of its characters visible.
      let run = ''
      const collect = (start: number, end: number) => {
        if (end <= start || label.length + run.length >= 80 || ++checks > budget) return
        range.setStart(text, start)
        range.setEnd(text, end)
        const b = range.getBoundingClientRect()
        if (!b.width || !b.height || b.bottom <= 0 || b.top >= h || b.right <= 0 || b.left >= w) return
        if (end - start > 1) {
          const mid = (start + end) >>> 1
          collect(start, mid)
          collect(mid, end)
          return
        }
        const x = b.left + b.width / 2, y = b.top + b.height / 2
        if (x >= 0 && x < w && y >= 0 && y < h && document.elementFromPoint(x, y) === parent)
          run += text.data[start]
      }
      collect(0, text.length)
      if (checks > budget) return ''
      if (run) label += ' ' + run
    }
    return label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/g, ' ').trim().slice(0, 80)
  }
  const geometry = (node: HTMLElement) => {
    const b = node.getBoundingClientRect()
    const x = Math.max(b.left, 0), y = Math.max(b.top, 0)
    const width = Math.min(w, b.right) - x, height = Math.min(h, b.bottom) - y
    if (width < 5 || height < 5 || !visible(node)) return
    const point = { x: x + width / 2, y: y + height / 2 }
    const hit = document.elementFromPoint(point.x, point.y)
    if (!hit || !node.contains(hit) || hit.closest(excluded)) return
    const bounds = { x: x / w, y: y / h, width: width / w, height: height / h }
    return { b, bounds, hit, point }
  }
  const stateOf = (node: HTMLElement) => {
    if (node.localName === 'summary' && node.parentElement instanceof HTMLDetailsElement)
      return 'open=' + node.parentElement.open
    for (const attr of ['aria-expanded', 'aria-pressed', 'aria-selected']) {
      const value = node.getAttribute(attr)
      if (value === 'true' || value === 'false') return attr + '=' + value
    }
  }
  const describe = (node: HTMLElement, ref: string): Entry | undefined => {
    if (!node.isConnected || !node.matches(control) || node.closest(':disabled,[aria-disabled="true" i],[download]') ||
      node.querySelector(excluded) || node.parentElement?.closest(control) ||
      (node instanceof HTMLButtonElement && (node.form || node.hasAttribute('form') || node.hasAttribute('formaction')))) return
    const rect = geometry(node)
    if (!rect || rect.hit.closest(control) !== node) return
    let url: string | undefined
    if (node instanceof HTMLAnchorElement) {
      if (!/^https?:$/.test(node.protocol) || node.username || node.password || node.href.length > 8192 ||
        (node.target && node.target !== '_self')) return
      url = node.href
    }
    const role = url ? 'link' : node.localName === 'summary' ? 'summary' :
      node.getAttribute('role') === 'tab' ? 'tab' : 'button'
    const label = labelOf(node)
    if (!label) return
    const item: BrowserElement = { ref, role, label, bounds: rect.bounds, state: stateOf(node) }
    return { node, item, url, path: pathOf(node), hit: rect.hit }
  }

  if (operation === 'annotate') {
    const areas: HitArea[] = []
    const nodes = document.querySelectorAll<HTMLElement>(selector)
    if (nodes.length > 1200) return { areas, clipped: true }
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || node.parentElement?.closest(control + ',pre') ||
        node.querySelector(excluded) || (node.matches('div,span') && !node.matches(control) && node.childElementCount)) continue
      const rect = geometry(node)
      if (!rect) continue
      const { b, bounds } = rect
      const name = labelOf(node)
      const tag = node.localName
      if (checks > budget) return { areas: [], clipped: true }
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(tag)) continue
      if (!name && node.matches('div,span') && !node.matches(control)) continue
      const position = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
      let text = ''
      for (const c of name) {
        const safe = c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c
        if (text.length + safe.length + tag.length * 2 + 5 > 240) break
        text += safe
      }
      const html = tag === 'img' ? '<img>' : '<' + tag + '>' + text + '</' + tag + '>'
      areas.push({ ...bounds, field: 'element', element: { tag, name, path: pathOf(node), position, html } })
    }
    return { areas }
  }
  if (!snapshotId) return
  if (operation === 'snapshot') {
    const entries = new Map<string, Entry>()
    const nodes = document.querySelectorAll<HTMLElement>(control)
    let clipped = false, count = 0
    for (const node of nodes) {
      if (++count > 1200 || entries.size >= 100) { clipped = true; break }
      if (!(node instanceof HTMLElement)) continue
      const entry = describe(node, 'e' + (entries.size + 1))
      if (checks > budget) { clipped = true; break }
      if (entry) entries.set(entry.item.ref, entry)
    }
    world.__catFrame = { id: snapshotId, viewport, entries }
    return { elements: Array.from(entries.values(), entry => entry.item), clipped }
  }
  if (!frame || frame.id !== snapshotId || !target) return
  const entry = frame.entries.get(target)
  if (!entry) return
  const { node, item } = entry
  if (operation === 'result') {
    if (!frame.received || !node.isConnected) return
    const after = stateOf(node)
    if (after && item.state && after.split('=')[0] === item.state.split('=')[0] && after !== item.state)
      return { observedState: after }
    return
  }
  if (viewport !== frame.viewport) return
  const now = describe(node, target)
  if (!now || now.url !== entry.url || now.path !== entry.path || now.hit !== entry.hit ||
    JSON.stringify(now.item) !== JSON.stringify(item)) return
  const point = geometry(node)?.point
  if (!point) return
  if (operation === 'preview') {
    // A host React overlay would sit *under* the native guest. This purely
    // decorative pointer has no events, page text, identifiers or privileges.
    const cursor = document.createElement('div')
    cursor.inert = true
    cursor.setAttribute('aria-hidden', 'true')
    cursor.style.cssText = 'all:initial;position:fixed;pointer-events:none!important;z-index:2147483647;width:24px;height:28px;contain:strict'
    const flip = point.x > w - 25
    const up = point.y > h - 29
    cursor.style.left = (point.x - (flip ? 22 : 2)) + 'px'
    cursor.style.top = (point.y - (up ? 26 : 2)) + 'px'
    const shadow = cursor.attachShadow({ mode: 'closed' })
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('viewBox', '0 0 24 28')
    icon.style.cssText = 'width:24px;height:28px;pointer-events:none'
    icon.style.transform = 'scale(' + (flip ? -1 : 1) + ',' + (up ? -1 : 1) + ')'
    const arrow = document.createElementNS(icon.namespaceURI, 'path')
    arrow.setAttribute('d', 'M2 2 L22 15 L13 16 L18 24 L13 26 L8 18 L3 24 Z')
    arrow.setAttribute('fill', 'Highlight')
    arrow.setAttribute('stroke', 'HighlightText')
    arrow.setAttribute('stroke-width', '2')
    arrow.setAttribute('stroke-linejoin', 'round')
    icon.append(arrow)
    shadow.append(icon)
    frame.cursor = cursor
    document.documentElement.append(cursor)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const from = 'translate(' + Math.round((w / 2 - point.x) * .5) + 'px,' + Math.round((h / 2 - point.y) * .5) + 'px)'
      cursor.animate([{ transform: from, opacity: .25 }, { transform: 'none', opacity: 1 }],
        { duration: 320, easing: 'ease-out' })
    }
    const outline = '3px solid Highlight'
    frame.highlight = node.animate([{ outline, outlineOffset: '2px' }, { outline, outlineOffset: '2px' }], { duration: 2000 })
  }
  if (operation === 'arm') {
    // Electron takes integer view coordinates. Reject a rounded point hitting
    // a different element even if the original fractional centre still matches.
    if (!zoom || zoom <= 0 || document.elementFromPoint(
      Math.round(point.x * zoom) / zoom, Math.round(point.y * zoom) / zoom,
    ) !== entry.hit) return
    const observe = (e: MouseEvent) => { frame.received = e.isTrusted && e.composedPath().includes(node) }
    window.addEventListener('click', observe, { capture: true, once: true })
    frame.cancel = () => window.removeEventListener('click', observe, true)
  }
  return { item, destination: now.url ? new URL(now.url).origin : undefined, point }
}

export async function observeElements(wc: WebContents, args: Input): Promise<Observation | undefined> {
  if (wc.isDestroyed()) return
  try {
    return await wc.executeJavaScriptInIsolatedWorld(1042, [
      { code: '(' + inspectElements.toString() + ')(' + JSON.stringify(args) + ')' },
    ])
  } catch { return } // A navigation or close invalidates the frame.
}

export async function webMap(wc: WebContents): Promise<TargetMap | undefined> {
  const result = await observeElements(wc, { operation: 'annotate' })
  if (result?.areas) return { areas: result.areas, refs: [], clipped: !!result.clipped }
}
