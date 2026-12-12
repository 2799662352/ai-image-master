// @vitest-environment node

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  R2UploadError,
  buildContentAddressedR2Key,
  isR2AssetsUrl,
  isR2MigratedBucket,
  uploadBufferToR2Assets,
  uploadContentAddressedBufferToR2Assets,
  uploadFileToR2Assets,
} from '../assetsUploadClient'
import {
  resetAssetStorageRegionForTests,
  setAssetStorageRegion,
} from '../../assetStorageRegion'
import { describeCosError, isRetryableCosError } from '../../tencent/cosErrors'
import { imageHistoryPicOperations } from '../../tencent/cosThumbRules'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('r2/assetsUploadClient', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-assets-test-'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    delete process.env.CATIMATION_DISABLE_R2_ASSETS
    resetAssetStorageRegionForTests()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('routes image-master bucket by storage region, keeps catimation-assets on R2, and honors emergency flag', async () => {
    // Default is domestic COS CN
    expect(isR2MigratedBucket('image-master-1345773498')).toBe(false)
    expect(isR2MigratedBucket('catimation-assets')).toBe(true)
    expect(isR2MigratedBucket('map-tiles-bucket-1345773498')).toBe(false)

    // Switching to overseas R2 routes image-master to R2
    await setAssetStorageRegion('r2-global')
    expect(isR2MigratedBucket('image-master-1345773498')).toBe(true)
    expect(isR2MigratedBucket('catimation-assets')).toBe(true)

    // Emergency disable overrides everything
    process.env.CATIMATION_DISABLE_R2_ASSETS = '1'
    expect(isR2MigratedBucket('image-master-1345773498')).toBe(false)
    expect(isR2MigratedBucket('catimation-assets')).toBe(false)
  })

  it('recognizes only https://assets.catimation.com URLs', () => {
    expect(isR2AssetsUrl('https://assets.catimation.com/image-history/2026/12/05/a.png')).toBe(true)
    expect(isR2AssetsUrl('https://ASSETS.CATIMATION.COM/a.mp4')).toBe(true)
    expect(isR2AssetsUrl('http://assets.catimation.com/a.png')).toBe(false)
    expect(isR2AssetsUrl('https://evil.assets.catimation.com/a.png')).toBe(false)
    expect(isR2AssetsUrl('https://assets.catimation.com.evil.com/a.png')).toBe(false)
    expect(isR2AssetsUrl('')).toBe(false)
    expect(isR2AssetsUrl(undefined)).toBe(false)
  })

  it('uploads buffer via single PUT, strips leading slashes, and persists 512/1024 webp thumbs', async () => {
    const calls: Array<{ url: string; method: string; contentType: string | null; size: number }> = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      const bytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0
      calls.push({ url, method: init?.method || 'GET', contentType: headers.get('Content-Type'), size: bytes })
      const key = url.split('/upload/')[1]
      return jsonResponse({ ok: true, key, url: `https://assets.catimation.com/${key}` })
    })
    const generateThumb = vi.fn(async (_input, size) => Buffer.from(`webp-${size}`))

    const key = '/image-history/2026/12/05/abc123.png'
    const url = await uploadBufferToR2Assets(
      {
        key,
        body: Buffer.from('original-png-bytes'),
        contentType: 'image/png',
        picOperations: imageHistoryPicOperations(key, 'image/png'),
      },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        uploadBaseUrl: 'https://upload.catimation.com',
        publicBaseUrl: 'https://assets.catimation.com',
        generateThumb,
      },
    )

    expect(url).toBe('https://assets.catimation.com/image-history/2026/12/05/abc123.png')
    expect(calls.length).toBe(3)
    expect(calls[0]).toMatchObject({
      url: 'https://upload.catimation.com/upload/image-history/2026/12/05/abc123.png',
      method: 'PUT',
      contentType: 'image/png',
    })
    const thumbUrls = calls.slice(1).map((c) => c.url).sort()
    expect(thumbUrls).toEqual([
      'https://upload.catimation.com/upload/image-history/2026/12/05/abc123.thumb1024.webp',
      'https://upload.catimation.com/upload/image-history/2026/12/05/abc123.thumb512.webp',
    ])
    expect(calls.slice(1).every((c) => c.contentType === 'image/webp')).toBe(true)
  })

  it('keeps original upload successful when persisted thumb generation or upload fails', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('.thumb')) return jsonResponse({ ok: false, error: 'transient' }, 503)
      return jsonResponse({ ok: true, url: 'https://assets.catimation.com/image-history/2026/12/05/ok.png' })
    })
    const generateThumb = vi.fn(async (_input, size) => {
      if (size === 512) throw new Error('sharp decode failed')
      return Buffer.from('webp-1024')
    })

    const key = 'image-history/2026/12/05/ok.png'
    const url = await uploadBufferToR2Assets(
      {
        key,
        body: Buffer.from('img'),
        contentType: 'image/png',
        picOperations: imageHistoryPicOperations(key, 'image/png'),
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch, generateThumb },
    )

    expect(url).toBe('https://assets.catimation.com/image-history/2026/12/05/ok.png')
  })

  it('uses single PUT for files at or below multipart threshold and reports progress', async () => {
    const filePath = path.join(tmpDir, 'small.mp4')
    const payload = Buffer.alloc(1024, 0x41)
    await fs.writeFile(filePath, payload)

    const onProgress = vi.fn()
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: true, url: 'https://assets.catimation.com/image-history/media-relay/2026/12/05/small.mp4' }),
    )

    const url = await uploadFileToR2Assets(
      {
        key: 'image-history/media-relay/2026/12/05/small.mp4',
        filePath,
        contentType: 'video/mp4',
        onProgress,
      },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        multipartThresholdBytes: 2048,
      },
    )

    expect(url).toBe('https://assets.catimation.com/image-history/media-relay/2026/12/05/small.mp4')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain('/upload/image-history/')
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ loaded: 1024, total: 1024, percent: 1 }))
  })

  it('splits large files into sequential multipart uploads and reassembles exact bytes', async () => {
    const filePath = path.join(tmpDir, 'large.mp4')
    const payload = Buffer.concat([Buffer.alloc(100, 0x11), Buffer.alloc(100, 0x22), Buffer.alloc(40, 0x33)])
    await fs.writeFile(filePath, payload)

    const receivedParts: Buffer[] = []
    let completedParts: Array<{ partNumber: number; etag: string }> = []

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/multipart/create') {
        return jsonResponse({ ok: true, key: 'image-history/media-relay/large.mp4', uploadId: 'up-42' })
      }
      if (url.pathname === '/multipart/part') {
        const num = Number(url.searchParams.get('partNumber'))
        receivedParts.push(Buffer.from(init?.body as Uint8Array))
        return jsonResponse({ ok: true, partNumber: num, etag: `"etag-${num}"` })
      }
      if (url.pathname === '/multipart/complete') {
        const body = JSON.parse(String(init?.body))
        completedParts = body.parts
        return jsonResponse({
          ok: true,
          url: 'https://assets.catimation.com/image-history/media-relay/large.mp4',
        })
      }
      return jsonResponse({ ok: false, error: 'unexpected route' }, 404)
    })

    const progressPercents: number[] = []
    const url = await uploadFileToR2Assets(
      {
        key: 'image-history/media-relay/large.mp4',
        filePath,
        contentType: 'video/mp4',
        onProgress: (p) => progressPercents.push(p.percent),
      },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        multipartThresholdBytes: 150,
        partSizeBytes: 100,
      },
    )

    expect(url).toBe('https://assets.catimation.com/image-history/media-relay/large.mp4')
    expect(receivedParts.length).toBe(3)
    expect(Buffer.concat(receivedParts).equals(payload)).toBe(true)
    expect(completedParts).toEqual([
      { partNumber: 1, etag: '"etag-1"' },
      { partNumber: 2, etag: '"etag-2"' },
      { partNumber: 3, etag: '"etag-3"' },
    ])
    expect(progressPercents[progressPercents.length - 1]).toBe(1)
  })

  it('calls /multipart/abort when a part upload fails', async () => {
    const filePath = path.join(tmpDir, 'fail.mp4')
    await fs.writeFile(filePath, Buffer.alloc(250, 0xaa))

    let abortedUploadId: string | null = null
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/multipart/create') {
        return jsonResponse({ ok: true, uploadId: 'up-abort-me' })
      }
      if (url.pathname === '/multipart/part') {
        const num = Number(url.searchParams.get('partNumber'))
        if (num === 2) return jsonResponse({ ok: false, error: 'boom' }, 503)
        return jsonResponse({ ok: true, partNumber: num, etag: `"e-${num}"` })
      }
      if (url.pathname === '/multipart/abort') {
        abortedUploadId = JSON.parse(String(init?.body)).uploadId
        return jsonResponse({ ok: true })
      }
      return jsonResponse({}, 404)
    })

    await expect(
      uploadFileToR2Assets(
        { key: 'image-history/fail.mp4', filePath, contentType: 'video/mp4' },
        {
          fetchImpl: fetchImpl as unknown as typeof fetch,
          multipartThresholdBytes: 100,
          partSizeBytes: 100,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 503 })

    expect(abortedUploadId).toBe('up-abort-me')
  })

  it('maps HTTP statuses cleanly to cosErrors retryability and readable descriptions', async () => {
    const fetch503 = vi.fn(async () => jsonResponse({ ok: false, error: 'edge overloaded' }, 503))
    let err503: unknown
    try {
      await uploadBufferToR2Assets(
        { key: 'image-history/a.png', body: Buffer.from('x'), contentType: 'image/png' },
        { fetchImpl: fetch503 as unknown as typeof fetch },
      )
    } catch (e) {
      err503 = e
    }
    expect(err503).toBeInstanceOf(R2UploadError)
    expect(isRetryableCosError(err503)).toBe(true)
    expect(describeCosError(err503)).toContain('HTTP 503')
    expect(describeCosError(err503)).toContain('edge overloaded')

    const fetch403 = vi.fn(async () => jsonResponse({ ok: false, error: 'key outside allowed prefix' }, 403))
    let err403: unknown
    try {
      await uploadBufferToR2Assets(
        { key: 'plugins/evil.zip', body: Buffer.from('x'), contentType: 'application/octet-stream' },
        { fetchImpl: fetch403 as unknown as typeof fetch },
      )
    } catch (e) {
      err403 = e
    }
    expect(err403).toBeInstanceOf(R2UploadError)
    expect(isRetryableCosError(err403)).toBe(false)
    expect(describeCosError(err403)).toContain('HTTP 403')
  })

  it('content-addressed upload skips PUT on HEAD 200 and sends If-None-Match: * on HEAD 404 (handling 412 race)', async () => {
    const body = Buffer.from('lossless-png-payload-12345')
    const key = buildContentAddressedR2Key(
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'image/png',
    )
    expect(key).toBe('image-history/chat-media/sha256/0123456789abcdef0123456789abcdef.png')
    expect(() => buildContentAddressedR2Key('not-a-hex-digest', 'image/png')).toThrow(R2UploadError)

    // Case 1: HEAD 200 -> zero PUT
    const headHitFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('HEAD')
      const urlKey = String(input).split('/upload/')[1]
      return new Response(null, {
        status: 200,
        headers: { 'X-Public-Url': `https://assets.catimation.com/${urlKey}` },
      })
    })
    const r1 = await uploadContentAddressedBufferToR2Assets(
      { body, contentType: 'image/png' },
      { fetchImpl: headHitFetch as unknown as typeof fetch },
    )
    expect(r1.deduplicated).toBe(true)
    expect(r1.url).toBe(`https://assets.catimation.com/${r1.key}`)
    expect(headHitFetch).toHaveBeenCalledTimes(1)

    // Case 2: HEAD 404 -> PUT with If-None-Match: * -> 200
    const calls2: Array<{ method: string; ifNoneMatch: string | null; bytes: number }> = []
    const createFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const bytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0
      calls2.push({ method: init?.method || 'GET', ifNoneMatch: headers.get('If-None-Match'), bytes })
      if (init?.method === 'HEAD') return new Response(null, { status: 404 })
      const urlKey = String(input).split('/upload/')[1]
      return jsonResponse({ ok: true, key: urlKey, url: `https://assets.catimation.com/${urlKey}` }, 200)
    })
    const r2 = await uploadContentAddressedBufferToR2Assets(
      { body, contentType: 'image/png' },
      { fetchImpl: createFetch as unknown as typeof fetch },
    )
    expect(r2.deduplicated).toBe(false)
    expect(calls2).toEqual([
      { method: 'HEAD', ifNoneMatch: null, bytes: 0 },
      { method: 'PUT', ifNoneMatch: '*', bytes: body.byteLength },
    ])

    // Case 3: HEAD 404 -> PUT race returns 412 -> treated as deduplicated success
    const raceFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') return new Response(null, { status: 404 })
      const urlKey = String(input).split('/upload/')[1]
      return jsonResponse({ ok: false, exists: true, key: urlKey, url: `https://assets.catimation.com/${urlKey}` }, 412)
    })
    const r3 = await uploadContentAddressedBufferToR2Assets(
      { body, contentType: 'image/png' },
      { fetchImpl: raceFetch as unknown as typeof fetch },
    )
    expect(r3.deduplicated).toBe(true)
    expect(r3.url).toBe(`https://assets.catimation.com/${r3.key}`)

    // Case 4: Legacy Worker returning HEAD 405 still falls through to PUT
    const legacyFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') return new Response(null, { status: 405 })
      const urlKey = String(input).split('/upload/')[1]
      return jsonResponse({ ok: true, key: urlKey, url: `https://assets.catimation.com/${urlKey}` }, 200)
    })
    const r4 = await uploadContentAddressedBufferToR2Assets(
      { body, contentType: 'image/png' },
      { fetchImpl: legacyFetch as unknown as typeof fetch },
    )
    expect(r4.deduplicated).toBe(false)
    expect(legacyFetch).toHaveBeenCalledTimes(2)
  })
})
