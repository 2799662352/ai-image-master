import { request, readModel, buffer, history3d } from './api'
import type { Analysis } from './process'
import { useTabStore } from '../../stores/useTabStore'
import { useAgentChatStore } from '../agent-chat/store'
import { directorBridge } from '../../components/shared/image-editors/director/directorBridge'
import {
  putAsset,
  getAsset,
  openAssetUrl,
} from '../../components/shared/image-editors/director/directorAssetStore'
import { estimateCredits, checkInput, type ModelJob } from '../../../../shared/hy3d'

function jobSummary({
  id,
  taskId,
  name,
  status,
  progress,
  files,
  model,
  error,
  local,
  transfer,
  saved,
}: ModelJob) {
  return { id, taskId, name, status, progress, files, model, error, local, transfer, saved }
}
function announce(id: string) {
  window.dispatchEvent(new CustomEvent('hy3d-created', { detail: id }))
}
export function open3d(id: string) {
  // Reveal the requested model, preserving the active thread.
  if (useAgentChatStore.getState().isOpen) useAgentChatStore.getState().toggle()
  sessionStorage.setItem('hy3d-selected', id)
  useTabStore.getState().switchTab('hy3d')
  window.dispatchEvent(new CustomEvent('hy3d-focus', { detail: id }))
}
export async function inspect(id: string, ratio?: number, thread?: string, signal?: AbortSignal) {
  const data = await readModel(id, thread)
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' })
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort = () => {}
  try {
    return await new Promise<Analysis>((resolve, reject) => {
      abort = () => reject(Error('已取消'))
      signal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => reject(Error('模型检查超时')), 120000)
      worker.onmessage = ({ data }) => {
        data.error ? reject(Error(data.error)) : resolve(data.result)
      }
      worker.onerror = (e) => {
        reject(Error(e.message || '处理器加载失败'))
      }
      worker.postMessage({ bytes: new Uint8Array(data), ratio }, [data])
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}
export async function addToStage(job: ModelJob, thread?: string) {
  const fbx = !job.files.some((x) => x.glb) && job.files.some((x) => x.type.toLowerCase() === 'fbx')
  const key = 'hy3d-director:' + job.id
  let local = localStorage.getItem(key)
  if (!local || !(await getAsset(local))) {
    const bytes = fbx
      ? buffer(await request<Uint8Array>('fbx', { id: job.id, thread }))
      : await readModel(job.id, thread)
    const asset = await putAsset({
      kind: 'model',
      name: job.name,
      ext: fbx ? 'fbx' : 'glb',
      isFbx: fbx,
      blob: new Blob([bytes]),
    })
    local = asset.id
    localStorage.setItem(key, local)
  }
  if (thread && thread !== useAgentChatStore.getState().threadId) throw Error('会话已切换')
  if (!directorBridge.isOpen()) {
    window.dispatchEvent(new Event('hy3d-leave-focus'))
    const [{ openDirectorOverlay }, { get, set }] = await Promise.all([
      import('../director-launcher'),
      import('idb-keyval'),
    ])
    const projectKey = 'hy3d-project:' + job.id
    const initial = await get<string>(projectKey)
    if (thread && thread !== useAgentChatStore.getState().threadId) throw Error('会话已切换')
    openDirectorOverlay({ initial, save: (json) => set(projectKey, json) })
  }
  const stage = await directorBridge.waitForHandle(90000)
  const existing = stage.serializeScene().models.findIndex((m) => m.modelId === local)
  if (existing >= 0) {
    const object = stage.listObjects()[existing]
    if (object) stage.selectByUuid(object.uuid)
    return { ok: true, modelId: local, objects: stage.listObjects().length, restored: true }
  }
  const ref = await openAssetUrl(local)
  if (!ref) throw Error('请重新导入模型')
  try {
    const { cloneHy3dSceneTemplate } = await import('./hy3dSceneCache')
    const prepared = fbx ? undefined : (cloneHy3dSceneTemplate(job.id) ?? undefined)
    if (prepared) {
      // The stage mutates material sides and disposes its scene on close. Give it
      // independent buffers and material instances without parsing the GLB again.
      const { Mesh } = await import('three')
      const resources = new Map()
      const own = <T extends { clone: () => T }>(value: T): T => {
        if (!resources.has(value)) resources.set(value, value.clone())
        return resources.get(value)
      }
      prepared.traverse((node) => {
        if (!(node instanceof Mesh)) return
        node.geometry = own(node.geometry)
        node.material = Array.isArray(node.material) ? node.material.map(own) : own(node.material)
        for (const mat of [node.material].flat()) {
          if (mat.map) mat.map = own(mat.map)
        }
      })
    }
    await stage.addModel(ref.url, {
      modelId: local,
      name: job.name,
      ext: ref.asset.ext,
      isFbx: ref.asset.isFbx,
      prepared,
    })
    stage.focusSelected()
    return { ok: true, modelId: local, objects: stage.listObjects().length }
  } finally {
    URL.revokeObjectURL(ref.url)
  }
}
export async function agent3d(tool: string, params: Record<string, unknown>, thread?: string) {
  if (!thread || thread !== useAgentChatStore.getState().threadId) throw Error('请在发起任务的对话操作模型')
  const id = String(params.id || '')
  if (tool === 'list_3d_models') return request('catalog')
  if (tool === 'generate_3d') {
    const { estimateOnly, ...raw } = params
    const input = checkInput(raw)
    if (estimateOnly !== false)
      return { credits: estimateCredits(input), count: input.count, model: input.model }
    const result = await request<{ jobs?: ModelJob[]; cancelled?: boolean; batch?: string }>('submit', {
      input,
      thread,
    })
    if (result.jobs?.length && thread === useAgentChatStore.getState().threadId) announce(result.jobs[0].id)
    return { ...result, jobs: result.jobs?.map(jobSummary) }
  }
  if (tool === 'import_3d_asset') {
    const job = await request<ModelJob>('import', { path: params.path, thread })
    announce(job.id)
    return jobSummary(job)
  }
  if (tool === 'list_3d_assets')
    return {
      assets: (await history3d(thread))
        .slice(0, 50)
        .map(({ id, name, status, model, created, local }) => ({ id, name, status, model, created, local })),
    }
  if (tool === 'check_3d_task') return jobSummary(await request<ModelJob>('check', { id, thread }))
  const job = (await history3d(thread)).find((x) => x.id === id)
  if (!job) throw Error('当前对话中没有此 3D 资产')
  if (tool === 'inspect_3d_asset') return inspect(id, undefined, thread)
  if (tool === 'optimize_3d_asset') {
    const { output, after } = await inspect(id, Number(params.ratio), thread)
    if (!output) throw Error('未生成副本')
    const asset = await request<ModelJob>('import', {
      name: job.name + ' · 优化',
      bytes: output,
      thread,
      sourceId: id,
    })
    announce(asset.id)
    return { asset: jobSummary(asset), after }
  }
  if (thread !== useAgentChatStore.getState().threadId) throw Error('会话已切换')
  switch (params.target) {
    case 'director':
      return addToStage(job, thread)
    case 'favorite':
      return jobSummary(await request<ModelJob>('favorite', { id, thread }))
    case 'download':
      return request('export', { id, thread, index: params.index })
    case 'preview':
      open3d(id)
      return { opened: true, id }
    default:
      throw Error('请选择 3D 目标')
  }
}
