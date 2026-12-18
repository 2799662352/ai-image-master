import { useEffect, type JSX } from 'react'
import { Check, CircleAlert, X } from 'lucide-react'
import { useMcpStore } from '../agent-workspace/useMcpStore'
import type { AgentNotice } from '../../../../types/agent'
import { useAgentChatStore } from './store'

/**
 * Renders the transient notice stack the chat panel surfaces from codex
 * `app-server` notifications: configWarning, deprecationNotice, model
 * rerouting, hook lifecycle, and auto-approval review pulses.
 *
 * Visual language:
 *   - `level: 'warning'` → amber, sticky until dismissed
 *   - `level: 'info'` → cyan, dismissible. Only login success expires.
 *
 * Dedicated x-button per notice so the user can clear them individually.
 */
export function NoticesBanner({ loginOnly = false }: { loginOnly?: boolean }) {
  const notices = useAgentChatStore((state) => state.notices)
  const dismiss = useAgentChatStore((state) => state.dismissNotice)
  const visible = notices.filter((notice) => (notice.kind === 'pluginLogin') === loginOnly)
  if (!visible.length) return null
  return (
    <div className={loginOnly ? 'max-h-[20vh] shrink-0 space-y-2 overflow-y-auto px-4 pt-2' : 'mb-3 space-y-1.5'} role="status" aria-live="polite">
      {visible.map((notice) => (
        <NoticeRow key={notice.id} notice={notice} dismiss={dismiss} />
      ))}
    </div>
  )
}

function NoticeRow({
  notice,
  dismiss,
}: {
  notice: AgentNotice
  dismiss: (id: string) => void
}): JSX.Element {
  const isWarning = notice.level === 'warning'
  const login = notice.kind === 'pluginLogin'
  const server = notice.details?.server
  useEffect(() => {
    if (!login || isWarning) return
    const timer = window.setTimeout(() => dismiss(notice.id), 4000)
    return () => window.clearTimeout(timer)
  }, [notice, dismiss, login, isWarning])
  const palette = isWarning
    ? 'border-amber-400/35 bg-amber-500/10 text-amber-50'
    : 'border-cyan-400/25 bg-cyan-500/[0.07] text-cyan-100'
  const labelColor = isWarning ? 'text-amber-200/70' : 'text-cyan-200/70'
  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] leading-relaxed ${palette}`}
    >
      {login ? (
        isWarning ? <CircleAlert aria-hidden size={16} className="mt-1 shrink-0" />
          : <Check aria-hidden size={16} className="mt-1 shrink-0" />
      ) : <span className={`text-[9px] uppercase tracking-[0.2em] ${labelColor}`}>{labelFor(notice.kind)}</span>}
      <span className="min-w-0 flex-1 wrap-anywhere">{notice.message}</span>
      {login && isWarning && typeof server === 'string' && server.trim() && <RetryLogin server={server} />}
      <button
        type="button"
        onClick={() => dismiss(notice.id)}
        aria-label="Dismiss notice"
        className="-mr-1 grid size-6 shrink-0 place-items-center rounded opacity-70 hover:opacity-100"
      >
        <X aria-hidden size={14} />
      </button>
    </div>
  )
}

function RetryLogin({ server }: { server: string }) {
  const start = useMcpStore((state) => state.startOAuthLogin)
  const busy = useMcpStore((state) => state.loggingIn != null)
  return (
    <button type="button" disabled={busy} onClick={() => void start(server)}
      className="min-h-6 shrink-0 rounded px-1 underline underline-offset-2 disabled:opacity-50">
      重新登录
    </button>
  )
}

function labelFor(kind: AgentNotice['kind']): string {
  switch (kind) {
    case 'configWarning':
      return 'config'
    case 'deprecation':
      return 'deprecated'
    case 'modelRerouted':
      return 'rerouted'
    case 'hookStarted':
      return 'hook'
    case 'hookCompleted':
      return 'hook done'
    case 'autoApprovalReview':
      return 'auto approve'
    case 'autoApprovalReviewCompleted':
      return 'auto approved'
    case 'contextHighWatermark':
      return 'context'
    case 'attachmentSkipped':
      return 'attachment'
    case 'pgliteReset':
      return 'database'
    case 'historyPersistDegraded':
      return 'history'
    case 'threadContextReset':
      return 'context reset'
    case 'steerFallback':
      return 'new turn'
    case 'steerFailed':
      return 'Steer'
    case 'editBranchDegraded':
      return 'edit'
    case 'toolOutputDetached':
      return 'unassigned'
    case 'pluginLogin':
      return '登录'
  }
}
