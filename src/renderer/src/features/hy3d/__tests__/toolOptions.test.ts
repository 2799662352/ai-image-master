import { describe, expect, it } from 'vitest'
import { buildToolRequest, validateTool, checkSource } from '../../../../../shared/hy3dMotion'
import { fileList } from '../../../../../main/services/hy3d/contract'
const glb = { type: 'glb', url: 'https://example.com/m.glb' }
const make = (model: string, options: Record<string, unknown> = {}) =>
  buildToolRequest(validateTool({ model, sourceUrl: glb.url, ...options }), glb)
describe('TokenHub post-processing contracts', () => {
  it('keeps the motion endpoint independent from rigging', () => {
    const v = validateTool({
      model: 'hy-3d-motion',
      prompt: '向前走',
      duration: 8,
      autoDuration: true,
      enableMesh: false,
      rewrite: true,
    })
    const payload = buildToolRequest(v)
    expect(payload).toMatchObject({ enable_mesh: false, enable_rewrite: true, enable_duration_est: true })
    expect(payload.duration).toBeUndefined()
    expect(payload.file_3d).toBeUndefined()
    expect(() => validateTool({ ...v, duration: 13 })).toThrow()
    expect(() => validateTool({ ...v, prompt: '码'.repeat(129) })).toThrow()
    expect(() => validateTool({ ...v, sourceUrl: glb.url })).toThrow()
    expect(() => make('hy-3d-rigging', { motionType: 49, humanoid: true })).toThrow()
    expect(make('hy-3d-rigging', { humanoid: false })).toMatchObject({ file_3d: glb })
    for (const type of ['glb', 'fbx']) {
      expect(() => checkSource('hy-3d-rigging', type, 60_000_000)).not.toThrow()
      expect(() => checkSource('hy-3d-rigging', type, 60 * 1048576)).not.toThrow()
      expect(() => checkSource('hy-3d-rigging', type, 60 * 1048576 + 1)).toThrow(/腾讯.*60 MB/)
    }
    expect(() => checkSource('hy-3d-component', 'fbx', 67_208_788)).not.toThrow()
    expect(() => checkSource('hy-3d-polygen-mesh', 'glb', 67_208_788)).not.toThrow()
    expect(() => checkSource('hy-3d-format', 'glb', 67_208_788)).toThrow(/腾讯.*60 MB/)
  })
  it('uses distinct schemas for polygen, UV and conversion', () => {
    expect(make('hy-3d-polygen-mesh-3.0', { faces: 2000, polygonType: 'quadrilateral' })).toMatchObject({
      glb_url: glb.url,
      num_of_faces: 2000,
      polygon_type: 'quadrilateral',
    })
    expect(make('hy-3d-retopology', { faceLevel: 'low' })).toMatchObject({
      face_level: 'low',
      file_3d: { url: glb.url },
    })
    for (const model of ['hy-3d-uv-3.0', 'hy-3d-uv-4.0'])
      expect(make(model, { smoothing: true })).toMatchObject({
        file: { type: 'GLB', url: glb.url },
        enable_auto_smoothing: true,
      })
    expect(make('hy-3d-format', { format: 'FBX' })).toEqual({
      model: 'hy-3d-format',
      file: { url: glb.url },
      format: 'FBX',
    })
    expect(() => checkSource('hy-3d-texture-3.6', 'fbx')).toThrow()
    expect(() => make('hy-3d-format', { format: 'fbx' })).toThrow()
  })
  it('keeps texture input modes mutually exclusive', () => {
    const reference = 'https://example.com/i.jpg',
      views = [{ viewType: 'back', url: reference }]
    const multi = make('hy-3d-texture-3.6', {
      reference,
      views,
      resolution: '8k',
      rma: true,
      ao: 0.7,
      bakeLighting: true,
    })
    expect(multi).toMatchObject({
      multi_view_images: [
        { view_type: 'front', view_image_url: reference },
        { view_type: 'back', view_image_url: reference },
      ],
      occlusion_strength: 0.7,
      add_rma: true,
      bake_lighting: true,
      texture_resolution: '8k',
    })
    expect(multi).not.toHaveProperty('image')
    expect(make('hy-3d-texture-3.6-flash', { reference })).not.toHaveProperty('multi_view_images')
    expect(() => make('hy-3d-texture-3.6-flash', { reference, resolution: '8k' })).toThrow()
    expect(() => make('hy-3d-texture-3.6', { reference, ao: 0.3 })).toThrow()
    expect(() => make('hy-3d-texture-3.6', { reference, views: [...views, ...views] })).toThrow()
    expect(make('hy-3d-texture', { reference, keepUV: true })).toMatchObject({
      enable_keep_uv: true,
      texture_size: 4096,
    })
  })
  it('reads both UV object and Polygen list file maps', () => {
    const map = {
      glb_url: glb.url,
      fbx_url: 'https://a.test/b.fbx',
      uv_image_url: 'https://a.test/uv.png',
      quads_info: '{}',
    }
    for (const data of [map, [map]]) {
      const files = fileList({ data })
      expect(files).toHaveLength(3)
      expect(files[0].glb).toBe(true)
      expect(files[1].type).toBe('fbx')
    }
  })
})

describe('Tencent Hy3D catalog, December 2026', () => {
  it('serializes one documented request for each of the 22 identifiers', async () => {
    const { tools3d } = await import('../../../../../shared/hy3dMotion')
    const cases: Record<string, Record<string, unknown>> = {
      'hy-3d-3.6': { prompt: '白瓷茶杯' },
      'hy-3d-3.6-flash': { prompt: '陶瓷猫' },
      'hy-3d-3.1': { prompt: '台灯' },
      'hy-3d-3.0': { prompt: '茶杯' },
      'hy-3d-express': { prompt: '白瓷茶杯' },
      'hy-3d-component': { sourceUrl: 'https://cdn.invalid/a.fbx' },
      'hy-3d-format': { sourceUrl: glb.url, format: 'OBJ' },
      'hy-3d-retopology': { sourceUrl: glb.url },
      'hy-3d-rigging': { sourceUrl: glb.url },
      'hy-3d-motion': { prompt: '朝前走' },
      ...Object.fromEntries(
        ['hy-3d-texture', 'hy-3d-texture-3.6', 'hy-3d-texture-3.6-flash'].map((k) => [
          k,
          { sourceUrl: glb.url, reference: 'https://cdn.invalid/texture.png' },
        ]),
      ),
      ...Object.fromEntries(
        [
          'hy-3d-uv',
          'hy-3d-uv-3.0',
          'hy-3d-uv-4.0',
          'hy-3d-polygen-mesh',
          'hy-3d-polygen-mesh-3.0',
          'hy-3d-polygen-flash-mesh-3.0',
        ].map((k) => [k, { sourceUrl: glb.url }]),
      ),
      ...Object.fromEntries(
        ['hy-3d-polygen-image', 'hy-3d-polygen-image-3.0', 'hy-3d-polygen-flash-image-3.0'].map((k) => [
          k,
          { reference: 'https://cdn.invalid/a.png' },
        ]),
      ),
    }
    expect([...tools3d].sort()).toEqual(Object.keys(cases).sort())
    expect(tools3d).toHaveLength(22)
    for (const [model, params] of Object.entries(cases)) {
      const v = validateTool({ ...params, model })
      const out = buildToolRequest(
        v,
        v.sourceUrl ? { type: v.sourceUrl.split('.').at(-1)!, url: v.sourceUrl } : undefined,
      )
      expect(out.model).toBe(model)
      expect(JSON.stringify(out)).not.toContain('sourceUrl')
    }
  })
  it('handles references for 141364, 142355 and 138193 independently', () => {
    const reference = 'https://cdn.invalid/front.jpg'
    const views = [{ viewType: 'back', url: 'https://cdn.invalid/back.jpg' }]
    const standard = buildToolRequest(
      validateTool({ model: 'hy-3d-3.6', reference, views, resolution: '8k' }),
    )
    const flash = buildToolRequest(
      validateTool({
        model: 'hy-3d-3.6-flash',
        reference,
        views,
        generateType: 'Geometry',
        renderPreview: true,
      }),
    )
    expect(standard.image_url).toBe(reference)
    expect(standard.multi_view_images).toHaveLength(1)
    expect(flash).not.toHaveProperty('image_url')
    expect(flash).not.toHaveProperty('tex_res')
    expect(flash.render_preview).toBe(true)
    expect(flash.multi_view_images).toEqual([
      { view_type: 'front', view_image_url: reference },
      { view_type: 'back', view_image_url: views[0].url },
    ])
    const image = buildToolRequest(validateTool({ model: 'hy-3d-polygen-image', reference }))
    expect(image).toEqual({
      model: 'hy-3d-polygen-image',
      image_url: reference,
      num_of_faces: 10000,
      polygon_type: 'triangle',
    })
    expect(() => validateTool({ model: 'hy-3d-polygen-image', reference, faces: 20001 })).toThrow()
    expect(() => validateTool({ model: 'hy-3d-polygen-image-3.0', reference, faces: 60001 })).toThrow()
    expect(() => make('hy-3d-polygen-mesh', { faces: 20001 })).toThrow()
    expect(() => make('hy-3d-component')).toThrow(/FBX/)
    expect(() => validateTool({ model: 'hy-3d-express', reference, views })).toThrow()
    expect(() => validateTool({ model: 'hy-3d-3.6-flash', reference, resolution: '8k' })).toThrow()
    expect(
      buildToolRequest(validateTool({ model: 'hy-3d-express', prompt: '一只猫', generateType: 'Geometry' })),
    ).toMatchObject({ enable_geometry: true, enable_pbr: false })
  })
})

describe('platform credits tool contracts', () => {
  const sourceId = '11111111-2222-4333-8444-555555555555'
  const source = { url: 'https://bucket.cos.ap-guangzhou.myqcloud.com/hy3d-uploads/u/m.glb', sizeBytes: 1024 }
  it('rejects TokenHub-only fields at the schema layer', async () => {
    const { validatePlatformTool } = await import('../../../../../shared/hy3dMotion')
    expect(() => validatePlatformTool({ model: 'hy-3d-rigging', sourceId, sourceUrl: 'https://x/a.glb' })).toThrow()
    expect(() => validatePlatformTool({ model: 'hy-3d-rigging', sourceId, asciiFbx: true })).toThrow()
    expect(() => validatePlatformTool({ model: 'hy-3d-motion', prompt: '走', retargetUrl: 'https://x/a.glb' })).toThrow()
    expect(() => validatePlatformTool({ model: 'hy-3d-motion', prompt: '走', sourceId })).toThrow(/源模型/)
    expect(() => validatePlatformTool({ model: 'hy-3d-retopology' })).toThrow(/源模型/)
    expect(() => validatePlatformTool({ model: 'hy-3d-polygen-image', reference: 'https://x/a.png' })).toThrow()
  })
  it('builds camelCase BFF bodies and keeps explicit false', async () => {
    const { validatePlatformTool, buildPlatformToolRequest } = await import('../../../../../shared/hy3dMotion')
    const rig = buildPlatformToolRequest(
      validatePlatformTool({ model: 'hy-3d-rigging', sourceId, humanoid: true, motionType: 23 }),
      source,
    )
    expect(rig).toMatchObject({
      operation: 'rigging', model: 'hy-3d-rigging',
      sourceModelUrl: source.url, sourceSizeBytes: 1024, sourceVideoId: sourceId, motionType: 23,
    })
    const poly = buildPlatformToolRequest(
      validatePlatformTool({
        model: 'hy-3d-polygen-mesh-3.0', sourceId, faces: 9600,
        polygonType: 'quadrilateral', preserveScale: false, smoothing: false,
      }),
      source,
    )
    expect(poly).toMatchObject({
      operation: 'polygen', numOfFaces: 9600, polygonType: 'quadrilateral',
      disableNormalization: false, enableAutoSmoothing: false,
    })
    const texture = buildPlatformToolRequest(
      validatePlatformTool({
        model: 'hy-3d-texture-3.6', sourceId, reference: 'https://x/f.png',
        views: [{ viewType: 'back', url: 'https://x/b.png' }],
        resolution: '8k', rma: true, ao: 0.7, bakeLighting: true, pbr: false,
      }),
      source,
    )
    expect(texture).toMatchObject({
      operation: 'texture', textureResolution: '8k', addRma: true,
      occlusionStrength: 0.7, bakeLighting: true, enablePbr: false,
    })
    expect(texture).not.toHaveProperty('imageUrl')
    expect(texture.multiViewImages).toEqual([
      { viewType: 'front', url: 'https://x/f.png' },
      { viewType: 'back', url: 'https://x/b.png' },
    ])
    const single = buildPlatformToolRequest(
      validatePlatformTool({
        model: 'hy-3d-texture-3.6', sourceId, reference: 'https://x/front.png',
        views: [], rma: false, ao: 0, bakeLighting: false, pbr: false,
      }),
      { url: 'https://x/model.glb' },
    )
    expect(single).toMatchObject({ imageUrl: 'https://x/front.png', enablePbr: false })
    for (const key of ['addRma', 'occlusionStrength', 'bakeLighting', 'multiViewImages'])
      expect(single).not.toHaveProperty(key)
    const motion = buildPlatformToolRequest(
      validatePlatformTool({ model: 'hy-3d-motion', prompt: '向前走', duration: 8, enableMesh: false }),
    )
    expect(motion).toMatchObject({ operation: 'motion', prompt: '向前走', duration: 8, enableMesh: false })
    expect(motion).not.toHaveProperty('sourceModelUrl')
    expect(() => buildPlatformToolRequest(validatePlatformTool({ model: 'hy-3d-format', sourceId, format: 'FBX' }))).toThrow(/源模型地址/)
  })
  it('applies platform source format and size gates, texture is strictly under 50MiB', async () => {
    const { checkPlatformSource, estimatePlatformToolCredits } = await import('../../../../../shared/hy3dMotion')
    expect(() => checkPlatformSource('hy-3d-texture-3.6', 'glb', 50 * 1048576)).toThrow(/小于/)
    expect(() => checkPlatformSource('hy-3d-texture-3.6', 'glb', 50 * 1048576 - 1)).not.toThrow()
    expect(() => checkPlatformSource('hy-3d-texture-3.6', 'fbx')).toThrow()
    expect(() => checkPlatformSource('hy-3d-texture-3.6', 'zip', 1024)).not.toThrow()
    expect(() => checkPlatformSource('hy-3d-rigging', 'glb', 60 * 1048576)).not.toThrow()
    expect(() => checkPlatformSource('hy-3d-rigging', 'obj')).toThrow()
    expect(() => checkPlatformSource('hy-3d-format', 'zip', 60 * 1048576)).not.toThrow()
    expect(() => checkPlatformSource('hy-3d-component', 'glb')).toThrow()
    expect(() => checkPlatformSource('hy-3d-retopology', 'glb', 150 * 1048576 + 1)).toThrow()
    expect(() => checkPlatformSource('hy-3d-motion', 'glb')).toThrow()
    expect(estimatePlatformToolCredits({ model: 'hy-3d-retopology' })).toBe(50)
    expect(estimatePlatformToolCredits({ model: 'hy-3d-uv-4.0' })).toBe(15)
    expect(estimatePlatformToolCredits({ model: 'hy-3d-texture-3.6', resolution: '8k' })).toBe(40)
    expect(estimatePlatformToolCredits({ model: 'hy-3d-texture-3.6-flash' })).toBe(15)
    expect(estimatePlatformToolCredits({ model: 'hy-3d-component', postProcess: true })).toBe(50)
    expect(estimatePlatformToolCredits({ model: 'hy-3d-format' })).toBe(5)
  })
})
