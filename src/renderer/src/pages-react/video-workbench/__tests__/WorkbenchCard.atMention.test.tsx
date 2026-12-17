// WorkbenchCard ↔ RichPromptInput 跨卡 @ 引用联调单测:
// 1) 同页其他卡片素材按页面顺序标出 #01 图片1 + 文件名 + 卡片摘要 + 目标槽位(+图片N)
// 2) 选中后真正把该素材加入本卡并写进提示词
// 3) 不支持参考图的模式(如 text2video)过滤掉不兼容跨卡素材
// 4) 本卡参考素材已满时点击跨卡项给出明确提示而不是静默失效

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetWorkbenchStoreForTest,
  useVideoWorkbenchStore,
} from '../../../features/video-workbench/store'
import { resetWorkbenchDbForTest } from '../../../features/video-workbench/WorkbenchDb'
import { WorkbenchCard } from '../WorkbenchCard'
import { useToastStore } from '../../../stores/useToastStore'

beforeEach(() => {
  resetWorkbenchStoreForTest()
  resetWorkbenchDbForTest()
  useToastStore.setState({ toasts: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function typeAt(editor: HTMLElement, text = '@'): Promise<void> {
  await act(async () => {
    editor.focus()
    editor.textContent = text
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    fireEvent.input(editor)
  })
}

describe('WorkbenchCard 跨卡 @ 素材来源标注与加入本卡', () => {
  it('按页面 order 标出来源卡号与槽位(#01 Image1),选中后加入本卡并写入 @ImageN', async () => {
    const store = useVideoWorkbenchStore.getState()
    const [c1, c2] = store.addCards([
      {
        prompt: '绿青馆大广间开场镜头',
        mode: 'multimodal_ref',
        referenceImages: [{ name: '0001.jpg', src: 'data:image/png;base64,CARD1IMG' }],
      },
      {
        prompt: '',
        mode: 'multimodal_ref',
        referenceImages: [{ name: '0024.jpg', src: 'data:image/png;base64,CARD2IMG' }],
      },
    ])
    // 故意把 store 里的 cards 数组倒序(但保持 order: c1=0, c2=1),验证标号仍按页面顺序 #01
    useVideoWorkbenchStore.setState((s) => ({
      cards: [...s.cards].reverse(),
    }))
    const card2 = useVideoWorkbenchStore.getState().cards.find((c) => c.id === c2)!

    render(<WorkbenchCard card={card2} index={1} onDragStateChange={vi.fn()} />)
    const editor = screen.getByRole('textbox')
    await typeAt(editor, '@')

    const popup = await screen.findByTestId('vw-at-popup')
    // 本卡素材组与本页其他卡片素材组分明
    const groups = Array.from(popup.querySelectorAll('.vw-at-group-label')).map((el) => el.getAttribute('data-group'))
    expect(groups).toEqual(['existing', 'material'])
    // 来源清晰标出 #01 Image1、真实文件名 0001.jpg、卡片摘要、以及加入本卡后的目标槽位 +Image2
    const crossBtn = screen.getByRole('button', { name: /#01 Image1/ })
    expect(crossBtn.textContent).toContain('0001.jpg')
    expect(crossBtn.textContent).toContain('绿青馆大广间开场镜头')
    expect(crossBtn.textContent).toContain('+Image2')
    // 缩略图直接展示
    const img = crossBtn.querySelector<HTMLImageElement>('img.vw-at-thumb')
    expect(img?.src).toBe('data:image/png;base64,CARD1IMG')

    await act(async () => {
      fireEvent.click(crossBtn)
    })

    const updated = useVideoWorkbenchStore.getState().cards.find((c) => c.id === c2)!
    expect(updated.referenceImages).toHaveLength(2)
    expect(updated.referenceImages[1].name).toBe('0001.jpg')
    expect(updated.referenceImages[1].src).toBe('data:image/png;base64,CARD1IMG')
    expect(updated.prompt).toContain('@Image2')
    expect(updated.prompt.startsWith('@Image2 ') || updated.prompt.includes(' @Image2 ')).toBe(true)
    expect(c1).toBeTruthy()
  })

  it('文生视频模式(不支持参考图)过滤掉不兼容的跨卡图片素材', async () => {
    const store = useVideoWorkbenchStore.getState()
    const [, c2] = store.addCards([
      {
        prompt: '第一镜',
        mode: 'multimodal_ref',
        referenceImages: [{ name: '0001.jpg', src: 'data:image/png;base64,CARD1IMG' }],
      },
      {
        prompt: '',
        mode: 'text2video',
      },
    ])
    const card2 = useVideoWorkbenchStore.getState().cards.find((c) => c.id === c2)!

    render(<WorkbenchCard card={card2} index={1} onDragStateChange={vi.fn()} />)
    await typeAt(screen.getByRole('textbox'), '@')
    expect(screen.queryByRole('button', { name: /0001\.jpg/ })).toBeNull()
  })

  it('本卡参考图已满时点击跨卡素材:弹出警告提示而不是静默失效', async () => {
    const store = useVideoWorkbenchStore.getState()
    // firstLast 模式最多 2 张参考图
    const [, c2] = store.addCards([
      {
        prompt: '第一镜',
        mode: 'multimodal_ref',
        referenceImages: [{ name: '0003.jpg', src: 'data:image/png;base64,CARD1IMG' }],
      },
      {
        prompt: '',
        mode: 'first_last_frame',
        referenceImages: [
          { name: 'f1.jpg', src: 'data:image/png;base64,F1' },
          { name: 'f2.jpg', src: 'data:image/png;base64,F2' },
        ],
      },
    ])
    const card2 = useVideoWorkbenchStore.getState().cards.find((c) => c.id === c2)!

    render(<WorkbenchCard card={card2} index={1} onDragStateChange={vi.fn()} />)
    await typeAt(screen.getByRole('textbox'), '@')
    const crossBtn = await screen.findByRole('button', { name: /0003\.jpg/ })
    await act(async () => {
      fireEvent.click(crossBtn)
    })

    const updated = useVideoWorkbenchStore.getState().cards.find((c) => c.id === c2)!
    expect(updated.referenceImages).toHaveLength(2)
    expect(useToastStore.getState().toasts.some((t) => t.message.includes('已达上限'))).toBe(true)
  })
})
