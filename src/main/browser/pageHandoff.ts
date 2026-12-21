import { randomUUID } from 'node:crypto'
import type { AssistCommand, PageCommand, PageShare, ViewportResult } from '../../shared/agentBrowser'

type Change = Extract<PageCommand, { action: 'share' }>
type Grant = PageShare & { threadId: string; revision: number; requestId: string }
const expired = '页面或共享权限已变化，请由用户重新确认。'

/** One instance per native page. A fresh grant on every transition also
 * invalidates work outstanding across pause + resume on the same document. */
export class PageHandoff {
  private grant?: Grant
  private busy?: Grant

  get state(): PageShare | undefined {
    if (!this.grant) return
    const { viewId, access, control, lastAction } = this.grant
    return { viewId, access, control, lastAction }
  }

  revoke() {
    this.grant = undefined
  }

  takeOver() {
    if (this.grant?.control !== 'active') return false
    this.replace({ control: 'manual' })
    return true
  }

  private replace(change: Partial<Grant>) {
    this.grant = { ...this.grant!, ...change, viewId: randomUUID(), lastAction: undefined }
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
      case 'allowScroll': return this.replace({ access: 'scroll' })
      case 'readOnly': return this.replace({ access: 'read' })
      case 'takeOver': this.takeOver(); return
      case 'pause': return this.replace({ control: 'paused' })
      default: throw new Error(expired)
    }
  }

  async run(cmd: AssistCommand, current: () => boolean, execute: () => Promise<ViewportResult>) {
    const g = this.grant
    if (!g || g.threadId === 'new-chat' || g.threadId !== cmd.threadId || g.viewId !== cmd.viewId ||
      g.revision !== cmd.revision || g.requestId !== cmd.requestId || !current()) throw new Error(expired)
    if (g.control !== 'active') throw new Error('用户已暂停或接管，请等待用户交还。')
    if (cmd.operation === 'handoff') {
      this.takeOver()
      return { handedOff: true }
    }
    if (cmd.operation !== 'read' && !(['up', 'down'].includes(cmd.operation) && g.access === 'scroll')) {
      throw new Error('当前仅允许读取可见文字。')
    }
    if (this.busy === g) throw new Error('请等待上一次网页操作完成。')
    this.busy = g
    try {
      const result = await execute()
      if (this.grant !== g || !current()) throw new Error(expired)
      g.lastAction = cmd.operation
      return result
    } finally {
      if (this.busy === g) this.busy = undefined
    }
  }
}
