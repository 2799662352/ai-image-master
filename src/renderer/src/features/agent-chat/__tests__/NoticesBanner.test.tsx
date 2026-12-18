import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMcpStore } from '../../agent-workspace/useMcpStore'
import { NoticesBanner } from '../NoticesBanner'
import { pluginLoginNotice } from '../pluginLoginNotice'
import { useAgentChatStore } from '../store'

function login(name: string, success: boolean) {
  act(() => useAgentChatStore.getState().pushNotice(pluginLoginNotice({ name, success })))
}

describe('plugin login feedback', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useAgentChatStore.setState({ notices: [] })
    render(<><NoticesBanner loginOnly /><NoticesBanner /></>)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    useAgentChatStore.setState({ notices: [] })
  })

  it('replaces the same connector result and expires only its success after four seconds', () => {
    login('GitHub', false)
    login('Figma', false)
    login('GitHub', true)
    expect(screen.queryByText(/GitHub 登录未完成/)).toBeNull()
    expect(screen.getByText('GitHub 已登录')).toBeTruthy()
    act(() => vi.advanceTimersByTime(4000))
    expect(screen.queryByText('GitHub 已登录')).toBeNull()
    expect(screen.getByText(/Figma 登录未完成/)).toBeTruthy()
  })

  it('never dismisses a later failure with a stale success timer and retries the right server', () => {
    const start = vi.spyOn(useMcpStore.getState(), 'startOAuthLogin').mockResolvedValue(undefined)
    login('GitHub', true)
    login('GitHub', false)
    act(() => vi.advanceTimersByTime(5000))
    fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
    expect(start).toHaveBeenCalledWith('GitHub')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }))
    expect(screen.queryByText(/GitHub 登录未完成/)).toBeNull()
  })

  it('does not time out other chat notices', () => {
    act(() => useAgentChatStore.getState().pushNotice({
      id: 'config', kind: 'configWarning', level: 'info', message: '配置已更新',
    }))
    login('GitHub', true)
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByText('配置已更新')).toBeTruthy()
  })
})
