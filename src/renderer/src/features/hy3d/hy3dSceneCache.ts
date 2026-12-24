// Ported from the project’s Web canvas implementation (sora-ui #376, #379, #381).
/**
 * hy3dSceneCache — 3D 场景模板缓存（L3，2026-12-23 方案 C：WorkRally 式秒开）。
 *
 * 字节缓存（L1 内存 / L2 IndexedDB）只省下载；35MB GLB 每次打开还要重新
 * parse（数百 ms）+ 贴图 ImageBitmap 解码，这就是「加载动画」的来源。
 * 本层把 parse 完成的 three.js 场景存为**模板**：
 *  - 生成完成预取字节成功后，后台 parse 入模板（首次双击也秒开）；
 *  - 打开预览时 SkeletonUtils.clone 模板：几何 / 材质 / 贴图 / 骨骼
 *    绑定全部共享，只有节点对象是新的，开销 ~几 ms；
 *  - 克隆体归各视口私有：摆姿势 / 变换 / 换材质都不影响模板和其它实例
 *    （SkeletonUtils.clone 会重绑骨骼到克隆节点）；
 *  - 共享 GPU 资源由模板统一持有：加载结果带 __hy3dSharedResources 标记，
 *    视口 / 导演台 dispose 时见标记跳过（否则会把模板资源销毁）；
 *    模板淘汰时才真正 dispose。淘汰不 close ImageBitmap：仍被打开的克隆
 *    引用时 three 会自动重传 GPU，close 了像素就真没了。
 *
 * 预算：256MB（按几何 attribute + 贴图像素估算），LRU + 30min TTL，最多 4 个。
 * key 与字节缓存同口径（desktop asset id），转存换链 / 换签不失效。
 */
import * as THREE from 'three'
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js'
const hy3dModelCacheKey = (id:string) => {
  if (/^[a-f0-9-]{36}$/i.test(id)) return id
  if (/^https?:\/\//.test(id)) return id.split(/[?#]/)[0]
  return ''
}

const SCENE_MAX_BYTES = 256 * 1024 * 1024
const SCENE_MAX_ENTRIES = 4
const SCENE_TTL_MS = 30 * 60_000

interface TemplateEntry {
  template: THREE.Object3D
  bytes: number
  lastAccess: number
}

const templates = new Map<string, TemplateEntry>()
const parsing = new Map<string, Promise<THREE.Object3D | null>>()
let expiry: ReturnType<typeof setTimeout> | undefined

/** 共享资源标记：userData 会被 Object3D.clone 复制，导演台内部克隆同样免 dispose。 */
const SHARED_FLAG = '__hy3dSharedResources'

export function markHy3dSharedResources(root: THREE.Object3D): void {
  root.userData[SHARED_FLAG] = true
}

export function hasHy3dSharedResources(root: THREE.Object3D): boolean {
  return root.userData[SHARED_FLAG] === true
}

/** 克隆模板（骨骼安全）：共享几何 / 材质 / 贴图，节点对象独立。 */
export function cloneHy3dTemplate(template: THREE.Object3D): THREE.Object3D {
  const clone = skeletonClone(template)
  markHy3dSharedResources(clone)
  return clone
}

/** 估算模板占用的 CPU 侧资源（几何 attribute + 贴图像素），用于 LRU 预算。 */
export function estimateHy3dSceneBytes(root: THREE.Object3D): number {
  const geometries = new Set<THREE.BufferGeometry>()
  const textures = new Set<THREE.Texture>()
  root.traverse(obj => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    geometries.add(mesh.geometry)
    for (const mat of [mesh.material].flat()) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) textures.add(value)
    }
  })
  let total = 0
  for (const geometry of geometries) {
    for (const attr of Object.values(geometry.attributes)) total += attr.array.byteLength
    if (geometry.index) total += geometry.index.array.byteLength
  }
  for (const tex of textures) {
    const image = tex.image as { width?: number; height?: number; data?: ArrayLike<number> } | undefined
    if (image?.data && 'byteLength' in image.data) total += (image.data as unknown as ArrayBufferView).byteLength
    else if (image?.width && image?.height) total += image.width * image.height * 4
  }
  return total
}

function armExpiry() {
  clearTimeout(expiry)
  expiry = setTimeout(() => {
    const now = Date.now()
    for (const [key, entry] of templates) {
      if (now - entry.lastAccess >= SCENE_TTL_MS) {
        templates.delete(key)
        disposeHy3dTemplate(entry.template)
      }
    }
    if (templates.size) armExpiry()
  }, SCENE_TTL_MS)
}

function retainTemplate(key: string, entry: TemplateEntry) {
  // 重新插入到 Map 尾部：迭代序 = 访问序，淘汰取最前即 LRU。
  templates.delete(key)
  templates.set(key, entry)
}

/** 存入模板（同 key 覆盖），超预算 / 超数量按 LRU 淘汰。返回是否已入库。 */
export function putHy3dSceneTemplate(url: string, template: THREE.Object3D): boolean {
  const key = hy3dModelCacheKey(url)
  if (!key) return false
  const bytes = estimateHy3dSceneBytes(template)
  const previous = templates.get(key)
  if (previous) {
    templates.delete(key)
    if (previous.template !== template) disposeHy3dTemplate(previous.template)
  }
  if (bytes > SCENE_MAX_BYTES) return false // 超大模型不占模板预算，走字节缓存
  retainTemplate(key, { template, bytes, lastAccess: Date.now() })
  let total = 0
  for (const entry of templates.values()) total += entry.bytes
  for (const [k, entry] of templates) {
    if (total <= SCENE_MAX_BYTES && templates.size <= SCENE_MAX_ENTRIES) break
    if (k === key) continue // 不淘汰刚写入的
    templates.delete(k)
    total -= entry.bytes
    disposeHy3dTemplate(entry.template)
  }
  armExpiry()
  return true
}

/** 模板是否已就绪（同步）：UI 用它决定要不要显示加载动画。 */
export function hasHy3dSceneTemplate(url: string): boolean {
  const key = hy3dModelCacheKey(url)
  return !!key && templates.has(key)
}

/**
 * 取克隆体：命中模板 → SkeletonUtils.clone（共享 GPU 资源，~几 ms）。
 * 未命中返回 null，调用方走字节缓存 parse 路径。
 */
export function cloneHy3dSceneTemplate(url: string): THREE.Object3D | null {
  const key = hy3dModelCacheKey(url)
  const entry = key ? templates.get(key) : undefined
  if (!entry) return null
  entry.lastAccess = Date.now()
  retainTemplate(key, entry)
  return cloneHy3dTemplate(entry.template)
}

/**
 * 后台预解析：字节就绪后调用。parse 一次入模板；同 key 并发合并。
 * parse 失败静默返回 null（打开时走正常路径重试）；但 put 阶段的异常
 * 上抛给调用方（loadHy3dScene 据此回退候选链）。parse 由调用方注入，避免循环依赖。
 */
export function warmHy3dSceneTemplate(
  url: string,
  parse: () => Promise<THREE.Object3D>,
): Promise<THREE.Object3D | null> {
  const key = hy3dModelCacheKey(url)
  if (!key) return Promise.resolve(null)
  const hit = templates.get(key)
  if (hit) return Promise.resolve(hit.template)
  const inflight = parsing.get(key)
  if (inflight) return inflight
  const task = parse().catch(() => null).then(template => {
    if (!template) return null
    putHy3dSceneTemplate(url, template)
    return template
  }).finally(() => {
    if (parsing.get(key) === task) parsing.delete(key)
  })
  parsing.set(key, task)
  return task
}

/** 字节损坏 / 模型换源：剔除模板并释放资源。 */
export function discardHy3dSceneTemplate(url: string): void {
  const key = hy3dModelCacheKey(url)
  const entry = key ? templates.get(key) : undefined
  if (!entry) return
  templates.delete(key)
  disposeHy3dTemplate(entry.template)
}

export function clearHy3dSceneTemplates(): void {
  clearTimeout(expiry)
  for (const entry of templates.values()) disposeHy3dTemplate(entry.template)
  templates.clear()
  parsing.clear()
}

/**
 * 释放模板本体：几何 / 材质 / 贴图 dispose（GPU 侧）。不 close ImageBitmap：
 * 淘汰时可能仍有打开中的克隆在引用，three 会自动重传；close 会毁掉像素。
 * CPU 内存随克隆全部关闭后由 GC 回收。
 */
export function disposeHy3dTemplate(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  root.traverse(obj => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    geometries.add(mesh.geometry)
    for (const mat of [mesh.material].flat()) {
      materials.add(mat)
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) textures.add(value)
    }
  })
  geometries.forEach(geometry => geometry.dispose())
  materials.forEach(mat => mat.dispose())
  textures.forEach(tex => tex.dispose())
}