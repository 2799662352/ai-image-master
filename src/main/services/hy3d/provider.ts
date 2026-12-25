import { platformToolModels } from '../../../shared/hy3dMotion'
import { net } from 'electron'
import { hubOwner, tokenHub } from './tokenHub'
import sharp from 'sharp'
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { assertContained } from '../../file-explorer/fsIpc'
import { authBaseUrl } from '../auth/authBaseUrl'
import { getCredential } from '../auth/credentials'
import { getActivePool, getActivePoolToken } from '../auth/gatewayToken'
import { sendJson, requireToken } from '../auth/httpJson'
import { resolveGatewayOrigin } from '../auth/gatewayHeaderInjector'
import { getWan3ApiKey } from '../wan3/credentials'
import { isCustomGatewayActive } from '../customGateway'
import { uploadMedia, listAssets } from '../portraitLibrary/platformAssets'
import { MODELS, HY36_MODELS, gatewayInput, buildPlatformInput, type Input, type Scope, type Model, type PlatformPool } from '../../../shared/hy3d'

function pool() {
  const p = getActivePool()
  if (!p || !getActivePoolToken() || !getCredential() || isCustomGatewayActive())
    throw Error('请先登录并选择平台计费池')
  return { projectId: p.projectId, producerProjectId: p.producerProjectId || undefined }
}
export function platformPoolSnapshot(): PlatformPool {
  const p = pool()
  return {
    projectId: p.projectId,
    producerProjectId: p.producerProjectId || null,
    userId: getCredential()?.userId,
  }
}
// 历史任务归属按提交时保存的计费池判定，切池后仍可查看/恢复，只是不能新建。
export function platformOwnerFor(saved: PlatformPool) {
  const cred = getCredential()
  if (!cred || isCustomGatewayActive()) throw Error('请先登录平台账号')
  if (saved.userId && saved.userId !== cred.userId) throw Error('请切回生成时的账号')
  return [
    authBaseUrl(),
    cred.userId,
    JSON.stringify({ projectId: saved.projectId, producerProjectId: saved.producerProjectId || undefined }),
  ].join('|')
}
export function owner(wallet: string) {
  if (wallet === 'local') return 'local'
  if (wallet === 'tokenhub') return hubOwner()
  if (isCustomGatewayActive()) throw Error('当前 3D 仅支持 Miau 官方服务，请切换网关')
  if (wallet === 'platform') return [authBaseUrl(), getCredential()?.userId, JSON.stringify(pool())].join('|')
  if (wallet !== 'own-key' || !getWan3ApiKey()) throw Error('请配置 Miau Key，或切换至平台额度')
  return resolveGatewayOrigin() + '|key|' + createHash('sha256').update(getWan3ApiKey()).digest('hex')
}
export function context(scope: Scope) {
  if (scope.wallet === 'platform') {
    const p = pool()
    if (
      scope.projectId !== p.projectId ||
      (scope.producerProjectId || null) !== (p.producerProjectId || null)
    )
      throw Error('计费池正在切换，请稍后刷新')
  }
  if (!['own-key', 'platform'].includes(scope.wallet)) throw Error('无效的计费来源')
  return owner(scope.wallet)
}
function platformHeaders(p: { projectId: number; producerProjectId?: number | null }) {
  const userId = getCredential()?.userId
  return {
    'X-Project-Id': String(p.projectId),
    ...(p.producerProjectId ? { 'X-Producer-Project-Id': String(p.producerProjectId) } : {}),
    // 归属查询按 platform_user_id + project_id 过滤，缺这个头流水会落成查不到的孤儿行。
    ...(userId ? { 'X-Platform-User-Id': userId } : {}),
  }
}
export async function relay(endpoint: string, body?: Record<string, unknown>, saved?: PlatformPool) {
  const p = saved ?? pool()
  const res = await sendJson('/api/' + endpoint, body ? 'POST' : 'GET', {
    token: requireToken(),
    body,
    timeoutMs: body ? 60000 : 30000,
    headers: platformHeaders(p),
  })
  if (res.body.success !== true || res.status >= 400)
    throw Error(String(res.body.message || res.body.error || '平台请求失败 ' + res.status).slice(0, 240))
  return res.body.data as Record<string, unknown>
}
async function gateway(endpoint: string, body?: Record<string, unknown>) {
  owner('own-key')
  const r = await net.fetch(resolveGatewayOrigin() + endpoint, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    credentials: 'omit',
    headers: { Authorization: 'Bearer ' + getWan3ApiKey(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  })
  const json = (await r.json()) as Record<string, unknown>
  if (!r.ok || (json.error && !json.status))
    throw Error(
      String((json.error as { message?: string })?.message || '网关请求失败 ' + r.status).slice(0, 240),
    )
  return json
}
export async function catalog(scope: Scope) {
  const id = context(scope)
  const result = scope.wallet === 'platform' ? await relay('relay/v1/3d/models') : await gateway('/v1/models')
  const models = scope.wallet === 'platform' ? result.models : result.data
  if (!Array.isArray(models)) throw Error('模型目录响应不完整')
  const available = MODELS.filter((model) => models.some((x) => (x?.id ?? x) === model))
  if (context(scope) !== id) throw Error('计费来源已切换')
  return {
    models: available as Model[],
    tools: platformToolModels.filter((model) => models.some((x) => (x?.id ?? x) === model)),
    scope:
      scope.wallet === 'platform'
        ? '平台项目 ' + scope.projectId + (scope.producerProjectId ? ' / ' + scope.producerProjectId : '')
        : '自填 Miau Key',
  }
}
export async function portraits() {
  return (await listAssets(pool())).Items.filter(
    (x) => !x.Hidden && x.Status === 'Active' && /image/i.test(String(x.AssetType)),
  ).map((x) => ({ id: x.Id, name: x.Name || '参考图', thumb: x.PreviewUrl || x.cosUrl || x.URL }))
}
export async function prepare(v: Input, scope: Scope, expected: string) {
  const assert = () => {
    if (expected !== context(scope)) throw Error('计费来源已变化，请重新确认')
  }
  async function image(source: string) {
    assert()
    if (source.startsWith('asset://')) {
      if (scope.wallet !== 'platform') throw Error('自填 Key 不支持平台人像库')
      return source
    }
    if (/^https?:\/\//i.test(source)) return source
    await assertContained(source)
    const ext = path.extname(source).toLowerCase()
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || (await stat(source)).size > 20 * 1024 * 1024)
      throw Error('请提供工作区内 20MB 以下 PNG、JPG 或 WebP 图片')
    const data = await readFile(source)
    if ((HY36_MODELS as readonly string[]).includes(v.model)) {
      const info = await sharp(data).metadata()
      if (
        !info.width ||
        !info.height ||
        Math.min(info.width, info.height) < 128 ||
        Math.max(info.width, info.height) > 5000
      )
        throw Error('3.6 图片每边限 128–5000 像素')
      if (v.multiViewImages && !['jpeg', 'png'].includes(info.format || ''))
        throw Error('3.6 多视图仅支持 JPG 或 PNG')
      if (scope.wallet === 'own-key' ? data.length > 6 * 1024 * 1024 : data.length >= 10 * 1024 * 1024)
        throw Error('3.6 本地图片过大，Base64 上限 6MB，上传图片小于 10MB')
    }
    const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
    if (scope.wallet === 'own-key') {
      if (v.multiViewImages?.length) throw Error('自填 Key 多视图请使用 HTTPS 图片地址')
      return 'data:' + mimeType + ';base64,' + data.toString('base64')
    }
    assert()
    return (await uploadMedia({ data, filename: path.basename(source), mimeType }, pool())).url
  }
  const imageUrl = v.imageUrl ? await image(v.imageUrl) : undefined
  const multiViewImages = v.multiViewImages
    ? await Promise.all(v.multiViewImages.map(async (x) => ({ ...x, url: await image(x.url) })))
    : undefined
  assert()
  return { ...v, imageUrl, multiViewImages }
}
export async function submit(v: Input, wallet: string): Promise<string> {
  if (wallet === 'platform') {
    const result = await relay('relay/hy3d/tasks', buildPlatformInput(v))
    return String(result.videoId || '')
  }
  const payload: Record<string, unknown> = gatewayInput(v)
  if (v.imageUrl?.startsWith('data:')) {
    delete payload.image_url
    payload.image_base64 = v.imageUrl.split(',')[1]
  }
  const r = await gateway('/hy3d-tokenhub/submit', payload)
  return String(r.id || r.task_id || '')
}

const modelMime: Record<string, string> = {
  glb: 'model/gltf-binary',
  fbx: 'application/octet-stream',
  obj: 'text/plain',
  zip: 'application/zip',
}
export async function uploadPlatformModel(file: string, type: string, size: number, filename?: string) {
  const p = pool()
  const mime = modelMime[type]
  if (!mime) throw Error('平台上传仅支持 GLB、FBX、OBJ 或 ZIP')
  // openAsBlob 由文件句柄供流，150MB 源模型不再整块进内存。
  const blob = file.startsWith('data:')
    ? new Blob([Buffer.from(file.split(',')[1] || '', 'base64')], { type: mime })
    : await openAsBlob(file, { type: mime })
  const ext = filename ? path.extname(filename).toLowerCase() : ''
  const name = filename && ext === '.' + type ? path.basename(filename) : 'model.' + type
  const form = new FormData()
  form.append('file', blob, name)
  const res = await sendJson('/api/relay/hy3d/uploads', 'POST', {
    token: requireToken(),
    timeoutMs: 300000,
    headers: platformHeaders(p),
    form,
  })
  if (res.body.success !== true || res.status >= 400)
    throw Error(String(res.body.message || res.body.error || '平台模型上传失败 ' + res.status).slice(0, 240))
  const uploaded = res.body.data as { url?: string; fileSize?: number }
  if (!uploaded?.url) throw Error('平台上传未返回模型地址')
  return { url: uploaded.url, size: Number(uploaded.fileSize || size) }
}

export async function uploadPlatformImage(source: string) {
  if (source.startsWith('asset://') || /^https?:\/\//i.test(source)) return source
  await assertContained(source)
  const ext = path.extname(source).toLowerCase()
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || (await stat(source)).size > 20 * 1024 * 1024)
    throw Error('请提供工作区内 20MB 以下 PNG、JPG 或 WebP 图片')
  const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  const data = await readFile(source)
  return (await uploadMedia({ data, filename: path.basename(source), mimeType }, pool())).url
}

export function query(taskId: string, wallet: string, model: string, saved?: PlatformPool) {
  if (wallet === 'tokenhub') return tokenHub('query', { model, id: taskId })
  const id = encodeURIComponent(taskId)
  return wallet === 'platform'
    ? relay('relay/hy3d/tasks/' + id, undefined, saved)
    : gateway('/hy3d-tokenhub/tasks/' + id)
}
