import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { wrap, proxy } from 'comlink'
import atlasWorker from 'xatlasjs/dist/xatlas.js?url'
import wasm from 'xatlasjs/dist/xatlas.wasm?url'
import type { MeshInput } from './hy3dSimplify.worker'

interface Atlas {
  createAtlas(): void
  addMesh(indices: Uint16Array, positions: Float32Array): unknown
  generateAtlas(chart: object, pack: object): {
    meshes: { index: Uint16Array; vertex: { vertices: Float32Array; coords1: Float32Array } }[]
  }
}

async function runWorker<T>(worker: Worker, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  let stop!: () => void
  let timer!: ReturnType<typeof setTimeout>
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(new Error('已取消'))
    signal.addEventListener('abort', stop, { once: true })
    worker.onerror = () => reject(new Error('无法载入本地网格工具'))
    timer = setTimeout(() => reject(new Error('网格处理超时，请降低面数')), 120000)
  })
  try {
    signal.throwIfAborted()
    return await Promise.race([work(), interrupted])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    worker.terminate()
  }
}

async function unwrap(data: MeshInput, signal: AbortSignal) {
  const worker = new Worker(atlasWorker)
  return runWorker(worker, signal, async () => {
    const Api = wrap<new (ready: () => void, locate: () => string) => Atlas>(worker)
    let ready: () => void
    const loaded = new Promise<void>(resolve => { ready = resolve })
    const api = await new Api(proxy(() => ready()), proxy(() => new URL(wasm, location.href).href))
    await loaded
    await api.createAtlas()
    if (!await api.addMesh(new Uint16Array(data.indices), data.position)) throw new Error('无法展开该网格')
    const output = await api.generateAtlas({}, { padding: 2, resolution: 2048 })
    const mesh = output.meshes[0]
    if (!mesh?.vertex.coords1.length || mesh.index.length !== data.indices.length) throw new Error('生成 UV 失败')
    return { position: mesh.vertex.vertices, indices: mesh.index, uv: mesh.vertex.coords1, normals: undefined }
  })
}

export async function exportModel(root: THREE.Object3D, operation: 'simplify' | 'uv', ratio: number, signal: AbortSignal) {
  const meshes: THREE.Mesh[] = []
  root.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh) })
  const mesh = meshes[0]
  if (meshes.length !== 1 || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh ||
    mesh.morphTargetInfluences || Array.isArray(mesh.material)) throw new Error('本地处理仅支持单网格静态模型')
  const g = mesh.geometry
  const { position, normal, uv } = g.attributes
  const unpack = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const result = new Float32Array(attr.count * attr.itemSize)
    for (let i = 0; i < attr.count; i++) {
      result[i * attr.itemSize] = attr.getX(i)
      result[i * attr.itemSize + 1] = attr.getY(i)
      if (attr.itemSize === 3) result[i * 3 + 2] = attr.getZ(i)
    }
    return result
  }
  const indices = g.index ? new Uint32Array(g.index.array) : Uint32Array.from({ length: position.count }, (_, i) => i)
  const isUV = operation === 'uv'
  // xatlasjs 的输入输出都是 16 位索引，最坏每个三角形拆成三个独立顶点。
  const input: MeshInput = {
    indices, position: unpack(position), normals: !isUV && normal ? unpack(normal) : undefined,
    uv: !isUV && uv ? unpack(uv) : undefined, unwrap: isUV,
    target: isUV ? 20000 : Math.max(1, Math.floor(indices.length / 3 * ratio / 100)),
  }
  const worker = new Worker(new URL('./hy3dSimplify.worker.ts', import.meta.url), { type: 'module' })
  const reduced = await runWorker(worker, signal, () => new Promise<MeshInput>((resolve, reject) => {
    worker.onmessage = e => e.data.error ? reject(new Error(e.data.error)) : resolve(e.data)
    worker.postMessage(input, [indices.buffer, input.position.buffer])
  }))
  const result = isUV ? await unwrap(reduced, signal) : reduced
  signal.throwIfAborted()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(result.position, 3))
  geometry.setIndex(new THREE.BufferAttribute(result.indices, 1))
  if (result.uv) geometry.setAttribute('uv', new THREE.BufferAttribute(result.uv, 2))
  if (result.normals) geometry.setAttribute('normal', new THREE.BufferAttribute(result.normals, 3))
  else geometry.computeVertexNormals()
  const white = new THREE.MeshStandardMaterial()
  const output = new THREE.Mesh(geometry, isUV ? white : mesh.material)
  // 仅保留模型自身层级的变换，不将预览的归一化写入文件。
  for (let node: THREE.Object3D | null = mesh; node && node !== root.parent; node = node.parent) output.applyMatrix4(node.matrix)
  try {
    const file = await new GLTFExporter().parseAsync(output, { binary: true }) as ArrayBuffer
    return { blob: new Blob([file], { type: 'model/gltf-binary' }), faces: result.indices.length / 3 }
  } finally {
    geometry.dispose()
    white.dispose()
  }
}
