// @vitest-environment node

import { describe, expect, it } from 'vitest'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — JS Worker module without .d.ts
import worker from '../../../../../serverless/r2-upload-worker/worker.js'

interface StoredObject {
  key: string
  body: Uint8Array
  size: number
  etag: string
  httpEtag: string
  httpMetadata?: { contentType?: string; cacheControl?: string }
  uploaded: Date
}

function createMockR2Bucket() {
  const store = new Map<string, StoredObject>()
  let seq = 0

  return {
    store,
    headCalls: 0,
    putCalls: 0,
    async head(key: string) {
      this.headCalls += 1
      const obj = store.get(key)
      if (!obj) return null
      return {
        key: obj.key,
        size: obj.size,
        etag: obj.etag,
        httpEtag: obj.httpEtag,
        httpMetadata: obj.httpMetadata,
        uploaded: obj.uploaded,
      }
    },
    async put(
      key: string,
      value: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
      options?: {
        httpMetadata?: { contentType?: string; cacheControl?: string }
        onlyIf?: { etagDoesNotMatch?: string }
      },
    ) {
      this.putCalls += 1
      if (options?.onlyIf?.etagDoesNotMatch === '*' && store.has(key)) {
        // Per Cloudflare R2 Workers API: conditional put returns null when precondition fails.
        return null
      }
      const bytes =
        value instanceof Uint8Array
          ? value
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : typeof value === 'string'
              ? new TextEncoder().encode(value)
              : new Uint8Array(await new Response(value).arrayBuffer())
      seq += 1
      const etag = `etag-${seq}`
      const obj: StoredObject = {
        key,
        body: bytes,
        size: bytes.byteLength,
        etag,
        httpEtag: `"${etag}"`,
        httpMetadata: options?.httpMetadata,
        uploaded: new Date(),
      }
      store.set(key, obj)
      return obj
    },
    async delete(key: string) {
      store.delete(key)
    },
    async list({ prefix = '' }: { prefix?: string } = {}) {
      const objects = Array.from(store.values()).filter((o) => o.key.startsWith(prefix))
      return { truncated: false, objects }
    },
  }
}

describe('serverless/r2-upload-worker (Cloudflare R2 content-addressed HEAD + conditional PUT)', () => {
  it('advertises HEAD and If-None-Match in CORS preflight', async () => {
    const bucket = createMockR2Bucket()
    const res = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history/chat-media/sha256/a.png', {
        method: 'OPTIONS',
      }),
      { ASSETS_BUCKET: bucket, PUBLIC_BASE_URL: 'https://assets.catimation.com' },
    )
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('HEAD')
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('If-None-Match')
  })

  it('HEAD returns 404 when absent and 200 with metadata headers when present', async () => {
    const bucket = createMockR2Bucket()
    const env = { ASSETS_BUCKET: bucket, PUBLIC_BASE_URL: 'https://assets.catimation.com' }
    const key = 'image-history/chat-media/sha256/0123456789abcdef0123456789abcdef.png'
    const url = `https://upload.catimation.com/upload/${key}`

    const miss = await worker.fetch(new Request(url, { method: 'HEAD' }), env)
    expect(miss.status).toBe(404)

    await bucket.put(key, new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: 'image/png', cacheControl: 'public, max-age=31536000, immutable' },
    })

    const hit = await worker.fetch(new Request(url, { method: 'HEAD' }), env)
    expect(hit.status).toBe(200)
    expect(hit.headers.get('Content-Type')).toBe('image/png')
    expect(hit.headers.get('Content-Length')).toBe('4')
    expect(hit.headers.get('ETag')).toBe('"etag-1"')
    expect(hit.headers.get('X-Public-Url')).toBe(`https://assets.catimation.com/${key}`)
  })

  it('HEAD strictly enforces image-history/ prefix and rejects traversal', async () => {
    const bucket = createMockR2Bucket()
    const env = { ASSETS_BUCKET: bucket }

    for (const forbidden of ['skills/catalog.json', 'plugins/plugins-catalog.json', 'releases/latest.yml']) {
      const res = await worker.fetch(
        new Request(`https://upload.catimation.com/upload/${forbidden}`, { method: 'HEAD' }),
        env,
      )
      expect(res.status).toBe(403)
    }

    // WHATWG URL collapses %2e%2e before fetch -> lands on skills/ -> 403
    const collapsedTraversal = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history/%2e%2e/skills/catalog.json', { method: 'HEAD' }),
      env,
    )
    expect(collapsedTraversal.status).toBe(403)

    // Double slash / malformed percent-encoding fails normalizeObjectKey -> 400
    const badDoubleSlash = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history//bad.png', { method: 'HEAD' }),
      env,
    )
    expect(badDoubleSlash.status).toBe(400)
    const badEncoding = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history/%E0%A4%A.png', { method: 'HEAD' }),
      env,
    )
    expect(badEncoding.status).toBe(400)
    expect(bucket.headCalls).toBe(0)
  })

  it('PUT with If-None-Match: * creates once and returns 412 without overwriting on duplicate', async () => {
    const bucket = createMockR2Bucket()
    const env = { ASSETS_BUCKET: bucket, PUBLIC_BASE_URL: 'https://assets.catimation.com' }
    const key = 'image-history/chat-media/sha256/abcdef0123456789abcdef0123456789.png'
    const url = `https://upload.catimation.com/upload/${key}`

    const first = await worker.fetch(
      new Request(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png', 'If-None-Match': '*' },
        body: new Uint8Array([10, 20, 30]),
      }),
      env,
    )
    expect(first.status).toBe(200)
    const firstJson = await first.json()
    expect(firstJson).toMatchObject({
      ok: true,
      key,
      size: 3,
      url: `https://assets.catimation.com/${key}`,
    })

    // Concurrent / duplicate writer tries to put different bytes under same key with If-None-Match: *
    const second = await worker.fetch(
      new Request(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png', 'If-None-Match': '*' },
        body: new Uint8Array([99, 99, 99, 99, 99]),
      }),
      env,
    )
    expect(second.status).toBe(412)
    const secondJson = await second.json()
    expect(secondJson).toMatchObject({
      ok: false,
      exists: true,
      key,
      size: 3,
      url: `https://assets.catimation.com/${key}`,
    })
    // Original stored bytes MUST NOT be overwritten
    expect(Array.from(bucket.store.get(key)!.body)).toEqual([10, 20, 30])
  })

  it('rejects unsupported If-None-Match values with 400 and preserves unconditional PUT overwrite', async () => {
    const bucket = createMockR2Bucket()
    const env = { ASSETS_BUCKET: bucket, PUBLIC_BASE_URL: 'https://assets.catimation.com' }
    const key = 'image-history/2026/12/12/overwrite.png'
    const url = `https://upload.catimation.com/upload/${key}`

    const bad = await worker.fetch(
      new Request(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png', 'If-None-Match': '"some-etag"' },
        body: new Uint8Array([1, 2]),
      }),
      env,
    )
    expect(bad.status).toBe(400)
    expect(bucket.putCalls).toBe(0)

    const put1 = await worker.fetch(
      new Request(url, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array([1, 2]) }),
      env,
    )
    expect(put1.status).toBe(200)

    const put2 = await worker.fetch(
      new Request(url, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array([3, 4, 5]) }),
      env,
    )
    expect(put2.status).toBe(200)
    expect(Array.from(bucket.store.get(key)!.body)).toEqual([3, 4, 5])
  })
})
