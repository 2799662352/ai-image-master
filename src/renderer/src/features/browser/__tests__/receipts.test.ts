import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginDisplay, displayStatus, forgetDisplay, markDisplay, matchesTarget, useReceipts, waitForDisplay } from '../receipts'
import type { PageStatus, PreviewTarget } from '../../../../../shared/agentBrowser'

const target: PreviewTarget = { kind: 'web', url: 'http://localhost:5173/' }
function setup() {
  const requestId = beginDisplay('tab', 'A')
  const status: PageStatus = {
    id: 'tab', owner: 'A', requestId, title: 'Demo', url: target.url,
    loading: false, ready: true, visible: true, back: false, forward: false, revision: 2,
  }
  return { status, pending: waitForDisplay('tab', target, () => true, 300) }
}

afterEach(() => { forgetDisplay('tab'); vi.useRealTimers() })

describe('foreground browser receipts', () => {
  it('requires the same owner, request, visible surface and completed main document', async () => {
    const { status, pending } = setup()
    expect(displayStatus({ ...status, owner: 'B' }, true)).toBe(false)
    expect(displayStatus({ ...status, requestId: 'old' }, true)).toBe(false)
    displayStatus({ ...status, revision: 0, ready: false }, true)
    displayStatus({ ...status, loading: true }, true)
    expect(displayStatus({ ...status, revision: 1 }, true)).toBe(false)
    displayStatus(status, true)
    expect(await pending).toEqual({ state: 'displayed', requestId: status.requestId })
  })

  it('does not report success for a covered, background or closed tab', async () => {
    const a = setup()
    displayStatus(a.status, false)
    expect((await a.pending).state).toBe('hidden')
    const b = setup()
    displayStatus({ ...b.status, visible: false }, true)
    expect((await b.pending).state).toBe('hidden')
    const c = setup()
    forgetDisplay('tab')
    expect((await c.pending).state).toBe('expired')
  })

  it('expires a superseded navigation and rejects stale callbacks', async () => {
    const a = setup()
    displayStatus({ ...a.status, loading: true }, true)
    displayStatus({ ...a.status, revision: 3 }, true)
    expect((await a.pending).state).toBe('expired')
    const b = setup()
    expect(displayStatus(a.status, true)).toBe(false)
    markDisplay('tab', b.status.requestId, 'failed', 'offline')
    expect((await b.pending).state).toBe('failed')
  })

  it('keeps the original delivery through same-document history rewrites while loading', async () => {
    const a = setup()
    displayStatus({ ...a.status, documentRevision: 2, loading: true }, true)
    displayStatus({ ...a.status, documentRevision: 2, revision: 3, loading: true }, true)
    displayStatus({ ...a.status, documentRevision: 2, revision: 4, url: target.url + '?page=1' }, true)
    expect((await a.pending).state).toBe('displayed')
  })

  it('reports loading instead of an expired grant for a slow page', async () => {
    vi.useFakeTimers()
    const a = setup()
    displayStatus({ ...a.status, loading: true }, true)
    await vi.advanceTimersByTimeAsync(301)
    expect((await a.pending).state).toBe('loading')
  })

  it('settles once on timeout, even if a success arrives late', async () => {
    vi.useFakeTimers()
    const a = setup()
    await vi.advanceTimersByTimeAsync(301)
    displayStatus(a.status, true)
    expect((await a.pending).state).toBe('requested')
  })

  it('keeps a delivered URL attached across a server-side redirect', async () => {
    const a = setup()
    const finalUrl = 'https://login.example.com/callback?next=console'
    displayStatus({ ...a.status, url: finalUrl }, true)
    expect(await a.pending).toEqual({ state: 'displayed', requestId: a.status.requestId })
    expect(matchesTarget(target, target, useReceipts.getState().pages.tab)).toBe(true)
    expect(matchesTarget(target, { kind: 'web', url: finalUrl }, useReceipts.getState().pages.tab)).toBe(false)
  })
})
