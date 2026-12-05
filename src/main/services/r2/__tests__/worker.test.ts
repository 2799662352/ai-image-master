// @vitest-environment node

import { describe, expect, it } from 'vitest'
// @ts-expect-error Worker source is plain ES module JS without .d.ts
import worker, { isValidAdminKey, isValidClientKey, normalizeMediaContentType, normalizeObjectKey } from '../../../../../serverless/r2-upload-worker/worker.js'

function createFakeR2() {
  const objects = new Map<string, { bytes: Buffer; httpMetadata: any; etag: string }>()
  const multiparts = new Map<string, { key: string; httpMetadata: any; parts: Map<number, { bytes: Buffer; etag: string }> }>()
  let seq = 0

  async function readBody(body: ReadableStream | ArrayBuffer | Uint8Array | null): Promise<Buffer> {
    if (!body) return Buffer.alloc(0)
    if (body instanceof Uint8Array) return Buffer.from(body)
    if (body instanceof ArrayBuffer) return Buffer.from(body)
    const chunks: Uint8Array[] = []
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) chunks.push(value)
    }
    return Buffer.concat(chunks)
  }

  return {
    objects,
    multiparts,
    bucket: {
      async put(key: string, body: any, opts?: any) {
        const bytes = await readBody(body)
        const etag = `"etag-${++seq}"`
        objects.set(key, { bytes, httpMetadata: opts?.httpMetadata, etag })
        return { key, size: bytes.length, etag, httpEtag: etag }
      },
      async delete(key: string) {
        objects.delete(key)
      },
      async list({ prefix = '' } = {}) {
        const matched = [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, v]) => ({ key, size: v.bytes.length, etag: v.etag, uploaded: new Date().toISOString() }))
        return { truncated: false, objects: matched }
      },
      async createMultipartUpload(key: string, opts?: any) {
        const uploadId = `mpu-${++seq}`
        multiparts.set(uploadId, { key, httpMetadata: opts?.httpMetadata, parts: new Map() })
        return { key, uploadId }
      },
      resumeMultipartUpload(key: string, uploadId: string) {
        const rec = multiparts.get(uploadId)
        return {
          async uploadPart(partNumber: number, body: any) {
            if (!rec || rec.key !== key) throw new Error('unknown multipart upload')
            const bytes = await readBody(body)
            const etag = `"part-${partNumber}-${++seq}"`
            rec.parts.set(partNumber, { bytes, etag })
            return { partNumber, etag }
          },
          async complete(parts: Array<{ partNumber: number; etag: string }>) {
            if (!rec || rec.key !== key) throw new Error('unknown multipart upload')
            const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber)
            const bufs = ordered.map((p) => {
              const saved = rec.parts.get(p.partNumber)
              if (!saved || saved.etag !== p.etag) throw new Error('etag mismatch')
              return saved.bytes
            })
            const full = Buffer.concat(bufs)
            const etag = `"mp-final-${++seq}"`
            objects.set(key, { bytes: full, httpMetadata: rec.httpMetadata, etag })
            multiparts.delete(uploadId)
            return { key, size: full.length, etag, httpEtag: etag }
          },
          async abort() {
            multiparts.delete(uploadId)
          },
        }
      },
    },
  }
}

const ADMIN_SECRET = 'test-secret-0123456789abcdef'

describe('r2-upload-worker', () => {
  it('validates keys and media content types strictly', () => {
    expect(normalizeObjectKey('image-history/2026/12/05/a.png')).toBe('image-history/2026/12/05/a.png')
    expect(normalizeObjectKey('/image-history/a.png')).toBe('image-history/a.png')
    expect(normalizeObjectKey('image-history/../plugins/x.zip')).toBeNull()
    expect(normalizeObjectKey('image-history/a\\b.png')).toBeNull()
    expect(normalizeObjectKey('image-history/a//b.png')).toBeNull()
    expect(normalizeObjectKey('image-history/a\x00b.png')).toBeNull()

    expect(isValidClientKey('image-history/a.png')).toBe(true)
    expect(isValidClientKey('image-history/')).toBe(false)
    expect(isValidClientKey('plugins/a.zip')).toBe(false)
    expect(isValidClientKey('skills/catalog.json')).toBe(false)

    expect(isValidAdminKey('plugins/plugins-catalog.json')).toBe(true)
    expect(isValidAdminKey('skills/catalog.json')).toBe(true)
    expect(isValidAdminKey('releases/latest.yml')).toBe(false)

    expect(normalizeMediaContentType('image/png; charset=binary')).toBe('image/png')
    expect(normalizeMediaContentType('video/mp4')).toBe('video/mp4')
    expect(normalizeMediaContentType('audio/mpeg')).toBe('audio/mpeg')
    expect(normalizeMediaContentType('text/html')).toBeNull()
    expect(normalizeMediaContentType('application/javascript')).toBeNull()
  })

  it('enforces client prefix and MIME boundaries on PUT /upload/*', async () => {
    const fake = createFakeR2()
    const env = {
      ASSETS_BUCKET: fake.bucket,
      PUBLIC_BASE_URL: 'https://assets.catimation.com',
      ADMIN_PUBLISH_SECRET: ADMIN_SECRET,
    }

    const rForbidden = await worker.fetch(
      new Request('https://upload.catimation.com/upload/plugins/evil.zip', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: 'evil',
      }),
      env,
    )
    expect(rForbidden.status).toBe(403)

    const rHtml = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history/x.html', {
        method: 'PUT',
        headers: { 'Content-Type': 'text/html' },
        body: '<script>alert(1)</script>',
      }),
      env,
    )
    expect(rHtml.status).toBe(400)

    const rOk = await worker.fetch(
      new Request('https://upload.catimation.com/upload/image-history/2026/12/05/a.png', {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png' },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      env,
    )
    expect(rOk.status).toBe(200)
    const body = await rOk.json()
    expect(body.url).toBe('https://assets.catimation.com/image-history/2026/12/05/a.png')
    expect(fake.objects.get('image-history/2026/12/05/a.png')?.httpMetadata).toMatchObject({
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    })
  })

  it('supports multipart create -> part -> complete and rejects non-admin access to /admin/*', async () => {
    const fake = createFakeR2()
    const env = {
      ASSETS_BUCKET: fake.bucket,
      PUBLIC_BASE_URL: 'https://assets.catimation.com',
      ADMIN_PUBLISH_SECRET: ADMIN_SECRET,
    }

    const cr = await worker.fetch(
      new Request('https://upload.catimation.com/multipart/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'image-history/v.mp4', contentType: 'video/mp4' }),
      }),
      env,
    )
    const { uploadId } = await cr.json()

    const p1 = await (
      await worker.fetch(
        new Request(`https://upload.catimation.com/multipart/part?key=image-history%2Fv.mp4&uploadId=${uploadId}&partNumber=1`, {
          method: 'PUT',
          body: new Uint8Array([10, 20]),
        }),
        env,
      )
    ).json()
    const p2 = await (
      await worker.fetch(
        new Request(`https://upload.catimation.com/multipart/part?key=image-history%2Fv.mp4&uploadId=${uploadId}&partNumber=2`, {
          method: 'PUT',
          body: new Uint8Array([30, 40]),
        }),
        env,
      )
    ).json()

    const done = await worker.fetch(
      new Request('https://upload.catimation.com/multipart/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'image-history/v.mp4', uploadId, parts: [p1, p2] }),
      }),
      env,
    )
    expect(done.status).toBe(200)
    expect(fake.objects.get('image-history/v.mp4')?.bytes.equals(Buffer.from([10, 20, 30, 40]))).toBe(true)

    const unauth = await worker.fetch(
      new Request('https://upload.catimation.com/admin/object/plugins/plugins-catalog.json', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env,
    )
    expect(unauth.status).toBe(401)

    const auth = await worker.fetch(
      new Request('https://upload.catimation.com/admin/object/plugins/plugins-catalog.json', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${ADMIN_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: '{"plugins":[]}',
      }),
      env,
    )
    expect(auth.status).toBe(200)
    expect(fake.objects.get('plugins/plugins-catalog.json')?.httpMetadata.cacheControl).toContain('no-cache')
  })
})
