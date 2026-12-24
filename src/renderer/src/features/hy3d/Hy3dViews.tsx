import { useState, useRef } from 'react'
import { Plus, X, Link2 } from 'lucide-react'
import { VIEWS, swapViews, type View, type Views, type ViewImage } from './hy3dOptions'
import { panelPillStyle } from './panelChrome'
import { err, request } from './api'
import { toCanvasAssetUrl } from '../agent-workspace/canvas/canvasAssetUrl'
import { useQuotaStore } from '../../stores/useQuotaStore'
import type { LibraryItem } from '../../../../shared/hy3d'
import { CanvasAnchoredPopover } from './CanvasAnchoredPopover'
import './Hy3dViews.css'

interface Props {
  single: boolean
  referenceOnly?: boolean
  slots: Views
  onChange: (next: Views) => void
  prompt: string
  onPrompt: (s: string) => void
  uploading: boolean
  setUploading: (state: boolean) => void
  warn: (text: string) => void
}
export function Hy3dViews({
  single,
  referenceOnly,
  slots,
  onChange,
  uploading,
  setUploading,
  prompt,
  onPrompt,
  warn,
}: Props) {
  const [active, setActive] = useState<View>('front')
  const [library, setLibrary] = useState<LibraryItem[]>()
  const [picker, setPicker] = useState(false)
  const [url, setUrl] = useState('')
  const platform = useQuotaStore((s) => s.billingSource === 'platform') && !referenceOnly
  const anchor = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const label = VIEWS.find(([key]) => key === active)![1]
  const latest = useRef(slots)
  latest.current = slots
  const close = () => {
    setPicker(false)
    setLibrary(undefined)
    setUrl('')
  }
  function replace(image?: ViewImage) {
    onChange({ ...latest.current, [active]: image })
    close()
    warn('')
  }
  const upload = async (f: File) => {
    if (f.size > 20 * 1024 * 1024) return warn('图片超过 20 MB')
    const previous = slots[active]
    setUploading(true)
    try {
      const path = await request<string>('reference', {
        bytes: new Uint8Array(await f.arrayBuffer()),
        name: f.name,
      })
      if (latest.current[active]?.url !== previous?.url) return warn('视角已更改，请重新选择')
      replace({ url: path, preview: toCanvasAssetUrl(path) })
    } catch (e) {
      warn(err(e))
    } finally {
      setUploading(false)
    }
  }
  const portraits = async () => {
    try {
      setLibrary(await request<LibraryItem[]>('portraits'))
      setPicker(true)
    } catch (e) {
      warn(err(e))
    }
  }
  return (
    <div ref={anchor} className="hy3d-views">
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        aria-label={label + '上传图片'}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}
      />
      {single && (
        <div className="im3-input">
          <button
            type="button"
            aria-label="添加参考图"
            title="选择本机图片、人像库或图片地址"
            className="im3-add"
            disabled={uploading}
            onClick={() => setPicker(!picker)}
          >
            <Plus size={17} />
            {slots.front ? '1/1' : '图片'}
          </button>
          {slots.front ? (
            <div className="im3-thumb">
              {slots.front.preview ? <img src={slots.front.preview} alt="正面" /> : <span>图片1</span>}
              <button type="button" aria-label="移除参考图" onClick={() => replace()}>
                <X size={12} />
              </button>
            </div>
          ) : referenceOnly ? (
            <span>添加正面参考图</span>
          ) : (
            <textarea
              aria-label="模型描述"
              rows={3}
              maxLength={1024}
              value={prompt}
              onChange={(e) => onPrompt(e.target.value)}
              placeholder="描述你想生成的 3D 模型，或添加一张参考图"
            />
          )}
        </div>
      )}
      {!single && (
        <div className="hy3d-views__grid">
          {VIEWS.map(([key, title]) => {
            const item = slots[key]
            const src = item?.preview || (item?.url?.startsWith('https:') ? item.url : '')
            return (
              <button
                type="button"
                key={key}
                aria-label={title}
                disabled={uploading}
                aria-pressed={active === key}
                onClick={() => setActive(key)}
                onDoubleClick={() => fileRef.current?.click()}
              >
                {src && !src.startsWith('asset://') ? (
                  <img src={src} alt="" draggable={false} />
                ) : item ? (
                  <span>{item.url ? '已选择' : '待就绪'}</span>
                ) : (
                  <Plus size={16} />
                )}
                <span>
                  {title}
                  {key === 'front' ? ' *' : ''}
                </span>
              </button>
            )
          })}
        </div>
      )}
      {!single && (
        <div className="hy3d-views__tools">
          <strong>{label}</strong>
          <button style={panelPillStyle()} disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? '准备图片…' : '本地上传'}
          </button>
          <button
            style={panelPillStyle({ disabled: !platform })}
            disabled={!platform}
            title={platform ? '选择图片' : '使用平台额度后可用'}
            hidden={referenceOnly}
            onClick={portraits}
          >
            人像库
          </button>
          <button style={panelPillStyle()} onClick={() => setPicker(!picker)}>
            <Link2 size={13} />
            引用
          </button>
          {slots[active] && (
            <>
              {
                <select
                  aria-label="调整视角"
                  value=""
                  disabled={uploading}
                  onChange={(e) => {
                    const target = e.target.value as View
                    onChange(swapViews(slots, active, target))
                    setActive(target)
                  }}
                >
                  <option value="" disabled>
                    调整视角
                  </option>
                  {VIEWS.filter(([key]) => key !== active).map(([key, title]) => (
                    <option key={key} value={key}>
                      {slots[key] ? '交换' : '移至'}
                      {title}
                    </option>
                  ))}
                </select>
              }
              <button type="button" style={panelPillStyle({})} disabled={uploading} onClick={() => replace()}>
                <X size={13} />
                移除
              </button>
            </>
          )}
          {!single && <span>正面必填，其他视角可选</span>}
        </div>
      )}
      <CanvasAnchoredPopover
        open={picker}
        anchorRef={anchor}
        onClose={close}
        style={{
          background: '#262626',
          padding: 12,
          borderRadius: 10,
          border: '1px solid #ffffff22',
          width: 304,
          maxHeight: '50vh',
          overflow: 'auto',
        }}
      >
        <div className="im3-pick">
          {library ? (
            <>
              {library.length === 0 && <p>没有可用图片</p>}
              {library.map((item) => (
                <button
                  key={item.id}
                  onClick={() => replace({ url: 'asset://' + item.id, preview: item.thumb })}
                >
                  {item.thumb && <img alt="" src={item.thumb} />}
                  {item.name}
                </button>
              ))}
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  close()
                  fileRef.current?.click()
                }}
              >
                本地上传
              </button>
              <button hidden={referenceOnly} disabled={!platform} onClick={portraits}>
                {platform ? '人像库' : '人像库 · 需使用平台额度'}
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (referenceOnly && !url.trim().startsWith('https://')) {
                    warn('请使用 HTTPS 地址')
                    return
                  }
                  if (!/^(https|asset):\/\//.test(url.trim())) {
                    warn('请输入 HTTPS 或 asset:// 地址')
                    return
                  }
                  replace({ url: url.trim(), preview: url.startsWith('https://') ? url.trim() : undefined })
                }}
              >
                <input
                  aria-label="参考图网址"
                  placeholder={referenceOnly ? 'HTTPS 图片地址' : 'HTTPS 或 asset:// 地址'}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
                <button type="submit">引用</button>
              </form>
            </>
          )}
        </div>
      </CanvasAnchoredPopover>
    </div>
  )
}
