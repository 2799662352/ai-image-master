// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectElements } from '../webElements'

const snapshotId = 'first'
const snapshot = () => inspectElements({ operation: 'snapshot', snapshotId })
const check = () => inspectElements({ operation: 'check', snapshotId, target: 'e1' })
const annotations = () => inspectElements({ operation: 'annotate' })
let rect: DOMRect
let hit: Element | null

beforeEach(() => {
  rect = new DOMRect(0, 0, 100, 28)
  hit = null
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => rect)
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true, value: () => rect,
  })
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true, value: () => hit ?? document.body.firstElementChild,
  })
})
afterEach(() => {
  inspectElements({ operation: 'clear', snapshotId })
  document.body.replaceChildren()
  Reflect.deleteProperty(document, 'elementFromPoint')
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  vi.restoreAllMocks()
})

describe('visible web objects', () => {
  it('clips a tall pre for the selection, preserving its uncut CSS coordinates only for the optional summary', () => {
    document.body.innerHTML = '<pre id="secret" data-code="secret">' + 'x'.repeat(4000) + 'Visible' + 'y'.repeat(1000) + '</pre>'
    rect = new DOMRect(8, -2197, 778, 3924)
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value(this: Range) {
      if (this.endOffset <= 4000) return new DOMRect(8, -80, 100, 18)
      if (this.startOffset >= 4007) return new DOMRect(8, innerHeight + 10, 100, 18)
      return new DOMRect(8, 20, 100, 18)
    } })
    const result = annotations()
    expect(result?.areas).toHaveLength(1)
    expect(result?.areas?.[0]).toMatchObject({ y: 0, height: 1, element: {
      tag: 'pre', path: 'pre', html: '<pre>Visible</pre>', position: { x: 8, y: -2197, width: 778, height: 3924 },
    } })
    expect(JSON.stringify(result)).not.toContain('secret')
    expect(snapshot()?.elements).toEqual([])
  })

  it('returns bounded structural hints without arbitrary attributes, code or raw HTML', () => {
    document.body.innerHTML = '<button id="secret" onclick="secret()" style="color:rgb(0,0,0)">A &amp; B</button>'
    expect(annotations()?.areas?.[0].element).toMatchObject({ html: '<button>A &amp; B</button>', name: 'A & B' })
    expect(snapshot()?.elements?.[0]).toMatchObject({ ref: 'e1', role: 'button', label: 'A & B' })
    expect(JSON.stringify(annotations())).not.toContain('secret')
    document.body.firstElementChild!.textContent = '&'.repeat(120)
    const info = annotations()?.areas?.[0].element
    expect(info?.name).toHaveLength(80)
    expect(info?.html.length).toBeLessThanOrEqual(240)
    expect(info?.html).toMatch(/^<button>(&amp;)+<\/button>$/)
  })

  it('refuses protected inputs, embeds, hidden controls and transparent text', () => {
    for (const html of [
      '<form><button>secret</button></form>', '<button hidden>secret</button>', '<iframe></iframe>',
      '<canvas>secret</canvas>', '<button contenteditable>secret</button>', '<input type=password value=secret>',
      '<button data-private>secret</button>', '<button aria-hidden="true">secret</button>',
    ]) {
      document.body.innerHTML = html
      expect(annotations()?.areas).toEqual([])
      expect(snapshot()?.elements).toEqual([])
    }
    for (const html of [
      '<button style="color:rgba(0,0,0,0)">secret</button>', '<button disabled>secret</button>',
      '<button aria-disabled="true">secret</button>', '<a href="file:///private.html">secret</a>',
      '<a download href="https://example.org/">secret</a>', '<button form="other">secret</button>',
    ]) {
      document.body.innerHTML = html
      expect(snapshot()?.elements).toEqual([])
    }
  })

  it('discovers a pointer-styled tab and edits ordinary fields without returning their contents', () => {
    document.body.innerHTML = '<span style="cursor:pointer">短信登录</span>'
    expect(snapshot()?.elements).toMatchObject([{ label: '短信登录', role: 'tab' }])
    const fill = (text: string) => inspectElements({ operation: 'fill', target: 'e1', snapshotId, text })
    for (const html of ['<textarea placeholder="简介">original</textarea>', '<input type="search" value="original">']) {
      document.body.innerHTML = html
      const node = document.body.firstElementChild as HTMLInputElement | HTMLTextAreaElement
      const input = vi.fn()
      node.addEventListener('input', input)
      const data = snapshot()
      expect(data?.elements).toHaveLength(1)
      expect(JSON.stringify(data)).not.toContain('original')
      const text = node instanceof HTMLInputElement ? '  早安 café 🙂 !  ' : '第一行\n第二行 🐦'
      expect(fill(text)).toEqual({ observedState: 'value=matched' })
      expect(node.value).toBe(text)
      expect(input).toHaveBeenCalledOnce()
      expect(fill('stale')).toBeUndefined()
    }
  })

  it('rejects non-editable and authentication fields and does not write after replacement', () => {
    for (const attributes of ['type="password"', 'autocomplete="one-time-code"', 'placeholder="短信验证码"',
      'readonly', 'disabled', 'hidden', 'data-private', 'type="file"']) {
      document.body.innerHTML = '<input ' + attributes + '>'
      expect(snapshot()?.elements).toEqual([])
    }
    document.body.innerHTML = '<input>'
    snapshot()
    const field = document.querySelector('input')!
    field.type = 'password'
    expect(inspectElements({ operation: 'fill', snapshotId, target: 'e1', text: 'x' })).toBeUndefined()
    expect(field.value).toBe('')
  })

  it('reports only the public BV identifier on a visible official video link', () => {
    document.body.innerHTML = '<a href="https://www.bilibili.com/video/BV1EgSFzgEQ3/?from=private">第一条视频</a>'
    expect(snapshot()?.elements?.[0]).toMatchObject({ bilibiliVideoId: 'BV1EgSFzgEQ3' })
    expect(JSON.stringify(snapshot())).not.toMatch(/private|https:/)
    for (const href of ['https://www.bilibili.com.example.org/video/BV1EgSFzgEQ3/', 'https://www.bilibili.com/video/BVshort']) {
      document.querySelector('a')!.href = href
      expect(snapshot()?.elements?.[0]).not.toHaveProperty('bilibiliVideoId')
    }
  })

  it('exposes new-tab video titles without exposing URLs and rechecks target identity', () => {
    document.body.innerHTML = '<a href="https://example.org/video/1?query=private" target="_BLANK">第一条视频</a>'
    expect(snapshot()?.elements).toMatchObject([{ label: '第一条视频', opensNewTab: true }])
    expect(JSON.stringify(snapshot())).not.toContain('private')
    expect(check()?.destination).toBe('https://example.org')
    document.querySelector('a')!.target = '_self'
    expect(check()).toBeUndefined()
    document.querySelector('a')!.removeAttribute('target')
    const base = document.createElement('base')
    base.target = '_blank'
    document.body.append(base)
    expect(snapshot()?.elements?.[0].opensNewTab).toBe(true)
    base.target = 'other'
    expect(check()).toBeUndefined()
  })

  it('remeasures a new-tab link after reflow only before dispatch, without retargeting', () => {
    document.body.innerHTML = '<a href="/watch" target="_blank">Video</a>'
    snapshot()
    rect = new DOMRect(0, 15, 100, 28)
    expect(check()?.point).toEqual({ x: 50, y: 29 })
    const arm = () => inspectElements({ operation: 'arm', snapshotId, target: 'e1', zoom: 1 })
    rect = new DOMRect(0, 55, 100, 28)
    expect(arm()).toBeUndefined()
    expect(check()?.point).toEqual({ x: 50, y: 69 })
    expect(arm()?.point).toEqual({ x: 50, y: 69 })
    snapshot()
    document.querySelector('a')!.replaceWith(document.querySelector('a')!.cloneNode(true))
    expect(check()).toBeUndefined()
  })

  it('uses a visible line for wrapped links with whitespace between lines', () => {
    document.body.innerHTML = '<a href="https://example.org/video/1" target="_blank">Heading</a>'
    const link = document.querySelector('a')!
    const lines = [new DOMRect(0, 0, 100, 10), new DOMRect(0, 18, 30, 10)]
    Object.defineProperty(link, 'getClientRects', { value: () => lines })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => lines[0] })
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true, value: (_x: number, y: number) => y < 10 ? link : document.body,
    })
    expect(snapshot()?.elements).toHaveLength(1)
    expect(check()?.point).toEqual({ x: 50, y: 5 })
  })

  it('invalidates replacements, relabeling, link destination changes, overlay and stale frames', () => {
    document.body.innerHTML = '<a href="https://example.org/path?q=private">Open</a><p>Mask</p>'
    expect(JSON.stringify(snapshot())).not.toContain('private')
    expect(check()?.destination).toBe('https://example.org')
    const link = document.querySelector('a')!
    link.href = 'https://example.org/new'
    expect(check()).toBeUndefined()
    snapshot()
    link.textContent = 'Changed'
    expect(check()).toBeUndefined()
    snapshot()
    hit = document.querySelector('p')
    expect(check()).toBeUndefined()
    hit = null
    rect = new DOMRect(0, 15, 100, 28)
    expect(check()).toBeUndefined()
    snapshot()
    link.replaceWith(link.cloneNode(true))
    expect(check()).toBeUndefined()
    inspectElements({ operation: 'snapshot', snapshotId: 'next' })
    expect(check()).toBeUndefined()
    inspectElements({ operation: 'clear', snapshotId: 'next' })
  })

  it('refuses a centre that would round onto another element at the guest zoom', () => {
    document.body.innerHTML = '<button>Open</button><div>Overlay</div>'
    rect = new DOMRect(0, 0, 101, 28)
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true, value: (x: number) => x === 50.5 ? document.querySelector('button') : document.querySelector('div'),
    })
    expect(snapshot()?.elements).toHaveLength(1)
    expect(check()?.point?.x).toBe(50.5)
    expect(inspectElements({ operation: 'arm', snapshotId, target: 'e1', zoom: 1.25 })).toBeUndefined()
  })

  it('falls back to manual regions on overly dense documents', () => {
    document.body.innerHTML = '<p>x</p>'.repeat(1201)
    expect(annotations()).toEqual({ areas: [], clipped: true })
  })
})
