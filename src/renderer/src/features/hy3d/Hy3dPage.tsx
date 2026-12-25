import { useCallback, useEffect, useRef, useState, useLayoutEffect } from 'react'
import { Box, ChevronLeft, ChevronRight, Upload, Star, RotateCw, BoxSelect, X, Check } from 'lucide-react'
import { type LibraryItem, type ModelJob, terminals } from '../../../../shared/hy3d'
import { useQuotaStore } from '../../stores/useQuotaStore'
import { useAuthStore } from '../../stores/useAuthStore'
import { request, history3d, err } from './api'
import { Hy3dControlPanel, initialDraft, inputDraft, type Draft } from './Hy3dControlPanel'
import { ModelPreview } from './Hy3dPreviewModal'
import exampleUrl from './mint-camera.glb?url'
import './hy3d.css'
import { HubSettings, ToolPanel } from './ToolPanel'
import './tools.css'
import { TokenHubGenerate } from './TokenHubGenerate'

const statuses = {
  queued: '排队中',
  processing: '生成中',
  completed: '已完成',
  failed: '生成失败',
  uncertain: '待核对',
}
const thumbs = new Map<string, string>()
function remember(id: string, url: string) {
  if (!url) return
  if (thumbs.size >= 50) thumbs.delete(thumbs.keys().next().value!)
  thumbs.set(id, url)
}
function state(j: ModelJob) {
  if (j.status !== 'completed') return statuses[j.status] + (terminals(j) ? '' : ' ' + j.progress + '%')
  if (j.transfer === 'pending') return '转存中'
  if (j.transfer === 'failed') return '转存失败'
  if (j.localFbx) return '本机 FBX'
  if (j.localKind === 'obj') return '本机 OBJ'
  if (j.localKind === 'zip') return '本机 ZIP'
  return j.local ? '本机 GLB' : '已完成'
}
const drafts = new Map<string, Draft>()
export default function Hy3dPage() {
  const wallet = useQuotaStore((s) => s.billingSource),
    pool = useQuotaStore((s) => s.selectedPool)
  const user = useAuthStore((s) => s.username)
  const scopeKey = JSON.stringify([user, wallet, pool])
  const [draft, setDraft] = useState(() => drafts.get(scopeKey) ?? initialDraft())
  const [selected, setSelected] = useState(() => sessionStorage.getItem('hy3d-selected') || '')
  const [jobs, setJobs] = useState<ModelJob[]>([])
  const [hub, setHub] = useState(false)
  const [motion, setMotion] = useState(false)
  const [direct, setDirect] = useState(false)
  const [favorites, setFavorites] = useState<LibraryItem[]>()
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('')
  const [, redraw] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = root.current!,
      dock = composer.current!
    const measure = () => {
      const top = el.getBoundingClientRect().top + window.scrollY
      el.style.setProperty('--studio-top', Math.max(0, top) + 'px')
      el.style.setProperty('--studio-composer', dock.offsetHeight + 6 + 'px')
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(dock)
    const parent = document.getElementById('main-content')
    if (parent) observer.observe(parent)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])
  const file = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const lock = useRef(false)
  const change = (v: Draft) => {
    setDraft(v)
    drafts.set(scopeKey, v)
  }
  const reload = useCallback(async () => {
    const ticket = ++sequence.current
    const next = await history3d()
    if (ticket === sequence.current) {
      setJobs(next)
      // Keep the visible source and its rigging settings when a copy appears first in history.
      setSelected((id) => (next.some((j) => j.id === id) ? id : (next[0]?.id ?? id)))
    }
  }, [])
  const choose = useCallback((id: string) => {
    sessionStorage.setItem('hy3d-selected', id)
    setSelected(id)
    setNotice('')
  }, [])
  const changed = useCallback(
    (id: string) => {
      choose(id)
      void reload().catch((e) => setNotice(err(e)))
    },
    [reload, choose],
  )
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setNotice('')
    try {
      await fn()
      await reload()
    } catch (e) {
      setNotice(err(e))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  useEffect(() => {
    setJobs([])
    setDraft(drafts.get(scopeKey) ?? initialDraft())
    setFavorites(undefined)
    const refresh = () => void reload().catch((e) => setNotice(err(e)))
    const focus = (event: Event) => changed((event as CustomEvent<string>).detail)
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.im3-settings')) {
          setHub(false)
          return
        }
        setMotion(false)
        setDirect(false)
        setFavorites(undefined)
        setNotice('')
      }
    }
    refresh()
    window.addEventListener('hy3d-focus', focus)
    window.addEventListener('hy3d-created', focus)
    window.addEventListener('keydown', escape)
    const timer = setInterval(refresh, 4000)
    return () => {
      clearInterval(timer)
      sequence.current++
      window.removeEventListener('hy3d-focus', focus)
      window.removeEventListener('hy3d-created', focus)
      window.removeEventListener('keydown', escape)
    }
  }, [scopeKey, changed, reload])
  const index = Math.max(
    0,
    jobs.findIndex((j) => j.id === selected),
  )
  const item = jobs[index]
  const step = (n: number) => {
    if (jobs.length > 1) choose(jobs[(index + n + jobs.length) % jobs.length].id)
  }
  const sample = () =>
    run(async () => {
      const bytes = new Uint8Array(await (await fetch(exampleUrl)).arrayBuffer())
      choose((await request<ModelJob>('example', { bytes })).id)
    })
  const importFile = (f: File) =>
    run(async () => {
      if (!/\.(glb|fbx|obj|zip)$/i.test(f.name) || f.size > 256 * 1024 * 1024)
        throw Error('请选择 256 MB 以内的 GLB、FBX、OBJ 或 ZIP 模型')
      const job = await request<ModelJob>('import', {
        name: f.name,
        bytes: new Uint8Array(await f.arrayBuffer()),
      })
      choose(job.id)
    })
  const rail = (
    <section className="im3-history">
      <div className="im3-hrow">
        <h3>
          模型与任务 <small>{jobs.length}</small>
        </h3>
        <button
          aria-label="刷新任务"
          title="刷新任务"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (item?.taskId) await request('check', { id: item.id })
            })
          }
        >
          <RotateCw />
        </button>
      </div>
      <div className="im3-strip">
        {jobs.map((j) => (
          <button key={j.id} title={j.name} aria-pressed={j.id === item?.id} onClick={() => choose(j.id)}>
            {thumbs.get(j.id) ? <img src={thumbs.get(j.id)} alt="" /> : <Box />}
            <span>
              {j.name}
              <small>
                {state(j)}
                {j.saved ? ' · 已收藏' : ''}
              </small>
            </span>
            {j.id === item?.id && <Check />}
          </button>
        ))}
      </div>
    </section>
  )
  return (
    <div
      ref={root}
      className="im3"
      data-testid="hy3d-page"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const f = e.dataTransfer.files[0]
        if (f) void importFile(f)
      }}
    >
      <input
        type="file"
        hidden
        ref={file}
        accept=".glb,.fbx,.obj,.zip"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (f) void importFile(f)
        }}
      />
      <div className="im3-head">
        <div className="im3-brand">
          <Box />
          混元生 3D
        </div>
        {item && (
          <div className="im3-now">
            <button disabled={jobs.length < 2} aria-label="上一个模型" onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <strong title={item.name}>{item.name}</strong>
            <small>
              {index + 1} / {jobs.length}
            </small>
            <button disabled={jobs.length < 2} aria-label="下一个模型" onClick={() => step(1)}>
              <ChevronRight />
            </button>
          </div>
        )}
        <div className="im3-library">
          {wallet !== 'platform' && (
            <button onClick={() => setDirect(true)}>腾讯模型</button>
          )}
          <button onClick={() => setHub(true)}>腾讯配置</button>
          <button onClick={() => setMotion(true)}>文生动作</button>
          <button onClick={sample} disabled={busy}>
            打开示例
          </button>
          <button disabled={busy} onClick={() => file.current?.click()}>
            <Upload />
            导入模型
          </button>
          <button
            title={wallet === 'platform' ? '查看我的收藏' : '登录并选择平台额度后可用'}
            disabled={busy || wallet !== 'platform'}
            onClick={() => void run(async () => setFavorites(await request<LibraryItem[]>('favorites')))}
          >
            <Star />
            收藏
          </button>
        </div>
      </div>
      {item ? (
        <ModelPreview
          key={item.id}
          job={item}
          rail={rail}
          jobs={jobs}
          settings={() => setHub(true)}
          changed={changed}
          onImage={(url) => {
            remember(item.id, url)
            redraw((x) => x + 1)
          }}
          reuse={() => {
            if (item.params) {
              change(inputDraft(item.params))
              setNotice('已载入该版本的生成参数')
            }
          }}
        />
      ) : (
        <div className="im3-empty">
          <BoxSelect size={46} strokeWidth={1.2} />
          <strong>预览 3D 模型</strong>
          <span>在下方描述模型、选择参考图，或拖入本机 GLB / FBX / OBJ / ZIP</span>
          <button disabled={busy} onClick={sample}>
            打开薄荷相机示例
          </button>
        </div>
      )}
      <div ref={composer} className="im3-composer">
        <Hy3dControlPanel
          key={scopeKey}
          draft={draft}
          change={change}
          source={item}
          submitted={(list) => changed(list[0].id)}
        />
      </div>
      {(notice || busy) && (
        <button className="im3-msg" role="status" onClick={() => setNotice('')}>
          {busy ? '正在载入…' : notice}
          <X size={13} />
        </button>
      )}
      {direct && (
        <TokenHubGenerate close={() => setDirect(false)} settings={() => setHub(true)} changed={changed} />
      )}
      {hub && (
        <HubSettings
          close={() => {
            setHub(false)
            window.dispatchEvent(new Event('hy3d-hub'))
            void reload()
          }}
        />
      )}
      {motion && (
        <div className="im3-modal" onClick={() => setMotion(false)}>
          <div className="im3-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="im3-hrow">
              <strong>文生动作</strong>
              <button aria-label="关闭动作" onClick={() => setMotion(false)}>
                <X size={16} />
              </button>
            </div>
            <ToolPanel
              initial="motion"
              jobs={jobs}
              settings={() => setHub(true)}
              changed={(id) => {
                setMotion(false)
                changed(id)
              }}
            />
          </div>
        </div>
      )}
      {favorites && (
        <div className="im3-modal" onClick={() => setFavorites(undefined)}>
          <div className="im3-pick" role="dialog" aria-label="云端收藏" onClick={(e) => e.stopPropagation()}>
            <div className="im3-hrow">
              云端收藏
              <button aria-label="关闭" onClick={() => setFavorites(undefined)}>
                <X />
              </button>
            </div>
            {!favorites.length && <p>暂无收藏的模型</p>}
            {favorites.map((x) => (
              <button
                key={x.id}
                onClick={() =>
                  void run(async () => {
                    const next = await request<ModelJob>('openFavorite', { id: x.id })
                    setFavorites(undefined)
                    choose(next.id)
                  })
                }
              >
                {x.thumb ? <img src={x.thumb} alt="" /> : <Box />}
                {x.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
