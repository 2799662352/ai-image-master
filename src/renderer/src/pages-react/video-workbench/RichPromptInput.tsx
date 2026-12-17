// 富文本提示词输入 —— 移植自 soraui JimengRichInput(contentEditable 方案)。
//
// 机制:对外 value 始终是**纯文本**(内含 ` @Image1 ` / ` @Video1 ` / ` @Audio1 `);渲染时 token
// 换成不可编辑的内联 chip(缩略图+标签),编辑时再从 DOM 反解析回纯文本。
// `@` 触发建议弹层,三个独立分组(带分隔线):
//   1. 「本卡素材」= 本卡已有素材(直接插 token);
//   2. 「本页其他卡片素材」= 当前页其他卡片素材(带真实缩略图 + 来源卡号/槽位 + 文件名,
//      onPickMaterial 自动加入本卡并插对应 token);
//   3. 「人像库」= 远程匹配素材(onPickAsset 入素材 + 插 token)。
// 键盘上下键跨组移动高亮。chip 悬停显示大图预览。
// 弹层滚轮只滚列表本身,不带动页面(wheel 边界拦截);外部页面/编辑区滚动或
// 窗口缩放时弹层实时跟随光标重定位,光标滚出可视区域则自动关闭,不悬空错位。

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { VideoWorkbenchMaterial } from '../../../../types/videoWorkbench'
import type { PortraitAssetItem } from '../../features/portrait-library/portraitLibraryShared'
import {
  applyTokenAtCursor,
  detectAtTrigger,
  mediaToken,
  parseTokenZh,
  type MediaTokenKind,
} from '../../features/video-workbench/promptTokens'
import { useMaterialThumbSrcs, type MaterialThumbEntry } from './MaterialThumb'

/** 卡片素材 → 输入框可引用的媒体项。 */
export interface PromptMediaRef {
  kind: MediaTokenKind
  /** 同类内 1 起序号(token 序号)。 */
  index1: number
  name: string
  /** 可渲染的缩略图地址(img src);无则用 emoji 占位。 */
  thumbSrc?: string
}

/** 页面其他卡片的素材(建议弹层「本页其他卡片素材」分组的跨卡条目)。 */
export interface PageMaterialRef {
  kind: MediaTokenKind
  material: VideoWorkbenchMaterial
  /** 可渲染的缩略图地址;无则由弹层经 useMaterialThumbSrcs 惰性解析,失败回落 emoji。 */
  thumbSrc?: string
  /** 来源卡片在当前页的 1 起序号(对应卡片头部 #01 / #02)。 */
  sourceCardNumber?: number
  /** 该素材在来源卡片同类槽位中的 1 起序号(对应 #01 里的 图片1 / 视频1)。 */
  sourceIndex1?: number
  /** 来源卡片的一句话摘要或提示词开头片段(便于辨认属于哪一镜)。 */
  sourceCardSummary?: string
}

interface SuggestionItem {
  key: string
  label: string
  detail: string
  /** 右侧紧凑标签(例如跨卡素材选中后会加入本卡的槽位 `+图片4`)。 */
  tag?: string
  /** 悬停完整说明(来源卡片 + 文件名 + 选中行为)。 */
  title?: string
  thumbSrc?: string
  emoji: string
  /**
   * existing = 本卡已有素材插 token;material = 页面其他卡片素材(先入本卡再插
   * token);asset = 人像库素材(先入素材再插 token)。
   */
  source: 'existing' | 'material' | 'asset'
  asset?: PortraitAssetItem
  pageMaterial?: PageMaterialRef
}

interface RichPromptInputProps {
  value: string
  disabled?: boolean
  placeholder?: string
  mediaRefs: PromptMediaRef[]
  onChange: (value: string) => void
  /**
   * 人像库建议被选中:父组件把素材加入卡片并返回其 token 序号
   * (1 起;返回 null 表示入库失败/超限,不插 token)。
   */
  onPickAsset?: (asset: PortraitAssetItem) => { kind: MediaTokenKind; index1: number } | null
  /** 搜索人像库(建议弹层「人像库」分组数据源);未提供则不出该分组。 */
  searchAssets?: (q: string) => Promise<PortraitAssetItem[]>
  /** 弹层打开时取页面其他卡片素材(「本页其他卡片素材」分组的跨卡条目)。 */
  getPageMaterials?: () => PageMaterialRef[]
  /** 跨卡素材被选中:入本卡素材并返回 token 序号(超限返回 null)。 */
  onPickMaterial?: (ref: PageMaterialRef) => { kind: MediaTokenKind; index1: number } | null
}

const KIND_EMOJI: Record<MediaTokenKind, string> = { image: '🖼', video: '🎬', audio: '🎵' }
const KIND_ZH_LABEL: Record<MediaTokenKind, string> = { image: '图片', video: '视频', audio: '音频' }
const KIND_EN_LABEL: Record<MediaTokenKind, string> = { image: 'Image', video: 'Video', audio: 'Audio' }
const EN_KIND: Record<string, MediaTokenKind> = { Image: 'image', Video: 'video', Audio: 'audio' }
const TOKEN_RE_G = /【@(图片|视频|音频)(\d+)】/g
const SEED_AUDIO_TOKEN_RE_G = /(^|[^A-Za-z0-9])@(Audio|Video|Image)(\d+)/g
/** @ 弹层里两个补充分组各自的上限;本卡素材没有上限(见 suggestions 注释)。 */
const PAGE_MATERIAL_SUGGESTION_CAP = 40
const ASSET_SUGGESTION_CAP = 6
const DEFAULT_POPUP_WIDTH = 340
const DEFAULT_POPUP_HEIGHT = 280
const VIEWPORT_MARGIN = 8
const CARET_LINE_OFFSET = 24

function resolveDisplayFileName(m: VideoWorkbenchMaterial): string {
  const raw = m.name?.trim()
  if (raw && raw !== '(内嵌素材)') return raw
  const src = m.src?.trim() ?? ''
  if (src && !src.startsWith('data:') && !src.startsWith('asset://')) {
    const clean = src.split(/[?#]/)[0]
    const base = clean.split(/[\\/]/).pop()
    if (base) return base
  }
  return raw || '未命名素材'
}

export interface PopupClipBounds {
  top: number
  bottom: number
  left: number
  right: number
}

/**
 * 计算 @ 弹层的视口定位;光标滚出编辑区/可视裁切区时返回 null(通知调用方关闭弹层,
 * 避免用户在 @ 后滑动滚轮时菜单悬空错位)。
 */
export function computePopupPosition(
  caret: { top: number; left: number } | null,
  clip: PopupClipBounds,
  popupSize: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } | null {
  if (!caret) return null
  // jsdom 下未布局元素宽高皆为 0:只有在有真实布局矩形时才做滚出裁切判定
  const hasClipBox = clip.bottom > clip.top || clip.right > clip.left
  if (hasClipBox) {
    if (clip.bottom <= 0 || clip.top >= viewport.height) return null
    if (caret.top < clip.top - 4 || caret.top > clip.bottom + 4) return null
    if (caret.top < -4 || caret.top > viewport.height + 4) return null
  }
  const width = popupSize.width > 0 ? popupSize.width : DEFAULT_POPUP_WIDTH
  const height = popupSize.height > 0 ? popupSize.height : DEFAULT_POPUP_HEIGHT
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - width - VIEWPORT_MARGIN)
  const left = Math.max(VIEWPORT_MARGIN, Math.min(caret.left, maxLeft))
  const belowTop = caret.top + CARET_LINE_OFFSET
  if (belowTop + height <= viewport.height - VIEWPORT_MARGIN) {
    return { top: belowTop, left }
  }
  const aboveTop = caret.top - height - 6
  if (aboveTop >= VIEWPORT_MARGIN) {
    return { top: aboveTop, left }
  }
  const clampedTop = Math.max(VIEWPORT_MARGIN, Math.min(belowTop, viewport.height - height - VIEWPORT_MARGIN))
  return { top: clampedTop, left }
}

/** 计算编辑器与其所有可滚动祖先、浏览器视口的交集,用于判断光标是否仍可见。 */
function getVisibleEditorBounds(el: HTMLElement): PopupClipBounds {
  const rect = el.getBoundingClientRect()
  let top = rect.top
  let bottom = rect.bottom
  let left = rect.left
  let right = rect.right
  // jsdom 无布局时直接返回原矩形(computePopupPosition 会识别 0×0 并放行)
  if (bottom <= top && right <= left) return { top, bottom, left, right }
  let parent = el.parentElement
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent)
    const oy = style.overflowY
    if (oy === 'auto' || oy === 'scroll' || oy === 'hidden' || oy === 'clip') {
      const pr = parent.getBoundingClientRect()
      if (pr.bottom > pr.top) {
        top = Math.max(top, pr.top)
        bottom = Math.min(bottom, pr.bottom)
      }
    }
    const ox = style.overflowX
    if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') {
      const pr = parent.getBoundingClientRect()
      if (pr.right > pr.left) {
        left = Math.max(left, pr.left)
        right = Math.min(right, pr.right)
      }
    }
    parent = parent.parentElement
  }
  return {
    top: Math.max(0, top),
    bottom: Math.min(window.innerHeight, bottom),
    left: Math.max(0, left),
    right: Math.min(window.innerWidth, right),
  }
}

function AtItemThumb({ thumbSrc, emoji }: { thumbSrc?: string; emoji: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (!thumbSrc || failedSrc === thumbSrc) {
    return <span className="vw-at-emoji">{emoji}</span>
  }
  return (
    <img
      src={thumbSrc}
      alt=""
      className="vw-at-thumb"
      draggable={false}
      onError={() => setFailedSrc(thumbSrc)}
    />
  )
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function tokenChip(token: string, kind: MediaTokenKind, idx: string, label: string, refs: PromptMediaRef[]): string {
  const ref = refs.find((item) => item.kind === kind && item.index1 === parseInt(idx, 10))
  const thumb = ref?.thumbSrc
    ? `<img src="${escapeHtml(ref.thumbSrc)}" class="vw-token-thumb" draggable="false" />`
    : `<span class="vw-token-emoji">${KIND_EMOJI[kind]}</span>`
  return (
    `<span class="vw-token-node" contenteditable="false" data-token="${escapeHtml(token)}"` +
    ` data-kind="${kind}" data-index="${idx}">${thumb}<span class="vw-token-label">${label}</span></span>`
  )
}

/** 纯文本(含 token)→ 编辑器 HTML(token 渲染为 chip)。 */
export function textToHtml(text: string, refs: PromptMediaRef[]): string {
  if (!text) return ''
  let html = escapeHtml(text).replace(/\n/g, '<br>')
  html = html.replace(TOKEN_RE_G, (match, zh: string, idx: string) => {
    return tokenChip(match, parseTokenZh(zh), idx, `${zh}${idx}`, refs)
  })
  html = html.replace(SEED_AUDIO_TOKEN_RE_G, (_match, lead: string, en: string, idx: string) => {
    const kind = EN_KIND[en] ?? 'audio'
    return `${lead}${tokenChip(`@${en}${idx}`, kind, idx, `${en}${idx}`, refs)}`
  })
  return html
}

/** 编辑器 DOM → 纯文本(chip 还原为 token,br 还原为换行)。 */
export function extractPlainText(el: HTMLElement): string {
  let result = ''
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      result += n.textContent ?? ''
      return
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return
    const elem = n as HTMLElement
    if (elem.classList?.contains('vw-token-node')) {
      result += elem.getAttribute('data-token') ?? ''
      return
    }
    if (elem.tagName === 'BR') {
      result += '\n'
      return
    }
    elem.childNodes.forEach(walk)
  }
  el.childNodes.forEach(walk)
  return result
}

/** 计算当前 selection 在纯文本坐标系中的光标偏移。 */
function getCursorOffset(el: HTMLElement): number {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return extractPlainText(el).length
  const range = sel.getRangeAt(0)
  const pre = document.createRange()
  pre.selectNodeContents(el)
  pre.setEnd(range.startContainer, range.startOffset)
  const tmp = document.createElement('div')
  tmp.appendChild(pre.cloneContents())
  return extractPlainText(tmp).length
}

/** 按纯文本偏移把光标落回编辑器(token 视为整体)。 */
function setCursorByOffset(el: HTMLElement, target: number): void {
  let remaining = target
  const place = (node: Node, offset: number): void => {
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }
  const walk = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.textContent ?? '').length
      if (remaining <= len) {
        place(node, remaining)
        return true
      }
      remaining -= len
      return false
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false
    const elem = node as HTMLElement
    if (elem.classList?.contains('vw-token-node')) {
      const tokenLen = (elem.getAttribute('data-token') ?? '').length
      if (remaining <= tokenLen) {
        const range = document.createRange()
        range.setStartAfter(elem)
        range.collapse(true)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        return true
      }
      remaining -= tokenLen
      return false
    }
    if (elem.tagName === 'BR') {
      if (remaining <= 1) {
        const range = document.createRange()
        range.setStartAfter(elem)
        range.collapse(true)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        return true
      }
      remaining -= 1
      return false
    }
    for (const child of Array.from(node.childNodes)) {
      if (walk(child)) return true
    }
    return false
  }
  if (!walk(el)) {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }
}

/** caret 的视口坐标(只认落在编辑器内的选区;空 rect 时插入零宽字符测量并恢复选区)。 */
function getCaretRect(editor?: HTMLElement | null): { top: number; left: number } | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  if (editor && sel.anchorNode && !editor.contains(sel.anchorNode)) return null
  const originalRange = sel.getRangeAt(0)
  const range = originalRange.cloneRange()
  range.collapse(true)
  const clientRect = typeof range.getClientRects === 'function' ? range.getClientRects()[0] : null
  if (clientRect && (clientRect.top !== 0 || clientRect.left !== 0)) {
    return { top: clientRect.top, left: clientRect.left }
  }
  // jsdom 的 Range 没有 getBoundingClientRect,防御后走零宽字符兜底
  const rect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
  if (rect && (rect.top !== 0 || rect.left !== 0)) return { top: rect.top, left: rect.left }
  const span = document.createElement('span')
  span.textContent = '\u200b'
  range.insertNode(span)
  const spanRect = span.getBoundingClientRect()
  const result = { top: spanRect.top, left: spanRect.left }
  span.parentNode?.removeChild(span)
  try {
    sel.removeAllRanges()
    sel.addRange(originalRange)
  } catch {
    // 忽略 jsdom / 节点已移除时的选区恢复异常
  }
  return result
}

export function RichPromptInput({
  value,
  disabled,
  placeholder,
  mediaRefs,
  onChange,
  onPickAsset,
  searchAssets,
  getPageMaterials,
  onPickMaterial,
}: RichPromptInputProps) {
  const editorRef = useRef<HTMLDivElement>(null)
  const skipSync = useRef(false)
  const lastValue = useRef(value)
  const lastRefs = useRef(mediaRefs)

  // ---- @ 建议弹层 ----
  const [popupOpen, setPopupOpen] = useState(false)
  const [popupPos, setPopupPos] = useState({ top: 0, left: 0 })
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [assetHits, setAssetHits] = useState<PortraitAssetItem[]>([])
  const [pageHits, setPageHits] = useState<PageMaterialRef[]>([])
  const [prefix, setPrefix] = useState('')
  const cursorRef = useRef(0)
  const textRef = useRef(value)
  const searchSeq = useRef(0)
  const popupRef = useRef<HTMLDivElement>(null)

  // 弹层打开时惰性解析「本页其他卡片素材」缩略图(本地路径经 IPC → blob:,
  // 与其他卡片共享 acquireMediaSrc 引用计数缓存,同页已展示的图零盘读即刻出图)。
  const pageThumbEntries = useMemo<MaterialThumbEntry[]>(() => {
    if (!popupOpen || pageHits.length === 0) return []
    return pageHits.map((hit) => ({ kind: hit.kind, material: hit.material }))
  }, [popupOpen, pageHits])
  const pageThumbSrcs = useMaterialThumbSrcs(pageThumbEntries)

  // ---- chip 悬停预览 ----
  const [hoverRef, setHoverRef] = useState<PromptMediaRef | null>(null)
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
  }, [])

  // value / mediaRefs 外部变更 → 重渲染 HTML(自己触发的纯文本 onChange 跳过;
  // 若同时发生了 mediaRefs 变更 — 例如点选跨卡素材或人像库入本卡 — 绝不吞掉,
  // 立刻用带真实缩略图的新 mediaRefs 重绘 chip 并保持光标位置)。
  useEffect(() => {
    const el = editorRef.current
    if (!el) return
    const refsChanged = mediaRefs !== lastRefs.current
    if (skipSync.current) {
      skipSync.current = false
      if (!refsChanged) return
    }
    if (value === lastValue.current && !refsChanged && el.innerHTML) return
    const hadFocus = document.activeElement === el
    const savedOffset = hadFocus ? getCursorOffset(el) : null
    el.innerHTML = textToHtml(value, mediaRefs)
    lastValue.current = value
    lastRefs.current = mediaRefs
    if (hadFocus && savedOffset !== null) {
      setCursorByOffset(el, savedOffset)
    }
  }, [value, mediaRefs])

  const closePopup = useCallback(() => {
    setPopupOpen(false)
    setAssetHits([])
    setPageHits([])
    setSelectedIdx(0)
  }, [])

  /** 按当前光标与编辑区可视裁切区重新计算弹层定位;滚出可视区返回 false。 */
  const syncPopupPosition = useCallback((): boolean => {
    const el = editorRef.current
    if (!el) return false
    const caret = getCaretRect(el)
    if (!caret) return false
    const clip = getVisibleEditorBounds(el)
    const popupRect = popupRef.current?.getBoundingClientRect()
    const next = computePopupPosition(
      caret,
      clip,
      {
        width: popupRect && popupRect.width > 0 ? popupRect.width : DEFAULT_POPUP_WIDTH,
        height: popupRect && popupRect.height > 0 ? popupRect.height : DEFAULT_POPUP_HEIGHT,
      },
      { width: window.innerWidth, height: window.innerHeight },
    )
    if (!next) return false
    setPopupPos((prev) => (prev.top === next.top && prev.left === next.left ? prev : next))
    return true
  }, [])

  /** 输入后驱动 @ 检测。 */
  const runDetection = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    const text = extractPlainText(el)
    const cursor = getCursorOffset(el)
    textRef.current = text
    cursorRef.current = cursor
    const det = detectAtTrigger(text, cursor)
    if (!det?.shouldShow) {
      closePopup()
      return
    }
    setPrefix(det.prefix.slice(1).toLowerCase())
    syncPopupPosition()
    setPopupOpen(true)
    setSelectedIdx(0)
    // 页面其他卡片素材(同步取,弹层打开时快照)
    setPageHits(getPageMaterials?.() ?? [])
    // 人像库远程建议(带序号防乱序回填)
    if (searchAssets) {
      const seq = ++searchSeq.current
      void searchAssets(det.prefix.slice(1)).then((items) => {
        if (seq === searchSeq.current) setAssetHits(items)
      }).catch(() => {})
    }
  }, [closePopup, searchAssets, getPageMaterials, syncPopupPosition])

  const handleInput = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    const text = extractPlainText(el)
    lastValue.current = text
    skipSync.current = true
    onChange(text)
    runDetection()
  }, [onChange, runDetection])

  /**
   * 建议列表(扁平数组,分组渲染时按 source 切段):
   *  1. 「本卡素材」= 本卡已有素材(直接插 token,永不截断);
   *  2. 「本页其他卡片素材」= 同页其他卡片素材(带真实缩略图 + 来源卡号/槽位 + 文件名,
   *     选中自动加入本卡并插对应 token);
   *  3. 「人像库」= 远程匹配素材(选中加入本卡并插 token)。
   * 按前缀过滤;键盘上下键在扁平索引上跨组移动。
   *
   * 本卡素材**永不截断**:「第 N 张 = reference N」是硬绑定,Seedance 2.5 一张卡
   * 收 30 图 + 10 视频 + 10 音频,每一个都得能 @ 到。以前整张列表硬顶 12 条,
   * 22 张图先把名额占满,13–22 号图和排在后面的视频、音频全被切掉(2026-09-22 反馈)。
   * 只有两个补充分组各自限额,而且互不挤占。列表本身可滚(见下面的 wheel 处理)。
   */
  const suggestions = useMemo<SuggestionItem[]>(() => {
    if (!popupOpen) return []
    const list: SuggestionItem[] = []
    const slotLabel = (kind: MediaTokenKind, index1: number): string => `${KIND_EN_LABEL[kind]}${index1}`
    const ownCounts: Record<MediaTokenKind, number> = { image: 0, video: 0, audio: 0 }
    for (const ref of mediaRefs) {
      ownCounts[ref.kind] = Math.max(ownCounts[ref.kind], ref.index1)
      const label = slotLabel(ref.kind, ref.index1)
      const zh = KIND_ZH_LABEL[ref.kind]
      if (!prefix || label.toLowerCase().includes(prefix) || zh.includes(prefix) || ref.name.toLowerCase().includes(prefix) || ref.kind.includes(prefix)) {
        list.push({
          key: mediaToken(ref.kind, ref.index1),
          label,
          detail: ref.name,
          title: `${label} · ${ref.name}`,
          thumbSrc: ref.thumbSrc,
          emoji: KIND_EMOJI[ref.kind],
          source: 'existing',
        })
      }
    }
    let pageCount = 0
    for (let idx = 0; idx < pageHits.length; idx++) {
      if (pageCount >= PAGE_MATERIAL_SUGGESTION_CAP) break
      const hit = pageHits[idx]
      const kindWord = KIND_EN_LABEL[hit.kind]
      const zh = KIND_ZH_LABEL[hit.kind]
      const fileName = resolveDisplayFileName(hit.material)
      const cardTag =
        hit.sourceCardNumber !== undefined ? `#${String(hit.sourceCardNumber).padStart(2, '0')}` : ''
      const slotTag = hit.sourceIndex1 !== undefined ? slotLabel(hit.kind, hit.sourceIndex1) : ''
      const sourceLabel = cardTag && slotTag ? `${cardTag} ${slotTag}` : cardTag || fileName
      const nextIndex = ownCounts[hit.kind] + 1
      const targetToken = slotLabel(hit.kind, nextIndex)
      const inserted = mediaToken(hit.kind, nextIndex)
      const searchable = [
        fileName,
        sourceLabel,
        cardTag.replace('#', ''),
        slotTag,
        hit.sourceCardSummary ?? '',
        hit.kind,
        kindWord,
        zh,
      ]
        .join(' ')
        .toLowerCase()
      if (prefix && !searchable.includes(prefix)) continue
      pageCount += 1
      const hasOriginLabel = Boolean(cardTag)
      const detailParts: string[] = []
      if (hasOriginLabel) detailParts.push(fileName)
      if (hit.sourceCardSummary) detailParts.push(hit.sourceCardSummary)
      const detail =
        detailParts.length > 0
          ? detailParts.join(' · ')
          : `其他卡片素材 · 选中加入本卡为${targetToken}`
      const title = hasOriginLabel
        ? `来自 ${sourceLabel}（${fileName}${hit.sourceCardSummary ? ` · ${hit.sourceCardSummary}` : ''}）· 选中后自动加入本卡作为「${targetToken}」并插入${inserted}`
        : `${fileName} · 选中后自动加入本卡作为「${targetToken}」并插入${inserted}`
      list.push({
        key: `material:${hit.kind}:${hit.material.src.slice(0, 128)}`,
        label: sourceLabel,
        detail,
        tag: `+${targetToken}`,
        title,
        thumbSrc: pageThumbSrcs[idx] ?? hit.thumbSrc,
        emoji: KIND_EMOJI[hit.kind],
        source: 'material',
        pageMaterial: hit,
      })
    }
    for (const asset of assetHits.slice(0, ASSET_SUGGESTION_CAP)) {
      const kind: MediaTokenKind =
        asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : 'image'
      const targetToken = slotLabel(kind, ownCounts[kind] + 1)
      list.push({
        key: `asset:${asset.assetId}`,
        label: asset.name,
        detail: '人像库 · 选中后加入素材并引用',
        tag: `+${targetToken}`,
        title: `人像库「${asset.name}」· 选中后加入本卡作为「${targetToken}」并引用`,
        thumbSrc: asset.previewUrl,
        emoji: KIND_EMOJI[kind],
        source: 'asset',
        asset,
      })
    }
    return list
  }, [popupOpen, mediaRefs, prefix, pageHits, pageThumbSrcs, assetHits])

  const popupVisible = popupOpen && suggestions.length > 0

  // 列表不再截断后可能有 30+ 行,超出 max-height 要滚:键盘上下键移到折叠区外的
  // 那一行时把它滚进视口(block:nearest 不跳动)。jsdom 没有 scrollIntoView,可选调用。
  useEffect(() => {
    if (!popupVisible) return
    const active = popupRef.current?.querySelector<HTMLElement>('.vw-at-active')
    active?.scrollIntoView?.({ block: 'nearest' })
  }, [popupVisible, selectedIdx])

  // 外部页面/滚动容器/编辑器内部滚动或窗口缩放时,实时把弹层重定位到最新光标处;
  // 若光标滚出可视区域则自动关闭弹层,防止 @ 菜单脱离光标悬空错位。
  // 弹层自身的滚动事件必须放行(用户正在滚动候选列表)。
  useEffect(() => {
    if (!popupVisible) return
    // 弹层挂载后按真实尺寸再校准一次(例如靠近底部时自动向上翻转)
    if (!syncPopupPosition()) {
      closePopup()
      return
    }
    const handleViewportChange = (e: Event) => {
      if (e.type === 'scroll' && e.target instanceof Node && popupRef.current?.contains(e.target)) {
        return
      }
      if (!syncPopupPosition()) {
        closePopup()
      }
    }
    window.addEventListener('scroll', handleViewportChange, true)
    window.addEventListener('resize', handleViewportChange)
    return () => {
      window.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('resize', handleViewportChange)
    }
  }, [popupVisible, syncPopupPosition, closePopup])

  // 弹层滚轮只滚列表本身:到顶/到底继续滚时 preventDefault(阻止滚动链回
  // 页面),且一律 stopPropagation 不冒泡到页面滚动容器。React 的 onWheel
  // 是 passive 监听,preventDefault 无效,必须原生 non-passive 监听。
  useEffect(() => {
    const el = popupRef.current
    if (!popupVisible || !el) return
    const onWheel = (e: WheelEvent) => {
      const { scrollTop, scrollHeight, clientHeight } = el
      const atTop = e.deltaY < 0 && scrollTop <= 0
      const atBottom = e.deltaY > 0 && scrollTop + clientHeight >= scrollHeight - 1
      if (atTop || atBottom) e.preventDefault()
      e.stopPropagation()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [popupVisible])

  /** 应用新文本 + 光标(token 插入路径)。 */
  const applyText = useCallback(
    (nextText: string, nextCursor: number) => {
      const el = editorRef.current
      if (!el) return
      el.innerHTML = textToHtml(nextText, lastRefs.current)
      lastValue.current = nextText
      skipSync.current = true
      onChange(nextText)
      setTimeout(() => {
        const node = editorRef.current
        if (!node) return
        node.focus()
        setCursorByOffset(node, nextCursor)
      }, 0)
    },
    [onChange],
  )

  const commitSuggestion = useCallback(
    (item: SuggestionItem) => {
      let token = item.key
      if (item.source === 'asset' && item.asset) {
        const placed = onPickAsset?.(item.asset)
        if (!placed) {
          closePopup()
          return
        }
        token = mediaToken(placed.kind, placed.index1)
      } else if (item.source === 'material' && item.pageMaterial) {
        const placed = onPickMaterial?.(item.pageMaterial)
        if (!placed) {
          closePopup()
          return
        }
        token = mediaToken(placed.kind, placed.index1)
      }
      const { text, cursor } = applyTokenAtCursor(textRef.current, cursorRef.current, token)
      applyText(text, cursor)
      closePopup()
    },
    [onPickAsset, onPickMaterial, applyText, closePopup],
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!popupOpen || suggestions.length === 0) return
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault()
          setSelectedIdx((p) => (p > 0 ? p - 1 : suggestions.length - 1))
          break
        case 'ArrowDown':
          e.preventDefault()
          setSelectedIdx((p) => (p < suggestions.length - 1 ? p + 1 : 0))
          break
        case 'Enter': {
          e.preventDefault()
          const item = suggestions[selectedIdx]
          if (item) commitSuggestion(item)
          break
        }
        case 'Escape':
          e.preventDefault()
          closePopup()
          break
        default:
          break
      }
    },
    [popupOpen, suggestions, selectedIdx, commitSuggestion, closePopup],
  )

  // ---- chip 悬停预览 ----
  const handleMouseOver = useCallback(
    (e: ReactMouseEvent) => {
      const target = e.target as HTMLElement
      const node = target.closest?.('.vw-token-node') as HTMLElement | null
      if (!node) return
      const kind = node.getAttribute('data-kind') as MediaTokenKind | null
      const idx = node.getAttribute('data-index')
      if (!kind || !idx) return
      const ref = mediaRefs.find((r) => r.kind === kind && r.index1 === parseInt(idx, 10))
      if (!ref?.thumbSrc) return
      if (hoverTimer.current) clearTimeout(hoverTimer.current)
      setHoverRef(ref)
      setHoverRect(node.getBoundingClientRect())
    },
    [mediaRefs],
  )

  const handleMouseOut = useCallback((e: ReactMouseEvent) => {
    const related = e.relatedTarget as HTMLElement | null
    if (related?.closest?.('.vw-token-node') || related?.closest?.('.vw-chip-preview')) return
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => {
      setHoverRef(null)
      setHoverRect(null)
    }, 120)
  }, [])

  return (
    <div className="relative w-full">
      <div
        ref={editorRef}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="视频提示词"
        data-placeholder={placeholder}
        className={`vw-rich-input ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
        onInput={handleInput}
        onCompositionEnd={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={runDetection}
        onMouseUp={runDetection}
        onBlur={() => setTimeout(closePopup, 150)}
        onMouseOver={handleMouseOver}
        onMouseOut={handleMouseOut}
      />

      {popupVisible &&
        createPortal(
          <div
            ref={popupRef}
            className="vw-at-popup"
            style={{ top: popupPos.top, left: popupPos.left }}
            data-testid="vw-at-popup"
            onMouseDown={(e) => e.preventDefault() /* 防编辑器失焦 */}
          >
            {suggestions.map((s, i) => {
              // 三个独立分组标题 + 分隔线:「本卡素材」/「本页其他卡片素材」/「人像库」
              const prev = suggestions[i - 1]
              const isNewGroup = !prev || prev.source !== s.source
              const header =
                isNewGroup &&
                (s.source === 'existing' ? (
                  <div className="vw-at-group-label" data-group="existing" key={`hdr-own-${i}`}>
                    <span>本卡素材</span>
                  </div>
                ) : s.source === 'material' ? (
                  <div className="vw-at-group-label" data-group="material" key={`hdr-page-${i}`}>
                    <span>本页其他卡片素材</span>
                    <span className="vw-at-group-hint">选中自动加入本卡并引用</span>
                  </div>
                ) : (
                  <div className="vw-at-group-label" data-group="asset" key={`hdr-asset-${i}`}>
                    <span>人像库</span>
                  </div>
                ))
              return (
                <Fragment key={s.key}>
                  {header}
                  <button
                    type="button"
                    className={`vw-at-item ${i === selectedIdx ? 'vw-at-active' : ''}`}
                    data-source={s.source}
                    title={s.title}
                    onMouseEnter={() => setSelectedIdx(i)}
                    onClick={() => commitSuggestion(s)}
                  >
                    <AtItemThumb thumbSrc={s.thumbSrc} emoji={s.emoji} />
                    <span className="vw-at-label">{s.label}</span>
                    <span className="vw-at-detail">{s.detail}</span>
                    {s.tag && <span className="vw-at-tag">{s.tag}</span>}
                  </button>
                </Fragment>
              )
            })}
          </div>,
          document.body,
        )}

      {hoverRef && hoverRect &&
        createPortal(
          <div
            className="vw-chip-preview"
            style={{
              top: Math.max(8, hoverRect.top - 8),
              left: Math.min(hoverRect.left, window.innerWidth - 240),
              transform: 'translateY(-100%)',
            }}
            onMouseEnter={() => {
              if (hoverTimer.current) clearTimeout(hoverTimer.current)
            }}
            onMouseLeave={() => {
              setHoverRef(null)
              setHoverRect(null)
            }}
          >
            <img src={hoverRef.thumbSrc} alt={hoverRef.name} draggable={false} />
            <div className="vw-chip-preview-label">
              {KIND_EMOJI[hoverRef.kind]} {hoverRef.name}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
