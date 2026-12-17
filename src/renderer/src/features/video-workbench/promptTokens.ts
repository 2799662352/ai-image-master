// 提示词素材引用 token。所有模型都用 `@Image1` / `@Video1` / `@Audio1`
// (序号 1 起,对应同类素材列表下标+1)。插入时前后各留一个空格。
// 旧的 `【@图片1】` 会换成带空格的英文 token。渲染端负责插入、删除和序号。

export type MediaTokenKind = 'image' | 'video' | 'audio'

export const MEDIA_TOKEN_RE = /(?:【@(图片|视频|音频)(\d+)】)|(?:@(Image|Video|Audio)(\d+))/g

export const KIND_ZH: Record<MediaTokenKind, '图片' | '视频' | '音频'> = {
  image: '图片',
  video: '视频',
  audio: '音频',
}

const ZH_KIND: Record<string, MediaTokenKind> = { 图片: 'image', 视频: 'video', 音频: 'audio' }

/** 保留旧参数。所有模型现在都插入英文 token。 */
export type PromptTokenStyle = 'zh' | 'seed-audio'

const TOKEN_EN: Record<MediaTokenKind, 'Image' | 'Video' | 'Audio'> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
}

const ZH_TO_EN: Record<string, 'Image' | 'Video' | 'Audio'> = {
  图片: 'Image',
  视频: 'Video',
  音频: 'Audio',
}

export function mediaToken(kind: MediaTokenKind, index1: number, _style?: PromptTokenStyle): string {
  return `@${TOKEN_EN[kind]}${index1}`
}

/** 旧 `【@图片1】` 换成 `@Image1`，并在两侧补上空格。已经是英文 token 的不动。 */
export function normalizeSeedAudioAtTokens(prompt: string): string {
  return prompt.replace(/【@(图片|视频|音频)(\d+)】/g, (match, zh: string, index: string, offset: number, source: string) => {
    const token = `@${ZH_TO_EN[zh] ?? 'Image'}${index}`
    const before = offset > 0 ? source[offset - 1] : ''
    const after = source[offset + match.length] ?? ''
    const lead = before && !/\s/.test(before) ? ' ' : ''
    const trail = after && !/\s/.test(after) ? ' ' : ''
    return `${lead}${token}${trail}`
  }).replace(/[ \t]{2,}/g, ' ')
}

function replaceSeedAudioToken(prompt: string, kind: MediaTokenKind, index1: number, replacement: string): string {
  const word = TOKEN_EN[kind]
  const pattern = new RegExp(`(^|[^A-Za-z])@${word}${index1}(?!\\d)`, 'g')
  return prompt.replace(pattern, (_match, lead: string) => `${lead}${replacement}`)
}

export function parseTokenZh(zh: string): MediaTokenKind {
  return ZH_KIND[zh] ?? 'image'
}

/**
 * 删除某个素材后,把提示词里对应 token 删掉,并把同类更大序号整体 -1。
 * 移植自 soraui JimengStyleEditor.removeMedia(占位符法防连环替换)。
 * @param removedIndex1 被删素材的 1 起序号
 */
export function removeTokenAndReindex(
  prompt: string,
  kind: MediaTokenKind,
  removedIndex1: number,
  _style?: PromptTokenStyle,
): string {
  const word = TOKEN_EN[kind]
  let next = replaceSeedAudioToken(normalizeSeedAudioAtTokens(prompt), kind, removedIndex1, '')
  const placeholder = (index: number) => `\u0000PH_${word}_${index}\u0000`
  for (let index = removedIndex1 + 1; index <= 99; index += 1) {
    next = replaceSeedAudioToken(next, kind, index, placeholder(index - 1))
  }
  for (let index = removedIndex1; index <= 98; index += 1) {
    next = next.split(placeholder(index)).join(`@${word}${index}`)
  }
  return next.replace(/[ \t]{2,}/g, ' ')
}

/**
 * 素材在同类列表内从 fromIndex1 挪到 toIndex1(拖拽换位)后,重映射提示词里
 * 的同类 token 序号,让每个 chip 仍指向拖拽前的那份素材(顺序调整不影响引用)。
 * 占位符法防连环替换,与 removeTokenAndReindex 同款。
 */
export function remapTokensForMove(
  prompt: string,
  kind: MediaTokenKind,
  fromIndex1: number,
  toIndex1: number,
  _style?: PromptTokenStyle,
): string {
  if (fromIndex1 === toIndex1) return normalizeSeedAudioAtTokens(prompt)
  const word = TOKEN_EN[kind]
  const source = normalizeSeedAudioAtTokens(prompt)
  const lo = Math.min(fromIndex1, toIndex1)
  const hi = Math.max(fromIndex1, toIndex1)
  const mapIndex = (index: number): number => {
    if (index === fromIndex1) return toIndex1
    if (fromIndex1 < toIndex1) return index > fromIndex1 && index <= toIndex1 ? index - 1 : index
    return index >= toIndex1 && index < fromIndex1 ? index + 1 : index
  }
  const placeholder = (index: number) => `\u0000MV_${word}_${index}\u0000`
  let next = source
  for (let index = lo; index <= hi; index += 1) {
    next = replaceSeedAudioToken(next, kind, index, placeholder(mapIndex(index)))
  }
  for (let index = lo; index <= hi; index += 1) {
    next = next.split(placeholder(index)).join(`@${word}${index}`)
  }
  return next.replace(/[ \t]{2,}/g, ' ')
}

export interface AtDetection {
  /** `@` 在纯文本中的下标。 */
  atPosition: number
  /** 从 `@` 到光标的文本(含 @)。 */
  prefix: string
  shouldShow: boolean
}

/**
 * 从光标向前回溯检测 `@` 触发(soraui useTokenAutocomplete.detectAt 同款):
 * 遇到空白/中英文标点停止;要求 @ 前是行首/空白/右括号类字符。
 */
export function detectAtTrigger(text: string, cursor: number): AtDetection | null {
  let atPosition = -1
  for (let i = cursor - 1; i >= 0; i--) {
    const ch = text[i]
    if (/[\s\n\r,，。！？!?;；]/.test(ch)) break
    if (ch === '@') {
      atPosition = i
      break
    }
  }
  if (atPosition === -1) return null
  const prefix = text.substring(atPosition, cursor)
  const isValidPosition = atPosition === 0 || /[\s\n\r】）})\]」』]/.test(text[atPosition - 1])
  return { atPosition, prefix, shouldShow: isValidPosition && prefix.length >= 1 }
}

/**
 * 把建议 token 插进提示词:替换从 `@` 到光标的段,自动补前后空格。
 * 返回新文本与新光标位置。找不到 @ 时原样返回。
 */
export function applyTokenAtCursor(
  text: string,
  cursor: number,
  token: string,
): { text: string; cursor: number } {
  let atPos = -1
  for (let i = cursor - 1; i >= 0; i--) {
    if (text[i] === '@') {
      atPos = i
      break
    }
  }
  if (atPos < 0) return { text, cursor }
  const before = text.substring(0, atPos)
  const after = text.substring(cursor)
  const spaceBefore = before.length > 0 && !/[\s\n]$/.test(before) ? ' ' : ''
  // token 后补一个空格(after 已以空白开头时不重复)
  const spaceAfter = /^[\s\n]/.test(after) ? '' : ' '
  const next = before + spaceBefore + token + spaceAfter + after
  return { text: next, cursor: before.length + spaceBefore.length + token.length + spaceAfter.length }
}
