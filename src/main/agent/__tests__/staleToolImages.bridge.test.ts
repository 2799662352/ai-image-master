import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'

/** 与 responsesCompatibilityProxy.test.ts 同样的理由:汇合点自带防抖定时器,这里不需要它。 */
vi.mock('../../services/auth/platformSpend', () => ({
  notePlatformSpend: () => undefined,
}))
import {
  startAnthropicMessagesBridge,
  startResponsesCompatibilityProxy,
} from '../responsesCompatibilityProxy'
import {
  CODEX_COMPACTION_PROMPT_PREFIX,
  STALE_TOOL_IMAGE_COMPACT_KEEP,
  STALE_TOOL_IMAGE_MAX_KEEP,
  STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX,
  STALE_TOOL_IMAGE_PRUNE_BLOCK,
} from '../staleToolImages'

/** 一轮「模型调了工具 → 工具回了一张图」,图里带一个可检索的编号标记。 */
function toolTurn(index: number): Array<Record<string, unknown>> {
  const callId = `call_${index}`
  return [
    { type: 'function_call', call_id: callId, name: 'view_image', arguments: JSON.stringify({ path: `/uploads/shot-${index}.png` }) },
    {
      type: 'function_call_output',
      call_id: callId,
      output: [
        { type: 'input_text', text: `shot ${index}` },
        { type: 'input_image', image_url: `data:image/png;base64,MARK${index}MARK${'A'.repeat(64)}` },
      ],
    },
  ]
}

function inputWithToolImages(count: number): Array<Record<string, unknown>> {
  const turns = Array.from({ length: count }, (_, i) => toolTurn(i)).flat()
  return [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '继续看下一张' }] },
    ...turns,
  ]
}

describe('stale tool images across the HTTP boundary', () => {
  it('forwards old tool images as placeholders and keeps the recent ones intact (Responses bridge)', async () => {
    let seen: unknown
    const server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      seen = JSON.parse(raw)
      response.statusCode = 200
      response.setHeader('content-type', 'application/json')
      response.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const proxy = await startResponsesCompatibilityProxy(`http://127.0.0.1:${port}/v1`)
    try {
      const total = STALE_TOOL_IMAGE_MAX_KEEP + 2 // 22 张:超出高水位 2 张,按块淘汰最早 8 张,留 14 张。
      await fetch(`${proxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3.8-max', stream: true, input: inputWithToolImages(total) }),
      })

      const wire = JSON.stringify(seen)
      for (let old = 0; old < STALE_TOOL_IMAGE_PRUNE_BLOCK; old += 1) {
        expect(wire).not.toContain(`MARK${old}MARK`)
        expect(wire).toContain(`source: /uploads/shot-${old}.png`)
      }
      for (let recent = STALE_TOOL_IMAGE_PRUNE_BLOCK; recent < total; recent += 1) {
        expect(wire).toContain(`MARK${recent}MARK`)
      }
      expect(wire.split(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toHaveLength(STALE_TOOL_IMAGE_PRUNE_BLOCK + 1)
      expect(wire).not.toContain(`source: /uploads/shot-${STALE_TOOL_IMAGE_PRUNE_BLOCK}.png`)
      // 文字部分、调用配对都还在:模型看得到「那一步取过图」。
      expect(wire).toContain('shot 0')
      expect(wire).toContain('"call_id":"call_0"')
    } finally {
      await proxy.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('tightens to 3 newest tool images during a Codex local compaction request', async () => {
    let seen: unknown
    const server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      seen = JSON.parse(raw)
      response.statusCode = 200
      response.setHeader('content-type', 'application/json')
      response.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const proxy = await startResponsesCompatibilityProxy(`http://127.0.0.1:${port}/v1`)
    try {
      const total = 10
      const input = [
        ...inputWithToolImages(total),
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: `${CODEX_COMPACTION_PROMPT_PREFIX}\n\nInclude:\n- Current progress` }],
        },
      ]
      await fetch(`${proxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3.8-max', stream: true, input }),
      })

      const wire = JSON.stringify(seen)
      const expectedEvicted = total - STALE_TOOL_IMAGE_COMPACT_KEEP
      for (let i = 0; i < expectedEvicted; i += 1) expect(wire).not.toContain(`MARK${i}MARK`)
      for (let i = expectedEvicted; i < total; i += 1) expect(wire).toContain(`MARK${i}MARK`)
      expect(wire.split(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toHaveLength(expectedEvicted + 1)
    } finally {
      await proxy.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('lifts the 50 MiB byte cap only for URL-offloadable models when offloadInlineImages is active', async () => {
    const seenBodies: unknown[] = []
    const server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      seenBodies.push(JSON.parse(raw))
      response.statusCode = 200
      response.setHeader('content-type', 'application/json')
      response.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    // 模拟已挂载 R2 URL 转存器（不真实出网，只把收到的 data: 图改成 URL，验证转存前是否被 50 MiB 提前淘汰）。
    const proxy = await startResponsesCompatibilityProxy(`http://127.0.0.1:${port}/v1`, {
      offloadInlineImages: (body) => {
        const input = body.input as Array<Record<string, unknown>>
        for (const item of input) {
          if (item.type !== 'function_call_output' || !Array.isArray(item.output)) continue
          for (const part of item.output as Array<Record<string, unknown>>) {
            if (part.type === 'input_image' && typeof part.image_url === 'string' && part.image_url.startsWith('data:')) {
              part.image_url = `https://assets.catimation.com/image-history/${String(item.call_id)}.png`
            }
          }
        }
      },
    })

    // 14 张 × 4 MiB = 56 MiB > 50 MiB，但 <= 20 张高水位。
    const heavyPayload = (model: string): string => {
      const payload = 'A'.repeat(4 * 1024 * 1024)
      const turns = Array.from({ length: 14 }, (_, i) => [
        { type: 'function_call', call_id: `call_${i}`, name: 'view_image', arguments: JSON.stringify({ path: `/p/${i}.png` }) },
        {
          type: 'function_call_output',
          call_id: `call_${i}`,
          output: [{ type: 'input_image', image_url: `data:image/png;base64,H${i}H${payload}` }],
        },
      ]).flat()
      return JSON.stringify({ model, stream: true, input: turns })
    }

    const prevOffloadEnv = process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD
    const prevR2Env = process.env.CATIMATION_DISABLE_R2_ASSETS
    delete process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD
    delete process.env.CATIMATION_DISABLE_R2_ASSETS

    try {
      // 1) 千问 / DeepSeek 火山（走 R2 URL 转发）：不受 50 MiB 限制，14 张全数保留并转成 URL。
      for (const urlModel of ['qwen3.8-max', 'deepseek-v4-1-flash-261017']) {
        seenBodies.length = 0
        await fetch(`${proxy.baseUrl}/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: heavyPayload(urlModel),
        })
        const wire = JSON.stringify(seenBodies[0])
        expect(wire).not.toContain(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)
        expect(wire).toContain('https://assets.catimation.com/image-history/call_0.png')
        expect(wire).toContain('https://assets.catimation.com/image-history/call_13.png')
      }

      // 2) OriginTensor 仅收 base64 的视觉模型：仍严格按 50 MiB 淘汰最早 8 张。
      seenBodies.length = 0
      await fetch(`${proxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: heavyPayload('deepseek-v4.1-flash-abliterated-fast'),
      })
      const otWire = JSON.stringify(seenBodies[0])
      expect(otWire.split(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toHaveLength(STALE_TOOL_IMAGE_PRUNE_BLOCK + 1)

      // 3) 应急环境变量关闭 R2 转存时，千问自动回落到 50 MiB 保护。
      process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD = '1'
      seenBodies.length = 0
      await fetch(`${proxy.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: heavyPayload('qwen3.8-max'),
      })
      const fallbackWire = JSON.stringify(seenBodies[0])
      expect(fallbackWire.split(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toHaveLength(STALE_TOOL_IMAGE_PRUNE_BLOCK + 1)
    } finally {
      if (prevOffloadEnv === undefined) delete process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD
      else process.env.CATIMATION_DISABLE_INLINE_IMAGE_OFFLOAD = prevOffloadEnv
      if (prevR2Env === undefined) delete process.env.CATIMATION_DISABLE_R2_ASSETS
      else process.env.CATIMATION_DISABLE_R2_ASSETS = prevR2Env
      await proxy.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('applies the same eviction before the Anthropic Messages translation', async () => {
    let seen: unknown
    const server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      seen = JSON.parse(raw)
      response.statusCode = 200
      response.setHeader('content-type', 'text/event-stream')
      response.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: 'message_start',
          message: { id: 'msg_1', model: 'claude-opus-5', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } },
        })}\n\n`,
      )
      response.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const bridge = await startAnthropicMessagesBridge(`http://127.0.0.1:${port}/v1`)
    try {
      const total = STALE_TOOL_IMAGE_MAX_KEEP + 2
      const response = await fetch(`${bridge.baseUrl}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer sk-test-key' },
        body: JSON.stringify({
          model: 'claude-opus-5',
          stream: true,
          instructions: 'You are a helpful assistant.',
          input: inputWithToolImages(total),
        }),
      })
      await response.text()

      // Messages 翻译器本身就不带工具结果里的图(保留的几张在上游也只剩文字),
      // 所以这里只证明一件事:淘汰发生在翻译之前、同一段信封里,占位文字走到了上游。
      const wire = JSON.stringify(seen)
      for (let i = 0; i < total; i += 1) expect(wire).not.toContain(`MARK${i}MARK`)
      expect(wire.split(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toHaveLength(STALE_TOOL_IMAGE_PRUNE_BLOCK + 1)
      expect(wire).toContain('source: /uploads/shot-0.png')
      expect(wire).toContain(`shot ${total - 1}`)
    } finally {
      await bridge.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
