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

  it('serializes passive observations, recovers from a rejection and never queues input', async () => {
    const { page, change, cmd, run } = fixture()
    change('startFull')
    const order: string[] = []
    let resume!: () => void
    const first = page.run(cmd(), () => true, async () => {
      order.push('read')
      await new Promise<void>(resolve => { resume = resolve })
      throw new Error('transient')
    })
    const second = page.run(cmd('snapshot'), () => true, async () => {
      order.push('snapshot')
      return { snapshotId: 'new' }
    })
    const third = page.run(cmd(), () => true, async () => {
      order.push('verify')
      return { untrustedText: 'done' }
    })
    await expect(run(cmd('click'))).rejects.toThrow('等待')
    expect(order).toEqual(['read'])
    resume()
    await expect(first).rejects.toThrow('transient')
    await expect(second).resolves.toMatchObject({ snapshotId: 'new' })
    await expect(third).resolves.toMatchObject({ untrustedText: 'done' })
    expect(order).toEqual(['read', 'snapshot', 'verify'])
  })

  it('withdraws queued screenshots immediately on interruption, even if the active read has not settled', async () => {
    const { page, change, cmd, run, execute } = fixture()
    change('startFull')
    let resume!: () => void
    const first = page.run(cmd(), () => true, async () => {
      await new Promise<void>(resolve => { resume = resolve })
      return { untrustedText: 'old' }
    })
    const queued = run({ ...cmd('snapshot'), screenshot: true })
    change('interrupt')
    await expect(queued).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
    resume()
    await expect(first).rejects.toThrow()
    await expect(run()).resolves.toMatchObject({ untrustedText: 'Visible' })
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

  it('cancels an overlapping Agent action on ordinary user input without taking control', async () => {
    const { page, change, cmd, run } = fixture()
    change('startFull')
    const viewId = page.state!.viewId
    const pending = page.run(cmd('click'), () => true, async () => ({
      status: await page.previewClick({ ref: 'e1', label: 'test' }, () => {}) ? 'verified' : 'blocked',
    }))
    expect(page.state?.clicking).toEqual({ ref: 'e1', label: 'test' })
    expect(page.interrupt()).toBe(true)
    await expect(pending).resolves.toEqual({ status: 'blocked' })
    expect(page.state).toMatchObject({ viewId, access: 'full', control: 'active' })
    expect(page.state?.clicking).toBeUndefined()
    await expect(run(cmd('snapshot'))).resolves.toBeDefined()
    expect(page.interrupt()).toBe(false)
  })

  it('invalidates an in-flight read on ordinary user input while keeping the grant active', async () => {
    const { page, change, cmd, run } = fixture()
    change('startFull')
    const viewId = page.state!.viewId
    let complete!: (value: { untrustedText: string }) => void
    const pending = page.run(cmd('read'), () => true, () => new Promise(resolve => { complete = resolve }))
    await expect.poll(() => !!complete).toBe(true)
    expect(page.interrupt()).toBe(true)
    complete({ untrustedText: 'stale' })
    await expect(pending).rejects.toThrow('页面或共享状态已变化')
    expect(page.state).toMatchObject({ viewId, access: 'full', control: 'active' })
    await expect(run(cmd('read'))).resolves.toEqual({ untrustedText: 'Visible' })
  })

  it('interrupts an in-flight action through the share command without dropping the grant', async () => {
    const { page, change, cmd, run } = fixture()
    change('startFull')
    const viewId = page.state!.viewId
    const pending = page.run(cmd('click'), () => true, async () => ({
      status: await page.previewClick({ ref: 'e1', label: 'test' }, () => {}) ? 'verified' : 'blocked',
    }))
    change('interrupt')
    await expect(pending).resolves.toEqual({ status: 'blocked' })
    expect(page.state).toMatchObject({ viewId, access: 'full', control: 'active' })
    expect(page.state?.clicking).toBeUndefined()
  })

  it('discards results when the window is no longer visible', async () => {
    const { page, change, cmd, execute } = fixture()
    change('start')
    let visible = true
    const read = page.run(cmd(), () => visible, execute)
    visible = false
    await expect(read).rejects.toThrow()
  })

  it('passes only the current access and control mode to a new tab, never a stale view or previous click', () => {
    const { page, change } = fixture()
    const stopped = new PageHandoff()
    stopped.inherit(page, 4, 'new')
    expect(stopped.state).toBeUndefined()
    change('start')
    change('pause')
    const child = new PageHandoff()
    child.inherit(page, 4, 'new')
    expect(child.state).toMatchObject({ access: 'read', control: 'paused' })
    expect(child.state?.viewId).not.toBe(page.state?.viewId)
  })

  it('reports navigation without carrying over private data or overriding a stop', async () => {
    const { page, change, cmd } = fixture()
    change('startFull')
    const result = await page.run(cmd('click'), () => true, async () => {
      page.carry(4, 'request')
      return { status: 'navigated', navigation: 'sameTab', untrustedText: 'old page' }
    })
    expect(result).toEqual({ status: 'navigated', navigation: 'sameTab' })
    const interrupted = await page.run({ ...cmd('click'), revision: 4 }, () => true, async () => {
      page.revoke()
      return { status: 'navigated', navigation: 'newTab', destinationId: 'extra' }
    })
    expect(interrupted).toEqual({ status: 'unverified' })
  })

  it('carries access across navigation while invalidating old view ids', async () => {
    const page = new PageHandoff()
    page.change({ id: 'tab', owner: 'native', action: 'share', change: 'startFull',
      threadId: 'chat', revision: 3, requestId: 'request' })
    const oldView = page.state!.viewId
    page.carry(4, 'request')
    expect(page.state).toMatchObject({ access: 'full', control: 'active' })
    expect(page.state!.viewId).not.toBe(oldView)
    await expect(page.run({ id: 'tab', owner: 'native', action: 'assist', operation: 'read',
      threadId: 'chat', revision: 4, requestId: 'request', viewId: oldView }, () => true, async () => ({}))).rejects.toThrow()
    await expect(page.run({ id: 'tab', owner: 'native', action: 'assist', operation: 'read',
      threadId: 'chat', revision: 4, requestId: 'request', viewId: page.state!.viewId }, () => true, async () => ({}))).resolves.toEqual({})
  })
})
