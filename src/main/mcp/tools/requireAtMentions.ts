/**
 * 工作台提示词的素材引用：带了参考素材就必须点名。
 * 合法写法是 `@Image1` / `@Video1` / `@Audio1`（前后各留空格，由编辑器插入）。
 * 旧 chip `【@图片1】` 仍算已引用，应用会把它收成 `@Image1`。
 * 裸 `@图片1`、`<图片1>`、不写 `@` 都不算。
 */

const KINDS = [
  { key: 'referenceImages', word: 'Image', legacy: '图片' },
  { key: 'referenceVideos', word: 'Video', legacy: '视频' },
  { key: 'referenceAudios', word: 'Audio', legacy: '音频' },
] as const

export interface AtMentionInput {
  prompt?: unknown
  mode?: unknown
  model?: unknown
  referenceImages?: unknown
  referenceVideos?: unknown
  referenceAudios?: unknown
}

function cites(prompt: string, word: string, legacy: string, index: number): boolean {
  const english = new RegExp(`(^|[^A-Za-z])@${word}${index}(?!\\d)`)
  const chip = new RegExp(`【@${legacy}${index}】`)
  return english.test(prompt) || chip.test(prompt)
}

/** 缺引用时返回给模型的错误句；不需要检查时返回 null。 */
export function missingRequiredAtMentions(input: AtMentionInput): string | null {
  if (input.mode === 'audio_dub' || input.model === 'depth') return null
  if (typeof input.prompt !== 'string' || input.prompt.trim() === '') return null
  const missing: string[] = []
  for (const kind of KINDS) {
    const list = input[kind.key]
    if (!Array.isArray(list) || list.length === 0) continue
    for (let index = 1; index <= list.length; index += 1) {
      if (!cites(input.prompt, kind.word, kind.legacy, index)) {
        missing.push(`@${kind.word}${index}`)
      }
    }
  }
  if (missing.length === 0) return null
  return (
    `带了参考素材就必须在提示词里写 ${missing.join('、')}，前后各留一个空格。` +
    '不写 @、写 @图片1 / @视频1 / @音频1，或裸写 图片1，都不算引用。'
  )
}
