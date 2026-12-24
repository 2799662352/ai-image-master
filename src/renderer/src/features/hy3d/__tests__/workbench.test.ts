// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkInput, estimateCredits, gatewayInput } from '../../../../../shared/hy3d'
import { fileList, verifyGlb } from '../../../../../main/services/hy3d/contract'
import { processModel } from '../process'
import {
  buildHy3dInput,
  presetProps,
  resolveViews,
  serializeViews,
  swapViews,
  VIEWS,
  type Options,
} from '../hy3dOptions'

const opts: Options = { model: 'hy-3d-3.6', ...presetProps('standard') }
describe('3D studio', () => {
  it('preserves all eight view assignments with front as the primary input', () => {
    const original = Object.fromEntries(VIEWS.map(([key]) => [key, { url: 'asset://' + key }]))
    const result = resolveViews(serializeViews(swapViews(original, 'front', 'bottom')))
    const body = checkInput(buildHy3dInput({ ...opts, style: 'cartoon' }, 'ignore', result))
    expect(body.imageUrl).toBe('asset://bottom')
    expect(body.prompt).toBeUndefined()
    expect(body.style).toBeUndefined()
    expect(body.multiViewImages).toHaveLength(7)
    expect(gatewayInput(body).multi_view_images?.at(-1)).toEqual({
      view_type: 'bottom',
      view_image_url: 'asset://front',
    })
    delete result.front
    expect(() => buildHy3dInput(opts, '', result)).toThrow(/正面/)
  })
  it('estimates all 3.6 presets, including text surcharge, and applies the older model gates', () => {
    for (const [i, preset] of (['white', 'standard', 'high'] as const).entries()) {
      const p = { ...opts, ...presetProps(preset) }
      expect(estimateCredits(checkInput(buildHy3dInput(p, '', { front: { url: 'asset://a' } })))).toBe(
        [25, 45, 60][i],
      )
      expect(estimateCredits(checkInput(buildHy3dInput(p, '台灯', {})))).toBe([30, 50, 65][i])
    }
    expect(() => checkInput({ model: 'hy-3d-3.1', prompt: 'test', texRes: '4k' })).toThrow()
    expect(() => checkInput({ prompt: 'test', generateType: 'Geometry', enablePbr: true })).toThrow()
    expect(() => checkInput({ prompt: 'test', count: 3 })).toThrow()
    expect(
      estimateCredits(checkInput({ model: 'hy-3d-3.0', prompt: '灯', generateType: 'LowPoly', count: 4 })),
    ).toBe(100)
    expect(() => checkInput({ model: 'hy-3d-3.0', prompt: '灯', generateType: 'Sketch' })).toThrow()
  })
  it('prefers the transferred GLB and ignores malformed, preview and archive candidates', () => {
    const files = fileList({
      data: [
        { url: 'https://host/a.zip', type: 'glb' },
        { url: 'https://host/ori.glb' },
        { url: 'https://host/persisted.GLB?download=1', persisted: true },
        { url: 'https://host/a.jpg', type: 'preview' },
        { url: 'https://%/' },
        { url: 'file:///x.glb' },
      ],
      model_url: 'https://host/a.zip',
    })
    expect(files).toHaveLength(4)
    expect(files[0]).toMatchObject({ glb: true, persisted: true })
    expect(files.filter((f) => f.glb)).toHaveLength(2)
    expect(() => verifyGlb(new Uint8Array(20))).toThrow()
  })
  it('validates an actual GLB before and after local simplification', async () => {
    const source = new Uint8Array(await readFile(resolve('src/renderer/src/features/hy3d/mint-camera.glb')))
    expect(verifyGlb(source).meshes).toBe(50)
    const model = await processModel(source, 0.5)
    expect(model.report.errors).toBe(0)
    expect(model.stats.materials).toBe(8)
    expect(model.output!.byteLength).toBeLessThan(source.length)
    expect((await processModel(new Uint8Array(model.output!))).report.errors).toBe(0)
    expect(verifyGlb(source).meshes).toBe(50)
    await expect(processModel(source, 0)).rejects.toThrow(/保留比例/)
  })
})
