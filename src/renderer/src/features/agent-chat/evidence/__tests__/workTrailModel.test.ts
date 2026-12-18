import { describe, expect, it } from 'vitest'
import type { TimelineItem } from '../../../../../../types/agent-timeline'
import { activityTitle, reasoningTitle, workTrailHeadline } from '../workTrailModel'

const reasoning = (id: string, startedAt: number, endedAt?: number): TimelineItem => ({
  type: 'reasoning',
  id,
  startedAt,
  endedAt,
  content: '想一下',
})

const shell = (id: string, endedAt: number | null = 2): TimelineItem => ({
  type: 'shell',
  id,
  startedAt: 1,
  ...(endedAt == null ? {} : { endedAt, exitCode: 0 }),
  command: 'git status',
  stdout: '',
  stderr: '',
})

const edit = (id: string): TimelineItem => ({
  type: 'fileEdit',
  id,
  startedAt: 1,
  endedAt: 2,
  changes: [
    { path: 'src/a.ts', operation: 'edit', diff: '', added: 1, removed: 0 },
    { path: 'src/b.ts', operation: 'edit', diff: '', added: 2, removed: 1 },
  ],
  totalAdded: 3,
  totalRemoved: 1,
})

const search = (id: string): TimelineItem => ({
  type: 'activity',
  id,
  startedAt: 1,
  endedAt: 2,
  kind: 'mcpToolCall',
  label: 'grep',
  detail: '{"pattern":"oauth"}',
  status: 'success',
})

const read = (id: string, endedAt?: number): TimelineItem => ({
  type: 'activity',
  id,
  startedAt: 1,
  endedAt,
  kind: 'mcpToolCall',
  label: 'read_file',
  detail: '{"path":"src/renderer/ConnectorsSection.tsx"}',
  status: endedAt ? 'success' : 'running',
})

describe('workTrailHeadline', () => {
  it('summarizes a finished turn the way the activity header reads', () => {
    expect(workTrailHeadline([edit('e'), search('s'), shell('c'), read('r', 2)])).toBe(
      '已编辑 2 个文件，探索了 1 个文件，1 次搜索，运行了 1 个命令',
    )
  })

  it('names only the step that is still running', () => {
    expect(workTrailHeadline([read('r'), search('s')])).toBe('正在探索 1 个文件')
  })

  it('says commands are in progress instead of a finished count', () => {
    expect(workTrailHeadline([shell('a', null), shell('b', null)])).toBe('运行中 2 个命令')
  })

  it('keeps a thought visible beside a command that has not finished', () => {
    expect(workTrailHeadline([reasoning('t', 0), shell('c', null)])).toBe('思考中，运行中 1 个命令')
  })

  it('names a finished thought by how long it took', () => {
    expect(reasoningTitle(reasoning('t', 0, 4000) as Extract<TimelineItem, { type: 'reasoning' }>)).toBe(
      '思考了 4 秒',
    )
    expect(workTrailHeadline([reasoning('t', 0, 4000)])).toBe('思考了 4 秒')
  })

  it('turns a file read and a search into the step titles', () => {
    expect(activityTitle(read('r', 2) as Extract<TimelineItem, { type: 'activity' }>)).toBe(
      '已读取 ConnectorsSection.tsx',
    )
    expect(activityTitle(search('s') as Extract<TimelineItem, { type: 'activity' }>)).toBe('已检索 oauth')
  })
})
