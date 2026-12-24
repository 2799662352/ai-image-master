import { useRef, useState, type PointerEvent } from 'react'
import { err, request } from './api'
import { toRenderableUri } from '../file-explorer/uri'
import type { ViewImage } from './hy3dOptions'

type Point = { x: number; y: number }
const clamp = (v: number) => Math.min(1, Math.max(0, v))
function point(e: PointerEvent<HTMLDivElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
}
export function RefEnhance({ source, apply }: { source: ViewImage; apply: (image: ViewImage) => void }) {
  const [delight, setDelight] = useState(true),
    [detail, setDetail] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, warn] = useState('')
  const [area, setArea] = useState<{ left: number; top: number; width: number; height: number }>()
  const start = useRef<Point | null>(null)
  async function enhance() {
    if (busy) return
    setBusy(true)
    warn('')
    try {
      const url = await request<string>('enhanceRef', {
        path: source.url,
        input: { delight, detail, region: detail ? area : undefined },
      })
      apply({ url, preview: toRenderableUri(url) })
    } catch (e) {
      warn(err(e))
    } finally {
      setBusy(false)
    }
  }
  if (!source.preview?.startsWith('local-file:')) return <p>本地上传正面图后可选去光照与面部增强。</p>
  return (
    <details className="im3-enhance">
      <summary>正面图处理 · 去光照 / 面部增强</summary>
      <div className="im3-pills">
        <label className="im3-flag">
          <input type="checkbox" checked={delight} onChange={(e) => setDelight(e.target.checked)} />
          均衡光照
        </label>
        <label className="im3-flag">
          <input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} />
          面部增强
        </label>
      </div>
      {detail && (
        <>
          <p>在图上拖出面部范围，局部降噪和锐化。</p>
          <div
            className="im3-crop"
            onPointerDown={(e) => {
              start.current = point(e)
              e.currentTarget.setPointerCapture(e.pointerId)
              setArea(undefined)
            }}
            onPointerMove={(e) => {
              const a = start.current
              if (!a) return
              const b = point(e)
              setArea({
                left: Math.min(a.x, b.x),
                top: Math.min(a.y, b.y),
                width: Math.abs(a.x - b.x),
                height: Math.abs(a.y - b.y),
              })
            }}
            onPointerUp={() => {
              start.current = null
            }}
            onPointerCancel={() => {
              start.current = null
            }}
          >
            <img src={source.preview} draggable={false} alt="面部增强选区" />
            {area && (
              <div
                style={{
                  position: 'absolute',
                  border: '1px solid #fff',
                  background: '#bda9ff44',
                  pointerEvents: 'none',
                  left: area.left * 100 + '%',
                  top: area.top * 100 + '%',
                  width: area.width * 100 + '%',
                  height: area.height * 100 + '%',
                }}
              />
            )}
          </div>
        </>
      )}
      <button
        disabled={busy || (!detail && !delight) || (detail && !area?.width)}
        onClick={() => void enhance()}
      >
        {busy ? '处理中…' : '使用处理副本'}
      </button>
      {notice && <p role="alert">{notice}</p>}
    </details>
  )
}
