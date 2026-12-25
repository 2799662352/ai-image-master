import type { WebContents } from 'electron'
import type { BrowserElement, HitArea, TargetMap } from '../../shared/agentBrowser'

type Operation = 'annotate' | 'snapshot' | 'preview' | 'check' | 'arm' | 'fill' | 'result' | 'clear'
type Input = { operation: Operation; snapshotId?: string; target?: string; zoom?: number; text?: string }
type Entry = { node: HTMLElement; item: BrowserElement; url?: string; linkTarget?: string; path: string; hit: Element; point: { x: number; y: number }; initial?: string; custom?: boolean }
type Frame = {
  id: string; viewport: string; address: string; entries: Map<string, Entry>
  cancel?: () => void; received?: boolean
}
type Observation = {
  areas?: HitArea[]; elements?: BrowserElement[]; clipped?: boolean
  item?: BrowserElement; destination?: string; observedState?: string
  point?: { x: number; y: number }
}

// Runs as a standalone function. Only the isolated world retains actual DOM
// references. Neither the page nor the model supplies code or a selector.
export function inspectElements({ operation, snapshotId, target, zoom, text: inputText }: Input): Observation | undefined {
  const world = globalThis as typeof globalThis & {
    __catFrame?: Frame
    __catActivity?: { hit(x: number, y: number): Element | null; move(x: number, y: number, label: string): void; press(): void }
  }
  // Discovery ignores only our own transient stop affordance. The final
  // physical hit test below still checks the actual topmost target.
  const hitAt = (x: number, y: number) => world.__catActivity
    ? world.__catActivity.hit(x, y) : document.elementFromPoint(x, y)
  const frame = world.__catFrame
  if (operation === 'clear' || operation === 'snapshot') {
    if (operation === 'clear' && frame?.id !== snapshotId) return
    frame?.cancel?.()
    delete world.__catFrame
    if (operation === 'clear') return
  }
  if (!document.body || document.hidden || document.designMode === 'on' || !innerWidth || !innerHeight) return
  const excluded = 'input,textarea,select,option,iframe,object,embed,canvas,video,audio,' +
    'script,style,template,noscript,[hidden],[inert],[contenteditable],[data-private],[aria-hidden="true" i],' +
    '[role="textbox"],[role="searchbox"],[role="combobox"],[role="slider"],[role="spinbutton"]'
  const annotationExcluded = 'script,style,template,noscript,option,optgroup,[hidden]'
  const control = 'a[href],button,summary,[role="button"],[role="tab"]'
  const fields = 'input,textarea,[contenteditable="true" i],[contenteditable=""],[contenteditable="plaintext-only" i]'
  const richText = 'a[href],button,summary,label,[role="button"],[role="tab"],' +
    'h1,h2,h3,h4,h5,h6,p,pre,code,li,blockquote,figcaption,th,td,dt,dd'
  const w = innerWidth, h = innerHeight
  const viewport = JSON.stringify([location.href, w, h, scrollX, scrollY, devicePixelRatio, window.visualViewport?.scale])
  if (operation !== 'annotate' && (window.visualViewport?.scale ?? 1) !== 1) return
  const blocked = operation === 'annotate' ? annotationExcluded : excluded
  const visible = (el: Element) => !el.closest(blocked) &&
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
  // Use rendered text and standard accessible labels only. Never copy form
  // values, arbitrary attributes, URLs, ids, classes or raw outerHTML.
  let checks = 0
  const budget = 40000
  const clean = (value: string | null | undefined) =>
    (value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/g, ' ').trim().slice(0, 80)
  const fieldLabel = (node: Element): string | undefined => {
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) {
      const labels = Array.from(node.labels ?? []).map(label => label.textContent ?? '').join(' ')
      const hint = clean(labels) || clean(node.getAttribute('placeholder')) || clean(node.getAttribute('aria-label'))
      if (hint) return hint
      if (node instanceof HTMLInputElement) {
        if (['button', 'submit', 'reset'].includes(node.type)) return clean(node.value) || '按钮'
        if (node.type === 'password') return '密码输入框'
        if (node.type === 'checkbox') return '复选框'
        if (node.type === 'radio') return '单选框'
        if (node.type === 'file') return '文件选择'
        if (node.type === 'search') return '搜索框'
        return '输入框'
      }
      if (node instanceof HTMLTextAreaElement) return '多行文本框'
      return clean(node.selectedOptions[0]?.textContent) || '下拉框'
    }
    if (node.matches(fields))
      return clean(node.getAttribute('placeholder')) || clean(node.getAttribute('aria-label')) || '可编辑区域'
  }
  const labelOf = (node: Element) => {
    const field = fieldLabel(node)
    if (field !== undefined) return field
    if (node instanceof HTMLImageElement) return clean(node.alt) || clean(node.getAttribute('aria-label')) || '图片'
    if (node instanceof HTMLIFrameElement) return clean(node.title) || clean(node.getAttribute('aria-label')) || '内嵌页面'
    if (node instanceof HTMLCanvasElement) return clean(node.getAttribute('aria-label')) || '画布'
    if (node instanceof HTMLVideoElement) return clean(node.getAttribute('aria-label')) || '视频'
    if (node instanceof HTMLAudioElement) return clean(node.getAttribute('aria-label')) || '音频'
    if (node.localName === 'object' || node.localName === 'embed') return clean(node.getAttribute('aria-label')) || '嵌入内容'
    if (node.localName === 'svg') return clean(node.getAttribute('aria-label')) ||
      clean(Array.from(node.children).find(child => child.localName === 'title')?.textContent) || 'SVG'
    // Generic containers stay selectable without walking their whole subtree.
    if (node.childElementCount && !node.matches(richText)) return clean(node.getAttribute('aria-label'))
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
      range.selectNodeContents(text)
      const whole = range.getBoundingClientRect()
      if (!whole.width || !whole.height || whole.bottom <= 0 || whole.top >= h || whole.right <= 0 || whole.left >= w) continue
      let run = ''
      if (operation === 'annotate' && text.length <= 256 && whole.left >= 0 && whole.right <= w && whole.top >= 0 && whole.bottom <= h) {
        checks++
        const hit = hitAt((whole.left + whole.right) / 2, (whole.top + whole.bottom) / 2)
        if (hit && node.contains(hit)) run = text.data
      }
      if (!run) {
        // Skip offscreen ranges (especially scrolled <pre> documents) and trim
        // long text to the characters that are actually visible.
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
          if (x >= 0 && x < w && y >= 0 && y < h) {
            const hit = hitAt(x, y)
            if (hit && node.contains(hit)) run += text.data[start]
          }
        }
        collect(0, text.length)
      }
      if (run) label += ' ' + run
    }
    return clean(label) || clean(node.getAttribute('aria-label'))
  }
  const fieldExclusions = '[hidden],[inert],[data-private],[aria-hidden="true" i],[aria-readonly="true" i],[aria-disabled="true" i],:disabled'
  const editable = (node: HTMLElement) => {
    if (!node.matches(fields) || node.closest(fieldExclusions) ||
      node.parentElement?.closest('[contenteditable]') || node.querySelector('input,textarea,[data-private]')) return
    const native = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
    if (node instanceof HTMLInputElement && !['text', 'search', 'tel', 'email', 'url'].includes(node.type)) return
    if (native ? node.readOnly : !node.isContentEditable) return
    const css = getComputedStyle(node)
    if (css.getPropertyValue('-webkit-text-security').match(/disc|circle|square/) ||
      (node.checkVisibility && !node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return
    const placeholder = (node.getAttribute('placeholder') || node.getAttribute('aria-placeholder') || '').trim()
    if (node instanceof HTMLInputElement && node.maxLength > 0 && node.maxLength <= 8 &&
      /numeric|decimal/.test(node.inputMode)) return
    const hint = [placeholder, node.id, node.getAttribute('name'), node.getAttribute('autocomplete'),
      node.getAttribute('aria-label'), native ? node.labels?.[0]?.textContent : ''].join(' ')
    if (/password|passcode|passwd|pwd|otp|one.time|verification|verify|auth.code|sms.code|pin\b|captcha|security.code|cc-|cvc|cvv|secret|token|密[码鑰钥]|口令|验证码|校验码|安全码|动态码|短信码|信用卡/i.test(hint)) return
    return { label: placeholder.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/g, ' ').slice(0, 80) ||
      (node instanceof HTMLInputElement ? (node.type === 'search' ? '搜索框' : '文本框') : '多行文本框') }
  }
  const geometry = (node: Element, field = false) => {
    const b = node.getBoundingClientRect()
    const x = Math.max(b.left, 0), y = Math.max(b.top, 0)
    const width = Math.min(w, b.right) - x, height = Math.min(h, b.bottom) - y
    if (width < 5 || height < 5 || (!field && !visible(node))) return
    // A wrapped inline element can have its bounding-box centre in the
    // whitespace between lines. Try real line boxes first and re-check the same
    // point on dispatch.
    const fragments = Array.from(node.getClientRects()).slice(0, 8)
    const rects = fragments.length ? fragments : [b]
    for (const line of rects) {
      const left = Math.max(line.left, 0), top = Math.max(line.top, 0)
      const right = Math.min(w, line.right), bottom = Math.min(h, line.bottom)
      if (right - left < 5 || bottom - top < 5) continue
      const point = { x: (left + right) / 2, y: (top + bottom) / 2 }
      const hit = hitAt(point.x, point.y)
      if (!hit || !node.contains(hit) || hit.closest(field ? fieldExclusions : blocked)) continue
      const bounds = { x: x / w, y: y / h, width: width / w, height: height / h }
      return { b, bounds, hit, point }
    }
  }
  const stateOf = (node: HTMLElement) => {
    if (node.localName === 'summary' && node.parentElement instanceof HTMLDetailsElement)
      return 'open=' + node.parentElement.open
    for (const attr of ['aria-expanded', 'aria-pressed', 'aria-selected']) {
      const value = node.getAttribute(attr)
      if (value === 'true' || value === 'false') return attr + '=' + value
    }
  }
  const customSelector = 'span,div,li,p,strong,b'
  const describe = (node: HTMLElement, ref: string): Entry | undefined => {
    if (!node.isConnected) return
    if (node.matches(fields)) {
      const field = editable(node)
      if (!field) return
      const rect = geometry(node, true)
      if (!rect || (rect.hit !== node && rect.hit.closest(control))) return
      const role = node instanceof HTMLInputElement && node.type === 'search' ? 'searchbox' : 'textbox'
      const item: BrowserElement = { ref, role, label: field.label, bounds: rect.bounds }
      return { node, item, path: pathOf(node), hit: rect.hit, point: rect.point }
    }
    // Framework tabs often use a text span with a pointer cursor, no ARIA
    // and no native button. Prefer semantic controls and never wrap a form.
    const custom = !node.matches(control)
    if (custom && (!node.matches(customSelector) || node.childElementCount ||
      !node.textContent?.trim() || node.textContent.length > 100 || getComputedStyle(node).cursor !== 'pointer')) return
    if (node.closest(':disabled,[aria-disabled="true" i],[download]') ||
      node.querySelector(excluded) || node.parentElement?.closest(control)) return
    const rect = geometry(node)
    if (!rect || (!custom && rect.hit.closest(control) !== node)) return
    let url: string | undefined, linkTarget: string | undefined
    if (node instanceof HTMLAnchorElement) {
      if (!/^https?:$/.test(node.protocol) || !node.hostname || node.username || node.password || node.href.length > 8192) return
      linkTarget = node.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target') ?? ''
      url = node.href
    }
    const role = url ? 'link' : node.localName === 'summary' ? 'summary' :
      node.getAttribute('role') === 'tab' ? 'tab' : 'button'
    const label = labelOf(node)
    if (!label) return
    const item: BrowserElement = { ref, role, label, bounds: rect.bounds, state: stateOf(node) }
    // Only the public video identifier from a visible link, never href or query parameters.
    if (node instanceof HTMLAnchorElement && node.origin === 'https://www.bilibili.com') {
      const id = node.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10})\/?$/)?.[1]
      if (id) item.bilibiliVideoId = id
    }
    if (linkTarget?.toLowerCase() === '_blank') item.opensNewTab = true
    if (custom && /^(短信|密码|扫码|簡訊|密碼)(登录|登錄)$/.test(label)) item.role = 'tab'
    return { node, item, url, linkTarget, path: pathOf(node), hit: rect.hit, point: rect.point, custom }
  }

  if (operation === 'annotate') {
    const areas: HitArea[] = []
    let clipped = false
    const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '))
    for (const node of document.body.querySelectorAll<Element>('*')) {
      if (node.closest(annotationExcluded) || node.parentElement?.closest(control + ',pre')) continue
      if (areas.length >= 8000) { clipped = true; break }
      const rect = geometry(node)
      if (!rect) continue
      const { b, bounds } = rect
      const tag = node.localName
      if (!/^[a-z][a-z0-9-]{0,40}$/.test(tag)) continue
      const name = labelOf(node)
      const position = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
      const noText = node.matches(fields + ',select,option,img,iframe,object,embed,canvas,video,audio,svg')
      let text = ''
      if (!noText) {
        for (const c of name) {
          const safe = c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c
          if (text.length + safe.length + tag.length * 2 + 5 > 240) break
          text += safe
        }
      }
      const html = voidTags.has(tag) ? '<' + tag + '>' : '<' + tag + '>' + text + '</' + tag + '>'
      areas.push({ ...bounds, field: 'element', element: { tag, name, path: pathOf(node), position, html } })
    }
    return { areas, clipped }
  }
  const isField = (item: BrowserElement) => item.role === 'textbox' || item.role === 'searchbox'
  const fieldText = (node: HTMLElement) =>
    node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node.value : node.innerText
  const fieldSet = () => Array.from(document.querySelectorAll<HTMLElement>(fields)).slice(0, 32)
    .filter(el => el.getClientRects().length && el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }))
    .map(el => [el.localName, el.getAttribute('type'), el.getAttribute('placeholder')])
  if (!snapshotId) return
  if (operation === 'snapshot') {
    const entries = new Map<string, Entry>()
    const nodes = document.querySelectorAll<HTMLElement>(control + ',' + fields)
    let clipped = false, count = 0
    for (const node of nodes) {
      if (++count > 1200 || entries.size >= 100) { clipped = true; break }
      if (!(node instanceof HTMLElement)) continue
      const entry = describe(node, 'e' + (entries.size + 1))
      if (checks > budget) { clipped = true; break }
      if (entry) {
        if (isField(entry.item)) entry.initial = fieldText(entry.node)
        if (entry.item.opensNewTab && (entry.node.textContent?.length ?? 0) <= 512) entry.initial = entry.node.textContent ?? ''
        entries.set(entry.item.ref, entry)
      }
    }
    if (!clipped) {
      let scanned = 0
      for (const node of document.querySelectorAll<HTMLElement>(customSelector)) {
        if (++scanned > 4000 || entries.size >= 100 || checks > budget) { clipped = true; break }
        if (node.matches(fields) || node.closest(control + ',' + excluded) || node.childElementCount) continue
        const entry = describe(node, 'e' + (entries.size + 1))
        if (entry) entries.set(entry.item.ref, entry)
      }
    }
    world.__catFrame = { id: snapshotId, viewport, address: location.href, entries }
    return { elements: Array.from(entries.values(), entry => entry.item), clipped }
  }
  if (!frame || frame.id !== snapshotId || !target) return
  const entry = frame.entries.get(target)
  if (!entry) return
  const { node, item } = entry
  if (operation === 'result') {
    if (!frame.received) return
    if (entry.custom && entry.initial && entry.initial !== JSON.stringify(fieldSet())) return { observedState: 'fields=changed' }
    if (!node.isConnected) return
    const after = stateOf(node)
    if (after && item.state && after.split('=')[0] === item.state.split('=')[0] && after !== item.state)
      return { observedState: after }
    return
  }
  if (frame.address !== location.href) return
  const now = describe(node, target)
  if (!now || now.url !== entry.url || now.linkTarget !== entry.linkTarget || now.path !== entry.path) return
  // A video title can wrap differently while a restored pane settles. Before
  // dispatch, remeasure only the identical anchor with unchanged text and
  // destination. The final arm still requires the exact point and hit node.
  if (entry.item.opensNewTab && (operation === 'preview' || operation === 'check') &&
      entry.initial !== undefined && node.textContent === entry.initial &&
      now.item.state === item.state && now.item.role === item.role) {
    entry.point = now.point
    entry.hit = now.hit
    entry.item = now.item
    frame.viewport = viewport
  } else if (viewport !== frame.viewport || now.hit !== entry.hit || JSON.stringify(now.item) !== JSON.stringify(item) ||
      now.point.x !== entry.point.x || now.point.y !== entry.point.y) return
  const point = now.point
  if (isField(item) && fieldText(node) !== entry.initial) return
  if (operation === 'fill') {
    if (!isField(item) || typeof inputText !== 'string' || inputText.length > 50000) return
    const text = inputText.replace(/\r\n?/g, '\n')
    if (node instanceof HTMLInputElement && text.includes('\n')) return { observedState: 'singleLine' }
    if ((node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
      node.maxLength >= 0 && text.length > node.maxLength) return { observedState: 'tooLong' }
    node.focus({ preventScroll: true })
    if (document.activeElement !== node || !editable(node) || fieldText(node) !== entry.initial) return
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      const proto = node instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, text)
      node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }))
      node.dispatchEvent(new Event('change', { bubbles: true }))
    } else {
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = window.getSelection()
      if (!selection) return
      selection.removeAllRanges()
      selection.addRange(range)
      document.execCommand(text ? 'insertText' : 'delete', false, text)
    }
    if (node.isConnected && fieldText(node) === text) return { observedState: 'value=matched' }
    return
  }
  if (operation === 'preview') world.__catActivity?.move(point.x, point.y,
    (isField(item) ? 'Fill ' : 'Click ') + item.label)
  if (operation === 'arm') {
    // Electron takes integer view coordinates. Reject a rounded point hitting
    // a different element even if the original fractional centre still matches.
    if (!zoom || zoom <= 0 || document.elementFromPoint(
      Math.round(point.x * zoom) / zoom, Math.round(point.y * zoom) / zoom,
    ) !== entry.hit || (entry.url && entry.initial !== undefined && node.textContent !== entry.initial)) return
    world.__catActivity?.press()
    if (entry.custom) entry.initial = JSON.stringify(fieldSet())
    const observe = (e: MouseEvent) => { frame.received = e.isTrusted && e.composedPath().includes(node) }
    window.addEventListener('click', observe, { capture: true, once: true })
    frame.cancel = () => window.removeEventListener('click', observe, true)
  }
  return { item: now.item, destination: now.url ? new URL(now.url).origin : undefined, point }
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
