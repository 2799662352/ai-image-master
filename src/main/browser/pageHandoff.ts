import { randomUUID } from 'node:crypto'
import type { AssistCommand, ClickPreview, PageCommand, PageShare, BrowserAssistResult } from '../../shared/agentBrowser'

type Change = Extract<PageCommand, { action: 'share' }>
type Grant = PageShare & { threadId: string; revision: number; requestId: string }
const expired = '页面或共享状态已变化，请重新读取当前页面。'

/** One instance per native page. A fresh grant on every transition also
 * invalidates work outstanding across pause + resume on the same document. */
export class PageHandoff {
  private grant?: Grant
  private busy?: Grant
  // Adapted from DSH SessionResources.run (MIT, LICENSE-DeepSeek-Harness.txt).
  // The queue belongs to this page's live grant, never to a global browser.
  private observing = false
  private readonly observers: Array<(ready: boolean) => void> = []

  private cancelObservers() {
    for (const resolve of this.observers.splice(0)) resolve(false)
  }
  private cancelPreview?: () => void
  private epoch = 0

  get activeThread() {
    const g = this.grant
    return g?.access === 'full' && g.control === 'active' ? g.threadId : undefined
  }

  get state(): PageShare | undefined {
    if (!this.grant) return
    const { viewId, access, control, lastAction, waiting, clicking, outcome } = this.grant
    return { viewId, access, control, lastAction, waiting, clicking, outcome }
  }

  revoke() {
    this.cancelObservers()
    this.cancelPreview?.()
    this.grant = undefined
  }

  /** A same-conversation navigation keeps the user's access and control mode,
   * but rotates the view id so work captured for the previous document cannot
   * leak into the next one. */
  carry(revision: number, requestId: string) {
    if (!this.grant) return
    this.replace({ revision, requestId })
  }

  inherit(source: PageHandoff, revision: number, requestId: string) {
    const grant = source.grant
    if (!grant || this.grant) return
    const { threadId, access, control } = grant
    this.grant = { threadId, access, control, revision, requestId, viewId: randomUUID() }
  }

  takeOver(waiting = false) {
    if (this.grant?.control !== 'active') return false
    this.replace({ control: 'manual', waiting })
    return true
  }

  /** A real user gesture wins the current race without changing who owns the
   * page. Ordinary browsing keeps the grant and full permissions intact; only
   * the conflicting Agent action is cancelled. */
  interrupt() {
    if (!this.busy && !this.grant?.clicking && !this.observers.length) return false
    this.epoch++
    this.cancelObservers()
    this.cancelPreview?.()
    if (this.grant) {
      this.grant.clicking = undefined
      this.grant.outcome = undefined
    }
    return true
  }

  private replace(change: Partial<Grant>) {
    this.cancelObservers()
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
    const epoch = this.epoch
    let timer: ReturnType<typeof setTimeout> | undefined
    let resolvePreview!: () => void
    const preview = new Promise<void>(resolve => { resolvePreview = resolve })
    const cancel = () => { if (timer) clearTimeout(timer); resolvePreview() }
    timer = setTimeout(resolvePreview, 850)
    this.cancelPreview = cancel
    notify()
    await preview
    if (this.cancelPreview === cancel) this.cancelPreview = undefined
    return this.grant === g && this.busy === g && this.epoch === epoch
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
    if (cmd.change === 'interrupt') return void this.interrupt()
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
    const canScroll = ['up', 'down', 'left', 'right'].includes(cmd.operation) && g.access !== 'read'
    const full = g.access === 'full' && ['screenshot', 'lock', 'unlock', 'fill', 'back', 'snapshot', 'click', 'select'].includes(cmd.operation)
    if (cmd.operation !== 'read' && !canScroll && !full) {
      throw new Error('当前共享权限不允许此操作。')
    }
    const epoch = this.epoch
    const observing = cmd.operation === 'screenshot' || cmd.operation === 'read' || cmd.operation === 'snapshot'
    if (this.busy) {
      // Never defer a press, a fill or a navigation. Passive calls may
      // follow another observation only while its exact grant remains live.
      if (!observing || !this.observing || this.busy !== g) throw new Error('请等待上一次网页操作完成。')
      if (!await new Promise<boolean>(resolve => this.observers.push(resolve))) throw new Error(expired)
    }
    this.busy = g
    this.observing = observing
    try {
      if (this.grant !== g || epoch !== this.epoch || !current()) throw new Error(expired)
      const active = () => this.grant === g && this.busy === g && this.epoch === epoch && current()
      const result = await execute(active)
      // A real navigation changes the document or hides its opener. Forward
      // only the navigation event, never data from the previous document.
      if ((cmd.operation === 'click' || cmd.operation === 'back') && result.status === 'navigated' && this.epoch === epoch &&
        this.grant?.threadId === g.threadId && this.grant.requestId === g.requestId &&
        this.grant.access === 'full' && this.grant.control === 'active') {
        return { status: 'navigated', navigation: result.navigation, destinationId: result.destinationId }
      }
      if (cmd.operation === 'unlock' && result.locked === false && this.grant === g && this.epoch === epoch) return { locked: false }
      if (!active()) {
        if (cmd.operation === 'click' || cmd.operation === 'fill') return { status: result.status === 'blocked' ? 'blocked' : 'unverified' }
        throw new Error(expired)
      }
      g.lastAction = cmd.operation
      g.outcome = result.status
      return result
    } finally {
      this.cancelPreview?.()
      this.cancelPreview = undefined
      g.clicking = undefined
      // Reserve the slot until the next continuation starts. A failed read
      // must not poison the next one, even if a tool rejects synchronously.
      const next = this.observers.shift()
      if (next) next(true)
      else {
        this.busy = undefined
        this.observing = false
      }
    }
  }
}
