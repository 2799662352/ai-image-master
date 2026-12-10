import { describe, expect, it } from 'vitest'
import {
  NB3_MODEL_ID,
  getNb3ModeHints,
  isNb3UpscaleActive,
  reconcileNb3UiSelection,
} from '../nb3ModeRules'

describe('nb3ModeRules', () => {
  it('ignores non-NB3 models', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: 'gemini-nano-banana-2.1',
        modelParams: { nb3_task: 'UPSCALE' },
        resolution: '1K',
        transparentBackground: true,
        hasMaskImage: true,
      },
      'nb3_task',
    )
    expect(res.patch).toEqual({})
    expect(res.notices).toEqual([])
    expect(isNb3UpscaleActive('gemini-nano-banana-2.1', { nb3_task: 'UPSCALE' })).toBe(false)
  })

  it('UPSCALE auto-promotes 1K to 2K and clears conflicting transparent/multi-layer/mask', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: NB3_MODEL_ID,
        modelParams: { nb3_task: 'UPSCALE', nb3_multi_layer: true },
        resolution: '1K',
        transparentBackground: true,
        hasMaskImage: true,
      },
      'nb3_task',
    )
    expect(res.patch).toEqual({
      resolution: '2K',
      transparentBackground: false,
      clearNb3MultiLayer: true,
      clearMaskImage: true,
    })
    expect(res.notices.length).toBe(4)
    expect(isNb3UpscaleActive(NB3_MODEL_ID, { nb3_task: 'UPSCALE' })).toBe(true)
  })

  it('SVG_LAYERING clamps 4K/8K to 2K and clears conflicting flags', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: NB3_MODEL_ID,
        modelParams: { nb3_task: 'SVG_LAYERING', nb3_multi_layer: true },
        resolution: '8K',
        transparentBackground: true,
        hasMaskImage: false,
      },
      'nb3_task',
    )
    expect(res.patch).toEqual({
      resolution: '2K',
      transparentBackground: false,
      clearNb3MultiLayer: true,
    })
  })

  it('enabling transparentBackground exits active nb3_task and clears mask', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: NB3_MODEL_ID,
        modelParams: { nb3_task: 'UPSCALE' },
        resolution: '2K',
        transparentBackground: true,
        hasMaskImage: true,
      },
      'transparentBackground',
    )
    expect(res.patch).toEqual({
      clearNb3Task: true,
      clearMaskImage: true,
    })
  })

  it('attaching maskImage exits active nb3_task, transparentBackground and nb3_multi_layer', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: NB3_MODEL_ID,
        modelParams: { nb3_task: 'SVG_LAYERING', nb3_multi_layer: true },
        resolution: '2K',
        transparentBackground: true,
        hasMaskImage: true,
      },
      'maskImage',
    )
    expect(res.patch).toEqual({
      clearNb3Task: true,
      transparentBackground: false,
      clearNb3MultiLayer: true,
    })
  })

  it('getNb3ModeHints warns when UPSCALE or mask has no reference image', () => {
    const upscaleHints = getNb3ModeHints({
      modelKey: NB3_MODEL_ID,
      modelParams: { nb3_task: 'UPSCALE' },
      resolution: '2K',
      transparentBackground: false,
      hasMaskImage: false,
      refCount: 0,
    })
    expect(upscaleHints.some((h) => h.level === 'warning' && /1 张参考原图/.test(h.text))).toBe(true)

    const maskHints = getNb3ModeHints({
      modelKey: NB3_MODEL_ID,
      modelParams: {},
      resolution: '1K',
      transparentBackground: false,
      hasMaskImage: true,
      refCount: 0,
    })
    expect(maskHints.some((h) => h.level === 'warning' && /待编辑原图/.test(h.text))).toBe(true)
  })
})
