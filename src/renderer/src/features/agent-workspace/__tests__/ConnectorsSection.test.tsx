import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ConnectorsSection } from '../ConnectorsSection'
import type {
  AppsListResponse,
  ExternalAgentConfigDetectResponse,
  PluginListResponse,
} from '../../../../../types/codexPlugins'

const PLUGINS: PluginListResponse = {
  marketplaces: [
    {
      name: 'curated',
      path: '/m/curated',
      interface: { displayName: 'Curated' },
      plugins: [
        {
          id: 'p1',
          remotePluginId: null,
          localVersion: '1.2.0',
          name: 'context7',
          shareContext: null,
          source: { type: 'local', path: '/m/curated/context7' },
          installed: true,
          enabled: true,
          installPolicy: 'AVAILABLE',
          authPolicy: 'ON_USE',
          availability: 'AVAILABLE',
          interface: {
            displayName: 'Context7 Docs',
            shortDescription: 'Fetch live library docs',
            longDescription: null,
            developerName: null,
            category: null,
            capabilities: [],
            websiteUrl: null,
            privacyPolicyUrl: null,
            termsOfServiceUrl: null,
            defaultPrompt: null,
            brandColor: null,
            composerIcon: null,
            composerIconUrl: null,
            logo: null,
            logoUrl: null,
            screenshots: [],
            screenshotUrls: [],
          },
          keywords: ['docs', 'mcp'],
        },
        {
          id: 'p2',
          remotePluginId: null,
          localVersion: null,
          name: 'weather',
          shareContext: null,
          source: { type: 'local', path: '/m/curated/weather' },
          installed: false,
          enabled: false,
          installPolicy: 'AVAILABLE',
          authPolicy: 'ON_INSTALL',
          availability: 'AVAILABLE',
          interface: {
            displayName: 'Weather',
            shortDescription: 'Forecasts',
            longDescription: null,
            developerName: null,
            category: null,
            capabilities: [],
            websiteUrl: null,
            privacyPolicyUrl: null,
            termsOfServiceUrl: null,
            defaultPrompt: null,
            brandColor: null,
            composerIcon: null,
            composerIconUrl: null,
            logo: null,
            logoUrl: null,
            screenshots: [],
            screenshotUrls: [],
          },
          keywords: [],
        },
      ],
    },
  ],
  marketplaceLoadErrors: [],
  featuredPluginIds: ['p1'],
}

const APPS: AppsListResponse = {
  data: [{ id: 'app-1', name: 'Linear', description: 'Issue tracker', category: 'productivity' }],
  nextCursor: null,
}

const IMPORT: ExternalAgentConfigDetectResponse = {
  items: [{ kind: 'mcp', name: 'ctx7' }],
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'electronAPI')
  vi.restoreAllMocks()
})

function installApi(overrides: Record<string, unknown> = {}): void {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      shell: { openExternal: vi.fn().mockResolvedValue({ success: true }) },
      agent: {
        listPlugins: vi.fn().mockResolvedValue({ ok: true, data: PLUGINS }),
        listApps: vi.fn().mockResolvedValue({ ok: true, data: APPS }),
        detectExternalAgentConfig: vi.fn().mockResolvedValue({ ok: true, data: IMPORT }),
        installPlugin: vi.fn().mockResolvedValue({ ok: true, data: { authPolicy: 'ON_USE', appsNeedingAuth: [] } }),
        uninstallPlugin: vi.fn().mockResolvedValue({ ok: true }),
        addMarketplace: vi
          .fn()
          .mockResolvedValue({ ok: true, data: { marketplaceName: 'mp', installedRoot: '/r', alreadyAdded: false } }),
        readConfig: vi.fn().mockResolvedValue({ ok: true, config: { mcp_servers: {} } }),
        batchWriteConfig: vi.fn().mockResolvedValue({ ok: true }),
        reloadMcpServers: vi.fn().mockResolvedValue({ ok: true }),
        mcpOAuthLogin: vi.fn().mockResolvedValue({ ok: true, authorization_url: 'https://auth.example/tripo' }),
        listMcpServersRpc: vi.fn().mockResolvedValue({ ok: true, data: { data: [] } }),
        onMcpStatus: vi.fn().mockReturnValue(() => undefined),
        removeMarketplace: vi
          .fn()
          .mockResolvedValue({ ok: true, data: { marketplaceName: 'curated', installedRoot: '/m/curated' } }),
        upgradeMarketplaces: vi
          .fn()
          .mockResolvedValue({ ok: true, data: { selectedMarketplaces: ['curated'], upgradedRoots: ['/m/curated'], errors: [] } }),
        importExternalAgentConfig: vi.fn().mockResolvedValue({ ok: true, data: { importId: 'imp-1' } }),
        ...overrides,
      },
    },
  })
}

describe('ConnectorsSection', () => {
  it('loads plugins on mount and renders cards + featured badge', async () => {
    installApi()
    render(<ConnectorsSection />)

    expect(await screen.findByText('Context7 Docs')).toBeTruthy()
    expect(screen.getByText('Fetch live library docs')).toBeTruthy()
    expect(screen.getByText('精选')).toBeTruthy()
    expect(screen.getByText('已安装')).toBeTruthy()
    const tripo = screen.getByText('Tripo AI')
    const context7 = screen.getByText('Context7 Docs')
    expect(tripo.compareDocumentPosition(context7) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('filters plugins by name, description and keyword', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索插件' }), { target: { value: 'docs' } })
    expect(screen.getByText('Context7 Docs')).toBeTruthy()
    expect(screen.queryByText('Weather')).toBeNull()
    expect(screen.queryByText('Tripo AI')).toBeNull()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索插件' }), { target: { value: 'forecast' } })
    expect(screen.getByText('Weather')).toBeTruthy()
    expect(screen.queryByText('Context7 Docs')).toBeNull()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索插件' }), { target: { value: 'tripo' } })
    expect(screen.getByText('Tripo AI')).toBeTruthy()
    expect(screen.queryByText('Context7 Docs')).toBeNull()
    expect(screen.queryByText('Weather')).toBeNull()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索插件' }), { target: { value: 'no-such-plugin' } })
    expect(screen.getByText('没有匹配「no-such-plugin」的插件。')).toBeTruthy()
  })

  it('switches to Apps sub-tab and lists apps', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')

    fireEvent.click(screen.getByRole('button', { name: '应用' }))

    expect(await screen.findByText('Linear')).toBeTruthy()
    expect(screen.getByText('Issue tracker')).toBeTruthy()
  })

  it('switches to Import sub-tab and shows detected items', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')

    fireEvent.click(screen.getByRole('button', { name: '导入' }))

    expect(await screen.findByText(/ctx7/)).toBeTruthy()
  })

  it('surfaces an error when the plugin call fails', async () => {
    installApi({ listPlugins: vi.fn().mockResolvedValue({ ok: false, error: 'binary too old' }) })
    render(<ConnectorsSection />)

    expect(await screen.findByText(/binary too old/)).toBeTruthy()
  })

  it('shows an empty state when no apps are available (flag/auth gated)', async () => {
    installApi({ listApps: vi.fn().mockResolvedValue({ ok: true, data: { data: [], nextCursor: null } }) })
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')

    fireEvent.click(screen.getByRole('button', { name: '应用' }))

    expect(await screen.findByText(/没有可用应用/)).toBeTruthy()
  })

  it('handles a missing agent API without crashing', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
    render(<ConnectorsSection />)

    expect(await screen.findByText(/插件接口不可用/)).toBeTruthy()
  })

  it('installs an available plugin with its marketplace path and reloads', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Weather')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent

    fireEvent.click(screen.getByRole('button', { name: '安装' }))

    await waitFor(() =>
      expect(api.installPlugin).toHaveBeenCalledWith({ marketplacePath: '/m/curated', pluginName: 'weather' }),
    )
    await waitFor(() => expect(api.listPlugins).toHaveBeenCalledTimes(2))
  })

  it('shows an auth notice when install reports apps needing sign-in', async () => {
    installApi({
      installPlugin: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          authPolicy: 'ON_INSTALL',
          appsNeedingAuth: [{ id: 'app-1', name: 'Linear', description: null, installUrl: null, category: null }],
        },
      }),
    })
    render(<ConnectorsSection />)
    await screen.findByText('Weather')

    fireEvent.click(screen.getByRole('button', { name: '安装' }))

    expect(await screen.findByText(/需要登录 ChatGPT：Linear/)).toBeTruthy()
  })

  it('uninstalls an installed plugin after an inline confirm', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent

    fireEvent.click(screen.getByRole('button', { name: '卸载' }))
    fireEvent.click(screen.getByRole('button', { name: '确认卸载' }))

    await waitFor(() => expect(api.uninstallPlugin).toHaveBeenCalledWith('p1'))
  })

  it('adds a marketplace from the source input and reloads', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent

    fireEvent.change(screen.getByPlaceholderText(/插件市场地址/), {
      target: { value: 'https://github.com/me/mp' },
    })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => expect(api.addMarketplace).toHaveBeenCalledWith({ source: 'https://github.com/me/mp' }))
    await waitFor(() => expect(api.listPlugins).toHaveBeenCalledTimes(2))
  })

  it('upgrades all marketplaces', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent

    fireEvent.click(screen.getByRole('button', { name: '全部升级' }))

    await waitFor(() => expect(api.upgradeMarketplaces).toHaveBeenCalledTimes(1))
  })

  it('surfaces a write error without reloading', async () => {
    installApi({ uninstallPlugin: vi.fn().mockResolvedValue({ ok: false, error: 'uninstall blocked' }) })
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')

    fireEvent.click(screen.getByRole('button', { name: '卸载' }))
    fireEvent.click(screen.getByRole('button', { name: '确认卸载' }))

    expect(await screen.findByText(/uninstall blocked/)).toBeTruthy()
  })

  it('applies a detected import after confirm', async () => {
    installApi()
    render(<ConnectorsSection />)
    await screen.findByText('Context7 Docs')
    fireEvent.click(screen.getByRole('button', { name: '导入' }))
    await screen.findByText(/ctx7/)
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent

    fireEvent.click(screen.getByRole('button', { name: '导入配置' }))
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }))

    await waitFor(() =>
      expect(api.importExternalAgentConfig).toHaveBeenCalledWith([{ kind: 'mcp', name: 'ctx7' }]),
    )
  })

  it('adds the official Tripo marketplace and writes the Codex MCP on connect', async () => {
    let tripoConfigured = false
    installApi({
      readConfig: vi.fn().mockImplementation(async () => ({
        ok: true,
        config: { mcp_servers: tripoConfigured ? { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } : {} },
      })),
      batchWriteConfig: vi.fn().mockImplementation(async () => {
        tripoConfigured = true
        return { ok: true }
      }),
    })
    render(<ConnectorsSection />)
    await screen.findByText('Tripo AI')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>>; shell: { openExternal: ReturnType<typeof vi.fn> } } }).electronAPI
    // 只是打开页面,不能改用户的 Codex 配置。
    expect(api.agent.addMarketplace).not.toHaveBeenCalled()
    expect(api.agent.batchWriteConfig).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '接入 Tripo' }))

    await waitFor(() =>
      expect(api.agent.addMarketplace).toHaveBeenCalledWith({ source: 'Tripo-Developer/Tripo-Studio-MCP' }),
    )

    await waitFor(() =>
      expect(api.agent.batchWriteConfig).toHaveBeenCalledWith(
        [{ keyPath: 'mcp_servers.tripo', value: { url: 'https://msapi.tripo3d.ai/mcp' }, mergeStrategy: 'replace' }],
        true,
      ),
    )
    await waitFor(() => expect(api.agent.mcpOAuthLogin).toHaveBeenCalledWith('tripo'))
    expect(api.shell.openExternal).toHaveBeenCalledWith('https://auth.example/tripo')
    expect(await screen.findByText(/请在浏览器里完成授权/)).toBeTruthy()
    expect(screen.getByText('等待授权')).toBeTruthy()
  })

  it('shows logged-in state after Tripo OAuth completes', async () => {
    let onStatus: ((event: { type: string; name: string; success?: boolean; error?: string | null }) => void) | undefined
    let authStatus = 'notLoggedIn'
    installApi({
      readConfig: vi.fn().mockResolvedValue({
        ok: true,
        config: { mcp_servers: { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } },
      }),
      listMcpServersRpc: vi.fn().mockImplementation(async () => ({
        ok: true,
        data: { data: [{ name: 'tripo', authStatus }] },
      })),
      onMcpStatus: vi.fn().mockImplementation((handler) => {
        onStatus = handler
        return () => undefined
      }),
    })
    render(<ConnectorsSection />)
    expect(await screen.findByText('未登录')).toBeTruthy()
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent
    expect(api.listMcpServersRpc).toHaveBeenCalledWith({ detail: 'toolsAndAuthOnly', serverName: 'tripo' })

    fireEvent.click(screen.getByRole('button', { name: '登录授权' }))
    expect(await screen.findByText('等待授权')).toBeTruthy()
    await waitFor(() => expect(api.reloadMcpServers).toHaveBeenCalledTimes(1))

    authStatus = 'oAuth'
    onStatus?.({ type: 'mcp_oauth_completed', name: 'tripo', success: true, error: null })
    expect(await screen.findByText('已登录')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
    expect(screen.getByText('已登录 Tripo Studio。')).toBeTruthy()
    await waitFor(() => expect(api.reloadMcpServers).toHaveBeenCalledTimes(2))
  })

  it('detects a Tripo login made outside the app and reloads MCP for existing threads', async () => {
    let authStatus = 'notLoggedIn'
    installApi({
      readConfig: vi.fn().mockResolvedValue({
        ok: true,
        config: { mcp_servers: { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } },
      }),
      listMcpServersRpc: vi.fn().mockImplementation(async () => ({
        ok: true,
        data: { data: [{ name: 'tripo', authStatus }] },
      })),
    })
    render(<ConnectorsSection />)
    expect(await screen.findByText('未登录')).toBeTruthy()
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>> } }).electronAPI.agent
    expect(api.reloadMcpServers).not.toHaveBeenCalled()

    authStatus = 'oAuth'
    fireEvent(window, new Event('focus'))
    expect(await screen.findByText('已登录')).toBeTruthy()
    await waitFor(() => expect(api.reloadMcpServers).toHaveBeenCalledTimes(1))
    expect(api.listMcpServersRpc).toHaveBeenCalledWith({ detail: 'toolsAndAuthOnly', serverName: 'tripo' })
  })

  it('keeps Tripo logged in when a later auth probe fails', async () => {
    const listMcpServersRpc = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: { data: [{ name: 'tripo', authStatus: 'oAuth' }] } })
      .mockResolvedValue({ ok: false, error: 'timed out' })
    installApi({
      readConfig: vi.fn().mockResolvedValue({
        ok: true,
        config: { mcp_servers: { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } },
      }),
      listMcpServersRpc,
    })
    render(<ConnectorsSection />)
    expect(await screen.findByText('已登录')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(listMcpServersRpc).toHaveBeenCalledTimes(2))
    expect(screen.getByText('已登录')).toBeTruthy()
    expect(screen.queryByText('未登录')).toBeNull()
    expect(screen.queryByText('状态未知')).toBeNull()
  })

  it('shows checking instead of logged-out while the Tripo auth probe is pending', async () => {
    installApi({
      readConfig: vi.fn().mockResolvedValue({
        ok: true,
        config: { mcp_servers: { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } },
      }),
      listMcpServersRpc: vi.fn().mockReturnValue(new Promise(() => undefined)),
    })
    render(<ConnectorsSection />)
    expect(await screen.findByText('检查中…')).toBeTruthy()
    expect(screen.queryByText('未登录')).toBeNull()
  })

  it('shows unknown instead of logged-out when the Tripo auth probe fails', async () => {
    installApi({
      readConfig: vi.fn().mockResolvedValue({
        ok: true,
        config: { mcp_servers: { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } },
      }),
      listMcpServersRpc: vi.fn().mockResolvedValue({ ok: false, error: 'timed out' }),
    })
    render(<ConnectorsSection />)
    expect(await screen.findByText('状态未知')).toBeTruthy()
    expect(screen.queryByText('未登录')).toBeNull()
  })

  it('opens the Tripo login page when Codex returns authorizationUrl', async () => {
    let tripoConfigured = false
    installApi({
      readConfig: vi.fn().mockImplementation(async () => ({
        ok: true,
        config: { mcp_servers: tripoConfigured ? { tripo: { url: 'https://msapi.tripo3d.ai/mcp' } } : {} },
      })),
      batchWriteConfig: vi.fn().mockImplementation(async () => {
        tripoConfigured = true
        return { ok: true }
      }),
      mcpOAuthLogin: vi.fn().mockResolvedValue({ ok: true, authorizationUrl: 'https://auth.example/tripo-v2' }),
    })
    render(<ConnectorsSection />)
    await screen.findByText('Tripo AI')
    const api = (window as unknown as { electronAPI: { agent: Record<string, ReturnType<typeof vi.fn>>; shell: { openExternal: ReturnType<typeof vi.fn> } } }).electronAPI

    fireEvent.click(screen.getByRole('button', { name: '接入 Tripo' }))

    await waitFor(() => expect(api.shell.openExternal).toHaveBeenCalledWith('https://auth.example/tripo-v2'))
    expect(screen.queryByText(/未返回/)).toBeNull()
    expect(await screen.findByText('等待授权')).toBeTruthy()
  })
})
