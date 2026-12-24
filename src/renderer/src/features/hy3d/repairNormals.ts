import type { Document } from '@gltf-transform/core'

// Some Hunyuan GLBs contain a few zero normals at seams. Preserve valid normals
// and all vertex/UV indices. Only reconstruct invalid entries on the working copy.
export function repairNormals(doc: Document) {
  let repaired = 0
  for (const mesh of doc.getRoot().listMeshes())
    for (const primitive of mesh.listPrimitives()) {
      const normal = primitive.getAttribute('NORMAL')
      const position = primitive.getAttribute('POSITION')
      if (!normal || !position || primitive.getMode() !== 4) continue
      const src = normal.getArray()
      if (!(src instanceof Float32Array)) continue
      const missing = new Map<number, number[]>()
      let output: Float32Array | undefined
      for (let i = 0; i < src.length; i += 3) {
        const x = src[i],
          y = src[i + 1],
          z = src[i + 2]
        const length2 = x * x + y * y + z * z
        if (Math.abs(length2 - 1) < 1e-6) continue
        if (!Number.isFinite(length2)) throw Error('法线包含非有限数值')
        output ??= src.slice()
        if (length2 < 1e-16) missing.set(i / 3, [0, 0, 0, 0, 0, 0])
        else {
          const length = Math.sqrt(length2)
          output.set([x / length, y / length, z / length], i)
        }
        repaired++
      }
      if (!output) continue
      if (missing.size) {
        const indices = primitive.getIndices()?.getArray()
        const count = indices?.length ?? position.getCount()
        const a: number[] = [],
          b: number[] = [],
          c: number[] = []
        for (let i = 0; i < count; i += 3) {
          const u = indices?.[i] ?? i,
            v = indices?.[i + 1] ?? i + 1,
            w = indices?.[i + 2] ?? i + 2
          if (!missing.has(u) && !missing.has(v) && !missing.has(w)) continue
          position.getElement(u, a)
          position.getElement(v, b)
          position.getElement(w, c)
          const x = b[0] - a[0],
            y = b[1] - a[1],
            z = b[2] - a[2]
          const X = c[0] - a[0],
            Y = c[1] - a[1],
            Z = c[2] - a[2]
          const cross = [y * Z - z * Y, z * X - x * Z, x * Y - y * X]
          for (const vertex of [u, v, w]) {
            const sum = missing.get(vertex)
            if (!sum) continue
            for (let k = 0; k < 3; k++) {
              sum[k] += cross[k]
              sum[k + 3] += src[3 * u + k] + src[3 * v + k] + src[3 * w + k]
            }
          }
        }
        for (const [index, sum] of missing) {
          const start = Math.hypot(sum[0], sum[1], sum[2]) > 1e-15 ? 0 : 3
          const length = Math.hypot(sum[start], sum[start + 1], sum[start + 2])
          // An unused vertex or an isolated degenerate face has no defined direction.
          for (let k = 0; k < 3; k++)
            output[3 * index + k] = length ? sum[start + k] / length : Number(k === 1)
        }
      }
      primitive.setAttribute('NORMAL', normal.clone().setArray(output))
    }
  return repaired
}
