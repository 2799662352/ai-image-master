import { MeshoptSimplifier as meshopt } from 'meshoptimizer'

export interface MeshInput {
  position: Float32Array
  indices: Uint32Array
  uv?: Float32Array
  normals?: Float32Array
  target: number
  unwrap: boolean
}

function compact(values: Float32Array, stride: number, map: Uint32Array, count: number) {
  const result = new Float32Array(count * stride)
  for (let i = 0; i < map.length; i++) {
    if (map[i] >= count) continue
    for (let k = 0; k < stride; k++) result[map[i] * stride + k] = values[i * stride + k]
  }
  return result
}

self.onmessage = async ({ data }: MessageEvent<MeshInput>) => {
  try {
    await meshopt.ready
    const { indices, position, normals, uv, target, unwrap } = data
    let output = indices
    if (indices.length > target * 3) {
      // UV 重新展开时不保留旧贴图接缝，合并同位置顶点，允许大模型先减面。
      if (unwrap) {
        const map = meshopt.generatePositionRemap(position, 3)
        for (let i = 0; i < indices.length; i++) indices[i] = map[indices[i]]
      }
      output = meshopt.simplify(indices, position, 3, target * 3, 1, unwrap ? ['Permissive'] : [])[0]
      if (unwrap && output.length > target * 3) {
        output = meshopt.simplifySloppy(indices, position, 3, null, target * 3, 1)[0]
      }
    }
    if (!output.length || (unwrap && output.length > 65535)) throw new Error('网格过于复杂，请先减面')
    const [map, count] = meshopt.compactMesh(output)
    const result = {
      indices: output, position: compact(position, 3, map, count),
      normals: normals && !unwrap ? compact(normals, 3, map, count) : undefined,
      uv: uv && !unwrap ? compact(uv, 2, map, count) : undefined,
    }
    self.postMessage(result)
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '减面失败' })
  }
}
