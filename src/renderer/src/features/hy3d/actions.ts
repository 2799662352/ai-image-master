import { request, readModel, buffer, history3d } from './api'
import type { Analysis } from './process'
import { rigCopyTarget } from '../../../../shared/hy3dMotion'
import { useTabStore } from '../../stores/useTabStore'
import { useAgentChatStore } from '../agent-chat/store'
import { directorBridge } from '../../components/shared/image-editors/director/directorBridge'
import {
  putAsset,
  getAsset,
  openAssetUrl,
} from '../../components/shared/image-editors/director/directorAssetStore'
import { estimateCredits, checkInput, checkPlatformInput, type ModelJob } from '../../../../shared/hy3d'
import { scope } from './api'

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
  localFbx,
  credits,
  transfer,
  saved,
}: ModelJob) {
  return {
    id,
    taskId,
    name,
    status,
    progress,
    files,
    model,
    error,
    local,
    localFbx,
    credits,
    transfer,
    saved,
  }
}
// 3D agent tools work in the background: the user's screen only moves when they asked for it.
function announce(id: string) {
  // On the 3D page the user keeps their own selection; the list refreshes by itself.
  if (useTabStore.getState().activeTab === 'hy3d') return
  sessionStorage.setItem('hy3d-selected', id)
  window.dispatchEvent(new CustomEvent('hy3d-created', { detail: id }))
}
export function open3d(id: string) {
  // Reveal the requested model, preserving the active thread.
  if (useAgentChatStore.getState().isOpen) useAgentChatStore.getState().toggle()
  sessionStorage.setItem('hy3d-selected', id)
  useTabStore.getState().switchTab('hy3d')
  window.dispatchEvent(new CustomEvent('hy3d-focus', { detail: id }))
}
export async function inspect(
  id: string,
  ratio?: number,
  thread?: string,
  signal?: AbortSignal,
  high = false,
) {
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
      worker.postMessage({ bytes: new Uint8Array(data), ratio, high }, [data])
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}
export async function addToStage(job: ModelJob, thread?: string) {
  const fbx = !job.files.some((x) => x.glb) && job.files.some((x) => x.type.toLowerCase() === 'fbx')
  if (!job.local && !fbx && !job.files.some((x) => x.glb))
    throw Error('该产物没有 GLB 或 FBX，OBJ / ZIP 请先下载或用云端格式转换后再导入导演台')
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
  if (!thread) throw Error('请在对话中操作模型')
  const id = String(params.id || '')
  if (tool === 'list_3d_tools') {
    const { toolNames, motionPresets, platformToolModels, estimatePlatformToolCredits, platformGenerateModels } =
      await import('../../../../shared/hy3dMotion')
    const wallet = scope().wallet
    return {
      billingSource: wallet === 'platform' ? 'platform' : 'own-key',
      defaultBilling: wallet === 'platform' ? 'platform' : 'tokenhub',
      tokenHub: await request('hubState'),
      tools: toolNames,
      platformTools: platformToolModels.map((model) => ({
        model,
        name: toolNames[model],
        credits: estimatePlatformToolCredits({ model }),
      })),
      platformGenerateModels,
      motionPresets: motionPresets.map((name, index) => ({ id: index + 1, name })),
    }
  }
  if (tool === 'process_3d_asset' || tool === 'generate_3d_motion') {
    const {
      validateTool,
      validatePlatformTool,
      estimatePlatformToolCredits,
      toolNames,
      isPlatformTool,
    } = await import('../../../../shared/hy3dMotion')
    const { submit, billing, ...options } = params
    // billing 未传时跟随当前 UI 钱包；platform 与 tokenhub 两条链路完全隔离。
    const resolved =
      billing === 'platform' || billing === 'tokenhub'
        ? billing
        : scope().wallet === 'platform'
          ? 'platform'
          : 'tokenhub'
    if (resolved === 'platform' && !isPlatformTool(String(options.model)))
      throw Error('平台额度仅支持 11 个后处理模型，该模型请传 billing=tokenhub')
    const input = resolved === 'platform' ? validatePlatformTool(options) : validateTool(options)
    if (tool === 'generate_3d_motion' && !['hy-3d-motion', 'hy-3d-rigging'].includes(input.model))
      throw Error('请选择绑骨或文生动作')
    if (submit !== true)
      return {
        model: input.model,
        operation: toolNames[input.model],
        billing: resolved === 'platform' ? 'platform credits' : 'Tencent TokenHub',
        billingSource: resolved,
        ...(resolved === 'platform'
          ? { credits: estimatePlatformToolCredits(input) }
          : await request<object>('hubState')),
        submitted: false,
      }
    const job = await request<ModelJob & { cancelled?: boolean }>('postprocess', {
      input,
      thread,
      billing: resolved,
    })
    if (job.cancelled) return { cancelled: true, billingSource: resolved }
    announce(job.id)
    return { ...jobSummary(job), billingSource: resolved }
  }
  if (tool === 'list_3d_models') return request('catalog')
  if (tool === 'generate_3d') {
    const { estimateOnly, billing, ...raw } = params
    const wallet =
      billing === 'platform' ? 'platform' : billing === 'own-key' ? 'own-key' : scope().wallet
    const input = wallet === 'platform' ? checkPlatformInput(raw) : checkInput(raw)
    if (estimateOnly !== false)
      return {
        credits: estimateCredits(input),
        count: input.count,
        model: input.model,
        billingSource: wallet,
      }
    const result = await request<{ jobs?: ModelJob[]; cancelled?: boolean; batch?: string }>('submit', {
      input,
      thread,
      ...(billing === 'platform' || billing === 'own-key' ? { wallet } : {}),
    })
    if (result.jobs?.length) announce(result.jobs[0].id)
    return {
      ...result,
      billingSource: wallet,
      ...(result.jobs ? { jobs: result.jobs.map(jobSummary) } : {}),
    }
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
  // Save dialogs pop over whatever the user is doing, so only the visible conversation may open one.
  const visible = thread === useAgentChatStore.getState().threadId
  if (!visible && (tool === 'pack_3d_asset' || (tool === 'place_3d_asset' && params.target === 'download')))
    throw Error('用户正在别的对话，导出会弹出保存框，请等用户回到本对话再导出')
  if (tool === 'pack_3d_asset') {
    const { savePack, defaultPack } = await import('./pack')
    const { id: _id, ...options } = params
    return savePack(job, { ...defaultPack, ...options }, thread)
  }
  if (
    (tool === 'inspect_3d_asset' || tool === 'optimize_3d_asset') &&
    !job.local &&
    !job.files.some((f) => f.glb) &&
    job.files.some((f) => ['obj', 'zip'].includes(f.type.toLowerCase()))
  )
    throw Error('OBJ / ZIP 产物没有 GLB，可先下载或用云端格式转换得到 GLB 后再检查与减面')
  if (
    tool === 'inspect_3d_asset' &&
    job.files.some((f) => f.type.toLowerCase() === 'fbx') &&
    !job.files.some((f) => f.glb)
  ) {
    const { loadHy3dScene } = await import('./loadHy3dScene')
    const root = await loadHy3dScene(id, true)
    let bones = 0,
      meshes = 0
    root.traverse((o) => {
      if (o.type === 'Bone') bones++
      if (o.type === 'Mesh' || o.type === 'SkinnedMesh') meshes++
    })
    return { bones, meshes, animations: root.animations.map((a) => ({ name: a.name, duration: a.duration })) }
  }
  if (tool === 'inspect_3d_asset') return inspect(id, undefined, thread)
  if (tool === 'optimize_3d_asset') {
    if (params.forRigging === true) {
      const { asset, repaired } = await prepareRigCopy(job, thread)
      announce(asset.id)
      return { asset: jobSummary(asset), repaired }
    }
    if (typeof params.ratio !== 'number') throw Error('请选择保留比例，或启用 forRigging')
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
  const target = params.target
  if (target === 'preview' || target === 'director' || target === 'play') {
    // An open Director Stage is already on screen, so adding to it opens nothing.
    const stageOpen = target !== 'preview' && directorBridge.isOpen()
    if (!visible || (params.focus !== true && !stageOpen)) {
      announce(id)
      return {
        opened: false,
        id,
        message:
          target === 'preview'
            ? '画面没有切换，模型在「生成 3D」列表里。用户要现在查看时传 focus=true。'
            : '导演台没有打开，模型还没有导入。用户要现在导入时传 focus=true。',
      }
    }
  }
  switch (params.target) {
    case 'part': {
      const part = await request<ModelJob>('part', { id, index: params.index, thread })
      announce(part.id)
      return jobSummary(part)
    }
    case 'director':
      return addToStage(job, thread)
    case 'play':
      return playOnStage(job, thread)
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

export async function playOnStage(job: ModelJob, thread?: string) {
  const fbx = !job.files.some((f) => f.glb) && job.files.some((f) => f.type.toLowerCase() === 'fbx')
  const { loadHy3dScene } = await import('./loadHy3dScene')
  const root = await loadHy3dScene(job.id, fbx)
  const clip = root.animations[0]
  if (!clip) throw Error('此文件没有动作片段')
  if (thread && useAgentChatStore.getState().threadId !== thread) throw Error('会话已切换')
  if (!directorBridge.isOpen()) {
    if (!root.getObjectByProperty('isSkinnedMesh', true)) throw Error('请先在导演台选中一个骨架兼容的角色')
    await addToStage(job, thread)
  }
  const stage = await directorBridge.waitForHandle()
  const names = new Set(
    stage.getBones().map((b) => b.name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')),
  )
  if (
    !stage.hasSkeleton() ||
    !clip.tracks.some((t) =>
      names.has(
        t.name
          .slice(0, t.name.lastIndexOf('.'))
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]/g, ''),
      ),
    )
  )
    throw Error('当前角色没有匹配的骨骼，请选择兼容的模型')
  const data = fbx
    ? buffer(await request<Uint8Array>('fbx', { id: job.id, thread }))
    : await readModel(job.id, thread)
  const asset = await putAsset({
    kind: 'animation',
    blob: new Blob([data]),
    name: job.name,
    ext: fbx ? 'fbx' : 'glb',
  })
  const ref = await openAssetUrl(asset.id)
  if (!ref) throw Error('无法加载动作')
  try {
    if (thread && thread !== useAgentChatStore.getState().threadId) throw Error('会话已切换')
    await stage.playAnimation(ref.url, asset.name, asset.ext, asset.id)
    return { ok: true, assetId: asset.id, duration: clip.duration }
  } finally {
    URL.revokeObjectURL(ref.url)
  }
}

// Use a decimal target for the copy so it fits both MB interpretations. Never
// start a paid task from this path. Recompute each attempt from the original.
export async function prepareRigCopy(job: ModelJob, thread?: string) {
  const size = job.files.find((f) => f.glb)?.sizeBytes
  if (!size) throw Error('请先下载 GLB 或将 FBX 转换为 GLB')
  const target = rigCopyTarget * 0.95
  let ratio = size <= rigCopyTarget ? 1 : Math.floor((target / size) * 100) / 100
  for (let attempt = 0; attempt < 4 && ratio >= 0.05; attempt++) {
    const { output, repaired } = await inspect(job.id, ratio, thread)
    if (!output) throw Error('未能生成绑骨副本')
    if (output.byteLength <= rigCopyTarget) {
      const asset = await request<ModelJob>('import', {
        name: job.name + ' · 绑骨副本',
        sourceId: job.id,
        thread,
        bytes: output,
      })
      return { asset, repaired: repaired ?? 0 }
    }
    ratio = Math.floor(((ratio * 0.9 * target) / output.byteLength) * 100) / 100
  }
  throw Error('仅减面无法达到 60 MB，请在打包中缩小贴图后重试。原件仍保留。')
}
