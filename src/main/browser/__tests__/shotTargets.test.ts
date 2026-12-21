// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectProposal, proposalMap } from '../shotTargets'

beforeEach(() => {
  const rect = new DOMRect(0, 0, 120, 60)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect)
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList)
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true, value: () => document.querySelector('h2'),
  })
})
afterEach(() => {
  document.body.replaceChildren()
  Reflect.deleteProperty(document, 'elementFromPoint')
  vi.restoreAllMocks()
})

describe('local document field map', () => {
  it('supplies only normalized bounds and stable identifiers, never raw page contents', () => {
    document.body.innerHTML = '<article data-shot-id="03" data-shot-version="v2"><h2>Private text</h2></article>'
    const result = inspectProposal()
    expect(result.areas.find(a => a.field === 'title')?.ref).toEqual({ shot: '03', field: 'title', version: 'v2' })
    expect(JSON.stringify(result)).not.toContain('Private text')
  })
  it('rejects duplicate shot or field identities and ignores anonymous form fields', () => {
    for (const html of [
      '<div data-shot-id="03"><h2>A</h2></div><div data-shot-id="03"><h2>A</h2></div>',
      '<div data-shot-id="03"><h2>A</h2><h2>A</h2></div>',
    ]) {
      document.body.innerHTML = html
      const result = inspectProposal()
      expect(result.areas.find(a => a.field === 'title')).toMatchObject({ ambiguous: true })
      expect(result.refs.find(r => r.field === 'title')).toBeUndefined()
    }
    document.body.innerHTML = '<h2 style="opacity:0">Invisible</h2>'
    expect(inspectProposal().areas).toEqual([])
    document.body.innerHTML = '<form><h2>Private</h2></form><canvas data-shot-field="image"></canvas>'
    expect(inspectProposal().areas).toEqual([])
  })
  it('skips external pages entirely', async () => {
    const executeJavaScriptInIsolatedWorld = vi.fn()
    const wc = { isDestroyed: () => false, getURL: () => 'https://example.org/', executeJavaScriptInIsolatedWorld }
    expect(await proposalMap(wc as never)).toBeUndefined()
    expect(executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  })
})
