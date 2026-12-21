import { useRef, useState, type PointerEvent, type CSSProperties } from 'react'
import { MousePointer2 } from 'lucide-react'
import type { HitArea } from '../../../../shared/agentBrowser'
import { hitTarget, targetName, targetSelection } from './targets'
import { rectOf, type Selection, type Point } from './selectionImage'

type Gesture = { pointer: number; a: Point; x: number; y: number; target?: HitArea }
function boxStyle(t: HitArea): CSSProperties {
  return { left: t.x * 100 + '%', top: t.y * 100 + '%', width: t.width * 100 + '%', height: t.height * 100 + '%' }
}

export function SelectionSurface({ agentBox, picking, image, areas, boxes, focus, ready, onLoad, onSelect, onCancel }: {
  agentBox?: string; picking?: boolean; image: string; areas: HitArea[]; boxes: Selection[]; focus?: string; ready: boolean
  onLoad: (el: HTMLImageElement | null) => void; onSelect: (s: Selection) => void; onCancel: () => void
}) {
  const surface = useRef<HTMLDivElement>(null)
  const start = useRef<Gesture | null>(null)
  const [drag, setDrag] = useState<Selection>()
  const [hover, setHover] = useState<HitArea>()
  const [index, setIndex] = useState(0)
  const [keyboard, setKeyboard] = useState(false)
  const [hint, setHint] = useState('')
  const [ratio, setRatio] = useState(1)
  const target = !drag && (keyboard ? areas[index] : hover)
  function point(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
  }
  const reset = () => { start.current = null; setDrag(undefined); setHover(undefined) }
  function pick(t?: HitArea) {
    if (!t) { setHint('这里没有可选对象，请拖动框选。'); return }
    const existing = boxes.find(b => b.target === t)
    if (existing) { onSelect(existing); return }
    if (boxes.length >= 9) { setHint('已选满 9 处，请先移除一处。'); return }
    onSelect(targetSelection(t))
  }
  return <div className="flex min-h-0 flex-1 flex-col gap-1">
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 p-2 [container-type:size]">
      <div className="relative touch-none select-none focus-visible:outline-2 focus-visible:outline-cyan-200"
        style={{ width: 'min(100cqw, ' + ratio * 100 + 'cqh)', aspectRatio: ratio,
          cursor: target ? 'pointer' : 'crosshair' }}
        data-testid="region-surface" role="group" tabIndex={0}
        ref={surface}
        aria-label={areas.length ? '选择标注目标，方向键切换，回车添加' : '拖动框选区域'}
        draggable={false} onDragStart={e => e.preventDefault()}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            if (start.current || keyboard) { reset(); setKeyboard(false) }
            else onCancel()
            return
          }
          if (!areas.length || !ready || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing || e.repeat && e.key === 'Enter') return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            pick(hover ?? areas[index])
          } else if (['ArrowDown','ArrowRight','ArrowLeft','ArrowUp'].includes(e.key)) {
            e.preventDefault()
            const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
            setIndex(i => keyboard ? (i + areas.length + (forward ? 1 : -1)) % areas.length : forward ? 0 : areas.length - 1)
            setKeyboard(true)
            setHover(undefined)
            setHint('')
          }
        }}
        onBlur={() => setKeyboard(false)}
        onPointerLeave={() => { if (!start.current) setHover(undefined) }}
        onPointerDown={e => {
          e.preventDefault()
          if (e.button || !e.isPrimary || !ready) return
          setKeyboard(false)
          setHint('')
          const a = point(e)
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = { a, x: e.clientX, y: e.clientY, pointer: e.pointerId, target: hitTarget(areas, a) }
        }}
        onPointerMove={e => {
          const g = start.current
          setKeyboard(false)
          const b = point(e)
          if (!g) { setHover(hitTarget(areas, b)); setHint(''); return }
          if (g.pointer === e.pointerId && Math.hypot(e.clientX - g.x, e.clientY - g.y) >= 4) {
            setDrag({ id: 'drag', a: g.a, b, comment: '' })
          }
        }}
        onPointerCancel={reset}
        onLostPointerCapture={reset}
        onPointerUp={e => {
          const g = start.current
          if (!g || e.pointerId !== g.pointer) return
          reset()
          if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) { pick(g.target); return }
          const selection = { id: crypto.randomUUID(), a: g.a, b: point(e), comment: '' }
          const { w, h } = rectOf(selection)
          if (boxes.length >= 9) setHint('已选满 9 处，请先移除一处。')
          else if (w <= 0.005 || h <= 0.005) setHint('选区太小，请拉大一些。')
          else onSelect(selection)
        }}>
        <img draggable={false} src={image} alt="正在标注的可见页面"
          onLoad={e => {
            setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)
            if (picking) {
              surface.current?.focus({ preventScroll: true })
              setKeyboard(true)
            }
            onLoad(e.currentTarget)
          }} className="pointer-events-none block h-full w-full" />
        {target && <span data-testid="object-hover" style={boxStyle(target)}
          className="pointer-events-none absolute rounded-sm border-2 border-dashed border-cyan-400 bg-cyan-400/10">
          <span className={'absolute z-10 w-max max-w-40 truncate rounded bg-zinc-950 px-2 py-1 text-xs text-cyan-100 ' +
            (target.height > 0.72 ? 'top-1 ' : target.y > 0.16 ? 'bottom-full mb-1 ' : 'top-full mt-1 ') +
            (target.x > 0.5 ? 'right-0' : 'left-0')}>{targetName(target)}</span>
        </span>}
        {[...boxes, ...(drag ? [drag] : [])].map((box, i) => {
          const r = rectOf(box)
          return <div key={box.id} aria-hidden
            className={'pointer-events-none absolute border-2 ' + (focus === box.id || box === drag
              ? 'border-sky-500 bg-sky-400/10 ring-1 ring-white' : 'border-sky-600')}
            style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }}>
            {agentBox === box.id && <span className="absolute right-0 top-0 inline-flex items-center rounded bg-zinc-950 px-1 py-0.5 text-xs text-cyan-100 motion-safe:animate-in">
              <MousePointer2 size={14} fill="currentColor" /> Agent
            </span>}
            <span className="absolute grid size-5 place-items-center rounded-full bg-sky-700 font-semibold text-white ring-1 ring-white"
              style={{ top: r.y > 0.09 ? -20 : -1, left: r.x > 0.06 ? -10 : -1 }}>{i + 1}</span>
          </div>
        })}
      </div>
    </div>
    <div className="flex min-h-6 items-center gap-2 text-xs" role="status">
      <span className={'min-w-0 truncate ' + (target ? 'text-cyan-200' : 'text-zinc-400')}>
        {hint || (drag ? '松开添加选区' : target ? '单击选择 · ' + targetName(target) : areas.length
          ? '单击选中对象，拖动自由框选。也可用方向键和回车。'
          : '拖动框选想修改的位置。')}
      </span>
      <span className="ml-auto shrink-0 tabular-nums text-zinc-400">{boxes.length} / 9</span>
    </div>
  </div>
}
