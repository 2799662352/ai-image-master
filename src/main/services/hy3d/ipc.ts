import { app, dialog, ipcMain, net, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { assertContained } from '../../file-explorer/fsIpc'
import { checkInput, checkPlatformInput, estimateCredits, terminals, type Scope, type ModelJob } from '../../../shared/hy3d'
import { context, owner, prepare, submit, query, relay, catalog, portraits, uploadPlatformModel, uploadPlatformImage, platformOwnerFor, platformPoolSnapshot } from './provider'
import { mergeTask, verifyGlb, verifyObj, verifyZip, type Record3D } from './contract'
import { notePlatformSpend } from '../auth/platformSpend'
import {
  buildToolRequest,
  buildPlatformToolRequest,
  checkSource,
  checkPlatformSource,
  estimatePlatformToolCredits,
  toolNames,
  validateTool,
  validatePlatformTool,
  type ToolInput,
} from '../../../shared/hy3dMotion'
import { configureHub, hubState, initHub, tokenHub, relaySource, textureInputs } from './tokenHub'
import { writeFileAtomic } from '../../utils/writeFileAtomic'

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
  await initHub()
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
    for (const kind of ['glb', 'fbx', 'obj', 'zip'] as const) {
      const cached =
        kind === 'glb' ? row.local : kind === 'fbx' ? row.localFbx : row.localKind === kind
      if (!cached) continue
      const f = row.files.find((f) => (kind === 'glb' ? f.glb : f.type.toLowerCase() === kind))
      if (f && !f.sizeBytes)
        f.sizeBytes = await fs
          .stat(kind === 'glb' ? localPath(row.id) : kind === 'fbx' ? fbxPath(row.id) : kindPath(row.id, kind))
          .then((x) => x.size)
          .catch(() => undefined)
    }
    jobs.set(row.id, row)
    schedule(row)
  }
}
function belongs(row: Record3D, scope: Scope) {
  if (row.origin === 'local') return true
  try {
    if (row.origin === 'tokenhub') return owner('tokenhub') === row.owner
    // 平台历史任务按提交时保存的池 + 账号判定：切池、切钱包后仍可查看与恢复，只是不能新建。
    if (row.origin === 'platform') {
      if (row.platformPool) return row.owner === platformOwnerFor(row.platformPool)
      return scope.wallet === 'platform' && row.owner === context(scope)
    }
    return row.origin === scope.wallet && row.owner === context(scope)
  } catch {
    return false
  }
}
function ensure(row: Record3D) {
  const expected =
    row.origin === 'platform' && row.platformPool
      ? platformOwnerFor(row.platformPool)
      : owner(row.origin)
  if (expected !== row.owner) throw Error('请切回生成时的账号和计费池')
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
      const result = await query(row.taskId, row.origin, row.model, row.origin === 'platform' ? row.platformPool : undefined)
      ensure(row)
      row.error = undefined
      mergeTask(row, result)
      if (old !== row.status && row.status === 'completed') {
        counts.set(row.id, 0)
        if (row.origin === 'platform') notePlatformSpend()
      }
      await persist()
      if (
        row.status === 'completed' &&
        !row.localFbx &&
        !row.files.some((f) => f.glb) &&
        row.files.some((f) => f.type.toLowerCase() === 'fbx')
      ) {
        void getFbx(row).catch((e) => {
          row.error = 'FBX 缓存失败，可刷新任务重试。' + message(e)
        })
      }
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
    const file = row.files.find((f) => f.glb)
    if (file) file.sizeBytes = data.byteLength
    await persist()
    return data
  })
}
async function addLocal(name: string, bytes: Uint8Array, sourceId?: string, thread?: string) {
  if (bytes.length > maxSize) throw Error('单个模型不得超过 256MB')
  const ext = name.match(/\.(glb|fbx|obj|zip)$/i)?.[1]?.toLowerCase()
  // Generated copies, components and samples have display names without extensions.
  // External file imports still require a supported extension and a matching container.
  const kind = ext === 'fbx' || ext === 'obj' || ext === 'zip' ? ext : !ext && hasFbxHeader(bytes) ? 'fbx' : 'glb'
  if (kind === 'glb') verifyGlb(bytes)
  else if (kind === 'fbx') verifyFbx(bytes)
  else if (kind === 'obj') verifyObj(bytes)
  else verifyZip(bytes)
  const id = randomUUID()
  const file =
    kind === 'glb' ? localPath(id) : kind === 'fbx' ? fbxPath(id) : kindPath(id, kind)
  await fs.writeFile(file, bytes)
  const row: Record3D = {
    id,
    thread,
    owner: 'local',
    origin: 'local',
    batch: id,
    name: iso(name),
    created: Date.now(),
    status: 'completed',
    local: kind === 'glb',
    localFbx: kind === 'fbx',
    ...(kind === 'obj' || kind === 'zip' ? { localKind: kind } : {}),
    progress: 100,
    files: [
      {
        key: kind,
        type: kind,
        sizeBytes: bytes.length,
        persisted: false,
        glb: kind === 'glb',
        ...(kind === 'fbx' ? { fbx: true } : {}),
        ...(kind === 'obj' ? { obj: true } : {}),
        ...(kind === 'zip' ? { zip: true } : {}),
      },
    ],
    artifacts: [],
    transfer: 'local',
    model: '本机 ' + kind.toUpperCase(),
    sourceId,
  }
  jobs.set(id, row)
  await persist()
  return safe(row)
}
async function batch(win: BrowserWindow, scope: Scope, raw: unknown, thread?: string, sourceId?: string, walletOverride?: 'platform' | 'own-key') {
  // Agent 显式 billing 覆盖 UI 钱包；目录、弹窗、提交与任务归属都按覆盖后的钱包走。
  if (walletOverride) scope = { ...scope, wallet: walletOverride }
  const input = scope.wallet === 'platform' ? checkPlatformInput(raw) : checkInput(raw)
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
    message: input.model + ' × ' + input.count + '　预计 ' + (cost == null ? '以结算为准' : cost + ' credits'),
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
      ...(scope.wallet === 'platform' ? { platformPool: platformPoolSnapshot() } : {}),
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
    billing: z.enum(['platform', 'tokenhub']).optional(),
    wallet: z.enum(['platform', 'own-key']).optional(),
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
      billing,
      wallet,
    } = request.parse(raw)
    if (action === 'hubState') return hubState()
    if (action === 'configureHub') {
      if (typeof input !== 'string' || thread) throw Error('请在工作台配置')
      if (
        submitting ||
        [...jobs.values()].some((j) => j.origin === 'tokenhub' && !terminals(j) && belongs(j, scope))
      )
        throw Error('请等待当前腾讯任务完成')
      return configureHub(input)
    }
    if (action === 'postprocess') {
      const platform = (billing || (scope.wallet === 'platform' ? 'platform' : 'tokenhub')) === 'platform'
      if (platform) {
        const v = validatePlatformTool(input)
        const platformScope: Scope = { ...scope, wallet: 'platform' }
        const expected = context(platformScope)
        if (
          submitting ||
          [...jobs.values()].some(
            (j) => j.origin === 'platform' && j.owner === expected && j.model === v.model && !terminals(j),
          )
        )
          throw Error('该模型的上一项任务仍在处理')
        submitting = true
        try {
          const available = await catalog(platformScope)
          if (!available.tools.includes(v.model)) throw Error('当前计费池未开放此工具')
          return await processPlatformAsset(win, v, platformScope, expected, thread)
        } finally {
          submitting = false
        }
      }
      const v = validateTool(input)
      const expected = owner('tokenhub')
      if (
        submitting ||
        [...jobs.values()].some((j) => j.owner === expected && j.model === v.model && !terminals(j))
      )
        throw Error('该模型的上一项任务仍在处理')
      submitting = true
      try {
        return await processAsset(win, v, scope, expected, thread)
      } finally {
        submitting = false
      }
    }
    if (action === 'catalog') return catalog(scope)
    if (action === 'list') {
      return [...jobs.values()]
        .filter(
          (j) =>
            belongs(j, scope) &&
            (!thread || j.thread === thread || !j.thread) &&
            (!wallet || j.origin === wallet || j.origin === 'local'),
        )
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
        return await batch(win, scope, input, thread, sourceId, wallet)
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
      if (!source || !/\.(glb|fbx|obj|zip)$/i.test(source))
        throw Error('请选择 GLB、FBX、OBJ 或 ZIP 模型')
      await assertContained(source)
      if ((await fs.stat(source)).size > maxSize) throw Error('文件过大')
      return addLocal(path.basename(source), await fs.readFile(source), sourceId, thread)
    }
    if (action === 'enhanceRef' && source) {
      const { enhanceReference } = await import('./tokenHub')
      const output = await enhanceReference(source, input)
      const dir = path.join(app.getPath('userData'), 'agent', 'uploads', 'hy3d')
      await fs.mkdir(dir, { recursive: true })
      const file = path.join(dir, randomUUID() + '.png')
      await fs.writeFile(file, output)
      return file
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
    if (action === 'part') {
      const part = row.artifacts[index ?? 0]
      if (row.model !== 'hy-3d-component' || !part?.glb) throw Error('该文件不是组件')
      const data = await download(part.url)
      ensure(row)
      return addLocal(row.name + ' · 组件 ' + ((index ?? 0) + 1), data, row.id, thread)
    }
    if (action === 'fbx') {
      const data = await getFbx(row)
      ensure(row)
      return data
    }
    if (action === 'bytes') {
      if (!row.files.some((f) => f.glb) && !row.local) {
        const kind = row.files.find((f) => ['obj', 'zip'].includes(f.type.toLowerCase()))?.type.toLowerCase()
        if (kind === 'obj' || kind === 'zip') {
          const data = await getKindFile(row, kind)
          ensure(row)
          return data
        }
      }
      const data = await materialize(row)
      ensure(row)
      return data
    }
    if (action === 'favorite') {
      if (row.origin !== 'platform' || !row.taskId) throw Error('只可收藏平台模型')
      const file = row.artifacts.find((f) => f.glb && f.persisted)
      if (!file) throw Error('请等待 GLB 转存完成')
      await relay(
        'relay/hy3d/tasks/' + encodeURIComponent(row.taskId) + '/save-asset',
        { url: file.url, name: row.name },
        row.platformPool,
      )
      ensure(row)
      row.saved = true
      await persist()
      return safe(row)
    }
    if (action === 'savePack' && bytes && name) {
      const ext = name.match(/\.(glb|obj|stl|usdz|3mf|zip)$/i)?.[1]
      if (!ext || !bytes.length || bytes.length > 512 * 1024 * 1024)
        throw Error('请选择支持的导出格式，文件上限 512 MB')
      if (ext === 'glb') verifyGlb(bytes)
      if (ext === 'obj') verifyObj(bytes)
      if (ext === 'zip') verifyZip(bytes)
      const target = await dialog.showSaveDialog(win, {
        title: '保存模型包',
        defaultPath: iso(name.slice(0, -1 - ext.length)) + '.' + ext,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      })
      if (target.canceled || !target.filePath) return { cancelled: true }
      ensure(row)
      await fs.writeFile(target.filePath, bytes)
      return { path: target.filePath }
    }
    if (action === 'export') {
      const f = row.artifacts[index ?? 0]
      if (!row.files[index ?? 0] || (!f && !row.local && !row.localFbx)) throw Error('文件未就绪')
      const fileKind = row.files[index ?? 0].type.toLowerCase()
      const isFbx = fileKind === 'fbx'
      const ext = isFbx
        ? 'fbx'
        : fileKind === 'obj' || fileKind === 'zip'
          ? fileKind
          : f && !f.glb
            ? new URL(f.url).pathname.match(/\.(zip|png|jpe?g|webp|fbx|stl|usdz|mtl|obj|mp4|gif|3mf)$/i)?.[1] ||
              'bin'
            : 'glb'
      const target = await dialog.showSaveDialog(win, {
        title: '另存 3D 产物',
        defaultPath: iso(row.name.replace(/\.(glb|fbx)$/i, '')) + '.' + ext,
      })
      if (!target.filePath || target.canceled) return { cancelled: true }
      ensure(row)
      const kind = fileKind
      const data =
        isFbx && (!f || row.artifacts.find((x) => x.type.toLowerCase() === 'fbx') === f)
          ? await getFbx(row)
          : (kind === 'obj' || kind === 'zip') && (!f || row.artifacts.indexOf(f) === 0)
            ? await getKindFile(row, kind)
            : f && (!f.glb || (index ?? 0) > 0)
              ? await download(f.url)
              : await materialize(row)
      if (f?.glb) verifyGlb(data)
      ensure(row)
      await fs.writeFile(target.filePath, data)
      return { path: target.filePath }
    }
    throw Error('未知 3D 操作')
  })
}

const fbxPath = (id: string) => path.join(base(), id + '.fbx')
const kindPath = (id: string, kind: 'obj' | 'zip') => path.join(base(), id + '.' + kind)
async function getKindFile(row: Record3D, kind: 'obj' | 'zip') {
  ensure(row)
  return once(kind + ':' + row.id, async () => {
    if (row.localKind === kind) {
      try {
        return await fs.readFile(kindPath(row.id, kind))
      } catch {
        row.localKind = undefined
      }
    }
    const file = row.artifacts.find((f) => f.type.toLowerCase() === kind)
    if (!file) throw Error('未找到 ' + kind.toUpperCase() + ' 产物，请刷新任务')
    const data = await download(file.url)
    ensure(row)
    if (kind === 'obj') verifyObj(data)
    else verifyZip(data)
    await writeFileAtomic(kindPath(row.id, kind), data)
    row.localKind = kind
    const info = row.files.find((f) => f.type.toLowerCase() === kind)
    if (info) info.sizeBytes = data.byteLength
    await persist()
    return data
  })
}
function hasFbxHeader(data: Uint8Array) {
  return /Kaydara FBX Binary|FBXHeaderExtension|FBX \d/.test(Buffer.from(data.subarray(0, 1024)).toString())
}
function verifyFbx(data: Uint8Array) {
  if (!hasFbxHeader(data))
    throw Error('FBX 文件格式无效')
}
async function getFbx(row: Record3D) {
  ensure(row)
  return once('fbx:' + row.id, async () => {
    if (row.localFbx) {
      try {
        return await fs.readFile(fbxPath(row.id))
      } catch {
        row.localFbx = false
      }
    }
    const file = row.artifacts.find((f) => f.type.toLowerCase() === 'fbx')
    if (!file) throw Error('未找到 FBX')
    const data = await download(file.url)
    ensure(row)
    verifyFbx(data)
    await writeFileAtomic(fbxPath(row.id), data)
    row.localFbx = true
    const info = row.files.find((f) => f.type.toLowerCase() === 'fbx')
    if (info) info.sizeBytes = data.byteLength
    await persist()
    return data
  })
}
async function processPlatformAsset(
  win: BrowserWindow,
  raw: ToolInput,
  scope: Scope,
  expected: string,
  thread?: string,
) {
  const v = validatePlatformTool(raw)
  const row = v.sourceId ? jobs.get(v.sourceId) : undefined
  const current = () => {
    if (context(scope) !== expected) throw Error('计费池已切换')
    if (v.sourceId && (!row || !belongs(row, scope) || (thread && row.thread && thread !== row.thread)))
      throw Error('找不到当前计费池或会话中的源模型')
  }
  current()
  // 顺序：本地校验 → 估算 → 弹窗 → 上传 → 提交。用户取消时不发生任何上传。
  let localSource: { file: string; type: string; size: number; name: string } | undefined
  let sourceModelUrl = ''
  let sourceSizeBytes: number | undefined
  if (v.model !== 'hy-3d-motion') {
    if (!row) throw Error('请选择工作台中的源模型')
    if (row.status !== 'completed') throw Error('请等待模型处理完成')
    const f =
      (v.model === 'hy-3d-component' ? undefined : row.files.find((x) => x.glb)) ??
      row.files.find((x) => ['fbx', 'obj', 'zip'].includes(x.type.toLowerCase()))
    if (!f) throw Error('当前版本没有可用的源模型')
    const type = f.glb ? 'glb' : f.type.toLowerCase()
    if (type === 'glb' && v.model.startsWith('hy-3d-polygen') && v.polygonType === 'quadrilateral')
      throw Error('四边面减面需要 FBX 或 OBJ 源模型')
    checkPlatformSource(v.model, type, f.sizeBytes)
    const artifact = row.artifacts.find((x) => x.glb === f.glb && x.key === f.key)
    if (artifact?.url && artifact.persisted) {
      sourceModelUrl = artifact.url
      sourceSizeBytes = f.sizeBytes
    } else {
      const file =
        type === 'glb'
          ? localPath(row.id)
          : type === 'fbx'
            ? fbxPath(row.id)
            : kindPath(row.id, type as 'obj' | 'zip')
      let size = f.sizeBytes
      try {
        size = (await fs.stat(file)).size
      } catch {
        throw Error('本机没有该模型缓存，请先刷新任务或下载产物')
      }
      checkPlatformSource(v.model, type, size)
      localSource = { file, type, size, name: row.name }
    }
  }
  const credits = estimatePlatformToolCredits(v)
  const details = [
    row?.name || v.prompt,
    v.motionType ? '动作模板 #' + v.motionType : '',
    v.postProcess ? '组件后处理 +20 积分' : '',
    v.format,
    v.faces ? '目标 ' + v.faces + ' 面' : '',
    v.polygonType,
    v.resolution,
    v.reference ? '参考图 ' + (1 + (v.views?.length ?? 0)) + ' 张' : '',
    v.pbr ? 'PBR' : '',
    v.duration && !v.autoDuration ? v.duration + ' 秒' : '',
  ].filter(Boolean)
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    title: '平台额度 · 混元 3D',
    buttons: ['取消', '确认付费处理'],
    defaultId: 0,
    cancelId: 0,
    message: toolNames[v.model] + ' · ' + (credits == null ? '以服务端结算为准' : '预计 ' + credits + ' credits'),
    detail:
      details.join(' · ') +
      '\n' +
      (localSource || v.reference ? '本机输入文件将在确认后上传到平台中转地址。' : '') +
      '本次使用当前平台计费池，不消耗腾讯 TokenHub 独立额度。实际扣费以任务结果为准。',
  })
  if (answer.response !== 1) return { cancelled: true }
  current()
  if (localSource) {
    const uploaded = await uploadPlatformModel(
      localSource.file,
      localSource.type,
      localSource.size,
      localSource.name,
    )
    sourceModelUrl = uploaded.url
    sourceSizeBytes = uploaded.size
  }
  current()
  const reference = v.reference ? await uploadPlatformImage(v.reference) : undefined
  const views = v.views
    ? await Promise.all(v.views.map(async (x) => ({ ...x, url: await uploadPlatformImage(x.url) })))
    : undefined
  current()
  const prepared: ToolInput = { ...v, reference, views }
  const body = buildPlatformToolRequest(
    prepared,
    sourceModelUrl ? { url: sourceModelUrl, sizeBytes: sourceSizeBytes } : undefined,
  )
  const id = randomUUID()
  const job: Record3D = {
    id,
    batch: id,
    created: Date.now(),
    thread,
    owner: expected,
    origin: 'platform',
    name: iso(toolNames[v.model] + ' · ' + (row?.name || v.prompt || '模型')),
    model: v.model,
    status: 'queued',
    progress: 0,
    files: [],
    artifacts: [],
    transfer: 'pending',
    tool: prepared,
    sourceId: row?.id,
    platformPool: platformPoolSnapshot(),
    ...(sourceModelUrl ? { sourceModelUrl, sourceSizeBytes } : {}),
  }
  jobs.set(id, job)
  await persist()
  try {
    current()
    const result = await relay('relay/hy3d/tasks', body)
    job.taskId = String(result.videoId || '')
    if (!job.taskId) throw Error('未返回任务编号')
    schedule(job)
  } catch (e) {
    job.status = 'uncertain'
    job.error = '请先核对平台任务记录，未自动重提。' + message(e)
  }
  await persist()
  return safe(job)
}

async function processAsset(
  win: BrowserWindow,
  v: ToolInput,
  scope: Scope,
  expected: string,
  thread?: string,
) {
  const row = v.sourceId ? jobs.get(v.sourceId) : undefined
  const current = () => {
    if (owner('tokenhub') !== expected) throw Error('腾讯账号已切换')
    if (v.sourceId && (!row || !belongs(row, scope) || (thread && row.thread && thread !== row.thread)))
      throw Error('找不到当前账号或会话中的源模型')
  }
  current()
  let source: { url: string; type: string } | undefined
  let local: { file: string; size: number; type: string } | undefined
  if (row) {
    if (row.status !== 'completed') throw Error('请等待模型生成完成')
    const f =
      (v.model === 'hy-3d-component' || v.asciiFbx ? undefined : row.files.find((x) => x.glb)) ??
      row.files.find((x) => ['fbx', 'obj', 'zip'].includes(x.type.toLowerCase()))
    if (!f) throw Error('当前版本没有 GLB、FBX、OBJ 或 ZIP')
    const type = f.glb ? 'glb' : f.type.toLowerCase()
    checkSource(v.model, type, f.sizeBytes)
    const artifact = row.artifacts.find((x) => x.glb === f.glb && x.key === f.key)
    const cached = f.glb ? row.local : type === 'fbx' ? row.localFbx : row.localKind === type
    if (artifact?.url && (artifact.persisted || !cached))
      source = { url: artifact.url, type }
    else {
      const file =
        type === 'glb'
          ? localPath(row.id)
          : type === 'fbx'
            ? fbxPath(row.id)
            : kindPath(row.id, type as 'obj' | 'zip')
      const size = (await fs.stat(file)).size
      checkSource(v.model, type, size)
      local = { file, size, type }
    }
  } else if (v.sourceUrl) {
    const type = new URL(v.sourceUrl).pathname.split('.').at(-1)!.toLowerCase()
    checkSource(v.model, type)
    source = { type, url: v.sourceUrl }
  }
  const details = [
    row?.name || v.sourceUrl || v.prompt,
    v.retargetUrl,
    v.motionType ? '动作模板 #' + v.motionType : '',
    v.postProcess ? '开启组件后处理，额外 20 积分' : '',
    v.format,
    v.faces ? '目标 ' + v.faces + ' 面' : '',
    v.generateType,
    v.polygonType,
    v.resolution,
    v.reference ? '参考图 ' + (1 + (v.views?.length ?? 0)) + ' 张' : '',
    v.pbr ? 'PBR' : '',
    v.duration && !v.autoDuration ? v.duration + ' 秒' : '',
  ].filter(Boolean)
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    title: '腾讯 TokenHub · 独立计费',
    buttons: ['取消', '确认付费提交'],
    defaultId: 0,
    cancelId: 0,
    message: toolNames[v.model] + ' · ' + v.model,
    detail:
      details.join(' · ') +
      '\n' +
      (local || v.reference ? '本机输入文件会上传到可公开读取的 COS 中转地址。' : '') +
      '所选内容将发送给腾讯。费用由腾讯 TokenHub 账户结算，不使用 Miau 额度。',
  })
  if (answer.response !== 1) return { cancelled: true }
  current()
  const refs = await textureInputs(v, current)
  if (local) {
    current()
    const url = await relaySource(
      local.file,
      local.type === 'fbx'
        ? 'application/octet-stream'
        : local.type === 'obj'
          ? 'text/plain'
          : local.type === 'zip'
            ? 'application/zip'
            : 'model/gltf-binary',
      local.size,
    )
    source = { type: local.type, url }
  }
  current()
  const payload = buildToolRequest(refs, source)
  const id = randomUUID()
  const job: Record3D = {
    id,
    batch: id,
    created: Date.now(),
    thread,
    owner: expected,
    origin: 'tokenhub',
    name: iso(toolNames[v.model] + ' · ' + (row?.name || v.prompt || '外部模型')),
    model: v.model,
    status: 'queued',
    progress: 0,
    files: [],
    artifacts: [],
    transfer: 'local',
    tool: v,
    sourceId: row?.id,
  }
  jobs.set(id, job)
  await persist()
  try {
    current()
    const result = await tokenHub('submit', payload)
    if (!result.id) throw Error('服务未返回任务 ID')
    job.taskId = String(result.id)
    schedule(job)
  } catch (e) {
    job.status = 'uncertain'
    job.error = '请核对腾讯任务记录，未重复提交。' + message(e)
  }
  await persist()
  return safe(job)
}
