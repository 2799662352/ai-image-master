import { BaseWindow, type Session, type WebContentsView } from 'electron'
import type { PageHandoff } from './pageHandoff'

type Guest = { id: string; owner: string; view: WebContentsView; handoff: PageHandoff; local?: unknown; target?: { kind: string } }
type Lease = { thread: string; timer: ReturnType<typeof setTimeout> }

/** Native ownership survives React pane unmounts. A lease is for one live
 * conversation and partition, never a URL, selected window or page title. */
export class BrowserRuntime<T extends Guest> {
  readonly pages = new Map<string, T>()
  private sessions = new Map<string, Session>()
  private leases = new Map<string, Lease>()
  private parked = new Map<string, { page: T; window: BaseWindow }>()

  constructor(private onExpire: (owner: string) => void) {}

  session(owner: string, create: () => Session) {
    const session = this.sessions.get(owner) ?? create()
    this.sessions.set(owner, session)
    return session
  }

  hasLease(owner: string) { return this.leases.has(owner) }

  locked(page: T) {
    const lease = this.leases.get(page.owner)
    return !!lease && (!page.local || page.target?.kind === 'html') && lease.thread === page.handoff.activeThread
  }

  renew(page: T) {
    const thread = page.handoff.activeThread
    if ((page.local && page.target?.kind !== 'html') || !thread || this.pages.get(page.id) !== page) throw new Error('当前页面不能独占操作')
    const owner = page.owner
    this.unlock(owner)
    const timer = setTimeout(() => {
      if (this.leases.get(owner)?.timer !== timer) return
      this.unlock(owner)
      this.onExpire(owner)
    }, 120_000)
    this.leases.set(owner, { thread, timer })
  }

  unlock(owner: string, thread?: string) {
    const lease = this.leases.get(owner)
    if (!lease || (thread && thread !== lease.thread)) return
    clearTimeout(lease.timer)
    this.leases.delete(owner)
  }

  detached(page: T) {
    return this.parked.get(page.owner)?.page === page
  }

  // Preserve the guest and exact viewport, including scroll, media and references.
  park(page: T) {
    if (this.detached(page)) return
    if (this.parked.has(page.owner)) throw new Error('已有后台标签')
    const { width, height } = page.view.getBounds()
    const window = new BaseWindow({ width, height, frame: false, show: false, focusable: false, skipTaskbar: true })
    this.parked.set(page.owner, { page, window })
    window.contentView.addChildView(page.view)
    page.view.setBounds({ x: 0, y: 0, width, height })
    page.view.setVisible(true)
    page.view.webContents.setAudioMuted(true)
    page.view.webContents.setBackgroundThrottling(false)
  }

  release(owner: string) {
    const entry = this.parked.get(owner)
    if (!entry) return
    this.parked.delete(owner)
    const { window, page } = entry
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(page.view)
      window.destroy()
    }
    return page
  }

  remove(page: T) {
    if (this.detached(page)) this.release(page.owner)
    this.pages.delete(page.id)
    const remaining = [...this.pages.values()].filter(p => p.owner === page.owner)
    if (!remaining.some(p => !p.local)) this.sessions.delete(page.owner)
    if (!remaining.some(p => this.locked(p))) this.unlock(page.owner)
  }
}
