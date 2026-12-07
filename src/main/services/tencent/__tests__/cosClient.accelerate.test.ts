// @vitest-environment node

/**
 * STS 桶上传「先走全球加速域名、失败退回默认域名」。
 *
 * 与 cosClient.test.ts 分开:那边所有实例共用一组 mock,分不清请求打在哪个实例上;
 * 这里每个 `new COS()` 各有一组,靠构造参数里的 `UseAccelerate` 认出加速实例。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeCos {
  opts: Record<string, unknown>
  putObject: ReturnType<typeof vi.fn>
  sliceUploadFile: ReturnType<typeof vi.fn>
  cancelTask: ReturnType<typeof vi.fn>
}

const instances: FakeCos[] = []

/** 每个新实例创建时套用的行为;测试在 import 之前改它。 */
let behave: (cos: FakeCos, accelerate: boolean) => void = () => {}

vi.mock('cos-nodejs-sdk-v5', () => ({
  default: function MockCOS(opts: Record<string, unknown>) {
    const cos: FakeCos = {
      opts,
      putObject: vi.fn(),
      sliceUploadFile: vi.fn(),
      cancelTask: vi.fn(),
    }
    behave(cos, opts.UseAccelerate === true)
    instances.push(cos)
    return cos
  },
}))

vi.mock('../credentials', () => ({
  getCredentials: () => ({ secretId: 'AKIDtestpermanent0001', secretKey: 'k', bucket: 'b', region: 'ap-shanghai' }),
  isLikelyValidSecretId: () => true,
  onCredentialsInvalidated: vi.fn(),
}))

vi.mock('../stsCredentials', () => ({
  getStsCredentials: async () => ({
    tmpSecretId: 'tmp',
    tmpSecretKey: 'k',
    sessionToken: 'tok',
    startTime: 1,
    expiredTime: Math.floor(Date.now() / 1000) + 1800,
    bucket: 'image-master-1345773498',
    region: 'ap-guangzhou',
  }),
  getMediaStsCredentials: async () => ({}),
  clearStsCache: vi.fn(),
}))

const BUCKET = 'image-master-1345773498'
const REGION = 'ap-guangzhou'
const DEFAULT_URL = (key: string) => `https://${BUCKET}.cos.${REGION}.myqcloud.com/${key}`

const ok = (_p: unknown, cb: (err: unknown) => void) => cb(null)
const fail = (err: unknown) => (_p: unknown, cb: (err: unknown) => void) => cb(err)

const accel = () => instances.find((c) => c.opts.UseAccelerate === true)
const plain = () => instances.find((c) => c.opts.UseAccelerate !== true)

const MINUTE = 60 * 1000

describe('tencent/cosClient — 全球加速域名上传', () => {
  beforeEach(() => {
    vi.resetModules()
    process.env.CATIMATION_DISABLE_R2_ASSETS = '1'
    instances.length = 0
    behave = () => {}
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    delete process.env.CATIMATION_DISABLE_R2_ASSETS
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const putBuffer = async (key = 'image-history/a.png', bucket = BUCKET) => {
    const { uploadBufferToBucket } = await import('../cosClient')
    return uploadBufferToBucket({ bucket, region: REGION, key, body: Buffer.from('x') })
  }

  it('开了加速的桶:请求只打在加速实例上,返回的链接仍是默认域名', async () => {
    behave = (cos) => cos.putObject.mockImplementation(ok)

    const url = await putBuffer('image-history/a.png')

    expect(accel()).toBeDefined()
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(accel()!.putObject.mock.calls[0][0]).toMatchObject({
      Bucket: BUCKET,
      Region: REGION,
      Key: 'image-history/cn/a.png',
    })
    // 默认域名的实例连建都不用建。
    expect(plain()).toBeUndefined()
    expect(url).toBe(DEFAULT_URL('image-history/cn/a.png'))
    expect(url).not.toContain('accelerate')
  })

  it('加速实例与默认实例用同一套 STS 票据签名,只差 UseAccelerate', async () => {
    behave = (cos, accelerate) => cos.putObject.mockImplementation(accelerate ? fail({ code: 'X' }) : ok)

    await putBuffer()

    expect(accel()!.opts).toMatchObject({ Protocol: 'https:', Timeout: 120000, UseAccelerate: true })
    expect(plain()!.opts).toMatchObject({ Protocol: 'https:', Timeout: 120000 })
    expect(plain()!.opts.UseAccelerate).toBeUndefined()
    for (const cos of [accel()!, plain()!]) {
      const auth = await new Promise((resolve) => (cos.opts.getAuthorization as any)({}, resolve))
      expect(auth).toMatchObject({ TmpSecretId: 'tmp', TmpSecretKey: 'k', SecurityToken: 'tok' })
    }
  })

  it('没开加速的桶:从不碰加速实例', async () => {
    behave = (cos) => cos.putObject.mockImplementation(ok)

    const url = await putBuffer('k.png', 'some-other-bucket-1345773498')

    expect(accel()).toBeUndefined()
    expect(plain()!.putObject).toHaveBeenCalledTimes(1)
    expect(url).toBe(`https://some-other-bucket-1345773498.cos.${REGION}.myqcloud.com/k.png`)
  })

  it('加速域名失败 → 同一次调用里退回默认域名,调用方拿到成功', async () => {
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation(
        accelerate ? fail({ code: 'BucketAccelerateNotEnabled', statusCode: 400 }) : ok,
      )

    const url = await putBuffer('image-history/b.png')

    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject.mock.calls[0][0]).toMatchObject({ Bucket: BUCKET, Key: 'image-history/cn/b.png' })
    expect(url).toBe(DEFAULT_URL('image-history/cn/b.png'))
  })

  it('两边都失败 → 抛出的是默认域名那一次的错(上层重试 / 重签看到的错不变)', async () => {
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation(
        fail(accelerate ? { code: 'AccelerateSideError' } : { code: 'AccessDenied', statusCode: 403 }),
      )

    await expect(putBuffer()).rejects.toMatchObject({ code: 'AccessDenied', statusCode: 403 })
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject).toHaveBeenCalledTimes(1)
  })

  it('两边都失败 → 只短歇 2 分钟:期间的重试直走默认域名,过后再试加速', async () => {
    behave = (cos) => cos.putObject.mockImplementation(fail({ code: 'NetworkingError' }))

    await expect(putBuffer()).rejects.toMatchObject({ code: 'NetworkingError' })
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject).toHaveBeenCalledTimes(1)

    // 同一次上传的重试:不再先撞一次加速域名。
    await expect(putBuffer()).rejects.toMatchObject({ code: 'NetworkingError' })
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(2 * MINUTE - 1)
    await expect(putBuffer()).rejects.toBeDefined()
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)

    // 短歇到点:没被记过,所以马上恢复尝试加速(而不是等 10 分钟)。
    vi.advanceTimersByTime(1)
    accel()!.putObject.mockImplementation(ok)
    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(2)
  })

  it('加速失败而默认成功 → 记过 10 分钟,到点恢复', async () => {
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation(accelerate ? fail({ code: 'ETIMEDOUT' }) : ok)

    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)

    // 2 分钟的短歇过了也还在记过期内。
    vi.advanceTimersByTime(10 * MINUTE - 1)
    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(1)
    expect(plain()!.putObject).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(1)
    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(2)
  })

  it('连续中招翻倍(10 → 20 → 40 分钟…),封顶 6 小时', async () => {
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation(accelerate ? fail({ code: 'ETIMEDOUT' }) : ok)

    // 每一轮:先确认「差 1 毫秒到点」时仍不碰加速,再到点撞一次。
    const expected = [10, 20, 40, 80, 160, 320, 360, 360]
    await putBuffer()
    let accelCalls = 1
    for (const minutes of expected) {
      vi.advanceTimersByTime(minutes * MINUTE - 1)
      await putBuffer()
      expect(accel()!.putObject, `仍在 ${minutes} 分钟记过期内`).toHaveBeenCalledTimes(accelCalls)
      vi.advanceTimersByTime(1)
      await putBuffer()
      accelCalls += 1
      expect(accel()!.putObject, `${minutes} 分钟到点`).toHaveBeenCalledTimes(accelCalls)
    }
  })

  it('加速成功一次就清零:下次再中招从 10 分钟重新算', async () => {
    let accelerateBroken = true
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation((p: unknown, cb: (err: unknown) => void) =>
        accelerate && accelerateBroken ? cb({ code: 'ETIMEDOUT' }) : cb(null),
      )

    await putBuffer() // 第 1 次记过(10 分钟)
    vi.advanceTimersByTime(10 * MINUTE)
    await putBuffer() // 第 2 次记过(20 分钟)
    vi.advanceTimersByTime(20 * MINUTE)
    accelerateBroken = false
    await putBuffer() // 加速成功 → 清零
    expect(accel()!.putObject).toHaveBeenCalledTimes(3)

    accelerateBroken = true
    await putBuffer() // 重新中招:应是 10 分钟,不是 40 分钟
    expect(accel()!.putObject).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(10 * MINUTE)
    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(5)
  })

  it('同时在传的几个文件一起撞上同一次故障,只记一次过', async () => {
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation(accelerate ? fail({ code: 'ETIMEDOUT' }) : ok)

    await Promise.all([putBuffer('a.png'), putBuffer('b.png'), putBuffer('c.png')])
    expect(accel()!.putObject).toHaveBeenCalledTimes(3)

    // 记了 3 次过的话这里要等 40 分钟。
    vi.advanceTimersByTime(10 * MINUTE)
    await putBuffer()
    expect(accel()!.putObject).toHaveBeenCalledTimes(4)
  })

  it('Pic-Operations 回落在外层:带头的一轮两个域名都试过,才去掉头重来', async () => {
    const seen: string[] = []
    behave = (cos, accelerate) =>
      cos.putObject.mockImplementation((p: { Headers?: Record<string, string> }, cb: (err: unknown) => void) => {
        seen.push(`${accelerate ? 'accel' : 'plain'}:${p.Headers?.['Pic-Operations'] ? 'pic' : 'bare'}`)
        cb(p.Headers?.['Pic-Operations'] ? { code: 'PicOperationsFailed' } : null)
      })

    const { uploadBufferToBucket } = await import('../cosClient')
    const url = await uploadBufferToBucket({
      bucket: BUCKET,
      region: REGION,
      key: 'image-history/p.png',
      body: Buffer.from('x'),
      picOperations: { rules: [{ fileid: 'thumb/p.webp', rule: 'imageMogr2/thumbnail/320x' }] },
    })

    // 带头:加速失败 → 默认失败(两边都失败,只短歇);去掉头:短歇期内直走默认域名。
    expect(seen).toEqual(['accel:pic', 'plain:pic', 'plain:bare'])
    expect(url).toBe(DEFAULT_URL('image-history/cn/p.png'))
  })

  describe('uploadStreamToBucket(分片上传)', () => {
    const putStream = async (hardTimeoutMs?: number) => {
      const { uploadStreamToBucket } = await import('../cosClient')
      return uploadStreamToBucket({
        bucket: BUCKET,
        region: REGION,
        key: 'image-history/media-relay/v.mp4',
        filePath: '/tmp/v.mp4',
        contentType: 'video/mp4',
        ...(hardTimeoutMs ? { hardTimeoutMs } : {}),
      })
    }

    it('先走加速实例,返回默认域名链接', async () => {
      behave = (cos) =>
        cos.sliceUploadFile.mockImplementation((p: { onTaskReady?: (id: string) => void }, cb: (e: unknown) => void) => {
          p.onTaskReady?.('t-ok')
          cb(null)
        })

      const url = await putStream()

      expect(accel()!.sliceUploadFile).toHaveBeenCalledTimes(1)
      expect(accel()!.sliceUploadFile.mock.calls[0][0]).toMatchObject({
        Bucket: BUCKET,
        Region: REGION,
        Key: 'image-history/cn/media-relay/v.mp4',
        FilePath: '/tmp/v.mp4',
        ContentType: 'video/mp4',
      })
      expect(plain()).toBeUndefined()
      expect(accel()!.cancelTask).not.toHaveBeenCalled()
      expect(url).toBe(DEFAULT_URL('image-history/cn/media-relay/v.mp4'))
    })

    it('加速失败:在加速实例上取消它自己的任务,再用默认实例重传', async () => {
      behave = (cos, accelerate) =>
        cos.sliceUploadFile.mockImplementation((p: { onTaskReady?: (id: string) => void }, cb: (e: unknown) => void) => {
          p.onTaskReady?.(accelerate ? 't-accel' : 't-plain')
          cb(accelerate ? { code: 'NetworkingError' } : null)
        })

      const url = await putStream()

      // taskId 属于发起它的实例:取消要打在加速实例上,且只取消加速那一次的任务。
      expect(accel()!.cancelTask).toHaveBeenCalledTimes(1)
      expect(accel()!.cancelTask).toHaveBeenCalledWith('t-accel')
      expect(plain()!.sliceUploadFile).toHaveBeenCalledTimes(1)
      expect(plain()!.cancelTask).not.toHaveBeenCalled()
      expect(url).toBe(DEFAULT_URL('image-history/cn/media-relay/v.mp4'))
    })

    it('两边都失败:各取消各的任务,抛默认域名那次的错', async () => {
      behave = (cos, accelerate) =>
        cos.sliceUploadFile.mockImplementation((p: { onTaskReady?: (id: string) => void }, cb: (e: unknown) => void) => {
          p.onTaskReady?.(accelerate ? 't-accel' : 't-plain')
          cb({ code: accelerate ? 'AccelerateSideError' : 'SignatureDoesNotMatch' })
        })

      await expect(putStream()).rejects.toMatchObject({ code: 'SignatureDoesNotMatch' })

      expect(accel()!.cancelTask).toHaveBeenCalledTimes(1)
      expect(accel()!.cancelTask).toHaveBeenCalledWith('t-accel')
      expect(plain()!.cancelTask).toHaveBeenCalledTimes(1)
      expect(plain()!.cancelTask).toHaveBeenCalledWith('t-plain')
    })

    it('加速那一次卡死到硬超时:取消后退回默认域名,整次上传成功', async () => {
      vi.useRealTimers()
      behave = (cos, accelerate) =>
        cos.sliceUploadFile.mockImplementation((p: { onTaskReady?: (id: string) => void }, cb: (e: unknown) => void) => {
          p.onTaskReady?.(accelerate ? 't-hang' : 't-plain')
          if (!accelerate) cb(null) // 加速实例永不回调
        })

      const url = await putStream(30)

      expect(accel()!.cancelTask).toHaveBeenCalledWith('t-hang')
      expect(plain()!.sliceUploadFile).toHaveBeenCalledTimes(1)
      expect(plain()!.cancelTask).not.toHaveBeenCalled()
      expect(url).toBe(DEFAULT_URL('image-history/cn/media-relay/v.mp4'))
    })
  })
})
