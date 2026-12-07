// @vitest-environment node

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COS_CN_BUCKET,
  DEFAULT_ASSET_STORAGE_REGION,
  normalizeAssetStorageRegion,
  rewriteCosCnIsolatedKey,
  rewriteCosCnPicOperations,
} from '../../../shared/assetStorageRegion'
import {
  ASSET_STORAGE_REGION_FILE,
  getAssetStorageRegion,
  initAssetStorageRegion,
  onAssetStorageRegionChange,
  resetAssetStorageRegionForTests,
  setAssetStorageRegion,
} from '../assetStorageRegion'
import { imageHistoryPicOperations } from '../tencent/cosThumbRules'

describe('assetStorageRegion', () => {
  let tmpDir: string

  beforeEach(async () => {
    resetAssetStorageRegionForTests()
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-storage-region-'))
  })

  afterEach(async () => {
    resetAssetStorageRegionForTests()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('defaults to cos-cn and falls back safely on missing or corrupt state files', async () => {
    expect(DEFAULT_ASSET_STORAGE_REGION).toBe('cos-cn')
    expect(getAssetStorageRegion()).toBe('cos-cn')

    initAssetStorageRegion(tmpDir)
    expect(getAssetStorageRegion()).toBe('cos-cn')

    await fs.writeFile(path.join(tmpDir, ASSET_STORAGE_REGION_FILE), '{not-json', 'utf8')
    initAssetStorageRegion(tmpDir)
    expect(getAssetStorageRegion()).toBe('cos-cn')

    await fs.writeFile(
      path.join(tmpDir, ASSET_STORAGE_REGION_FILE),
      JSON.stringify({ region: 'bogus-value' }),
      'utf8',
    )
    initAssetStorageRegion(tmpDir)
    expect(getAssetStorageRegion()).toBe('cos-cn')
    expect(normalizeAssetStorageRegion('r2-global')).toBe('r2-global')
    expect(normalizeAssetStorageRegion('other')).toBe('cos-cn')
  })

  it('persists region atomically across restarts and only notifies listeners on real changes', async () => {
    initAssetStorageRegion(tmpDir)
    const events: string[] = []
    const unsub = onAssetStorageRegionChange((next) => events.push(next))

    const r1 = await setAssetStorageRegion('r2-global')
    expect(r1).toEqual({ ok: true, changed: true, region: 'r2-global' })
    expect(getAssetStorageRegion()).toBe('r2-global')
    expect(events).toEqual(['r2-global'])

    // Same value must not re-broadcast
    const r2 = await setAssetStorageRegion('r2-global')
    expect(r2).toEqual({ ok: true, changed: false, region: 'r2-global' })
    expect(events).toEqual(['r2-global'])

    // Reject invalid input without mutating state
    const bad = await setAssetStorageRegion('s3-us')
    expect(bad.ok).toBe(false)
    expect(getAssetStorageRegion()).toBe('r2-global')

    // Simulate process restart reading the persisted file
    unsub()
    resetAssetStorageRegionForTests()
    expect(getAssetStorageRegion()).toBe('cos-cn')
    initAssetStorageRegion(tmpDir)
    expect(getAssetStorageRegion()).toBe('r2-global')
  })

  it('isolates COS CN image-history keys and Pic-Operations under image-history/cn/ without double-prefixing', () => {
    expect(rewriteCosCnIsolatedKey(COS_CN_BUCKET, 'image-history/2026/12/07/a.png')).toBe(
      'image-history/cn/2026/12/07/a.png',
    )
    expect(rewriteCosCnIsolatedKey(COS_CN_BUCKET, '/image-history/media-relay/2026/12/07/v.mp4')).toBe(
      'image-history/cn/media-relay/2026/12/07/v.mp4',
    )
    // Already isolated — idempotent
    expect(rewriteCosCnIsolatedKey(COS_CN_BUCKET, 'image-history/cn/2026/12/07/a.png')).toBe(
      'image-history/cn/2026/12/07/a.png',
    )
    // Non-image-history prefix or other buckets stay untouched
    expect(rewriteCosCnIsolatedKey(COS_CN_BUCKET, 'plugins/catalog.json')).toBe('plugins/catalog.json')
    expect(rewriteCosCnIsolatedKey('other-bucket-1345773498', 'image-history/2026/12/07/a.png')).toBe(
      'image-history/2026/12/07/a.png',
    )

    const ops = imageHistoryPicOperations('image-history/2026/12/07/a.png', 'image/png')
    const rewritten = rewriteCosCnPicOperations(COS_CN_BUCKET, ops)
    expect(rewritten?.rules.map((r) => r.fileid)).toEqual([
      '/image-history/cn/2026/12/07/a.thumb512.webp',
      '/image-history/cn/2026/12/07/a.thumb1024.webp',
    ])
    // Other buckets keep original Pic-Operations untouched
    const unchanged = rewriteCosCnPicOperations('other-bucket-1345773498', ops)
    expect(unchanged?.rules.map((r) => r.fileid)).toEqual([
      '/image-history/2026/12/07/a.thumb512.webp',
      '/image-history/2026/12/07/a.thumb1024.webp',
    ])

    void vi
  })
})
