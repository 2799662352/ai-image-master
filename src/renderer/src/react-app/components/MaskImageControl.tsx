import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Brush, Eraser, RotateCcw, Trash2, Upload, X } from 'lucide-react'
import { MASK_INPAINT_MODELS } from '../../services/api/ApiService'
import {
  NB3_MODEL_ID,
  computeNb3MaskSafeDimensions,
  type Nb3MaskSafeDimensions,
} from '../../services/api/nb3ModeRules'

interface Point {
  x: number
  y: number
}

interface Stroke {
  points: Point[]
  /** Normalized brush radius relative to min(width, height). */
  radiusRatio: number
}

interface MaskImageControlProps {
  modelKey: string
  /** First reference image URL / data URL used as canvas background for painting. */
  baseImageUrl?: string
  maskImage: string | null
  onChange: (maskDataUrl: string | null) => void
  /** 当 NB3 底图超 4.19 MP 或含透明像素时，自动替换为合规尺寸的不透明底图（确保底图与蒙版严格同尺寸） */
  onReplaceBaseImage?: (baseDataUrl: string) => void
  onNotify?: (message: string) => void
  onError?: (message: string) => void
  /** 由 NB3 工作流切换器激活「蒙版编辑」时高亮提示 */
  highlighted?: boolean
}

function inspectImageAlpha(img: HTMLImageElement): boolean {
  try {
    const sampleW = Math.min(img.naturalWidth || 0, 512)
    const sampleH = Math.min(img.naturalHeight || 0, 512)
    if (!sampleW || !sampleH) return false
    const c = document.createElement('canvas')
    c.width = sampleW
    c.height = sampleH
    const ctx = c.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(img, 0, 0, sampleW, sampleH)
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true
    }
    return false
  } catch {
    // 跨域外链图无法读像素时静默跳过，由服务端兜底校验
    return false
  }
}

function renderOpaqueResizedBase(img: HTMLImageElement, width: number, height: number): string | null {
  try {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    return c.toDataURL('image/jpeg', 0.94)
  } catch {
    return null
  }
}

/**
 * Pure helper: render painted strokes onto an offscreen canvas at the base image's
 * native resolution.
 * - For Nano Banana 3: opaque binary mask (black = keep, white = edit).
 * - For GPT Image 2.5 / 2.6: alpha cutout mask (opaque = keep, alpha=0 = edit).
 */
export function renderMaskDataUrl(
  width: number,
  height: number,
  strokes: readonly Stroke[],
  binaryMode: boolean,
): string | null {
  if (!width || !height || strokes.length === 0 || typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const minSide = Math.min(width, height)
  if (binaryMode) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, width, height)
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#ffffff'
  } else {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.strokeStyle = '#000000'
    ctx.fillStyle = '#000000'
  }

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const s of strokes) {
    if (s.points.length === 0) continue
    const brush = Math.max(8, Math.round(s.radiusRatio * minSide * 2))
    ctx.lineWidth = brush
    ctx.beginPath()
    s.points.forEach((p, idx) => {
      const px = p.x * width
      const py = p.y * height
      if (idx === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    if (s.points.length === 1) {
      const p = s.points[0]
      ctx.arc(p.x * width, p.y * height, brush / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.stroke()
    }
  }
  return canvas.toDataURL('image/png')
}

function MaskPaintModal({
  baseImageUrl,
  binaryMode,
  onClose,
  onConfirm,
}: {
  baseImageUrl: string
  binaryMode: boolean
  onClose: () => void
  onConfirm: (maskDataUrl: string, preprocessedBase?: { dataUrl: string; notice: string }) => void
}) {
  const imgRef = useRef<HTMLImageElement>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [brushPx, setBrushPx] = useState(36)
  const drawingRef = useRef<Stroke | null>(null)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [safeDim, setSafeDim] = useState<Nb3MaskSafeDimensions | null>(null)
  const [hasTransparency, setHasTransparency] = useState(false)

  const toNormPoint = useCallback((clientX: number, clientY: number): Point | null => {
    const img = imgRef.current
    if (!img) return null
    const rect = img.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    }
  }, [])

  const currentRadiusRatio = useCallback(() => {
    const img = imgRef.current
    const rect = img?.getBoundingClientRect()
    const minDim = rect ? Math.min(rect.width, rect.height) : 400
    return Math.max(0.01, Math.min(0.15, brushPx / 2 / Math.max(1, minDim)))
  }, [brushPx])

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = toNormPoint(e.clientX, e.clientY)
    if (!pt) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const stroke: Stroke = { points: [pt], radiusRatio: currentRadiusRatio() }
    drawingRef.current = stroke
    setStrokes((prev) => [...prev, stroke])
  }

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current) return
    const pt = toNormPoint(e.clientX, e.clientY)
    if (!pt) return
    drawingRef.current = {
      ...drawingRef.current,
      points: [...drawingRef.current.points, pt],
    }
    const updated = drawingRef.current
    setStrokes((prev) => [...prev.slice(0, -1), updated])
  }

  const handlePointerUp = () => {
    drawingRef.current = null
  }

  const handleSave = () => {
    const rawW = naturalSize.w || imgRef.current?.naturalWidth || 1024
    const rawH = naturalSize.h || imgRef.current?.naturalHeight || 1024
    const target = binaryMode ? computeNb3MaskSafeDimensions(rawW, rawH) : null
    const outW = target ? target.width : rawW
    const outH = target ? target.height : rawH
    const dataUrl = renderMaskDataUrl(outW, outH, strokes, binaryMode)
    if (!dataUrl) return

    let preprocessedBase: { dataUrl: string; notice: string } | undefined
    if (binaryMode && imgRef.current && (target?.needsDownscale || hasTransparency)) {
      const fixedBase = renderOpaqueResizedBase(imgRef.current, outW, outH)
      if (fixedBase) {
        const reasons: string[] = []
        if (target?.needsDownscale) reasons.push(`等比缩放至 ${outW}×${outH}（≤ 4.19 MP）`)
        if (hasTransparency) reasons.push('透明像素自动铺白转不透明')
        preprocessedBase = {
          dataUrl: fixedBase,
          notice: `已按 Google NB3 蒙版规范自动预处理底图：${reasons.join('，')}`,
        }
      }
    }
    onConfirm(dataUrl, preprocessedBase)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[75000] flex items-center justify-center bg-black/85 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="涂抹蒙版"
      data-testid="mask-paint-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col border-2 border-cyberpunk-yellow bg-zinc-950 p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-cyberpunk-yellow/80">
              // MASK_PAINTER
            </div>
            <div className="text-sm font-semibold text-white">
              涂抹需要局部重绘的区域（红色涂抹区 = 重绘，未涂抹区 = 保留）
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭蒙版编辑器"
            className="border border-zinc-700 p-1.5 text-zinc-400 hover:border-zinc-500 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border border-zinc-800 bg-zinc-900/70 px-3 py-2">
          <label className="flex items-center gap-2 font-mono text-xs text-zinc-300">
            <Brush size={13} className="text-cyberpunk-yellow" />
            画笔粗细
            <input
              type="range"
              min={12}
              max={96}
              value={brushPx}
              onChange={(e) => setBrushPx(Number(e.target.value))}
              className="w-28 accent-cyberpunk-yellow"
            />
            <span className="w-9 text-right text-cyberpunk-yellow">{brushPx}px</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={strokes.length === 0}
              onClick={() => setStrokes((s) => s.slice(0, -1))}
              className="flex items-center gap-1 border border-zinc-700 px-2.5 py-1 font-mono text-xs text-zinc-300 hover:border-zinc-500 hover:text-white disabled:opacity-40"
            >
              <RotateCcw size={12} />
              撤销
            </button>
            <button
              type="button"
              disabled={strokes.length === 0}
              onClick={() => setStrokes([])}
              className="flex items-center gap-1 border border-zinc-700 px-2.5 py-1 font-mono text-xs text-zinc-300 hover:border-zinc-500 hover:text-white disabled:opacity-40"
            >
              <Eraser size={12} />
              清空
            </button>
          </div>
        </div>

        <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden border border-zinc-800 bg-zinc-900/40 p-2">
          <div className="relative inline-block max-h-[58vh] max-w-full select-none">
            <img
              ref={imgRef}
              src={baseImageUrl}
              alt="待编辑原图"
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
                if (binaryMode && el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setSafeDim(computeNb3MaskSafeDimensions(el.naturalWidth, el.naturalHeight))
                  setHasTransparency(inspectImageAlpha(el))
                }
              }}
              className="block max-h-[58vh] max-w-full object-contain"
            />
            <svg
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
            >
              {strokes.map((s, idx) =>
                s.points.length === 1 ? (
                  <circle
                    key={idx}
                    cx={s.points[0].x * 1000}
                    cy={s.points[0].y * 1000}
                    r={s.radiusRatio * 1000}
                    fill="rgba(239, 68, 68, 0.55)"
                  />
                ) : (
                  <polyline
                    key={idx}
                    points={s.points.map((p) => `${p.x * 1000},${p.y * 1000}`).join(' ')}
                    fill="none"
                    stroke="rgba(239, 68, 68, 0.55)"
                    strokeWidth={s.radiusRatio * 2000}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ),
              )}
            </svg>
          </div>
        </div>

        {binaryMode && (safeDim?.needsDownscale || safeDim?.belowMinPixels || hasTransparency) && (
          <div
            className="mb-2.5 flex items-start gap-2 border border-amber-500/60 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-200"
            data-testid="mask-preflight-warning"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
            <div className="space-y-0.5 leading-snug">
              {safeDim?.needsDownscale && (
                <div>
                  底图 {naturalSize.w}×{naturalSize.h}（{((naturalSize.w * naturalSize.h) / 1_000_000).toFixed(2)} MP）超过 Google NB3 蒙版上限 4.19 MP，确认时将自动等比缩放底图与蒙版至 {safeDim.width}×{safeDim.height} 防止 400。
                </div>
              )}
              {safeDim?.belowMinPixels && (
                <div>
                  底图面积 {naturalSize.w}×{naturalSize.h} 低于 NB3 蒙版下限（231,361 px，约 481×481），上游可能拒收，建议先放大原图。
                </div>
              )}
              {hasTransparency && (
                <div>
                  检测到透明像素：Google NB3 蒙版编辑要求底图完全不透明，确认时将自动铺白底转为不透明底图。
                </div>
              )}
            </div>
          </div>
        )}

        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="font-mono text-[11px] text-zinc-400">
            {binaryMode
              ? '导出格式：Nano Banana 3 不透明黑白二值 PNG（白 = 编辑，黑 = 保留）'
              : '导出格式：标准 Alpha 透明 PNG 遮罩（透明 = 编辑，不透明 = 保留）'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="border border-zinc-700 px-3 py-1.5 font-mono text-xs text-zinc-300 hover:border-zinc-500 hover:text-white"
            >
              取消
            </button>
            <button
              type="button"
              disabled={strokes.length === 0}
              onClick={handleSave}
              data-testid="mask-paint-confirm"
              className="bg-cyberpunk-yellow px-4 py-1.5 font-mono text-xs font-bold text-cyberpunk-black hover:opacity-90 disabled:opacity-40"
            >
              确认蒙版
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * MaskImageControl — 生成页 / 批量页共享的蒙版局部编辑控件（仅对 MASK_INPAINT_MODELS 渲染）。
 */
export function MaskImageControl({
  modelKey,
  baseImageUrl,
  maskImage,
  onChange,
  onReplaceBaseImage,
  onNotify,
  onError,
  highlighted = false,
}: MaskImageControlProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [paintOpen, setPaintOpen] = useState(false)

  if (!MASK_INPAINT_MODELS.has(modelKey)) return null

  const isNb3 = modelKey === NB3_MODEL_ID

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.type !== 'image/png' && !file.name.toLowerCase().endsWith('.png')) {
      onError?.('蒙版图片仅支持 PNG 格式（白=编辑 / 黑=保留，或透明区域=编辑）')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') onChange(reader.result)
    }
    reader.onerror = () => onError?.('读取蒙版文件失败')
    reader.readAsDataURL(file)
  }

  return (
    <div
      className={`border-2 p-3 transition-colors ${
        highlighted
          ? 'border-cyberpunk-yellow bg-cyberpunk-yellow/5'
          : 'border-zinc-700 bg-zinc-900/60'
      }`}
      data-testid="mask-image-control"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-cyberpunk-yellow/80">
          <Brush size={12} className="text-cyberpunk-yellow/70" aria-hidden />
          {'// MASK 蒙版局部编辑（可选）'}
        </div>
        {maskImage && (
          <button
            type="button"
            onClick={() => onChange(null)}
            data-testid="mask-image-clear"
            className="flex items-center gap-1 font-mono text-[10px] text-zinc-400 hover:text-red-400"
          >
            <Trash2 size={11} />
            清除蒙版
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!baseImageUrl}
          onClick={() => setPaintOpen(true)}
          data-testid="mask-paint-open"
          title={baseImageUrl ? '在第 1 张参考图上直接涂抹重绘区域' : '请先上传至少 1 张参考原图'}
          className="flex items-center gap-1.5 border-2 border-zinc-700 bg-zinc-800 px-3 py-1.5 font-mono text-xs text-zinc-200 hover:border-cyberpunk-yellow hover:text-cyberpunk-yellow disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Brush size={13} />
          {maskImage ? '重新涂抹蒙版' : '在参考图上涂抹蒙版'}
        </button>

        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          data-testid="mask-upload-trigger"
          className="flex items-center gap-1.5 border-2 border-zinc-700 bg-zinc-800 px-3 py-1.5 font-mono text-xs text-zinc-200 hover:border-zinc-500 hover:text-white"
        >
          <Upload size={13} />
          上传蒙版 PNG
        </button>

        <input
          ref={fileRef}
          type="file"
          accept="image/png"
          onChange={handleFileChange}
          data-testid="mask-upload-input"
          className="hidden"
        />

        {maskImage && (
          <div className="flex items-center gap-2 border border-cyberpunk-yellow/50 bg-cyberpunk-yellow/10 px-2 py-1">
            <img
              src={maskImage}
              alt="蒙版预览"
              className="h-8 w-8 border border-zinc-700 bg-black object-contain"
            />
            <span className="font-mono text-[11px] text-cyberpunk-yellow">蒙版已就绪</span>
          </div>
        )}
      </div>

      <p className="mt-1.5 font-mono text-[10px] leading-snug text-zinc-400">
        {isNb3
          ? '先在下方上传 1 张参考原图，再涂抹或上传 PNG 蒙版（白色/透明 = 重绘区，黑色 = 保留区；与透明底/放大/SVG 互斥）。'
          : '先上传 1 张参考原图，再涂抹或上传透明 PNG 蒙版（透明区域 = 重绘区）。'}
      </p>

      {paintOpen && baseImageUrl && (
        <MaskPaintModal
          baseImageUrl={baseImageUrl}
          binaryMode={isNb3}
          onClose={() => setPaintOpen(false)}
          onConfirm={(url, preprocessedBase) => {
            if (preprocessedBase && onReplaceBaseImage) {
              onReplaceBaseImage(preprocessedBase.dataUrl)
              onNotify?.(preprocessedBase.notice)
            }
            onChange(url)
            setPaintOpen(false)
          }}
        />
      )}
    </div>
  )
}
