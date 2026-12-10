import { describe, expect, it } from 'vitest'
import { nb3UnsupportedReason } from '../imageModelParams'

describe('nb3UnsupportedReason', () => {
  it('allows ordinary generation on any model without NB3 params or 8K', () => {
    expect(nb3UnsupportedReason('custom-model-og-v2.6-s', undefined, '2K')).toBeNull()
    expect(nb3UnsupportedReason('gpt-image-2-vip', { seed: 7 }, '4K')).toBeNull()
    expect(nb3UnsupportedReason('gemini-nano-banana-3', undefined, '8K')).toBeNull()
  })

  it('rejects NB3-only modelParams on non-NB3 models so Codex does not silently get a downgraded PNG', () => {
    expect(nb3UnsupportedReason('gpt-image-2-vip', { nb3_task: 'UPSCALE' }, '4K')).toMatch(/gemini-nano-banana-3/)
    expect(nb3UnsupportedReason('custom-model-og-v2.6-s', { nb3_multi_layer: true }, '2K')).toMatch(/gemini-nano-banana-3/)
    expect(nb3UnsupportedReason('wan2.7-image-pro', { nb3_thinking_level: 'high' }, '2K')).toMatch(/gemini-nano-banana-3/)
  })

  it('rejects 8K resolution on non-NB3 models', () => {
    expect(nb3UnsupportedReason('custom-model-og-v2.6-s', undefined, '8K')).toMatch(/8K.*gemini-nano-banana-3/)
    expect(nb3UnsupportedReason('doubao-seedream-5-0-pro-260628', {}, '8k')).toMatch(/gemini-nano-banana-3/)
  })

  it('enforces Google official NB3 hard mode boundaries', () => {
    // Mutually exclusive nb3_task + nb3_multi_layer
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'UPSCALE', nb3_multi_layer: true }, '2K'),
    ).toMatch(/互斥/)
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'SVG_LAYERING', nb3_multi_layer: true }, '2K'),
    ).toMatch(/互斥/)

    // Multi-layer + 8K hits 200 MB HTTP 413
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_multi_layer: true, nb3_thinking_level: 'high' }, '8K'),
    ).toMatch(/413/)

    // UPSCALE requires 2K / 4K / 8K
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'UPSCALE' }, '1K'),
    ).toMatch(/2K \/ 4K \/ 8K/)

    // SVG_LAYERING only supports 1K / 2K
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'SVG_LAYERING' }, '4K'),
    ).toMatch(/1K.*2K/)
    expect(
      nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'SVG_LAYERING' }, '8K'),
    ).toMatch(/400/)
  })

  it('accepts valid NB3 mode + resolution combinations', () => {
    expect(nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'UPSCALE' }, '2K')).toBeNull()
    expect(nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'UPSCALE' }, '4K')).toBeNull()
    expect(nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'UPSCALE' }, '8K')).toBeNull()
    expect(nb3UnsupportedReason('gemini-nano-banana-3', { nb3_multi_layer: true, nb3_thinking_level: 'high' }, '2K')).toBeNull()
    expect(nb3UnsupportedReason('gemini-nano-banana-3', { nb3_task: 'SVG_LAYERING', nb3_thinking_level: 'high' }, '2K')).toBeNull()
  })
})
