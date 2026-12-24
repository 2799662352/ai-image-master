// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
import * as THREE from 'three'
import type { Hy3dShadingMode } from './hy3dPreviewModel'

export interface ShadingResources {
  shadingCache: Partial<Record<Hy3dShadingMode, THREE.Material>>
  uvTexture: THREE.Texture | null
}

export function disposeShading(state: ShadingResources) {
  for (const mat of Object.values(state.shadingCache)) mat.dispose()
  state.uvTexture?.dispose()
}

// 导演台只在绘制时替换模型材质，保留原材质、变换控件、全景和灯光设置。
export function renderWithShading(group: THREE.Group, resources: ShadingResources, mode: Hy3dShadingMode, draw: () => void) {
  const override = shadingMaterial(resources, mode)
  if (!override) return draw()
  const original = new Map<THREE.Mesh, THREE.Mesh['material']>()
  try {
    group.traverseVisible(obj => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh || (mode === 'uv' && !mesh.geometry.attributes.uv)) return
      original.set(mesh, mesh.material)
      mesh.material = override
    })
    draw()
  } finally {
    original.forEach((mat, mesh) => { mesh.material = mat })
  }
}

/** UV 棋盘纹理：8×8 灰白格 + 红 U / 绿 V 轴标注线，直观检查展开与拉伸。 */
function makeUvCheckerTexture(): THREE.Texture {
  const size = 256;
  const cell = size / 8;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#d4d4d8' : '#52525b';
        ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(0, size - 4, size, 4); // U 轴（底边红）
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(0, 0, 4, size); // V 轴（左边绿）
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function shadingMaterial(state: ShadingResources, mode: Hy3dShadingMode): THREE.Material | null {
  if (mode === 'realistic') return null;
  const cached = state.shadingCache[mode];
  if (cached) return cached;
  let mat: THREE.Material;
  switch (mode) {
    case 'clay':
      mat = new THREE.MeshStandardMaterial({ color: 0x747477, roughness: 0.78, metalness: 0, envMapIntensity: 0.14 });
      break;
    case 'wireframe':
      mat = new THREE.MeshBasicMaterial({ color: 0xbad2df, wireframe: true });
      break;
    case 'normal':
      mat = new THREE.MeshNormalMaterial();
      break;
    case 'uv': {
      if (!state.uvTexture) state.uvTexture = makeUvCheckerTexture();
      mat = new THREE.MeshBasicMaterial({ map: state.uvTexture });
      break;
    }
  }
  state.shadingCache[mode] = mat;
  return mat;
}
