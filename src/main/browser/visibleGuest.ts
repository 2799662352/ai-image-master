import { setTimeout as wait } from 'node:timers/promises'
import type { PageBounds } from '../../shared/agentBrowser'

type Surface = {
  current(): boolean
  attached(): boolean
  mount(): void
  measure(): Promise<boolean>
  refresh(): void
}

// Verify what Chromium is actually painting. The native view may claim to be
// visible while its renderer still has the old size, or a hidden document.
export async function ensureVisibleGuest(surface: Surface): Promise<void> {
  const check = () => {
    if (!surface.current()) throw new Error('当前页面已切换或暂停，操作已取消。')
  }
  check()
  if (!surface.attached()) surface.mount()
  for (const ms of [0, 45, 85, 160, 300, 500, 800, 1000]) {
    if (ms) await wait(ms)
    check()
    const ready = await surface.measure()
    check()
    if (ready && surface.attached()) return
    // Allow normal layout to finish first. Re-attach exactly once, never
    // reload the URL, renew a grant or replay a dispatched action.
    if (ms === 160 && !ready) surface.refresh()
    else if (!surface.attached()) surface.mount()
  }
  throw new Error('网页尚未恢复显示，未执行操作。请将此标签切回前台再读取。')
}

export function sameBounds(a: PageBounds, b: PageBounds) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
