/**
 * Persistence for codex-generated image bubbles.
 *
 * The agent chat timeline is rehydrated from the codex thread (app-server DB)
 * on reload / thread switch. Images produced by our in-app `generate_image`
 * tool are rendered as *renderer-synthetic* artifact bubbles that never enter
 * that thread, so they vanish on reload. We bridge that gap WITHOUT bloating
 * storage: instead of caching base64, we persist a tiny anchor that points at
 * the already-cloud-persisted history record (the "history bucket"). On thread
 * load we re-resolve each anchor to the history item's current URLs (which are
 * R2/COS URLs once the async upload settles) and rebuild the bubble.
 *
 * Storage shape (localStorage, JSON):
 *   { "<threadId>": [ { id, createdAt, prompt?, historyId, afterItemId?, afterOffset? } , ... ] }
 */

import type { AttachmentRef, Message, TimelineItem } from '../../../../types/agent-timeline'
import { isExpiredSignedUrl } from '../../components/shared/media/mediaFallback'
import { deriveArtifactFileName } from './buildLightArtifacts'

export interface CodexArtifactAnchor {
  /** Stable id for the rebuilt assistant message (dedupes re-merges). */
  id: string
  /** Epoch ms; used to order the rebuilt bubble within the timeline. */
  createdAt: number
  /** Prompt that produced the image (shown if the history record is gone). */
  prompt?: string
  /** History record id — the source of truth for the durable image URLs. */
  historyId: number | string
  /**
   * Media kind of the generated artifacts. Drives the rebuilt AttachmentRef's
   * kind/mime/name so video bubbles re-render as playable videos instead of
   * broken <img> tags. Absent (legacy anchors) means image.
   */
  kind?: 'image' | 'video'
  /**
   * Local saved file paths returned by the generate_image MCP tool. These are
   * tiny strings but make reload/edit resilient while the history record still
   * contains `pending:*` placeholders or when async R2/COS upload has not
   * settled yet.
   */
  paths?: string[]
  /**
   * Timeline item this image was opened after. Captured when the bubble is
   * created, because the persisted assistant row is one flat list of Codex
   * items and does not contain this synthetic bubble. Absent on anchors
   * written before the cursor existed — those still fall back to "under the
   * turn".
   */
  afterItemId?: string
  /**
   * `content.length` of that text/reasoning item at insert time. The same
   * item can keep growing after the image; on reload the stored text is the
   * whole thing and is split at this offset. Absent means "after the whole
   * item".
   */
  afterOffset?: number
}

/**
 * Where a generating bubble was inserted into the live timeline.
 * `afterOffset` is only set for text and reasoning.
 */
export interface ImageInsertCursor {
  afterItemId: string
  afterOffset?: number
}

const STORAGE_KEY = 'catimation:codex-artifacts:v1'
/** Cap per-thread anchors so a long-lived thread can't grow unbounded. */
const MAX_PER_THREAD = 100

type Store = Record<string, CodexArtifactAnchor[]>

function readStore(): Store {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {}
  } catch {
    return {}
  }
}

function writeStore(store: Store): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Quota / unavailable: persistence is best-effort, never throw into the
    // generation path.
  }
}

/** Append an anchor for `threadId`, keeping only the newest `MAX_PER_THREAD`. */
export function recordCodexArtifact(threadId: string, anchor: CodexArtifactAnchor): void {
  if (!threadId) return
  const store = readStore()
  const existing = store[threadId] ?? []
  // Replace on id collision so a re-record updates in place.
  const next = existing.filter((a) => a.id !== anchor.id)
  next.push(anchor)
  store[threadId] = next.slice(-MAX_PER_THREAD)
  writeStore(store)
}

/** Anchors for `threadId`, oldest-first. */
export function getCodexArtifacts(threadId: string): CodexArtifactAnchor[] {
  if (!threadId) return []
  const store = readStore()
  return store[threadId] ?? []
}

/**
 * Last server-backed item already on screen. Artifact bubbles and choice
 * cards are renderer-local: their ids are not in the reloaded Codex row, so
 * anchoring to them could not be found again. Walk past them to the text (or
 * tool card) the image actually interrupted.
 */
export function captureImageInsertCursor(messages: readonly Message[]): ImageInsertCursor | undefined {
  for (let m = messages.length - 1; m >= 0; m -= 1) {
    const items = messages[m].items
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      if (item.type === 'artifact' || item.type === 'choiceRequest') continue
      if (item.type === 'text' || item.type === 'reasoning') {
        return { afterItemId: item.id, afterOffset: item.content.length }
      }
      return { afterItemId: item.id }
    }
  }
  return undefined
}

const cursorsByBubbleId = new Map<string, ImageInsertCursor>()

/** Remember the live insert slot for a bubble until its anchor is written or the bubble fails. */
export function rememberImageInsertCursor(bubbleItemId: string, cursor: ImageInsertCursor | undefined): void {
  if (!cursor) {
    cursorsByBubbleId.delete(bubbleItemId)
    return
  }
  cursorsByBubbleId.set(bubbleItemId, cursor)
}

/** Read and drop the cursor captured for this bubble. Missing means there was nothing to restore. */
export function takeImageInsertCursor(bubbleItemId: string | undefined): ImageInsertCursor | undefined {
  if (!bubbleItemId) return undefined
  const cursor = cursorsByBubbleId.get(bubbleItemId)
  cursorsByBubbleId.delete(bubbleItemId)
  return cursor
}

/** Fields to spread onto an anchor. Empty when the bubble had no server-backed item in front of it. */
export function imageInsertCursorFields(
  cursor: ImageInsertCursor | undefined,
): Pick<CodexArtifactAnchor, 'afterItemId' | 'afterOffset'> {
  if (!cursor || cursor.afterItemId.length === 0) return {}
  const afterOffset = cursor.afterOffset
  return {
    afterItemId: cursor.afterItemId,
    ...(typeof afterOffset === 'number' && Number.isFinite(afterOffset)
      ? { afterOffset: Math.max(0, Math.floor(afterOffset)) }
      : {}),
  }
}

/** Drop all anchors for `threadId` (e.g. when the thread is deleted). */
export function clearCodexArtifacts(threadId: string): void {
  if (!threadId) return
  const store = readStore()
  if (!(threadId in store)) return
  delete store[threadId]
  writeStore(store)
}

/** Resolves a history record id to its current (durable) image URLs. */
export type ResolveHistoryUrls = (historyId: number | string) => string[] | undefined

/**
 * Injected at app bootstrap (where the history service is constructed) so the
 * chat store can rehydrate bubbles WITHOUT statically importing the service
 * layer — that import graph pulls in `window.addEventListener` side-effects
 * that break minimal test environments. Null until wired (and in unit tests).
 */
let historyUrlResolver: ResolveHistoryUrls | null = null

export function setHistoryUrlResolver(resolver: ResolveHistoryUrls | null): void {
  historyUrlResolver = resolver
}

/**
 * Re-merge codex image bubbles persisted for `threadId` into the server-loaded
 * timeline, resolving durable URLs via the injected resolver. No-op passthrough
 * when no resolver is wired (e.g. before bootstrap, or in tests).
 */
export function rehydrateCodexArtifacts(threadId: string, messages: Message[]): Message[] {
  if (!historyUrlResolver) return messages
  try {
    return mergeCodexArtifacts(threadId, messages, historyUrlResolver)
  } catch {
    return messages
  }
}

function toFileUrl(filePath: string): string {
  // Avoid importing node:url into the renderer bundle; this is enough for local
  // Windows paths and keeps the stored anchor as plain filesystem strings.
  return `file:///${filePath.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1:')}`
}

function anchorLocalFileUrls(anchor: CodexArtifactAnchor): string[] {
  return (anchor.paths ?? [])
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
    .map(toFileUrl)
}

/**
 * Durable URLs for the bubble, best first. The history record normally holds
 * our own COS URL (permanent). When the async COS relay failed it still holds
 * the model's presigned URL, which dies after a few hours — those are dropped
 * here (they would 403 for certain) so the local copies saved by the tool are
 * what gets rendered instead.
 */
function resolveAnchorUrls(anchor: CodexArtifactAnchor, resolveUrls: ResolveHistoryUrls): string[] {
  const urls = (resolveUrls(anchor.historyId) ?? []).filter(
    (u) => typeof u === 'string' && u.length > 0 && !u.startsWith('pending:') && !isExpiredSignedUrl(u),
  )
  if (urls.length > 0) return urls
  return anchorLocalFileUrls(anchor)
}

function toArtifactRefs(anchor: CodexArtifactAnchor, urls: string[]): AttachmentRef[] {
  const isVideo = anchor.kind === 'video'
  const locals = anchorLocalFileUrls(anchor)
  return urls.map((uri, i) => {
    // Local copy #i backs remote url #i (same order as the tool saved them);
    // any remaining copies are appended so a missing index still has a shot.
    const ordered = locals[i] ? [locals[i], ...locals.filter((_, j) => j !== i)] : locals
    const fallbackUris = ordered.filter((u) => u !== uri)
    const isSvg = !isVideo && (/^data:image\/svg\+xml/i.test(uri) || /\.svg(?:[?#]|$)/i.test(uri))
    return {
      id: `${anchor.id}-${i}`,
      kind: isVideo ? ('video' as const) : ('image' as const),
      name: deriveArtifactFileName(uri, isVideo ? 'video' : 'image', i, {
        prompt: anchor.prompt,
        now: anchor.createdAt,
        fallbackUri: ordered[0],
        isSvg,
      }),
      mime: isVideo ? 'video/mp4' : isSvg ? 'image/svg+xml' : 'image/png',
      size: uri.startsWith('data:') ? uri.length : 0,
      uri,
      ...(fallbackUris.length > 0 ? { fallbackUris } : {}),
    }
  })
}

interface RebuiltBubble {
  message: Message
  createdAt: number
  afterItemId?: string
  afterOffset?: number
}

interface ItemCut {
  bubble: Message
  offset: number | undefined
  createdAt: number
}

function readInsertCursor(anchor: CodexArtifactAnchor): { afterItemId?: string; afterOffset?: number } {
  const afterItemId =
    typeof anchor.afterItemId === 'string' && anchor.afterItemId.length > 0
      ? anchor.afterItemId
      : undefined
  const raw = anchor.afterOffset
  const afterOffset =
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : undefined
  return { afterItemId, afterOffset }
}

/**
 * Split one assistant message around the images that were opened inside it.
 * Each image becomes its own message between the items (or the characters)
 * that were already on screen and the items that arrived afterwards.
 * The first piece keeps the original message id.
 */
function explodeMessage(message: Message, cuts: ItemCut[], itemId: string): Message[] {
  const out: Message[] = []
  let pending: TimelineItem[] = []
  let piece = 0
  const flush = (): void => {
    if (pending.length === 0) return
    const id = piece === 0 ? message.id : `${message.id}:after:${piece}`
    piece += 1
    out.push({ ...message, id, items: pending })
    pending = []
  }

  const sorted = cuts.slice().sort((a, b) => {
    const ao = a.offset ?? Number.POSITIVE_INFINITY
    const bo = b.offset ?? Number.POSITIVE_INFINITY
    if (ao !== bo) return ao - bo
    return a.createdAt - b.createdAt
  })

  for (const item of message.items) {
    if (item.id !== itemId || (item.type !== 'text' && item.type !== 'reasoning')) {
      if (item.id === itemId) {
        pending.push(item)
        flush()
        for (const cut of sorted) out.push(cut.bubble)
        continue
      }
      pending.push(item)
      continue
    }
    const content = item.content
    let prev = 0
    let sliceIndex = 0
    for (const cut of sorted) {
      const at = cut.offset == null ? content.length : Math.min(cut.offset, content.length)
      if (at < prev) {
        out.push(cut.bubble)
        continue
      }
      const slice = content.slice(prev, at)
      if (slice.length > 0) {
        const id = sliceIndex === 0 ? item.id : `${item.id}:c${prev}`
        pending.push({ ...item, id, content: slice })
        sliceIndex += 1
        flush()
      } else if (pending.length > 0) {
        flush()
      }
      out.push(cut.bubble)
      prev = at
    }
    const rest = content.slice(prev)
    if (rest.length > 0) {
      const id = sliceIndex === 0 ? item.id : `${item.id}:c${prev}`
      pending.push({ ...item, id, content: rest })
    }
  }
  flush()
  return out.length > 0 ? out : [message]
}

/**
 * Place bubbles that recorded an insert cursor. A cursor on an assistant item
 * splits that message. A cursor on a user item (the reply had not started)
 * sits just after that user message, before the assistant text. Bubbles whose
 * item id is gone stay in `unmatched` for the turn-level fallback.
 */
function applyInsertCursors(
  serverMessages: readonly Message[],
  bubbles: readonly RebuiltBubble[],
): { placed: Message[]; unmatched: RebuiltBubble[] } {
  const cutsByItem = new Map<string, ItemCut[]>()
  const afterUser = new Map<Message, RebuiltBubble[]>()
  const matched = new Set<RebuiltBubble>()

  for (const bubble of bubbles) {
    if (!bubble.afterItemId) continue
    let host: Message | undefined
    for (const message of serverMessages) {
      if (message.items.some((item) => item.id === bubble.afterItemId)) {
        host = message
        break
      }
    }
    if (!host) continue
    matched.add(bubble)
    if (host.role !== 'assistant') {
      const list = afterUser.get(host) ?? []
      list.push(bubble)
      afterUser.set(host, list)
      continue
    }
    const list = cutsByItem.get(bubble.afterItemId) ?? []
    list.push({
      bubble: bubble.message,
      offset: bubble.afterOffset,
      createdAt: bubble.createdAt,
    })
    cutsByItem.set(bubble.afterItemId, list)
  }

  const placed: Message[] = []
  for (const message of serverMessages) {
    if (message.role !== 'assistant') {
      placed.push(message)
    } else {
      const itemIds = message.items.map((item) => item.id).filter((id) => cutsByItem.has(id))
      if (itemIds.length === 0) {
        placed.push(message)
      } else {
        // Later items still have their original ids on the piece that follows
        // an earlier cut, so each item is split against the piece that holds it.
        let pieces: Message[] = [message]
        for (const id of itemIds) {
          const cuts = cutsByItem.get(id)
          if (!cuts) continue
          const next: Message[] = []
          let consumed = false
          for (const piece of pieces) {
            if (!consumed && piece.items.some((item) => item.id === id)) {
              next.push(...explodeMessage(piece, cuts, id))
              consumed = true
            } else {
              next.push(piece)
            }
          }
          if (consumed) pieces = next
        }
        placed.push(...pieces)
      }
    }
    const trailing = afterUser.get(message)
    if (!trailing) continue
    trailing.sort((a, b) => a.createdAt - b.createdAt)
    for (const bubble of trailing) placed.push(bubble.message)
  }

  return { placed, unmatched: bubbles.filter((bubble) => !matched.has(bubble)) }
}

/**
 * Rebuild persisted codex image bubbles for `threadId` and merge them into the
 * server-loaded `serverMessages` by position. Anchors whose history record no
 * longer resolves to any URL are skipped (record deleted / cleared).
 *
 * Pure given `resolveUrls`, so it can be unit-tested without the service layer.
 */
export function mergeCodexArtifacts(
  threadId: string,
  serverMessages: Message[],
  resolveUrls: ResolveHistoryUrls,
): Message[] {
  const anchors = getCodexArtifacts(threadId)
  if (anchors.length === 0) return serverMessages

  const rebuilt: RebuiltBubble[] = []
  for (const anchor of anchors) {
    const urls = resolveAnchorUrls(anchor, resolveUrls)
    if (urls.length === 0) continue
    const cursor = readInsertCursor(anchor)
    const item: TimelineItem = {
      type: 'artifact',
      id: anchor.id,
      startedAt: anchor.createdAt,
      endedAt: anchor.createdAt,
      artifacts: toArtifactRefs(anchor, urls),
      status: 'done',
      prompt: anchor.prompt,
    }
    rebuilt.push({
      message: {
        id: `msg-${anchor.id}`,
        role: 'assistant',
        createdAt: anchor.createdAt,
        items: [item],
      },
      createdAt: anchor.createdAt,
      afterItemId: cursor.afterItemId,
      afterOffset: cursor.afterOffset,
    })
  }
  if (rebuilt.length === 0) return serverMessages

  // A recorded cursor is the item (and, for text, the character) the bubble
  // was opened after. The reloaded assistant row is one flat list, so the
  // image goes back between the text that already existed and the text that
  // followed. Anchors written before cursors existed, or whose item is gone,
  // fall back to the bottom of the turn that produced them.
  const { placed, unmatched } = applyInsertCursors(serverMessages, rebuilt)
  const ordered = unmatched.slice().sort((a, b) => a.createdAt - b.createdAt)
  for (const bubble of ordered) {
    placed.splice(indexAfterOwningTurn(serverMessages, placed, bubble.createdAt), 0, bubble.message)
  }
  return placed
}

function indexAfterOwningTurn(
  serverMessages: readonly Message[],
  placed: readonly Message[],
  createdAt: number,
): number {
  // Live, `beginImageGeneration` appends the bubble after whatever is already
  // on screen. Dumping every bubble after the whole thread piles them at the
  // bottom once the client restarts. A raw createdAt sort is also wrong: the
  // anchor is `Date.now()` when the tool resolved, and the assistant row is
  // written at `turn_completed`, which is later — the image would jump above
  // its own reply. So: find the last server message that already existed when
  // the image finished, then step over the rest of that turn (non-user rows
  // persisted afterwards) and insert before the next user message.
  //
  // If every server timestamp is newer than the anchor (the old reopen clock
  // skew), there is no turn to attach to. Leave the bubble at the end rather
  // than floating it to the top.
  let serverIdx = -1
  for (let i = 0; i < serverMessages.length; i += 1) {
    if (serverMessages[i].createdAt <= createdAt) serverIdx = i
  }
  if (serverIdx === -1) return placed.length
  let end = serverIdx + 1
  while (end < serverMessages.length && serverMessages[end].role !== 'user') end += 1
  if (end >= serverMessages.length) return placed.length
  const boundary = serverMessages[end]
  const at = placed.indexOf(boundary)
  return at === -1 ? placed.length : at
}
