import type { ModelJob, FileInfo } from '../../../shared/hy3d'
export type Artifact = FileInfo & { url: string }
export type Record3D = ModelJob & {
  owner: string
  origin: string
  artifacts: Artifact[]
  path?: string
  directorId?: string
}
export function fileList(raw: Record<string, unknown>): Artifact[] {
  const entries = Array.isArray(raw.files) ? raw.files : Array.isArray(raw.data) ? raw.data : [raw.data]
  // UV returns an object, Polygen an array of maps, and rigging a list of typed URLs.
  const list = entries.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    if (item.url)
      return item.preview_image_url
        ? [item, { url: item.preview_image_url, type: 'preview', key: 'preview' }]
        : [item]
    return Object.entries(item).flatMap(([key, value]) =>
      key.endsWith('_url') && typeof value === 'string' ? [{ url: value, key: key.slice(0, -4) }] : [],
    )
  })
  const files: Artifact[] = []
  const seen = new Set<string>()
  for (const f of [
    ...list,
    { url: raw.modelUrl || raw.model_url, key: 'model' },
    { url: raw.previewUrl || raw.preview_url, key: 'preview' },
  ]) {
    if (!f || typeof f.url !== 'string' || !/^https:\/\//i.test(f.url) || seen.has(f.url)) continue
    if (!URL.canParse(f.url)) continue
    const url = new URL(f.url)
    if (url.username || url.password) continue
    seen.add(f.url)
    const ext = url.pathname
      .split('/')
      .pop()
      ?.match(/\.([a-z0-9]+)$/i)?.[1]
      ?.toLowerCase()
    const type = ext === 'fbx' ? 'fbx' : String(f.type || ext || f.key || 'file').slice(0, 48)
    const key = String(f.key || type).slice(0, 80)
    const glb =
      !/preview/i.test(key + ' ' + type) &&
      (ext === 'glb' || (!ext && (/^glb(?:_|$)/i.test(key) || /^(glb|model\/gltf-binary)/i.test(type))))
    const lower = type.toLowerCase()
    files.push({
      url: f.url,
      type,
      key,
      glb,
      ...(lower === 'fbx' ? { fbx: true } : {}),
      ...(lower === 'obj' ? { obj: true } : {}),
      ...(lower === 'zip' ? { zip: true } : {}),
      persisted: f.persisted === true,
      sizeBytes: Number(f.sizeBytes) || undefined,
    })
  }
  return files.sort((a, b) => Number(b.glb) - Number(a.glb) || Number(b.persisted) - Number(a.persisted))
}
export function mergeTask(row: Record3D, raw: Record<string, unknown>) {
  const status = String(raw.status).toLowerCase()
  if (['failed', 'failure', 'cancelled'].includes(status)) {
    row.status = 'failed'
    row.error = String(
      raw.errorMessage || (raw.error as { message?: string })?.message || '模型生成失败',
    ).slice(0, 320)
    return
  }
  if (!['completed', 'success', 'succeeded'].includes(status)) {
    if (row.status !== 'completed') {
      row.status = status === 'queued' ? 'queued' : 'processing'
      row.progress = Math.min(99, Math.max(row.progress, parseInt(String(raw.progress), 10) || 0))
    }
    return
  }
  const files = fileList(raw)
  if (files.length) {
    row.artifacts = files
    row.files = files.map(({ url: _, ...item }) => {
      const kind = item.type.toLowerCase()
      const cached = item.glb
        ? row.local
        : kind === 'fbx'
          ? row.localFbx
          : (kind === 'obj' || kind === 'zip') && row.localKind === kind
      if (cached && !item.sizeBytes) item.sizeBytes = row.files.find((f) => f.key === item.key)?.sizeBytes
      return item
    })
  }
  const credits = raw.resultCreditConsumed ?? raw.result_credit_consumed
  if (typeof credits === 'number') row.credits = credits
  row.status = 'completed'
  row.progress = 100
  row.transfer =
    row.origin !== 'platform'
      ? 'local'
      : raw.cosTransferred === true
        ? 'succeeded'
        : raw.transferStatus === 'failed'
          ? 'failed'
          : 'pending'
  row.error = row.artifacts.length ? undefined : '没有可下载的产物，请刷新任务'
}
export function verifyGlb(bytes: Uint8Array) {
  if (bytes.byteLength < 24) throw Error('GLB 文件不完整')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.length ||
    view.getUint32(16, true) !== 0x4e4f534a
  )
    throw Error('仅支持 GLB 2.0，压缩包请单独下载')
  const size = view.getUint32(12, true)
  if (size > bytes.byteLength - 20 || size > 32 * 1024 * 1024) throw Error('GLB 元数据长度无效')
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)))
  if ([...(json.images || []), ...(json.buffers || [])].some((x) => x.uri && !/^data:/i.test(x.uri)))
    throw Error('请使用内嵌资源的单文件 GLB')
  if (!json.meshes?.length) throw Error('文件中没有网格')
  return {
    meshes: json.meshes.length,
    materials: json.materials?.length || 0,
    skins: json.skins?.length || 0,
    animations: json.animations?.length || 0,
  }
}

// OBJ / ZIP 产物走独立缓存：OBJ 拒收 HTML 错误页，ZIP 校验 PK 魔数。
export function verifyObj(data: Uint8Array) {
  const head = Buffer.from(data.subarray(0, 2048)).toString('utf8').trimStart()
  if (/^<(!doctype|html|\?xml)/i.test(head)) throw Error('OBJ 地址返回的是网页而不是模型文件')
  if (!/^(v|vn|vt|f|o|g|s|usemtl|mtllib|#)\s/m.test(head) && !/^(v|f|o|g|#)/.test(head))
    throw Error('OBJ 文件格式无效')
}
export function verifyZip(data: Uint8Array) {
  if (data.byteLength < 4 || data[0] !== 0x50 || data[1] !== 0x4b)
    throw Error('ZIP 文件格式无效')
}
