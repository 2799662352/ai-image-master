import type { WebContents } from 'electron'
import type { AssistCommand, ViewportResult } from '../../shared/agentBrowser'

// Self-contained for the isolated world. Only page-sized moves and
// hit-tested text are supported. Never serialize DOM, URLs, attributes or form values.
export function inspectViewport(operation: 'read' | 'up' | 'down' | 'left' | 'right'): ViewportResult | undefined {
  if (document.hidden || !document.body || !innerHeight || !innerWidth) return
  const edges = () => ({
    atLeft: scrollX <= 1,
    atRight: scrollX + document.documentElement.clientWidth >= (document.scrollingElement?.scrollWidth ?? innerWidth) - 1,
    atTop: scrollY <= 1,
    atBottom: scrollY + innerHeight >= (document.scrollingElement?.scrollHeight ?? innerHeight) - 1,
  })
  if (operation === 'left' || operation === 'right') {
    const before = scrollX
    scrollBy({ left: Math.round(innerWidth * 0.8) * (operation === 'left' ? -1 : 1), behavior: 'instant' })
    return { ...edges(), moved: scrollX !== before }
  }
  if (operation === 'up' || operation === 'down') {
    const before = scrollY
    scrollBy({ top: Math.round(innerHeight * 0.8) * (operation === 'up' ? -1 : 1), behavior: 'instant' })
    return { ...edges(), moved: scrollY !== before }
  }
  if (operation !== 'read' || document.designMode === 'on') return
  const excluded = 'script,style,noscript,template,form,input,select,textarea,option,button,iframe,object,embed,svg,canvas,' +
    '[hidden],[inert],[aria-hidden="true"],[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"],[data-private]'
  const transparent = /^(transparent|rgba\(.*?, 0\))$/
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let text = ''
  let nodes = 0
  let checks = 0
  let truncated = false
  // Split long runs (including a whole file in a single <pre>) at line and
  // viewport boundaries. A visible parent does not make all its text visible.
  function collect(node: Text, parent: Element, start: number, end: number): string {
    if (start >= end || truncated) return ''
    if (++checks > 12000) { truncated = true; return '' }
    range.setStart(node, start)
    range.setEnd(node, end)
    const r = range.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= innerHeight || r.left >= innerWidth || r.right <= 0) return ''
    if (end - start > 1) {
      const mid = (start + end) >>> 1
      return collect(node, parent, start, mid) + collect(node, parent, mid, end)
    }
    const x = (r.left + r.right) / 2
    const y = (r.top + r.bottom) / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || document.elementFromPoint(x, y) !== parent) return ''
    return node.data[start]
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++nodes > 5000 || text.length >= 4000 || truncated) { truncated = true; break }
    const el = node.parentElement
    if (!el || el.closest(excluded) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const style = getComputedStyle(el)
    const mask = style.getPropertyValue('-webkit-text-security')
    if (style.fontSize === '0px' || (mask && mask !== 'none') ||
      transparent.test(style.webkitTextFillColor) || transparent.test(style.color)) continue
    const run = collect(node as Text, el, 0, (node as Text).length).replace(/\s+/g, ' ').trim()
    if (run) text += (text ? '\n' : '') + run
  }
  // Report playback only for the largest visible player in this viewport.
  // Never include a media URL, poster, captions, audio or pixels.
  let media: ViewportResult['media'], area = 0
  for (const video of Array.from(document.querySelectorAll('video')).slice(0, 32)) {
    if (video.closest(excluded) || !video.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const b = video.getBoundingClientRect()
    const width = Math.min(innerWidth, b.right) - Math.max(0, b.left)
    const height = Math.min(innerHeight, b.bottom) - Math.max(0, b.top)
    if (width < 120 || height < 70 || width * height <= area || !Number.isFinite(video.currentTime)) continue
    area = width * height
    media = { paused: video.paused, ended: video.ended, currentTime: Math.round(video.currentTime * 100) / 100 }
  }
  let bilibiliVideoId: string | undefined
  if (location.origin === 'https://www.bilibili.com') {
    bilibiliVideoId = location.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10})\/?$/)?.[1]
  } else if (location.origin === 'https://player.bilibili.com' && location.pathname === '/player.html') {
    bilibiliVideoId = new URLSearchParams(location.search).get('bvid')?.match(/^BV[a-zA-Z0-9]{10}$/)?.[0]
  }
  return { ...edges(), ...(bilibiliVideoId && { bilibiliVideoId }), untrustedText: text.slice(0, 4000), truncated: truncated || text.length > 4000, ...(media && { media }) }
}

export async function sharedViewport(wc: WebContents, op: AssistCommand['operation']): Promise<ViewportResult> {
  if (op !== 'read' && op !== 'up' && op !== 'down' && op !== 'left' && op !== 'right') throw new Error('不支持此操作。')
  const result: ViewportResult | undefined = await wc.executeJavaScriptInIsolatedWorld(1043, [
    { code: '(' + inspectViewport.toString() + ')(' + JSON.stringify(op) + ')' },
  ]).catch(() => undefined)
  if (!result) throw new Error('网页正在切换显示状态，请在页面可见后重新读取。')
  return result
}
