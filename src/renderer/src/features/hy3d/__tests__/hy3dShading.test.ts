// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
﻿import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { renderWithShading, disposeShading, type ShadingResources } from '../hy3dShading'

describe('导演台渲染模式', () => {
  it('仅覆盖绘制期间的材质，切回写实保留原来的多材质', () => {
    const group = new THREE.Group()
    const original = [new THREE.MeshStandardMaterial(), new THREE.MeshBasicMaterial()]
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), original)
    group.add(mesh)
    const resources: ShadingResources = { shadingCache: {}, uvTexture: null }
    for (const mode of ['clay', 'normal', 'wireframe', 'realistic'] as const) {
      renderWithShading(group, resources, mode, () => {
        expect(mesh.material).toBe(mode === 'realistic' ? original : resources.shadingCache[mode])
      })
      expect(mesh.material).toBe(original)
    }
    expect(resources.shadingCache.wireframe).toMatchObject({ wireframe: true })
    disposeShading(resources)
  })

  it('没有 UV 的网格保留原材质，渲染抛错也恢复现场', () => {
    const group = new THREE.Group()
    const mesh = new THREE.Mesh(new THREE.BufferGeometry())
    const original = mesh.material
    group.add(mesh)
    const resources: ShadingResources = { shadingCache: { uv: new THREE.MeshBasicMaterial() }, uvTexture: null }
    renderWithShading(group, resources, 'uv', () => expect(mesh.material).toBe(original))
    expect(() => renderWithShading(group, resources, 'clay', () => {
      expect(mesh.material).not.toBe(original)
      throw new Error('capture')
    })).toThrow('capture')
    expect(mesh.material).toBe(original)
    disposeShading(resources)
  })
})
