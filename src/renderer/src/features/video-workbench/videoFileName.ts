import type { VideoOutputFormat } from '../../../../types/seedance'

export interface VideoDownloadNameInput {
  /** 所属剧名(如 `未命名剧集 25`) */
  projectName?: string
  /** 所属分段名(如 `分段 1`) */
  boardName?: string
  /** 当前分段内的 1-based 卡片序号(与界面 `#01` 一致) */
  cardNumber: number
  /** 多版本时当前查看的版本号(1-based);仅当 `versionCount > 1` 时写入文件名 */
  versionSeq?: number
  /** 该卡历史版本总数 */
  versionCount?: number
  /** 当前版本是否为 480p 样片 */
  isDraft?: boolean
  /** 扩展名(如 `mp4` / `mov`,带不带点皆可);缺省 `mp4` */
  ext?: string
}

const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]+/g
const MAX_PROJECT_SEGMENT_LEN = 40
const MAX_BOARD_SEGMENT_LEN = 30

/**
 * 清洗单个文件名段落:剔除 Windows / POSIX 非法字符、折叠空白、去掉末尾点号与空格,
 * 避免 Windows 拒绝保存或截断路径。
 */
export function sanitizeFileNameSegment(raw: string | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(ILLEGAL_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!cleaned) return ''
  return cleaned.slice(0, maxLen).replace(/[. ]+$/g, '')
}

/** 从本地路径扩展名或卡面封装配置推断视频后缀(`mp4` / `mov` / `webm` 等)。 */
export function inferVideoExt(
  localPath: string | undefined,
  outputFormat: VideoOutputFormat | undefined,
): string {
  if (typeof localPath === 'string' && localPath.length > 0) {
    const clean = localPath.split(/[?#]/, 1)[0]
    const m = /\.([A-Za-z0-9]{2,5})$/.exec(clean)
    if (m) return m[1].toLowerCase()
  }
  return outputFormat === 'mov' ? 'mov' : 'mp4'
}

/**
 * 生成视频工作台「完整层级索引」下载文件名:
 *   `{剧名}_{分段名}_#01.mp4`
 * 多版本时附加 `_v{seq}`,样片附加 `_样片`。
 */
export function buildWorkbenchVideoFileName(input: VideoDownloadNameInput): string {
  const parts: string[] = []
  const project = sanitizeFileNameSegment(input.projectName, MAX_PROJECT_SEGMENT_LEN)
  const board = sanitizeFileNameSegment(input.boardName, MAX_BOARD_SEGMENT_LEN)
  if (project) parts.push(project)
  if (board) parts.push(board)

  const num = Number.isFinite(input.cardNumber) ? Math.max(1, Math.floor(input.cardNumber)) : 1
  parts.push(`#${String(num).padStart(2, '0')}`)

  if (
    typeof input.versionCount === 'number'
    && input.versionCount > 1
    && typeof input.versionSeq === 'number'
    && Number.isFinite(input.versionSeq)
    && input.versionSeq >= 1
  ) {
    parts.push(`v${Math.floor(input.versionSeq)}`)
  }
  if (input.isDraft) parts.push('样片')

  const rawExt = (input.ext ?? 'mp4').replace(/^\.+/, '').toLowerCase()
  const safeExt = /^[a-z0-9]{2,5}$/.test(rawExt) ? rawExt : 'mp4'
  return `${parts.join('_')}.${safeExt}`
}
