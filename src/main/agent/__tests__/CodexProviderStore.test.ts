import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodexProviderStore, type PersistedProvidersV2 } from '../CodexProviderStore'
import { DEFAULT_PROVIDER_ID } from '../codexProviders'

let tmpDir: string

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-providers-'))
})

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

function makeStore(): CodexProviderStore {
  return new CodexProviderStore({ userDataDir: tmpDir })
}

describe('CodexProviderStore', () => {
  it('returns sensible defaults when no file exists', async () => {
    const store = makeStore()
    const state = await store.load()
    expect(state.version).toBe(2)
    expect(state.selectedGatewayId).toBe(DEFAULT_PROVIDER_ID)
    expect(state.selectedModelId).toBe('gpt-5.5')
    expect(state.apiKeys).toEqual({})
    expect(state.customProviders).toEqual([])
  })

  it('persists and reloads selected provider id', async () => {
    const store = makeStore()
    await store.setSelectedId('rightcode')

    const reopened = makeStore()
    expect(await reopened.getSelectedId()).toBe('rightcode')
  })

  it('persists per-provider api keys without leaking across providers', async () => {
    const store = makeStore()
    await store.setApiKey('apiyi', 'sk-apiyi-1')
    await store.setApiKey('rightcode', 'sk-rc-1')

    const reopened = makeStore()
    expect(await reopened.getApiKey('apiyi')).toBe('sk-apiyi-1')
    expect(await reopened.getApiKey('rightcode')).toBe('sk-rc-1')
    // Empty for unknown ids — never undefined leaking into UI inputs.
    expect(await reopened.getApiKey('nope')).toBe('')
  })

  it('shares one stored credential across builtin channels from the same gateway', async () => {
    const store = makeStore()

    await store.setApiKey('rightcode', 'sk-shared')
    expect(await store.getApiKey('rightcode-grok')).toBe('sk-shared')

    await store.setApiKey('rightcode-grok', 'sk-rotated')
    expect(await store.getApiKey('rightcode')).toBe('sk-rotated')
    const persisted = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'codex-providers.json'), 'utf8'),
    )
    expect(persisted.apiKeys).toEqual({ rightcode: 'sk-rotated' })
  })

  it('shares the API Yi credential with its Grok channel', async () => {
    const store = makeStore()

    await store.setApiKey('apiyi', 'sk-apiyi')
    expect(await store.getApiKey('apiyi-grok')).toBe('sk-apiyi')

    await store.setApiKey('apiyi-grok', 'sk-rotated')
    expect(await store.getApiKey('apiyi')).toBe('sk-rotated')
  })

  it('migrates legacy codex-agent.json once into apiyi key slot', async () => {
    const legacyPath = path.join(tmpDir, 'codex-agent.json')
    await fs.writeFile(legacyPath, JSON.stringify({ openaiApiKey: 'sk-legacy-key' }))

    const store = makeStore()
    const state = await store.load()
    expect(state.selectedGatewayId).toBe(DEFAULT_PROVIDER_ID)
    expect(state.apiKeys.apiyi).toBe('sk-legacy-key')

    // Migration creates the new file so subsequent loads do not re-migrate.
    const persisted = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'codex-providers.json'), 'utf8'),
    )
    expect(persisted.apiKeys.apiyi).toBe('sk-legacy-key')
  })

  it('remaps retired rightcode-pro state onto rightcode at load time', async () => {
    // Right.Codes retired /codex-pro on 2026-06-12 (merged into /codex). A
    // user who had selected the old preset must come back to a WORKING
    // provider with their key intact, without re-entering anything.
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'rightcode-pro',
        apiKeys: { 'rightcode-pro': 'sk-rc-key', apiyi: 'sk-apiyi' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const state = await store.load()
    expect(state.selectedGatewayId).toBe('rightcode')
    expect(state.apiKeys.rightcode).toBe('sk-rc-key')
    expect(state.apiKeys['rightcode-pro']).toBeUndefined()
    expect(state.apiKeys.apiyi).toBe('sk-apiyi')

    // Same remap on the sync path used at AgentManager construction.
    const syncStore = new CodexProviderStore({ userDataDir: tmpDir })
    const syncState = syncStore.loadSync()
    expect(syncState.selectedGatewayId).toBe('rightcode')
    expect(syncState.apiKeys.rightcode).toBe('sk-rc-key')
  })

  it('rightcode-pro key does NOT clobber an existing rightcode key', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'apiyi',
        apiKeys: { 'rightcode-pro': 'sk-old-pro', rightcode: 'sk-current' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const state = await store.load()
    expect(state.apiKeys.rightcode).toBe('sk-current')
    expect(state.apiKeys['rightcode-pro']).toBeUndefined()
  })

  describe('撤下的 DeepSeek 模型:已保存的选择在读取时换成接替者', () => {
    // 选择器撤下了 0731 / 0813 / Right.Codes 直连的 flash。AgentManager 构造时
    // 按已保存的 (网关, 模型) 解析通道且没有 try/catch,留着撤下的 slug 会让
    // 应用在启动阶段抛「本网关无此模型」。所以读文件那一刻就换掉。
    async function writeV2(selectedGatewayId: string, selectedModelId: string, extra: object = {}) {
      await fs.writeFile(
        path.join(tmpDir, 'codex-providers.json'),
        JSON.stringify({
          version: 2,
          selectedGatewayId,
          selectedModelId,
          apiKeys: { apiyi: 'sk-apiyi', rightcode: 'sk-rc' },
          customProviders: [],
          ...extra,
        }),
      )
    }

    it.each([
      ['rightcode', 'deepseek-v4-flash-0731', 'deepseek-flash'],
      ['apiyi', 'deepseek-v4-flash-0731', 'deepseek-flash'],
      ['rightcode', 'deepseek-v4-pro-0813', 'deepseek-v4-pro'],
      ['apiyi', 'deepseek-v4-pro-0813', 'deepseek-v4-pro'],
      ['rightcode', 'deepseek-v4-flash', 'deepseek-flash'],
    ])('%s 网关上保存的 %s → %s(异步与同步两条读取路径一致)', async (gatewayId, retired, successor) => {
      await writeV2(gatewayId, retired)

      const state = await makeStore().load()
      expect(state.selectedGatewayId).toBe(gatewayId)
      expect(state.selectedModelId).toBe(successor)
      // 只动模型,不碰任何密钥。
      expect(state.apiKeys).toEqual({ apiyi: 'sk-apiyi', rightcode: 'sk-rc' })

      const syncState = new CodexProviderStore({ userDataDir: tmpDir }).loadSync()
      expect(syncState.selectedModelId).toBe(successor)
    })

    it('没撤下的模型原样保留(含火山方舟两个新 slug)', async () => {
      for (const model of [
        'deepseek-flash',
        'deepseek-v4-pro',
        'deepseek-v4-1-flash-261214',
        'deepseek-v4-1-flash-economy-261214',
        'deepseek-v4-1-flash-261017',
        'deepseek-v4-1-flash-economy-261017',
        'gpt-5.5',
      ]) {
        await writeV2('apiyi', model)
        expect((await makeStore().load()).selectedModelId, model).toBe(model)
      }
    })

    it('自定义网关不动:同名 slug 在别人的网关上是另一个真实存在的模型', async () => {
      await writeV2('custom-mine', 'deepseek-v4-flash', {
        customProviders: [{
          id: 'custom-mine',
          name: 'Mine',
          baseUrl: 'https://mine.example.com/v1',
          envKey: 'OPENAI_API_KEY',
          isCustom: true,
        }],
      })

      const state = await makeStore().load()
      expect(state.selectedGatewayId).toBe('custom-mine')
      expect(state.selectedModelId).toBe('deepseek-v4-flash')
    })

    it('换成接替者后下一次写入会把它落盘(此前文件保持原样)', async () => {
      await writeV2('rightcode', 'deepseek-v4-pro-0813')
      const store = makeStore()
      expect((await store.load()).selectedModelId).toBe('deepseek-v4-pro')

      await store.setApiKey('apiyi', 'sk-rotated')
      const persisted = JSON.parse(
        await fs.readFile(path.join(tmpDir, 'codex-providers.json'), 'utf8'),
      )
      expect(persisted.selectedModelId).toBe('deepseek-v4-pro')
    })
  })

  it('migrates apiyi-grok to gateway plus Grok selection', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'apiyi-grok',
        apiKeys: { apiyi: 'shared-key' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const state = await store.load()

    expect(state).toMatchObject({
      version: 2,
      selectedGatewayId: 'apiyi',
      selectedModelId: 'grok-4.5',
      apiKeys: { apiyi: 'shared-key' },
    })
  })

  it('migrates rightcode-grok to gateway plus Grok selection', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'rightcode-grok',
        apiKeys: { rightcode: 'shared-key' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const state = await store.load()

    expect(state).toMatchObject({
      version: 2,
      selectedGatewayId: 'rightcode',
      selectedModelId: 'grok-4.5',
      apiKeys: { rightcode: 'shared-key' },
    })
  })

  it('never persists builtin channel ids as selected gateways', async () => {
    const store = makeStore()
    await store.setSelectedGatewayId('apiyi-grok')
    const state = await store.load()

    expect(state.selectedGatewayId).toBe('apiyi')
    expect(state.selectedModelId).toBe('grok-4.5')
  })

  it('migration is idempotent — reloading a migrated V2 file changes nothing', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'rightcode-grok',
        apiKeys: { rightcode: 'shared-key' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const migrated = await store.load()

    const reopened = makeStore()
    const reloaded = await reopened.load()

    expect(reloaded).toEqual(migrated)
  })

  it('does not duplicate API keys when migrating a Grok-selected legacy file', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'apiyi-grok',
        apiKeys: { apiyi: 'shared-key' },
        customProviders: [],
      }),
    )

    const store = makeStore()
    const state = await store.load()

    // Grok and GPT share one Gateway credential slot — migration must not
    // fork a second `apiyi-grok` (or similar) key entry.
    expect(Object.keys(state.apiKeys)).toEqual(['apiyi'])
  })

  it('preserves single-channel custom providers across V1->V2 migration', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'custom-legacy',
        apiKeys: { 'custom-legacy': 'sk-custom' },
        customProviders: [
          {
            id: 'custom-legacy',
            name: 'Legacy Custom',
            baseUrl: 'https://legacy.example.com/v1',
            envKey: 'OPENAI_API_KEY',
            isCustom: true,
          },
        ],
      }),
    )

    const store = makeStore()
    const state = await store.load()

    expect(state.selectedGatewayId).toBe('custom-legacy')
    expect(state.customProviders).toEqual([
      {
        id: 'custom-legacy',
        name: 'Legacy Custom',
        baseUrl: 'https://legacy.example.com/v1',
        envKey: 'OPENAI_API_KEY',
        isCustom: true,
      },
    ])
    expect(state.apiKeys['custom-legacy']).toBe('sk-custom')
  })

  it('treats malformed json as fresh defaults rather than crashing', async () => {
    await fs.writeFile(path.join(tmpDir, 'codex-providers.json'), '{not json')
    const store = makeStore()
    const state = await store.load()
    expect(state.selectedGatewayId).toBe(DEFAULT_PROVIDER_ID)
    expect(state.apiKeys).toEqual({})
    expect(state.customProviders).toEqual([])
  })

  it('addCustomProvider assigns custom-* id, refuses builtin id collision', async () => {
    const store = makeStore()
    const created = await store.addCustomProvider({
      name: 'My Gateway',
      baseUrl: 'https://gw.example.com/v1',
      envKey: 'OPENAI_API_KEY',
    })
    expect(created.id).toMatch(/^custom-/)
    expect(created.isCustom).toBe(true)
    expect(created.name).toBe('My Gateway')

    await expect(
      store.addCustomProvider({
        id: 'apiyi',
        name: 'shadow',
        baseUrl: 'https://x',
        envKey: 'OPENAI_API_KEY',
      }),
    ).rejects.toThrow(/builtin/i)
  })

  it.each([
    'apiyi-standard',
    'apiyi-grok',
    'rightcode-standard',
    'rightcode-grok',
  ])('rejects internal channel id %s across custom Provider CRUD', async (id) => {
    const store = makeStore()
    await expect(store.addCustomProvider({
      id,
      name: 'Conflicting channel',
      baseUrl: 'https://shadow.example.com/v1',
      envKey: 'OPENAI_API_KEY',
    })).rejects.toThrow(/reserved/i)
    await expect(
      store.updateCustomProvider(id, { name: 'Shadow update' }),
    ).rejects.toThrow(/reserved/i)
    await expect(store.removeCustomProvider(id)).rejects.toThrow(/reserved/i)
  })

  it('drops persisted custom Providers that collide with internal channel ids', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'codex-providers.json'),
      JSON.stringify({
        version: 1,
        selectedProviderId: 'apiyi',
        apiKeys: {},
        customProviders: [{
          id: 'apiyi-grok',
          name: 'Shadow channel',
          baseUrl: 'https://shadow.example.com/v1',
          envKey: 'OPENAI_API_KEY',
          isCustom: true,
        }],
      }),
    )

    expect((await makeStore().load()).customProviders).toEqual([])
  })

  it('updateCustomProvider merges fields and rejects non-existent / builtin ids', async () => {
    const store = makeStore()
    const created = await store.addCustomProvider({
      name: 'My Gateway',
      baseUrl: 'https://gw.example.com/v1',
      envKey: 'OPENAI_API_KEY',
    })

    await store.updateCustomProvider(created.id, { name: 'Renamed', model: 'gpt-5.5' })
    const fresh = makeStore()
    const list = await fresh.getCustomProviders()
    expect(list[0].name).toBe('Renamed')
    expect(list[0].model).toBe('gpt-5.5')

    await expect(
      store.updateCustomProvider('not-real', { name: 'x' }),
    ).rejects.toThrow(/not found/i)
    await expect(
      store.updateCustomProvider('apiyi', { name: 'shadow' }),
    ).rejects.toThrow(/builtin/i)
  })

  it('removeCustomProvider clears custom + falls back to default if it was selected', async () => {
    const store = makeStore()
    const created = await store.addCustomProvider({
      name: 'Tmp',
      baseUrl: 'https://t.example.com/v1',
      envKey: 'OPENAI_API_KEY',
    })
    await store.setSelectedId(created.id)
    await store.setApiKey(created.id, 'sk-tmp')

    await store.removeCustomProvider(created.id)

    const reopened = makeStore()
    expect(await reopened.getCustomProviders()).toEqual([])
    expect(await reopened.getSelectedId()).toBe(DEFAULT_PROVIDER_ID)
    // Removing the provider also drops its api key — no orphaned secrets.
    expect(await reopened.getApiKey(created.id)).toBe('')
  })

  it('atomically restores a complete snapshot after an applied Provider transaction fails', async () => {
    const store = makeStore()
    const created = await store.addCustomProvider({
      id: 'custom-rollback',
      name: 'Before',
      baseUrl: 'https://before.example.com/v1',
      envKey: 'OPENAI_API_KEY',
    })
    await store.setSelectedId(created.id)
    await store.setApiKey(created.id, 'sk-before')
    const before = await store.load()

    await store.updateCustomProvider(created.id, {
      baseUrl: 'https://after.example.com/v1',
    })
    await store.setApiKey(created.id, 'sk-after')
    await store.setSelectedId('apiyi')
    await store.restore(before)

    const reopened = makeStore()
    expect(await reopened.load()).toEqual(before)
  })

  it('restore() re-validates and drops custom providers that now collide with reserved ids', async () => {
    // A snapshot captured before `apiyi-grok` became an internal Channel id
    // (Task 1) must not resurrect a shadow custom Provider with that id on
    // restore — `isReservedProviderId()` is the single source of truth, and
    // restore() must re-check against it rather than trusting the snapshot.
    const store = makeStore()
    const staleSnapshot: PersistedProvidersV2 = {
      version: 2,
      selectedGatewayId: DEFAULT_PROVIDER_ID,
      selectedModelId: 'gpt-5.5',
      apiKeys: {},
      customProviders: [
        {
          id: 'apiyi-grok',
          name: 'Shadow Grok',
          baseUrl: 'https://shadow.example.com/v1',
          envKey: 'OPENAI_API_KEY',
          isCustom: true,
        },
      ],
    }

    await store.restore(staleSnapshot)

    const reopened = makeStore()
    expect(await reopened.getCustomProviders()).toEqual([])
  })

  it('serializes concurrent Provider mutations without losing selected id or keys', async () => {
    const store = makeStore()

    await Promise.all([
      store.setSelectedId('rightcode'),
      store.setApiKey('rightcode', 'sk-rightcode'),
    ])

    const reopened = makeStore()
    expect(await reopened.getSelectedId()).toBe('rightcode')
    expect(await reopened.getApiKey('rightcode')).toBe('sk-rightcode')
  })

  it('atomic write does not corrupt existing file when interrupted', async () => {
    const store = makeStore()
    await store.setApiKey('apiyi', 'sk-good')
    const filePath = path.join(tmpDir, 'codex-providers.json')
    const before = await fs.readFile(filePath, 'utf8')
    expect(before).toContain('sk-good')

    // Simulate a temp-file leftover from a crashed previous write.
    await fs.writeFile(`${filePath}.${process.pid}.123.tmp`, 'partial garbage')

    // Reopen and re-read — the leftover tmp must not poison the canonical file.
    const fresh = makeStore()
    expect(await fresh.getApiKey('apiyi')).toBe('sk-good')
  })
})
