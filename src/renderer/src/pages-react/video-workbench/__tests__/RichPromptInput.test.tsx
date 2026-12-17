// RichPromptInput 单测:纯文本↔chip HTML 互转 + @ 建议弹层(分组/滚轮)+
// 人像库/跨卡素材建议回填。

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortraitAssetItem } from '../../../features/portrait-library/portraitLibraryShared'
import {
  RichPromptInput,
  computePopupPosition,
  extractPlainText,
  textToHtml,
  type PageMaterialRef,
  type PromptMediaRef,
} from '../RichPromptInput'

const REFS: PromptMediaRef[] = [
  { kind: 'image', index1: 1, name: '猫.png', thumbSrc: 'data:image/png;base64,AAA' },
  { kind: 'video', index1: 1, name: '走路.mp4' },
]

afterEach(() => {
  cleanup()
})

/** 在编辑器里模拟输入文本并把光标落到末尾(jsdom 无真实输入法)。 */
async function typeInEditor(editor: HTMLElement, text: string): Promise<void> {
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

describe('textToHtml / extractPlainText 互转', () => {
  it('token 渲染为不可编辑 chip(有缩略图用 img,无则 emoji)', () => {
    const html = textToHtml('一只【@图片1】和【@视频1】', REFS)
    expect(html).toContain('vw-token-node')
    expect(html).toContain('contenteditable="false"')
    expect(html).toContain('data-token="【@图片1】"')
    expect(html).toContain('<img src="data:image/png;base64,AAA"')
    expect(html).toContain('vw-token-emoji') // 视频无缩略图 → emoji
  })

  it('Seed Audio 的 @Audio1 / @Video1 / @Image1 也渲染成 chip', () => {
    const html = textToHtml('用 @Audio1 配 @Video2', [])
    expect(html).toContain('data-token="@Audio1"')
    expect(html).toContain('data-token="@Video2"')
    expect(html).toContain('vw-token-label">Audio1')
  })

  it('HTML 特殊字符被转义,换行转 br', () => {
    const html = textToHtml('<b>x</b>\ny', [])
    expect(html).toBe('&lt;b&gt;x&lt;/b&gt;<br>y')
  })

  it('extractPlainText 从 chip DOM 还原 token 文本(round-trip)', () => {
    const div = document.createElement('div')
    div.innerHTML = textToHtml('前【@图片1】后\n尾', REFS)
    expect(extractPlainText(div)).toBe('前【@图片1】后\n尾')
  })
})

describe('RichPromptInput @ 建议', () => {
  it('输入 @图 呼出建议弹层并列出已有素材;点击插入 token', async () => {
    const onChange = vi.fn()
    render(
      <RichPromptInput value="" mediaRefs={REFS} onChange={onChange} />,
    )
    const editor = screen.getByRole('textbox')
    // jsdom 没有真实输入法:直接改 DOM + 触发 input 事件
    await act(async () => {
      editor.focus()
      editor.textContent = '@图'
      // 光标落在文本末尾(detectAtTrigger 需要 selection)
      const range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      fireEvent.input(editor)
    })
    const popup = await screen.findByTestId('vw-at-popup')
    expect(popup.textContent).toContain('Image1')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Image1/ }))
    })
    expect(onChange).toHaveBeenLastCalledWith('@Image1 ')
  })

  it('人像库建议:选中先 onPickAsset 回填素材,再按返回序号插 token', async () => {
    const asset: PortraitAssetItem = {
      id: 'row1',
      kind: 'image',
      name: '赛博猫',
      assetUrl: 'asset://abc',
      assetId: 'abc',
      previewUrl: 'https://cdn/x.jpg',
    }
    const onChange = vi.fn()
    const onPickAsset = vi.fn(() => ({ kind: 'image' as const, index1: 3 }))
    const searchAssets = vi.fn(async () => [asset])
    render(
      <RichPromptInput
        value=""
        mediaRefs={[]}
        onChange={onChange}
        onPickAsset={onPickAsset}
        searchAssets={searchAssets}
      />,
    )
    const editor = screen.getByRole('textbox')
    await act(async () => {
      editor.focus()
      editor.textContent = '@赛博'
      const range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      fireEvent.input(editor)
    })
    const item = await screen.findByRole('button', { name: /赛博猫/ })
    await act(async () => {
      fireEvent.click(item)
    })
    expect(onPickAsset).toHaveBeenCalledWith(asset)
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('@Image3'))
  })
})

describe('@ 建议分组(本卡素材 / 本页其他卡片素材 / 人像库)', () => {
  const PAGE_MATERIAL: PageMaterialRef = {
    kind: 'image',
    material: { name: '0001.jpg', src: 'data:image/png;base64,OTHER' },
    thumbSrc: 'data:image/png;base64,OTHER',
    sourceCardNumber: 1,
    sourceIndex1: 1,
    sourceCardSummary: '绿青馆大广间开场',
  }
  const ASSET: PortraitAssetItem = {
    id: 'row1',
    kind: 'image',
    name: '赛博猫',
    assetUrl: 'asset://abc',
    assetId: 'abc',
    previewUrl: 'https://cdn/x.jpg',
  }

  it('本卡素材 / 本页其他卡片素材 / 人像库三组独立分隔,并展示来源卡号、文件名与目标槽位', async () => {
    render(
      <RichPromptInput
        value=""
        mediaRefs={REFS}
        onChange={vi.fn()}
        getPageMaterials={() => [PAGE_MATERIAL]}
        searchAssets={async () => [ASSET]}
      />,
    )
    await typeInEditor(screen.getByRole('textbox'), '@')
    const popup = await screen.findByTestId('vw-at-popup')
    await screen.findByRole('button', { name: /赛博猫/ })

    const text = popup.textContent ?? ''
    const iOwnHeader = text.indexOf('本卡素材')
    const iExisting = text.indexOf('Image1')
    const iPageHeader = text.indexOf('本页其他卡片素材')
    const iCross = text.indexOf('#01 Image1')
    const iCrossFile = text.indexOf('0001.jpg')
    const iTargetBadge = text.indexOf('+Image2')
    const iAssetHeader = text.indexOf('人像库')
    const iAsset = text.indexOf('赛博猫')
    expect(iOwnHeader).toBeGreaterThanOrEqual(0)
    expect(iExisting).toBeGreaterThan(iOwnHeader)
    expect(iPageHeader).toBeGreaterThan(iExisting)
    expect(iCross).toBeGreaterThan(iPageHeader)
    expect(iCrossFile).toBeGreaterThan(iCross)
    expect(iTargetBadge).toBeGreaterThan(iCrossFile)
    expect(iAssetHeader).toBeGreaterThan(iCross)
    expect(iAsset).toBeGreaterThan(iAssetHeader)
    // 三个分组标题都不是按钮(不参与键盘高亮),且彼此独立隔开
    const headers = popup.querySelectorAll('.vw-at-group-label')
    expect(headers).toHaveLength(3)
    expect(headers[0].getAttribute('data-group')).toBe('existing')
    expect(headers[1].getAttribute('data-group')).toBe('material')
    expect(headers[2].getAttribute('data-group')).toBe('asset')
  })

  it('跨卡素材按来源卡号(#01)/文件名/卡片摘要均可搜索过滤', async () => {
    const secondPageMat: PageMaterialRef = {
      kind: 'image',
      material: { name: '0024.jpg', src: 'data:image/png;base64,SECOND' },
      thumbSrc: 'data:image/png;base64,SECOND',
      sourceCardNumber: 4,
      sourceIndex1: 2,
      sourceCardSummary: '女王金冠特写',
    }
    render(
      <RichPromptInput
        value=""
        mediaRefs={[]}
        onChange={vi.fn()}
        getPageMaterials={() => [PAGE_MATERIAL, secondPageMat]}
      />,
    )
    const editor = screen.getByRole('textbox')
    await typeInEditor(editor, '@#04')
    const popup = await screen.findByTestId('vw-at-popup')
    expect(popup.textContent).toContain('#04 Image2')
    expect(popup.textContent).toContain('0024.jpg')
    expect(popup.textContent).not.toContain('#01 Image1')

    await typeInEditor(editor, '@金冠')
    expect(popup.textContent).toContain('#04 Image2')
    expect(popup.textContent).not.toContain('#01 Image1')
  })

  it('本页其他卡片的本地路径图片自动经缩略图解析出 <img> 而非 emoji 占位', async () => {
    const prevApi = (window as unknown as { electronAPI?: unknown }).electronAPI
    const prevCreate = URL.createObjectURL
    const prevRevoke = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-local-0001')
    URL.revokeObjectURL = vi.fn()
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = {
      attachments: {
        readMediaThumb: vi.fn().mockResolvedValue({
          ok: true,
          base64: 'AAAA',
          mime: 'image/jpeg',
        }),
      },
    }
    try {
      const localOther: PageMaterialRef = {
        kind: 'image',
        material: { name: '0001.jpg', src: 'C:\\manga\\0001.jpg' },
        sourceCardNumber: 1,
        sourceIndex1: 1,
      }
      render(
        <RichPromptInput
          value=""
          mediaRefs={[]}
          onChange={vi.fn()}
          getPageMaterials={() => [localOther]}
        />,
      )
      await typeInEditor(screen.getByRole('textbox'), '@')
      const popup = await screen.findByTestId('vw-at-popup')
      await vi.waitFor(() => {
        const img = popup.querySelector<HTMLImageElement>('button[data-source="material"] img.vw-at-thumb')
        expect(img).not.toBeNull()
        expect(img?.src).toBe('blob:mock-local-0001')
      })
    } finally {
      ;(window as unknown as { electronAPI?: unknown }).electronAPI = prevApi
      URL.createObjectURL = prevCreate
      URL.revokeObjectURL = prevRevoke
    }
  })

  it('选中跨卡素材后父层紧接着更新 mediaRefs:chip 立刻拿到真实缩略图(不被 skipSync 吞掉)', async () => {
    let currentRefs: PromptMediaRef[] = []
    let currentVal = ''
    const { rerender } = render(
      <RichPromptInput
        value={currentVal}
        mediaRefs={currentRefs}
        onChange={(v) => {
          currentVal = v
        }}
        getPageMaterials={() => [PAGE_MATERIAL]}
        onPickMaterial={() => ({ kind: 'image', index1: 1 })}
      />,
    )
    const editor = screen.getByRole('textbox')
    await typeInEditor(editor, '@')
    const item = await screen.findByRole('button', { name: /#01 Image1/ })
    await act(async () => {
      fireEvent.click(item)
    })
    // 父组件同步把新加入的素材塞进 mediaRefs 并回传更新后的 value
    currentRefs = [{ kind: 'image', index1: 1, name: '0001.jpg', thumbSrc: 'data:image/png;base64,OTHER' }]
    rerender(
      <RichPromptInput
        value={currentVal}
        mediaRefs={currentRefs}
        onChange={(v) => {
          currentVal = v
        }}
        getPageMaterials={() => [PAGE_MATERIAL]}
        onPickMaterial={() => ({ kind: 'image', index1: 1 })}
      />,
    )
    const chipImg = editor.querySelector<HTMLImageElement>('.vw-token-node img.vw-token-thumb')
    expect(chipImg).not.toBeNull()
    expect(chipImg?.src).toBe('data:image/png;base64,OTHER')
  })

  // 2026-09-22 反馈:「只能 @ 12 张素材,有多少就能 @ 多少,视频 音频 音乐都要有」。
  // 病根是弹层总数硬顶 12:本卡 22 张图先把名额占满,13–22 号图和排在后面的
  // 视频、音频全被切掉。本卡素材是「第 N 张 = reference N」的硬绑定,一个都不能少。
  it('本卡 22 图 + 3 视频 + 2 音频:@ 弹层一个不少地列出全部 27 个,其他组仍在后面', async () => {
    const many: PromptMediaRef[] = [
      ...Array.from({ length: 22 }, (_, i) => ({ kind: 'image' as const, index1: i + 1, name: `图${i + 1}.png` })),
      ...Array.from({ length: 3 }, (_, i) => ({ kind: 'video' as const, index1: i + 1, name: `片${i + 1}.mp4` })),
      ...Array.from({ length: 2 }, (_, i) => ({ kind: 'audio' as const, index1: i + 1, name: `曲${i + 1}.mp3` })),
    ]
    render(
      <RichPromptInput
        value=""
        mediaRefs={many}
        onChange={vi.fn()}
        getPageMaterials={() => [PAGE_MATERIAL]}
        searchAssets={async () => [ASSET]}
      />,
    )
    await typeInEditor(screen.getByRole('textbox'), '@')
    const popup = await screen.findByTestId('vw-at-popup')
    await screen.findByRole('button', { name: /赛博猫/ })

    // 本卡素材全在:第 13 张、第 22 张、视频 3、音频 2 都要能选到
    expect(screen.getByRole('button', { name: /Image13/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Image22/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Video3/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Audio2/ })).toBeTruthy()
    const existing = popup.querySelectorAll('button[data-source="existing"]')
    expect(existing).toHaveLength(27)
    // 其他卡片素材与人像库不被本卡素材挤掉
    expect(screen.getByRole('button', { name: /0001\.jpg/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /赛博猫/ })).toBeTruthy()
  })

  it('键盘上下键跨组移动高亮,Enter 提交人像库项', async () => {
    const onChange = vi.fn()
    const onPickAsset = vi.fn(() => ({ kind: 'image' as const, index1: 2 }))
    render(
      <RichPromptInput
        value=""
        mediaRefs={[REFS[0]]}
        onChange={onChange}
        onPickAsset={onPickAsset}
        searchAssets={async () => [ASSET]}
      />,
    )
    const editor = screen.getByRole('textbox')
    await typeInEditor(editor, '@')
    await screen.findByRole('button', { name: /赛博猫/ })

    // 初始高亮在「本卡素材」组第 1 项
    expect(screen.getByRole('button', { name: /Image1/ }).className).toContain('vw-at-active')
    // ↓ 跨过组边界移到「人像库」项
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'ArrowDown' })
    })
    expect(screen.getByRole('button', { name: /赛博猫/ }).className).toContain('vw-at-active')
    // ↑ 回到本卡素材组
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'ArrowUp' })
    })
    expect(screen.getByRole('button', { name: /Image1/ }).className).toContain('vw-at-active')

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'ArrowDown' })
    })
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })
    expect(onPickAsset).toHaveBeenCalledWith(ASSET)
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('@Image2'))
  })

  it('选中其他卡片素材:onPickMaterial 入本卡并按返回序号插 token', async () => {
    const onChange = vi.fn()
    const onPickMaterial = vi.fn(() => ({ kind: 'image' as const, index1: 5 }))
    render(
      <RichPromptInput
        value=""
        mediaRefs={[]}
        onChange={onChange}
        getPageMaterials={() => [PAGE_MATERIAL]}
        onPickMaterial={onPickMaterial}
      />,
    )
    await typeInEditor(screen.getByRole('textbox'), '@')
    const item = await screen.findByRole('button', { name: /#01 Image1/ })
    await act(async () => {
      fireEvent.click(item)
    })
    expect(onPickMaterial).toHaveBeenCalledWith(PAGE_MATERIAL)
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('@Image5'))
  })
})

describe('@ 弹层滚动跟随与视口防错位', () => {
  it('computePopupPosition:常规放在光标下方,接近底部时自动翻转到上方,滚出可视区返回 null', () => {
    const clip = { top: 60, bottom: 700, left: 0, right: 1200 }
    const vp = { width: 1280, height: 800 }
    const size = { width: 340, height: 240 }

    // 正常空间足够 → 放在光标下方 24px
    expect(computePopupPosition({ top: 200, left: 100 }, clip, size, vp)).toEqual({ top: 224, left: 100 })
    // 靠近右侧边缘 → 水平夹在视口内
    expect(computePopupPosition({ top: 200, left: 1180 }, clip, size, vp)).toEqual({ top: 224, left: 932 })
    // 靠近视口底部(620+24+240 > 792)→ 自动翻到光标上方(620-240-6 = 374)
    expect(computePopupPosition({ top: 620, left: 100 }, clip, size, vp)).toEqual({ top: 374, left: 100 })
    // 光标已滚出裁切区顶部(< 60-4)→ 返回 null(关闭弹层)
    expect(computePopupPosition({ top: 40, left: 100 }, clip, size, vp)).toBeNull()
    // 光标已滚出裁切区底部(> 700+4)→ 返回 null(关闭弹层)
    expect(computePopupPosition({ top: 720, left: 100 }, clip, size, vp)).toBeNull()
  })

  it('外部容器滚动时弹层跟随最新光标位置;光标滚出可视区后自动关闭;弹层自身滚动不受影响', async () => {
    const scrollBox = document.createElement('div')
    scrollBox.style.overflowY = 'auto'
    document.body.appendChild(scrollBox)
    try {
      let caretTop = 260
      let editorTop = 180
      let editorBottom = 340

      const { container } = render(<RichPromptInput value="" mediaRefs={REFS} onChange={vi.fn()} />, {
        container: scrollBox,
      })
      const editor = container.querySelector<HTMLElement>('[role="textbox"]')!
      vi.spyOn(scrollBox, 'getBoundingClientRect').mockImplementation(
        () => ({ top: 60, bottom: 720, left: 0, right: 1200, width: 1200, height: 660, x: 0, y: 60, toJSON: () => ({}) } as DOMRect),
      )
      vi.spyOn(editor, 'getBoundingClientRect').mockImplementation(
        () =>
          ({
            top: editorTop,
            bottom: editorBottom,
            left: 80,
            right: 900,
            width: 820,
            height: editorBottom - editorTop,
            x: 80,
            y: editorTop,
            toJSON: () => ({}),
          }) as DOMRect,
      )
      const prevGetClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        writable: true,
        value: () =>
          [{ top: caretTop, left: 140, bottom: caretTop + 18, right: 142, width: 2, height: 18, x: 140, y: caretTop }] as unknown as DOMRectList,
      })
      try {
        await typeInEditor(editor, '@')
        const popup = await screen.findByTestId('vw-at-popup')
        expect(popup.style.top).toBe('284px')

        // 弹层自身滚动列表 → 不关闭、不位移
        await act(async () => {
          popup.dispatchEvent(new Event('scroll', { bubbles: false }))
        })
        expect(screen.queryByTestId('vw-at-popup')).not.toBeNull()
        expect(popup.style.top).toBe('284px')

        // 用户滚动外部页面滚轮(光标随卡片上移 100px)→ 弹层实时跟随上移 100px,不错位
        caretTop = 160
        editorTop = 80
        editorBottom = 240
        await act(async () => {
          scrollBox.dispatchEvent(new Event('scroll', { bubbles: false }))
        })
        expect(screen.queryByTestId('vw-at-popup')).not.toBeNull()
        expect(popup.style.top).toBe('184px')

        // 继续大幅滚动让光标滚出顶部可视区 → 弹层自动关闭,绝不悬空盖住下方视频
        caretTop = 30
        editorTop = -40
        editorBottom = 100
        await act(async () => {
          scrollBox.dispatchEvent(new Event('scroll', { bubbles: false }))
        })
        expect(screen.queryByTestId('vw-at-popup')).toBeNull()
      } finally {
        if (prevGetClientRects) Object.defineProperty(Range.prototype, 'getClientRects', prevGetClientRects)
        else delete (Range.prototype as unknown as Record<string, unknown>).getClientRects
      }
    } finally {
      scrollBox.remove()
    }
  })
})

describe('@ 弹层滚轮不穿透页面', () => {
  function defineScroll(el: HTMLElement, { top, height, client }: { top: number; height: number; client: number }) {
    Object.defineProperty(el, 'scrollTop', { value: top, writable: true, configurable: true })
    Object.defineProperty(el, 'scrollHeight', { value: height, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: client, configurable: true })
  }

  async function openPopup(): Promise<HTMLElement> {
    render(<RichPromptInput value="" mediaRefs={REFS} onChange={vi.fn()} />)
    await typeInEditor(screen.getByRole('textbox'), '@')
    return await screen.findByTestId('vw-at-popup')
  }

  it('列表已到底继续下滚 → preventDefault(不带动页面)', async () => {
    const popup = await openPopup()
    defineScroll(popup, { top: 300, height: 500, client: 200 })
    const ev = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })
    popup.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('列表在顶部继续上滚 → preventDefault', async () => {
    const popup = await openPopup()
    defineScroll(popup, { top: 0, height: 500, client: 200 })
    const ev = new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true })
    popup.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('列表中段可滚 → 不 preventDefault(列表自己滚),但一律不冒泡到页面', async () => {
    const popup = await openPopup()
    defineScroll(popup, { top: 100, height: 500, client: 200 })
    const bodySpy = vi.fn()
    document.body.addEventListener('wheel', bodySpy)
    const ev = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })
    popup.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(bodySpy).not.toHaveBeenCalled()
    document.body.removeEventListener('wheel', bodySpy)
  })
})
