// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkInput, checkPlatformInput, buildPlatformInput, estimateCredits, gatewayInput } from '../../../../../shared/hy3d'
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
import { hy3dStorageLabel } from '../hy3dPreviewModel'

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
      const image = buildHy3dInput(p, '', { front: { url: 'asset://a' } })
      const text = buildHy3dInput(p, '台灯', {})
      expect(estimateCredits(checkPlatformInput(checkPlatformInput(image)))).toBe([25, 45, 60][i])
      expect(estimateCredits(checkInput(checkInput(text)))).toBe([30, 50, 65][i])
    }
    expect(() => checkInput({ model: 'hy-3d-3.1', prompt: 'test', texRes: '4k' })).toThrow()
    expect(() => checkInput({ prompt: 'test', generateType: 'Geometry', enablePbr: true })).toThrow()
    expect(() => checkInput({ prompt: 'test', count: 3 })).toThrow()
    expect(
      estimateCredits(checkInput({ model: 'hy-3d-3.0', prompt: '灯', generateType: 'LowPoly', count: 4 })),
    ).toBe(100)
    expect(() => checkInput({ model: 'hy-3d-3.0', prompt: '灯', generateType: 'Sketch' })).toThrow()
  })
  it('enforces the platform gateway gates: explicit false on 3.6 Geometry, polygonType and Express shape', () => {
    // 3.6 白模：enablePbr / texRes 字段出现即拒（含显式 false），与网关插件一致。
    expect(() =>
      checkPlatformInput({ model: 'hy-3d-3.6', prompt: 'x', generateType: 'Geometry', enablePbr: false }),
    ).toThrow(/显式 false/)
    expect(() =>
      checkPlatformInput({ model: 'hy-3d-3.6', prompt: 'x', generateType: 'Geometry', texRes: '4k' }),
    ).toThrow(/纹理分辨率/)
    // 3.0 LowPoly 可选 polygonType；LowPoly 不传面数；Sketch 需图。
    const low = checkPlatformInput({
      model: 'hy-3d-3.0', prompt: '灯', generateType: 'LowPoly', polygonType: 'quadrilateral',
    })
    expect(buildPlatformInput(low).polygonType).toBe('quadrilateral')
    expect(() =>
      checkPlatformInput({ model: 'hy-3d-3.0', prompt: '灯', generateType: 'LowPoly', faceCount: 5000 }),
    ).toThrow(/面数/)
    expect(() => checkPlatformInput({ model: 'hy-3d-3.1', prompt: 'x', generateType: 'LowPoly' })).toThrow()
    expect(() => checkPlatformInput({ model: 'hy-3d-3.0', prompt: 'x', polygonType: 'triangle' })).toThrow()
    // Express 输出不带 generateType，白模走 enableGeometry。
    const express = buildHy3dInput(
      { ...opts, model: 'hy-3d-express', generateType: 'Geometry' }, '白模城堡', {},
    )
    expect(express).not.toHaveProperty('generateType')
    expect(express.enableGeometry).toBe(true)
    const expressBody = buildPlatformInput(checkPlatformInput(checkPlatformInput({ ...express, count: 1 })))
    expect(expressBody).not.toHaveProperty('generateType')
    expect(expressBody.enableGeometry).toBe(true)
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
  it('reports storage from real deliverables and never marks empty failed jobs downloadable', () => {
    const empty = { local: false, localFbx: false, files: [] }
    expect(hy3dStorageLabel({ ...empty, status: 'failed', transfer: 'local' })).toBe('无产物')
    expect(hy3dStorageLabel({ ...empty, status: 'completed', transfer: 'local' })).toBe('无产物')
    expect(hy3dStorageLabel({ ...empty, status: 'processing', transfer: 'pending' })).toBe('生成中')
    expect(hy3dStorageLabel({ ...empty, status: 'uncertain', transfer: 'local' })).toBe('待核对')
    expect(
      hy3dStorageLabel({
        ...empty,
        status: 'completed',
        transfer: 'local',
        files: [{ key: 'model.glb', type: 'glb', persisted: false, glb: true }],
      }),
    ).toBe('可下载')
    expect(hy3dStorageLabel({ ...empty, local: true, status: 'completed', transfer: 'local' })).toBe(
      '已在本机',
    )
  })
  it('repairs damaged normals on the working copy without mutating the original', async () => {
    const { Document, WebIO } = await import('@gltf-transform/core')
    const doc = new Document()
    const io = new WebIO()
    const b = doc.createBuffer()
    const vec3 = (values: number[]) =>
      doc.createAccessor().setType('VEC3').setBuffer(b).setArray(new Float32Array(values))
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', vec3([0, 0, 0, 1, 0, 0, 0, 1, 0]))
      .setAttribute('NORMAL', vec3([0, 0, 0, 0, 0, 1, 0, 0, 1]))
    doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)))
    const source = new Uint8Array(await io.writeBinary(doc))
    const original = source.slice()
    expect((await processModel(source)).report.errors).toBe(1)
    const copy = await processModel(source, 1)
    expect(copy.repaired).toBe(1)
    expect((await processModel(new Uint8Array(copy.output!))).report.errors).toBe(0)
    const repaired = await io.readBinary(copy.output!)
    const normals = repaired.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL')!
    expect(normals.getElement(0, [])).toEqual([0, 0, 1])
    expect(source).toEqual(original)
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
    const high = await processModel(source, 1, true)
    expect(high.after?.totalTriangleCount).toBe(model.report.info!.totalTriangleCount! * 4)
    expect((await processModel(new Uint8Array(high.output!))).report.errors).toBe(0)
  })
})
