import { describe, expect, it, vi } from 'vitest'
import { createKling45Transport, createKlingTransport, transportFor, type VideoSubmitContext } from '../videoTransport'
import { createSeedanceGatewayClient } from '../seedanceGateway/client'
import { normalizeKling45Poll } from '../kling45/request'
import type { SeedanceGatewayClient } from '../seedanceGateway/client'
import type { SeedanceContentItem } from '../seedance/types'

vi.mock('../auth/gatewayToken', () => ({
  gatewayPlatformHeaders: (token: string) => ({
    Authorization: `Bearer ${token}`,
    'X-Platform-User-Id': 'u-1',
    'X-Project-Id': '345',
  }),
}))

function ctx(over: Partial<VideoSubmitContext> = {}): VideoSubmitContext {
  const content: SeedanceContentItem[] = [{ type: 'text', text: '一只橘猫' }]
  return {
    input: { prompt: '一只橘猫', model: 'kling45', generateAudio: false },
    content,
    model: 'kling45',
    resolution: '1080p',
    ratio: '16:9',
    duration: 8,
    ...over,
  }
}

function gatewayClient(): SeedanceGatewayClient & {
  createTask: ReturnType<typeof vi.fn>
  queryTask: ReturnType<typeof vi.fn>
} {
  return {
    createTask: vi.fn(async () => ({ id: 'kt_1' })),
    queryTask: vi.fn(async () => ({ id: 'kt_1', status: 'running' as const })),
  }
}

describe('transportFor(kling45)', () => {
  it('走 4.5 通道，不落到 4.0，也不落到 Seedance', () => {
    const kling = createKlingTransport(gatewayClient(), () => ({ billing: 'platform', token: 's' }))
    const kling45 = createKling45Transport(gatewayClient(), () => ({ billing: 'platform', token: 's' }))
    const registry = { seedanceOwnKey: kling, kling, kling45 }
    expect(transportFor(registry, 'kling45')).toBe(kling45)
    expect(transportFor(registry, 'kling45', { billing: 'own-key' })).toBe(kling45)
    expect(transportFor(registry, 'kling4')).toBe(kling)
  })

  it('4.5 通道没注册时抛错，不回落到 4.0', () => {
    const kling = createKlingTransport(gatewayClient(), () => ({ billing: 'own-key', token: 'k' }))
    expect(() => transportFor({ seedanceOwnKey: kling, kling }, 'kling45')).toThrow(/可灵 4\.5/)
  })
})

describe('createKling45Transport', () => {
  it('把组包路径作为 createTask 的第 4 个参数', async () => {
    const client = gatewayClient()
    await createKling45Transport(client, () => ({ billing: 'own-key', token: 'miau-key' })).createTask(ctx())
    const [body, key, auth, path] = client.createTask.mock.calls[0]
    expect(body).toEqual({
      model: 'kling-video-v4.5-preview',
      prompt: '一只橘猫',
      settings: { resolution: '1080p', aspect_ratio: '16:9', duration: 8 },
    })
    expect(key).toBe('miau-key')
    expect(auth).toEqual({ Authorization: 'Bearer miau-key' })
    expect(path).toBe('/kling-tokenhub/text-to-video')
  })

  it('平台余额带整份归属头', async () => {
    const client = gatewayClient()
    await createKling45Transport(client, () => ({ billing: 'platform', token: 'shadow-tok' })).createTask(ctx())
    expect(client.createTask.mock.calls[0][2]).toMatchObject({
      Authorization: 'Bearer shadow-tok',
      'X-Platform-User-Id': 'u-1',
    })
  })

  it('没有 deleteTask', () => {
    const transport = createKling45Transport(gatewayClient(), () => ({ billing: 'own-key', token: 'k' }))
    expect(transport.deleteTask).toBeUndefined()
  })

  it('样片转成片：走 /kling-tokenhub/draft-to-video，两个钱包各带各的头', async () => {
    const client = gatewayClient()
    const transport = createKling45Transport(client, () => ({ billing: 'platform', token: 'shadow-tok' }))
    await transport.createTask(
      ctx({
        input: {
          prompt: '由样片生成成片',
          model: 'kling45',
          fromDraftTaskId: 'task_k45_draft',
          finalResolution: '1080p',
          generateAudio: false,
        },
        resolution: '1080p',
      }),
    )
    const [body, key, auth, path] = client.createTask.mock.calls[0]
    expect(path).toBe('/kling-tokenhub/draft-to-video')
    expect(body).toEqual({
      model: 'kling-video-v4.5-preview',
      draft_id: 'task_k45_draft',
      settings: { resolution: '1080p' },
    })
    expect(key).toBe('shadow-tok')
    expect(auth).toMatchObject({ Authorization: 'Bearer shadow-tok', 'X-Platform-User-Id': 'u-1' })
  })
})

describe('可灵 4.5 客户端路径', () => {
  it('POST 打插件路由，GET 轮询把 outputs 收成 video_url', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const body = String(url).includes('/tasks/')
        ? { data: { id: 'kt_9', status: 'succeeded', outputs: [{ url: 'https://cdn.example/out.mp4' }] } }
        : { data: { id: 'kt_9' } }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const client = createSeedanceGatewayClient({
      fetchImpl,
      baseUrl: 'https://gw.example',
      queryPath: '/kling-tokenhub/tasks',
      normalizeQueryBody: normalizeKling45Poll,
    })
    const transport = createKling45Transport(client, () => ({ billing: 'own-key', token: 'k' }))
    await expect(transport.createTask(ctx())).resolves.toEqual({ id: 'kt_9' })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://gw.example/kling-tokenhub/text-to-video')
    const polled = await transport.queryTask('kt_9')
    expect(fetchImpl.mock.calls[1][0]).toBe('https://gw.example/kling-tokenhub/tasks/kt_9')
    expect(polled.content?.video_url).toBe('https://cdn.example/out.mp4')
    expect(polled.status).toBe('succeeded')
  })

  it('拒绝不是本网关路径的提交地址', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const client = createSeedanceGatewayClient({ fetchImpl, baseUrl: 'https://gw.example' })
    await expect(client.createTask({ model: 'x' } as never, 'k', undefined, 'https://evil.example/x')).rejects.toThrow(
      /路径不合法/,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
