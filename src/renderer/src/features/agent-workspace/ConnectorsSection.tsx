import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'

import type { AgentApiBridge } from '../../../../types/agentApi'
import type {
  AppInfo,
  ExternalAgentConfigMigrationItem,
  PluginInstallParams,
  PluginSummary,
} from '../../../../types/codexPlugins'
import { readMcpAuthorizationUrl } from '../../../../shared/mcpOAuthLogin'
import { getAgentApi } from '../../utils/agentBridge'

// Codex native plugin / app / external-agent-import surface (app-server v2,
// ≥0.140). Reads enumerate what the bundled Codex exposes (local marketplaces
// always; remote catalogs + apps only when feature-flagged + ChatGPT-authed);
// writes (install/uninstall plugins, add/remove/upgrade marketplaces, apply an
// external-agent import) go through the same `agent:*` IPC envelope and refresh
// the list on success. Destructive writes are gated behind an inline confirm.

type SubTab = 'plugins' | 'apps' | 'import'

const SUB_TABS: Array<{ key: SubTab; label: string }> = [
  { key: 'plugins', label: '插件' },
  { key: 'apps', label: '应用' },
  { key: 'import', label: '导入' },
]

/** Tripo 官方给 Codex 的接法：远程 MCP，浏览器登录。ChatGPT 插件目录里的 Tripo AI 不能直接装进这里。 */
const TRIPO_MARKETPLACE_SOURCE = 'Tripo-Developer/Tripo-Studio-MCP'
const TRIPO_MCP_NAME = 'tripo'
const TRIPO_MCP_URL = 'https://msapi.tripo3d.ai/mcp'
const TRIPO_SEARCH_TEXT = 'tripo ai tripo studio mcp chatgpt 3d 三维 插件'

export function ConnectorsSection(): React.JSX.Element {
  const [tab, setTab] = useState<SubTab>('plugins')

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-cyan-100">连接器</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Codex 自带的插件、应用，以及可导入的其他助手配置。
        </p>
      </div>

      <div className="flex gap-1 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-1">
        {SUB_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={
              'flex-1 cursor-pointer rounded-md px-3 py-1.5 text-sm transition-colors duration-200 ' +
              (tab === t.key
                ? 'bg-cyan-500/15 text-cyan-100'
                : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100')
            }
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'plugins' ? <PluginsPanel /> : null}
      {tab === 'apps' ? <AppsPanel /> : null}
      {tab === 'import' ? <ImportPanel /> : null}
    </section>
  )
}

// ─── Plugins ──────────────────────────────────────────────────────────────────

interface FlatPlugin extends PluginSummary {
  marketplace: string
  /** Owning marketplace's local path (null ⇒ remote → install by name). */
  marketplacePath: string | null
}

interface MarketplaceRef {
  name: string
  path: string | null
}

function PluginsPanel(): React.JSX.Element {
  const [plugins, setPlugins] = useState<FlatPlugin[] | null>(null)
  const [marketplaces, setMarketplaces] = useState<MarketplaceRef[]>([])
  const [featured, setFeatured] = useState<string[]>([])
  const [loadErrors, setLoadErrors] = useState<string[]>([])
  const [tripoMcpReady, setTripoMcpReady] = useState(false)
  const [tripoAuth, setTripoAuth] = useState<TripoAuth>('checking')
  const tripoAuthRef = useRef<TripoAuth>('checking')
  const applyTripoAuth = useCallback((next: TripoAuth) => {
    tripoAuthRef.current = next
    setTripoAuth(next)
  }, [])
  const reloadMcpAfterLogin = useCallback(async () => {
    try {
      await getAgentApi()?.reloadMcpServers?.()
    } catch {
      /* best-effort: login is already persisted; a failed reload must not roll it back */
    }
  }, [])
  const refreshTripoAuth = useCallback(async () => {
    const next = await readTripoAuth()
    if (next === 'unknown') {
      if (tripoAuthRef.current === 'checking') applyTripoAuth('unknown')
      return
    }
    const prev = tripoAuthRef.current
    if (prev === 'waiting' && next !== 'loggedIn') return
    if (prev === next) return
    applyTripoAuth(next)
    if (next === 'loggedIn') {
      // `codex mcp login` runs in a separate process, so its completion never
      // reaches app-server. Once we observe oAuth we still reload MCP so any
      // already-loaded thread re-projects its tools on the next model step.
      void reloadMcpAfterLogin()
    }
  }, [applyTripoAuth, reloadMcpAfterLogin])
  const fetcher = useCallback(async () => {
    const api = getAgentApi()
    if (!api?.listPlugins) throw new Error('插件接口不可用。')
    const res = await api.listPlugins()
    if (!res?.ok || !res.data) throw new Error(res?.error ?? '读取插件列表失败。')
    const listed = res.data
    const flat = listed.marketplaces.flatMap((m) =>
      m.plugins.map((p) => ({ ...p, marketplace: m.name, marketplacePath: m.path })),
    )
    setPlugins(flat)
    setMarketplaces(listed.marketplaces.map((m) => ({ name: m.name, path: m.path })))
    setFeatured(listed.featuredPluginIds ?? [])
    setLoadErrors((listed.marketplaceLoadErrors ?? []).map((e) => e.message))
    setTripoMcpReady(await readTripoMcpReady())
    void refreshTripoAuth()
  }, [refreshTripoAuth])

  const { error, running, reload } = useAsyncLoad(fetcher)
  // Write outcomes (install auth notes, marketplace results, failures) live at
  // the panel level so they survive the post-write reload that re-mounts cards.
  const [notice, setNotice] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const visible = useMemo(() => pinTripoFirst(filterPlugins(plugins ?? [], query)), [plugins, query])

  useEffect(() => {
    const api = getAgentApi()
    if (!api?.onMcpStatus) return
    return api.onMcpStatus((event) => {
      if (event.name !== 'tripo') return
      if (event.type === 'mcp_oauth_completed') {
        if (event.success) {
          applyTripoAuth('loggedIn')
          setActionError(undefined)
          setNotice('已登录 Tripo Studio。')
          void reloadMcpAfterLogin()
        } else {
          applyTripoAuth('loggedOut')
          setNotice(undefined)
          setActionError(event.error ? `登录未完成：${event.error}` : '登录未完成。')
        }
        return
      }
      if (event.type === 'mcp_status_updated' && event.status === 'ready') {
        void refreshTripoAuth()
      }
    })
  }, [applyTripoAuth, refreshTripoAuth, reloadMcpAfterLogin])

  useEffect(() => {
    const onFocus = (): void => {
      void refreshTripoAuth()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshTripoAuth])

  const runWrite = useCallback(
    async (label: string, fn: () => Promise<{ ok: boolean; error?: string }>, onOk?: () => void) => {
      setBusy(true)
      setActionError(undefined)
      try {
        const res = await fn()
        if (!res?.ok) {
          setActionError(res?.error ?? `${label}失败。`)
          return false
        }
        onOk?.()
        reload()
        return true
      } catch (reason) {
        setActionError(reason instanceof Error ? reason.message : String(reason))
        return false
      } finally {
        setBusy(false)
      }
    },
    [reload],
  )

  return (
    <PanelShell
      title="插件"
      hint="列出本机插件市场里的插件。远程目录需要登录 ChatGPT。Tripo AI 在 ChatGPT 里是插件，在 Codex 里按官方方式走 MCP。"
      error={error}
      running={running}
      empty={plugins !== null && plugins.length === 0 && !tripoCardVisible(query)}
      emptyText="任何插件市场里都没有找到插件。"
      onReload={reload}
    >
      {notice ? (
        <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-3 text-xs text-emerald-100">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-100">
          {actionError}
        </div>
      ) : null}

      {loadErrors.length > 0 ? (
        <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-100">
          {loadErrors.length} 个插件市场加载失败：{loadErrors.join('；')}
        </div>
      ) : null}
      {plugins ? (
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索插件名称、描述或关键词"
            aria-label="搜索插件"
            className="min-w-0 flex-1 rounded-md border border-zinc-700/70 bg-zinc-900/60 px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-cyan-400/40 focus:outline-none"
          />
          <span className="shrink-0 text-xs text-zinc-500">
            {visible.length + (tripoCardVisible(query) ? 1 : 0)} / {plugins.length + 1}
          </span>
        </div>
      ) : null}
      {plugins && visible.length === 0 && !tripoCardVisible(query) ? (
        <p className="text-sm text-zinc-500">没有匹配「{query.trim()}」的插件。</p>
      ) : null}
      {plugins && tripoCardVisible(query) ? (
        <TripoCard
          mcpReady={tripoMcpReady}
          auth={tripoAuth}
          busy={busy}
          onConnect={() =>
            void connectTripo({
              marketplaces,
              setNotice,
              setActionError,
              setBusy,
              setAuth: applyTripoAuth,
              reload,
            })
          }
        />
      ) : null}
      {visible.map((p) => (
        <PluginCard
          key={`${p.marketplace}:${p.id}`}
          plugin={p}
          featured={featured.includes(p.id)}
          busy={busy}
          onInstall={() => void installWithAuthNote(p, setNotice, setActionError, reload, setBusy)}
          onUninstall={() => void runWrite('卸载', () => requireApi('uninstallPlugin')(p.id), () => setNotice(`已卸载 ${p.name}。`))}
        />
      ))}
      <MarketplaceBar
        marketplaces={marketplaces}
        busy={busy || running}
        onAdd={(source) => void runWrite('添加插件市场', () => requireApi('addMarketplace')({ source }), () => setNotice(`已添加插件市场：${source}`))}
        onUpgradeAll={() => void runWrite('升级插件市场', () => requireApi('upgradeMarketplaces')(undefined), () => setNotice('已升级全部插件市场。'))}
        onUpgradeOne={(name) => void runWrite('升级插件市场', () => requireApi('upgradeMarketplaces')(name), () => setNotice(`已升级 ${name}。`))}
        onRemove={(name) => void runWrite('移除插件市场', () => requireApi('removeMarketplace')(name), () => setNotice(`已移除插件市场 ${name}。`))}
      />
    </PanelShell>
  )
}

/** Install a plugin and, if the backend reports apps requiring ChatGPT auth,
 *  surface them as a panel notice. Kept as a free function (not a hook) so the
 *  single install response drives both the reload and the auth note. */
async function installWithAuthNote(
  p: FlatPlugin,
  setNotice: (s: string) => void,
  setActionError: (s?: string) => void,
  reload: () => void,
  setBusy: (b: boolean) => void,
): Promise<void> {
  const api = getAgentApi()
  if (!api?.installPlugin) {
    setActionError('安装接口不可用。')
    return
  }
  const params: PluginInstallParams = p.marketplacePath
    ? { marketplacePath: p.marketplacePath, pluginName: p.name }
    : { remoteMarketplaceName: p.marketplace, pluginName: p.name }
  setBusy(true)
  setActionError(undefined)
  try {
    const res = await api.installPlugin(params)
    if (!res?.ok) {
      setActionError(res?.error ?? '安装失败。')
      return
    }
    const apps = res.data?.appsNeedingAuth ?? []
    if (apps.length > 0) {
      setNotice(`已安装 ${p.name}。有 ${apps.length} 个应用需要登录 ChatGPT：${apps.map((a) => a.name).join('、')}。`)
    } else {
      setNotice(`已安装 ${p.name}。`)
    }
    reload()
  } catch (reason) {
    setActionError(reason instanceof Error ? reason.message : String(reason))
  } finally {
    setBusy(false)
  }
}

function MarketplaceBar({
  marketplaces,
  busy,
  onAdd,
  onUpgradeAll,
  onUpgradeOne,
  onRemove,
}: {
  marketplaces: MarketplaceRef[]
  busy: boolean
  onAdd: (source: string) => void
  onUpgradeAll: () => void
  onUpgradeOne: (name: string) => void
  onRemove: (name: string) => void
}): React.JSX.Element {
  const [source, setSource] = useState('')
  return (
    <div className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-950/50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="插件市场地址（Git 链接或本地路径）"
          className="min-w-0 flex-1 rounded-md border border-zinc-700/70 bg-zinc-900/60 px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-cyan-400/40 focus:outline-none"
        />
        <button
          type="button"
          disabled={busy || source.trim().length === 0}
          onClick={() => {
            onAdd(source.trim())
            setSource('')
          }}
          className="cursor-pointer rounded-md border border-cyan-400/30 px-3 py-1.5 text-sm text-cyan-100 transition-colors duration-200 hover:bg-cyan-500/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          添加
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onUpgradeAll}
          className="cursor-pointer rounded-md border border-zinc-700/70 px-3 py-1.5 text-sm text-zinc-200 transition-colors duration-200 hover:bg-zinc-800/60 disabled:cursor-not-allowed disabled:opacity-50"
        >
          全部升级
        </button>
      </div>
      {marketplaces.length > 0 ? (
        <ul className="space-y-1">
          {marketplaces.map((m) => (
            <li key={m.name} className="flex items-center justify-between gap-2 text-xs text-zinc-400">
              <span className="truncate">
                {m.name}
                {m.path ? '' : ' · 远程'}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onUpgradeOne(m.name)}
                  className="cursor-pointer rounded border border-zinc-700/70 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800/60 disabled:opacity-50"
                >
                  升级
                </button>
                <ConfirmButton
                  label="移除"
                  confirmLabel="确认移除"
                  tone="rose"
                  disabled={busy}
                  onConfirm={() => onRemove(m.name)}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function tripoCardVisible(query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return TRIPO_SEARCH_TEXT.includes(q)
}

type TripoAuth = 'checking' | 'unknown' | 'loggedOut' | 'loggedIn' | 'waiting'

async function readTripoAuth(): Promise<TripoAuth> {
  const api = getAgentApi()
  if (!api?.listMcpServersRpc) return 'unknown'
  try {
    const res = await api.listMcpServersRpc({
      detail: 'toolsAndAuthOnly',
      serverName: TRIPO_MCP_NAME,
    })
    if (res?.ok === false) return 'unknown'
    const payload = res?.data as { data?: unknown; mcpServers?: unknown } | unknown[] | undefined
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.mcpServers)
          ? payload.mcpServers
          : []
    const tripo = list.find((server) => (server as { name?: unknown })?.name === TRIPO_MCP_NAME) as
      | { authStatus?: unknown; auth_status?: unknown }
      | undefined
    const status = tripo?.authStatus ?? tripo?.auth_status
    if (status === 'oAuth') return 'loggedIn'
    if (typeof status === 'string') return 'loggedOut'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

async function readTripoMcpReady(): Promise<boolean> {
  const api = getAgentApi()
  if (!api?.readConfig) return false
  try {
    const res = await api.readConfig()
    const servers = res?.config?.mcp_servers
    if (!servers || typeof servers !== 'object') return false
    const tripo = (servers as Record<string, unknown>)[TRIPO_MCP_NAME]
    if (!tripo || typeof tripo !== 'object') return false
    const url = (tripo as { url?: unknown }).url
    return typeof url === 'string' && url.trim().length > 0
  } catch {
    return false
  }
}

async function connectTripo(opts: {
  marketplaces: MarketplaceRef[]
  setNotice: (s: string) => void
  setActionError: (s?: string) => void
  setBusy: (b: boolean) => void
  setAuth: (auth: TripoAuth) => void
  reload: () => void
}): Promise<void> {
  const api = getAgentApi()
  opts.setBusy(true)
  opts.setActionError(undefined)
  try {
    const hasMarket = opts.marketplaces.some((m) => /tripo/i.test(m.name))
    if (!hasMarket && api?.addMarketplace) {
      const added = await api.addMarketplace({ source: TRIPO_MARKETPLACE_SOURCE })
      if (!added?.ok) {
        opts.setActionError(added?.error ?? '添加 Tripo 插件市场失败，将继续写入 MCP。')
      }
    }
    const ready = await readTripoMcpReady()
    if (!ready) {
      if (!api?.batchWriteConfig) throw new Error('写入 MCP 配置的接口不可用。')
      const written = await api.batchWriteConfig(
        [{ keyPath: `mcp_servers.${TRIPO_MCP_NAME}`, value: { url: TRIPO_MCP_URL }, mergeStrategy: 'replace' }],
        true,
      )
      if (!written?.ok) throw new Error(written?.error ?? '写入 Tripo MCP 失败。')
    }
    if (api?.reloadMcpServers) await api.reloadMcpServers()
    if (!api?.mcpOAuthLogin) throw new Error('登录接口不可用。')
    const login = await api.mcpOAuthLogin(TRIPO_MCP_NAME)
    if (!login?.ok) throw new Error(login?.error ?? '启动 Tripo 登录失败。')
    const authorizationUrl = readMcpAuthorizationUrl(login)
    if (!authorizationUrl) throw new Error('Codex 未返回可用的登录链接。')
    const shell = (window as unknown as { electronAPI?: { shell?: { openExternal?: (url: string) => Promise<{ success?: boolean; error?: string }> } } }).electronAPI?.shell
    if (shell?.openExternal) {
      const openResult = await shell.openExternal(authorizationUrl)
      if (openResult?.success === false) {
        opts.setAuth('loggedOut')
        opts.setNotice(`无法打开浏览器，请手动访问：${authorizationUrl}`)
      } else {
        opts.setAuth('waiting')
        opts.setNotice('已打开 Tripo 登录页。请在浏览器里完成授权，完成后这里会显示「已登录」。')
      }
    } else {
      opts.setAuth('waiting')
      opts.setNotice(`请在浏览器打开并完成授权：${authorizationUrl}`)
    }
    opts.reload()
  } catch (reason) {
    opts.setActionError(reason instanceof Error ? reason.message : String(reason))
  } finally {
    opts.setBusy(false)
  }
}

function TripoCard({
  mcpReady,
  auth,
  busy,
  onConnect,
}: {
  mcpReady: boolean
  auth: TripoAuth
  busy: boolean
  onConnect: () => void
}): React.JSX.Element {
  const loggedIn = mcpReady && auth === 'loggedIn'
  const waiting = mcpReady && auth === 'waiting'
  const checking = mcpReady && auth === 'checking'
  const undetermined = mcpReady && auth === 'unknown'
  const status = !mcpReady
    ? '尚未接入'
    : loggedIn
      ? '已登录'
      : waiting
        ? '等待授权'
        : checking
          ? '检查中…'
          : undetermined
            ? '状态未知'
            : '未登录'
  const action = !mcpReady ? '接入 Tripo' : loggedIn ? '重新登录' : waiting ? '重新打开登录页' : '登录授权'
  return (
    <article className="rounded-xl border border-cyan-400/25 bg-zinc-950/70 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-zinc-100">Tripo AI</span>
            <Badge tone="zinc">ChatGPT 插件</Badge>
            <Badge tone={loggedIn ? 'emerald' : waiting || checking ? 'amber' : 'zinc'}>{status}</Badge>
          </div>
          <p className="mt-2 text-sm text-zinc-400">
            {loggedIn
              ? '已登录 Tripo Studio。可以重新登录以更换账号。'
              : waiting
                ? '请在浏览器里完成 Tripo Studio 授权。完成后这里会显示「已登录」。'
                : checking
                  ? '正在检查 Tripo Studio 登录状态…'
                  : undetermined
                    ? '暂时读不到 Tripo 登录状态。可以点「登录授权」重新登录，或稍后刷新。'
                    : 'ChatGPT 里的 Tripo AI 不能直接装进 Codex 插件列表。官方给 Codex 的接法是添加 MCP'}
            {!loggedIn && !waiting && !checking && !undetermined ? (
              <>
                <span className="text-zinc-300"> {TRIPO_MCP_URL}</span>
                ，再在浏览器登录 Tripo Studio。不需要把 API Key 贴进对话。
              </>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onConnect}
          className="shrink-0 cursor-pointer rounded-md border border-cyan-400/30 px-3 py-1.5 text-sm text-cyan-100 transition-colors duration-200 hover:bg-cyan-500/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? '处理中…' : action}
        </button>
      </div>
    </article>
  )
}

/** Match name, display name, descriptions, marketplace and keywords. */
function filterPlugins(plugins: FlatPlugin[], query: string): FlatPlugin[] {
  const q = query.trim().toLowerCase()
  if (!q) return plugins
  return plugins.filter((plugin) => {
    const haystack = [
      plugin.name,
      plugin.interface?.displayName,
      plugin.interface?.shortDescription,
      plugin.interface?.longDescription,
      plugin.marketplace,
      ...plugin.keywords,
    ]
    return haystack.some((part) => part?.toLowerCase().includes(q))
  })
}

/** Tripo 固定排在插件列表最前；自定义卡片已经在它前面。 */
function pinTripoFirst(plugins: FlatPlugin[]): FlatPlugin[] {
  return [...plugins].sort((a, b) => Number(isTripoPlugin(b)) - Number(isTripoPlugin(a)))
}

function isTripoPlugin(plugin: FlatPlugin): boolean {
  return /tripo/i.test(plugin.name) || /tripo/i.test(plugin.interface?.displayName ?? '') || /tripo/i.test(plugin.marketplace)
}

function PluginCard({
  plugin,
  featured,
  busy,
  onInstall,
  onUninstall,
}: {
  plugin: FlatPlugin
  featured: boolean
  busy: boolean
  onInstall: () => void
  onUninstall: () => void
}): React.JSX.Element {
  const desc = plugin.interface?.shortDescription ?? plugin.interface?.longDescription ?? null
  return (
    <article className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-zinc-100">
              {plugin.interface?.displayName || plugin.name}
            </span>
            {featured ? (
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] uppercase tracking-wide text-cyan-100">
                精选
              </span>
            ) : null}
            {plugin.installed ? (
              <Badge tone="emerald">{plugin.enabled ? '已安装' : '已安装 · 已停用'}</Badge>
            ) : (
              <Badge tone="zinc">可安装</Badge>
            )}
            {plugin.availability === 'DISABLED_BY_ADMIN' ? <Badge tone="rose">管理员已停用</Badge> : null}
          </div>
          <p className="mt-1 text-xs uppercase tracking-[0.14em] text-zinc-600">
            {plugin.marketplace} · {plugin.source.type}
            {plugin.localVersion ? ` · v${plugin.localVersion}` : ''}
          </p>
          {desc ? <p className="mt-2 text-sm text-zinc-400">{desc}</p> : null}
          {plugin.keywords.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {plugin.keywords.slice(0, 8).map((k) => (
                <span key={k} className="rounded border border-zinc-700/70 px-1.5 py-0.5 text-[10px] text-zinc-500">
                  {k}
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className="shrink-0">
          {plugin.installed ? (
            <ConfirmButton
              label="卸载"
              confirmLabel="确认卸载"
              tone="rose"
              disabled={busy || plugin.availability === 'DISABLED_BY_ADMIN'}
              onConfirm={onUninstall}
            />
          ) : (
            <button
              type="button"
              disabled={busy || plugin.availability === 'DISABLED_BY_ADMIN'}
              onClick={onInstall}
              className="cursor-pointer rounded-md border border-cyan-400/30 px-3 py-1.5 text-sm text-cyan-100 transition-colors duration-200 hover:bg-cyan-500/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              安装
            </button>
          )}
        </div>
      </div>
    </article>
  )
}

// ─── Apps ─────────────────────────────────────────────────────────────────────

// The apps RPC wire method is `app/list` (singular). A Codex build that predates
// it rejects the call with a JSON-RPC "unknown variant" error (the method isn't
// in its `client_request_definitions!`). On such builds apps are surfaced as
// plugins from the curated marketplace via `plugin/list`, so degrade to an
// explanatory note instead of dumping the raw variant list.
function isAppsUnsupported(message: string | undefined): boolean {
  if (!message) return false
  return /unknown variant|apps\/list|method not found|unsupported|not implemented/i.test(message)
}

function AppsPanel(): React.JSX.Element {
  const [apps, setApps] = useState<AppInfo[] | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const fetcher = useCallback(async () => {
    setUnsupported(false)
    const api = getAgentApi()
    if (!api?.listApps) {
      setUnsupported(true)
      return
    }
    const res = await api.listApps()
    if (!res?.ok || !res.data) {
      if (isAppsUnsupported(res?.error)) {
        setUnsupported(true)
        return
      }
      throw new Error(res?.error ?? '读取应用列表失败。')
    }
    setApps(res.data.data ?? [])
  }, [])

  const { error, running, reload } = useAsyncLoad(fetcher)

  if (unsupported) {
    return (
      <PanelShell
        title="应用"
        hint="此 Codex 版本不支持应用接口。"
        running={running}
        empty={false}
        emptyText=""
        onReload={reload}
      >
        <article className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 text-sm text-zinc-400">
          当前 Codex 后端不支持 <code className="text-zinc-300">app/list</code> 方法（版本过旧）。应用和连接器也会作为插件由策展市场提供，请到{' '}
          <span className="text-cyberpunk-yellow">插件</span> 标签页查看与安装（例如 Linear、Gmail、Google Calendar）。
        </article>
      </PanelShell>
    )
  }

  return (
    <PanelShell
      title="应用"
      hint="实验功能。需要登录 ChatGPT，并且 Codex 后端打开了应用开关。"
      error={error}
      running={running}
      empty={apps !== null && apps.length === 0}
      emptyText="没有可用应用（未登录 ChatGPT，或该功能未开启）。"
      onReload={reload}
    >
      {apps?.map((app) => (
        <article key={app.id} className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-zinc-100">{app.name}</span>
            {typeof app.category === 'string' ? <Badge tone="zinc">{app.category}</Badge> : null}
          </div>
          {typeof app.description === 'string' ? (
            <p className="mt-1 text-sm text-zinc-400">{app.description}</p>
          ) : null}
          <p className="mt-1 text-[10px] uppercase tracking-[0.14em] text-zinc-600">{app.id}</p>
        </article>
      ))}
    </PanelShell>
  )
}

// ─── Import (external agent config) ───────────────────────────────────────────

function ImportPanel(): React.JSX.Element {
  const [items, setItems] = useState<ExternalAgentConfigMigrationItem[] | null>(null)
  const fetcher = useCallback(async () => {
    const api = getAgentApi()
    if (!api?.detectExternalAgentConfig) throw new Error('导入接口不可用。')
    const res = await api.detectExternalAgentConfig()
    if (!res?.ok || !res.data) throw new Error(res?.error ?? '检测外部配置失败。')
    setItems(res.data.items ?? [])
  }, [])

  const { error, running, reload } = useAsyncLoad(fetcher)
  const [notice, setNotice] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const applyOne = useCallback(
    async (item: ExternalAgentConfigMigrationItem) => {
      const api = getAgentApi()
      if (!api?.importExternalAgentConfig) {
        setActionError('导入接口不可用。')
        return
      }
      setBusy(true)
      setActionError(undefined)
      setNotice(undefined)
      try {
        const res = await api.importExternalAgentConfig([item])
        if (!res?.ok) {
          setActionError(res?.error ?? '导入失败。')
          return
        }
        setNotice(`已开始导入${res.data?.importId ? `（${res.data.importId}）` : ''}。`)
        reload()
      } catch (reason) {
        setActionError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setBusy(false)
      }
    },
    [reload],
  )

  return (
    <PanelShell
      title="导入外部助手配置"
      hint="检测其他助手（如 Claude Code）里可导入的配置。点应用即可迁入 Codex。"
      error={error}
      running={running}
      empty={items !== null && items.length === 0}
      emptyText="没有检测到可导入的外部助手配置。"
      onReload={reload}
    >
      {notice ? (
        <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-3 text-xs text-emerald-100">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-100">
          {actionError}
        </div>
      ) : null}
      {items?.map((item, i) => (
        <article key={i} className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4">
          <pre className="overflow-x-auto whitespace-pre-wrap break-all text-xs text-zinc-400">
            {safeStringify(item)}
          </pre>
          <div className="flex justify-end">
            <ConfirmButton
              label="导入配置"
              confirmLabel="确认导入"
              tone="cyan"
              disabled={busy}
              onConfirm={() => void applyOne(item)}
            />
          </div>
        </article>
      ))}
    </PanelShell>
  )
}

// ─── Shared shell + helpers ───────────────────────────────────────────────────

function PanelShell({
  title,
  hint,
  error,
  running,
  empty,
  emptyText,
  onReload,
  children,
}: {
  title: string
  hint: string
  error?: string
  running: boolean
  empty: boolean
  emptyText: string
  onReload: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-xl text-sm text-zinc-500">{hint}</p>
        <button
          type="button"
          onClick={onReload}
          disabled={running}
          className="cursor-pointer rounded-md border border-cyan-400/30 px-3 py-1.5 text-sm text-cyan-100 transition-colors duration-200 hover:bg-cyan-500/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? '加载中…' : '刷新'}
        </button>
      </div>

      {error ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100">
          {error}
        </div>
      ) : null}

      {running && !error ? (
        <div className="rounded-xl border border-cyan-400/15 bg-zinc-950/70 p-4 text-sm text-zinc-300">
          正在加载{title}…
        </div>
      ) : null}

      {!running && !error && empty ? (
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 text-sm text-zinc-500">
          {emptyText}
        </div>
      ) : null}

      {children}
    </div>
  )
}

/** Resolve a write method off the agent API or throw a uniform "unavailable"
 *  error that the caller's try/catch turns into an inline action error. */
function requireApi<K extends keyof AgentApiBridge>(name: K): NonNullable<AgentApiBridge[K]> {
  const fn = getAgentApi()?.[name]
  if (!fn) throw new Error(`${String(name)} 接口不可用。`)
  return fn as NonNullable<AgentApiBridge[K]>
}

/** Two-step inline confirm: first click arms (label → confirmLabel + Cancel),
 *  second click fires `onConfirm`. Avoids window.confirm (blocked under jsdom /
 *  sandboxed renderer) and keeps the destructive gate testable + in-flow. */
function ConfirmButton({
  label,
  confirmLabel,
  tone,
  disabled,
  onConfirm,
}: {
  label: string
  confirmLabel: string
  tone: 'rose' | 'cyan'
  disabled?: boolean
  onConfirm: () => void
}): React.JSX.Element {
  const [armed, setArmed] = useState(false)
  const accent =
    tone === 'rose'
      ? 'border-rose-500/40 text-rose-100 hover:bg-rose-500/10'
      : 'border-cyan-400/30 text-cyan-100 hover:bg-cyan-500/10'
  if (armed) {
    return (
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setArmed(false)
            onConfirm()
          }}
          className={`cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50 ${accent}`}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={() => setArmed(false)}
          className="cursor-pointer rounded-md border border-zinc-700/70 px-3 py-1.5 text-sm text-zinc-300 transition-colors duration-200 hover:bg-zinc-800/60"
        >
          取消
        </button>
      </span>
    )
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setArmed(true)}
      className={`cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50 ${accent}`}
    >
      {label}
    </button>
  )
}

function Badge({ tone, children }: { tone: 'emerald' | 'zinc' | 'rose' | 'amber'; children: React.ReactNode }): React.JSX.Element {
  const cls =
    tone === 'emerald'
      ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
      : tone === 'rose'
        ? 'border-rose-500/30 bg-rose-500/10 text-rose-100'
        : tone === 'amber'
          ? 'border-amber-400/30 bg-amber-500/10 text-amber-100'
          : 'border-zinc-700 bg-zinc-800/60 text-zinc-300'
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${cls}`}>{children}</span>
}

/** Runs `fetcher` on mount; exposes `{ error, running, reload }`. Mirrors the
 *  mount-and-refresh pattern used by DoctorSection, with a mounted guard so a
 *  late resolve after unmount/sub-tab switch never sets state on a dead node. */
function useAsyncLoad(fetcher: () => Promise<void>): { error?: string; running: boolean; reload: () => void } {
  const [error, setError] = useState<string>()
  const [running, setRunning] = useState(false)
  const mountedRef = useRef(false)

  const run = useCallback(async () => {
    setRunning(true)
    setError(undefined)
    try {
      await fetcher()
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (mountedRef.current) setRunning(false)
    }
  }, [fetcher])

  useEffect(() => {
    mountedRef.current = true
    void run()
    return () => {
      mountedRef.current = false
    }
  }, [run])

  return { error, running, reload: () => void run() }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
