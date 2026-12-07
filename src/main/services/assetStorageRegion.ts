/**
 * 主进程侧「资产存储线路」(国内 COS / 国外 R2) 持久化状态。
 *
 * 参照 `customGateway.ts` 的设计:
 * - 状态在主进程 `userData/asset-storage-region.json` 独立落盘一份(不含任何密钥),
 *   应用重启后主进程后台任务在渲染端加载前就能读到正确线路;
 * - 损坏或缺失时安全回落默认 `cos-cn`;
 * - 不 import `electron`, 便于单测直接验证。
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_ASSET_STORAGE_REGION,
  isValidAssetStorageRegion,
  normalizeAssetStorageRegion,
  type AssetStorageRegion,
} from '../../shared/assetStorageRegion'
import { writeFileAtomic } from '../utils/writeFileAtomic'

export const ASSET_STORAGE_REGION_FILE = 'asset-storage-region.json'

export type SetAssetStorageRegionResult =
  | { ok: true; changed: boolean; region: AssetStorageRegion }
  | { ok: false; error: string }

let currentRegion: AssetStorageRegion = DEFAULT_ASSET_STORAGE_REGION
let stateFile: string | null = null
let persistChain: Promise<void> = Promise.resolve()
const listeners = new Set<(next: AssetStorageRegion) => void>()

function parseStoredRegion(raw: unknown): AssetStorageRegion {
  if (!raw || typeof raw !== 'object') return DEFAULT_ASSET_STORAGE_REGION
  return normalizeAssetStorageRegion((raw as { region?: unknown }).region)
}

export function initAssetStorageRegion(userDataDir: string): void {
  stateFile = path.join(userDataDir, ASSET_STORAGE_REGION_FILE)
  try {
    currentRegion = parseStoredRegion(JSON.parse(fs.readFileSync(stateFile, 'utf8')))
  } catch {
    currentRegion = DEFAULT_ASSET_STORAGE_REGION
  }
}

export function getAssetStorageRegion(): AssetStorageRegion {
  return currentRegion
}

export function onAssetStorageRegionChange(
  listener: (next: AssetStorageRegion) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export async function setAssetStorageRegion(raw: unknown): Promise<SetAssetStorageRegionResult> {
  if (!isValidAssetStorageRegion(raw)) {
    return { ok: false, error: `不支持的存储线路: ${String(raw)}` }
  }
  const changed = raw !== currentRegion
  currentRegion = raw

  if (stateFile) {
    const target = stateFile
    const payload = Buffer.from(`${JSON.stringify({ region: raw }, null, 2)}\n`, 'utf8')
    persistChain = persistChain
      .catch(() => {})
      .then(() => writeFileAtomic(target, payload))
    try {
      await persistChain
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (changed) {
    for (const listener of listeners) {
      try {
        listener(raw)
      } catch (err) {
        console.warn('[assetStorageRegion] listener error:', err)
      }
    }
  }

  return { ok: true, changed, region: raw }
}

/** 仅单测用: 清空内存状态与落盘路径。 */
export function resetAssetStorageRegionForTests(): void {
  currentRegion = DEFAULT_ASSET_STORAGE_REGION
  stateFile = null
  persistChain = Promise.resolve()
  listeners.clear()
}
