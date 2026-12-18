import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, TimelineItem } from '../../../../../types/agent-timeline'
import { useFileExplorerStore } from '../../file-explorer/store'
import { MessageBubble } from '../MessageBubble'

afterEach(() => {
  cleanup()
})

const openReference = vi.fn(async () => undefined)

const textItem = (id: string, content: string): TimelineItem => ({
  type: 'text',
  id,
  startedAt: 1,
  content,
})

const shellItem = (
  id: string,
  overrides: Partial<Extract<TimelineItem, { type: 'shell' }>> = {},
): TimelineItem => ({
  type: 'shell',
  id,
  startedAt: 2,
  endedAt: 3,
  command: 'npm run test',
  stdout: 'ok',
  stderr: '',
  exitCode: 0,
  ...overrides,
})

const fileEditItem = (
  id: string,
  overrides: Partial<Extract<TimelineItem, { type: 'fileEdit' }>> = {},
): TimelineItem => ({
  type: 'fileEdit',
  id,
  startedAt: 4,
  endedAt: 5,
  changes: [
    {
      path: 'src/App.tsx',
      operation: 'edit',
      diff: '@@\n-old\n+new',
      added: 1,
      removed: 1,
    },
  ],
  totalAdded: 1,
  totalRemoved: 1,
  ...overrides,
})

function assistantMessage(items: TimelineItem[]): Message {
  return {
    id: 'msg_1',
    role: 'assistant',
    createdAt: 1,
    items,
  }
}

function renderMessage(items: TimelineItem[]): ReturnType<typeof render> {
  return render(<MessageBubble message={assistantMessage(items)} />)
}

describe('MessageBubble evidence grouping', () => {
  beforeEach(() => {
    openReference.mockClear()
    useFileExplorerStore.setState({ tabs: [], activeTabId: null, openReference } as never)
  })

  it('folds the command and the file edit into one trail that opens on click', () => {
    renderMessage([
      textItem('text_1', 'Here is the result.'),
      shellItem('cmd_1'),
      fileEditItem('edit_1'),
    ])

    expect(screen.getByText('Here is the result.')).toBeTruthy()
    const trail = screen.getByRole('button', { name: /工作记录 · 2 步/ })
    expect(screen.queryByText('已运行 npm run test')).toBeNull()
    fireEvent.click(trail)
    expect(screen.getByText('已运行 npm run test')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open diff for src/App.tsx' })).toBeTruthy()
    expect(screen.queryByText('Open output')).toBeNull()
  })

  it('keeps separate evidence placements when narrative text appears between evidence items', () => {
    renderMessage([
      textItem('text_1', 'Before evidence'),
      shellItem('cmd_1', { command: 'echo first' }),
      textItem('text_2', 'Between evidence'),
      fileEditItem('edit_1', {
        changes: [
          {
            path: 'src/second.ts',
            operation: 'edit',
            diff: '@@\n-old\n+new',
            added: 2,
            removed: 0,
          },
        ],
        totalAdded: 2,
        totalRemoved: 0,
      }),
      textItem('text_3', 'After evidence'),
    ])

    fireEvent.click(screen.getByRole('button', { name: /已运行 echo first/ }))
    expect(screen.getByText('已运行 echo first')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /工作记录 · 1 步/ }))
    expect(screen.getByRole('button', { name: 'Open diff for src/second.ts' })).toBeTruthy()

    const renderedText = document.body.textContent ?? ''
    expect(renderedText.indexOf('Before evidence')).toBeLessThan(renderedText.indexOf('echo first'))
    expect(renderedText.indexOf('echo first')).toBeLessThan(renderedText.indexOf('Between evidence'))
    expect(renderedText.indexOf('Between evidence')).toBeLessThan(renderedText.indexOf('src/second.ts'))
    expect(renderedText.indexOf('src/second.ts')).toBeLessThan(renderedText.indexOf('After evidence'))
  })

  it('keeps manual choices across append, completion and another live step', () => {
    const first = shellItem('a', { endedAt: undefined, exitCode: undefined })
    const { rerender } = renderMessage([first])
    const button = screen.getByRole('button', { name: /正在运行 npm/ })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    const update = (items: TimelineItem[]) => rerender(<MessageBubble message={assistantMessage(items)} />)
    update([first, shellItem('b', { endedAt: undefined, exitCode: undefined })])
    expect(screen.getByText('另有 1 项进行中')).toBeTruthy()
    expect(screen.queryByText('在侧栏打开输出')).toBeNull()
    update([shellItem('a'), shellItem('b')])
    update([shellItem('a'), shellItem('b'), shellItem('c', { endedAt: undefined })])
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    update([shellItem('a'), shellItem('b'), shellItem('c')])
    expect(screen.getByRole('button', { name: /工作记录 · 3 步/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('follows completion automatically until the user inspects a detail', () => {
    const { rerender } = renderMessage([shellItem('a', { endedAt: undefined })])
    rerender(<MessageBubble message={assistantMessage([shellItem('a')])} />)
    expect(screen.getByRole('button', { name: /已运行 npm/ }).getAttribute('aria-expanded')).toBe('false')
    rerender(<MessageBubble message={assistantMessage([shellItem('a'), shellItem('b', { endedAt: undefined })])} />)
    fireEvent.click(screen.getByRole('button', { name: /已运行 npm/ }))
    rerender(<MessageBubble message={assistantMessage([shellItem('a'), shellItem('b')])} />)
    expect(screen.getByText('在侧栏打开输出')).toBeTruthy()
  })

  it('surfaces mixed outcomes before expansion and opens shell output in the panel', () => {
    renderMessage([
      shellItem('bad', { exitCode: 1, stderr: 'test failed' }),
      { type: 'activity', id: 'cancel', startedAt: 1, endedAt: 3, kind: 'read_file', status: 'cancelled' },
    ])
    const button = screen.getByRole('button', { name: /1 项异常.*1 项取消/ })
    fireEvent.click(button)
    expect(screen.getByText('已取消读取文件')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /退出码 1/ }))
    fireEvent.click(screen.getByText('在侧栏打开输出'))
    expect(openReference).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', openBehavior: 'shellOutput' }))
  })

  it('does not claim cancelled or failed file operations in the final change list', () => {
    renderMessage([
      fileEditItem('f', { status: 'error' }),
      fileEditItem('cancel', { status: 'cancelled', changes: [] }),
      shellItem('cmd', { status: 'cancelled', exitCode: undefined }),
    ])
    expect(screen.queryByTestId('file-change-summary')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /1 项异常.*2 项取消/ }))
    expect(screen.getByText('编辑失败 · App.tsx')).toBeTruthy()
    expect(screen.getByText('已取消运行 npm run test')).toBeTruthy()
  })

  it('keeps an inspected single step open when a parallel step arrives', () => {
    const first = shellItem('a')
    const { rerender } = renderMessage([first])
    fireEvent.click(screen.getByRole('button', { name: /已运行 npm/ }))
    rerender(<MessageBubble message={assistantMessage([first, shellItem('b')])} />)
    expect(screen.getByText('在侧栏打开输出')).toBeTruthy()
  })

  it('opens a lone failed activity in one click and keeps its error separate from arguments', () => {
    renderMessage([{
      type: 'activity', id: 'tool', kind: 'mcpToolCall', label: 'GitHub',
      startedAt: 1, endedAt: 2, status: 'error', error: 'Timeout', detail: '{"query":"demo"}',
    }])
    fireEvent.click(screen.getByRole('button', { name: /失败.*GitHub/ }))
    expect(screen.getByText('Timeout')).toBeTruthy()
    fireEvent.click(screen.getByText('在侧栏打开详情'))
    expect(openReference).toHaveBeenCalledWith(expect.objectContaining({ type: 'mcp', status: 'error' }))
  })
})
