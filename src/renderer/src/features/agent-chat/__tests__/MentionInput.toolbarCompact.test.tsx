/**
 * 输入框下面那排工具栏(Agent 标签 / 模型 / 协作模式 / 出图渠道 / 宠物 / 语音 / Send)在聊天面板被缩窄时:
 * 药丸形状与高度不变(不折行、不被挤成多行)、按钮一个都不丢、只省文字。
 *
 * 回归(用户 2026-10-30 真机截图):面板一窄,模型名折成三行、出图渠道的「官转」折成两行、
 * 语音和 Send 被挤出面板右边。
 * 做法:名称用省略号收短 → 徽标 / 待机语音字样收起(c1)→ 协作模式只留图标(c2)→ 按实际宽度整组换行。
 * jsdom 没有布局引擎,这里钉类名契约 + 行宽驱动的 data 标记;像素效果见 README 的真窗口验收记录。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MentionInput } from '../MentionInput'
import { useVoiceStore } from '../../voice/voiceStore'
import { toolbarCompactFlags } from '../toolbarCompact'
import { useAgentChatStore } from '../store'

const session = vi.hoisted(() => ({
  stopListening: vi.fn(),
  cancelDictation: vi.fn(),
  beginHold: vi.fn(),
  finishHold: vi.fn(),
}))
vi.mock('../../voice/agentChatVoice', () => ({ getVoiceSession: () => session }))

const initialChat = useAgentChatStore.getState()
const initialVoice = useVoiceStore.getState()

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  cleanup()
  useAgentChatStore.setState(initialChat, true)
  useVoiceStore.setState(initialVoice, true)
  vi.clearAllMocks()
})

beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    value: {
      agent: { sendMessage: vi.fn(), cancel: vi.fn() },
      fs: { stat: vi.fn() },
    },
    configurable: true,
  })
  useAgentChatStore.setState({
    input: 'hello',
    isRunning: false,
    attachments: [],
    pendingReferences: [],
    availableSkills: [],
    availablePluginMentions: [],
  } as never)
})

const row = (): HTMLElement => screen.getByText('Agent').parentElement as HTMLElement

/** 让工具条行得到指定宽度,并能手动触发 ResizeObserver 回调。 */
function mockRowWidth(initial: number) {
  let width = initial
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const w = this.hasAttribute('data-toolbar-row') ? width : 0
    return { width: w, height: 20, left: 0, top: 0, right: w, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
  const callbacks = new Set<() => void>()
  class FakeRO {
    private readonly cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
      callbacks.add(cb)
    }
    observe() {}
    unobserve() {}
    disconnect() {
      callbacks.delete(this.cb)
    }
  }
  vi.stubGlobal('ResizeObserver', FakeRO)
  return {
    resize(next: number) {
      width = next
      act(() => callbacks.forEach((cb) => cb()))
    },
  }
}

describe('MentionInput 听写', () => {
  function startDictation() {
    const send = vi.fn()
    useAgentChatStore.setState({ send })
    render(<MentionInput />)
    act(() => useVoiceStore.getState().setAsr({ enabled: true, loading: false, running: true }))
    return { send, field: screen.getByRole('textbox') }
  }

  it('keeps the original toolbar and only one attachment menu below the dictation row', () => {
    const { field } = startDictation()
    expect(document.activeElement).toBe(field)
    expect(screen.getByRole('group', { name: '正在听写' })).toBeTruthy()
    expect(screen.getByRole('timer')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '绘图' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^选择模型：/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^出图渠道：/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '语音设置' })).toBeTruthy()
    const plus = screen.getByRole('button', { name: '更多添加方式' })
    expect(screen.getByRole('toolbar', { name: '添加内容' }).contains(plus)).toBe(true)
    expect(screen.getByRole('group', { name: '正在听写' }).contains(plus)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '更多添加方式' }))
    expect(screen.getByRole('menuitem', { name: /添加照片和文件/ })).toBeTruthy()
    fireEvent.change(field, { target: { value: '' } })
    expect((screen.getByRole('button', { name: '停止听写并发送' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(session.stopListening).not.toHaveBeenCalled()
  })

  it.each(['取消本次听写', '停止听写并保留文字', 'Escape'])('%s never sends the draft', (action) => {
    const { send, field } = startDictation()
    if (action === 'Escape') fireEvent.keyDown(field, { key: action })
    else fireEvent.click(screen.getByRole('button', { name: action }))
    expect(session.cancelDictation).toHaveBeenCalledTimes(action === '停止听写并保留文字' ? 0 : 1)
    expect(session.stopListening).toHaveBeenCalledTimes(action === '停止听写并保留文字' ? 1 : 0)
    expect(send).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })

  it.each(['Enter', '↑', 'Send'])('%s stops single-use dictation and submits the edited text once', (action) => {
    const { send, field } = startDictation()
    fireEvent.change(field, { target: { value: '改过的草稿' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
    expect(send).not.toHaveBeenCalled()
    if (action === 'Enter') fireEvent.keyDown(field, { key: 'Enter' })
    else fireEvent.click(screen.getByRole('button', { name: action === '↑' ? '停止听写并发送' : 'Send' }))
    expect(session.stopListening).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(useAgentChatStore.getState().input).toBe('改过的草稿')
  })

  it('keeps the F8 listener alive when switching to the dictation row', async () => {
    useVoiceStore.setState({ settings: { ...initialVoice.settings, holdToTalk: true } })
    render(<MentionInput />)
    fireEvent.keyDown(window, { code: 'F8' })
    await vi.waitFor(() => expect(session.beginHold).toHaveBeenCalledTimes(1))
    act(() => useVoiceStore.getState().setAsr({ enabled: true, loading: false, running: true }))
    fireEvent.keyUp(window, { code: 'F8' })
    await vi.waitFor(() => expect(session.finishHold).toHaveBeenCalledWith(false))
    expect(session.finishHold).toHaveBeenCalledTimes(1)
  })

  it('shows the assistant Stop action immediately when a turn starts, even before ASR reports stopped', () => {
    startDictation()
    const cancel = vi.fn()
    act(() => useAgentChatStore.setState({ isRunning: true, threadId: 't1', input: '', cancel }))
    expect(screen.queryByRole('group', { name: '正在听写' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(session.stopListening).not.toHaveBeenCalled()
  })
})

describe('MentionInput 工具栏窄屏:形状不变、按钮不丢', () => {
  it('空间不足时按实际内容换行，运行中也保留整个动作组', () => {
    render(<MentionInput />)
    expect(row().className).toMatch(/(^|\s)flex-wrap(\s|$)/)
    expect(row().className).toMatch(/\bgroup\/tb\b/)
  })

  it('Agent 标签不收缩、不折行', () => {
    render(<MentionInput />)
    const chip = screen.getByText('Agent')
    expect(chip.className).toMatch(/\bshrink-0\b/)
    expect(chip.className).toMatch(/whitespace-nowrap/)
  })

  it('Send 在右侧动作组里:整组 ml-auto 贴右、不收缩', () => {
    render(<MentionInput />)
    const group = screen.getByRole('button', { name: 'Send' }).parentElement as HTMLElement
    expect(group.parentElement).toBe(row())
    expect(group.className).toMatch(/\bml-auto\b/)
    expect(group.className).toMatch(/\bshrink-0\b/)
  })

  it('不再有把按钮挤出去的 flex-1 弹性占位', () => {
    render(<MentionInput />)
    const spacer = Array.from(row().children).find((el) => el.tagName === 'DIV' && el.className.trim() === 'flex-1')
    expect(spacer).toBeUndefined()
  })

  it('运行中输入和清空草稿，Steer 与 Stop 交替占用同一格', () => {
    useAgentChatStore.setState({ isRunning: true, threadId: 't1', input: '' })
    render(<MentionInput />)
    const field = screen.getByRole('textbox')
    const slot = screen.getByRole('button', { name: 'Stop' }).closest('[data-turn-action]')!
    expect(slot.className).toMatch(/\bml-auto\b/)
    expect(screen.queryByRole('button', { name: 'Steer' })).toBeNull()
    fireEvent.change(field, { target: { value: '补充一句' } })
    expect(slot.contains(screen.getByRole('button', { name: 'Steer' }))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    fireEvent.change(field, { target: { value: '   ' } })
    expect(slot.contains(screen.getByRole('button', { name: 'Stop' }))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Steer' })).toBeNull()
  })

  // 先 npm run build:vite，再设 CHECK_TOOLBAR_LAYOUT=1 运行此文件。
  // jsdom 负责生成真实组件 DOM，Chromium 负责排版；不连接服务、不启动麦克风。
  it.runIf(process.env.CHECK_TOOLBAR_LAYOUT === '1')('Stop and Steer share a stable, clickable slot across panel widths', async () => {
    const { createRequire } = await import('node:module')
    const { readFileSync, readdirSync } = await import('node:fs')
    const { chromium } = createRequire(import.meta.url)('@playwright/test') as typeof import('@playwright/test')
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
    try {
      const page = await browser.newPage()
      await page.route('**/*', (route) => route.abort())
      await page.setContent('<aside class="fixed right-0 top-0 flex flex-col border-l"><footer class="p-3"></footer></aside>')
      const assets = 'dist/renderer/assets'
      const css = readdirSync(assets).filter((name) => name.endsWith('.css'))
        .map((name) => readFileSync(assets + '/' + name, 'utf8'))
        .filter((text) => text.includes('.dictation-composer') || text.includes('.flex-wrap{'))
      expect(css.some((text) => text.includes('.dictation-composer'))).toBe(true)
      expect(css.some((text) => text.includes('.flex-wrap{'))).toBe(true)
      await page.addStyleTag({ path: 'dist/renderer/css/base.css' })
      for (const content of css) await page.addStyleTag({ content })
      const widths = Array.from({ length: 361 }, (_, i) => i + 360)
      const cases = widths.map((width) => ({ width, ...toolbarCompactFlags(width - 25) }))
      useAgentChatStore.setState({ isRunning: true, threadId: 't1' })
      for (const enabled of [false, true]) {
        useAgentChatStore.setState({ input: '' })
        useVoiceStore.setState({ asr: { enabled, running: false, loading: false } })
        const view = render(<MentionInput />)
        const toolbar = () => view.container.querySelector('[data-toolbar-row]')!.outerHTML
        const variants = [toolbar()]
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '补充一句' } })
        variants.push(toolbar())
        fireEvent.click(screen.getByRole('button', { name: '更多回复操作' }))
        variants.push(toolbar())
        view.unmount()
        const clipped = await page.evaluate(({ variants, cases }) => {
          const panel = document.querySelector('aside')!
          // 菜单向上展开，预留输入框高度。
          panel.style.top = '180px'
          const positions = new Map<number, DOMRect>()
          return variants.flatMap((html, index) => {
            document.querySelector('footer')!.innerHTML = html
            const row = document.querySelector<HTMLElement>('[data-toolbar-row]')!
            const slot = row.querySelector<HTMLElement>('[data-turn-action]')!
            const buttons = Array.from(slot.querySelectorAll('button'))
            return cases.filter(({ width, c1, c2 }) => {
              panel.style.width = width + 'px'
              row.toggleAttribute('data-c1', c1)
              row.toggleAttribute('data-c2', c2)
              const rect = slot.getBoundingClientRect()
              const before = positions.get(width)
              if (!before) positions.set(width, rect)
              if (before && (before.x !== rect.x || before.y !== rect.y ||
                before.width !== rect.width || before.height !== rect.height)) return true
              const bounds = row.getBoundingClientRect()
              return buttons.length !== index + 1 || buttons.some((button) => {
                const b = button.getBoundingClientRect()
                const center = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
                return b.left < bounds.left - 0.5 || b.right > bounds.right + 0.5 || !button.contains(center)
              })
            }).map(({ width }) => ({ width, index }))
          })
        }, { variants, cases })
        expect(clipped).toEqual([])
      }
      await page.evaluate(() => { document.querySelector('aside')!.style.top = '0' })
      useAgentChatStore.setState({ isRunning: false, input: '今天先把听写改好。\n停下来以后，我想再看一遍内容，然后自己决定什么时候发送。' })
      for (const pending of [false, true]) {
        useVoiceStore.setState({
          asr: { enabled: true, running: true, loading: false },
          listeningSince: Date.now() - 16_000,
          inputLevels: Array.from({ length: 130 }, (_, i) => (0.5 + Math.sin(i * 0.3) * 0.4) * Math.abs(Math.cos(i / 8))),
          commitPending: pending ? { since: Date.now(), delayMs: 60_000 } : null,
        })
        const view = render(<MentionInput />)
        const html = view.container.querySelector('.agent-composer')!.outerHTML
        view.unmount()
        const clipped = await page.evaluate(({ html, cases }) => {
          const panel = document.querySelector('aside')!
          document.querySelector('footer')!.innerHTML = html
          const controls = document.querySelector<HTMLElement>('.dictation-controls')!
          const row = document.querySelector<HTMLElement>('[data-toolbar-row]')!
          const buttons = Array.from(panel.querySelectorAll('button')).filter((button) =>
            controls.contains(button) || button.textContent === 'Send' || button.ariaLabel === '更多添加方式')
          return cases.filter(({ width, c1, c2 }) => {
            panel.style.width = width + 'px'
            row.toggleAttribute('data-c1', c1)
            row.toggleAttribute('data-c2', c2)
            const bounds = controls.getBoundingClientRect()
            const wave = controls.querySelector('svg.dictation-levels')!.getBoundingClientRect()
            return buttons.length !== 5 || wave.width < 1 || buttons.some((button) => {
              const rect = button.getBoundingClientRect()
              const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
              const parent = controls.contains(button) ? bounds : row.getBoundingClientRect()
              return rect.left < parent.left - 0.5 || rect.right > parent.right + 0.5 || !button.contains(center)
            })
          })
        }, { html, cases })
        expect(clipped).toEqual([])
        if (!pending && process.env.DICTATION_PREVIEW) {
          await page.locator('footer').screenshot({ path: process.env.DICTATION_PREVIEW })
        }
      }
    } finally {
      await browser.close()
    }
  })

  it('宽度充足:没有任何收纳标记', () => {
    mockRowWidth(900)
    render(<MentionInput />)
    expect(row().hasAttribute('data-c1')).toBe(false)
    expect(row().hasAttribute('data-c2')).toBe(false)
  })

  it('行宽随面板变窄逐级打上 c1 → c2,变宽后又恢复', () => {
    const layout = mockRowWidth(900)
    render(<MentionInput />)

    layout.resize(580)
    expect(row().hasAttribute('data-c1')).toBe(true)
    expect(row().hasAttribute('data-c2')).toBe(false)

    layout.resize(500)
    expect(row().hasAttribute('data-c2')).toBe(true)

    layout.resize(900)
    expect(row().hasAttribute('data-c1')).toBe(false)
  })

  it('收纳时每个按钮仍在 DOM 里,可点、有名字(文字收起不等于按钮消失)', () => {
    const layout = mockRowWidth(900)
    render(<MentionInput />)
    layout.resize(400)
    expect(screen.getByRole('button', { name: /^选择模型：/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^出图渠道：/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /切换到 (Plan|Default)/ })).toBeTruthy()
    expect(screen.getByTestId('agent-voice-mic')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('四颗主药丸高度固定同为 27px:收起文字(图标态)时高度不变,形状不变', () => {
    render(<MentionInput />)
    const model = screen.getByRole('button', { name: /^选择模型：/ })
    const image = screen.getByRole('button', { name: /^出图渠道：/ })
    const collab = screen.getByRole('button', { name: /切换到 (Plan|Default)/ }).parentElement as HTMLElement
    const voice = screen.getByRole('group', { name: '语音' })
    for (const el of [model, image, collab, voice]) {
      expect(el.className).toMatch(/\bh-\[27px\]/)
    }
  })

  it('协作模式 / 语音药丸本身不收缩(只靠收起文字让位),形状才不会被挤扁', () => {
    render(<MentionInput />)
    const collab = screen.getByRole('button', { name: /切换到 (Plan|Default)/ }).parentElement as HTMLElement
    const voice = screen.getByRole('group', { name: '语音' })
    expect(collab.className).toMatch(/\bshrink-0\b/)
    expect(voice.className).toMatch(/\bshrink-0\b/)
  })

  it('模型药丸:名称用省略号收短、不折行;推理等级徽标不收缩,窄到 c1 时先收起让给名称', () => {
    render(<MentionInput />)
    const model = screen.getByRole('button', { name: /^选择模型：/ })
    expect(model.className).toMatch(/whitespace-nowrap/)
    expect(model.className).toMatch(/\bmin-w-0\b/)
    expect(model.className).toMatch(/\bw-full\b/)
    expect(model.parentElement?.className).toMatch(/min-w-\[5rem\]/)
    const label = model.querySelector('span.font-medium') as HTMLElement
    expect(label.className).toMatch(/\btruncate\b/)
    expect(label.className).toMatch(/\bmin-w-0\b/)
    const badge = model.querySelector('span.uppercase') as HTMLElement
    expect(badge.className).toMatch(/\bshrink-0\b/)
    expect(badge.className).toMatch(/group-data-\[c1\]\/tb:hidden!/)
    for (const svg of Array.from(model.querySelectorAll('svg'))) {
      expect(svg.getAttribute('class')).toMatch(/\bshrink-0\b/)
    }
    // 完整名称始终在 title / aria-label 里
    expect(model.getAttribute('title')).toBeTruthy()
  })

  it('模型弹层夹在视口内:窄视口下自动收窄并切换堆叠布局、不冲出右边界', () => {
    const origWidth = window.innerWidth
    const origHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 324 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
    try {
      render(<MentionInput />)
      const model = screen.getByRole('button', { name: /^选择模型：/ })
      const rect = (left: number, width: number) =>
        ({ left, right: left + width, top: 600, bottom: 624, width, height: 24, x: left, y: 600, toJSON: () => ({}) }) as DOMRect
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this === model) return rect(220, 90)
        return rect(0, 0)
      })
      fireEvent.click(model)
      const popover = screen.getByTestId('model-picker-popover')
      expect(popover.style.width).toBe('308px')
      expect(popover.style.left).toBe('8px')
      expect(popover.getAttribute('data-layout')).toBe('stacked')
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight })
    }
  })

  it('c2 级:协作模式文字 / 待机语音字样靠 group 变体收起,按钮本身保留', () => {
    render(<MentionInput />)
    const collabLabel = screen.getByText(/^(Default|Plan)$/)
    expect(collabLabel.className).toMatch(/group-data-\[c2\]\/tb:hidden/)
    const micLabel = screen.getByText('语音', { selector: 'span' })
    expect(micLabel.className).toMatch(/group-data-\[c1\]\/tb:hidden/)
  })
})
