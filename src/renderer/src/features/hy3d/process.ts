import { repairNormals } from './repairNormals'
import { subdivide } from './subdivide'
import { WebIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { dedup, prune, weld, simplify } from '@gltf-transform/functions'
import { MeshoptSimplifier, MeshoptDecoder } from 'meshoptimizer'
import { validateBytes } from 'gltf-validator'

export async function processModel(bytes: Uint8Array<ArrayBuffer>, ratio?: number, high = false) {
  const { issues, info } = await validateBytes(bytes, { maxIssues: 32 })
  const report = {
    errors: issues.numErrors,
    warnings: issues.numWarnings,
    messages: issues.messages.slice(0, 6),
    info,
  }
  const fatal = issues.messages.filter((m) => m.severity === 0)
  const canRepair =
    issues.numErrors > 0 &&
    fatal.length === issues.numErrors &&
    fatal.every((m) => m.code === 'ACCESSOR_VECTOR3_NON_UNIT' && m.pointer?.endsWith('/attributes/NORMAL'))
  if (issues.numErrors && ratio !== undefined && !canRepair) throw Error('GLB 存在结构错误，请先校验')
  const io = new WebIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
  await MeshoptDecoder.ready
  const doc = await io.readBinary(bytes)
  const root = doc.getRoot()
  const stats = {
    meshes: root.listMeshes().length,
    materials: root.listMaterials().length,
    textures: root.listTextures().map((t) => t.getSize()),
    bones: root.listSkins().map((s) => s.listJoints().length),
    animations: root.listAnimations().map((a, i) => a.getName() || '动作 ' + (i + 1)),
  }
  if (ratio === undefined) return { report, stats }
  if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 1) throw Error('保留比例范围 5%–100%')
  const repaired = canRepair ? repairNormals(doc) : 0
  if (!high) await doc.transform(dedup(), prune())
  if (high) {
    subdivide(doc)
    await doc.transform(prune({ propertyTypes: ['Accessor'] }))
  } else if (ratio < 1) {
    if (
      root.listSkins().length ||
      root.listMeshes().some((m) => m.listPrimitives().some((p) => p.listTargets().length))
    )
      throw Error('蒙皮或变形模型请在 Blender 中减面，避免破坏绑定')
    await MeshoptSimplifier.ready
    await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01 }), prune())
  }
  const output = await io.writeBinary(doc)
  const after = await validateBytes(output, { maxIssues: 32 })
  if (after.issues.numErrors) throw Error('优化副本校验失败，未保存')
  return { report, stats, output, repaired, after: after.info }
}
export type Analysis = Awaited<ReturnType<typeof processModel>>
