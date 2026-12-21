import { afterEach, describe, expect, it, vi } from 'vitest'
import { annotateSelection, bindEditor, listSelection, stopAnnotation } from '../annotationAssist'
import { targetSelection } from '../targets'
import type { HitArea } from '../../../../../shared/agentBrowser'

const region = { x: .1, y: .1, width: .2, height: .3 }
const areas: HitArea[] = Array.from({ length: 101 }, (_, i) => ({
  ...region, field: 'element', element: { tag: 'p', name: 'Item ' + i, position: region, html: 'PRIVATE', path: 'PRIVATE' },
}))
function setup() {
  const revoke = vi.fn()
  const append = vi.fn()
  const visible = vi.fn(() => true)
  const boxes = [{ ...targetSelection(areas[2]), comment: 'PRIVATE' }]
  bindEditor({ owner: 'A', tabId: 'tab', id: 's', areas, boxes, visible, revoke, append })
  return { revoke, visible, append }
}
const mark = (marks: unknown[]) => annotateSelection('A', 'tab', { selectionId: 's', marks })
afterEach(() => stopAnnotation())

describe('shared frozen annotations', () => {
  it('keeps labels and selected flags bounded, without HTML, paths or user comments', () => {
    const { append } = setup()
    const result = listSelection('A', 'tab')!
    expect(result.objects).toHaveLength(100)
    expect(result.remaining).toBe(8)
    expect(result.truncated).toBe(true)
    expect(result.objects[2]).toMatchObject({ ref: 'a3', selected: true, label: 'Item 2' })
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    expect(mark([{ target: 'a1' }, { target: 'a10' }, { target: 'a100', comment: '  test  ' }, { region }]))
      .toEqual({ added: 4, state: 'inEditor', sent: false })
    const items = append.mock.calls[0][0]
    expect(items[0].target).toBe(areas[0])
    expect(items[1].target).toBe(areas[9])
    expect(items[2].target).toBe(areas[99])
    expect(items[2].comment).toBe('test')
    expect(items[3]).toMatchObject({ a: { x: .1, y: .1 }, comment: '' })
  })

  it('rejects invalid batches atomically and drops cross-chat, hidden and revoked requests', () => {
    const { append, visible, revoke } = setup()
    for (const invalid of [{ target: 'a101' }, { target: 'a1' }, { target: 'e1' }, { region, target: 'a2' },
      { region: { ...region, x: NaN } }, { region: { ...region, height: 1 } }, { region, comment: 'x'.repeat(501) }, {}])
      expect(() => mark([{ target: 'a1' }, invalid])).toThrow()
    expect(() => mark(Array(10).fill({ region }))).toThrow()
    expect(() => mark([])).toThrow()
    expect(listSelection('B', 'tab')).toBeUndefined()
    expect(listSelection('A', 'other')).toBeUndefined()
    expect(() => annotateSelection('A', 'tab', { selectionId: 'old', marks: [{ region }] })).toThrow()
    stopAnnotation('B')
    expect(revoke).not.toHaveBeenCalled()
    visible.mockReturnValue(false)
    expect(() => mark([{ region }])).toThrow()
    visible.mockReturnValue(true)
    stopAnnotation('A')
    expect(revoke).toHaveBeenCalledOnce()
    expect(() => mark([{ region }])).toThrow()
    expect(append).not.toHaveBeenCalled()
  })
})
