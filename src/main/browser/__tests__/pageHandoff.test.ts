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

  it('automatically previews successive clicks with a single full grant', async () => {
    vi.useFakeTimers()
    try {
      const { page, change, cmd, run } = fixture()
      change('start')
      await expect(run(cmd('snapshot'))).rejects.toThrow()
      change('allowScroll')
      await expect(run(cmd('click'))).rejects.toThrow()
      await expect(run(cmd('select'))).rejects.toThrow()
      change('allowFull')
      await expect(run(cmd('select'))).resolves.toBeDefined()
      const action = cmd('click')
      await expect(run({ ...action, threadId: 'other' })).rejects.toThrow()
      for (const label of ['Expand', 'Next']) {
        const target = { ref: 'e1', label }
        const notify = vi.fn()
        const request = page.run(action, () => true, async () => ({
          status: await page.previewClick(target, notify) ? 'verified' : 'blocked',
        }))
        expect(notify).toHaveBeenCalledOnce()
        expect(page.state?.clicking).toEqual(target)
        await expect(run(cmd('snapshot'))).rejects.toThrow('等待')
        await vi.advanceTimersByTimeAsync(850)
        await expect(request).resolves.toEqual({ status: 'verified' })
        expect(page.state?.clicking).toBeUndefined()
      }
    } finally { vi.useRealTimers() }
  })

  it.each(['pause', 'readOnly', 'stop', 'takeOver', 'handoff'] as const)(
    'interrupts a click immediately across %s without leaking into the next grant', async mode => {
      const { page, change, cmd, run } = fixture()
      change('startFull')
      const action = cmd('click')
      const pending = page.run(action, () => true, async () => ({
        status: await page.previewClick({ ref: 'e1', label: 'test' }, () => {}) ? 'verified' : 'blocked',
      }))
      if (mode === 'handoff') {
        await run(cmd('handoff'))
        expect(page.state?.waiting).toBe(true)
      } else change(mode)
      if (mode === 'readOnly') change('allowFull')
      else if (mode === 'stop') change('startFull')
      else change('resume')
      await expect(pending).resolves.toEqual({ status: 'blocked' })
      expect(page.state?.clicking).toBeUndefined()
      expect(page.state?.waiting).toBeUndefined()
      await expect(run(action)).rejects.toThrow()
      await expect(run(cmd('snapshot'))).resolves.toBeDefined()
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
