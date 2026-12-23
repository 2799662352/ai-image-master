// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import type { WebContentsView, Session } from 'electron'
import { PageHandoff } from '../pageHandoff'
import { BrowserRuntime } from '../browserRuntime'

vi.mock('electron', () => ({ BaseWindow: class {} }))

function guest(id: string, owner: string, threadId: string) {
  const handoff = new PageHandoff()
  handoff.change({ id, owner, threadId, action: 'share', change: 'startFull', requestId: id, revision: 1 })
  return { id, owner, handoff, view: {} as WebContentsView }
}

afterEach(() => vi.useRealTimers())

it('renews only the exact live conversation lease and releases its final partition', () => {
  vi.useFakeTimers()
  const expired = vi.fn()
  const runtime = new BrowserRuntime<ReturnType<typeof guest>>(expired)
  const first = guest('one', 'profile', 'a')
  const second = guest('two', 'profile', 'a')
  const create = vi.fn(() => ({} as Session))
  const session = runtime.session('profile', create)
  runtime.pages.set(first.id, first)
  runtime.pages.set(second.id, second)
  runtime.renew(first)
  expect(runtime.locked(second)).toBe(true)
  expect(runtime.locked(guest('other', 'profile', 'b'))).toBe(false)
  expect(runtime.locked(guest('other', 'different', 'a'))).toBe(false)
  vi.advanceTimersByTime(119_000)
  runtime.renew(second)
  runtime.remove(first)
  expect(runtime.session('profile', create)).toBe(session)
  runtime.unlock('profile', 'b')
  vi.advanceTimersByTime(119_000)
  expect(runtime.locked(second)).toBe(true)
  vi.advanceTimersByTime(1000)
  expect(runtime.locked(second)).toBe(false)
  expect(expired).toHaveBeenCalledExactlyOnceWith('profile')
  runtime.renew(second)
  runtime.remove(second)
  expect(runtime.locked(second)).toBe(false)
  expect(runtime.session('profile', create)).not.toBe(session)
  expect(vi.getTimerCount()).toBe(0)
})

it('cannot lock an inactive, manually controlled or unregistered guest', () => {
  const page = guest('page', 'profile', 'a')
  const runtime = new BrowserRuntime<typeof page>(() => {})
  expect(() => runtime.renew(page)).toThrow()
  runtime.pages.set(page.id, page)
  page.handoff.takeOver()
  expect(() => runtime.renew(page)).toThrow()
})
