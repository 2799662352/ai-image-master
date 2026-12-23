/** Renderer and main exchange only plain records. A page is never given this bridge. */
export type PreviewTarget =
  | { kind: 'web'; url: string }
  | { kind: 'html'; path: string; mtime?: number }
  | { kind: 'file'; path: string; mtime?: number }
export type PageKey = { id: string; owner: string }
export type PageBounds = { x: number; y: number; width: number; height: number }
export type ShotRef = {
  shot: string
  field: 'title' | 'description' | 'image' | 'caption' | 'shot'
  version?: string
}
export type ElementInfo = { tag: string; name: string; path: string; position: PageBounds; html: string }
export type HitArea = PageBounds & (
  | { field: ShotRef['field']; ref?: ShotRef; ambiguous?: boolean; element?: never }
  | { field: 'element'; element: ElementInfo; ref?: never; ambiguous?: never }
)
export type BrowserElement = {
  ref: string
  role: 'button' | 'link' | 'tab' | 'summary' | 'textbox' | 'searchbox'
  label: string
  bounds: PageBounds
  state?: string
  opensNewTab?: boolean
  bilibiliVideoId?: string
}
export type ClickStatus = 'navigated' | 'verified' | 'unverified' | 'blocked' | 'stale'
export type ClickPreview = { filling?: boolean; label: string; ref: string; destination?: string }
export type BrowserTabEvent = PageKey & { requestId: string } & (
  | { action: 'opened'; url: string; openerId: string; openerRequestId: string; background: boolean; autoShare: boolean }
  | { action: 'closed' }
)
export type TargetMap = { areas: HitArea[]; refs: ShotRef[]; clipped: boolean }
export type CaptureResult = { image: string; targets?: TargetMap; sessionId?: string }
export type PageShare = {
  viewId: string
  access: 'read' | 'scroll' | 'full'
  control: 'active' | 'paused' | 'manual'
  locked?: boolean
  lastAction?: 'lock' | 'unlock' | 'screenshot' | 'left' | 'right' | 'fill' | 'back' | 'read' | 'up' | 'down' | 'snapshot' | 'click' | 'select'
  waiting?: boolean
  clicking?: ClickPreview
  outcome?: ClickStatus
}
export type ShareChange = 'startFull' | 'allowFull' | 'start' | 'allowScroll' | 'readOnly' | 'pause' | 'takeOver' | 'resume' | 'stop' | 'adopt' | 'interrupt'
type ShareScope = PageKey & { requestId: string; revision: number; threadId: string }
export type AssistCommand = ShareScope & {
  action: 'assist'
  /** Set by the host for interactions in a running, full-access chat. */
  autoLock?: boolean
  fullPage?: boolean
  screenshot?: boolean
  text?: string
  operation: 'lock' | 'unlock' | 'screenshot' | 'left' | 'right' | 'fill' | 'back' | 'read' | 'up' | 'down' | 'handoff' | 'snapshot' | 'click' | 'select'
  snapshotId?: string
  target?: string
  viewId: string
}
export type ViewportResult = {
  atLeft?: boolean
  atRight?: boolean
  atTop?: boolean
  atBottom?: boolean
  handedOff?: boolean
  untrustedText?: string
  truncated?: boolean
  moved?: boolean
  snapshotId?: string
  elements?: BrowserElement[]
  status?: ClickStatus
  observedState?: string
  navigation?: 'newTab' | 'sameTab'
  bilibiliVideoId?: string
  media?: { paused: boolean; currentTime: number; ended: boolean }
}
type PreviewCommand = PageKey & (
  | { action: 'prepare'; target: { kind: 'web'; url: string }; requestId: string; threadId: string }
  | { action: 'endTurn'; threadId: string }
  | { action: 'show'; target: PreviewTarget; bounds: PageBounds; requestId: string }
  | { action: 'navigate'; url: string }
  | { action: 'locate'; requestId: string; revision: number; ref: ShotRef }
  | { action: 'back' | 'forward' | 'reload' | 'hide' | 'close' }
  | { action: 'capture' | 'thumbnail'; revision: number; requestId: string; viewId?: string }
)
export type PageCommand = PreviewCommand | AssistCommand
  | (ShareScope & { action: 'share'; change: ShareChange; viewId?: string })
export interface PageStatus extends PageKey {
  /** Stable through same-document history updates, unlike action revisions. */
  documentRevision?: number
  preparing?: boolean
  retained?: boolean
  title: string
  url: string
  requestId: string
  ready: boolean
  visible: boolean
  loading: boolean
  back: boolean
  forward: boolean
  revision: number
  error?: string
  mtime?: number
  shotRefs?: ShotRef[]
  share?: PageShare
}
// Annotation captures stay in the host. Optional visual checks use a separate JPEG.
export type BrowserAssistResult = ViewportResult & {
  // Native tab identity is used only for routing the navigation receipt.
  destinationId?: string
  acquiredLock?: boolean
  locked?: boolean
  screenshotJpeg?: string
  screenshotUnavailable?: boolean
  returnToOpener?: boolean
  selection?: CaptureResult & { width: number; height: number }
}
export interface BrowserBridge {
  assist(command: AssistCommand): Promise<BrowserAssistResult>
  request(command: Exclude<PageCommand, AssistCommand>): Promise<string | CaptureResult | void>
  onTab(listener: (event: BrowserTabEvent) => void): () => void
  subscribe(listener: (status: PageStatus) => void): () => void
}
export type Delivery = { path: string; description?: string; mtime: number; size: number }
export const MAX_LIVE_PAGES = 12
export type DisplayState = 'requested' | 'loading' | 'displayed' | 'hidden' | 'failed' | 'expired'
export type Receipt = { requestId: string; state: DisplayState; error?: string }
export type Presentation = { files: Delivery[]; url?: string; opened: boolean; display?: Receipt }

function readReceipt(value: unknown): { display?: Receipt } {
  if (!value || typeof value !== 'object') return {}
  const { requestId, state, error } = value as Receipt
  if (typeof requestId !== 'string' || requestId.length > 80 ||
    !['requested', 'loading', 'displayed', 'hidden', 'failed', 'expired'].includes(state)) return {}
  return { display: { requestId, state, ...(typeof error === 'string' ? { error: error.slice(0, 220) } : {}) } }
}

export const isHtml = (path: string) => /\.html?$/i.test(path)
export function webAddress(value: string): string | null {
  const raw = value.trim()
  if (!raw || raw.length > 8192 || /[\u0000-\u001f\\]/.test(raw)) return null
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(raw)
  if (!local && /^[a-z][a-z\d+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)
    && !/^[\w.-]+\.\w+:\d+(?:[/?#]|$)/.test(raw)) return null
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : (local ? 'http://' : 'https://') + raw)
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null
    return u.href
  } catch { return null }
}

export function presentationFromResult(raw: unknown): Presentation | undefined {
  if (!raw || typeof raw !== 'object') return
  const result = raw as Record<string, unknown>
  let data = result.structuredContent ?? result.structured_content
  if (!data && Array.isArray(result.content) && typeof result.content[0]?.text === 'string') {
    try { data = JSON.parse(result.content[0].text) } catch { return }
  }
  if (!data || typeof data !== 'object') return
  const { files, url, opened, display } = data as Presentation
  if (typeof opened !== 'boolean') return
  if (typeof url === 'string' && webAddress(url) === url) return { files: [], url, opened, ...readReceipt(display) }
  if (!Array.isArray(files) || !files.length || files.length > 8) return
  if (!files.every(f => f && typeof f.path === 'string' && f.path.length > 0 && f.path.length <= 4096
    && (f.description == null || typeof f.description === 'string')
    && Number.isFinite(f.mtime) && Number.isFinite(f.size))) return
  return { files, opened, ...readReceipt(display) }
}
