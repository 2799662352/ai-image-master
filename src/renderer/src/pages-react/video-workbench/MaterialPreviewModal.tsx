// 素材点击预览弹窗 —— 「生成视频」工作台素材堆叠(MaterialStack)的
// 图片大图 / 视频播放 / 音频播放统一入口。
//
// 解析链路与 ResultVideoPlayer / MaterialThumb 同款纪律:
//   - https / data: / blob: 直通(渲染端原生可加载);
//   - 本地**视频/音频**走流式协议(toStreamableUri → local-file://media/?p=…),
//     由主进程按 Range 分段发,整份文件不进内存、进度条能拖;
//   - 本地**图片**仍走 useResolvedMediaSrc(IPC → blob:):它要的是全保真字节,
//     且没有 Range 可言,换过去只是白改;
//   - asset://(素材库 / 人像库)查回原始地址:图片看大图、视频/音频直接播;
//     查不到才提示(多半是在另一个计费池里)。
//
// 关闭:Esc / 点遮罩 / 右上角 ✕;内容区 stopPropagation。

import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { VideoWorkbenchMaterial } from '../../../../types/videoWorkbench'
import { useResolvedMediaSrc } from '../../components/shared/media/useResolvedMediaSrc'
import { toStreamableUri } from '../../features/file-explorer/uri'
import {
  cachedAssetSourceUrl,
  extractAssetId,
  getCachedAssetPreview,
} from '../../features/video-workbench/assetPreview'
import type { MediaTokenKind } from '../../features/video-workbench/promptTokens'
import { useAssetPreviewMaterial } from './MaterialThumb'

/** https / data: / blob: —— 渲染端可直接加载,无需 IPC。 */
function isDirectSrc(src: string): boolean {
  return /^(https?:|data:|blob:)/i.test(src)
}

function Spinner() {
  return (
    <div className="flex items-center justify-center h-40" data-testid="vw-preview-loading">
      <div className="w-6 h-6 border-2 border-[#FCE300] border-t-transparent rounded-full animate-spin" />
    </div>
  )
}

function PreviewError({ reason }: { reason: string }) {
  return (
    <p data-testid="vw-preview-error" className="text-orange-400 text-xs px-4 py-8 text-center">
      ⚠ {reason}
    </p>
  )
}

/**
 * 图片大图:previewUrl(https)优先,其余源经 useResolvedMediaSrc 全保真
 * 解析;asset:// 缺 previewUrl 时先惰性查人像库列表(会话缓存)。
 */
function ImagePreviewBody({ material: raw }: { material: VideoWorkbenchMaterial }) {
  const material = useAssetPreviewMaterial(raw, true)
  const assetId = extractAssetId(material.src)
  // 素材库素材看大图用原始地址,previewUrl 往往是压过的缩略图。
  const target = assetId
    ? (cachedAssetSourceUrl(material) ?? material.previewUrl ?? '')
    : (material.previewUrl ?? material.src)
  const resolved = useResolvedMediaSrc(target, 'image', { fullFidelity: true })
  if (!target) {
    // 还没查完就先转圈,查完确实没有才报错。
    if (assetId && getCachedAssetPreview(assetId) === undefined) return <Spinner />
    return <PreviewError reason="素材库里查不到这张素材(可能在另一个计费池,或已被彻底删除)" />
  }
  if (!resolved) return <Spinner />
  return (
    <img
      src={resolved}
      alt={material.name}
      data-original-src={material.uploadedUrl ?? (target || undefined)}
      data-original-fallbacks={
        material.uploadedUrl && target && target !== material.uploadedUrl
          ? JSON.stringify([target])
          : undefined
      }
      data-original-name={material.name}
      className="block max-w-[88vw] max-h-[76vh] object-contain mx-auto"
    />
  )
}

/**
 * 本地视频/音频 → 流式协议(与 ResultVideoPlayer 同链)。
 *
 * 此前是 `useFileUrl`:整份文件经 IPC 读成 base64 再转 blob。一段成片 mp4 走这条路
 * 会直接打不开(data: URL 太大,Chromium 的 fetch 放弃),能开的也没有 Range —— 进度条
 * 拖不动,而且整份解码常驻渲染进程内存。改走 `local-file://media/?p=…` 之后由主进程
 * 按 Range 分段发,拖到哪读到哪。
 */
function LocalMediaBody({ path, kind }: { path: string; kind: 'video' | 'audio' }) {
  return <MediaElement kind={kind} src={toStreamableUri(path)} />
}

function MediaElement({ kind, src }: { kind: 'video' | 'audio'; src: string }) {
  if (kind === 'video') {
    return (
      // eslint-disable-next-line jsx-a11y/media-has-caption
      <video
        controls
        autoPlay
        preload="metadata"
        src={src}
        className="block max-w-[88vw] max-h-[76vh] bg-black mx-auto"
      />
    )
  }
  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <audio controls autoPlay src={src} className="block w-[420px] max-w-[88vw] mx-auto my-8" />
  )
}

/** 视频/音频:https/data 直通;本地路径走流式协议;asset:// 提示不可本地播放。 */
function AvPreviewBody({ kind, material: raw }: { kind: 'video' | 'audio'; material: VideoWorkbenchMaterial }) {
  const material = useAssetPreviewMaterial(raw, true)
  if (isDirectSrc(material.src)) return <MediaElement kind={kind} src={material.src} />
  const assetId = extractAssetId(material.src)
  if (assetId) {
    const source = cachedAssetSourceUrl(material)
    if (source) return <MediaElement kind={kind} src={source} />
    if (getCachedAssetPreview(assetId) === undefined) return <Spinner />
    return (
      <div className="px-4 py-6 space-y-3 text-center">
        {material.previewUrl && (
          <img
            src={material.previewUrl}
            alt={material.name}
            className="block max-w-[60vw] max-h-[50vh] object-contain mx-auto"
          />
        )}
        <PreviewError reason="素材库里查不到这条素材的播放地址(可能在另一个计费池,或已被彻底删除)" />
      </div>
    )
  }
  return <LocalMediaBody path={material.src} kind={kind} />
}

export interface MaterialPreviewModalProps {
  kind: MediaTokenKind
  material: VideoWorkbenchMaterial
  onClose: () => void
}

export function MaterialPreviewModal({ kind, material, onClose }: MaterialPreviewModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  let body: ReactNode
  if (kind === 'image') body = <ImagePreviewBody material={material} />
  else body = <AvPreviewBody kind={kind} material={material} />

  return createPortal(
    <div
      data-testid="vw-material-preview"
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${material.name}`}
      className="fixed inset-0 z-[80] bg-black/85 backdrop-blur-sm flex items-center justify-center p-6"
      onClick={onClose}
    >
      <div
        className="max-w-[92vw] max-h-[86vh] min-w-[280px] bg-[#111113] border border-[#3F3F46] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-3 py-2 border-b border-[#27272A]">
          <span className="text-white/80 text-xs truncate flex-1" title={material.name}>
            {kind === 'video' ? '🎬' : kind === 'audio' ? '🎵' : '🖼'} {material.name}
          </span>
          <button
            type="button"
            aria-label="关闭预览"
            className="text-white/40 hover:text-white px-1 shrink-0"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="overflow-auto p-2">{body}</div>
      </div>
    </div>,
    document.body,
  )
}
