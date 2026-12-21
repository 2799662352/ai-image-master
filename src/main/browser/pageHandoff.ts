import { randomUUID } from 'node:crypto'
import type { AssistCommand, ClickPreview, PageCommand, PageShare, BrowserAssistResult } from '../../shared/agentBrowser'

type Change = Extract<PageCommand, { action: 'share' }>
type Grant = PageShare & { threadId: string; revision: number; requestId: string }
const expired = '页面或共享权限已变化，请由用户重新确认。'

/** One instance per native page. A fresh grant on every transition also
 * invalidates work outstanding across pause + resume on the same document. */
export class PageHandoff {
  private grant?: Grant
  private busy?: Grant
  private cancelPreview?: () => void

  get state(): PageShare | undefined {
    if (!this.grant) return
    const { viewId, access, control, lastAction, waiting, clicking, outcome } = this.grant
    return { viewId, access, control, lastAction, waiting, clicking, outcome }
  }

  revoke() {
    this.cancelPreview?.()
    this.grant = undefined
  }

  takeOver(waiting = false) {
    if (this.grant?.control !== 'active') return false
    this.replace({ control: 'manual', waiting })
    return true
  }

  private replace(change: Partial<Grant>) {
    this.cancelPreview?.()
    this.grant = { ...this.grant!, waiting: undefined, ...change, viewId: randomUUID(), lastAction: undefined,
      clicking: undefined, outcome: undefined }
  }

  // The preview is informational. A takeover, stop or downgrade cancels
  // immediately, even if control is restored before the timer expires.
  async previewClick(target: ClickPreview, notify: () => void) {
    const g = this.grant
    if (!g || g !== this.busy || this.cancelPreview || g.control !== 'active' || g.access !== 'full') return false
    g.clicking = target
    const preview = new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 850)
      this.cancelPreview = () => { clearTimeout(timer); resolve() }
    })
    notify()
    await preview
    this.cancelPreview = undefined
    return this.grant === g && this.busy === g
  }

  change(cmd: Change) {
    const g = this.grant
    if (!cmd.threadId || typeof cmd.threadId !== 'string') throw new Error(expired)
    if ((cmd.change === 'start' || cmd.change === 'startFull') && !g && !cmd.viewId) {
      const { threadId, revision, requestId } = cmd
      this.grant = { threadId, revision, requestId, viewId: randomUUID(), access: cmd.change === 'startFull' ? 'full' : 'read', control: 'active' }
      return
    }
    if (!g || g.revision !== cmd.revision || g.requestId !== cmd.requestId) throw new Error(expired)
    if (cmd.change === 'stop') return this.revoke()
    if (cmd.viewId !== g.viewId) throw new Error(expired)
    // The host promotes a draft only on its first send. No tool accepts this operation.
    if (cmd.change === 'adopt' && g.threadId === 'new-chat' && cmd.threadId !== 'new-chat') {
      return this.replace({ threadId: cmd.threadId })
    }
    if (cmd.threadId !== g.threadId) throw new Error(expired)
    if (cmd.change === 'resume' && g.control !== 'active') return this.replace({ control: 'active' })
    if (g.control !== 'active') throw new Error(expired)
    switch (cmd.change) {
      case 'allowFull': return this.replace({ access: 'full' })
      case 'allowScroll': return this.replace({ access: 'scroll' })
      case 'readOnly': return this.replace({ access: 'read' })
      case 'takeOver': this.takeOver(); return
      case 'pause': return this.replace({ control: 'paused' })
      default: throw new Error(expired)
    }
  }

  async run(cmd: AssistCommand, current: () => boolean,
    execute: (active: () => boolean) => Promise<BrowserAssistResult>): Promise<BrowserAssistResult> {
    const g = this.grant
    if (!g || g.threadId === 'new-chat' || g.threadId !== cmd.threadId || g.viewId !== cmd.viewId ||
      g.revision !== cmd.revision || g.requestId !== cmd.requestId || !current()) throw new Error(expired)
    if (g.control !== 'active') throw new Error('用户已暂停或接管，请等待用户交还。')
    if (cmd.operation === 'handoff') {
      this.takeOver(true)
      return { handedOff: true }
    }
    const canScroll = (cmd.operation === 'up' || cmd.operation === 'down') && g.access !== 'read'
    const canClick = (cmd.operation === 'snapshot' || cmd.operation === 'click') && g.access === 'full'
    const canSelect = cmd.operation === 'select' && g.access === 'full'
    if (cmd.operation !== 'read' && !canScroll && !canClick && !canSelect) {
      throw new Error('当前共享权限不允许此操作。')
    }
    if (this.busy) throw new Error('请等待上一次网页操作完成。')
    this.busy = g
    try {
      const active = () => this.grant === g && current()
      const result = await execute(active)
      if (!active()) {
        if (cmd.operation === 'click') return { status: result.status === 'blocked' ? 'blocked' : 'unverified' }
        throw new Error(expired)
      }
      g.lastAction = cmd.operation
      g.outcome = result.status
      return result
    } finally {
      this.cancelPreview?.()
      this.cancelPreview = undefined
      g.clicking = undefined
      this.busy = undefined
    }
  }
}
