import type { ActivityItem, ShellItem, TimelineItem } from '../../../../../types/agent-timeline'

// Only a standalone search has a predictable "no matches" exit code. A pipeline
// or chained command can have failed elsewhere even if it starts with rg.
export function searchMiss(item: ShellItem): boolean {
  return item.endedAt != null && item.status !== 'cancelled' && item.exitCode === 1 && !item.stderr.trim() &&
    /^\s*(?:(?:rg|[ef]?grep)(?:\.exe)?|git\s+grep)\s/i.test(item.command) &&
    !/[;&|\r\n]/.test(item.command)
}

export function shellStatus(item: ShellItem): 'running' | 'success' | 'error' | 'cancelled' {
  if (item.status === 'cancelled') return 'cancelled'
  if (item.endedAt == null) return item.status ?? 'running'
  return (item.exitCode === 0 && !item.status) || searchMiss(item) ? 'success' : 'error'
}

export function activityStatus(item: ActivityItem): NonNullable<ActivityItem['status']> {
  return item.status ?? (item.endedAt == null ? 'running' : 'success')
}

export function workStatus(item: TimelineItem) {
  if (item.type === 'activity') return activityStatus(item)
  if (item.type === 'shell') return shellStatus(item)
  if (item.type === 'fileEdit' && item.status) return item.status
  return item.endedAt == null ? 'running' : 'success'
}
