// apihk 渠道在网关层的三块:客户端路由(`createPath` / `queryPath`)、方舟扁平提交体、方舟原生回形的解析。
//
// fetch 注入,所以 URL / 头 / 体与响应解析都能在没有 Electron、不打网络的情况下断言。

import { describe, expect, it, vi } from 'vitest'
import {
  SEEDANCE_APIHK_TASKS_PATH,
  SEEDANCE_GATEWAY_CREATE_PATH,
  SEEDANCE_GATEWAY_QUERY_PATH,
  createSeedanceGatewayClient,
} from '../client'
import {
  apihkNeedsAdaptiveRatio,
  buildSeedanceApihkCreateBody,
  buildSeedanceApihkFinalFromDraftBody,
  buildSeedanceGatewayCreateBody,
  hasFrameRole,
  type SeedanceApihkCreateBody,
} from '../request'
import { parseSeedanceGatewayTaskResult } from '../response'
import type { SeedanceContentItem } from '../../seedance/types'

/** `resolveGatewayOrigin()` 的形状:网关根地址,**不带** `/v1`。 */
const ORIGIN = 'https://miauapi.13797248455.xyz'

const BODY: SeedanceApihkCreateBody = {
  model: 'dreamina-seedance-2-0-mini',
  content: [{ type: 'text', text: '一只猫' }],
  duration: 4,
  ratio: '16:9',
  resolution: '480p',
  generate_audio: false,
}

function okResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function jsonFetch(body: unknown, status = 200) {
  return vi.fn(async () => okResponse(body, status))
}

function apihkClient(fetchImpl: ReturnType<typeof jsonFetch>) {
  return createSeedanceGatewayClient({
    fetchImpl,
    baseUrl: ORIGIN,
    createPath: SEEDANCE_APIHK_TASKS_PATH,
    queryPath: SEEDANCE_APIHK_TASKS_PATH,
  })
}

describe('客户端:apihk 走插件的方舟原生路由', () => {
  it('路径常量:相对网关根地址、不带 /v1,与 Seedance 本家的 /video/generations 不同', () => {
    expect(SEEDANCE_APIHK_TASKS_PATH).toBe('/doubao/api/v3/contents/generations/tasks')
    expect(SEEDANCE_APIHK_TASKS_PATH.startsWith('/v1')).toBe(false)
    expect(SEEDANCE_APIHK_TASKS_PATH).not.toBe(SEEDANCE_GATEWAY_CREATE_PATH)
  })

  it('提交:POST {origin}/doubao/api/v3/contents/generations/tasks,Bearer + JSON,体原样', async () => {
    const fetchImpl = jsonFetch({ id: 'cgt-20261201-abc' })
    const res = await apihkClient(fetchImpl).createTask(BODY, 'shadow-token')

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://miauapi.13797248455.xyz/doubao/api/v3/contents/generations/tasks')
    expect(url).not.toContain('/v1/')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer shadow-token')
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual(BODY)
    expect(res.id).toBe('cgt-20261201-abc')
  })

  it('轮询:GET {origin}/doubao/api/v3/contents/generations/tasks/{id},id 做 URL 编码', async () => {
    const fetchImpl = jsonFetch({ id: 'cgt-1', status: 'running' })
    await apihkClient(fetchImpl).queryTask('cgt-1', 'k')
    await apihkClient(fetchImpl).queryTask('a/b c', 'k')

    const urls = fetchImpl.mock.calls.map((c) => (c as unknown as [string])[0])
    expect(urls[0]).toBe('https://miauapi.13797248455.xyz/doubao/api/v3/contents/generations/tasks/cgt-1')
    expect(urls[1]).toBe('https://miauapi.13797248455.xyz/doubao/api/v3/contents/generations/tasks/a%2Fb%20c')
    const init = fetchImpl.mock.calls[0]?.[1] as unknown as RequestInit
    expect(init.method ?? 'GET').toBe('GET')
  })

  it('归属头:authHeaders 回调的头原样带上(平台余额那条的整份归属头)', async () => {
    const fetchImpl = jsonFetch({ id: 'cgt-1' })
    const client = createSeedanceGatewayClient({
      fetchImpl,
      baseUrl: ORIGIN,
      createPath: SEEDANCE_APIHK_TASKS_PATH,
      queryPath: SEEDANCE_APIHK_TASKS_PATH,
      authHeaders: (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Platform-User-Id': 'u-1' }),
    })
    await client.createTask(BODY, 'tok')
    const headers = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>
    expect(headers['X-Platform-User-Id']).toBe('u-1')
    expect(headers.Authorization).toBe('Bearer tok')
  })

  // 回归:不传 createPath / queryPath 的老调用方(Seedance 本家 / 可灵 / 万相 / 深度)一个字都不能变。
  it('不传路径选项时仍是 {base}/video/generations 与 {base}/videos/{id}', async () => {
    const fetchImpl = jsonFetch({ task_id: 't-1' })
    const client = createSeedanceGatewayClient({ fetchImpl, baseUrl: `${ORIGIN}/v1` })
    await client.createTask(BODY, 'k')
    await client.queryTask('t-1', 'k')
    const urls = fetchImpl.mock.calls.map((c) => (c as unknown as [string])[0])
    expect(urls[0]).toBe(`${ORIGIN}/v1${SEEDANCE_GATEWAY_CREATE_PATH}`)
    expect(urls[1]).toBe(`${ORIGIN}/v1${SEEDANCE_GATEWAY_QUERY_PATH}/t-1`)
    expect(urls[0]).not.toContain('/doubao/')
  })

  it('空密钥在发请求之前就拦下', async () => {
    const fetchImpl = jsonFetch({ id: 'cgt-1' })
    await expect(apihkClient(fetchImpl).createTask(BODY, '  ')).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('轮询回方舟原生形状:状态 / 视频地址 / 用量都解出来', async () => {
    const fetchImpl = jsonFetch({
      id: 'cgt-20261201-abc',
      model: 'doubao-seedance-2-0-mini-260128',
      status: 'succeeded',
      content: { video_url: 'https://ark.example/v.mp4' },
      usage: { completion_tokens: 40594, total_tokens: 40594 },
    })
    const result = await apihkClient(fetchImpl).queryTask('cgt-20261201-abc', 'k')
    expect(result.status).toBe('succeeded')
    expect(result.content?.video_url).toBe('https://ark.example/v.mp4')
    expect(result.usage).toEqual({ completion_tokens: 40594, total_tokens: 40594 })
  })
})

describe('组包:buildSeedanceApihkCreateBody(方舟扁平体)', () => {
  const content: SeedanceContentItem[] = [
    { type: 'text', text: '@图片1 微笑' },
    { type: 'image_url', role: 'reference_image', image_url: { url: 'https://cos.example/a.png' } },
  ]

  it('只有方舟认的七个键;没有 metadata / prompt / draft / tools', () => {
    const body = buildSeedanceApihkCreateBody({
      model: 'dreamina-seedance-2-5',
      content,
      duration: 8,
      ratio: '9:16',
      resolution: '1080p',
      generateAudio: true,
      seed: 7,
    })
    expect(Object.keys(body).sort()).toEqual(['content', 'duration', 'generate_audio', 'model', 'ratio', 'resolution', 'seed'])
    expect(body.content).toBe(content)
  })

  it('没给的值落到网关默认(16:9 / 720p / 5 秒 / 带音频),且默认值与 metadata 信封版一致', () => {
    const flat = buildSeedanceApihkCreateBody({ model: 'dreamina-seedance-2-0', content })
    const envelope = buildSeedanceGatewayCreateBody({ model: 'x', content })
    expect(flat).toEqual({
      model: 'dreamina-seedance-2-0',
      content,
      duration: 5,
      ratio: '16:9',
      resolution: '720p',
      generate_audio: true,
    })
    expect({ duration: flat.duration, ratio: flat.ratio, resolution: flat.resolution, generate_audio: flat.generate_audio }).toEqual({
      duration: envelope.metadata.duration,
      ratio: envelope.metadata.ratio,
      resolution: envelope.metadata.resolution,
      generate_audio: envelope.metadata.generate_audio,
    })
  })

  it('falsy 的合法值不被默认值吃掉:generateAudio false、duration -1', () => {
    const body = buildSeedanceApihkCreateBody({ model: 'm', content, generateAudio: false, duration: -1 })
    expect(body.generate_audio).toBe(false)
    expect(body.duration).toBe(-1)
  })

  it('seed:有限数才带并取整,0 合法;NaN / Infinity / 缺省都不出现', () => {
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, seed: 0 }).seed).toBe(0)
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, seed: 2.5 }).seed).toBe(3)
    for (const seed of [Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
      expect(buildSeedanceApihkCreateBody({ model: 'm', content, seed })).not.toHaveProperty('seed')
    }
  })

  it('兜底提示词:只在没有 text 条目、且兜底非空时才放进最前面', () => {
    const noText: SeedanceContentItem[] = [{ type: 'image_url', role: 'first_frame', image_url: { url: 'https://cos.example/a.png' } }]
    expect(buildSeedanceApihkCreateBody({ model: 'm', content: noText, promptFallback: '兜底' }).content).toEqual([
      { type: 'text', text: '兜底' },
      ...noText,
    ])
    // 已有 text → 不重复放
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, promptFallback: '兜底' }).content).toBe(content)
    // 兜底为空 → 不放一个空 text
    expect(buildSeedanceApihkCreateBody({ model: 'm', content: noText, promptFallback: '' }).content).toBe(noText)
    expect(buildSeedanceApihkCreateBody({ model: 'm', content: noText }).content).toBe(noText)
  })
})

describe('组包:2.5 才有的文档字段(样片 / omni_reference_task_type / output_format / adaptive)', () => {
  const content: SeedanceContentItem[] = [
    { type: 'text', text: '@视频1 换成狗' },
    { type: 'video_url', role: 'reference_video', video_url: { url: 'https://cos.example/v.mp4' } },
  ]

  // 🧬 变异点:不强制 480p、或漏掉 draft:true,这条必红。
  it('样片:draft:true,分辨率不管传什么都是 480p;不是样片时分辨率照给', () => {
    const draft = buildSeedanceApihkCreateBody({ model: 'dreamina-seedance-2-5', content, resolution: '1080p', draft: true })
    expect(draft.draft).toBe(true)
    expect(draft.resolution).toBe('480p')
    const normal = buildSeedanceApihkCreateBody({ model: 'dreamina-seedance-2-5', content, resolution: '1080p' })
    expect(normal).not.toHaveProperty('draft')
    expect(normal.resolution).toBe('1080p')
  })

  it('omni_reference_task_type:给了才出现(reference / edit / extend),缺省 = auto = 不带', () => {
    for (const omniTaskType of ['reference', 'edit', 'extend'] as const) {
      expect(buildSeedanceApihkCreateBody({ model: 'm', content, omniTaskType }).omni_reference_task_type).toBe(omniTaskType)
    }
    expect(buildSeedanceApihkCreateBody({ model: 'm', content })).not.toHaveProperty('omni_reference_task_type')
  })

  it('output_format:只有 mov 才带;mp4 / 缺省都不出现', () => {
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, outputFormat: 'mov' }).output_format).toBe('mov')
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, outputFormat: 'mp4' })).not.toHaveProperty('output_format')
    expect(buildSeedanceApihkCreateBody({ model: 'm', content })).not.toHaveProperty('output_format')
  })

  // 🧬 变异点:adaptiveRatio 不生效、或反过来把没要求的请求也锁成 adaptive,这条必红。
  it('adaptiveRatio:true 才把比例改成 adaptive,不管调用方给的是什么;没有就照给', () => {
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, ratio: '9:16', adaptiveRatio: true }).ratio).toBe('adaptive')
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, adaptiveRatio: true }).ratio).toBe('adaptive')
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, ratio: '9:16' }).ratio).toBe('9:16')
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, ratio: '9:16', adaptiveRatio: false }).ratio).toBe('9:16')
  })

  it('比例 adaptive 本身也是合法的原样值(用户在卡片上直接选了自适应)', () => {
    expect(buildSeedanceApihkCreateBody({ model: 'm', content, ratio: 'adaptive' }).ratio).toBe('adaptive')
  })
})

describe('hasFrameRole / apihkNeedsAdaptiveRatio', () => {
  const img = (role: string): SeedanceContentItem =>
    ({ type: 'image_url', role, image_url: { url: 'https://cos.example/a.png' } }) as SeedanceContentItem

  it('first_frame / last_frame 算首尾帧;reference_image / 纯文本 / 空数组都不算', () => {
    expect(hasFrameRole([img('first_frame')])).toBe(true)
    expect(hasFrameRole([img('last_frame')])).toBe(true)
    expect(hasFrameRole([{ type: 'text', text: 'x' }, img('first_frame'), img('last_frame')])).toBe(true)
    expect(hasFrameRole([img('reference_image')])).toBe(false)
    expect(hasFrameRole([{ type: 'text', text: 'x' }])).toBe(false)
    expect(hasFrameRole([])).toBe(false)
  })

  it('编辑 / 延长 / 带首尾帧 → 必须 adaptive;参考生视频 / 纯参考图 / 文生视频 → 不用', () => {
    const none: SeedanceContentItem[] = [{ type: 'text', text: 'x' }]
    expect(apihkNeedsAdaptiveRatio({ omniTaskType: 'edit', content: none })).toBe(true)
    expect(apihkNeedsAdaptiveRatio({ omniTaskType: 'extend', content: none })).toBe(true)
    expect(apihkNeedsAdaptiveRatio({ content: [img('first_frame')] })).toBe(true)
    expect(apihkNeedsAdaptiveRatio({ omniTaskType: 'reference', content: [img('reference_image')] })).toBe(false)
    expect(apihkNeedsAdaptiveRatio({ content: none })).toBe(false)
  })
})

describe('组包:buildSeedanceApihkFinalFromDraftBody(样片出成片)', () => {
  // 🧬 变异点:往里多塞 duration / ratio / generate_audio / seed / text 任何一样,这条必红。
  it('只有 model + 一条 draft_task + resolution 三个键', () => {
    const body = buildSeedanceApihkFinalFromDraftBody({ model: 'dreamina-seedance-2-5', draftTaskId: 'task_abc', resolution: '4k' })
    expect(body).toEqual({
      model: 'dreamina-seedance-2-5',
      content: [{ type: 'draft_task', draft_task: { id: 'task_abc' } }],
      resolution: '4k',
    })
    expect(Object.keys(body).sort()).toEqual(['content', 'model', 'resolution'])
  })

  it('分辨率:1080p / 4k 原样;720p / 缺省 / 不认识 → 1080p(上游 draft_task 对 720p 报错)', () => {
    for (const resolution of ['1080p', '4k'] as const) {
      expect(buildSeedanceApihkFinalFromDraftBody({ model: 'm', draftTaskId: 't', resolution }).resolution).toBe(resolution)
    }
    expect(buildSeedanceApihkFinalFromDraftBody({ model: 'm', draftTaskId: 't', resolution: '720p' }).resolution).toBe('1080p')
    expect(buildSeedanceApihkFinalFromDraftBody({ model: 'm', draftTaskId: 't' }).resolution).toBe('1080p')
    expect(
      buildSeedanceApihkFinalFromDraftBody({ model: 'm', draftTaskId: 't', resolution: '8k' as never }).resolution,
    ).toBe('1080p')
  })
})

describe('解析:方舟原生回形(apihk 的轮询)', () => {
  it('queued / running / succeeded / failed 四种状态', () => {
    expect(parseSeedanceGatewayTaskResult({ id: 'cgt-1', status: 'queued' }).status).toBe('queued')
    expect(parseSeedanceGatewayTaskResult({ id: 'cgt-1', status: 'running' }).status).toBe('running')
    expect(
      parseSeedanceGatewayTaskResult({ id: 'cgt-1', status: 'succeeded', content: { video_url: 'https://x/v.mp4' } }).status,
    ).toBe('succeeded')
    expect(parseSeedanceGatewayTaskResult({ id: 'cgt-1', status: 'failed' }).status).toBe('failed')
  })

  it('失败带上游的 error.code / error.message(审核拦下就是这一条)', () => {
    const r = parseSeedanceGatewayTaskResult({
      id: 'cgt-1',
      status: 'failed',
      error: { code: 'OutputAudioSensitiveContentDetected', message: 'The output audio may contain copyrighted content.' },
    })
    expect(r.status).toBe('failed')
    expect(r.error).toEqual({
      code: 'OutputAudioSensitiveContentDetected',
      message: 'The output audio may contain copyrighted content.',
    })
  })

  it('用量:顶层 usage 的 completion_tokens / total_tokens', () => {
    const r = parseSeedanceGatewayTaskResult({
      id: 'cgt-1',
      status: 'succeeded',
      content: { video_url: 'https://x/v.mp4' },
      usage: { completion_tokens: 40594, total_tokens: 40594 },
    })
    expect(r.usage).toEqual({ completion_tokens: 40594, total_tokens: 40594 })
  })

  it('用量:只给一个字段就只出现那一个;0 是合法值', () => {
    expect(parseSeedanceGatewayTaskResult({ id: 'c', status: 'running', usage: { total_tokens: 100 } }).usage).toEqual({
      total_tokens: 100,
    })
    expect(parseSeedanceGatewayTaskResult({ id: 'c', status: 'running', usage: { completion_tokens: 0 } }).usage).toEqual({
      completion_tokens: 0,
    })
  })

  it('用量:负数 / 非有限 / 字符串 / 缺省一律当没有(不编一个数出来)', () => {
    for (const usage of [
      { completion_tokens: -1, total_tokens: -5 },
      { completion_tokens: Number.NaN },
      { completion_tokens: '40594' },
      {},
      null,
      undefined,
    ]) {
      expect(parseSeedanceGatewayTaskResult({ id: 'c', status: 'running', usage })).not.toHaveProperty('usage')
    }
  })

  it('视频地址在手就是成功,不管状态词写的是什么(与其它渠道同一条规矩)', () => {
    const r = parseSeedanceGatewayTaskResult({ id: 'c', status: 'running', content: { video_url: 'https://x/v.mp4' } })
    expect(r.status).toBe('succeeded')
    expect(r.content?.video_url).toBe('https://x/v.mp4')
  })
})
