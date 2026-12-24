import { app, dialog, ipcMain, net, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { assertContained } from '../../file-explorer/fsIpc'
import { checkInput, estimateCredits, terminals, type Scope, type ModelJob } from '../../../shared/hy3d'
import { context, owner, prepare, submit, query, relay, catalog, portraits } from './provider'
import { mergeTask, verifyGlb, type Record3D } from './contract'
import { notePlatformSpend } from '../auth/platformSpend'

const maxSize = 256 * 1024 * 1024
const base = () => path.join(app.getPath('userData'), 'hy3d')
const localPath = (id: string) => path.join(base(), id + '.glb')
const jobs = new Map<string, Record3D>()
const requests = new Map<string, Promise<unknown>>()
const pending = new Set<string>()
const counts = new Map<string, number>()
const iso = (s: string) => s.slice(0, 72).replace(/[<>:"/\\|?*]/g, '-')
const safe = (row: Record3D): ModelJob => {
  const { owner: _owner, artifacts: _artifacts, origin: _origin, path: _path, ...publicData } = row
  return publicData
}
async function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = requests.get(key)
  if (previous) return previous as Promise<T>
  const task = fn().finally(() => requests.delete(key))
  requests.set(key, task)
  return task
}
let writing = Promise.resolve()
function persist() {
  const data = JSON.stringify(Array.from(jobs.values()))
  const dest = path.join(base(), 'tasks.json')
  const write = writing.then(async () => {
    await fs.writeFile(dest + '.tmp', data, { mode: 0o600 })
    await fs.rename(dest + '.tmp', dest)
  })
  writing = write.catch(() => {})
  return write
}
async function init() {
  await fs.mkdir(base(), { recursive: true })
  let text: string
  try {
    text = await fs.readFile(path.join(base(), 'tasks.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  for (const row of JSON.parse(text) as Record3D[]) {
    if (!/^[a-f0-9-]{36}$/.test(row.id)) continue
    if (!row.taskId && !terminals(row)) {
      row.status = 'uncertain'
      row.error = '上次提交中断，请核对记录后再操作'
    }
    jobs.set(row.id, row)
    schedule(row)
  }
}
function belongs(row: Record3D, scope: Scope) {
  if (row.origin === 'local') return true
  try {
    return row.origin === scope.wallet && row.owner === context(scope)
  } catch {
    return false
  }
}
function ensure(row: Record3D) {
  if (owner(row.origin) !== row.owner) throw Error('请切回生成时的账号和计费池')
}
function schedule(row: Record3D) {
  if (
    !row.taskId ||
    pending.has(row.id) ||
    (terminals(row) &&
      (row.status !== 'completed' || row.transfer === 'succeeded' || row.transfer === 'local'))
  )
    return
  const attempts = counts.get(row.id) || 0
  if (attempts >= (row.status === 'completed' ? (row.transfer === 'failed' ? 3 : 45) : 420)) return
  pending.add(row.id)
  setTimeout(
    () => {
      pending.delete(row.id)
      try {
        ensure(row)
      } catch {
        return
      }
      counts.set(row.id, attempts + 1)
      void refresh(row)
        .catch(() => {})
        .finally(() => schedule(row))
    },
    row.error ? 20000 : row.status === 'completed' ? 8000 : 4000,
  ).unref()
}
async function refresh(row: Record3D) {
  return once(row.id, async () => {
    if (!row.taskId || (row.status === 'completed' && row.local && row.transfer === 'succeeded')) return
    ensure(row)
    const old = row.status
    try {
      const result = await query(row.taskId, row.origin)
      ensure(row)
      row.error = undefined
      mergeTask(row, result)
      if (old !== row.status && row.status === 'completed') {
        counts.set(row.id, 0)
        if (row.origin === 'platform') notePlatformSpend()
      }
      await persist()
      if (row.status === 'completed' && !row.local && row.files.some((f) => f.glb)) {
        void materialize(row).catch((e) => {
          row.error = '本地缓存失败，可重试。' + message(e)
        })
      }
    } catch (e) {
      row.error = message(e)
      throw e
    }
  })
}
function message(e: unknown) {
  return String(e instanceof Error ? e.message : e)
    .replace(/https?:\/\/\S+/g, '[远程文件]')
    .slice(0, 220)
}
async function download(url: string) {
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('无效模型地址')
  const response = await net.fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(180000),
  })
  if (!response.ok || !response.body) throw Error('文件下载失败，HTTP ' + response.status + '，请刷新任务')
  if (Number(response.headers.get('content-length')) > maxSize) throw Error('文件超过 256MB')
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.length
    if (length > maxSize) {
      await reader.cancel()
      throw Error('文件超过 256MB')
    }
    parts.push(value)
  }
  return Buffer.concat(parts)
}
async function materialize(row: Record3D) {
  ensure(row)
  return once('file:' + row.id, async () => {
    if (row.local) {
      try {
        return await fs.readFile(localPath(row.id))
      } catch {
        row.local = false
      }
    }
    const glb = row.artifacts.find((x) => x.glb)
    if (!glb) throw Error('没有可用 GLB，请刷新任务或下载原始产物')
    const data = await download(glb.url)
    verifyGlb(data)
    ensure(row)
    await fs.writeFile(localPath(row.id) + '.part', data)
    await fs.rename(localPath(row.id) + '.part', localPath(row.id))
    row.local = true
    await persist()
    return data
  })
}
async function addLocal(name: string, bytes: Uint8Array, sourceId?: string, thread?: string) {
  if (bytes.length > maxSize) throw Error('单个 GLB 不得超过 256MB')
  verifyGlb(bytes)
  const id = randomUUID()
  await fs.writeFile(localPath(id), bytes)
  const row: Record3D = {
    id,
    thread,
    owner: 'local',
    origin: 'local',
    batch: id,
    name: iso(name),
    created: Date.now(),
    status: 'completed',
    local: true,
    progress: 100,
    files: [{ key: 'glb', type: 'glb', sizeBytes: bytes.length, persisted: false, glb: true }],
    artifacts: [],
    transfer: 'local',
    model: '本机 GLB',
    sourceId,
  }
  jobs.set(id, row)
  await persist()
  return safe(row)
}
async function batch(win: BrowserWindow, scope: Scope, raw: unknown, thread?: string, sourceId?: string) {
  const input = checkInput(raw)
  const expected = context(scope)
  const current = await catalog(scope)
  if (!current.models.includes(input.model)) throw Error('当前计费池未开放此模型')
  const cost = estimateCredits(input)
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['取消', '确认付费生成'],
    defaultId: 0,
    cancelId: 0,
    title: '混元 3D',
    message: input.model + ' × ' + input.count + '　预计 ' + cost + ' credits',
    detail:
      current.scope +
      ' · ' +
      input.generateType +
      ' · ' +
      (input.texRes || '默认') +
      '\n' +
      (input.prompt || [input.imageUrl, ...(input.multiViewImages || []).map((x) => x.url)].join('\n')).slice(
        0,
        1300,
      ) +
      '\n参考图将发送给生成服务。用量按实际结算。',
  })
  if (answer.response !== 1) return { cancelled: true }
  const prepared = await prepare(input, scope, expected)
  const batch = randomUUID(),
    result: ModelJob[] = []
  for (let n = 0; n < input.count; n++) {
    if (context(scope) !== expected) throw Error('计费来源已变化，已停止后续提交')
    const id = randomUUID()
    const row: Record3D = {
      id,
      batch,
      name: iso(input.prompt || '图生模型') + (input.count > 1 ? ' · ' + (n + 1) : ''),
      created: Date.now(),
      owner: expected,
      origin: scope.wallet,
      model: input.model,
      status: 'queued',
      progress: 0,
      files: [],
      artifacts: [],
      transfer: scope.wallet === 'platform' ? 'pending' : 'local',
      params: input,
      thread,
      sourceId,
    }
    jobs.set(id, row)
    await persist()
    try {
      if (context(scope) !== expected) throw Error('计费来源已变化')
      row.taskId = await submit(prepared, scope.wallet)
      if (!row.taskId) throw Error('未返回任务编号')
      schedule(row)
    } catch (e) {
      row.status = 'uncertain'
      row.error = '请先核对服务端记录，未自动重提。' + message(e)
    }
    await persist()
    result.push(safe(row))
    if (row.status === 'uncertain') break
  }
  return { batch, jobs: result }
}
const request = z
  .object({
    action: z.string(),
    scope: z.object({
      wallet: z.enum(['platform', 'own-key']),
      projectId: z.number().optional(),
      producerProjectId: z.number().nullable().optional(),
    }),
    id: z.string().optional(),
    input: z.unknown().optional(),
    index: z.number().int().nonnegative().optional(),
    thread: z.string().optional(),
    sourceId: z.string().optional(),
    path: z.string().optional(),
    name: z.string().optional(),
    bytes: z.instanceof(Uint8Array).optional(),
    page: z.number().int().positive().optional(),
  })
  .strict()
export function registerHy3d(getWindow: () => BrowserWindow | null) {
  const ready = init()
  ready.catch((e) => console.warn('[hy3d] 无法打开任务记录', message(e)))
  let submitting = false
  ipcMain.handle('hy3d:request', async (event, raw: unknown) => {
    const win = getWindow()
    if (!win || win.webContents !== event.sender || event.senderFrame !== win.webContents.mainFrame)
      throw Error('无效请求来源')
    await ready
    const {
      action,
      scope,
      id,
      input,
      index,
      thread,
      sourceId,
      path: source,
      name,
      bytes,
      page,
    } = request.parse(raw)
    if (action === 'catalog') return catalog(scope)
    if (action === 'list') {
      return [...jobs.values()]
        .filter((j) => belongs(j, scope) && (!thread || j.thread === thread || !j.thread))
        .reverse()
        .map((j) => {
          schedule(j)
          return safe(j)
        })
    }
    if (action === 'portraits') {
      const expected = context(scope)
      if (scope.wallet !== 'platform') throw Error('请切换平台余额')
      const items = await portraits()
      if (context(scope) !== expected) throw Error('计费池已变化')
      return items
    }
    if (action === 'favorites' || action === 'openFavorite') {
      if (scope.wallet !== 'platform') throw Error('云端收藏需要平台额度')
      const expected = context(scope)
      const r = await relay('assets?type=MODEL&pageSize=50&page=' + (page || 1))
      const list = Array.isArray(r.assets) ? r.assets : []
      if (context(scope) !== expected) throw Error('计费池已变化')
      if (action === 'favorites')
        return list.map((a) => ({ id: String(a.id), name: a.name, thumb: a.thumbnailUrl }))
      const item = list.find((a) => String(a.id) === id)
      if (!item) throw Error('找不到收藏')
      const data = await download(item.url)
      if (context(scope) !== expected) throw Error('账号已切换')
      return addLocal(item.name || '云端模型', data, undefined, thread)
    }
    if (action === 'submit') {
      if (submitting) throw Error('上一批仍在提交，请勿重复操作')
      submitting = true
      try {
        return await batch(win, scope, input, thread, sourceId)
      } finally {
        submitting = false
      }
    }
    if (action === 'example' && bytes) {
      return once('example', async () => {
        const known = [...jobs.values()].find((j) => j.origin === 'local' && j.sourceId === 'mint-sample-v1')
        return known ? safe(known) : addLocal('薄荷相机 · 本地示例', bytes, 'mint-sample-v1')
      })
    }
    if (action === 'import') {
      if (bytes) return addLocal(name || '本地模型', bytes, sourceId, thread)
      if (!source || !source.toLowerCase().endsWith('.glb')) throw Error('请选择 GLB 模型')
      await assertContained(source)
      if ((await fs.stat(source)).size > maxSize) throw Error('文件过大')
      return addLocal(path.basename(source), await fs.readFile(source), sourceId, thread)
    }
    if (action === 'reference' && bytes && bytes.length < 21 * 1024 * 1024) {
      const match = name?.match(/\.(jpe?g|webp|png)$/i)
      if (!match) throw Error('选择 JPG、PNG 或 WebP')
      const dir = path.join(app.getPath('userData'), 'agent', 'uploads', 'hy3d')
      await fs.mkdir(dir, { recursive: true })
      const file = path.join(dir, randomUUID() + match[0])
      await fs.writeFile(file, bytes)
      return file
    }
    const row = jobs.get(id || '')
    if (!row || !belongs(row, scope) || (thread && row.thread && thread !== row.thread))
      throw Error('当前账号或对话找不到该模型')
    if (action === 'check') {
      await refresh(row)
      ensure(row)
      schedule(row)
      return safe(row)
    }
    if (action === 'fbx') {
      const file = row.artifacts.find((f) => f.type.toLowerCase() === 'fbx' || /\.fbx(?:[?#]|$)/i.test(f.url))
      if (!file) throw Error('当前任务没有 FBX')
      const data = await download(file.url)
      ensure(row)
      if (!/Kaydara FBX Binary|FBXHeaderExtension|FBX \d/.test(data.subarray(0, 1024).toString()))
        throw Error('FBX 文件格式无效')
      return data
    }
    if (action === 'bytes') {
      const data = await materialize(row)
      ensure(row)
      return data
    }
    if (action === 'favorite') {
      if (row.origin !== 'platform' || !row.taskId) throw Error('只可收藏平台模型')
      const file = row.artifacts.find((f) => f.glb && f.persisted)
      if (!file) throw Error('请等待 GLB 转存完成')
      await relay('relay/hy3d/tasks/' + encodeURIComponent(row.taskId) + '/save-asset', {
        url: file.url,
        name: row.name,
      })
      ensure(row)
      row.saved = true
      await persist()
      return safe(row)
    }
    if (action === 'export') {
      const f = row.artifacts[index ?? 0]
      if (!row.files[index ?? 0] || (!f && !row.local)) throw Error('文件未就绪')
      const ext =
        f && !f.glb
          ? new URL(f.url).pathname.match(/\.(zip|png|jpe?g|webp|fbx|stl|usdz|mtl|obj)$/i)?.[1] || 'bin'
          : 'glb'
      const target = await dialog.showSaveDialog(win, {
        title: '另存 3D 产物',
        defaultPath: iso(row.name.replace(/\.glb$/i, '')) + '.' + ext,
      })
      if (!target.filePath || target.canceled) return { cancelled: true }
      ensure(row)
      const data = f && (!f.glb || (index ?? 0) > 0) ? await download(f.url) : await materialize(row)
      if (f?.glb) verifyGlb(data)
      ensure(row)
      await fs.writeFile(target.filePath, data)
      return { path: target.filePath }
    }
    throw Error('未知 3D 操作')
  })
}
