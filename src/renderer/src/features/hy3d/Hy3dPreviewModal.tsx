// Adapted from sora-ui a54b851e. Native desktop file handling and Director Stage.
import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react'

import {
  hy3dStorageLabel,
  HY3D_SHADING_MODES,
  HY3D_VIEW_PRESETS,
  type Hy3dShadingMode,
  type Hy3dViewPreset,
} from './hy3dPreviewModel'
import type { MeshStats, Hy3dViewportHandle } from './Hy3dPreviewViewport'
import type { ModelJob } from '../../../../shared/hy3d'
import { addToStage, inspect, playOnStage } from './actions'
import { ToolPanel } from './ToolPanel'
import { Play, Pause, Bone } from 'lucide-react'
import type { Analysis } from './process'
import { err, request, downloadBlob } from './api'
import {
  Box,
  Camera,
  Check,
  Copy,
  Download,
  Focus,
  Grid2X2,
  Image,
  Layers,
  Maximize,
  Minimize,
  Orbit,
  Scan,
  SlidersHorizontal,
  Star,
  X,
  Film,
  Triangle,
  UnfoldHorizontal,
  Menu,
  Info,
  type LucideIcon,
} from 'lucide-react'
import { hasHy3dSceneTemplate } from './hy3dSceneCache'
import './Hy3dPreview.css'

const Hy3dPreviewViewport = lazy(() => import('./Hy3dPreviewViewport'))

class WebGLErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { hasError: boolean }
> {
  override state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  override render() {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}

const modes: Record<Hy3dShadingMode, LucideIcon> = {
  wireframe: Menu,
  normal: Layers,
  uv: Grid2X2,
  clay: Box,
  realistic: Image,
}
type MenuName = 'views' | 'display' | 'files' | 'mesh' | 'uv' | 'info'
export function ModelPreview({
  job,
  changed,
  reuse,
  rail,
  jobs,
  settings,
  onImage,
}: {
  job: ModelJob
  changed: (id: string) => void
  reuse: () => void
  rail: ReactNode
  jobs: ModelJob[]
  settings: () => void
  onImage: (url: string) => void
}) {
  const glb = job.local || job.files.some((f) => f.glb)
  const isFbx = !glb && job.files.some((f) => f.type.toLowerCase() === 'fbx')
  const title = job.name,
    modelUrl = glb || isFbx ? job.id : ''
  const [playing, setPlaying] = useState(false),
    [clipIndex, setClipIndex] = useState(0),
    [speed, setSpeed] = useState(1)
  const [bones, setBones] = useState(false)
  const track = useRef<HTMLInputElement>(null)
  const clock = useRef<HTMLOutputElement>(null)
  const tint = useRef(0)
  function updateTime(t: number) {
    if (track.current) track.current.value = String(t)
    if (clock.current) clock.current.value = t.toFixed(2) + 's'
  }
  function changeTint(n: number) {
    tint.current = n
    setShading('realistic')
    viewportRef.current?.adjustPbr(n)
  }
  const [analysis, setAnalysis] = useState<Analysis>()
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(!!job.saved)
  const [note, setNote] = useState(() => localStorage.getItem('hy3d-note:' + job.id) || '')
  const [working, setWorking] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    if (working) return
    setNotice('')
    setWorking(true)
    try {
      await fn()
    } catch (e) {
      setNotice(err(e))
    } finally {
      setWorking(false)
    }
  }
  const retry = () =>
    run(async () => {
      await request('check', { id: job.id })
      setError('')
      setAttempt((n) => n + 1)
    })
  const previousTransfer = useRef(job.transfer)
  useEffect(() => {
    if (error && previousTransfer.current !== job.transfer && job.transfer === 'succeeded') {
      setError('')
      setAttempt((n) => n + 1)
    }
    previousTransfer.current = job.transfer
  }, [error, job.transfer])
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState<MenuName | null>(null)
  const [stats, setStats] = useState<MeshStats>()
  const [view, setView] = useState<Hy3dViewPreset | null>(null)
  const [shading, setShading] = useState<Hy3dShadingMode>('realistic')
  const viewportRef = useRef<Hy3dViewportHandle>(null)
  const [ratio, setRatio] = useState(50)
  const [options, setOptions] = useState({ grid: true, spin: false, exposure: 1 })
  const [processing, setProcessing] = useState(false)
  const [exportError, setExportError] = useState('')
  const cancel = useRef<AbortController | null>(null)
  const overlay = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const leave = () => {
      setFocus(false)
      setMenu(null)
    }
    window.addEventListener('hy3d-leave-focus', leave)
    return () => {
      cancel.current?.abort()
      window.removeEventListener('hy3d-leave-focus', leave)
    }
  }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.getElementById('director-overlay-root'))
        return
      if (processing) cancel.current?.abort()
      else if (menu) setMenu(null)
      else if (focus) setFocus(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [menu, focus, processing])
  useEffect(() => {
    if (stats) viewportRef.current?.configure(options)
  }, [options, stats])
  useEffect(() => {
    if (stats?.clips.length) viewportRef.current?.transport(clipIndex, playing, speed)
  }, [playing, clipIndex, speed, stats])
  useEffect(() => {
    viewportRef.current?.skeleton(bones || (!!stats && !stats.triangles))
  }, [bones, stats])
  function changeView(next: Hy3dViewPreset) {
    setView(next)
    setMenu(null)
    setOptions((prev) => ({ ...prev, spin: false }))
    viewportRef.current?.setView(next)
  }
  function toggle(name: MenuName) {
    setExportError('')
    setMenu(menu === name ? null : name)
  }

  async function exportMesh(uv: boolean) {
    if (processing) return
    const controller = (cancel.current = new AbortController())
    setProcessing(true)
    setExportError('')
    try {
      let output: Uint8Array | undefined
      if (uv) {
        const { exportModel } = await import('./hy3dMeshExport')
        const result = await exportModel(viewportRef.current!.getModel(), 'uv', ratio, controller.signal)
        output = new Uint8Array(await result.blob.arrayBuffer())
      } else output = (await inspect(job.id, ratio / 100, undefined, controller.signal)).output
      if (controller.signal.aborted || !output) return
      const result = await request<ModelJob>('import', {
        bytes: output,
        sourceId: job.id,
        name: title + (uv ? ' · UV' : ' · 优化'),
      })
      changed(result.id)
    } catch (e) {
      if (!controller.signal.aborted) setExportError(err(e))
    } finally {
      setProcessing(false)
    }
  }
  const loading = modelUrl && !stats && !error && !hasHy3dSceneTemplate(modelUrl)
  const prompt = job.params?.prompt || job.tool?.prompt
  const file = job.files.find((x) => x.glb) ?? job.files[0]
  const fbx = job.files.some((f) => f.type.toLowerCase() === 'fbx')
  const info = (
    <>
      <section>
        <h3>基础信息</h3>
        {job.error && <p role="alert">{job.error}</p>}
        <div className="hp-meta">
          {!!stats?.bones && (
            <>
              <span>骨骼</span>
              {stats.bones}
            </>
          )}
          {!!stats?.clips.length && (
            <>
              <span>动作</span>
              {stats.clips.length + ' 段'}
            </>
          )}
          {job.credits != null && (
            <>
              <span>用量</span>
              {job.credits + ' credits'}
            </>
          )}
          <span>模型</span>
          {job.model}
          {job.params && (
            <>
              <span>材质</span>
              {job.params.generateType === 'Geometry'
                ? '白模'
                : (job.params.texRes || '').toUpperCase() + ' 纹理' + (job.params.enablePbr ? ' · PBR' : '')}
            </>
          )}
          {!!file?.sizeBytes && (
            <>
              <span>大小</span>
              {(file.sizeBytes / 1_000_000).toFixed(2) + ' MB'}
            </>
          )}
          <span>存储</span>
          {hy3dStorageLabel(job)}
        </div>
        <input
          aria-label="标注素材"
          placeholder="标注素材"
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => localStorage.setItem('hy3d-note:' + job.id, note)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
          }}
        />
      </section>
      {job.model === 'hy-3d-component' && (
        <section>
          <h3>拆分组件</h3>
          {job.files.map((f, i) =>
            f.glb ? (
              <button
                key={i}
                disabled={working}
                onClick={() =>
                  void run(async () => {
                    const part = await request<ModelJob>('part', { id: job.id, index: i })
                    changed(part.id)
                  })
                }
              >
                打开组件 {i + 1}
              </button>
            ) : null,
          )}
        </section>
      )}
      {prompt && (
        <section>
          <button
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(prompt)
                setNotice('已复制提示词')
              })
            }
          >
            <Copy />
            复制提示词
          </button>
          <p>{prompt}</p>
        </section>
      )}
      <section>
        <button
          disabled={working || saved || job.saved || !file?.persisted || !file.glb}
          title={file?.persisted ? '收藏到素材库' : '仅支持已转存的平台模型'}
          onClick={() =>
            void run(async () => {
              await request('favorite', { id: job.id })
              setSaved(true)
            })
          }
        >
          {saved || job.saved ? <Check /> : <Star />}
          {saved || job.saved ? '已收藏' : '收藏到素材库'}
        </button>
        <button
          className="hp-primary"
          disabled={working || (!modelUrl && !fbx)}
          onClick={() =>
            void run(async () => {
              setFocus(false)
              setMenu(null)
              if (job.tool?.model === 'hy-3d-motion' && job.tool.enableMesh === false) await playOnStage(job)
              else if (isFbx && stats?.clips.length && stats.bones) await playOnStage(job)
              else await addToStage(job)
            })
          }
        >
          <Film />
          导入导演台
        </button>
        {job.params && (
          <button onClick={reuse}>
            <Copy />
            复用参数
          </button>
        )}
      </section>
      {!!glb && (
        <section>
          <button disabled={working} onClick={() => void run(async () => setAnalysis(await inspect(job.id)))}>
            <Scan />
            检查模型
          </button>
          {analysis && (
            <div data-testid="hy3d-report">
              <p>
                错误 {analysis.report.errors}　警告 {analysis.report.warnings}
                <br />
                网格 {analysis.stats.meshes}　材质 {analysis.stats.materials}
                <br />
                贴图 {analysis.stats.textures.length}　骨骼 {analysis.stats.bones.reduce((a, b) => a + b, 0)}
                　动作 {analysis.stats.animations.length}
              </p>
              {analysis.report.messages.map((m, i) => (
                <p key={i}>{m.message}</p>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  )
  const toolsPanel = (
    <ToolPanel
      info={info}
      job={job}
      jobs={jobs}
      stats={stats}
      settings={settings}
      changed={changed}
      onTint={changeTint}
      onSkeleton={setBones}
      showBones={bones}
      onMesh={() => toggle('mesh')}
      onUV={() => toggle('uv')}
      onFiles={() => toggle('files')}
    />
  )
  const tools = (menu === 'mesh' || menu === 'uv') && (
    <div className="hp-pop hp-export">
      <h3>{menu === 'mesh' ? '拓扑减面' : 'UV 展开'}</h3>
      {menu === 'mesh' ? (
        <label>
          保留 {ratio}% 三角面
          <input
            type="range"
            min="5"
            max="100"
            step="5"
            value={ratio}
            disabled={processing}
            onChange={(e) => setRatio(+e.target.value)}
          />
        </label>
      ) : (
        <p>为静态模型生成新的 UV，导出无贴图白模。超过 2 万面的模型会先减至约 2 万面。</p>
      )}
      <p>
        {menu === 'uv' ? '仅支持单网格静态模型。' : '蒙皮及变形模型不做减面。'}在本机另存 GLB，保留原文件。
      </p>
      {exportError && <p role="alert">{exportError}</p>}
      {processing ? (
        <button onClick={() => cancel.current?.abort()}>取消处理</button>
      ) : (
        <button className="hp-primary" disabled={!stats} onClick={() => void exportMesh(menu === 'uv')}>
          {stats ? (menu === 'mesh' ? '优化为副本' : '生成 UV 副本') : '等待模型就绪'}
        </button>
      )}
    </div>
  )

  return (
    <div
      className={'hy3d-preview im3-embed' + (focus ? ' hp-focus' : '')}
      ref={overlay}
      aria-label={title}
      data-testid="hy3d-preview"
    >
      {(notice || working) && (
        <button className="im3-msg" role="status" onClick={() => setNotice('')}>
          {working ? '处理中…' : notice}
        </button>
      )}
      {focus && (
        <button className="hp-close" aria-label="退出全屏" onClick={() => setFocus(false)}>
          <X />
        </button>
      )}
      <main>
        <div
          className="hp-stage"
          onDoubleClick={(e) => {
            if (e.target instanceof HTMLCanvasElement) setFocus(!focus)
          }}
          onPointerDown={(e) => {
            if (!processing && !(e.target as Element).closest('button, .hp-pop')) setMenu(null)
          }}
        >
          {!modelUrl && (
            <div className="hp-status hp-pending">
              <Box />
              <strong>{job.name}</strong>
              {job.status === 'queued' || job.status === 'processing' ? (
                <>
                  <progress max={100} value={job.progress} />
                  <span>
                    {job.status === 'queued' ? '排队中' : '生成中'} · {job.progress}%
                  </span>
                </>
              ) : job.status === 'completed' &&
                job.files.some((f) => ['obj', 'zip'].includes(f.type.toLowerCase())) ? (
                <span>
                  该产物为 {job.files.find((f) => ['obj', 'zip'].includes(f.type.toLowerCase()))?.type.toUpperCase()}
                  ，可在下方下载，或用云端格式转换得到 GLB 后预览与导入导演台。
                </span>
              ) : (
                <span>{job.error || '没有可预览的 GLB，可从下方下载文件。'}</span>
              )}
              {job.taskId && <button onClick={retry}>刷新任务</button>}
            </div>
          )}
          {modelUrl && (
            <WebGLErrorBoundary
              key={attempt}
              fallback={
                <div className="hp-status hp-error">3D 视口不可用，请检查浏览器硬件加速。仍可下载文件。</div>
              }
            >
              <Suspense fallback={null}>
                <Hy3dPreviewViewport
                  ref={viewportRef}
                  modelUrl={modelUrl}
                  fbx={isFbx}
                  onTime={updateTime}
                  onMove={() => {
                    setView(null)
                    setOptions((prev) => (prev.spin ? { ...prev, spin: false } : prev))
                  }}
                  onLoaded={(next) => {
                    setStats(next)
                    if (next.clips.length) setPlaying(true)
                    void snapshotThumb(viewportRef.current)
                      .then(onImage)
                      .catch(() => {})
                  }}
                  onError={(reason) => {
                    setStats(undefined)
                    setError(reason)
                  }}
                />
              </Suspense>
              {loading && (
                <div
                  className="hp-cover"
                  data-testid="hy3d-preview-loading"
                  role="status"
                  aria-label="正在准备 3D 视口"
                >
                  <span />
                </div>
              )}
            </WebGLErrorBoundary>
          )}
          {error && (
            <div className="hp-status hp-error" role="alert">
              {error}
              {job.transfer === 'pending' && '。转存完成后会自动更新地址'}
              <button disabled={working} onClick={retry}>
                {working ? '刷新中…' : '重新加载'}
              </button>
            </div>
          )}
          {stats && (
            <>
              <div className="hp-stats im3-metrics">
                顶点数 {stats.vertices.toLocaleString()}
                <br />
                三角面 {stats.triangles.toLocaleString()}
              </div>
              {stats.bones > 0 && (
                <button
                  className="im3-bones"
                  title="显示骨架"
                  aria-pressed={bones}
                  onClick={() => setBones(!bones)}
                >
                  <Bone />
                  {stats.bones} 骨骼
                </button>
              )}
              {stats.clips.length > 0 && (
                <div className="im3-player">
                  <button title={playing ? '暂停动画' : '播放动画'} onClick={() => setPlaying(!playing)}>
                    {playing ? <Pause /> : <Play />}
                  </button>
                  <select
                    aria-label="动画片段"
                    value={clipIndex}
                    onChange={(e) => {
                      const i = +e.target.value
                      setClipIndex(i)
                      viewportRef.current?.transport(i, playing, speed, 0)
                      updateTime(0)
                    }}
                  >
                    {stats.clips.map((a, i) => (
                      <option key={i} value={i}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={track}
                    type="range"
                    aria-label="动画时间"
                    defaultValue={0}
                    step={0.01}
                    min={0}
                    max={stats.clips[clipIndex]?.duration || 1}
                    onChange={(e) => {
                      setPlaying(false)
                      viewportRef.current?.transport(clipIndex, false, speed, +e.target.value)
                      updateTime(+e.target.value)
                    }}
                  />
                  <output ref={clock}>0.00s</output>
                  <select aria-label="播放速度" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
                    {[0.25, 0.5, 1, 1.5, 2].map((v) => (
                      <option key={v} value={v}>
                        {v}×
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="hp-controls">
                <div className="hp-tools">
                  <button
                    title={focus ? '退出专注模式' : '全屏查看'}
                    onClick={() => {
                      setFocus(!focus)
                      setMenu(null)
                    }}
                  >
                    {focus ? <Minimize /> : <Maximize />}
                  </button>
                  <button
                    title="显示设置"
                    aria-expanded={menu === 'display'}
                    onClick={() => toggle('display')}
                  >
                    <SlidersHorizontal />
                  </button>
                  <button title="切换视角" aria-expanded={menu === 'views'} onClick={() => toggle('views')}>
                    <Scan />
                  </button>
                  <button title="重置视角" onClick={() => changeView('front')}>
                    <Focus />
                  </button>
                  <button
                    title="自动旋转"
                    aria-pressed={options.spin}
                    onClick={() => {
                      setOptions({ ...options, spin: !options.spin })
                      setView(null)
                    }}
                  >
                    <Orbit />
                  </button>
                  {menu === 'display' && (
                    <div className="hp-pop">
                      <label>
                        <input
                          type="checkbox"
                          checked={options.grid}
                          onChange={(e) => setOptions({ ...options, grid: e.target.checked })}
                        />
                        地面网格
                      </label>
                      <label>
                        曝光 {options.exposure.toFixed(1)}
                        <input
                          type="range"
                          min="0.3"
                          max="2.5"
                          step="0.1"
                          value={options.exposure}
                          onChange={(e) => setOptions({ ...options, exposure: +e.target.value })}
                        />
                      </label>
                    </div>
                  )}
                  {menu === 'views' && (
                    <div className="hp-pop hp-views">
                      {HY3D_VIEW_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          data-testid={'hy3d-view-' + p.id}
                          aria-pressed={view === p.id}
                          onClick={() => changeView(p.id)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="hp-modes">
                  {(Object.keys(modes) as Hy3dShadingMode[]).map((id) => {
                    const Icon = modes[id]
                    const label = HY3D_SHADING_MODES.find((m) => m.id === id)!.label
                    const noUV = id === 'uv' && !stats.uv
                    return (
                      <button
                        key={id}
                        title={noUV ? '模型没有 UV 坐标' : label}
                        aria-label={label}
                        disabled={noUV}
                        aria-pressed={shading === id}
                        data-testid={'hy3d-shading-' + id}
                        onClick={() => {
                          if (id === 'realistic' && tint.current) viewportRef.current?.adjustPbr(tint.current)
                          else viewportRef.current?.setShading(id)
                          setShading(id)
                        }}
                      >
                        <Icon />
                      </button>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>
        <aside>
          {toolsPanel}
          {rail}
        </aside>
      </main>
      <footer>
        {tools}
        {processing && !tools && <button onClick={() => cancel.current?.abort()}>取消处理</button>}

        {menu === 'files' && (
          <div className="hp-pop hp-files" role="group" aria-label="下载与导出">
            {(glb || isFbx) && (
              <>
                <h3>本地导出</h3>
                <div className="im3-quick-export">
                  {(['USDZ', 'STL'] as const).map((format) => (
                    <button
                      key={format}
                      disabled={working || processing}
                      aria-label={'导出 ' + format}
                      onClick={() =>
                        void run(async () => {
                          setMenu(null)
                          const { defaultPack, savePack } = await import('./pack')
                          await savePack(job, { ...defaultPack, format })
                        })
                      }
                    >
                      <Download />
                      {format}
                    </button>
                  ))}
                </div>
                <small>USDZ 用于 AR 预览，STL 只保留几何。</small>
              </>
            )}
            <h3>原始文件</h3>
            {job.files.map((f, i) => (
              <button
                key={i}
                onClick={() =>
                  void run(async () => {
                    await request('export', { id: job.id, index: i })
                    setMenu(null)
                  })
                }
              >
                {f.glb ? (job.model === 'hy-3d-component' ? 'GLB · 组件 ' + (i + 1) : 'GLB') : f.key}
                <small>{f.sizeBytes ? (f.sizeBytes / 1_000_000).toFixed(2) + ' MB' : ''}</small>
              </button>
            ))}
          </div>
        )}
        {menu === 'info' && (
          <div className="hp-pop hp-info">
            {toolsPanel}
            {rail}
          </div>
        )}
        {modelUrl && (
          <>
            <button title="拓扑减面" disabled={!glb || !stats || processing} onClick={() => toggle('mesh')}>
              <Triangle />
              <span>拓扑</span>
            </button>
            <button title="UV 展开" disabled={!stats || processing} onClick={() => toggle('uv')}>
              <UnfoldHorizontal />
              <span>UV 展开</span>
            </button>
            <button
              title="截图"
              disabled={!stats}
              onClick={() =>
                void run(async () => downloadBlob(await viewportRef.current!.snapshot(), title + '.png'))
              }
            >
              <Camera />
              <span>截图</span>
            </button>
          </>
        )}
        <button
          disabled={!job.files.length}
          title="下载"
          aria-expanded={menu === 'files'}
          onClick={() => toggle('files')}
        >
          <Download />
          <span>下载</span>
        </button>
        <button className="hp-toggle-info" title="基础信息" onClick={() => toggle('info')}>
          <Info />
        </button>
      </footer>
    </div>
  )
}
async function snapshotThumb(view: Hy3dViewportHandle | null) {
  if (!view) return ''
  const img = await createImageBitmap(await view.snapshot())
  const canvas = document.createElement('canvas')
  canvas.width = 360
  canvas.height = Math.max(1, Math.round((360 * img.height) / img.width))
  canvas.getContext('2d')!.drawImage(img, 0, 0, 360, canvas.height)
  img.close()
  return canvas.toDataURL('image/jpeg', 0.82)
}
