import { useEffect, useState, type ReactNode } from 'react'
import {
  Bone,
  Box,
  Palette,
  PersonStanding,
  Package,
  Info,
  KeyRound,
  X,
  Download,
  RotateCcw,
} from 'lucide-react'
import {
  motionPresets,
  rigMaxBytes,
  rigCopyTarget,
  toolNames,
  validateTool,
  validatePlatformTool,
  estimatePlatformToolCredits,
  isPlatformTool,
  type StudioTool,
  type ToolInput,
} from '../../../../shared/hy3dMotion'
import { VIEWS, type ModelJob } from '../../../../shared/hy3d'
import { Hy3dViews } from './Hy3dViews'
import { type Views } from './hy3dOptions'
import { err, request, readModel } from './api'
import type { MeshStats } from './Hy3dPreviewViewport'
import type { PackOptions } from './pack'
import { addToStage, playOnStage, prepareRigCopy } from './actions'
import { RefEnhance } from './RefEnhance'
import { toRenderableUri } from '../file-explorer/uri'
import { useQuotaStore } from '../../stores/useQuotaStore'

type HubState = { configured: boolean; environment: boolean; sessionOnly: boolean }
export function HubSettings({ close }: { close: () => void }) {
  const [hub, setHub] = useState<HubState>(),
    [key, setKey] = useState(''),
    [error, warn] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    request<HubState>('hubState')
      .then(setHub)
      .catch((e) => warn(err(e)))
  }, [])
  async function save(input: string) {
    setBusy(true)
    try {
      const state = await request<HubState>('configureHub', { input })
      setHub(state)
      setKey('')
      if (state.sessionOnly) warn('系统加密存储不可用，密钥仅本次运行生效。')
      else close()
    } catch (e) {
      warn(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="im3-modal im3-settings" onClick={close}>
      <div role="dialog" aria-label="腾讯配置" className="im3-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="im3-hrow">
          <strong>腾讯 TokenHub</strong>
          <button aria-label="关闭配置" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <p>云端绑骨、动作、材质、减面、UV 和格式转换使用腾讯独立计费。基础生成继续使用当前 Miau 计费来源。</p>
        {hub?.environment ? (
          <p>已使用环境变量 HUNYUAN_TOKENHUB_API_KEY</p>
        ) : (
          <>
            <label>
              API Key {hub?.configured ? ' · 已配置' : ''}
              <input
                type="password"
                aria-label="腾讯 API Key"
                autoComplete="off"
                placeholder="仅在本机配置，勿发至聊天"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <div className="im3-hrow">
              {hub?.configured && (
                <button disabled={busy} onClick={() => void save('')}>
                  清除配置
                </button>
              )}
              <button className="im3-accent" disabled={!key.trim() || busy} onClick={() => void save(key)}>
                加密保存
              </button>
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  )
}

const tabs = [
  ['info', '信息', Info],
  ['geo', '几何', Box],
  ['texture', '材质', Palette],
  ['rig', '绑骨', Bone],
  ['motion', '动画', PersonStanding],
  ['pack', '打包', Package],
] as const
type Tab = (typeof tabs)[number][0]
type Props = {
  job?: ModelJob
  jobs: ModelJob[]
  stats?: MeshStats
  initial?: Tab
  info?: ReactNode
  changed: (id: string) => void
  settings: () => void
  onTint?: (n: number) => void
  onSkeleton?: (v: boolean) => void
  showBones?: boolean
  onMesh?: () => void
  onUV?: () => void
  onFiles?: () => void
}
const defaultModels: Record<Tab, StudioTool> = {
  info: 'hy-3d-rigging',
  rig: 'hy-3d-rigging',
  motion: 'hy-3d-motion',
  texture: 'hy-3d-texture-3.6',
  geo: 'hy-3d-polygen-mesh-3.0',
  pack: 'hy-3d-format',
}
const packFormats = ['OBJ', 'FBX', 'GLB', 'USDZ', 'STL', '3MF'] as const
const geoModels: StudioTool[] = [
  'hy-3d-polygen-mesh-3.0',
  'hy-3d-polygen-flash-mesh-3.0',
  'hy-3d-polygen-mesh',
  'hy-3d-component',
  'hy-3d-retopology',
  'hy-3d-uv',
  'hy-3d-uv-3.0',
  'hy-3d-uv-4.0',
]
const textureModels: StudioTool[] = ['hy-3d-texture-3.6', 'hy-3d-texture-3.6-flash', 'hy-3d-texture']
export function ToolPanel({
  job,
  jobs,
  stats,
  initial = 'info',
  info,
  changed,
  settings,
  onTint,
  onSkeleton,
  showBones,
  onMesh,
  onUV,
  onFiles,
}: Props) {
  const platform = useQuotaStore((s) => s.billingSource) === 'platform'
  const [tab, setTab] = useState<Tab>(initial)
  const [rigCopy, setRigCopy] = useState<{ asset: ModelJob; repaired: number }>()
  const [geo, setGeo] = useState<StudioTool>(defaultModels.geo)
  const [tex, setTex] = useState<StudioTool>(defaultModels.texture)
  const [human, setHuman] = useState(true),
    [preset, setPreset] = useState(0),
    [duration, setDuration] = useState(5),
    [motion, setMotion] = useState('')
  const [skin, setSkin] = useState(true),
    [auto, setAuto] = useState(false),
    [rewrite, setRewrite] = useState(false),
    [retarget, setRetarget] = useState('')
  const [faces, setFaces] = useState(20000),
    [quad, setQuad] = useState(false),
    [preserve, setPreserve] = useState(true),
    [smooth, setSmooth] = useState(false)
  const [postProcess, setPostProcess] = useState(false),
    [ascii, setAscii] = useState(false)
  const [level, setLevel] = useState<ToolInput['faceLevel']>('medium')
  const [pbr, setPbr] = useState(true),
    [keep, setKeep] = useState(false),
    [seam, setSeam] = useState(false),
    [rma, setRma] = useState(false),
    [bake, setBake] = useState(false)
  const [ao, setAo] = useState(0),
    [res, setRes] = useState<NonNullable<ToolInput['resolution']>>('4k'),
    [texFmt, setTexFmt] = useState<ToolInput['textureFormat']>('jpeg')
  const [tint, setTint] = useState(0),
    [slots, setSlots] = useState<Views>({}),
    [uploading, setUploading] = useState(false),
    [multi, setMulti] = useState(false)
  const [format, setFormat] = useState<(typeof packFormats)[number]>('GLB'),
    [base, setBase] = useState(true),
    [lod, setLod] = useState(false),
    [ratio, setRatio] = useState(0.5)
  const [simulation, setSimulation] = useState(false)
  const [highPoly, setHighPoly] = useState(false)
  const [high, setHigh] = useState(false),
    [material, setMaterial] = useState<PackOptions['material']>('PBR'),
    [limit, setLimit] = useState(0)
  const [busy, setBusy] = useState(false),
    [error, warn] = useState(''),
    [hub, setHub] = useState<HubState>()
  const [service, setService] = useState(false),
    [target, setTarget] = useState<NonNullable<ToolInput['format']>>('FBX')
  const [sourceUrl, setSourceUrl] = useState('')
  useEffect(() => {
    const refresh = () =>
      request<HubState>('hubState')
        .then(setHub)
        .catch((e) => warn(err(e)))
    void refresh()
    window.addEventListener('hy3d-hub', refresh)
    return () => window.removeEventListener('hy3d-hub', refresh)
  }, [])
  const geoList = geoModels.filter((x) => !platform || isPlatformTool(x))
  const texList = textureModels.filter((x) => !platform || isPlatformTool(x))
  useEffect(() => {
    if (!platform) return
    if (!isPlatformTool(geo)) setGeo(defaultModels.geo)
    if (!isPlatformTool(tex)) setTex(defaultModels.texture)
    setSourceUrl('')
    setAscii(false)
  }, [platform])
  const model = tab === 'geo' ? geo : tab === 'texture' ? tex : defaultModels[tab]
  const uv = model.startsWith('hy-3d-uv'),
    classic = tex === 'hy-3d-texture'
  const glb = job?.files.some((f) => f.glb)
  const parent =
    job &&
    (/优化|减面|拓扑/.test(job.name) || job.model.includes('polygen') || job.model.includes('retopology'))
      ? jobs.find((j) => job.sourceId === j.id && j.files.some((f) => f.glb))
      : undefined
  const source = high && parent ? parent : job
  const rigSource = rigCopy?.asset ?? job
  const rigFile =
    rigSource?.files.find((f) => f.glb) ?? rigSource?.files.find((f) => f.type.toLowerCase() === 'fbx')
  const rigBytes = rigFile?.sizeBytes ?? 0
  const oversize = tab === 'rig' && !sourceUrl.trim() && rigBytes > rigMaxBytes
  const fileIndex = source?.files.findIndex((f) => f.type.toLowerCase() === 'fbx') ?? -1
  const versions = jobs.filter(
    (j) => j.sourceId === (job?.sourceId ?? job?.id) && j.model.startsWith('hy-3d-texture'),
  )
  const ready =
    job?.status === 'completed' &&
    job.files.some((f) => f.glb || ['fbx', 'obj', 'zip'].includes(f.type.toLowerCase()))
  const platformCredits = platform
    ? estimatePlatformToolCredits({
        model,
        resolution: tab === 'texture' ? res : undefined,
        postProcess: tab === 'geo' && model === 'hy-3d-component' ? postProcess : undefined,
      })
    : null
  async function run(fn: () => Promise<unknown>) {
    if (busy || uploading) return
    setBusy(true)
    warn('')
    try {
      await fn()
    } catch (e) {
      warn(err(e))
    } finally {
      setBusy(false)
    }
  }
  function collect(): ToolInput {
    if (tab === 'motion')
      return {
        model,
        prompt: motion,
        duration,
        autoDuration: auto,
        enableMesh: skin,
        rewrite,
        ...(platform ? {} : { retargetUrl: retarget.trim() || undefined }),
      }
    const baseInput: ToolInput = {
      model,
      ...(!platform && sourceUrl.trim()
        ? { sourceUrl: sourceUrl.trim() }
        : { sourceId: tab === 'pack' ? source?.id : tab === 'rig' ? rigSource?.id : job?.id }),
    }
    if (tab === 'rig')
      return { ...baseInput, humanoid: human, motionType: human && preset ? preset : undefined }
    if (tab === 'geo') {
      if (model === 'hy-3d-component') return { ...baseInput, postProcess }
      if (uv) {
        if (!sourceUrl && stats && stats.triangles > (model === 'hy-3d-uv-3.0' ? 29999 : 30000))
          throw Error('该模型超过 UV 面数限制，请先减至 3 万面以下')
        return { ...baseInput, smoothing: smooth }
      }
      return {
        ...baseInput,
        polygonType: quad ? 'quadrilateral' : 'triangle',
        ...(model === 'hy-3d-retopology'
          ? { faceLevel: level }
          : { faces, preserveScale: preserve, ...(!platform ? { asciiFbx: ascii } : {}) }),
      }
    }
    if (tab === 'texture') {
      const views = multi
        ? VIEWS.flatMap(([k]) => (k !== 'front' && slots[k] ? [{ viewType: k, url: slots[k]!.url }] : []))
        : []
      if (multi && !views.length) throw Error('请至少增加一个其他视角')
      const detail = multi && !classic
      return {
        ...baseInput,
        reference: slots.front?.url,
        views,
        pbr,
        keepUV: keep,
        seamless: seam,
        resolution: res,
        textureFormat: texFmt,
        rma: detail && rma,
        ao: detail ? ao : 0,
        bakeLighting: detail && bake,
      }
    }
    return { ...baseInput, format: service ? target : 'FBX' }
  }
  async function submit() {
    const input = platform ? validatePlatformTool(collect()) : validateTool(collect())
    if (!platform && !hub?.configured) {
      settings()
      return
    }
    const result = await request<ModelJob & { cancelled?: boolean }>('postprocess', {
      input,
      billing: platform ? 'platform' : 'tokenhub',
    })
    if (!result.cancelled) changed(result.id)
  }
  const choose = (next: Tab) => {
    setTab(next)
    warn('')
    setSourceUrl('')
  }
  const toggle = (name: string, value: boolean, set: (b: boolean) => void, disabled = false) => (
    <label className="im3-flag">
      <input type="checkbox" checked={value} disabled={disabled} onChange={(e) => set(e.target.checked)} />
      {name}
    </label>
  )
  const selectModel = (items: StudioTool[], value: StudioTool, set: (x: StudioTool) => void) => (
    <select
      aria-label="处理模型"
      value={value}
      onChange={(e) => {
        set(e.target.value as StudioTool)
        if (e.target.value.includes('polygen'))
          setFaces(e.target.value === 'hy-3d-polygen-mesh' ? 10000 : 20000)
        if (res === '8k') setRes('4k')
      }}
    >
      {items.map((x) => (
        <option key={x} value={x}>
          {toolNames[x]}
        </option>
      ))}
    </select>
  )
  const payment = (name: string) => (
    <>
      {!platform && tab !== 'motion' && (
        <details>
          <summary>使用其他模型地址</summary>
          <input
            aria-label="模型地址"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="https://…/model.glb"
          />
        </details>
      )}
      {platform ? (
        <p>使用当前平台计费池，实际扣费以服务端结算为准；不读取腾讯 TokenHub Key。</p>
      ) : (
        <div className="im3-pay">
          <button type="button" title="腾讯配置" onClick={settings}>
            <KeyRound size={13} />
            腾讯独立计费
          </button>
          <span>{hub?.configured ? '已配置' : '待配置'}</span>
        </div>
      )}
      <button
        type="button"
        className="im3-accent"
        disabled={busy || uploading || oversize || (tab !== 'motion' && !ready && !(sourceUrl && !platform))}
        onClick={() => void run(submit)}
      >
        {busy ? '处理中…' : name}
        {platform && platformCredits != null && <span className="hy3d-generate-cost">　✦ {platformCredits}</span>}
      </button>
    </>
  )
  const rawFbx = format === 'FBX' && fileIndex >= 0
  const remote = service || (format === 'FBX' && !rawFbx)
  const picked = source?.files.some((f) => f.glb)
  const textured = format === 'GLB' || format === 'USDZ'
  const pack = async () => {
    if (remote) return submit()
    if (!source) return
    if (format === 'FBX') return request('export', { id: source.id, index: fileIndex })
    const { savePack } = await import('./pack')
    return savePack(source, {
      format,
      original: base || !picked,
      lod: lod && !!picked,
      highPoly: highPoly && !!picked,
      ratio,
      simulation: format === 'USDZ' && simulation,
      material: textured ? material : 'PBR',
      resolution: textured ? limit : 0,
    })
  }
  return (
    <div className="im3-tools">
      {job && (
        <nav aria-label="模型工具">
          {tabs.map(([id, name, Icon]) => (
            <button key={id} aria-pressed={tab === id} title={name} onClick={() => choose(id)}>
              <Icon size={16} />
              {name}
            </button>
          ))}
        </nav>
      )}
      {tab === 'info' && info}
      {tab !== 'info' && (
        <section className="im3-task" data-testid={'hy3d-' + tab}>
          <div className="im3-hrow">
            <strong>
              {
                {
                  geo: '几何与拓扑',
                  rig: '骨骼绑定',
                  motion: '动作生成',
                  texture: '材质与贴图',
                  pack: '打包导出',
                }[tab]
              }
            </strong>
            {job && (
              <button title="返回信息" onClick={() => choose('info')}>
                <X />
              </button>
            )}
          </div>
          {tab === 'rig' && (
            <>
              <div className="im3-pills">
                <button aria-pressed={human} onClick={() => setHuman(true)}>
                  人形
                </button>
                <button aria-pressed={!human} onClick={() => setHuman(false)}>
                  动物 / 非人形
                </button>
              </div>
              <p>
                {human
                  ? '单一角色，建议标准 A / T 姿。'
                  : '单一二足、四足或鸟类模型，可绑骨，不支持动作模板。'}{' '}
                腾讯绑骨接口要求 GLB 或 FBX 不超过 60 MB。
              </p>
              {!sourceUrl.trim() && !!rigFile?.sizeBytes && (
                <div className="im3-rig-size" data-over={oversize}>
                  <strong>
                    {rigCopy ? '已选绑骨副本' : '当前模型'} · {(rigFile.sizeBytes / 1000000).toFixed(2)} MB
                  </strong>
                  {rigBytes > rigCopyTarget && rigFile.glb && (
                    <>
                      <p>
                        {oversize ? '文件超过腾讯上限。' : '文件接近上限，建议先生成副本。'}
                        本地减面保留原件，不上传、不扣费。
                      </p>
                      <button
                        disabled={busy}
                        onClick={() => void run(async () => setRigCopy(await prepareRigCopy(job!)))}
                      >
                        {busy ? '正在减面与校验…' : '生成 60 MB 内的绑骨副本'}
                      </button>
                    </>
                  )}
                  {rigBytes > rigCopyTarget && !rigFile.glb && (
                    <p>请先压缩 FBX，或在「打包」中导出 GLB 再减面。</p>
                  )}
                  {rigCopy && (
                    <>
                      <p>
                        校验通过。{rigCopy.repaired ? '已修复 ' + rigCopy.repaired + ' 处法线。' : ''}
                        下方提交将使用该副本。
                      </p>
                      <div className="im3-pills">
                        <button onClick={() => changed(rigCopy.asset.id)}>预览副本</button>
                        <button onClick={() => setRigCopy(undefined)}>改用原件</button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {human && (
                <label>
                  预设动作
                  <select aria-label="预设动作" value={preset} onChange={(e) => setPreset(+e.target.value)}>
                    <option value="0">仅绑骨蒙皮</option>
                    {motionPresets.map((label, i) => (
                      <option key={i} value={i + 1}>
                        {i + 1}　{label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!!stats?.bones &&
                toggle('显示骨架 · ' + stats.bones + ' 根骨骼', !!showBones, (v) => onSkeleton?.(v))}
              {payment(human && preset ? '绑骨并应用动作' : '提交绑骨')}
            </>
          )}
          {tab === 'motion' && (
            <>
              {!!stats?.clips.length && job && (
                <button onClick={() => void run(() => playOnStage(job))}>在导演台播放首段动作</button>
              )}
              <label>
                动作描述 · {motion.length}/128
                <textarea
                  aria-label="动作描述"
                  maxLength={128}
                  rows={3}
                  value={motion}
                  onChange={(e) => setMotion(e.target.value)}
                  placeholder="人物向前走三步，停下并转身挥手"
                />
              </label>
              {toggle('根据描述匹配时长', auto, setAuto)}
              {!auto && (
                <label>
                  时长 · {duration} 秒
                  <input
                    type="range"
                    min="1"
                    max="12"
                    value={duration}
                    onChange={(e) => setDuration(+e.target.value)}
                  />
                </label>
              )}
              <div className="im3-pills">
                {toggle('带蒙皮网格', skin, setSkin)}
                {toggle('动作扩写', rewrite, setRewrite)}
              </div>
              {!platform && <label>
                重定向模型 · 可选
                <input
                  value={retarget}
                  onChange={(e) => setRetarget(e.target.value)}
                  placeholder="混元动画模板模型 HTTPS 地址"
                />
              </label>}
              <p>默认生成独立 FBX。重定向仅支持混元动画模板的兼容产物。</p>
              {payment('生成动作')}
            </>
          )}
          {tab === 'geo' && (
            <>
              <div className="im3-pills">
                <button onClick={onMesh} disabled={!glb || !stats}>
                  本地减面
                </button>
                <button onClick={onUV} disabled={!stats}>
                  本地 UV
                </button>
              </div>
              {selectModel(geoList, geo, setGeo)}
              {geo === 'hy-3d-component' ? (
                <>
                  <p>仅支持 FBX，最多 200 万面，建议小于 60 MB。拆分结果可逐个打开和下载。</p>
                  {toggle('合并后处理 · 额外 20 积分', postProcess, setPostProcess)}
                </>
              ) : uv ? (
                <>
                  {geo !== 'hy-3d-uv' && toggle('自动平滑组', smooth, setSmooth)}
                  <p>模型不超过 60 MB，建议低于 3 万三角面，组件或连通域少于 100。</p>
                </>
              ) : (
                <>
                  <div className="im3-pills">
                    <button aria-pressed={!quad} onClick={() => setQuad(false)}>
                      三角面
                    </button>
                    <button aria-pressed={quad} onClick={() => setQuad(true)}>
                      四边面
                    </button>
                  </div>
                  {geo === 'hy-3d-retopology' ? (
                    <select
                      aria-label="面数档位"
                      value={level}
                      onChange={(e) => setLevel(e.target.value as typeof level)}
                    >
                      <option value="high">高</option>
                      <option value="medium">中</option>
                      <option value="low">低</option>
                    </select>
                  ) : (
                    <>
                      <label>
                        目标三角面 · 100–{geo === 'hy-3d-polygen-mesh' ? '20,000' : '60,000'}
                        <input
                          type="number"
                          aria-label="目标面数"
                          min={100}
                          max={geo === 'hy-3d-polygen-mesh' ? 20000 : 60000}
                          value={faces || ''}
                          onChange={(e) => setFaces(+e.target.value)}
                        />
                      </label>
                      {toggle('保留原始尺寸', preserve, setPreserve)}
                      {!platform && toggle('源文件为 ASCII FBX', ascii, setAscii)}
                      <p>
                        {geo !== 'hy-3d-polygen-mesh' && '输入上限 200 万面、150 MB。'}
                        {quad ? '四边面用 FBX 或 OBJ 获取。' : ''}
                      </p>
                    </>
                  )}
                </>
              )}
              {payment(geo === 'hy-3d-component' ? '拆分组件' : uv ? '云端展开 UV' : '云端拓扑减面')}
            </>
          )}
          {tab === 'texture' && (
            <>
              {selectModel(texList, tex, setTex)}
              <div className="im3-pills">
                <button aria-pressed={!multi} onClick={() => setMulti(false)}>
                  单张参考
                </button>
                <button aria-pressed={multi} onClick={() => setMulti(true)}>
                  多视角
                </button>
              </div>
              <Hy3dViews
                key={String(multi)}
                single={!multi}
                referenceOnly
                slots={slots}
                onChange={setSlots}
                uploading={uploading}
                setUploading={setUploading}
                warn={warn}
                prompt=""
                onPrompt={() => {}}
              />
              {slots.front?.preview && (
                <RefEnhance
                  key={slots.front.url}
                  source={slots.front}
                  apply={(front) => setSlots({ ...slots, front })}
                />
              )}
              {job?.tool?.model.startsWith('hy-3d-texture') && (
                <button
                  onClick={() => {
                    const prev = job.tool!
                    setTex(prev.model)
                    setPbr(!!prev.pbr)
                    setKeep(!!prev.keepUV)
                    setSeam(!!prev.seamless)
                    setRes(prev.resolution ?? '4k')
                    setTexFmt(prev.textureFormat ?? 'jpeg')
                    setBake(!!prev.bakeLighting)
                    setAo(prev.ao ?? 0)
                    setRma(!!prev.rma)
                    setMulti(!!prev.views?.length)
                    const next: Views = {}
                    if (prev.reference)
                      next.front = { url: prev.reference, preview: toRenderableUri(prev.reference) }
                    for (const view of prev.views ?? [])
                      next[view.viewType] = { url: view.url, preview: toRenderableUri(view.url) }
                    setSlots(next)
                  }}
                >
                  复用上次材质参数
                </button>
              )}
              <div className="im3-pills">
                {toggle('PBR', pbr, setPbr)}
                {toggle('保留 UV', keep, setKeep)}
                {!classic && toggle('减少接缝', seam, setSeam)}
              </div>
              <div className="im3-pills">
                <select
                  aria-label="贴图分辨率"
                  value={res}
                  onChange={(e) => setRes(e.target.value as typeof res)}
                >
                  <option value="2k">2K</option>
                  <option value="4k">4K</option>
                  {tex === 'hy-3d-texture-3.6' && <option value="8k">8K</option>}
                </select>
                {!classic && (
                  <select
                    aria-label="贴图格式"
                    value={texFmt}
                    onChange={(e) => setTexFmt(e.target.value as typeof texFmt)}
                  >
                    {['jpeg', 'webp', 'png'].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                )}
              </div>
              {!classic && multi && (
                <>
                  <div className="im3-pills">
                    {toggle('RMA', rma, setRma)}
                    {toggle('烘焙光照', bake, setBake)}
                  </div>
                  <label>
                    环境光遮蔽 · {ao}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={ao}
                      onChange={(e) => setAo(+e.target.value)}
                    />
                  </label>
                </>
              )}
              {payment('生成材质新版本')}
              {glb && (
                <>
                  <label>
                    本地色温 · {tint}
                    <input
                      type="range"
                      min={-10}
                      max={10}
                      value={tint}
                      onChange={(e) => {
                        const next = +e.target.value
                        setTint(next)
                        onTint?.(next)
                      }}
                    />
                  </label>
                  <div className="im3-pills">
                    <button
                      onClick={() => {
                        setTint(0)
                        onTint?.(0)
                      }}
                    >
                      <RotateCcw />
                      重置
                    </button>
                    <button
                      disabled={busy || !tint}
                      onClick={() =>
                        void run(async () => {
                          if (!job) return
                          const { materialCopy } = await import('./pack')
                          const bytes = await materialCopy(
                            new Uint8Array(await readModel(job.id)),
                            tint,
                            0,
                            false,
                          )
                          changed(
                            (
                              await request<ModelJob>('import', {
                                name: job.name + ' · 调色',
                                bytes,
                                sourceId: job.id,
                              })
                            ).id,
                          )
                        })
                      }
                    >
                      保存调色副本
                    </button>
                  </div>
                </>
              )}
              {!!versions.length && (
                <details>
                  <summary>材质历史 · {versions.length}</summary>
                  {versions.map((j) => (
                    <button key={j.id} onClick={() => changed(j.id)}>
                      {j.name}
                    </button>
                  ))}
                </details>
              )}
            </>
          )}
          {tab === 'pack' && (
            <>
              <div className="im3-pills">
                <button aria-pressed={!service} onClick={() => setService(false)}>
                  本地导出
                </button>
                <button aria-pressed={service} onClick={() => setService(true)}>
                  云端转换
                </button>
              </div>
              {service ? (
                <select
                  aria-label="目标格式"
                  value={target}
                  onChange={(e) => setTarget(e.target.value as typeof target)}
                >
                  {['FBX', 'GLB', 'OBJ', 'USDZ', 'STL', 'GIF', 'MP4'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ) : (
                <>
                  <div className="im3-pills">
                    {toggle('原模', base || !picked, setBase, !picked || format === 'FBX')}
                    {toggle('LOD', lod && !!picked && format !== 'FBX', setLod, !picked || format === 'FBX')}
                    {toggle(
                      '高模',
                      highPoly && !!picked && format !== 'FBX',
                      setHighPoly,
                      !picked || format === 'FBX' || !!stats?.bones || !!stats?.clips.length,
                    )}
                    {parent && toggle('使用减面前原件', high, setHigh)}
                  </div>
                  {highPoly && picked && format !== 'FBX' && (
                    <p>高模使用一次均匀细分，面数约为原来的 4 倍，不生成新的雕刻细节。</p>
                  )}
                  {lod && picked && format !== 'FBX' && (
                    <label>
                      LOD 保留 · {Math.round(ratio * 100)}%
                      <input
                        type="range"
                        min={0.05}
                        max={0.95}
                        step={0.05}
                        value={ratio}
                        onChange={(e) => setRatio(+e.target.value)}
                      />
                    </label>
                  )}
                  <div className="im3-formats" role="group" aria-label="导出格式">
                    {packFormats.map((x) => (
                      <button
                        key={x}
                        aria-pressed={x === format}
                        onClick={() => {
                          setFormat(x)
                          if (x === 'FBX') setBase(true)
                        }}
                      >
                        {x}
                      </button>
                    ))}
                  </div>
                  {format === 'USDZ' && (
                    <>
                      {toggle('Sim-Ready · 刚体与凸包碰撞', simulation, setSimulation)}
                      {simulation && (
                        <p>整模作为单个刚体，逐网格使用凸包碰撞。使用米制，质量和密度由模拟器决定。</p>
                      )}
                    </>
                  )}
                  {textured && (
                    <>
                      <div className="im3-pills">
                        {(['Shaded', 'PBR'] as const).map((x) => (
                          <button key={x} aria-pressed={material === x} onClick={() => setMaterial(x)}>
                            {x}
                          </button>
                        ))}
                      </div>
                      <div className="im3-pills">
                        {[0, 2048, 4096, 8192].map((x) => (
                          <button key={x} aria-pressed={limit === x} onClick={() => setLimit(x)}>
                            {x ? x / 1024 + 'K' : '原尺寸'}
                          </button>
                        ))}
                      </div>
                      <p>贴图只缩小，不补造细节。PBR 保留已有材质通道。</p>
                    </>
                  )}
                  {format === 'OBJ' && <p>本地 OBJ 导出几何和 UV。需要贴图请用云端 OBJ 或原始压缩包。</p>}
                  {format === '3MF' && <p>3D 打印 · 以米转毫米导出三角网格，打印前请检查封闭性和尺寸。</p>}
                  {format === 'FBX' && !rawFbx && <p>当前产物没有 FBX，需要调用腾讯格式转换。</p>}
                </>
              )}
              {remote ? (
                payment('腾讯格式转换')
              ) : (
                <button className="im3-accent" disabled={busy || !ready} onClick={() => void run(pack)}>
                  <Download />
                  {busy
                    ? '处理中…'
                    : Number(lod) + Number(base) + Number(highPoly) > 1 && picked && format !== 'FBX'
                      ? '保存 ZIP 包'
                      : '保存 ' + format}
                </button>
              )}
              <button onClick={onFiles}>下载原始文件</button>
              {source && (
                <button disabled={busy || !ready} onClick={() => void run(() => addToStage(source))}>
                  发送到导演台
                </button>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </div>
  )
}
