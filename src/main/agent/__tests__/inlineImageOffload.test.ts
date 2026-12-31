// @vitest-environment node

import crypto from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supportsRemoteImageUrl } from '../../../shared/modelSettings'
import { resetAssetStorageRegionForTests, setAssetStorageRegion } from '../../services/assetStorageRegion'
import { createInlineImageOffloader, parseImageDataUrl } from '../inlineImageOffload'
import { startResponsesCompatibilityProxy } from '../responsesCompatibilityProxy'

const putObject = vi.hoisted(() => vi.fn())
const cancelTask = vi.hoisted(() => vi.fn())
vi.mock('cos-nodejs-sdk-v5', () => ({
  default: function MockCos() { return { putObject, cancelTask } },
}))
vi.mock('../../services/tencent/credentials', () => ({ onCredentialsInvalidated: vi.fn() }))
vi.mock('../../services/tencent/stsCredentials', () => ({ getStsCredentials: vi.fn(async () => ({})) }))

function makeDataUrl(mime: string, raw: Buffer): string {
  return `data:${mime};base64,${raw.toString('base64')}`
}

describe('inlineImageOffload (lossless region-aware offload)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    putObject.mockReset()
    cancelTask.mockReset()
    resetAssetStorageRegionForTests()
    delete process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD
    delete process.env.CATIMATION_DISABLE_R2_ASSETS
  })

  it('supportsRemoteImageUrl blocks known base64-only / text-only OriginTensor models and allows URL-capable models', () => {
    expect(supportsRemoteImageUrl('deepseek-v4.1-flash-abliterated-fast')).toBe(false)
    expect(supportsRemoteImageUrl('DEEPSEEK-V4.1-FLASH-ABLITERATED-FAST')).toBe(false)
    expect(supportsRemoteImageUrl('DeepSeek-V4.1-Flash-1017-Uncensored')).toBe(false)
    expect(supportsRemoteImageUrl('deepseek-v4.1-flash-1017-uncensored')).toBe(false)
    expect(supportsRemoteImageUrl('qwen4-35b-a3b-uncensored')).toBe(false)
    expect(supportsRemoteImageUrl('GLM-5.3-Uncensored')).toBe(false)
    expect(supportsRemoteImageUrl('glm-5.3-uncensored')).toBe(false)
    expect(supportsRemoteImageUrl('')).toBe(false)
    expect(supportsRemoteImageUrl(undefined)).toBe(false)

    for (const model of [
      'DeepSeek-V4.1-Flash-1214-Uncensored',
      'deepseek-v4.1-flash-1214-uncensored',
      'DeepSeek-V4.1-Flash-1214-Dealigned',
      'deepseek-v4.1-flash-1214-dealigned',
      'deepseek-v4.1-flash-1214-abliterated',
      'deepseek-v4.1-flash-1214-cyber',
      'deepseek-v4.1-flash-1214',
      'deepseek-v4.1-flash-1017-abliterated',
      'DeepSeek-V4.1-Flash-1017-Heretic-Thinking',
      'GLM-5.3-Flash-Uncensored',
      'glm-5.3-flash-abliterated',
      'ling-3.2-flash-abliterated',
      'hy-4.1-flash-abliterated',
      'qwen4-max',
      'gemini-4-neon',
      'gpt-6.2-sol',
      'grok-4.7',
    ]) {
      expect(supportsRemoteImageUrl(model), model).toBe(true)
    }
  })

  it('parseImageDataUrl parses allowed image MIME types and rejects audio/svg/plain URLs', () => {
    const raw = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(parseImageDataUrl(makeDataUrl('image/png', raw))).toMatchObject({
      mimeType: 'image/png',
      estimatedDecodedBytes: 8,
    })
    expect(parseImageDataUrl(makeDataUrl('image/jpg', raw))).toMatchObject({
      mimeType: 'image/jpeg',
    })
    expect(parseImageDataUrl('data:audio/wav;base64,UklGRg==')).toBeNull()
    expect(parseImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull()
    expect(parseImageDataUrl('https://assets.catimation.com/a.png')).toBeNull()
    expect(parseImageDataUrl('data:image/png,not-base64')).toBeNull()
  })

  it('uploads exact lossless bytes, deduplicates within a turn and across turns, and handles tool outputs', async () => {
    const uploadedBuffers: Array<{ digest: string; contentType: string; body: Buffer }> = []
    const uploader = vi.fn(async (opts: { body: Buffer; contentType: string; sha256Hex: string }) => {
      uploadedBuffers.push({ digest: opts.sha256Hex, contentType: opts.contentType, body: Buffer.from(opts.body) })
      return {
        key: `image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
        url: `https://assets.catimation.com/image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
        deduplicated: false,
      }
    })

    const offload = createInlineImageOffloader({ uploader })
    const imgA = crypto.randomBytes(6000)
    const imgB = crypto.randomBytes(7500)
    const tiny = crypto.randomBytes(512) // below 4 KB threshold
    const dataA = makeDataUrl('image/png', imgA)
    const dataB = makeDataUrl('image/webp', imgB)
    const dataTiny = makeDataUrl('image/png', tiny)

    const body: Record<string, unknown> = {
      model: 'deepseek-v4.1-flash-1017-abliterated',
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'check these images' },
            { type: 'input_image', image_url: dataA },
            { type: 'input_image', image_url: dataA }, // duplicate in same request
            { type: 'input_image', image_url: dataTiny }, // tiny -> kept inline
            { type: 'input_image', image_url: 'https://assets.catimation.com/already-remote.png' },
          ],
        },
        {
          type: 'function_call_output',
          call_id: 'call_1',
          output: [{ type: 'input_image', image_url: dataB }],
        },
      ],
    }

    const r1 = await offload(body)
    expect(r1.skippedModel).toBe(false)
    expect(r1.offloaded).toBe(3) // 2x imgA + 1x imgB
    expect(r1.deduplicated).toBe(1) // second imgA deduped in-request
    expect(r1.failed).toBe(0)
    expect(r1.freedBytes).toBeGreaterThan(10_000)
    expect(uploader).toHaveBeenCalledTimes(2)

    // Verify exact byte-for-byte lossless fidelity (no compression!)
    const uploadedByDigest = new Map(uploadedBuffers.map((u) => [u.digest, u]))
    const digestA = crypto.createHash('sha256').update(imgA).digest('hex')
    const digestB = crypto.createHash('sha256').update(imgB).digest('hex')
    expect(uploadedByDigest.get(digestA)?.body.equals(imgA)).toBe(true)
    expect(uploadedByDigest.get(digestB)?.body.equals(imgB)).toBe(true)

    const inputArr = body.input as Array<Record<string, unknown>>
    const userContent = inputArr[0].content as Array<Record<string, unknown>>
    expect(userContent[1].image_url).toBe(`https://assets.catimation.com/image-history/chat-media/sha256/${digestA.slice(0, 32)}.png`)
    expect(userContent[2].image_url).toBe(userContent[1].image_url)
    expect(userContent[3].image_url).toBe(dataTiny) // tiny untouched
    expect(userContent[4].image_url).toBe('https://assets.catimation.com/already-remote.png')

    const toolOutput = inputArr[1].output as Array<Record<string, unknown>>
    expect(toolOutput[0].image_url).toBe(`https://assets.catimation.com/image-history/chat-media/sha256/${digestB.slice(0, 32)}.png`)

    // Turn 2: Codex replays same images -> 100% encodedCache hit, ZERO base64 decodes & ZERO network uploads!
    const bufferFromSpy = vi.spyOn(Buffer, 'from')
    const turn2: Record<string, unknown> = {
      model: 'deepseek-v4.1-flash-1017-abliterated',
      input: [
        { role: 'user', content: [{ type: 'input_image', image_url: dataA }, { type: 'input_image', image_url: dataB }] },
      ],
    }
    const r2 = await offload(turn2)
    expect(r2.offloaded).toBe(2)
    expect(r2.deduplicated).toBe(2)
    expect(uploader).toHaveBeenCalledTimes(2) // unchanged!
    expect(bufferFromSpy).not.toHaveBeenCalled()
    bufferFromSpy.mockRestore()

    r2.restoreInlineImages?.()
    expect(turn2.input).toEqual([
      { role: 'user', content: [{ type: 'input_image', image_url: dataA }, { type: 'input_image', image_url: dataB }] },
    ])
    expect(userContent[1].image_url).toMatch(/^https:/)
    r1.restoreInlineImages?.()
    expect(userContent[1].image_url).toBe(dataA)
    expect(userContent[2].image_url).toBe(dataA)
    expect(userContent[3].image_url).toBe(dataTiny)
    expect(userContent[4].image_url).toBe('https://assets.catimation.com/already-remote.png')
    expect(toolOutput[0].image_url).toBe(dataB)
  })

  it('offloads inline base64 to R2 URL for DeepSeek 1214 models (including Dealigned >4MB bypass)', async () => {
    const uploader = vi.fn(async (opts: { sha256Hex: string }) => ({
      key: `image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
      url: `https://assets.catimation.com/image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
      deduplicated: false,
    }))
    const offload = createInlineImageOffloader({ uploader })
    const dataUrl = makeDataUrl('image/png', crypto.randomBytes(6000))

    for (const model of [
      'DeepSeek-V4.1-Flash-1214-Uncensored',
      'DeepSeek-V4.1-Flash-1214-Dealigned',
      'deepseek-v4.1-flash-1214-abliterated',
      'deepseek-v4.1-flash-1214-cyber',
      'deepseek-v4.1-flash-1214',
    ]) {
      const body: Record<string, unknown> = {
        model,
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
      }
      const res = await offload(body)
      expect(res.skippedModel, model).toBe(false)
      expect(res.offloaded, model).toBe(1)
      const rewrittenUrl = ((body.input as Array<Record<string, unknown>>)[0].content as Array<Record<string, unknown>>)[0].image_url
      expect(String(rewrittenUrl), model).toMatch(/^https:\/\/assets\.catimation\.com\/image-history\/chat-media\/sha256\//)
    }
    // Same image across all 5 models hits dedupe cache -> uploaded once
    expect(uploader).toHaveBeenCalledTimes(1)
  })

  describe('Codex storage region', () => {
    const bytes = Buffer.alloc(6000, 2)
    const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32)
    const key = 'chat-media/sha256/' + hash + '.png'
    const domestic = 'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/' + key
    const global = 'https://assets.catimation.com/image-history/' + key
    const image = makeDataUrl('image/png', bytes)
    function request(src = image) {
      return { model: 'gpt-6.3-astra', input: [{ type: 'input_image', image_url: src }] }
    }

    it('routes each request to the selected bucket, including both caches after a live switch', async () => {
      const r2 = vi.fn(async () => new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', r2)
      putObject.mockImplementation((_options, cb) => cb(null, {}))
      const offload = createInlineImageOffloader()
      const first = request()
      await offload(first)
      expect(first.input[0].image_url).toBe(domestic)
      expect(putObject).toHaveBeenCalledWith(expect.objectContaining({
        Bucket: 'image-master-1345773498', Region: 'ap-guangzhou', Key: 'image-history/cn/' + key,
        Body: bytes, ContentType: 'image/png',
      }), expect.any(Function))
      expect(r2).not.toHaveBeenCalled()

      await setAssetStorageRegion('r2-global')
      // Same bytes with different data URL spelling must miss even the decoded content cache.
      for (const src of [image.replace(';base64', ';charset=utf-8;base64'), image]) {
        const next = request(src)
        await offload(next)
        expect(next.input[0].image_url).toBe(global)
      }
      expect(r2).toHaveBeenCalledTimes(1)
      await setAssetStorageRegion('cos-cn')
      const replay = request()
      expect((await offload(replay)).deduplicated).toBe(1)
      expect(replay.input[0].image_url).toBe(domestic)
      expect(putObject).toHaveBeenCalledTimes(1)
      expect(r2).toHaveBeenCalledTimes(1)
    })

    it('keeps concurrent uploads isolated and pins queued images to their original request', async () => {
      const r2 = vi.fn(async () => new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', r2)
      let finish!: () => void
      putObject.mockImplementationOnce((_options, cb) => { finish = () => cb(null, {}) })
        .mockImplementation((_options, cb) => cb(null, {}))
      const offload = createInlineImageOffloader({ maxConcurrency: 1 })
      const first = request()
      first.input.push(request(makeDataUrl('image/png', Buffer.alloc(6000, 3))).input[0])
      const inFlight = offload(first)
      await vi.waitFor(() => expect(putObject).toHaveBeenCalledTimes(1))
      await setAssetStorageRegion('r2-global')
      const second = request()
      const other = offload(second)
      finish()
      await Promise.all([inFlight, other])
      expect(first.input[0].image_url).toBe(domestic)
      expect(first.input[1].image_url).toContain('/image-history/cn/chat-media/')
      expect(second.input[0].image_url).toBe(global)
      expect(putObject).toHaveBeenCalledTimes(2)
      expect(r2).toHaveBeenCalledTimes(1)
    })

    it('cancels an outstanding COS task and keeps the inline image on abort', async () => {
      const controller = new AbortController()
      putObject.mockImplementation(({ onTaskReady }) => {
        onTaskReady('cos-upload')
        queueMicrotask(() => controller.abort())
      })
      const input = request()
      const result = await createInlineImageOffloader()(input, controller.signal)
      expect(cancelTask).toHaveBeenCalledWith('cos-upload')
      expect(putObject).toHaveBeenCalledTimes(1)
      expect(result.failed).toBe(1)
      expect(input.input[0].image_url).toBe(image)
    })

    it('does not wait past the deadline for a shared upload or a pending credential lookup', async () => {
      const uploader = vi.fn(() => new Promise<never>(() => {}))
      const input = request()
      const result = await createInlineImageOffloader({ uploader, timeoutMs: 25 })(input)
      expect(result.failed).toBe(1)
      expect(input.input[0].image_url).toBe(image)
    })

    it('keeps the original bytes on a domestic upload failure and never falls back to R2', async () => {
      const r2 = vi.fn(async () => new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', r2)
      putObject.mockImplementation((_options, cb) => cb(new Error('simulated COS rejection')))
      const input = request()
      const result = await createInlineImageOffloader()(input)
      expect(result.failed).toBe(1)
      expect(input.input[0].image_url).toBe(image)
      expect(r2).not.toHaveBeenCalled()
    })
  })

  it('leaves base64 untouched for base64-only models (zero uploads)', async () => {
    const uploader = vi.fn()
    const offload = createInlineImageOffloader({ uploader })
    const dataUrl = makeDataUrl('image/png', crypto.randomBytes(6000))

    for (const model of [
      'deepseek-v4.1-flash-abliterated-fast',
      'DeepSeek-V4.1-Flash-1017-Uncensored',
      'qwen4-35b-a3b-uncensored',
      'GLM-5.3-Uncensored',
    ]) {
      const body: Record<string, unknown> = {
        model,
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
      }
      const res = await offload(body)
      expect(res.skippedModel).toBe(true)
      expect(res.offloaded).toBe(0)
      expect(((body.input as Array<Record<string, unknown>>)[0].content as Array<Record<string, unknown>>)[0].image_url).toBe(dataUrl)
    }
    expect(uploader).not.toHaveBeenCalled()
  })

  it('fails open on upload error: preserves failed slot base64 while keeping successful slots', async () => {
    const imgOk = crypto.randomBytes(5000)
    const imgBad = crypto.randomBytes(5000)
    const digestBad = crypto.createHash('sha256').update(imgBad).digest('hex')

    const uploader = vi.fn(async (opts: { sha256Hex: string }) => {
      if (opts.sha256Hex === digestBad) throw new Error('simulated R2 network blip')
      return {
        key: `image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
        url: `https://assets.catimation.com/image-history/chat-media/sha256/${opts.sha256Hex.slice(0, 32)}.png`,
        deduplicated: false,
      }
    })

    const offload = createInlineImageOffloader({ uploader })
    const dataOk = makeDataUrl('image/png', imgOk)
    const dataBad = makeDataUrl('image/png', imgBad)
    const body: Record<string, unknown> = {
      model: 'glm-5.3-flash-abliterated',
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_image', image_url: dataOk },
            { type: 'input_image', image_url: dataBad },
          ],
        },
      ],
    }

    const res = await offload(body)
    expect(res.offloaded).toBe(1)
    expect(res.failed).toBe(1)
    const content = ((body.input as Array<Record<string, unknown>>)[0].content) as Array<Record<string, unknown>>
    expect(String(content[0].image_url)).toMatch(/^https:\/\/assets\.catimation\.com\//)
    expect(content[1].image_url).toBe(dataBad)
  })

  it('honors CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD and CATIMATION_DISABLE_R2_ASSETS kill switches', async () => {
    const uploader = vi.fn()
    const offload = createInlineImageOffloader({ uploader })
    const dataUrl = makeDataUrl('image/png', crypto.randomBytes(6000))

    process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD = '1'
    const body1: Record<string, unknown> = {
      model: 'deepseek-v4.1-flash-1017-abliterated',
      input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
    }
    expect((await offload(body1)).offloaded).toBe(0)

    delete process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD
    process.env.CATIMATION_DISABLE_R2_ASSETS = '1'
    const body2: Record<string, unknown> = {
      model: 'deepseek-v4.1-flash-1017-abliterated',
      input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
    }
    expect((await offload(body2)).offloaded).toBe(0)
    expect(uploader).not.toHaveBeenCalled()
  })

  describe('upstream URL download failures', () => {
    const dataUrl = makeDataUrl('image/png', Buffer.alloc(6000, 7))
    const remoteUrl = 'https://assets.catimation.com/image-history/chat-media/sha256/a.png'
    const timeout = {
      type: 'invalid_request_error', param: 'url', code: 'invalid_value',
      message: 'Unable to download content from the provided URL before the timeout. Check that the URL is publicly accessible and responds promptly, or upload the file and provide a file_id instead.',
    }
    const forbiddenDownload = {
      ...timeout,
      message: 'Error while downloading file. Upstream status code: 403.',
    }
    const body = {
      model: 'gpt-6.3-astra',
      stream: true,
      input: [
        { role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] },
        { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_image', image_url: dataUrl }] },
      ],
    }

    async function exercise(
      payload: Record<string, unknown> = body,
      error = timeout,
      status = 400,
      retryFails = false,
    ) {
      const requests: Record<string, unknown>[] = []
      const auth: Array<string | undefined> = []
      const upstream = createServer(async (req, res) => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        auth.push(req.headers.authorization)
        if (requests.length === 1 || retryFails) {
          res.writeHead(status, { 'content-type': 'application/json', 'x-attempt': String(requests.length) })
          res.end(JSON.stringify({ error }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'x-attempt': '2' })
        res.end('data: [DONE]\n\n')
      })
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
      const uploader = vi.fn(async () => ({ key: 'a.png', url: remoteUrl, deduplicated: false }))
      const proxy = await startResponsesCompatibilityProxy('http://127.0.0.1:' + (upstream.address() as AddressInfo).port + '/v1', {
        offloadInlineImages: createInlineImageOffloader({ uploader }),
        isFastAstraTurn: (thread) => thread === 'test',
        xaiServerTools: () => ({ xSearch: false, codeInterpreter: true, remoteMcp: [] }),
      })
      try {
        const response = await fetch(proxy.baseUrl + '/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer mock', thread_id: 'test' },
          body: JSON.stringify(payload),
        })
        return { requests, auth, uploader, response, text: await response.text() }
      } finally {
        await proxy.close()
        upstream.closeAllConnections()
        await new Promise<void>((resolve) => upstream.close(() => resolve()))
      }
    }

    it.each([
      { reason: 'URL timeout', status: 400, error: timeout },
      { reason: 'file host 403', status: 400, error: forbiddenDownload },
      { reason: 'file host 403', status: 422, error: forbiddenDownload },
    ])('restores images once for $reason in HTTP $status, preserving tier, headers and streaming', async ({ status, error }) => {
      const { requests, response, text, auth, uploader } = await exercise(body, error, status)
      expect(requests).toHaveLength(2)
      expect(uploader).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(requests[0]).split(remoteUrl)).toHaveLength(3)
      expect(requests[1]).toEqual({ ...body, service_tier: 'priority' })
      expect(auth).toEqual(['Bearer mock', 'Bearer mock'])
      expect(response.status).toBe(200)
      expect(response.headers.get('x-attempt')).toBe('2')
      expect(text).toBe('data: [DONE]\n\n')
    })

    it('leaves xAI tools intact on image errors and never retries a second rejection', async () => {
      const { requests, response, text } = await exercise(
        { ...body, model: 'grok-4.7', tools: [{ type: 'web_search' }] },
        { ...timeout, message: 'Failed to download file.' }, 422, true,
      )
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1])).toContain(dataUrl)
      expect(requests[1]).toMatchObject({ tools: [{ type: 'web_search' }, { type: 'code_interpreter' }] })
      expect(response.status).toBe(422)
      expect(response.headers.get('x-attempt')).toBe('2')
      expect(text).toContain('Failed to download file.')
    })

    it.each([
      [400, { ...timeout, message: 'Invalid value for URL.' }],
      [400, { ...timeout, param: 'file_id' }],
      [400, { ...timeout, code: 'invalid_api_key' }],
      [400, { ...forbiddenDownload, param: 'file_id' }],
      [400, { ...forbiddenDownload, message: 'Upstream status code: 403.' }],
      [403, forbiddenDownload],
      [403, timeout],
      [429, timeout],
      [502, timeout],
    ] as const)('passes through unrelated or uncertain HTTP %s failures', async (status, error) => {
      const { requests, response, text } = await exercise(body, error, status)
      expect(requests).toHaveLength(1)
      expect(response.status).toBe(status)
      expect(JSON.parse(text)).toEqual({ error })
    })

    it('keeps the original rejection when restoring the images would exceed the inline budget', async () => {
      const large = 'data:image/png;base64,' + 'A'.repeat(26 * 1024 * 1024)
      const image = { type: 'input_image', image_url: large }
      const { requests, response, text } = await exercise({
        ...body, input: [{ role: 'user', content: [image, image] }],
      })
      expect(requests).toHaveLength(1)
      expect(JSON.stringify(requests[0])).toContain(remoteUrl)
      expect(response.status).toBe(400)
      expect(JSON.parse(text)).toEqual({ error: timeout })
    })

    it.each([timeout, forbiddenDownload])('does not retry caller URLs for $message', async (error) => {
      const { requests, uploader, response } = await exercise({
        ...body, input: [{ role: 'user', content: [{ type: 'input_image', image_url: remoteUrl }] }],
      }, error)
      expect(requests).toHaveLength(1)
      expect(uploader).not.toHaveBeenCalled()
      expect(response.status).toBe(400)
    })
  })

  it('integrates cleanly with startResponsesCompatibilityProxy and stays fail-open when offloader throws', async () => {
    const receivedBodies: Array<Record<string, unknown>> = []
    const upstream = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      receivedBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ id: 'resp_1', status: 'completed', output: [] }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port

    const img = crypto.randomBytes(6000)
    const digest = crypto.createHash('sha256').update(img).digest('hex')
    const dataUrl = makeDataUrl('image/png', img)

    const offloader = createInlineImageOffloader({
      uploader: async () => ({
        key: `image-history/chat-media/sha256/${digest.slice(0, 32)}.png`,
        url: `https://assets.catimation.com/image-history/chat-media/sha256/${digest.slice(0, 32)}.png`,
        deduplicated: false,
      }),
    })

    const proxy = await startResponsesCompatibilityProxy(`http://127.0.0.1:${upstreamPort}/v1`, {
      offloadInlineImages: offloader,
    })

    const throwingProxy = await startResponsesCompatibilityProxy(`http://127.0.0.1:${upstreamPort}/v1`, {
      offloadInlineImages: async () => {
        throw new Error('unexpected crash')
      },
    })

    try {
      const r1 = await fetch(`${proxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-v4.1-flash-1017-abliterated',
          input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
        }),
      })
      expect(r1.status).toBe(200)
      const sent1 = ((receivedBodies[0].input as Array<Record<string, unknown>>)[0].content as Array<Record<string, unknown>>)[0]
      expect(sent1.image_url).toBe(`https://assets.catimation.com/image-history/chat-media/sha256/${digest.slice(0, 32)}.png`)

      // Fail-open when offloader throws
      const r2 = await fetch(`${throwingProxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-v4.1-flash-1017-abliterated',
          input: [{ role: 'user', content: [{ type: 'input_image', image_url: dataUrl }] }],
        }),
      })
      expect(r2.status).toBe(200)
      const sent2 = ((receivedBodies[1].input as Array<Record<string, unknown>>)[0].content as Array<Record<string, unknown>>)[0]
      expect(sent2.image_url).toBe(dataUrl)
    } finally {
      await proxy.close()
      await throwingProxy.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })
})
