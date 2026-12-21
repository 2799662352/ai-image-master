import { randomUUID } from 'node:crypto'
import type { AssistCommand, ClickReview, PageCommand, PageShare, ViewportResult } from '../../shared/agentBrowser'

type Change = Extract<PageCommand, { action: 'share' }>
type Grant = PageShare & { threadId: string; revision: number; requestId: string }
const expired = '页面或共享权限已变化，请由用户重新确认。'

/** One instance per native page. A fresh grant on every transition also
 * invalidates work outstanding across pause + resume on the same document. */
export class PageHandoff {
  private grant?: Grant
  private busy?: Grant
  private answer?: (approved: boolean) => void

  get state(): PageShare | undefined {
    if (!this.grant) return
    const { viewId, access, control, lastAction, review, clicking, outcome } = this.grant
    return { viewId, access, control, lastAction, review, clicking, outcome }
  }

  revoke() {
    this.answer?.(false)
    this.grant = undefined
  }

  takeOver() {
    if (this.grant?.control !== 'active') return false
    this.replace({ control: 'manual' })
    return true
  }

  private replace(change: Partial<Grant>) {
    this.answer?.(false)
    this.grant = { ...this.grant!, ...change, viewId: randomUUID(), lastAction: undefined,
      review: undefined, clicking: undefined, outcome: undefined }
  }

  // The host UI alone holds the review ID. Approval is single-use, tied to
  // this exact running action, and never survives an ownership transition.
  confirm(target: Omit<ClickReview, 'id'>, notify: () => void): Promise<boolean> {
    const g = this.grant
    if (!g || g !== this.busy || this.answer || g.access !== 'click' || g.control !== 'active') return Promise.resolve(false)
    g.review = { ...target, id: randomUUID() }
    return new Promise(resolve => {
      const timer = setTimeout(() => this.answer?.(false), 60_000)
      this.answer = approved => {
        clearTimeout(timer)
        this.answer = undefined
        g.review = undefined
        if (approved) g.clicking = target.label
        resolve(approved)
      }
      notify()
    })
  }

  change(cmd: Change) {
    const g = this.grant
    if (!cmd.threadId || typeof cmd.threadId !== 'string') throw new Error(expired)
    if (cmd.change === 'start' && !g && !cmd.viewId) {
      const { threadId, revision, requestId } = cmd
      this.grant = { threadId, revision, requestId, viewId: randomUUID(), access: 'read', control: 'active' }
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
      case 'approveClick':
      case 'denyClick':
        if (!g.review || g.review.id !== cmd.reviewId || !this.answer) throw new Error(expired)
        return this.answer(cmd.change === 'approveClick')
      case 'allowClick': return this.replace({ access: 'click' })
      case 'allowScroll': return this.replace({ access: 'scroll' })
      case 'readOnly': return this.replace({ access: 'read' })
      case 'takeOver': this.takeOver(); return
      case 'pause': return this.replace({ control: 'paused' })
      default: throw new Error(expired)
    }
  }

  async run(cmd: AssistCommand, current: () => boolean,
    execute: (active: () => boolean) => Promise<ViewportResult>): Promise<ViewportResult> {
    const g = this.grant
    if (!g || g.threadId === 'new-chat' || g.threadId !== cmd.threadId || g.viewId !== cmd.viewId ||
      g.revision !== cmd.revision || g.requestId !== cmd.requestId || !current()) throw new Error(expired)
    if (g.control !== 'active') throw new Error('用户已暂停或接管，请等待用户交还。')
    if (cmd.operation === 'handoff') {
      this.takeOver()
      return { handedOff: true }
    }
    const canScroll = (cmd.operation === 'up' || cmd.operation === 'down') && g.access !== 'read'
    const canClick = (cmd.operation === 'snapshot' || cmd.operation === 'click') && g.access === 'click'
    if (cmd.operation !== 'read' && !canScroll && !canClick) {
      throw new Error('当前仅允许读取可见文字。')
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
      this.answer?.(false)
      g.clicking = undefined
      this.busy = undefined
    }
  }
}
