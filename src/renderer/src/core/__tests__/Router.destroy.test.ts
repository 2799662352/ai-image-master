import { afterEach, describe, expect, it, vi } from 'vitest'
import { Router } from '../Router'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Router.destroy', () => {
  it('removes the same hashchange and popstate listeners init registered', () => {
    const added = new Map<string, EventListener[]>()
    const removed = new Map<string, EventListener[]>()
    const realAdd = window.addEventListener.bind(window)
    const realRemove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      const key = String(type)
      const list = added.get(key) ?? []
      list.push(listener as EventListener)
      added.set(key, list)
      realAdd(type, listener as EventListener, options)
    })
    vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
      const key = String(type)
      const list = removed.get(key) ?? []
      list.push(listener as EventListener)
      removed.set(key, list)
      realRemove(type, listener as EventListener, options)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const router = new Router({ updateUrl: false, validTabs: ['generate'], defaultTab: 'generate' })
    router.init()
    router.destroy()

    for (const type of ['hashchange', 'popstate']) {
      expect(added.get(type)).toHaveLength(1)
      expect(removed.get(type)).toEqual(added.get(type))
    }
  })
})
