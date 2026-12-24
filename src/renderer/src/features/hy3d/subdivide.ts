import type { Document } from '@gltf-transform/core'

// A single uniform midpoint pass. Adjacent triangles share midpoint indices.
// Split vertices at UV/normal seams remain split. No guessed surface detail.
export function subdivide(doc: Document) {
  const root = doc.getRoot()
  if (root.listSkins().length || root.listAnimations().length) throw Error('细分仅支持静态网格')
  let remaining = 2000000
  for (const mesh of root.listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const position = prim.getAttribute('POSITION')
      if (!position || prim.getMode() !== 4 || prim.listTargets().length)
        throw Error('仅支持无变形的三角网格')
      const old = prim.getIndices()
      const count = old?.getCount() ?? position.getCount()
      remaining -= (count * 4) / 3
      if (remaining < 0) throw Error('细分后超过 200 万三角面，请先减面')
      const index = new Uint32Array(count * 4)
      const source = (i: number) => (old ? old.getScalar(i) : i)
      const points = position.getCount()
      const pairs: number[] = []
      const seen = new Map<number, number>()
      const midpoint = (a: number, b: number) => {
        const key = Math.min(a, b) * points + Math.max(a, b)
        const existing = seen.get(key)
        if (existing !== undefined) return existing
        const id = points + pairs.length / 2
        pairs.push(a, b)
        seen.set(key, id)
        return id
      }
      for (let i = 0; i < count; i += 3) {
        const a = source(i),
          b = source(i + 1),
          c = source(i + 2)
        const ab = midpoint(a, b),
          bc = midpoint(b, c),
          ca = midpoint(c, a)
        index.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], 4 * i)
      }
      const buffer = position.getBuffer()!
      for (const semantic of prim.listSemantics()) {
        const attribute = prim.getAttribute(semantic)!
        if (!/^(POSITION|NORMAL|TANGENT|TEXCOORD_\d+|COLOR_\d+)$/.test(semantic))
          throw Error('不能安全细分自定义属性 ' + semantic)
        const stride = attribute.getElementSize()
        const target = new Float32Array((points + pairs.length / 2) * stride)
        const a: number[] = [],
          b: number[] = []
        for (let i = 0; i < points; i++) target.set(attribute.getElement(i, a), i * stride)
        for (let i = 0; i < pairs.length; i += 2) {
          attribute.getElement(pairs[i], a)
          attribute.getElement(pairs[i + 1], b)
          const j = (points + i / 2) * stride
          for (let k = 0; k < stride; k++) target[j + k] = (a[k] + b[k]) * 0.5
          if (semantic === 'NORMAL' || semantic === 'TANGENT') {
            const len = Math.hypot(target[j], target[j + 1], target[j + 2])
            for (let k = 0; k < 3; k++) target[j + k] = len ? target[j + k] / len : a[k]
            if (semantic === 'TANGENT') target[j + 3] = a[3]
          }
        }
        prim.setAttribute(
          semantic,
          doc.createAccessor().setBuffer(buffer).setType(attribute.getType()).setArray(target),
        )
      }
      prim.setIndices(doc.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(index))
    }
}
