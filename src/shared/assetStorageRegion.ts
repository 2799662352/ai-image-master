import type { PicOperations } from '../main/services/tencent/cosThumbRules'

/**
 * 资产与商城存储线路:
 * - `cos-cn`: 国内线路(腾讯云 COS `image-master-1345773498`, 默认), 新上传文件写入
 *   隔离前缀 `image-history/cn/` 配合数据万象自动增量审核与冻结, 旧 `image-history/`
 *   存量保持私有不暴露。
 * - `r2-global`: 国外线路(Cloudflare R2 `catimation-assets` → `assets.catimation.com`),
 *   全球边缘加速且不经过国内内容审核冻结。
 */
export type AssetStorageRegion = 'cos-cn' | 'r2-global'

export const DEFAULT_ASSET_STORAGE_REGION: AssetStorageRegion = 'cos-cn'

export const COS_CN_BUCKET = 'image-master-1345773498'
export const COS_CN_REGION = 'ap-guangzhou'
export const COS_CN_ISOLATED_PREFIX = 'image-history/cn/'

export function isValidAssetStorageRegion(raw: unknown): raw is AssetStorageRegion {
  return raw === 'cos-cn' || raw === 'r2-global'
}

export function normalizeAssetStorageRegion(raw: unknown): AssetStorageRegion {
  return isValidAssetStorageRegion(raw) ? raw : DEFAULT_ASSET_STORAGE_REGION
}

/**
 * 国内 COS 桶写隔离前缀: 只对 `image-master-1345773498` 下以 `image-history/` 开头、
 * 且尚未带 `image-history/cn/` 的对象键插入 `cn/` 子目录。
 *
 * 为什么要这样做:
 * 1) SCF STS 临时票据授权范围是 `image-history/*`, `image-history/cn/*` 位于其内,
 *    无需改动云函数即可直接上传;
 * 2) 桶策略只对 `image-history/cn/*` 开放匿名 GetObject, 桶内原有 `image-history/2025..`
 *    历史存量继续保持私有(403), 彻底隔离二次封桶风险;
 * 3) 数据万象自动增量审核只需锁定 `image-history/cn/` 前缀。
 */
export function rewriteCosCnIsolatedKey(bucket: string, key: string): string {
  const clean = key.replace(/^\/+/, '')
  if (bucket !== COS_CN_BUCKET) return clean
  if (!clean.startsWith('image-history/')) return clean
  if (clean.startsWith(COS_CN_ISOLATED_PREFIX)) return clean
  return `${COS_CN_ISOLATED_PREFIX}${clean.slice('image-history/'.length)}`
}

/**
 * 同步重写数据万象 `Pic-Operations` 的目标 `fileid`, 让持久化缩略图同样落入
 * `image-history/cn/` 前缀, 与原图路径保持同目录约定。
 */
export function rewriteCosCnPicOperations(
  bucket: string,
  ops: PicOperations | undefined,
): PicOperations | undefined {
  if (!ops || bucket !== COS_CN_BUCKET) return ops
  return {
    ...ops,
    rules: ops.rules.map((rule) => ({
      ...rule,
      fileid: `/${rewriteCosCnIsolatedKey(bucket, rule.fileid)}`,
    })),
  }
}
