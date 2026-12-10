import { describe, expect, it } from 'vitest'
import {
  NB3_MASK_MAX_PIXELS,
  NB3_MODEL_ID,
  computeNb3MaskSafeDimensions,
  deriveNb3WorkflowMode,
  getNb3AxisConstraints,
  getNb3ModeHints,
  isNb3UpscaleActive,
  reconcileNb3UiSelection,
} from '../nb3ModeRules'
import { buildDownloadFilename, isSvgImageUrl } from '../../../components/shared/result-cards/download'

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
    expect(maskHints.some((h) => h.level === 'warning' && /待编辑底图/.test(h.text))).toBe(true)

    // Google 官方 1K → 8K 会返回 400 预警
    const upscale1kTo8k = getNb3ModeHints({
      modelKey: NB3_MODEL_ID,
      modelParams: { nb3_task: 'UPSCALE' },
      resolution: '8K',
      transparentBackground: false,
      hasMaskImage: false,
      refCount: 1,
      baseImageSize: { w: 1024, h: 1024 },
    })
    expect(upscale1kTo8k.some((h) => h.level === 'warning' && /1K 原图直接放大到 8K/.test(h.text))).toBe(true)
  })

  it('clamps 8K to 2K when enabling multi-layer to prevent 200MB HTTP 413', () => {
    const res = reconcileNb3UiSelection(
      {
        modelKey: NB3_MODEL_ID,
        modelParams: { nb3_multi_layer: true },
        resolution: '8K',
        transparentBackground: false,
        hasMaskImage: false,
      },
      'nb3_multi_layer',
    )
    expect(res.patch.resolution).toBe('2K')
    expect(res.notices.some((n) => /200 MB/.test(n))).toBe(true)
  })

  it('derives all 6 Google workflow modes and axis constraints accurately', () => {
    expect(deriveNb3WorkflowMode({ modelParams: {}, transparentBackground: false, hasMaskImage: false })).toBe('standard')
    expect(deriveNb3WorkflowMode({ modelParams: {}, transparentBackground: true, hasMaskImage: false })).toBe('transparent')
    expect(deriveNb3WorkflowMode({ modelParams: { nb3_task: 'UPSCALE' }, transparentBackground: false, hasMaskImage: false })).toBe('upscale')
    expect(deriveNb3WorkflowMode({ modelParams: { nb3_multi_layer: true }, transparentBackground: false, hasMaskImage: false })).toBe('multi_layer')
    expect(deriveNb3WorkflowMode({ modelParams: { nb3_task: 'SVG_LAYERING' }, transparentBackground: false, hasMaskImage: false })).toBe('svg_layering')
    expect(deriveNb3WorkflowMode({ modelParams: {}, transparentBackground: false, hasMaskImage: true })).toBe('mask')

    const upscaleAxis = getNb3AxisConstraints('upscale')
    expect(upscaleAxis.allowedResolutions).toEqual(['2K', '4K', '8K'])
    expect(upscaleAxis.ratioDisabledHint).toMatch(/原图比例/)
    expect(upscaleAxis.promptOptional).toBe(true)

    const svgAxis = getNb3AxisConstraints('svg_layering')
    expect(svgAxis.allowedResolutions).toEqual(['1K', '2K'])
    expect(svgAxis.recommendedThinking).toBe('high')

    const maskAxis = getNb3AxisConstraints('mask')
    expect(maskAxis.ratioDisabledHint).toBeTruthy()
    expect(maskAxis.resolutionDisabledHint).toMatch(/4\.19 MP/)
  })

  it('computes Google NB3 mask safe dimensions strictly within 231,361..4,194,304 px', () => {
    // 2048x2048 = 4,194,304 exact pass
    expect(computeNb3MaskSafeDimensions(2048, 2048)).toMatchObject({
      width: 2048,
      height: 2048,
      needsDownscale: false,
      belowMinPixels: false,
    })
    // 2560x1600 = 4,096,000 <= 4,194,304 pass
    expect(computeNb3MaskSafeDimensions(2560, 1600)).toMatchObject({
      width: 2560,
      height: 1600,
      needsDownscale: false,
      belowMinPixels: false,
    })
    // 2049x2049 exceeds 4.19 MP -> must downscale to <= 4,194,304
    const over = computeNb3MaskSafeDimensions(2049, 2049)
    expect(over.needsDownscale).toBe(true)
    expect(over.width * over.height).toBeLessThanOrEqual(NB3_MASK_MAX_PIXELS)

    // 4000x3000 camera original -> aspect preserved (~4:3) and <= 4.19 MP
    const camera = computeNb3MaskSafeDimensions(4000, 3000)
    expect(camera.needsDownscale).toBe(true)
    expect(camera.width * camera.height).toBeLessThanOrEqual(NB3_MASK_MAX_PIXELS)
    expect(Math.abs(camera.width / camera.height - 4 / 3)).toBeLessThan(0.01)

    // 400x400 = 160,000 < 231,361 -> flagged belowMinPixels
    expect(computeNb3MaskSafeDimensions(400, 400).belowMinPixels).toBe(true)
  })

  it('detects SVG URLs and assigns .svg extension on download', () => {
    expect(isSvgImageUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(true)
    expect(isSvgImageUrl('https://assets.example.com/layer.svg?token=1')).toBe(true)
    expect(isSvgImageUrl('data:image/png;base64,iVBOR')).toBe(false)
    expect(buildDownloadFilename('generate', 0, 'poster', 'data:image/svg+xml;base64,PHN2Zz4=')).toMatch(/\.svg$/)
    expect(buildDownloadFilename('generate', 0, 'poster', 'data:image/png;base64,iVBOR')).toMatch(/\.png$/)
  })
})
