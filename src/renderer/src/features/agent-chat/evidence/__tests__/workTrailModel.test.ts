import { describe, expect, it } from 'vitest'
import type { ActivityItem, ShellItem, TimelineItem } from '../../../../../../types/agent-timeline'
import { activityTitle, reasoningTitle, workTrailSummary } from '../workTrailModel'

const reasoning = (id: string, startedAt: number, endedAt?: number): TimelineItem => ({
  type: 'reasoning',
  id,
  startedAt,
  endedAt,
  content: '想一下',
})

const shell = (id: string, endedAt: number | null = 2): ShellItem => ({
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

const search = (id: string): ActivityItem => ({
  type: 'activity',
  id,
  startedAt: 1,
  endedAt: 2,
  kind: 'mcpToolCall',
  label: 'grep',
  detail: '{"pattern":"oauth"}',
  status: 'success',
})

const read = (id: string, endedAt?: number): ActivityItem => ({
  type: 'activity',
  id,
  startedAt: 1,
  endedAt,
  kind: 'mcpToolCall',
  label: 'read_file',
  detail: '{"path":"src/renderer/ConnectorsSection.tsx"}',
  status: endedAt ? 'success' : 'running',
})

describe('activityTitle progress', () => {
  it('shows MCP progress only while the call is running', () => {
    expect(activityTitle({ ...read('r'), progress: 'Page 3' })).toMatch(/^正在.+ · Page 3$/)
    expect(activityTitle({ ...read('r', 2), progress: 'Page 3' })).not.toContain('Page 3')
  })
})

describe('workTrailSummary', () => {
  it('counts steps and measures elapsed time once across parallel work', () => {
    const result = workTrailSummary([edit('e'), search('s'), shell('c', 4001), read('r', 3001)])
    expect(result).toEqual({ title: '工作记录 · 4 步 · 4 秒', running: 0, errors: 0, cancelled: 0 })
  })

  it('identifies browser reads and text input as page actions', () => {
    expect(activityTitle({ ...read('r', 2), label: 'mcp:catimation/browser_read' })).toBe('已读取共享页可见文字')
    expect(activityTitle({ ...read('r', 2), label: 'browser_fill' })).toBe('已填写网页文本框')
  })

  it('names the live file, even when its path contains search', () => {
    const target = { ...read('r'), detail: JSON.stringify({ path: 'src/Search.tsx' }) }
    expect(workTrailSummary([target, search('s')]).title).toBe('正在读取 Search.tsx')
    expect(activityTitle(read('r', 2))).toBe('已读取 ConnectorsSection.tsx')
    expect(activityTitle(search('s'))).toBe('已检索 oauth')
    expect(activityTitle({ ...search('w'), kind: 'webSearch', detail: '原始查询' })).toBe('已检索 原始查询')
  })

  it('keeps errors and cancellations visible alongside a running command', () => {
    expect(workTrailSummary([
      reasoning('t', 0), shell('a', null), { ...shell('b'), exitCode: 1 },
      { ...read('r'), status: 'cancelled' }, { ...search('s'), status: 'error' },
    ])).toEqual({ title: '正在运行 git status', running: 2, errors: 2, cancelled: 1 })
  })

  it('keeps the distinction between no matches, failed searches, and missing exit codes', () => {
    const miss = { ...shell('a'), exitCode: 1, command: 'rg something', stdout: '' }
    expect(workTrailSummary([miss])).toMatchObject({ errors: 0, title: '未找到匹配项 · rg something' })
    for (const fields of [{ command: 'rg x | sort' }, { stderr: 'error' }, { exitCode: 2 }, { exitCode: undefined }]) {
      expect(workTrailSummary([{ ...miss, ...fields }]).errors).toBe(1)
    }
  })

  it('names creative tools without inventing task progress or a generated result', () => {
    const task = { ...read('v'), label: 'mcp:catimation/generate_video' }
    expect(activityTitle(task)).toBe('正在提交视频生成任务')
    expect(activityTitle({ ...task, status: 'success' })).toBe('已提交视频生成任务')
    expect(activityTitle({ ...task, status: 'error' })).toContain('失败')
  })

  it('preserves the timing of a single thought', () => {
    const thought = reasoning('t', 0, 4000)
    expect(reasoningTitle(thought as Extract<TimelineItem, { type: 'reasoning' }>)).toBe('思考了 4 秒')
    expect(workTrailSummary([thought]).title).toBe('思考了 4 秒')
  })
})
