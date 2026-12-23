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

it('keeps full-access HTML previews in the same lease without sharing the web partition', () => {
  const web = guest('web', 'profile', 'a')
  const html = { ...guest('preview', 'profile', 'a'), target: { kind: 'html' }, local: {} }
  const file = { ...guest('file', 'profile', 'a'), target: { kind: 'file' }, local: {} }
  const runtime = new BrowserRuntime<typeof web | typeof html>(() => {})
  for (const page of [web, html, file]) runtime.pages.set(page.id, page)
  runtime.renew(html)
  expect(runtime.locked(web)).toBe(true)
  expect(runtime.locked(file)).toBe(false)
  expect(() => runtime.renew(file)).toThrow()
  runtime.remove(web)
  expect(runtime.locked(html)).toBe(true)
  runtime.remove(html)
  expect(runtime.hasLease('profile')).toBe(false)
})

it('cannot lock an inactive, manually controlled or unregistered guest', () => {
  const page = guest('page', 'profile', 'a')
  const runtime = new BrowserRuntime<typeof page>(() => {})
  expect(() => runtime.renew(page)).toThrow()
  runtime.pages.set(page.id, page)
  page.handoff.takeOver()
  expect(() => runtime.renew(page)).toThrow()
})
