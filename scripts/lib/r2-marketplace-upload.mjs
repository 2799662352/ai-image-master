/**
 * Shared Cloudflare R2 uploader for plugin & skill marketplace publishing.
 *
 * Supports two authentication modes (checked in order):
 *   1. `R2_ADMIN_PUBLISH_SECRET` — PUTs through the scoped upload Worker
 *      `https://upload.catimation.com/admin/object/<key>`.
 *   2. `CF_API_TOKEN` (+ optional `CF_ACCOUNT_ID`) — PUTs directly via the
 *      Cloudflare R2 REST API (`/accounts/:id/r2/buckets/:bucket/objects/:key`).
 *
 * Catalog JSON files are tagged `no-cache, max-age=0, must-revalidate`;
 * content-addressed `.zip` archives are tagged `public, max-age=31536000, immutable`.
 */

export const DEFAULT_R2_PUBLIC_BASE_URL = 'https://assets.catimation.com'
export const DEFAULT_R2_UPLOAD_BASE_URL = 'https://upload.catimation.com'
export const DEFAULT_R2_BUCKET = 'catimation-assets'
export const DEFAULT_CF_ACCOUNT_ID = '75e143bbfb7b071862eb4005ea3a0eb3'

function encodeKeyPath(key) {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

export function cacheControlForMarketplaceKey(key) {
  if (key.endsWith('catalog.json')) {
    return 'no-cache, max-age=0, must-revalidate'
  }
  return 'public, max-age=31536000, immutable'
}

export function createR2MarketplaceUploader({ dryRun = false, env = process.env } = {}) {
  const publicBaseUrl = (env.R2_PUBLIC_BASE_URL || DEFAULT_R2_PUBLIC_BASE_URL).replace(/\/+$/, '')
  const uploadBaseUrl = (env.R2_UPLOAD_BASE_URL || DEFAULT_R2_UPLOAD_BASE_URL).replace(/\/+$/, '')
  const bucket = env.R2_ASSETS_BUCKET || DEFAULT_R2_BUCKET
  const accountId = env.CF_ACCOUNT_ID || DEFAULT_CF_ACCOUNT_ID
  const adminSecret = env.R2_ADMIN_PUBLISH_SECRET || ''
  const cfToken = env.CF_API_TOKEN || ''

  const mode = adminSecret ? 'worker-admin' : cfToken ? 'cf-r2-api' : null

  if (!dryRun && !mode) {
    throw new Error(
      'Missing R2 publish credentials: set R2_ADMIN_PUBLISH_SECRET (for upload.catimation.com/admin) ' +
        'or CF_API_TOKEN (for Cloudflare R2 REST API). Use --dry-run to build without uploading.',
    )
  }

  function urlFor(key) {
    return `${publicBaseUrl}/${key.replace(/^\/+/, '')}`
  }

  async function uploadBuffer(key, buf, contentType) {
    const cleanKey = key.replace(/^\/+/, '')
    if (dryRun) {
      console.log(`    (dry-run) would upload ${cleanKey} (${buf.length} B) → ${urlFor(cleanKey)}`)
      return
    }
    const cacheControl = cacheControlForMarketplaceKey(cleanKey)
    const body = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)

    if (mode === 'worker-admin') {
      const target = `${uploadBaseUrl}/admin/object/${encodeKeyPath(cleanKey)}`
      const res = await fetch(target, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminSecret}`,
          'Content-Type': contentType,
          'X-Cache-Control': cacheControl,
        },
        body,
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`R2 worker PUT ${cleanKey} failed: HTTP ${res.status} ${text.slice(0, 200)}`)
      }
      return
    }

    const target = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${encodeKeyPath(cleanKey)}`
    const res = await fetch(target, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${cfToken}`,
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
      },
      body,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Cloudflare R2 API PUT ${cleanKey} failed: HTTP ${res.status} ${text.slice(0, 200)}`)
    }
  }

  return {
    mode: mode || 'dry-run',
    bucket,
    publicBaseUrl,
    urlFor,
    uploadBuffer,
  }
}
