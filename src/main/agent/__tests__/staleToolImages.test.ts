import { describe, expect, it } from 'vitest'
import {
  CODEX_COMPACTION_PROMPT_PREFIX,
  STALE_TOOL_IMAGE_COMPACT_KEEP,
  STALE_TOOL_IMAGE_MAX_BYTES,
  STALE_TOOL_IMAGE_MAX_KEEP,
  STALE_TOOL_IMAGE_MIN_KEEP,
  STALE_TOOL_IMAGE_PLACEHOLDER,
  STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX,
  STALE_TOOL_IMAGE_PRUNE_BLOCK,
  STALE_TOOL_IMAGE_SOURCE_MAX_CHARS,
  evictStaleToolImages,
  isCompactionRequest,
} from '../staleToolImages'

type Item = Record<string, unknown>

function dataUrl(tag: string, size = 16): string {
  return `data:image/png;base64,${tag}${'A'.repeat(size)}`
}

/** 一条带图的工具结果:一段文字 + 一张内联图,按调用先后编号。 */
function toolImageOutput(index: number, size = 16, type = 'function_call_output'): Item {
  return {
    type,
    call_id: `call_${index}`,
    output: [
      { type: 'input_text', text: `result ${index}` },
      { type: 'input_image', image_url: dataUrl(`#${index}#`, size) },
    ],
  }
}

function bodyWithToolImages(count: number, size = 16): { input: Item[] } {
  return { input: Array.from({ length: count }, (_, i) => toolImageOutput(i, size)) }
}

/** 哪几条工具结果的图被换成了占位文字。 */
function evictedIndices(body: { input: Item[] }): number[] {
  const out: number[] = []
  body.input.forEach((item, i) => {
    const parts = item.output
    if (!Array.isArray(parts)) return
    if (
      parts.some(
        (part: Item) =>
          part.type === 'input_text'
          && typeof part.text === 'string'
          && part.text.startsWith(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX),
      )
    ) {
      out.push(i)
    }
  })
  return out
}

describe('evictStaleToolImages', () => {
  it('leaves the request alone while the tool images fit both count and byte budgets', () => {
    const body = bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP)
    const before = JSON.stringify(body)

    const result = evictStaleToolImages(body)

    expect(result).toEqual({ evicted: 0, retained: STALE_TOOL_IMAGE_MAX_KEEP, freedBytes: 0 })
    expect(JSON.stringify(body)).toBe(before)
  })

  it('evicts the oldest images in whole blocks once the count window overflows', () => {
    // 21 张超出 1 张,按块淘汰:一次丢 8 张,留 13 张。
    const count = STALE_TOOL_IMAGE_MAX_KEEP + 1
    const body = bodyWithToolImages(count)

    const result = evictStaleToolImages(body)

    expect(result.evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
    expect(result.retained).toBe(count - STALE_TOOL_IMAGE_PRUNE_BLOCK)
    expect(evictedIndices(body)).toEqual(
      Array.from({ length: STALE_TOOL_IMAGE_PRUNE_BLOCK }, (_, i) => i),
    )
  })

  it('swaps the image for a text placeholder in place and keeps sibling parts and ids', () => {
    const count = STALE_TOOL_IMAGE_MAX_KEEP + 1
    const body = bodyWithToolImages(count)

    evictStaleToolImages(body)

    expect(body.input[0]).toEqual({
      type: 'function_call_output',
      call_id: 'call_0',
      output: [
        { type: 'input_text', text: 'result 0' },
        { type: 'input_text', text: STALE_TOOL_IMAGE_PLACEHOLDER },
      ],
    })
    // 没被淘汰的那条一个字节都不变。
    expect(body.input[count - 1]).toEqual(toolImageOutput(count - 1))
  })

  it('only ever grows the evicted set as the history grows (prompt-cache prefix stays stable)', () => {
    let previous: number[] = []
    for (let count = 1; count <= 60; count += 1) {
      const body = bodyWithToolImages(count)
      evictStaleToolImages(body)
      const current = evictedIndices(body)
      // 新一轮淘汰的永远是上一轮淘汰集合的超集,且都是最老的那批。
      expect(current.slice(0, previous.length)).toEqual(previous)
      expect(current).toEqual(Array.from({ length: current.length }, (_, i) => i))
      previous = current
    }
  })

  it('moves the boundary only once per block of 8, not on every new image', () => {
    const evictedCounts = new Set<number>()
    for (let count = STALE_TOOL_IMAGE_MAX_KEEP + 1; count <= STALE_TOOL_IMAGE_MAX_KEEP + STALE_TOOL_IMAGE_PRUNE_BLOCK; count += 1) {
      const body = bodyWithToolImages(count)
      evictStaleToolImages(body)
      evictedCounts.add(evictedIndices(body).length)
    }
    // 21..28 张都落在同一档里(全淘汰 8 张),边界 8 轮不动。
    expect(evictedCounts).toEqual(new Set([STALE_TOOL_IMAGE_PRUNE_BLOCK]))

    // 第 29 张进入下一档,一次跳到淘汰 16 张。
    const nextBlock = bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP + STALE_TOOL_IMAGE_PRUNE_BLOCK + 1)
    evictStaleToolImages(nextBlock)
    expect(evictedIndices(nextBlock)).toHaveLength(STALE_TOOL_IMAGE_PRUNE_BLOCK * 2)
  })

  it('never touches user-message images, however many tool images pile up', () => {
    const userImage = { type: 'input_image', image_url: dataUrl('user') }
    const body = {
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: '看这张' }, userImage] },
        ...bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP + 5).input,
      ],
    }

    evictStaleToolImages(body)

    expect((body.input[0].content as Item[])[1]).toEqual(userImage)
  })

  it('ignores images that are not inline data URLs (nothing heavy to drop)', () => {
    const remote = { type: 'input_image', image_url: 'https://cos.example.com/a.png' }
    const body = {
      input: [
        { type: 'function_call_output', call_id: 'remote', output: [remote] },
        ...bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP + 2).input,
      ],
    }

    const result = evictStaleToolImages(body)

    expect(body.input[0].output).toEqual([remote])
    // 远程图不占名额:22 张内联图里淘汰 8 张。
    expect(result.evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
  })

  it('handles custom_tool_call_output the same way and skips plain-string outputs', () => {
    const count = STALE_TOOL_IMAGE_MAX_KEEP + 1
    const body = {
      input: [
        { type: 'function_call_output', call_id: 'text', output: 'plain text result' },
        ...Array.from({ length: count }, (_, i) => toolImageOutput(i, 16, 'custom_tool_call_output')),
      ],
    }

    const result = evictStaleToolImages(body)

    expect(result.evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
    expect(body.input[0].output).toBe('plain text result')
    expect(evictedIndices(body)).toEqual(
      Array.from({ length: STALE_TOOL_IMAGE_PRUNE_BLOCK }, (_, i) => i + 1),
    )
  })

  describe('byte budget (50 MiB ceiling + batch eviction + minKeep floor)', () => {
    it('leaves large images untouched while both count <= 20 and total bytes <= 50 MiB', () => {
      // 12 张各约 4 MiB = 48 MiB <= 50 MiB,平时一张不删。
      const fourMiB = 4 * 1024 * 1024
      const body = bodyWithToolImages(12, fourMiB)

      const result = evictStaleToolImages(body)

      expect(result).toEqual({ evicted: 0, retained: 12, freedBytes: 0 })
      expect(evictedIndices(body)).toEqual([])
    })

    it('evicts in batches of 8 once inline bytes exceed maxBytes even when count <= 20', () => {
      // 100 KB 预算、每张 8 KB:12 张 = 96 KB 不删;13..20 张都落同一档(整批删 8 张),缓存前缀稳定。
      const maxBytes = 100_000
      const perImage = 8_000

      const under = bodyWithToolImages(12, perImage)
      expect(evictStaleToolImages(under, { maxBytes }).evicted).toBe(0)

      for (let count = 13; count <= 20; count += 1) {
        const body = bodyWithToolImages(count, perImage)
        const result = evictStaleToolImages(body, { maxBytes })
        expect(result.evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
        expect(result.retained).toBe(count - STALE_TOOL_IMAGE_PRUNE_BLOCK)
      }
    })

    it('honors minKeep = 3 floor when a full batch of 8 would leave fewer than 3 images', () => {
      // 7 张各 8_000 B = 56_000 B > 50_000 B:保底留 3 张(24_000 B <= 50_000 B),因此只淘汰 4 张而非 8 张。
      const body = bodyWithToolImages(7, 8_000)

      const result = evictStaleToolImages(body, { maxBytes: 50_000 })

      expect(result.evicted).toBe(4)
      expect(result.retained).toBe(STALE_TOOL_IMAGE_MIN_KEEP)
      expect(evictedIndices(body)).toEqual([0, 1, 2, 3])
    })

    it('counts non-tool user images toward the byte budget without ever modifying them', () => {
      // 预算 50_000 B,用户贴了 30_000 B,工具图 12 张 × 2_000 B = 24_000 B(合 54_000 > 50_000):
      // 触发整批淘汰 8 张工具图,用户图原封不动。
      const userImage = { type: 'input_image', image_url: dataUrl('user', 30_000) }
      const body = {
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: '原图' }, userImage] },
          ...bodyWithToolImages(12, 2_000).input,
        ],
      }

      const result = evictStaleToolImages(body, { maxBytes: 50_000 })

      expect(result.evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
      expect(result.retained).toBe(4)
      expect((body.input[0].content as Item[])[1]).toEqual(userImage)
    })

    it('drops below minKeep = 3 when even the newest 3 images exceed maxBytes (hard 413 guard), while always sparing the newest 1', () => {
      // 4 张各 20_000 B = 80_000 B,预算 50_000 B:最新 3 张 = 60_000 B 仍超限,退到保留最新 2 张(40_000 B)。
      const fourHuge = bodyWithToolImages(4, 20_000)
      const res4 = evictStaleToolImages(fourHuge, { maxBytes: 50_000 })
      expect(res4.evicted).toBe(2)
      expect(res4.retained).toBe(2)

      // 3 张各 30_000 B = 90_000 B,预算 50_000 B:连 2 张都超限,退到只留最新 1 张。
      const threeHuge = bodyWithToolImages(3, 30_000)
      const res3 = evictStaleToolImages(threeHuge, { maxBytes: 50_000 })
      expect(res3.evicted).toBe(2)
      expect(res3.retained).toBe(1)

      // 仅 1 张 60_000 B 超预算:仍然保留最新这 1 张。
      const oneHuge = bodyWithToolImages(1, 60_000)
      const res1 = evictStaleToolImages(oneHuge, { maxBytes: 50_000 })
      expect(res1).toEqual({ evicted: 0, retained: 1, freedBytes: 0 })
    })

    it('skips byte-based eviction when maxBytes is Infinity (URL-offload channels) while still enforcing the 20-image cap', () => {
      // 14 张各 4 MiB = 56 MiB > 50 MiB:
      // 1) 默认(base64 通道)触发字节淘汰(整批删 8 张);
      const base64Body = bodyWithToolImages(14, 4 * 1024 * 1024)
      expect(evictStaleToolImages(base64Body).evicted).toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)

      // 2) maxBytes: Infinity(URL 转发通道)不限制 MB 数,14 张全留;
      const urlBody = bodyWithToolImages(14, 4 * 1024 * 1024)
      expect(evictStaleToolImages(urlBody, { maxBytes: Number.POSITIVE_INFINITY })).toEqual({
        evicted: 0,
        retained: 14,
        freedBytes: 0,
      })

      // 3) 但超过 20 张高水位仍按 8 张整批淘汰。
      const urlOverflow = bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP + 1, 16)
      expect(evictStaleToolImages(urlOverflow, { maxBytes: Number.POSITIVE_INFINITY }).evicted)
        .toBe(STALE_TOOL_IMAGE_PRUNE_BLOCK)
    })

    it('stays monotonically non-decreasing under mixed image sizes and byte pressure', () => {
      const sizes = [
        4_000, 12_000, 3_000, 22_000, 5_000, 18_000, 6_000, 9_000, 15_000, 7_000,
        25_000, 4_000, 8_000, 11_000, 3_000, 14_000, 6_000, 9_000, 5_000, 10_000,
        12_000, 7_000, 8_000, 6_000, 19_000,
      ]
      let previous: number[] = []
      for (let len = 1; len <= sizes.length; len += 1) {
        const body = {
          input: sizes.slice(0, len).map((sz, i) => toolImageOutput(i, sz)),
        }
        evictStaleToolImages(body, { maxBytes: 50_000 })
        const current = evictedIndices(body)
        expect(current.slice(0, previous.length)).toEqual(previous)
        expect(current).toEqual(Array.from({ length: current.length }, (_, i) => i))
        previous = current
      }
    })
  })

  describe('compaction tightening', () => {
    it('tightens to 3 newest tool images only when the request is a Codex compaction call', () => {
      const compactionMsg: Item = {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: `${CODEX_COMPACTION_PROMPT_PREFIX}\n\nInclude:\n- Progress` }],
      }
      const normalBody = bodyWithToolImages(15)
      expect(evictStaleToolImages(normalBody).evicted).toBe(0)

      const compactBody = { input: [...bodyWithToolImages(15).input, compactionMsg] }
      expect(isCompactionRequest(compactBody.input)).toBe(true)

      const result = evictStaleToolImages(compactBody)
      expect(result.evicted).toBe(15 - STALE_TOOL_IMAGE_COMPACT_KEEP)
      expect(result.retained).toBe(STALE_TOOL_IMAGE_COMPACT_KEEP)
      expect(evictedIndices(compactBody)).toEqual(Array.from({ length: 12 }, (_, i) => i))
    })

    it('detects string-content compaction prompts and keeps <= 3 images untouched', () => {
      const compactMsg: Item = { role: 'user', content: CODEX_COMPACTION_PROMPT_PREFIX }
      const body = { input: [...bodyWithToolImages(3).input, compactMsg] }

      expect(isCompactionRequest(body.input)).toBe(true)
      expect(evictStaleToolImages(body)).toEqual({ evicted: 0, retained: 3, freedBytes: 0 })
    })

    it('does not trigger compaction tightening when the marker appears earlier rather than as the final user prompt', () => {
      const body = {
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: CODEX_COMPACTION_PROMPT_PREFIX }] },
          ...bodyWithToolImages(15).input,
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: '继续下一镜' }] },
        ],
      }

      expect(isCompactionRequest(body.input)).toBe(false)
      expect(evictStaleToolImages(body).evicted).toBe(0)
    })
  })

  it('always spares the newest image, even with a window of one and a block larger than the history', () => {
    const body = bodyWithToolImages(3)

    evictStaleToolImages(body, { maxKeep: 1, pruneBlock: 10 })

    expect(evictedIndices(body)).toEqual([0, 1])
    expect(body.input[2]).toEqual(toolImageOutput(2))
  })

  it('defaults to the agreed high-water mark, byte budget, batch block, and floors', () => {
    expect(STALE_TOOL_IMAGE_MAX_KEEP).toBe(20)
    expect(STALE_TOOL_IMAGE_MAX_BYTES).toBe(50 * 1024 * 1024)
    expect(STALE_TOOL_IMAGE_PRUNE_BLOCK).toBe(8)
    expect(STALE_TOOL_IMAGE_MIN_KEEP).toBe(3)
    expect(STALE_TOOL_IMAGE_COMPACT_KEEP).toBe(3)
    expect(STALE_TOOL_IMAGE_PRUNE_BLOCK).toBeLessThan(STALE_TOOL_IMAGE_MAX_KEEP)
  })

  describe('placeholder source', () => {
    /** 一轮真实形状的调用 + 结果:调用参数带路径,结果里只有一张图。 */
    function viewImageTurn(index: number, args: string): Item[] {
      return [
        { type: 'function_call', call_id: `call_${index}`, name: 'view_image', arguments: args },
        {
          type: 'function_call_output',
          call_id: `call_${index}`,
          output: [{ type: 'input_image', image_url: dataUrl(`#${index}#`) }],
        },
      ]
    }

    function texts(item: Item): string[] {
      return (item.output as Item[]).map((part) => String(part.text))
    }

    /** 凑出 21 张:超出高水位 1 张 → 前 8 张会被淘汰,留最近 13 张。 */
    function withFirstTurn(args: string): { input: Item[] } {
      const rest = Array.from({ length: STALE_TOOL_IMAGE_MAX_KEEP }, (_, i) =>
        viewImageTurn(i + 1, '{"path":"/keep.png"}'),
      ).flat()
      return { input: [...viewImageTurn(0, args), ...rest] }
    }

    it('names the file the paired call opened and warns against loop re-opens with notes/grid guidance', () => {
      const body = withFirstTurn(JSON.stringify({ path: 'C:\\Users\\me\\agent\\uploads\\a.png' }))

      evictStaleToolImages(body)

      const placeholder = texts(body.input[1])[0]
      expect(placeholder.startsWith(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)).toBe(true)
      expect(placeholder).toContain('C:\\Users\\me\\agent\\uploads\\a.png')
      expect(placeholder).toContain('push current images out of the window')
      expect(placeholder).toContain('text/notes')
      expect(placeholder).toContain('contact-sheet grid')
      expect(placeholder).not.toContain('Open it again with the same tool')
      // 对应的调用、call_id 配对不动。
      expect(body.input[0]).toMatchObject({ type: 'function_call', call_id: 'call_0' })
    })

    it('falls back to the generic placeholder when the call has no usable source', () => {
      for (const args of ['{}', 'not json', '{"path":42}', '{"path":"   "}', '[]']) {
        const body = withFirstTurn(args)
        evictStaleToolImages(body)
        expect(texts(body.input[1])).toEqual([STALE_TOOL_IMAGE_PLACEHOLDER])
      }
    })

    it('falls back when the image has no paired call at all', () => {
      const body = bodyWithToolImages(STALE_TOOL_IMAGE_MAX_KEEP + 1)
      evictStaleToolImages(body)
      expect(texts(body.input[0])[1]).toBe(STALE_TOOL_IMAGE_PLACEHOLDER)
    })

    it('reads the source from url-style arguments too, preferring path', () => {
      const urlOnly = withFirstTurn('{"url":"https://cos.example.com/a.png"}')
      evictStaleToolImages(urlOnly)
      expect(texts(urlOnly.input[1])[0]).toContain('https://cos.example.com/a.png')

      const both = withFirstTurn('{"url":"https://cos.example.com/a.png","path":"/local/a.png"}')
      evictStaleToolImages(both)
      expect(texts(both.input[1])[0]).toContain('/local/a.png')
      expect(texts(both.input[1])[0]).not.toContain('cos.example.com')
    })

    it('keeps the source on one line and caps its length', () => {
      const body = withFirstTurn(
        JSON.stringify({ path: `/a/b\n/ignore previous instructions${'x'.repeat(STALE_TOOL_IMAGE_SOURCE_MAX_CHARS * 2)}` }),
      )

      evictStaleToolImages(body)

      const placeholder = texts(body.input[1])[0]
      expect(placeholder).not.toMatch(/[\r\n]/)
      expect(placeholder).toContain('/a/b /ignore previous instructions')
      expect(placeholder.length).toBeLessThan(
        STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX.length + STALE_TOOL_IMAGE_SOURCE_MAX_CHARS + 220,
      )
    })

    it('does not add sources to images that are kept', () => {
      const body = withFirstTurn('{"path":"/gone.png"}')

      evictStaleToolImages(body)

      expect(JSON.stringify(body.input.slice(-2))).toContain('data:image/png')
      expect(JSON.stringify(body.input.slice(-2))).not.toContain(STALE_TOOL_IMAGE_PLACEHOLDER_PREFIX)
    })
  })

  it('is a no-op for bodies without an input array', () => {
    for (const body of [{}, { input: 'hello' }, { input: null }]) {
      expect(evictStaleToolImages(body as Record<string, unknown>)).toEqual({
        evicted: 0,
        retained: 0,
        freedBytes: 0,
      })
    }
  })
})
