import { net } from 'electron'
import { hubOwner, tokenHub } from './tokenHub'
import sharp from 'sharp'
import { createHash } from 'node:crypto'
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
import { MODELS, gatewayInput, type Input, type Scope, type Model } from '../../../shared/hy3d'

function pool() {
  const p = getActivePool()
  if (!p || !getActivePoolToken() || !getCredential() || isCustomGatewayActive())
    throw Error('请先登录并选择平台计费池')
  return { projectId: p.projectId, producerProjectId: p.producerProjectId || undefined }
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
export async function relay(endpoint: string, body?: Record<string, unknown>) {
  const p = pool()
  const res = await sendJson('/api/' + endpoint, body ? 'POST' : 'GET', {
    token: requireToken(),
    body,
    timeoutMs: body ? 60000 : 30000,
    headers: {
      'X-Project-Id': String(p.projectId),
      ...(p.producerProjectId ? { 'X-Producer-Project-Id': String(p.producerProjectId) } : {}),
    },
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
    if (v.model === MODELS[0]) {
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
  const { count: _, ...body } = v
  if (wallet === 'platform') {
    const result = await relay('relay/hy3d/tasks', body)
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
export function query(taskId: string, wallet: string, model: string) {
  if (wallet === 'tokenhub') return tokenHub('query', { model, id: taskId })
  const id = encodeURIComponent(taskId)
  return wallet === 'platform' ? relay('relay/hy3d/tasks/' + id) : gateway('/hy3d-tokenhub/tasks/' + id)
}
