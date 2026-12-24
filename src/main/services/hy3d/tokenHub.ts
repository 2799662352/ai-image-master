import { app, net, safeStorage } from 'electron'
import { readFile, rm, mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { writeFileAtomic } from '../../utils/writeFileAtomic'
import { assertContained } from '../../file-explorer/fsIpc'
import { isGenerator, type ToolInput } from '../../../shared/hy3dMotion'

const file = () => path.join(app.getPath('userData'), 'hy3d', 'tokenhub.bin')
let configured = ''
let sessionOnly = false
const environment = () => process.env.HUNYUAN_TOKENHUB_API_KEY?.trim()
export async function initHub() {
  if (environment()) return
  try {
    const data = await readFile(file())
    if (await safeStorage.isAsyncEncryptionAvailable())
      configured = (await safeStorage.decryptStringAsync(data)).result
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[hy3d] 本地 TokenHub 配置需要重新设置')
  }
}
export function hubState() {
  return { configured: !!(environment() || configured), environment: !!environment(), sessionOnly }
}
export async function configureHub(value: string) {
  if (environment()) throw Error('当前使用环境变量 HUNYUAN_TOKENHUB_API_KEY')
  const next = value.trim()
  if (next && !/^\S{8,4096}$/.test(next)) throw Error('请检查 TokenHub API Key 格式')
  if (next && (await safeStorage.isAsyncEncryptionAvailable())) {
    const data = await safeStorage.encryptStringAsync(next)
    await mkdir(path.dirname(file()), { recursive: true })
    await writeFileAtomic(file(), data)
    sessionOnly = false
  } else {
    await rm(file(), { force: true })
    sessionOnly = !!next
  }
  configured = next
  return hubState()
}
function key() {
  const token = environment() || configured
  if (!token) throw Error('请先在 3D 工作台配置腾讯 TokenHub API Key')
  return token
}
export function hubOwner() {
  return 'tokenhub:' + createHash('sha256').update(key()).digest('hex')
}
export async function tokenHub(action: 'query' | 'submit', body: Record<string, unknown>) {
  const r = await net.fetch('https://tokenhub.tencentmaas.com/v1/api/3d/' + action, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    headers: { Authorization: 'Bearer ' + key(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await r.json()) as Record<string, unknown>
  if (!r.ok || (data.error && !data.status))
    throw Error(
      '腾讯 TokenHub 请求失败，HTTP ' +
        r.status +
        '。请核对权限或额度。' +
        (data.request_id ? ' 请求 ID ' + data.request_id : ''),
    )
  return data
}
export async function relaySource(source: string, mime: string, size: number) {
  const { relayFileToCos } = await import('../tencent/mediaRelay')
  return relayFileToCos(source, mime, { fileSize: size })
}
// Local, optional conditioning of a selected reference. Keep original image files untouched.
export async function enhanceReference(source: string, raw: unknown) {
  const { z } = await import('zod')
  const { delight, detail, region } = z
    .object({
      delight: z.boolean(),
      detail: z.boolean(),
      region: z
        .object({
          left: z.number().min(0).max(1),
          top: z.number().min(0).max(1),
          width: z.number().positive().max(1),
          height: z.number().positive().max(1),
        })
        .optional(),
    })
    .parse(raw)
  if (!delight && !detail) throw Error('请选择增强选项')
  if (detail && !region) throw Error('请先选中面部范围')
  await assertContained(source)
  if (!/\.(png|webp|jpe?g)$/i.test(source) || (await stat(source)).size > 20 * 1048576)
    throw Error('参考图需要小于 20 MB')
  const { data, info } = await sharp(source, { limitInputPixels: 25000000 })
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  if (channels !== 4) throw Error('请使用 RGB 参考图')
  const rawInfo = { width, height, channels: 4 as const }
  if (delight) {
    const light = await sharp(data, { raw: rawInfo })
      .resize({ width: 128, height: 128, fit: 'fill' })
      .removeAlpha()
      .greyscale()
      .blur(8)
      .raw()
      .toBuffer()
    const mean = light.reduce((sum, v) => sum + v, 0) / light.length
    const field = await sharp(light, { raw: { width: 128, height: 128, channels: 1 } })
      .resize({ width, height, fit: 'fill' })
      .greyscale()
      .raw()
      .toBuffer()
    for (let i = 0; i < field.length; i++) {
      const gain = Math.max(0.7, Math.min(1.55, Math.pow((mean + 12) / (field[i] + 12), 0.7)))
      for (let c = 0; c < 3; c++) data[4 * i + c] = Math.min(255, Math.round(data[4 * i + c] * gain))
    }
  }
  const image = sharp(data, { raw: rawInfo })
  if (detail && region) {
    const left = Math.min(width - 1, Math.floor(region.left * width)),
      top = Math.min(height - 1, Math.floor(region.top * height))
    const w = Math.min(width - left, Math.ceil(region.width * width)),
      h = Math.min(height - top, Math.ceil(region.height * height))
    if (w < 8 || h < 8) throw Error('请扩大面部选区')
    const patch = await image
      .clone()
      .extract({ left, top, width: w, height: h })
      .median(3)
      .sharpen({ sigma: 1.2, m1: 1.1, m2: 2.1 })
      .raw()
      .toBuffer()
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const alpha = Math.min(1, Math.min(x, w - 1 - x, y, h - 1 - y) / Math.max(1, Math.min(w, h) * 0.12))
        for (let c = 0; c < 3; c++) {
          const i = ((top + y) * width + left + x) * 4 + c
          data[i] = Math.round((1 - alpha) * data[i] + alpha * patch[(y * w + x) * 4 + c])
        }
      }
  }
  const output = await sharp(data, { raw: rawInfo }).png().toBuffer()
  if (output.length >= 10 * 1048576) throw Error('处理结果超过 10 MB，请先缩小图片')
  return output
}
export async function textureInputs(v: ToolInput, current: () => void): Promise<ToolInput> {
  if (!v.reference || (!isGenerator(v.model) && !v.model.startsWith('hy-3d-texture'))) return v
  const all = [v.reference, ...(v.views ?? []).map((x) => x.url)]
  let total = 0
  const refs = await Promise.all(
    all.map(async (src, i) => {
      if (/^https:\/\//i.test(src) && URL.canParse(src)) return { src }
      if (/^[a-z]+:\/\//i.test(src)) throw Error('请使用本地图片或 HTTPS 地址')
      await assertContained(src)
      const size = (await stat(src)).size
      total += size
      if (size >= 10 * 1048576) throw Error('参考图须小于 10 MB')
      const info = await sharp(src).metadata()
      const classic = v.model === 'hy-3d-texture'
      const gen = isGenerator(v.model),
        poly = v.model.includes('polygen')
      const legacy = gen && ['hy-3d-3.0', 'hy-3d-3.1', 'hy-3d-express'].includes(v.model)
      if (legacy && size > 8 * 1048576) throw Error('当前模型每张参考图不超过 8 MB')
      if (
        !info.width ||
        !info.height ||
        Math.min(info.width, info.height) <
          (poly || (!gen && all.length === 1) || classic || (legacy && all.length > 1) ? 129 : 128) ||
        Math.max(info.width, info.height) >
          ((classic && i === 0) || (poly && v.model.endsWith('-3.0'))
            ? 4095
            : legacy && all.length > 1
              ? 4999
              : 5000)
      )
        throw Error('材质参考图分辨率不符合所选模型要求')
      if (!['png', 'jpeg', ...(all.length === 1 && !classic ? ['webp'] : [])].includes(info.format || ''))
        throw Error('材质多视图支持 JPG 和 PNG')
      return { src, size, mime: 'image/' + info.format }
    }),
  )
  if (!isGenerator(v.model) && all.length > 1 && total > 8 * 1048576) throw Error('多图合计不能超过 8 MB')
  const resolved = await Promise.all(
    refs.map((ref) => {
      current()
      return ref.mime ? relaySource(ref.src, ref.mime, ref.size) : ref.src
    }),
  )
  return {
    ...v,
    reference: resolved[0],
    views: v.views?.map((view, i) => ({ ...view, url: resolved[i + 1] })),
  }
}
