/**
 * CATIMATION Assets Upload Worker (Cloudflare Workers + R2)
 *
 * Replaces the legacy Tencent SCF STS + COS public-read-write bucket with a
 * scoped, stream-through upload gateway bound to the `catimation-assets` R2
 * bucket (`assets.catimation.com` serves public reads directly via R2 custom
 * domain / global CDN with zero egress fees).
 *
 * Security boundaries:
 * - Client upload routes (`/upload/*`, `/multipart/*`) are STRICTLY scoped to
 *   the `image-history/` prefix and media MIME types (no HTML/JS, no traversal,
 *   no write access to `skills/`, `plugins/`, or `releases/`).
 * - Admin routes (`/admin/object/*`, `/admin/list`) require a constant-time
 *   Bearer check against `env.ADMIN_PUBLISH_SECRET` and are restricted to
 *   `skills/`, `plugins/`, and `tmp-probe/` prefixes.
 */

const PUBLIC_BASE_FALLBACK = 'https://assets.catimation.com'
const MAX_SINGLE_UPLOAD_BYTES = 95 * 1024 * 1024 // 95 MB (under CF 100 MB request cap)
const MAX_PART_BYTES = 64 * 1024 * 1024 // 64 MB per multipart chunk
const MAX_PARTS = 200
const CLIENT_ALLOWED_PREFIX = 'image-history/'
const ADMIN_ALLOWED_PREFIXES = ['skills/', 'plugins/', 'tmp-probe/']

const ALLOWED_MEDIA_MIME_RE = /^(image|video|audio)\/[a-z0-9.+-]+$|^application\/octet-stream$/i

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Cache-Control, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Type, X-Public-Url',
  'Access-Control-Max-Age': '86400',
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  })
}

function publicBaseUrl(env) {
  return (env.PUBLIC_BASE_URL || PUBLIC_BASE_FALLBACK).replace(/\/+$/, '')
}

/**
 * Normalize and validate an R2 object key. Rejects empty keys, leading/double
 * slashes, traversal (`..` / `.`), backslashes, and control characters.
 */
export function normalizeObjectKey(raw) {
  if (typeof raw !== 'string') return null
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const key = decoded.replace(/^\/+/, '')
  if (!key || key.length > 512) return null
  if (key.includes('\\') || /[\x00-\x1f\x7f]/.test(key)) return null
  const segments = key.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null
  }
  return key
}

export function isValidClientKey(key) {
  return typeof key === 'string' && key.startsWith(CLIENT_ALLOWED_PREFIX) && key.length > CLIENT_ALLOWED_PREFIX.length
}

export function isValidAdminKey(key) {
  return (
    typeof key === 'string' &&
    ADMIN_ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length)
  )
}

export function normalizeMediaContentType(raw) {
  const base = (raw || 'application/octet-stream').split(';')[0].trim().toLowerCase()
  if (!ALLOWED_MEDIA_MIME_RE.test(base)) return null
  return base
}

/** Constant-time string equality check via SHA-256 digest comparison. */
async function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const enc = new TextEncoder()
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  const va = new Uint8Array(da)
  const vb = new Uint8Array(db)
  let diff = 0
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i]
  return diff === 0
}

async function requireAdmin(request, env) {
  const secret = env.ADMIN_PUBLISH_SECRET
  if (!secret || secret.length < 16) return false
  const auth = request.headers.get('Authorization') || ''
  if (!auth.startsWith('Bearer ')) return false
  const token = auth.slice('Bearer '.length).trim()
  return timingSafeEqual(token, secret)
}

function parseContentLength(request) {
  const raw = request.headers.get('Content-Length')
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function defaultCacheControlForKey(key) {
  if (key.endsWith('catalog.json')) return 'no-cache, max-age=0, must-revalidate'
  return 'public, max-age=31536000, immutable'
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const url = new URL(request.url)
    const pathname = url.pathname

    // Health probe (no secrets leaked)
    if (request.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      return json({
        ok: true,
        service: 'catimation-assets-upload',
        bucket: 'catimation-assets',
        publicBaseUrl: publicBaseUrl(env),
      })
    }

    // -----------------------------------------------------------------------
    // 1a. Client existence check: HEAD /upload/image-history/...
    //     Allows content-addressed callers to avoid uploading duplicate bytes
    //     (Class B head() check before a conditional Class A put()).
    // -----------------------------------------------------------------------
    if (request.method === 'HEAD' && pathname.startsWith('/upload/')) {
      const key = normalizeObjectKey(pathname.slice('/upload/'.length))
      if (!key) {
        return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS } })
      }
      if (!isValidClientKey(key)) {
        return new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS } })
      }
      const existing = await env.ASSETS_BUCKET.head(key)
      if (!existing) {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS } })
      }
      const headers = {
        'Content-Type': existing.httpMetadata?.contentType || 'application/octet-stream',
        'Content-Length': String(existing.size),
        'X-Public-Url': `${publicBaseUrl(env)}/${key}`,
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      }
      const etag = existing.httpEtag || existing.etag
      if (etag) headers.ETag = etag
      return new Response(null, { status: 200, headers })
    }

    // -----------------------------------------------------------------------
    // 1b. Client single-shot upload: PUT /upload/image-history/...
    //     Supports `If-None-Match: *` for atomic R2 create-once writes
    //     (`onlyIf: { etagDoesNotMatch: '*' }`), returning 412 with canonical
    //     metadata when another writer already stored the same key.
    // -----------------------------------------------------------------------
    if (request.method === 'PUT' && pathname.startsWith('/upload/')) {
      const key = normalizeObjectKey(pathname.slice('/upload/'.length))
      if (!key) return json({ ok: false, error: 'invalid object key' }, 400)
      if (!isValidClientKey(key)) {
        return json({ ok: false, error: 'key outside allowed prefix (image-history/)' }, 403)
      }
      const contentType = normalizeMediaContentType(request.headers.get('Content-Type'))
      if (!contentType) {
        return json({ ok: false, error: 'unsupported Content-Type (media only)' }, 400)
      }
      const cl = parseContentLength(request)
      if (cl !== null && cl > MAX_SINGLE_UPLOAD_BYTES) {
        return json({ ok: false, error: `payload exceeds single-upload limit (${MAX_SINGLE_UPLOAD_BYTES} bytes)` }, 413)
      }
      if (!request.body) {
        return json({ ok: false, error: 'empty body' }, 400)
      }
      const ifNoneMatch = (request.headers.get('If-None-Match') || '').trim()
      if (ifNoneMatch && ifNoneMatch !== '*') {
        return json({ ok: false, error: 'unsupported If-None-Match header (only "*" is supported)' }, 400)
      }

      const putOptions = {
        httpMetadata: {
          contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        ...(ifNoneMatch === '*' ? { onlyIf: { etagDoesNotMatch: '*' } } : {}),
      }
      const obj = await env.ASSETS_BUCKET.put(key, request.body, putOptions)
      if (!obj) {
        if (ifNoneMatch === '*') {
          const existing = await env.ASSETS_BUCKET.head(key)
          if (existing) {
            return json(
              {
                ok: false,
                exists: true,
                key,
                size: existing.size,
                etag: existing.httpEtag || existing.etag,
                url: `${publicBaseUrl(env)}/${key}`,
              },
              412,
            )
          }
          return json({ ok: false, error: 'R2 conditional put failed' }, 500)
        }
        return json({ ok: false, error: 'R2 put failed' }, 500)
      }

      return json({
        ok: true,
        key,
        size: obj.size,
        etag: obj.httpEtag || obj.etag,
        url: `${publicBaseUrl(env)}/${key}`,
      })
    }

    // -----------------------------------------------------------------------
    // 2. Client multipart upload (for large videos > 20 MB up to 2 GB+)
    // -----------------------------------------------------------------------
    if (request.method === 'POST' && pathname === '/multipart/create') {
      let body
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, error: 'invalid JSON body' }, 400)
      }
      const key = normalizeObjectKey(body?.key)
      if (!key) return json({ ok: false, error: 'invalid key' }, 400)
      if (!isValidClientKey(key)) {
        return json({ ok: false, error: 'key outside allowed prefix (image-history/)' }, 403)
      }
      const contentType = normalizeMediaContentType(body?.contentType)
      if (!contentType) {
        return json({ ok: false, error: 'unsupported contentType (media only)' }, 400)
      }

      const mpu = await env.ASSETS_BUCKET.createMultipartUpload(key, {
        httpMetadata: {
          contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
      })
      return json({ ok: true, key: mpu.key, uploadId: mpu.uploadId })
    }

    if (request.method === 'PUT' && pathname === '/multipart/part') {
      const key = normalizeObjectKey(url.searchParams.get('key'))
      const uploadId = url.searchParams.get('uploadId') || ''
      const partNumber = Number(url.searchParams.get('partNumber'))
      if (!key || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
        return json({ ok: false, error: 'invalid key, uploadId, or partNumber' }, 400)
      }
      if (!isValidClientKey(key)) {
        return json({ ok: false, error: 'key outside allowed prefix (image-history/)' }, 403)
      }
      const cl = parseContentLength(request)
      if (cl !== null && cl > MAX_PART_BYTES) {
        return json({ ok: false, error: `part exceeds ${MAX_PART_BYTES} bytes` }, 413)
      }
      if (!request.body) {
        return json({ ok: false, error: 'empty part body' }, 400)
      }

      const mpu = env.ASSETS_BUCKET.resumeMultipartUpload(key, uploadId)
      const part = await mpu.uploadPart(partNumber, request.body)
      return json({ ok: true, partNumber: part.partNumber, etag: part.etag })
    }

    if (request.method === 'POST' && pathname === '/multipart/complete') {
      let body
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, error: 'invalid JSON body' }, 400)
      }
      const key = normalizeObjectKey(body?.key)
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId : ''
      const parts = Array.isArray(body?.parts) ? body.parts : []
      if (!key || !uploadId || parts.length === 0 || parts.length > MAX_PARTS) {
        return json({ ok: false, error: 'invalid key, uploadId, or parts' }, 400)
      }
      if (!isValidClientKey(key)) {
        return json({ ok: false, error: 'key outside allowed prefix (image-history/)' }, 403)
      }

      const normalizedParts = parts.map((p) => ({
        partNumber: Number(p?.partNumber),
        etag: String(p?.etag || ''),
      }))
      if (normalizedParts.some((p) => !Number.isInteger(p.partNumber) || p.partNumber < 1 || !p.etag)) {
        return json({ ok: false, error: 'invalid part entry' }, 400)
      }

      const mpu = env.ASSETS_BUCKET.resumeMultipartUpload(key, uploadId)
      const obj = await mpu.complete(normalizedParts)
      return json({
        ok: true,
        key,
        size: obj.size,
        etag: obj.httpEtag || obj.etag,
        url: `${publicBaseUrl(env)}/${key}`,
      })
    }

    if (request.method === 'POST' && pathname === '/multipart/abort') {
      let body
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, error: 'invalid JSON body' }, 400)
      }
      const key = normalizeObjectKey(body?.key)
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId : ''
      if (!key || !uploadId) return json({ ok: false, error: 'invalid key or uploadId' }, 400)
      if (!isValidClientKey(key)) {
        return json({ ok: false, error: 'key outside allowed prefix (image-history/)' }, 403)
      }
      const mpu = env.ASSETS_BUCKET.resumeMultipartUpload(key, uploadId)
      await mpu.abort()
      return json({ ok: true })
    }

    // -----------------------------------------------------------------------
    // 3. Admin publish routes (skills/*, plugins/*, tmp-probe/*) — Bearer auth
    // -----------------------------------------------------------------------
    if (pathname.startsWith('/admin/')) {
      if (!(await requireAdmin(request, env))) {
        return json({ ok: false, error: 'unauthorized' }, 401)
      }

      if (request.method === 'GET' && pathname === '/admin/list') {
        const prefix = url.searchParams.get('prefix') || ''
        const listed = await env.ASSETS_BUCKET.list({ prefix, limit: 1000 })
        return json({
          ok: true,
          truncated: listed.truncated,
          objects: listed.objects.map((o) => ({
            key: o.key,
            size: o.size,
            etag: o.etag,
            uploaded: o.uploaded,
          })),
        })
      }

      if (pathname.startsWith('/admin/object/')) {
        const key = normalizeObjectKey(pathname.slice('/admin/object/'.length))
        if (!key) return json({ ok: false, error: 'invalid key' }, 400)
        if (!isValidAdminKey(key) && !isValidClientKey(key)) {
          return json({ ok: false, error: 'key outside allowed admin prefixes' }, 403)
        }

        if (request.method === 'PUT') {
          if (!request.body) return json({ ok: false, error: 'empty body' }, 400)
          const contentType = request.headers.get('Content-Type') || 'application/octet-stream'
          const cacheControl = request.headers.get('X-Cache-Control') || defaultCacheControlForKey(key)
          const obj = await env.ASSETS_BUCKET.put(key, request.body, {
            httpMetadata: { contentType, cacheControl },
          })
          return json({
            ok: true,
            key,
            size: obj.size,
            etag: obj.httpEtag || obj.etag,
            url: `${publicBaseUrl(env)}/${key}`,
          })
        }

        if (request.method === 'DELETE') {
          await env.ASSETS_BUCKET.delete(key)
          return json({ ok: true, deleted: key })
        }
      }
    }

    return json({ ok: false, error: 'not found' }, 404)
  },
}
