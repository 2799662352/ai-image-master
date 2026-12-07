// @vitest-environment node

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COS_CN_CATALOG_URL,
  COS_CN_PLUGIN_CATALOG_URL,
  R2_CATALOG_URL,
  R2_PLUGIN_CATALOG_URL,
  resolvePluginCatalogUrl,
  resolveSkillCatalogUrl,
} from '../ipc'
import { MarketplaceService } from '../marketplaceService'
import { PluginMarketplaceService } from '../pluginMarketplaceService'
import {
  resetAssetStorageRegionForTests,
  setAssetStorageRegion,
} from '../../services/assetStorageRegion'

describe('marketplace catalog region switching', () => {
  let tmpDir: string

  beforeEach(async () => {
    resetAssetStorageRegionForTests()
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mp-region-switch-'))
  })

  afterEach(async () => {
    resetAssetStorageRegionForTests()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('resolves domestic COS catalog URLs by default and switches to R2 on r2-global', async () => {
    expect(resolveSkillCatalogUrl()).toBe(COS_CN_CATALOG_URL)
    expect(resolvePluginCatalogUrl()).toBe(COS_CN_PLUGIN_CATALOG_URL)

    await setAssetStorageRegion('r2-global')
    expect(resolveSkillCatalogUrl()).toBe(R2_CATALOG_URL)
    expect(resolvePluginCatalogUrl()).toBe(R2_PLUGIN_CATALOG_URL)
  })

  it('invalidates cached catalog automatically when dynamic catalogUrl changes', async () => {
    const fetchedUrls: string[] = []
    const skillSvc = new MarketplaceService({
      catalogUrl: resolveSkillCatalogUrl,
      userSkillsDir: path.join(tmpDir, 'skills'),
      stateFile: path.join(tmpDir, 'state.json'),
      fetcher: async (url) => {
        fetchedUrls.push(url)
        return Buffer.from(
          JSON.stringify({ schemaVersion: 1, generatedAt: '2026-12-07', skills: [] }),
          'utf8',
        )
      },
    })

    const pluginSvc = new PluginMarketplaceService({
      catalogUrl: resolvePluginCatalogUrl,
      userSkillsDir: path.join(tmpDir, 'skills'),
      stateFile: path.join(tmpDir, 'plugin-state.json'),
      fetcher: async (url) => {
        fetchedUrls.push(url)
        return Buffer.from(
          JSON.stringify({ schemaVersion: 1, generatedAt: '2026-12-07', plugins: [] }),
          'utf8',
        )
      },
    })

    // First fetch hits COS CN and caches it
    await skillSvc.fetchCatalog()
    await skillSvc.fetchCatalog()
    await pluginSvc.fetchCatalog()
    await pluginSvc.fetchCatalog()
    expect(fetchedUrls).toEqual([COS_CN_CATALOG_URL, COS_CN_PLUGIN_CATALOG_URL])

    // Switch region -> cache invalidated even with force=false
    await setAssetStorageRegion('r2-global')
    await skillSvc.fetchCatalog()
    await pluginSvc.fetchCatalog()
    expect(fetchedUrls).toEqual([
      COS_CN_CATALOG_URL,
      COS_CN_PLUGIN_CATALOG_URL,
      R2_CATALOG_URL,
      R2_PLUGIN_CATALOG_URL,
    ])
  })
})
