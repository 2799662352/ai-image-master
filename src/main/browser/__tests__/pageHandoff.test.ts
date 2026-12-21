import { describe, expect, it, vi } from 'vitest'
import type { AssistCommand, ShareChange } from '../../../shared/agentBrowser'
import { PageHandoff } from '../pageHandoff'

function fixture() {
  const page = new PageHandoff()
  const scope = { id: 'tab', owner: 'native', revision: 3, requestId: 'request', threadId: 'chat' }
  const change = (change: ShareChange, threadId = 'chat') => page.change({
    ...scope, threadId, change, action: 'share', viewId: page.state?.viewId,
  })
  const cmd = (operation: AssistCommand['operation'] = 'read'): AssistCommand => ({
    ...scope, operation, action: 'assist', viewId: page.state?.viewId ?? '',
  })
  const execute = vi.fn(async () => ({ untrustedText: 'Visible' }))
  const run = (args = cmd()) => page.run(args, () => true, execute)
  return { page, change, cmd, run, execute }
}

describe('per-page browser grants', () => {
  it('starts private and rejects stale, unowned, hidden or unauthorized requests before reading', async () => {
    const { page, change, cmd, run, execute } = fixture()
    await expect(run()).rejects.toThrow()
    expect(() => change('allowScroll')).toThrow()
    change('start')
    for (const bad of [{ threadId: '' }, { threadId: 'other' }, { revision: 4 }, { requestId: 'old' }, { viewId: 'old' }]) {
      await expect(run({ ...cmd(), ...bad })).rejects.toThrow()
    }
    await expect(page.run(cmd(), () => false, execute)).rejects.toThrow()
    await expect(run(cmd('down'))).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
    await expect(run()).resolves.toEqual({ untrustedText: 'Visible' })
    change('allowScroll')
    await expect(run(cmd('up'))).resolves.toBeDefined()
    await expect(run({ ...cmd(), operation: 'resume' as never })).rejects.toThrow()
    change('readOnly')
    await expect(run(cmd('up'))).rejects.toThrow()
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('only promotes the new chat once and never accepts the placeholder caller', async () => {
    const { change, cmd, run } = fixture()
    change('start', 'new-chat')
    await expect(run({ ...cmd(), threadId: 'new-chat' })).rejects.toThrow()
    await expect(run()).rejects.toThrow()
    change('adopt')
    await expect(run()).resolves.toBeDefined()
    expect(() => change('adopt', 'other')).toThrow()
  })

  it.each(['pause', 'takeOver', 'stop', 'hide', 'handoff', 'input'] as const)(
    'drops an in-flight result across %s and even immediate re-grant', async mode => {
      const { page, change, cmd, run, execute } = fixture()
      change('start')
      change('allowScroll')
      const previous = cmd('down')
      const pending = run()
      const duplicate = run()
      if (mode === 'hide') page.revoke()
      else if (mode === 'handoff') void run(cmd('handoff'))
      else if (mode === 'input') page.takeOver()
      else change(mode)
      const blocked = run()
      if (page.state) {
        expect(() => change('allowScroll')).toThrow()
        change('resume')
        expect(page.state?.access).toBe('scroll')
      } else change('start')
      await expect(pending).rejects.toThrow()
      await expect(duplicate).rejects.toThrow()
      await expect(blocked).rejects.toThrow()
      await expect(run(previous)).rejects.toThrow()
      expect(execute).toHaveBeenCalledTimes(1)
      await expect(run()).resolves.toBeDefined()
    })

  it('requires a distinct grant, consumes one answer and rejects concurrent work across resume', async () => {
    const { page, change, cmd, run } = fixture()
    change('start')
    await expect(run(cmd('snapshot'))).rejects.toThrow()
    change('allowScroll')
    await expect(run(cmd('click'))).rejects.toThrow()
    change('allowClick')
    const action = cmd('click')
    const review = () => page.confirm({ ref: 'e1', label: 'Expand' }, () => {})
    const request = page.run(action, () => true, async () => ({ status: await review() ? 'verified' : 'blocked' }))
    const answer = { ...action, action: 'share' as const, change: 'approveClick' as const, reviewId: page.state?.review?.id }
    expect(answer.reviewId).toBeTruthy()
    expect(() => page.change({ ...answer, reviewId: 'old' })).toThrow()
    expect(() => page.change({ ...answer, threadId: 'another' })).toThrow()
    page.change(answer)
    expect(() => page.change(answer)).toThrow()
    await expect(request).resolves.toMatchObject({ status: 'verified' })
    const again = page.run(action, () => true, async () => ({ status: await review() ? 'verified' : 'blocked' }))
    expect(() => page.change(answer)).toThrow()
    page.takeOver()
    change('resume')
    const duplicate = run(cmd('snapshot'))
    await expect(again).resolves.toEqual({ status: 'blocked' })
    await expect(duplicate).rejects.toThrow('等待')
    expect(page.state?.review).toBeUndefined()
    await expect(run(action)).rejects.toThrow()
    await expect(run(cmd('snapshot'))).resolves.toBeDefined()
  })

  it('expires a pending review without authorizing an action', async () => {
    vi.useFakeTimers()
    try {
      const { page, change, cmd } = fixture()
      change('start')
      change('allowClick')
      const request = page.run(cmd('click'), () => true, async () => ({
        status: await page.confirm({ ref: 'e1', label: 'test' }, () => {}) ? 'verified' : 'blocked',
      }))
      await vi.advanceTimersByTimeAsync(60_000)
      await expect(request).resolves.toEqual({ status: 'blocked' })
      expect(page.state?.review).toBeUndefined()
    } finally { vi.useRealTimers() }
  })

  it('discards results when the window is no longer visible', async () => {
    const { page, change, cmd, execute } = fixture()
    change('start')
    let visible = true
    const read = page.run(cmd(), () => visible, execute)
    visible = false
    await expect(read).rejects.toThrow()
  })
})
