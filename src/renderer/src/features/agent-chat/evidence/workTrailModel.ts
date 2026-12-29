import type { ActivityItem, ShellItem, TimelineItem } from '../../../../../types/agent-timeline'
import { activityStatus, searchMiss, shellStatus, workStatus } from './workStatus'

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || path
}

export function isWorkTrailItem(item: TimelineItem): boolean {
  switch (item.type) {
    case 'reasoning':
    case 'shell':
      return true
    case 'fileEdit':
      return item.changes.length > 0 || Boolean(item.status)
    case 'activity':
      if (item.kind === 'plan' || item.delegation) return false
      return true
    default:
      return false
  }
}

function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '不到 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)} 分` + (seconds % 60 ? ` ${seconds % 60} 秒` : '')
}

export function reasoningTitle(item: Extract<TimelineItem, { type: 'reasoning' }>): string {
  if (item.endedAt == null) return '思考中'
  return `思考了 ${duration(item.endedAt - item.startedAt)}`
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

// Only classify the tool itself. An argument such as "src/Search.tsx" is not a search.
export function activityBucket(item: ActivityItem): 'search' | 'read' | 'other' {
  const label = item.label ?? item.kind
  if (/(?:^|__|\/)browser_read$/.test(label)) return 'other'
  if (item.kind === 'webSearch' || /(?:^|[./:_\s-])(?:[ef]?grep|rg|search|glob)(?:$|[_\s-])|检索|查找/i.test(label)) return 'search'
  if (/(?:^|[./:_\s-])(?:read|open_file)(?:$|[_\s-])|读取/i.test(label)) return 'read'
  return 'other'
}

// A tool call finishing doesn't mean a render finished. Name only the operation
// we observed, leaving task progress and media results to their own cards.
const toolLabels = new Map([
  ['present', '提交交付文件'],
  ['browser_open', '请求打开网页'],
  ['browser_tabs', '管理当前对话的网页标签'],
  ['browser_lock', '切换网页独占操作'],
  ['browser_take_screenshot', '截取共享网页'],
  ['browser_read', '读取共享页可见文字'],
  ['browser_snapshot', '查看共享页可操作控件'],
  ['browser_select', '选取网页元素'],
  ['browser_annotate', '添加网页标注'],
  ['browser_click', '点击共享页控件'],
  ['browser_scroll', '滚动共享网页'],
  ['browser_fill', '填写网页文本框'],
  ['browser_back', '返回来源网页'],
  ['browser_handoff', '交给用户接管网页'],
  ['generate_image', '提交图片生成任务'],
  ['generate_images', '提交批量出图任务'],
  ['generate_video', '提交视频生成任务'],
  ['check_image_task', '查询出图进度'],
  ['check_video_task', '查询视频进度'],
  ['list_portrait_library', '查询素材库'],
  ['add_to_portrait_library', '添加到素材库'],
  ['video_workbench_add_tasks', '添加工作台卡片'],
  ['video_workbench_update_task', '更新工作台卡片'],
  ['video_workbench_status', '查看工作台状态'],
  ['video_workbench_start', '提交工作台任务'],
])

export function activityTitle(item: ActivityItem): string {
  const label = item.label?.trim() || item.kind
  const bucket = activityBucket(item)
  let action: string
  if (bucket === 'search') {
    const query = item.kind === 'webSearch' ? item.detail : stringField(detailRecord(item.detail), ['query', 'pattern', 'q', 'glob'])
    action = query ? `检索 ${query}` : '检索'
  } else if (bucket === 'read') {
    const path = stringField(detailRecord(item.detail), ['path', 'file', 'filePath', 'target'])
    action = path ? `读取 ${basename(path)}` : '读取文件'
  } else {
    const tool = label.replace(/^mcp:catimation\/|^mcp__catimation__/i, '')
    action = toolLabels.get(tool) ?? `调用 ${label}`
  }
  switch (activityStatus(item)) {
    case 'running': return item.progress ? `正在${action} · ${item.progress}` : `正在${action}`
    case 'cancelled': return `已取消${action}`
    case 'error': return `失败 · ${action}`
    case 'success': return `已${action}`
  }
}

export function shellTitle(item: ShellItem): string {
  const command = item.command || '命令'
  if (searchMiss(item)) return `未找到匹配项 · ${command}`
  switch (shellStatus(item)) {
    case 'running': return `正在运行 ${command}`
    case 'cancelled': return `已取消运行 ${command}`
    case 'success': return `已运行 ${command}`
    case 'error': return item.exitCode == null
      ? `未返回退出码 · ${command}`
      : `运行失败（退出码 ${item.exitCode}）· ${command}`
  }
}

export function stepTitle(item: TimelineItem): string {
  switch (item.type) {
    case 'shell': return shellTitle(item)
    case 'activity': return activityTitle(item)
    case 'reasoning': return reasoningTitle(item)
    case 'fileEdit': {
      const path = item.changes[0]?.path
      const target = item.changes.length === 1 && path ? basename(path) : '文件'
      if (item.status === 'cancelled') return `已取消编辑 ${target}`
      if (item.status === 'error') return `编辑失败 · ${target}`
      return `正在编辑 ${target}`
    }
    default: return '正在处理'
  }
}

/** One contiguous group. Wall time avoids double-counting concurrent calls. */
export function workTrailSummary(items: TimelineItem[]) {
  let first = Infinity
  let last = -Infinity
  let active: TimelineItem | undefined
  let running = 0
  let errors = 0
  let cancelled = 0
  for (const item of items) {
    const status = workStatus(item)
    if (status === 'running') {
      // Prefer the concrete operation over a parallel thinking indicator.
      if (!active || active.type === 'reasoning') active = item
      running++
    }
    if (status === 'error') errors++
    if (status === 'cancelled') cancelled++
    first = Math.min(first, item.startedAt)
    if (item.endedAt != null) last = Math.max(last, item.endedAt)
  }
  const single = items.length === 1 ? items[0] : undefined
  const elapsed = last >= first ? ` · ${duration(last - first)}` : ''
  let title = `工作记录 · ${items.length} 步${elapsed}`
  if (active) title = stepTitle(active)
  else if (single && (single.type !== 'fileEdit' || single.status)) title = stepTitle(single)
  return { title, running, errors, cancelled }
}
