import { describe, expect, it } from 'vitest'
import { hitTarget, resolveRef, targetName, targetSelection } from '../targets'
import { cropPixels } from '../selectionImage'
import type { HitArea, ShotRef } from '../../../../../shared/agentBrowser'

const ref: ShotRef = { shot: '03', version: 'v1', field: 'title' }
const title: HitArea = { x: 0.125, y: 0.25, width: 0.5, height: 0.125, field: 'title', ref }
const shot: HitArea = { x: 0, y: 0, width: 1, height: 0.75, field: 'shot' }

describe('proposal annotations', () => {
  it('picks the most specific visible target without using text as identity', () => {
    expect(hitTarget([shot, title], { x: 0.5, y: 0.3 })).toBe(title)
    expect(hitTarget([title, shot], { x: 0.5, y: 0.3 })).toBe(title)
    expect(hitTarget([title, shot], { x: 0.7, y: 0.3 })).toBe(shot)
    expect(hitTarget([title, shot], { x: 0.7, y: 0.9 })).toBeUndefined()
    expect(targetName(title)).toBe('镜头 03 · 标题 · v1')
  })
  it.each([1, 1.25, 1.5])('maps normalized bounds to actual PNG pixels at %sx', scale => {
    const selection = targetSelection(title)
    expect(cropPixels(selection, 800 * scale, 640 * scale)).toEqual({
      x: 100 * scale, y: 160 * scale, w: 400 * scale, h: 80 * scale,
    })
  })
  it('resolves by unique shot and field, preserving the version distinction', () => {
    const other = { ...ref, shot: '04' }
    expect(resolveRef(ref, [ref, other])).toBe('matched')
    expect(resolveRef(ref, [other, ref])).toBe('matched')
    expect(resolveRef(ref, [other])).toBe('missing')
    expect(resolveRef(ref, [ref, ref])).toBe('missing')
    expect(resolveRef(ref, [{ ...ref, field: 'image' }])).toBe('missing')
    expect(resolveRef(ref, [{ ...ref, version: 'v2' }])).toBe('changed')
    expect(resolveRef(ref)).toBe('unknown')
  })
})
