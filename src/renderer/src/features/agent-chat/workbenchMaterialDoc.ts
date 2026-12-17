import type { WorkbenchMaterialDragItem } from '../file-explorer/dragHelpers'
import { extractAssetId } from '../video-workbench/assetPreview'
import { stripCosThumb } from '../../utils/cosThumb'

/**
 * 视频工作台单条参考素材 → 索引 Markdown 文档。
 *
 * 把工作台卡片里某张参考图（或参考视频 / 参考音频）单独拖进 Codex 聊天栏时，
 * 除了把素材原图本身挂给模型看，还同时附带这份精简的来源索引 `.md`，让 AI 一眼知道：
 *  - 这张素材来自视频工作台的哪部项目、哪个分段、哪张卡片（`#NN` 与 `cardId`）；
 *  - 它在卡片里处于哪个槽位（参考图 / 首帧图 / 首尾帧 / 视频素材 / 音频素材）与第几个位置
 *    （对应卡片提示词里的 `@ImageN` / `@VideoN` / `@AudioN`，前后各有一个空格）；
 *  - 它的原始路径 / 永久云端 URL / 人像库资产 ID；
 *  - 如何用 `video_workbench_*` 工具按 `cardId` 读取或修改这张卡片。
 *
 * 与 `workbenchCardDoc.ts` 同样的安全纪律：所有字段均按不可信 DataTransfer 载荷处理，
 * 过滤控制字符与换行、限制长度，绝不把 `data:` base64 写进 Markdown。
 */

const MAX_URL_CHARS = 4000
const MAX_PATH_CHARS = 1000
const MAX_LABEL_CHARS = 80
const MAX_PROMPT_HEAD_CHARS = 120

const TOKEN_PREFIX: Record<WorkbenchMaterialDragItem['kind'], string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
}

const DEFAULT_SLOT_LABEL: Record<WorkbenchMaterialDragItem['kind'], string> = {
  image: '参考图',
  video: '视频素材',
  audio: '音频素材',
}

export function workbenchMaterialDocName(item: WorkbenchMaterialDragItem): string {
  const shortCard = safeId(item.cardId).replace(/[^\w.-]/g, '_').slice(0, 8) || 'card'
  const idx = normalizeIndex(item.index1)
  return `workbench-ref-${shortCard}-${item.kind}${idx}.md`
}

export function buildWorkbenchMaterialDoc(item: WorkbenchMaterialDragItem): string {
  const cardId = safeId(item.cardId)
  const idx = normalizeIndex(item.index1)
  const total =
    typeof item.totalCount === 'number' && Number.isFinite(item.totalCount) && item.totalCount >= idx
      ? Math.floor(item.totalCount)
      : null
  const cardNo =
    typeof item.cardNumber === 'number' && Number.isFinite(item.cardNumber) && item.cardNumber >= 1
      ? `#${String(Math.floor(item.cardNumber)).padStart(2, '0')}`
      : null

  const slotLabel = oneLine(item.slotLabel, MAX_LABEL_CHARS) ?? DEFAULT_SLOT_LABEL[item.kind]
  const materialName = oneLine(item.name, MAX_LABEL_CHARS) ?? `${slotLabel}${idx}`
  const projectName = oneLine(item.projectName, MAX_LABEL_CHARS)
  const projectId = optionalId(item.projectId)
  const boardName = oneLine(item.boardName, MAX_LABEL_CHARS)
  const boardId = optionalId(item.boardId)
  const status = oneLine(item.cardStatus, MAX_LABEL_CHARS)
  const promptHead = oneLine(item.cardPromptHead, MAX_PROMPT_HEAD_CHARS)

  const localPath = pathText(item.localPath)
  const assetId = typeof item.src === 'string' ? extractAssetId(item.src) : null
  const cloudUrl = pickBestRemoteUrl(item)
  const positionText = total !== null ? `第 ${idx} / ${total} 个` : `第 ${idx} 个`
  const tokenText = `@${TOKEN_PREFIX[item.kind]}${idx}`

  const lines: string[] = [
    '# 视频工作台参考素材索引',
    '',
    '> 此文件随用户从视频工作台拖入的参考素材一同附上，用于标明该素材在工作台中的精确来源位置。',
    '',
    '## 来源定位',
    '',
  ]

  if (projectName || projectId) {
    lines.push(
      `- 所属项目:${projectName ?? '未知'}${projectId ? ` (\`${projectId}\`)` : ''}`,
    )
  }
  if (boardName || boardId) {
    lines.push(
      `- 所属分段:${boardName ?? '未知'}${boardId ? ` (\`${boardId}\`)` : ''}`,
    )
  }
  lines.push(
    `- 所属卡片:${cardNo ? `${cardNo} · ` : ''}\`${cardId}\`${status ? `（状态:${status}）` : ''}`,
    `- 所在槽位:${slotLabel}`,
    `- 槽位序号:${positionText}（卡片内引用标记 ${tokenText}）`,
    `- 素材名称:${materialName}`,
  )
  if (promptHead) {
    lines.push(`- 卡片提示词摘要:${promptHead}`)
  }

  lines.push('', '## 素材来源', '')
  if (localPath) lines.push(`- 本地路径:\`${localPath}\``)
  if (cloudUrl) lines.push(`- 云端原图地址:${cloudUrl}`)
  if (assetId) lines.push(`- 人像库资产 id:\`${safeId(assetId)}\``)
  if (!localPath && !cloudUrl && !assetId) {
    lines.push('- 来源:内联图片数据（未落盘且无云端地址）')
  }

  lines.push(
    '',
    '## 定位与操作指引',
    '',
    `- 需要查看该卡片完整提示词、规格、其余参考素材或结果时，可调用 \`video_workbench_export({ cardIds: ${JSON.stringify([cardId])} })\` 或 \`video_workbench_status\`。`,
    `- 需要替换或更新该卡片的提示词/参考素材时，请按卡片 id \`${cardId}\` 定位对应卡片。`,
    '',
  )

  return lines.join('\n')
}

function pickBestRemoteUrl(item: WorkbenchMaterialDragItem): string | null {
  for (const raw of [item.uploadedUrl, item.resolvedSourceUrl, item.src, item.previewUrl]) {
    const clean = urlText(raw)
    if (clean) return stripCosThumb(clean)
  }
  return null
}

function normalizeIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return 1
  return Math.floor(value)
}

function safeId(value: unknown): string {
  if (typeof value !== 'string') return '未知'
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f`]/g, '_').trim()
  return text ? text.slice(0, 80) : '未知'
}

function optionalId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f`]/g, '_').trim()
  return text ? text.slice(0, 80) : null
}

function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function pathText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f`]+/g, ' ').trim()
  return text && text.length <= MAX_PATH_CHARS ? text : null
}

function urlText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > MAX_URL_CHARS) return null
  return /^https?:\/\/\S+$/i.test(text) ? text : null
}
