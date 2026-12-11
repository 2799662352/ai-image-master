import { useEffect, useRef, useState } from 'react'

import type { CodexSessionConfig, CodexSessionStatus } from '../../../../types/agent'
import { getAgentApi } from '../../utils/agentBridge'
import { CodexPermissionsPanel } from '../agent-chat/CodexPermissionsPanel'
import { useAgentChatStore } from '../agent-chat/store'

export function PermissionsSection() {
  const [status, setStatus] = useState<CodexSessionStatus>()
  const [error, setError] = useState<string>()
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true

    async function loadStatus(): Promise<void> {
      const api = getAgentApi()
      if (!api?.getSessionStatus || !api.setSessionConfig) {
        if (mountedRef.current) setError('Codex permissions API is unavailable.')
        return
      }

      try {
        const nextStatus = await api.getSessionStatus()
        if (mountedRef.current) {
          setStatus(nextStatus)
          useAgentChatStore
            .getState()
            .setUncensoredModelsEnabled(Boolean(nextStatus?.uncensoredModelsEnabled))
          setError(undefined)
        }
      } catch (reason) {
        if (mountedRef.current) setError(errorMessage(reason))
      }
    }

    void loadStatus()

    return () => {
      mountedRef.current = false
    }
  }, [])

  async function applyPermissions(
    patch: Partial<CodexSessionConfig>,
    options?: { persist?: boolean },
  ): Promise<void> {
    const api = getAgentApi()
    if (!api?.setSessionConfig || !api.getSessionStatus) {
      setError('Codex permissions API is unavailable.')
      return
    }

    try {
      const nextStatus = options
        ? await api.setSessionConfig(patch, options)
        : await api.setSessionConfig(patch)
      const resolvedStatus = nextStatus ?? (await api.getSessionStatus())
      if (mountedRef.current) {
        setStatus(resolvedStatus)
        useAgentChatStore
          .getState()
          .setUncensoredModelsEnabled(Boolean(resolvedStatus?.uncensoredModelsEnabled))
        setError(undefined)
      }
    } catch (reason) {
      if (mountedRef.current) setError(errorMessage(reason))
    }
  }

  async function resetMemory(): Promise<{ ok: boolean; error?: string }> {
    const api = getAgentApi()
    if (!api?.resetMemory) {
      return { ok: false, error: 'Codex memory reset API is unavailable.' }
    }
    try {
      return await api.resetMemory()
    } catch (reason) {
      return { ok: false, error: errorMessage(reason) }
    }
  }

  async function resetPermissions(): Promise<void> {
    const api = getAgentApi()
    if (!api?.resetSessionConfig) {
      setError('Codex permissions API is unavailable.')
      return
    }

    try {
      const nextStatus = await api.resetSessionConfig()
      const resolvedStatus = nextStatus ?? (await api.getSessionStatus?.())
      if (mountedRef.current) {
        if (resolvedStatus) {
          setStatus(resolvedStatus)
          useAgentChatStore
            .getState()
            .setUncensoredModelsEnabled(Boolean(resolvedStatus.uncensoredModelsEnabled))
        }
        setError(undefined)
      }
    } catch (reason) {
      if (mountedRef.current) setError(errorMessage(reason))
    }
  }

  if (!status && !error) {
    return (
      <section className="rounded-xl border border-cyan-400/15 bg-zinc-950/70 p-4 text-sm text-zinc-300">
        Loading Codex permissions...
      </section>
    )
  }

  if (!status && error) {
    return (
      <section className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-100">
        {error}
      </section>
    )
  }

  return (
    <>
      {error ? (
        <section className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-100">
          {error}
        </section>
      ) : null}
      <CodexPermissionsPanel
        status={status}
        onApply={applyPermissions}
        onReset={resetPermissions}
        onResetMemory={resetMemory}
      />
    </>
  )
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}
