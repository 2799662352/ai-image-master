import { useState } from 'react'
import { X } from 'lucide-react'
import { VIEWS, type ModelJob, STYLES } from '../../../../shared/hy3d'
import { generateNames, type HubGenerator, type ToolInput, validateTool } from '../../../../shared/hy3dMotion'
import { request, err } from './api'
import { Hy3dViews } from './Hy3dViews'
import type { Views } from './hy3dOptions'

export function TokenHubGenerate({
  close,
  settings,
  changed,
}: {
  close: () => void
  settings: () => void
  changed: (id: string) => void
}) {
  const [model, setModel] = useState<HubGenerator>('hy-3d-polygen-image')
  const [mode, select] = useState<'prompt' | 'single' | 'multi'>('single')
  const [prompt, setPrompt] = useState(''),
    [slots, setSlots] = useState<Views>({})
  const [faces, setFaces] = useState('10000'),
    [quad, setQuad] = useState(false)
  const [kind, setKind] = useState<NonNullable<ToolInput['generateType']>>('Normal')
  const [resolution, setResolution] = useState<NonNullable<ToolInput['resolution']>>('4k')
  const [fmt, setFmt] = useState<NonNullable<ToolInput['textureFormat']>>('jpeg')
  const [style, setStyle] = useState(''),
    [format, setFormat] = useState('')
  const [pbr, setPbr] = useState(false),
    [seam, setSeam] = useState(false),
    [strict, setStrict] = useState(false),
    [bake, setBake] = useState(false),
    [render, setRender] = useState(false),
    [ao, setAo] = useState(0)
  const [busy, setBusy] = useState(false),
    [error, warn] = useState('')
  const poly = model.includes('polygen'),
    oldPoly = model === 'hy-3d-polygen-image'
  const express = model === 'hy-3d-express',
    v36 = model.startsWith('hy-3d-3.6'),
    flash = model === 'hy-3d-3.6-flash'
  const mesh = kind === 'Geometry',
    low = kind === 'LowPoly',
    text = mode === 'prompt',
    multi = mode === 'multi'
  const max = poly ? (oldPoly ? 20000 : 60000) : v36 ? 2000000 : 1500000
  const min = poly ? 100 : v36 ? 1000 : 3000
  function change(next: HubGenerator) {
    setModel(next)
    select(next.includes('polygen') ? 'single' : 'prompt')
    setKind('Normal')
    setResolution('4k')
    setFaces(next.includes('polygen') ? (next.endsWith('-3.0') ? '20000' : '10000') : '')
    setFormat('')
    setStyle('')
    setStrict(false)
    setPbr(false)
    setQuad(false)
    setRender(false)
    setAo(0)
    warn('')
  }
  const toggle = (name: string, state: boolean, set: (v: boolean) => void) => (
    <label className="im3-flag">
      <input type="checkbox" checked={state} onChange={(e) => set(e.target.checked)} />
      {name}
    </label>
  )
  async function submit() {
    if (busy) return
    setBusy(true)
    warn('')
    try {
      const views = multi
        ? VIEWS.flatMap(([viewType]) =>
            viewType !== 'front' && slots[viewType] ? [{ viewType, url: slots[viewType]!.url }] : [],
          )
        : []
      if (multi && (!slots.front || !views.length)) throw Error('请选择正面图和至少一张补充图')
      const input = validateTool({
        model,
        prompt: text ? prompt.trim() || undefined : undefined,
        reference: !text ? slots.front?.url : undefined,
        views: multi ? views : undefined,
        faces: !express && !low && faces ? Number(faces) : undefined,
        polygonType: poly || low ? (quad ? 'quadrilateral' : 'triangle') : undefined,
        generateType: poly ? undefined : kind,
        format: format || undefined,
        pbr: !mesh && !poly && pbr,
        style: text && v36 && style ? style : undefined,
        resolution: v36 && !mesh ? resolution : undefined,
        textureFormat: v36 && !mesh ? fmt : undefined,
        strictFaces: flash && strict,
        renderPreview: flash && multi && mesh && render,
        seamless: v36 && !mesh && seam,
        bakeLighting: v36 && !mesh && bake,
        ao: v36 && !mesh && multi ? ao : undefined,
      })
      if (!(await request<{ configured: boolean }>('hubState')).configured) {
        settings()
        return
      }
      const next = await request<ModelJob & { cancelled?: boolean }>('postprocess', { input, billing: 'tokenhub' })
      if (!next.cancelled) {
        changed(next.id)
        close()
      }
    } catch (e) {
      warn(err(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="im3-modal" onClick={close}>
      <div
        role="dialog"
        aria-label="腾讯模型"
        className="im3-dialog im3-hub-generate"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="im3-hrow">
          <strong>腾讯 TokenHub · 生成模型</strong>
          <button onClick={close} aria-label="关闭腾讯模型">
            <X size={16} />
          </button>
        </div>
        <div className="im3-task">
          <select
            aria-label="腾讯生成模型"
            disabled={busy}
            value={model}
            onChange={(e) => change(e.target.value as HubGenerator)}
          >
            {Object.entries(generateNames).map(([id, label]) => (
              <option value={id} key={id}>
                {label}
                {id.includes('polygen') ? ' · 图生低模' : ''}
              </option>
            ))}
          </select>
          {!poly && (
            <div className="im3-pills">
              {(['prompt', 'single', 'multi'] as const).map((k) =>
                express && k === 'multi' ? null : (
                  <button
                    key={k}
                    aria-pressed={mode === k}
                    disabled={busy}
                    onClick={() => {
                      select(k)
                      if (k === 'prompt' && kind === 'Sketch') setKind('Normal')
                    }}
                  >
                    {{ prompt: '文字', single: '单图', multi: '多图' }[k]}
                  </button>
                ),
              )}
            </div>
          )}
          {text ? (
            <textarea
              rows={3}
              maxLength={1024}
              placeholder="描述要生成的 3D 模型"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          ) : (
            <Hy3dViews
              key={mode}
              referenceOnly
              single={!multi}
              slots={slots}
              onChange={setSlots}
              uploading={busy}
              setUploading={setBusy}
              warn={warn}
              prompt=""
              onPrompt={() => {}}
            />
          )}
          {!poly && (
            <label>
              模型类型
              <select
                value={kind}
                aria-label="模型类型"
                onChange={(e) => {
                  setKind(e.target.value as typeof kind)
                  setFormat('')
                }}
              >
                <option value="Normal">带纹理</option>
                <option value="Geometry">白模</option>
                {model === 'hy-3d-3.0' && <option value="LowPoly">智能低模</option>}
                {model === 'hy-3d-3.0' && !text && <option value="Sketch">草图</option>}
              </select>
            </label>
          )}
          {!express && !low && (
            <label>
              目标面数 · {min.toLocaleString()}–{max.toLocaleString()}
              <input
                aria-label="腾讯目标面数"
                type="number"
                min={min}
                max={max}
                value={faces}
                onChange={(e) => setFaces(e.target.value)}
                placeholder="自动"
              />
            </label>
          )}
          {(poly || low) && (
            <>
              <div className="im3-pills">
                <button aria-pressed={!quad} onClick={() => setQuad(false)}>
                  三角面
                </button>
                <button aria-pressed={quad} onClick={() => setQuad(true)}>
                  四边面
                </button>
              </div>
              {quad && <p>面数按等效三角面估算，原生四边面请下载 FBX 或 OBJ。</p>}
            </>
          )}
          {v36 && text && (
            <select value={style} aria-label="腾讯风格" onChange={(e) => setStyle(e.target.value)}>
              <option value="">默认风格</option>
              {STYLES.map((s, i) => (
                <option key={s} value={s}>
                  {['青花瓷', '中国风', '雕塑', '卡通', '赛博朋克'][i]}
                </option>
              ))}
            </select>
          )}
          {v36 && !mesh && (
            <div className="im3-pills">
              <select
                aria-label="腾讯纹理分辨率"
                value={resolution}
                onChange={(e) => setResolution(e.target.value as typeof resolution)}
              >
                <option value="2k">2K</option>
                <option value="4k">4K</option>
                {!flash && <option value="8k">8K</option>}
              </select>
              <select
                aria-label="贴图格式"
                value={fmt}
                onChange={(e) => setFmt(e.target.value as typeof fmt)}
              >
                {['jpeg', 'png', 'webp'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </div>
          )}
          {!poly && (
            <>
              <div className="im3-pills">
                {!mesh && toggle('PBR', pbr, setPbr)}
                {flash && toggle('严格面数', strict, setStrict)}
                {v36 && !mesh && toggle('减少接缝', seam, setSeam)}
                {v36 && !mesh && toggle('烘焙光照', bake, setBake)}
                {flash && multi && mesh && toggle('生成预览图', render, setRender)}
              </div>
              {v36 && !mesh && multi && (
                <label>
                  AO · {ao}
                  <input
                    type="range"
                    value={ao}
                    min="0"
                    max="1"
                    step=".05"
                    onChange={(e) => setAo(+e.target.value)}
                  />
                </label>
              )}
              <select aria-label="生成格式" value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="">默认格式</option>
                {[
                  'FBX',
                  'USDZ',
                  'STL',
                  ...(express || v36 ? ['GLB', ...(!mesh ? ['OBJ'] : [])] : []),
                  ...(express ? ['MP4'] : []),
                ].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </>
          )}
          <div className="im3-hrow">
            <button onClick={settings}>腾讯配置</button>
            <p>腾讯账户独立计费，每次提交一个任务</p>
          </div>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} className="im3-accent" onClick={() => void submit()}>
            {busy ? '处理中…' : poly ? '生成低模' : '提交生成'}
          </button>
        </div>
      </div>
    </div>
  )
}
