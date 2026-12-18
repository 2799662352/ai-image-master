import type { ActivityItem, TimelineItem } from '../../../../../types/agent-timeline'

export type WorkBucket = 'edit' | 'read' | 'search' | 'command' | 'thought' | 'other'

export interface WorkCounts {
  edits: number
  reads: number
  searches: number
  commands: number
  thoughts: number
  running: boolean
}

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || path
}

function isActivityRunning(item: ActivityItem): boolean {
  if (!item.endedAt) return true
  return item.status === 'running'
}

export function isWorkTrailItem(item: TimelineItem): boolean {
  switch (item.type) {
    case 'reasoning':
    case 'shell':
      return true
    case 'fileEdit':
      return item.changes.length > 0
    case 'activity':
      if (item.kind === 'plan' || item.delegation) return false
      return true
    default:
      return false
  }
}

function activityBlob(item: ActivityItem): string {
  return `${item.kind} ${item.label ?? ''} ${item.detail ?? ''}`.toLowerCase()
}

export function activityBucket(item: ActivityItem): WorkBucket {
  const blob = activityBlob(item)
  if (/grep|rg\b|search|glob|检索|查找/.test(blob)) return 'search'
  if (/read_file|fs\/read|\bread\b|读取|open_file/.test(blob)) return 'read'
  return 'other'
}

function itemRunning(item: TimelineItem): boolean {
  switch (item.type) {
    case 'shell':
    case 'fileEdit':
    case 'reasoning':
      return !item.endedAt
    case 'activity':
      return isActivityRunning(item)
    default:
      return false
  }
}

export function countWork(items: TimelineItem[]): WorkCounts {
  const counts: WorkCounts = {
    edits: 0,
    reads: 0,
    searches: 0,
    commands: 0,
    thoughts: 0,
    running: false,
  }
  for (const item of items) {
    if (itemRunning(item)) counts.running = true
    if (item.type === 'fileEdit') counts.edits += item.changes.length
    else if (item.type === 'shell') counts.commands += 1
    else if (item.type === 'reasoning') counts.thoughts += 1
    else if (item.type === 'activity') {
      const bucket = activityBucket(item)
      if (bucket === 'read') counts.reads += 1
      else if (bucket === 'search') counts.searches += 1
    }
  }
  return counts
}

export function formatThoughtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '不到 1 秒'
  const seconds = Math.max(1, Math.round(ms / 1000))
  return `${seconds} 秒`
}

function thoughtDurationMs(items: TimelineItem[]): number | null {
  let total = 0
  let any = false
  for (const item of items) {
    if (item.type !== 'reasoning' || item.endedAt == null) continue
    total += Math.max(0, item.endedAt - item.startedAt)
    any = true
  }
  return any ? total : null
}

/**
 * Header while something is still in flight. Only the live steps are counted,
 * so a finished search does not turn the line into a past-tense summary.
 */
function liveHeadline(items: TimelineItem[]): string {
  const counts = countWork(items.filter(itemRunning))
  const parts: string[] = []
  if (counts.thoughts) parts.push('思考中')
  if (counts.reads) parts.push(`正在探索 ${counts.reads} 个文件`)
  if (counts.edits) parts.push(`正在编辑 ${counts.edits} 个文件`)
  if (counts.searches) parts.push(`正在搜索 ${counts.searches} 次`)
  if (counts.commands) parts.push(`运行中 ${counts.commands} 个命令`)
  if (parts.length === 0) return '正在处理'
  return parts.join('，')
}

/** One-line header. Live work says 运行中 / 思考中; a finished turn says 已. */
export function workTrailHeadline(items: TimelineItem[]): string {
  const counts = countWork(items)
  const parts: string[] = []
  if (counts.running) return liveHeadline(items)
  if (counts.edits) parts.push(`已编辑 ${counts.edits} 个文件`)
  if (counts.reads) parts.push(`探索了 ${counts.reads} 个文件`)
  if (counts.searches) parts.push(`${counts.searches} 次搜索`)
  if (counts.commands) parts.push(`运行了 ${counts.commands} 个命令`)
  if (parts.length === 0 && counts.thoughts) {
    const ms = thoughtDurationMs(items)
    return ms == null ? '已思考' : `思考了 ${formatThoughtDuration(ms)}`
  }
  if (parts.length === 0) return '已完成'
  return parts.join('，')
}

export function reasoningTitle(item: Extract<TimelineItem, { type: 'reasoning' }>): string {
  if (!item.endedAt) return '思考中'
  return `思考了 ${formatThoughtDuration(item.endedAt - item.startedAt)}`
}

function detailRecord(detail?: string): Record<string, unknown> | null {
  if (!detail) return null
  try {
    const parsed: unknown = JSON.parse(detail)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function stringField(record: Record<string, unknown> | null, keys: string[]): string | null {
  if (!record) return null
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return null
}

export function activityTitle(item: ActivityItem): string {
  const running = isActivityRunning(item)
  const record = detailRecord(item.detail)
  const path = stringField(record, ['path', 'file', 'filePath', 'target'])
  const query = stringField(record, ['query', 'pattern', 'q', 'glob'])
  const bucket = activityBucket(item)
  if (bucket === 'search') {
    const what = query ?? item.label ?? '代码'
    return running ? `正在检索 ${what}` : `已检索 ${what}`
  }
  if (bucket === 'read') {
    const where = path ? basename(path) : (item.label ?? '文件')
    return running ? `正在读取 ${where}` : `已读取 ${where}`
  }
  const label = item.label ?? item.kind
  return running ? `正在 ${label}` : `已完成 ${label}`
}
