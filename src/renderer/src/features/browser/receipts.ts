import { create } from 'zustand'
import type { PageStatus, PreviewTarget, Receipt } from '../../../../shared/agentBrowser'

type Live = Receipt & {
  id: string
  owner: string
  revision: number
  documentRevision?: number
  retained?: boolean
  sharing?: boolean
  autoShare: boolean
  address?: string
  shotRefs?: PageStatus['shotRefs']
  share?: PageStatus['share']
  mtime?: number
}

export const useReceipts = create<{ pages: Record<string, Live> }>(() => ({ pages: {} }))

export function beginDisplay(id: string, owner: string, requestId: string = crypto.randomUUID(), autoShare = true) {
  useReceipts.setState(s => ({ pages: { ...s.pages, [id]: { id, owner, requestId, autoShare, state: 'requested', revision: -1 } } }))
  return requestId
}

export function resumeDisplay(id: string) {
  const prev = useReceipts.getState().pages[id]
  if (!prev) return
  useReceipts.setState(s => ({ pages: { ...s.pages, [id]: { ...prev, state: 'requested', error: undefined } } }))
}

export function setAutoShare(id: string, requestId: string, enabled: boolean) {
  const prev = useReceipts.getState().pages[id]
  if (prev?.requestId !== requestId) return
  useReceipts.setState(s => ({ pages: { ...s.pages, [id]: { ...prev, autoShare: enabled } } }))
}

export function forgetDisplay(id: string) {
  useReceipts.setState(s => {
    const pages = { ...s.pages }
    delete pages[id]
    return { pages }
  })
}

export function displayStatus(status: PageStatus, uncovered: boolean): boolean {
  const { id, requestId, owner, revision, error } = status
  const prev = useReceipts.getState().pages[id]
  if (!prev || prev.requestId !== requestId || prev.owner !== owner || prev.revision > revision) return false
  const state = error ? 'failed' : status.preparing ? 'requested' : !status.visible || !uncovered ? 'hidden'
    : !status.ready || status.loading ? 'loading' : 'displayed'
  const address = status.ready && status.url ? status.url : prev.address
  const retained = status.retained === true && (uncovered || !!status.share?.locked) && !error && status.ready && !status.loading
  const share = state === 'displayed' || retained ? status.share : undefined
  const sharing = !!status.share && status.share.control === 'active'
  const page: Live = { ...prev, sharing, revision, documentRevision: status.documentRevision, retained, state, error, address, share, shotRefs: status.shotRefs, mtime: status.mtime }
  useReceipts.setState(s => ({ pages: { ...s.pages, [id]: page } }))
  return true
}

export function markDisplay(id: string, requestId: string, state: 'hidden' | 'failed', error?: string) {
  const prev = useReceipts.getState().pages[id]
  if (prev?.requestId !== requestId || (state === 'hidden' && prev.state === 'failed')) return
  useReceipts.setState(s => ({ pages: { ...s.pages, [id]: { ...prev, state, retained: false, error, share: undefined } } }))
}

export function matchesTarget(original: PreviewTarget, target: PreviewTarget, page?: Live) {
  if (target.kind !== 'web') return original.kind === target.kind && original.path === target.path
    && (page?.mtime ?? original.mtime) === target.mtime
  // Match the address that opened the tab. A redirected document may show a
  // different address, but it must not make another tab claim this delivery.
  return original.kind === 'web' && original.url === target.url
}

// MCP receives a bounded, point-in-time receipt. Live cards follow subsequent
// changes independently. Never include the page title, final address or pixels.
export function waitForDisplay(id: string, target: PreviewTarget, active: () => boolean, timeout = 8000): Promise<Receipt> {
  const start = useReceipts.getState().pages[id]
  if (!start) return Promise.resolve({ requestId: '', state: 'expired' })
  const { requestId, owner } = start
  return new Promise(resolve => {
    const finish = (state: Receipt['state']) => {
      clearTimeout(timer)
      unsubscribe()
      resolve({ requestId, state })
    }
    let firstDocument: number | undefined
    const check = (deadline = false) => {
      const page = useReceipts.getState().pages[id]
      if (!page || page.owner !== owner || page.requestId !== requestId) return finish('expired')
      if (!active()) return finish('hidden')
      const doc = page.documentRevision ?? page.revision
      if (doc > 0 && page.state === 'loading') firstDocument ??= doc
      if (firstDocument != null && firstDocument !== doc) return finish('expired')
      if (deadline || (page.state !== 'requested' && page.state !== 'loading')) finish(page.state)
    }
    // A slow response or a minimized window does not supersede a request.
    const timer = setTimeout(() => check(true), timeout)
    const unsubscribe = useReceipts.subscribe(() => check())
    check()
  })
}
