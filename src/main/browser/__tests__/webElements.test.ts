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

  it('keeps every visible element selectable, including form controls and media, without exposing values or attributes', () => {
    document.body.innerHTML = '<form aria-label="登录表单">' +
      '<label>邮箱地址<input type="email" name="secret-name" placeholder="请输入邮箱地址" value="secret-email"></label>' +
      '<label>密码<input type="password" placeholder="密码" value="Never send"></label>' +
      '<select aria-label="站点"><option>中文</option></select>' +
      '<textarea placeholder="备注">secret-note</textarea>' +
      '<button type="submit" onclick="secret()"><span>登录</span></button>' +
      '<div aria-label="空容器"></div>' +
      '<iframe title="嵌入面板"></iframe>' +
      '<canvas aria-label="预览画布"></canvas>' +
      '</form>'
    const targets = ['form', 'label', 'input[type="email"]', 'input[type="password"]', 'select',
      'textarea', 'button', 'div', 'iframe', 'canvas']
    const selected = new Map<string, ReturnType<typeof annotations>>()
    for (const selector of targets) {
      const node = document.querySelector(selector)!
      hit = node
      const result = annotations()
      selected.set(selector, result)
      expect(result?.areas.some(area => area.element?.tag === node.localName), selector).toBe(true)
    }
    expect(selected.get('button')?.areas.find(area => area.element?.tag === 'button')?.element).toMatchObject({
      name: '登录', html: '<button>登录</button>', path: 'form > button',
    })
    expect(selected.get('input[type="password"]')?.areas.find(area => area.element?.tag === 'input')?.element).toMatchObject({
      name: '密码', html: '<input>',
    })
    expect(selected.get('canvas')?.areas.find(area => area.element?.tag === 'canvas')?.element).toMatchObject({
      name: '预览画布', html: '<canvas></canvas>',
    })
    const serialized = JSON.stringify(Array.from(selected.values()))
    expect(serialized).not.toMatch(/secret-name|secret-email|Never send|secret-note|onclick|type=|value=/)
  })

  it('exposes form controls and links inside forms to snapshots while keeping protected fields private', () => {
    document.body.innerHTML = '<form>' +
      '<label>邮箱地址<input type="email" placeholder="请输入邮箱地址" value="secret-email"></label>' +
      '<label>密码<input type="password" value="Never send"></label>' +
      '<button type="submit" onclick="secret()"><span>登录</span></button>' +
      '<a href="https://example.org/register">注册</a>' +
      '<button data-private>隐私</button><button hidden>隐藏</button>' +
      '</form>'
    const all = Array.from(document.body.querySelectorAll<HTMLElement>('*'))
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) {
      const index = all.indexOf(this as HTMLElement)
      return new DOMRect(0, index * 40, 100, 28)
    })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value(this: Range) {
      const parent = this.startContainer.parentElement
      return parent ? parent.getBoundingClientRect() : rect
    } })
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true, value: (_x: number, y: number) => all[Math.floor(y / 40)] ?? null,
    })
    const result = snapshot()
    expect(result?.elements.map(item => item.label)).toEqual(['请输入邮箱地址', '登录', '注册'])
    expect(JSON.stringify(result)).not.toMatch(/secret-email|Never send|onclick|data-private/)
  })

  it('keeps protected or invisible controls out of actionable snapshots and ignores transparent text', () => {
    for (const html of [
      '<button hidden>secret</button>', '<input type=password value=secret>',
      '<button contenteditable>secret</button>', '<button data-private>secret</button>',
      '<button aria-hidden="true">secret</button>', '<button style="color:rgba(0,0,0,0)">secret</button>',
      '<button disabled>secret</button>', '<button aria-disabled="true">secret</button>',
      '<a href="file:///private.html">secret</a>', '<a download href="https://example.org/">secret</a>',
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

  it('uses visible line fragments and preserves DOM order for wrapped elements', () => {
    document.body.innerHTML = '<p id="wrapped">Wrapped label</p><button id="action">操作</button>'
    const wrapped = document.getElementById('wrapped')!
    const action = document.getElementById('action')!
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) {
      return this === wrapped ? new DOMRect(0, 0, 100, 60) : new DOMRect(0, 80, 100, 28)
    })
    Object.defineProperty(wrapped, 'getClientRects', { value: () => [
      new DOMRect(0, 0, 100, 10), new DOMRect(0, 30, 100, 10),
    ] })
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (_x: number, y: number) => (y < 10 || (y >= 30 && y < 40)) ? wrapped : (y >= 80 && y < 108) ? action : document.body,
    })
    expect(annotations()?.areas.map(area => area.element?.tag)).toEqual(['p', 'button'])
  })

  it('keeps selectable elements on dense documents instead of dropping the whole picker', () => {
    document.body.innerHTML = '<p>x</p>'.repeat(1201)
    const result = annotations()
    expect(result?.areas.length).toBeGreaterThan(0)
    expect(result?.clipped).toBe(false)
  })
})
