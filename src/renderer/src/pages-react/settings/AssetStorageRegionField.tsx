import { useEffect, useState } from 'react'
import {
  DEFAULT_ASSET_STORAGE_REGION,
  normalizeAssetStorageRegion,
  type AssetStorageRegion,
} from '../../../../shared/assetStorageRegion'
import { useToastStore } from '../../stores'

interface StorageOption {
  id: AssetStorageRegion
  title: string
  subtitle: string
  detail: string
}

const STORAGE_OPTIONS: readonly StorageOption[] = [
  {
    id: 'cos-cn',
    title: '国内存储桶（默认）',
    subtitle: '腾讯云 COS · 国内更快 · 含内容审核',
    detail:
      '新上传的历史图片、视频/音频中转、视频封面与插件/技能商城走国内腾讯云 COS（独立审核目录）；国内直连速度快，图片经腾讯云自动合规审核（命中违规会被自动冻结隐藏）。',
  },
  {
    id: 'r2-global',
    title: '国外存储桶',
    subtitle: 'Cloudflare R2 · 海外加速 · 无国内审核',
    detail:
      '新上传的历史图片、视频/音频中转、视频封面与插件/技能商城切至 Cloudflare R2（assets.catimation.com）；走全球边缘网络且不经国内机审冻结，适合海外网络或易被国内审核误杀的创作场景（部分国内网络直连可能略慢）。',
  },
] as const

interface CosStorageBridge {
  getAssetStorageRegion?: () => Promise<{ region?: unknown }>
  setAssetStorageRegion?: (
    region: AssetStorageRegion,
  ) => Promise<
    | { ok: true; changed: boolean; region: AssetStorageRegion }
    | { ok: false; error: string }
  >
}

function getCosStorageBridge(): CosStorageBridge | undefined {
  return (window as { electronAPI?: { cos?: CosStorageBridge } }).electronAPI?.cos
}

export function AssetStorageRegionField() {
  const addToast = useToastStore((s) => s.addToast)
  const [region, setRegion] = useState<AssetStorageRegion>(DEFAULT_ASSET_STORAGE_REGION)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    const bridge = getCosStorageBridge()
    bridge?.getAssetStorageRegion?.()
      .then((res) => {
        if (!cancelled && res) {
          setRegion(normalizeAssetStorageRegion(res.region))
        }
      })
      .catch(() => {
        // 读不到时保持默认国内线路, 不阻断设置页展示
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleSelect = async (next: AssetStorageRegion) => {
    if (saving || next === region) return
    const bridge = getCosStorageBridge()
    if (!bridge?.setAssetStorageRegion) {
      setRegion(next)
      return
    }
    setSaving(true)
    try {
      const res = await bridge.setAssetStorageRegion(next)
      if (res && res.ok) {
        setRegion(res.region)
        addToast({
          message:
            res.region === 'cos-cn'
              ? '已切换为国内存储桶（腾讯云 COS），后续上传与商城即刻生效'
              : '已切换为国外存储桶（Cloudflare R2），后续上传与商城即刻生效',
          type: 'success',
        })
      } else {
        addToast({
          message: `存储桶切换失败: ${(res as { error?: string })?.error ?? '未知错误'}`,
          type: 'error',
        })
      }
    } catch (err) {
      addToast({
        message: `存储桶切换失败: ${err instanceof Error ? err.message : String(err)}`,
        type: 'error',
      })
    } finally {
      setSaving(false)
    }
  }

  const activeOption = STORAGE_OPTIONS.find((o) => o.id === region) ?? STORAGE_OPTIONS[0]

  return (
    <div className="pt-3 border-t border-zinc-800 space-y-2.5" data-testid="asset-storage-region-field">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-zinc-200 uppercase tracking-tight">
          素材与商城存储桶线路
        </span>
        <span className="text-[11px] text-zinc-500">点击即生效 · 已有历史链接不受影响</span>
      </div>
      <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="素材与商城存储桶线路">
        {STORAGE_OPTIONS.map((opt) => {
          const isActive = opt.id === region
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={isActive}
              disabled={saving}
              onClick={() => handleSelect(opt.id)}
              className={`p-3 border-2 rounded text-left transition-all text-sm disabled:opacity-60 ${
                isActive
                  ? 'border-cyberpunk-yellow bg-cyberpunk-yellow/10 text-cyberpunk-yellow'
                  : 'border-zinc-700 bg-zinc-900 text-gray-400 hover:border-zinc-500'
              }`}
            >
              <div className="font-semibold truncate">{opt.title}</div>
              <div className="text-xs mt-1 opacity-75 truncate">{opt.subtitle}</div>
            </button>
          )
        })}
      </div>
      <div className="text-xs text-zinc-400 leading-relaxed bg-zinc-900/70 border border-zinc-800 rounded p-2.5 space-y-1">
        <div>
          <span className="text-cyberpunk-yellow font-semibold">当前生效：</span>
          {activeOption.detail}
        </div>
        <div className="text-zinc-500">
          切换说明：国内（COS）加载快但经自动内容审核；国外（R2）不经国内审核冻结、适合海外或防误杀场景。切换仅影响后续新上传内容与商城目录，已生成的历史记录保持原链接可读。
        </div>
      </div>
    </div>
  )
}
