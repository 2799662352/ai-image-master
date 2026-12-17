import { describe, expect, it } from 'vitest'
import { togglePersistentEffort } from '../persistentEffort'

const astra = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

describe('togglePersistentEffort', () => {
  it('turns persistent on and remembers the previous effort', () => {
    expect(togglePersistentEffort({
      supported: astra,
      current: 'high',
      restore: undefined,
      fallback: 'low',
    })).toEqual({ ok: true, effort: 'persistent', restore: 'high' })
  })

  it('turns persistent off by restoring the remembered effort', () => {
    expect(togglePersistentEffort({
      supported: astra,
      current: 'persistent',
      restore: 'high',
      fallback: 'low',
    })).toEqual({ ok: true, effort: 'high', restore: undefined })
  })

  it('falls back when the remembered effort is no longer advertised', () => {
    expect(togglePersistentEffort({
      supported: ['low', 'persistent'],
      current: 'persistent',
      restore: 'high',
      fallback: 'low',
    })).toEqual({ ok: true, effort: 'low', restore: undefined })
  })

  it('refuses when the catalog does not advertise persistent', () => {
    const result = togglePersistentEffort({
      supported: ['low', 'medium', 'high', 'xhigh', 'max'],
      current: 'high',
      restore: undefined,
      fallback: 'high',
    })
    expect(result.ok).toBe(false)
  })
})
