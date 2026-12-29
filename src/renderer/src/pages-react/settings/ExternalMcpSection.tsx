import React, { useEffect, useState } from 'react'
import type { ExternalMcpSnapshot } from '../../../../shared/externalMcp'
import { useToastStore } from '../../stores'

/**
 * 设置页「外部 MCP 接入」:让本机的 Cursor 等 AI 工具调用本应用的生成工具。
 * 默认关闭;口令只在主进程,复制配置时直接写剪贴板。
 */
export function ExternalMcpSection() {
  const addToast = useToastStore((s) => s.addToast)
  const [snapshot, setSnapshot] = useState<ExternalMcpSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const api = (window as any).electronAPI?.mcpExternal

  useEffect(() => {
    void api?.get().then(setSnapshot)
  }, [api])

  if (!api || !snapshot) return null

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      addToast({ message: `操作失败: ${err instanceof Error ? err.message : String(err)}`, type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const toggle = () =>
    run(async () => setSnapshot(await api.setEnabled(!snapshot.enabled)))

  const copy = () =>
    run(async () => {
      // 重新取一次:设置页可能在 MCP 服务起来之前就打开了。
      setSnapshot(await api.get())
      const { ok } = await api.copyConfig()
      addToast({
        message: ok ? '已复制 MCP 配置(含访问口令),请勿发给他人' : 'MCP 服务尚未就绪,请稍后再试',
        type: ok ? 'success' : 'error',
      })
    })

  const regenerate = () =>
    run(async () => {
      setSnapshot(await api.regenerateToken())
      addToast({ message: '口令已重置,旧配置已失效,请重新复制', type: 'success' })
    })

  return (
    <section className="space-y-3 pt-4 border-t border-zinc-700" data-testid="settings-external-mcp">
      <div className="flex items-center gap-2">
        <span className="w-6 h-6 bg-cyberpunk-yellow text-cyberpunk-black flex items-center justify-center text-sm font-bold">
          <i className="fas fa-plug" aria-hidden="true" />
        </span>
        <span className="font-bold text-white uppercase tracking-tight">外部 MCP 接入</span>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm text-white font-medium">允许本机其他 AI 工具调用</div>
          <div className="text-xs text-zinc-500">
            开启后，持有口令的本机程序可使用全部生成工具，会消耗你的额度。仅监听 127.0.0.1，应用需保持运行。
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={snapshot.enabled}
          aria-label="外部 MCP 接入"
          disabled={busy}
          onClick={() => void toggle()}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            snapshot.enabled ? 'bg-cyberpunk-yellow' : 'bg-zinc-600'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              snapshot.enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {snapshot.enabled && (
        <div className="space-y-2">
          <div className="text-xs text-zinc-500 font-mono">{snapshot.url ?? 'MCP 服务启动中…'}</div>
          {!snapshot.stablePort && (
            <p className="text-xs text-[#FCE300]">
              默认端口被占用，本次使用临时端口；重启应用后地址可能变化，需要重新复制配置。
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void copy()}
              className="flex-1 py-2 px-3 text-xs font-bold bg-cyberpunk-yellow text-cyberpunk-black hover:opacity-90 disabled:opacity-50"
            >
              复制 MCP 配置
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void regenerate()}
              className="py-2 px-3 text-xs font-bold bg-zinc-900 border border-zinc-700 text-zinc-200 hover:border-[#FCE300] disabled:opacity-50"
            >
              重置口令
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
