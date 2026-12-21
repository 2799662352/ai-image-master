import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { MouseInputEvent, WebContents } from 'electron'
import type { AssistCommand, ClickReview, ViewportResult } from '../../shared/agentBrowser'
import { observeElements } from './webElements'

type Point = { x: number; y: number }
type Confirm = (target: Omit<ClickReview, 'id'>) => Promise<boolean>

/** One instance per WebContentsView. Never use a global flag, focus change
 * or grace interval to suppress manual takeover. */
export class PageActions {
  private frame?: { viewId: string; snapshotId: string }
  private sending?: Point

  constructor(private wc: WebContents) {}

  invalidate() {
    const id = this.frame?.snapshotId
    this.frame = undefined
    if (id) void observeElements(this.wc, { operation: 'clear', snapshotId: id })
  }

  // On Electron 45 before-mouse-event runs *inside* sendInputEvent. Consume
  // exactly one matching press. Asynchronous/unexpected input wins by default.
  ownPress(mouse: MouseInputEvent) {
    const p = this.sending
    if (!p || mouse.type !== 'mouseDown' || mouse.button !== 'left' ||
        mouse.x !== p.x || mouse.y !== p.y || mouse.clickCount !== 1) return false
    this.sending = undefined
    return true
  }

  private press(point: Point) {
    this.sending = point
    try {
      this.wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    } finally {
      this.sending = undefined
      if (!this.wc.isDestroyed()) this.wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    }
  }

  async snapshot(viewId: string, active: () => boolean): Promise<ViewportResult> {
    // Let a just-expanded toolbar or newly resumed native view settle before
    // issuing references. Still check the viewport again at every action.
    await wait(80)
    if (!active()) throw new Error('页面已变化。')
    const snapshotId = randomUUID()
    const result = await observeElements(this.wc, { operation: 'snapshot', snapshotId })
    if (!result?.elements || !active()) {
      void observeElements(this.wc, { operation: 'clear', snapshotId })
      throw new Error('无法读取可见控件，请检查页面和共享状态。')
    }
    this.frame = { viewId, snapshotId }
    return { snapshotId, elements: result.elements, truncated: result.clipped }
  }

  async click(cmd: AssistCommand, active: () => boolean, confirm: Confirm): Promise<ViewportResult> {
    const { viewId, snapshotId, target } = cmd
    const stale = { status: 'stale' } as const
    const uncertain = { status: 'unverified' } as const
    if (!snapshotId || !target || !/^e[1-9]\d{0,2}$/.test(target) ||
      this.frame?.viewId !== viewId || this.frame.snapshotId !== snapshotId) return stale
    this.frame = undefined
    const wc = this.wc
    const read = (operation: 'preview' | 'check' | 'arm' | 'result' | 'clear', zoom?: number) =>
      observeElements(wc, { operation, snapshotId, target, zoom })
    let sent = false
    try {
      const preview = await read('preview')
      if (!preview?.item || !active()) return stale
      if (!await confirm({ label: preview.item.label, ref: target, destination: preview.destination }) || !active())
        return { status: 'blocked' }

      // The review is inline, so the viewport must keep its dimensions.
      // Move first: hover menus can cover or replace the original target.
      const before = await read('check')
      if (!before?.point || !active()) return stale
      const zoom = wc.getZoomFactor()
      const point = { x: Math.round(before.point.x * zoom), y: Math.round(before.point.y * zoom) }
      wc.sendInputEvent({ type: 'mouseMove', ...point })
      await wait(80)
      if (!active()) return stale
      const final = await read('arm', zoom)
      if (!final?.point || !active() || Math.abs(zoom - wc.getZoomFactor()) > 0.0001 ||
        Math.round(final.point.x * zoom) !== point.x || Math.round(final.point.y * zoom) !== point.y) return stale

      sent = true
      this.press(point)
      // Confirm only target-specific state changes after a trusted click.
      // A navigation revokes sharing. Never read the new document implicitly.
      for (const interval of [60, 140, 300]) {
        await wait(interval)
        if (!active()) return uncertain
        const result = await read('result')
        if (active() && result?.observedState) return { status: 'verified', observedState: result.observedState }
      }
      return uncertain
    } catch {
      return sent ? uncertain : stale
    } finally {
      void read('clear')
    }
  }
}
