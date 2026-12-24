import { Mesh, InstancedMesh, Vector3, type Object3D } from 'three'
import { readModel, request } from './api'
import { inspect } from './actions'
import type { ModelJob } from '../../../../shared/hy3d'
import { loadHy3dScene } from './loadHy3dScene'

export type PackOptions = {
  format: 'GLB' | 'STL' | 'USDZ' | 'OBJ' | '3MF'
  lod: boolean
  ratio: number
  original: boolean
  material: 'PBR' | 'Shaded'
  resolution: number
  simulation?: boolean
  highPoly?: boolean
}
export const defaultPack: PackOptions = {
  format: 'GLB',
  lod: false,
  ratio: 0.5,
  original: true,
  material: 'PBR',
  resolution: 0,
}
export function fileBase(name: string) {
  return (
    name
      .replace(/\.(?:fbx|glb)$/i, '')
      .replace(/[<>:"/\\|?*]/g, '-')
      .slice(0, 90) || 'Model'
  )
}
async function printFile(scene: Object3D) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
  )
  let n = 0,
    objects = '',
    items = ''
  const v = new Vector3()
  scene.traverse((child) => {
    if (!(child instanceof Mesh)) return
    if (child instanceof InstancedMesh) throw Error('3MF 暂不支持实例网格，请用 GLB')
    const g = child.geometry,
      p = g.getAttribute('position'),
      idx = g.getIndex()
    let vertices = '',
      tris = ''
    const at = (i: number) => (idx ? idx.getX(i) : i)
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(child.matrixWorld).multiplyScalar(1000)
      vertices += '<vertex x="' + v.x + '" y="' + -v.z + '" z="' + v.y + '"/>'
    }
    const invert = child.matrixWorld.determinant() < 0
    for (let i = 0; i + 2 < (idx?.count ?? p.count); i += 3)
      tris +=
        '<triangle v1="' +
        at(i) +
        '" v2="' +
        at(i + (invert ? 2 : 1)) +
        '" v3="' +
        at(i + (invert ? 1 : 2)) +
        '"/>'
    n++
    objects +=
      '<object id="' +
      n +
      '" type="model"><mesh><vertices>' +
      vertices +
      '</vertices><triangles>' +
      tris +
      '</triangles></mesh></object>'
    items += '<item objectid="' + n + '"/>'
  })
  if (!n) throw Error('没有可打印的网格')
  zip.file(
    '3D/3dmodel.model',
    '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="zh-CN" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>' +
      objects +
      '</resources><build>' +
      items +
      '</build></model>',
  )
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
async function converted(scene: Object3D, format: PackOptions['format'], opt: PackOptions = defaultPack) {
  scene.updateMatrixWorld(true)
  if (format === '3MF') return new Uint8Array(await printFile(scene))
  if (format === 'STL') {
    const { STLExporter } = await import('three/addons/exporters/STLExporter.js')
    return new Uint8Array(new STLExporter().parse(scene, { binary: true }).buffer)
  }
  if (format === 'OBJ') {
    const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js')
    return new TextEncoder().encode(new OBJExporter().parse(scene))
  }
  if (format === 'USDZ') {
    const { USDZExporter } = await import('three/addons/exporters/USDZExporter.js')
    scene.traverse((o) => {
      if (o instanceof Mesh && (Array.isArray(o.material) || !o.material.isMeshStandardMaterial))
        throw Error('USDZ 需要标准 PBR 材质，请使用 GLB')
    })
    const usd = await new USDZExporter().parseAsync(scene, {
      maxTextureSize: opt.resolution || 16384,
      includeAnchoringProperties: !opt.simulation,
    })
    return opt.simulation ? simulationUsd(usd) : usd
  }
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
  return new Uint8Array(
    (await new GLTFExporter().parseAsync(scene, {
      binary: true,
      animations: scene.animations,
    })) as ArrayBuffer,
  )
}
export async function materialCopy(
  bytes: Uint8Array,
  temperature: number,
  resolution: number,
  shaded: boolean,
) {
  const [{ WebIO }, { ALL_EXTENSIONS }, { MeshoptDecoder }] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/extensions'),
    import('meshoptimizer'),
  ])
  await MeshoptDecoder.ready
  const io = new WebIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
  const doc = await io.readBinary(bytes)
  for (const mat of doc.getRoot().listMaterials()) {
    const [r, g, b, a] = mat.getBaseColorFactor()
    const t = temperature * 0.032
    mat.setBaseColorFactor([Math.min(1, r * (1 + t)), g, Math.min(1, b * (1 - t)), a])
    if (shaded)
      mat
        .setMetallicFactor(0)
        .setRoughnessFactor(1)
        .setMetallicRoughnessTexture(null)
        .setNormalTexture(null)
        .setOcclusionTexture(null)
  }
  if (resolution)
    for (const tex of doc.getRoot().listTextures()) {
      const image = tex.getImage()
      if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(tex.getMimeType())) continue
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(image)], { type: tex.getMimeType() }))
      const scale = resolution / Math.max(bitmap.width, bitmap.height)
      if (scale < 1) {
        const c = document.createElement('canvas')
        c.width = Math.max(1, Math.round(bitmap.width * scale))
        c.height = Math.max(1, Math.round(bitmap.height * scale))
        const ctx = c.getContext('2d')!
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, c.width, c.height)
        const blob = await new Promise<Blob>((resolve, reject) =>
          c.toBlob((x) => (x ? resolve(x) : reject(Error('贴图转换失败'))), tex.getMimeType(), 0.95),
        )
        tex.setImage(new Uint8Array(await blob.arrayBuffer())).setMimeType(blob.type)
      }
      bitmap.close()
    }
  return new Uint8Array(await io.writeBinary(doc))
}
export async function makePack(job: ModelJob, opt: PackOptions, thread?: string) {
  const fbx = !job.files.some((f) => f.glb) && job.files.some((f) => f.type.toLowerCase() === 'fbx')
  if (fbx && opt.lod) throw Error('FBX 请先另存为 GLB 再生成 LOD')
  if (fbx && opt.highPoly) throw Error('FBX 请先导出 GLB 再进行细分')
  if (!opt.original && !opt.lod && !opt.highPoly) throw Error('请至少选择一个版本')
  if (opt.simulation && opt.format !== 'USDZ') throw Error('物理碰撞体只适用于 USDZ')
  const base = fileBase(job.name) + (opt.simulation ? '-physics' : '')
  const entries: { name: string; bytes: Uint8Array<ArrayBuffer> }[] = []
  const ext = opt.format.toLowerCase()
  const serialize = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
    if (opt.material === 'Shaded' || opt.resolution)
      bytes = await materialCopy(bytes, 0, opt.resolution, opt.material === 'Shaded')
    if (opt.format !== 'GLB') {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
      const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js')
      const model = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes.buffer, '')
      if (model.animations.length || model.scene.getObjectByProperty('isSkinnedMesh', true))
        throw Error('为保留骨骼与动作，请使用 GLB 或下载原文件')
      bytes = await converted(model.scene, opt.format, opt)
    }
    entries.push({ name: name + '.' + ext, bytes })
  }
  if (opt.original) {
    const bytes = fbx
      ? await converted(await loadHy3dScene(job.id, true), 'GLB')
      : new Uint8Array(await readModel(job.id, thread))
    await serialize(bytes, base)
  }
  if (opt.lod) {
    const result = await inspect(job.id, opt.ratio, thread)
    if (!result.output) throw Error('无法生成 LOD')
    await serialize(new Uint8Array(result.output), base + '-LOD' + Math.round(100 * opt.ratio))
  }
  if (opt.highPoly) {
    const result = await inspect(job.id, 1, thread, undefined, true)
    if (!result.output) throw Error('细分未生成副本')
    await serialize(new Uint8Array(result.output), base + '-HiPoly')
  }
  if (entries.length === 1) return entries[0]
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const item of entries) zip.file(item.name, item.bytes)
  return {
    name: base + (opt.highPoly ? '-Models.zip' : '-LOD.zip'),
    bytes: new Uint8Array(await zip.generateAsync({ type: 'uint8array' })),
  }
}
export async function savePack(job: ModelJob, opt: PackOptions, thread?: string) {
  const result = await makePack(job, opt, thread)
  return request('savePack', { ...result, id: job.id, thread })
}

// USD Physics schemas are authored on the composed USD prim, then each ZIP member
// is re-aligned to a 64-byte boundary as required by USDZ (uncompressed entries).
export async function simulationUsd(bytes: Uint8Array<ArrayBuffer>) {
  const { zipSync, unzipSync, strFromU8, strToU8 } = await import('three/addons/libs/fflate.module.js')
  const files = unzipSync(bytes)
  if (!files['model.usda']) throw Error('缺少主 USD 场景')
  const main = strFromU8(files['model.usda'])
  const prim = 'def Xform "Scene" ('
  if (!main.includes(prim)) throw Error('无法定位物理场景根节点')
  files['model.usda'] = strToU8(
    main.replace(prim, prim + '\n            prepend apiSchemas = ["PhysicsRigidBodyAPI", "PhysicsMassAPI"]'),
  )
  let count = 0,
    offset = 0
  const archive: Parameters<typeof zipSync>[0] = {}
  for (const name of Object.keys(files)) {
    if (name.startsWith('geometries/') && name.endsWith('.usda')) {
      const scene = strFromU8(files[name])
      const mesh = /def Mesh "Geometry"\s*\{/
      if (!mesh.test(scene)) throw Error('无法定位 USD 网格')
      files[name] = strToU8(
        scene.replace(
          mesh,
          'def Mesh "Geometry" (\n        prepend apiSchemas = ["PhysicsCollisionAPI", "PhysicsMeshCollisionAPI"]\n    )\n    {\n        uniform token physics:approximation = "convexHull"\n        bool physics:collisionEnabled = true',
        ),
      )
      count++
    }
    const data = files[name]
    const start = offset + 30 + strToU8(name).length
    const pad = (64 - ((start + 4) % 64)) % 64
    archive[name] = [data, { extra: { 12345: new Uint8Array(pad) } }]
    offset = start + 4 + pad + data.byteLength
  }
  if (!count) throw Error('没有可添加碰撞体的网格')
  return new Uint8Array(zipSync(archive, { level: 0 }))
}
