import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { MouseInputEvent, WebContents } from 'electron'
import type { AssistCommand, BrowserAssistResult, ClickPreview, ViewportResult } from '../../shared/agentBrowser'
import { observeElements } from './webElements'

type Point = { x: number; y: number }
type Preview = (target: ClickPreview) => Promise<boolean>

/** One instance per WebContentsView. Never use a global flag, focus change
 * or grace interval to suppress manual takeover. */
export class PageActions {
  private frame?: { viewId: string; snapshotId: string }
  private previewId?: string
  private sending?: MouseInputEvent
  private dispatched?: { navigation?: BrowserAssistResult }

  // Record a native event only between dispatch and completion. Do not infer
  // a successful page load, playback or remote action from this event.
  navigated(destinationId?: string) {
    const pending = this.dispatched
    // Sites can rewrite the opener history synchronously before window.open.
    // The first actual child is a stronger signal than the opener's URL change.
    if (pending && (!pending.navigation || (destinationId && !pending.navigation.destinationId))) pending.navigation = {
      status: 'navigated', navigation: destinationId ? 'newTab' : 'sameTab', destinationId,
    }
  }

  hasDispatched() { return !!this.dispatched }

  constructor(private wc: WebContents) {}

  invalidate() {
    const id = this.frame?.snapshotId ?? this.previewId
    this.frame = undefined
    this.dispatched = undefined
    this.previewId = undefined
    if (id) void observeElements(this.wc, { operation: 'clear', snapshotId: id })
  }

  // On Electron 45 before-mouse-event runs *inside* sendInputEvent. Consume
  // exactly one matching press. Asynchronous/unexpected input wins by default.
  ownInput(mouse: MouseInputEvent) {
    const p = this.sending
    if (!p || mouse.type !== p.type || mouse.x !== p.x || mouse.y !== p.y ||
        (p.type !== 'mouseMove' && (mouse.button !== 'left' || mouse.clickCount !== 1))) return false
    this.sending = undefined
    return true
  }

  private send(input: MouseInputEvent) {
    this.sending = input
    try { this.wc.sendInputEvent(input) } finally { this.sending = undefined }
  }

  private press(point: Point) {
    try {
      this.send({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    } finally {
      if (!this.wc.isDestroyed()) this.send({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    }
  }

  async snapshot(viewId: string, active: () => boolean): Promise<ViewportResult> {
    // Let a just-expanded toolbar or newly resumed native view settle before
    // issuing references. Still check the viewport again at every action.
    await wait(80)
    if (!active()) throw new Error('页面已变化。')
    const snapshotId = randomUUID()
    // SPA shells can finish the main document well before mounting their
    // first controls. Wait only for empty snapshots on the same live grant.
    let result = await observeElements(this.wc, { operation: 'snapshot', snapshotId })
    for (const ms of [150, 350, 650, 1000]) {
      if (!active() || !result?.elements || result.elements.length || result.clipped) break
      await wait(ms)
      if (!active()) break
      result = await observeElements(this.wc, { operation: 'snapshot', snapshotId })
    }
    if (!result?.elements || !active()) {
      void observeElements(this.wc, { operation: 'clear', snapshotId })
      throw new Error('无法读取可见控件，请检查页面和共享状态。')
    }
    this.frame = { viewId, snapshotId }
    return { snapshotId, elements: result.elements, truncated: result.clipped }
  }

  async click(cmd: AssistCommand, active: () => boolean, showPreview: Preview,
    pointer?: { move(point: Point, zoom: number, label: string): void; press(): void }): Promise<BrowserAssistResult> {
    const { viewId, snapshotId, target } = cmd
    const stale = { status: 'stale' } as const
    const uncertain = { status: 'unverified' } as const
    if (!snapshotId || !target || !/^e[1-9]\d{0,2}$/.test(target) ||
      this.frame?.viewId !== viewId || this.frame.snapshotId !== snapshotId) return stale
    this.frame = undefined
    this.previewId = snapshotId
    const wc = this.wc
    const read = (operation: 'preview' | 'check' | 'arm' | 'result' | 'clear', zoom?: number) =>
      observeElements(wc, { operation, snapshotId, target, zoom })
    let sent = false
    try {
      const preview = await read('preview')
      if (!preview?.item || !active()) return stale
      const filling = cmd.operation === 'fill'
      if (filling !== ['textbox', 'searchbox'].includes(preview.item.role)) return stale
      if (preview.point) pointer?.move(preview.point, wc.getZoomFactor(), (filling ? 'Fill ' : 'Click ') + preview.item.label)
      if (!await showPreview({ filling, label: preview.item.label, ref: target, destination: preview.destination }) || !active())
        return { status: 'blocked' }

      // Move first: hover menus can cover or replace the original target.
      const before = await read('check')
      if (!before?.point || !active()) return stale
      const zoom = wc.getZoomFactor()
      const point = { x: Math.round(before.point.x * zoom), y: Math.round(before.point.y * zoom) }
      this.send({ type: 'mouseMove', ...point })
      await wait(80)
      if (!active()) return stale
      const final = await read('arm', zoom)
      if (!final?.point || !active() || Math.abs(zoom - wc.getZoomFactor()) > 0.0001 ||
        Math.round(final.point.x * zoom) !== point.x || Math.round(final.point.y * zoom) !== point.y) return stale

      pointer?.press()
      sent = true
      const pending: { navigation?: BrowserAssistResult } = {}
      this.dispatched = pending
      if (filling) {
        const result = await observeElements(wc, { operation: 'fill', snapshotId, target, text: cmd.text })
        if (!active() || !result?.observedState) return uncertain
        const { observedState } = result
        return { status: observedState === 'value=matched' ? 'verified' : 'blocked', observedState }
      }
      this.press(point)
      for (const interval of [60, 140, 300, 500]) {
        await wait(interval)
        if (pending.navigation) return pending.navigation
        if (!active()) return uncertain
        const result = await read('result')
        if (pending.navigation) return pending.navigation
        if (active() && result?.observedState) return { status: 'verified', observedState: result.observedState }
      }
      return uncertain
    } catch {
      return sent ? uncertain : stale
    } finally {
      this.dispatched = undefined
      this.previewId = undefined
      void read('clear')
    }
  }
}
