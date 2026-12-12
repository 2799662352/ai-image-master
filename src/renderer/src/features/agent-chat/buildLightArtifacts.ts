import type { AttachmentRef } from '../../../../types/agent-timeline'

/**
 * Build lightweight artifact refs for a settled generation bubble.
 *
 * Each source is either a local saved file path (the common case right after
 * `attachments:save` — COS upload is usually still `pending:*`) or an already
 * durable http(s)/COS URL. Either way the ref carries only a short string `uri`,
 * NEVER the multi-MB `data:` base64 — that is the whole point: swapping the
 * bubble onto these refs lets the inline base64 be garbage-collected instead of
 * lingering in the chat store for the rest of the session.
 *
 * Rendering then routes automatically:
 *   - local path  → `toRenderableUri` → `local-file://` → `media:thumb` (512px)
 *                   for the bubble; lightbox reads full-fidelity bytes.
 *   - COS URL     → `ArtifactCard` derives a 数据万象 thumbnail for the bubble
 *                   (`appendCosThumb`); lightbox keeps the bare original URL.
 *
 * Pure + side-effect free so it can be unit-tested without the service layer.
 */
const GENERIC_ARTIFACT_NAME_RE =
  /^(?:(?:codex-(?:image|video)-\d{1,4})|(?:image(?:[-_\s]?\d{1,4})?))(?:\.[a-z0-9]{2,5})?$/i

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function extractNameFromUri(uri: string): string | null {
  const trimmed = uri.trim()
  if (!trimmed || /^(?:data|blob):/i.test(trimmed)) return null
  let rawSegment: string | undefined
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      rawSegment = parsed.pathname.split('/').filter(Boolean).pop()
    } catch {
      return null
    }
  } else {
    const withoutQuery = trimmed.split(/[?#]/)[0]
    rawSegment = withoutQuery.split(/[\\/]/).filter(Boolean).pop()
  }
  if (!rawSegment) return null
  const decoded = safeDecode(rawSegment).replace(/[\\/:*?"<>|]+/g, '_').trim()
  if (!decoded || decoded === '.' || decoded === '..') return null
  if (GENERIC_ARTIFACT_NAME_RE.test(decoded)) return null
  return decoded
}

function formatCompactStamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` +
    `-${pad(d.getMilliseconds(), 3)}`
  )
}

function slugPrompt(prompt: string | undefined): string {
  if (!prompt) return ''
  return prompt
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .trim()
    .slice(0, 24)
    .replace(/\s+/g, '_')
}

/**
 * Derive a real, non-colliding display/download filename for a Codex artifact:
 *  1. Prefer the real filename embedded in `uri` (or `fallbackUri`), such as the
 *     content-addressed local file `<sha256>.png` or COS object `<ts>-<id>.png`.
 *  2. When the URI has no filename (e.g. inline `data:` before disk save settles),
 *     generate a unique timestamped filename instead of `codex-image-1.png`.
 */
export function deriveArtifactFileName(
  uri: string,
  kind: 'image' | 'video',
  index: number,
  options?: { prompt?: string; now?: number; fallbackUri?: string; isSvg?: boolean },
): string {
  const isVideo = kind === 'video'
  const isSvg =
    options?.isSvg ?? (!isVideo && (/^data:image\/svg\+xml/i.test(uri) || /\.svg(?:[?#]|$)/i.test(uri)))
  const defaultExt = isVideo ? 'mp4' : isSvg ? 'svg' : 'png'

  const extracted =
    extractNameFromUri(uri) ?? (options?.fallbackUri ? extractNameFromUri(options.fallbackUri) : null)
  if (extracted) {
    return /\.[A-Za-z0-9]{2,5}$/.test(extracted) ? extracted : `${extracted}.${defaultExt}`
  }

  const prefix = slugPrompt(options?.prompt) || (isVideo ? 'codex-video' : 'codex-image')
  const stamp = formatCompactStamp(options?.now ?? Date.now())
  const suffix = index > 0 ? `-${index + 1}` : ''
  return `${prefix}-${stamp}${suffix}.${defaultExt}`
}

export function buildLightArtifacts(
  sources: string[],
  kind: 'image' | 'video' = 'image',
  idBase: string = `codex-light-${Date.now()}`,
): AttachmentRef[] {
  const isVideo = kind === 'video'
  const refs: AttachmentRef[] = []
  const now = Date.now()
  for (const raw of sources) {
    if (typeof raw !== 'string') continue
    const uri = raw.trim()
    if (uri.length === 0) continue
    const i = refs.length
    const isSvg = !isVideo && (/^data:image\/svg\+xml/i.test(uri) || /\.svg(?:[?#]|$)/i.test(uri))
    refs.push({
      id: `${idBase}-${i}`,
      kind: isVideo ? 'video' : 'image',
      name: deriveArtifactFileName(uri, kind, i, { now, isSvg }),
      mime: isVideo ? 'video/mp4' : isSvg ? 'image/svg+xml' : 'image/png',
      size: 0,
      uri,
    })
  }
  return refs
}
