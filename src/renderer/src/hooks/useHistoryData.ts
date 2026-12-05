/**
 * useHistoryData - React hook 桥接到 HistoryDataService (真数据源)
 * 不同于 useHistory.ts (独立 localStorage),此 hook 订阅 HistoryManager.onChange
 * 返回响应式 history items + 操作方法
 */

import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { getHistoryDataService } from '../features/history/HistoryDataService'

/**
 * 本文件显式声明 HistoryItem 字段结构,避免依赖 HistoryManager 中受 alias 解析问题影响的类型推断
 */
export interface RawHistoryItem {
  id: number | string
  prompt?: string
  model?: string
  timestamp?: string | number
  urls?: string[]
  originalUrls?: string[]
  uploading?: boolean
  r2Storage?: boolean
  ratio?: string
  type?: string
  resolution?: string
  /**
   * 写入时机: `useGenerateStore.generate` 或 `useBatchStore` 完成一次生成后,
   * 通过 `HistoryDataService.addToHistory(..., { referenceImages })` 持久化。
   * 读出来给"重新编辑"按钮用 —— 把参考图回灌到 generate 表单。
   * 老条目无此字段, 读出来是 `undefined`, UI 层用 Array.isArray 防御。
   */
  referenceImages?: string[]
  metadata?: Record<string, any>
  [key: string]: any
}

export type DonorItemStatus = 'ok-cloud' | 'ok-local' | 'uploading' | 'failed'

export interface DonorItemView extends RawHistoryItem {
  status: DonorItemStatus
  displayUrls: string[]
  /** 是否为占位/损坏/失败项 (用于渲染失败卡片) */
  isBroken: boolean
  /** 视频记录 (codex-video / .mp4 等),卡片与灯箱用 <video> 而非 <img> 渲染。 */
  isVideo: boolean
}

/**
 * 推断单条记录的状态标签
 */
function isCosUrl(url: string): boolean {
  if (url.startsWith('https://assets.catimation.com/')) return true
  return url.includes('.cos.') && url.includes('.myqcloud.com')
}

function inferStatus(item: RawHistoryItem): DonorItemStatus {
  if (item.uploading) return 'uploading'
  const urls = item.urls || []
  const hasPending = urls.some((u) => typeof u === 'string' && u.startsWith('pending:'))
  if (hasPending) return 'uploading'
  if (urls.length === 0) return 'failed'
  if (item.r2Storage) return 'ok-cloud'
  if (urls.some((u) => typeof u === 'string' && isCosUrl(u))) return 'ok-cloud'
  return 'ok-local'
}

/** URL 去掉 query/hash 后以视频扩展名结尾。 */
const VIDEO_URL_RE = /\.(mp4|webm|mov|m4v|ogv)(?:[?#]|$)/i

function isVideoItem(item: RawHistoryItem, displayUrls: string[]): boolean {
  if (item.type === 'codex-video') return true
  return displayUrls.some((u) => typeof u === 'string' && VIDEO_URL_RE.test(u))
}

function toView(item: RawHistoryItem): DonorItemView {
  const status = inferStatus(item)
  const urls = item.urls || []
  // 替换 pending: 前缀为 originalUrls 中对应的 base64 (若有) 以便预览
  const displayUrls = urls.map((u, i) => {
    if (typeof u === 'string' && u.startsWith('pending:')) {
      return item.originalUrls?.[i] || ''
    }
    return u
  }).filter(Boolean)
  const isBroken = status === 'failed' || displayUrls.length === 0
  const isVideo = isVideoItem(item, displayUrls)
  return { ...item, status, displayUrls, isBroken, isVideo }
}

export interface UseHistoryData {
  items: DonorItemView[]
  loading: boolean
  delete: (id: number | string) => Promise<boolean>
  clear: () => Promise<number>
  refresh: () => void
  stats: { total: number; cloud: number; local: number; failed: number; uploading: number }
}

export function useHistoryData(): UseHistoryData {
  const service = useMemo(() => getHistoryDataService(), [])
  const [rawItems, setRawItems] = useState<RawHistoryItem[]>(() => service.getAll() as unknown as RawHistoryItem[])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setRawItems(service.getAll() as unknown as RawHistoryItem[])
    const unsubscribe = service.onChange((history) => {
      setRawItems([...(history as unknown as RawHistoryItem[])])
    })
    return unsubscribe
  }, [service])

  const deleteItem = useCallback(async (id: number | string) => {
    setLoading(true)
    try {
      return await service.delete(id)
    } finally {
      setLoading(false)
    }
  }, [service])

  const clear = useCallback(async () => {
    setLoading(true)
    try {
      // keepCount=0 -> 全部清空
      return await service.clearOldHistory(0)
    } finally {
      setLoading(false)
    }
  }, [service])

  const refresh = useCallback(() => {
    setRawItems([...(service.getAll() as unknown as RawHistoryItem[])])
  }, [service])

  // Cache DonorItemView by id + raw object identity. Lets React.memo on
  // DonorCard actually skip work on store pushes that don't change a given
  // item: when service emits [...history], the outer array is new but the
  // inner item objects keep their references for untouched rows, so cached
  // views stay shallow-equal across renders.
  //
  // Assumption: the service uses immutable updates (replaces the item object
  // when its data changes). If a future contributor mutates items in place,
  // displays could go stale here — switch to a deep field check then.
  const viewCacheRef = useRef<Map<number | string, { raw: RawHistoryItem; view: DonorItemView }>>(
    new Map()
  )
  const items = useMemo(() => {
    const cache = viewCacheRef.current
    const seenIds = new Set<number | string>()
    const result = rawItems.map((raw) => {
      seenIds.add(raw.id)
      const cached = cache.get(raw.id)
      if (cached && cached.raw === raw) return cached.view
      const view = toView(raw)
      cache.set(raw.id, { raw, view })
      return view
    })
    for (const id of cache.keys()) {
      if (!seenIds.has(id)) cache.delete(id)
    }
    return result
  }, [rawItems])

  const stats = useMemo(() => {
    const s = { total: items.length, cloud: 0, local: 0, failed: 0, uploading: 0 }
    for (const it of items) {
      if (it.status === 'ok-cloud') s.cloud++
      else if (it.status === 'ok-local') s.local++
      else if (it.status === 'failed') s.failed++
      else if (it.status === 'uploading') s.uploading++
    }
    return s
  }, [items])

  return { items, loading, delete: deleteItem, clear, refresh, stats }
}
