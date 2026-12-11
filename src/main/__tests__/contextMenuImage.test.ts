import { describe, it, expect, vi } from 'vitest'
import {
  copyContextMenuImage,
  resolveContextMenuImagePlan,
  saveContextMenuImage,
  stripCosThumbQuery,
} from '../contextMenuImage'
import type { CopyImageDeps, DecodedImage } from '../utils/imageUriSource'

function fakeImage(empty = false): DecodedImage {
  return {
    isEmpty: () => empty,
    toPNG: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  }
}

describe('stripCosThumbQuery', () => {
  it('strips ?imageMogr2/... from Tencent COS URLs', () => {
    expect(
      stripCosThumbQuery(
        'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/a.png?imageMogr2/thumbnail/512x512%3E/format/webp/quality/85/ignore-error/1',
      ),
    ).toBe('https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/a.png')
  })

  it('leaves presigned COS URLs and non-COS URLs untouched', () => {
    const signed =
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/a.png?q-sign-algorithm=sha1&q-signature=abc'
    expect(stripCosThumbQuery(signed)).toBe(signed)
    const r2 = 'https://assets.catimation.com/image-history/a.png?imageMogr2/thumbnail/512x512'
    expect(stripCosThumbQuery(r2)).toBe(r2)
  })
})

describe('resolveContextMenuImagePlan', () => {
  it('prefers local original fallback over remote original URL and ignores blob/thumb srcURL', () => {
    const plan = resolveContextMenuImagePlan(
      'https://assets.catimation.com/image-history/2026/12/10/hero.thumb512.webp',
      {
        originalSrc: 'https://assets.catimation.com/image-history/2026/12/10/hero.png',
        fallbacksRaw: JSON.stringify(['local-file:///D:/work/hero.png']),
        originalName: 'hero.png',
        domImgSrc: 'blob:file:///thumb-512',
      },
      'win32',
    )

    expect(plan.candidates[0]).toBe('local-file:///D:/work/hero.png')
    expect(plan.candidates[1]).toBe('https://assets.catimation.com/image-history/2026/12/10/hero.png')
    expect(plan.httpUrl).toBe('https://assets.catimation.com/image-history/2026/12/10/hero.png')
    expect(plan.suggestedName).toBe('hero.png')
    expect(plan.blobFallbackUrl).toBe('blob:file:///thumb-512')
  })

  it('recovers original http URL when <img> renders a blob: URL from media:thumb', () => {
    const plan = resolveContextMenuImagePlan(
      'blob:http://localhost:5173/1234',
      {
        originalSrc:
          'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/cat.png?imageMogr2/thumbnail/512x512%3E',
        originalName: 'cat.png',
      },
      'win32',
    )

    expect(plan.candidates).toEqual([
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/cat.png',
    ])
    expect(plan.httpUrl).toBe(
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/cat.png',
    )
    expect(plan.blobFallbackUrl).toBe('blob:http://localhost:5173/1234')
  })

  it('strips ?imageMogr2/... even when DOM has no data-original-src', () => {
    const plan = resolveContextMenuImagePlan(
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/x.png?imageMogr2/thumbnail/512x512%3E',
      null,
      'win32',
    )

    expect(plan.candidates).toEqual([
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/x.png',
    ])
    expect(plan.httpUrl).toBe(
      'https://image-master-1345773498.cos.ap-guangzhou.myqcloud.com/image-history/cn/2026/12/10/x.png',
    )
  })

  it('ignores malformed data-original-fallbacks JSON safely', () => {
    const plan = resolveContextMenuImagePlan(
      'blob:file:///abc',
      {
        originalSrc: 'local-file:///D:/work/only.png',
        fallbacksRaw: '{not-valid-json',
      },
      'win32',
    )

    expect(plan.candidates).toEqual(['local-file:///D:/work/only.png'])
    expect(plan.httpUrl).toBeNull()
  })
})

describe('copyContextMenuImage', () => {
  function makeDeps(overrides: Partial<CopyImageDeps & { fallbackCopyAt: () => void }> = {}) {
    return {
      platform: 'win32' as const,
      fetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      })),
      createFromPath: vi.fn(() => fakeImage(false)),
      createFromBuffer: vi.fn(() => fakeImage(false)),
      writeImage: vi.fn(async () => true),
      fallbackCopyAt: vi.fn(),
      ...overrides,
    }
  }

  it('copies original local image without calling copyImageAt fallback', async () => {
    const deps = makeDeps()
    const res = await copyContextMenuImage(
      ['local-file:///D:/work/hero.png', 'https://assets.catimation.com/hero.png'],
      deps,
    )

    expect(res).toEqual({ ok: true, usedFallback: false, source: 'local-file:///D:/work/hero.png' })
    expect(deps.createFromPath).toHaveBeenCalledWith('D:\\work\\hero.png')
    expect(deps.fetch).not.toHaveBeenCalled()
    expect(deps.writeImage).toHaveBeenCalledTimes(1)
    expect(deps.fallbackCopyAt).not.toHaveBeenCalled()
  })

  it('falls through to remote original URL when local copy is missing/empty', async () => {
    const deps = makeDeps({
      createFromPath: vi.fn(() => fakeImage(true)),
    })
    const res = await copyContextMenuImage(
      ['local-file:///D:/work/deleted.png', 'https://assets.catimation.com/hero.png'],
      deps,
    )

    expect(res).toEqual({
      ok: true,
      usedFallback: false,
      source: 'https://assets.catimation.com/hero.png',
    })
    expect(deps.createFromPath).toHaveBeenCalledWith('D:\\work\\deleted.png')
    expect(deps.fetch).toHaveBeenCalledWith('https://assets.catimation.com/hero.png')
    expect(deps.createFromBuffer).toHaveBeenCalledTimes(1)
    expect(deps.fallbackCopyAt).not.toHaveBeenCalled()
  })

  it('falls back to copyImageAt when all original candidates fail', async () => {
    const deps = makeDeps({
      createFromPath: vi.fn(() => fakeImage(true)),
      fetch: vi.fn(async () => ({
        ok: false,
        status: 404,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
      })),
    })
    const res = await copyContextMenuImage(
      ['local-file:///D:/work/gone.png', 'https://assets.catimation.com/404.png'],
      deps,
    )

    expect(res).toEqual({ ok: false, usedFallback: true })
    expect(deps.fallbackCopyAt).toHaveBeenCalledTimes(1)
  })
})

describe('saveContextMenuImage', () => {
  it('copies existing local original and preserves extension when suggestedName lacks one', async () => {
    const copyFile = vi.fn(async () => undefined)
    const pickSavePath = vi.fn(async (name: string) => `D:\\Downloads\\${name}`)
    const res = await saveContextMenuImage(
      ['local-file:///D:/work/hero.png', 'https://assets.catimation.com/hero.png'],
      'hero',
      {
        platform: 'win32',
        fetch: vi.fn(),
        fileExists: vi.fn(async () => true),
        pickSavePath,
        copyFile,
        writeFile: vi.fn(),
        basename: (p) => p.split(/[\\/]/).pop() ?? p,
      },
    )

    expect(pickSavePath).toHaveBeenCalledWith('hero.png')
    expect(copyFile).toHaveBeenCalledWith('D:\\work\\hero.png', 'D:\\Downloads\\hero.png')
    expect(res).toEqual({ success: true, path: 'D:\\Downloads\\hero.png' })
  })

  it('skips missing local file without popping Save Dialog twice and downloads remote original', async () => {
    const writeFile = vi.fn(async () => undefined)
    const pickSavePath = vi.fn(async (name: string) => `D:\\Downloads\\${name}`)
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/webp' : null) },
      arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer,
    }))

    const res = await saveContextMenuImage(
      ['local-file:///D:/work/deleted.png', 'https://assets.catimation.com/hero.webp'],
      'hero',
      {
        platform: 'win32',
        fetch,
        fileExists: vi.fn(async () => false),
        pickSavePath,
        copyFile: vi.fn(),
        writeFile,
        basename: (p) => p.split(/[\\/]/).pop() ?? p,
      },
    )

    expect(pickSavePath).toHaveBeenCalledTimes(1)
    expect(pickSavePath).toHaveBeenCalledWith('hero.webp')
    expect(fetch).toHaveBeenCalledWith('https://assets.catimation.com/hero.webp')
    expect(writeFile).toHaveBeenCalledWith('D:\\Downloads\\hero.webp', Buffer.from([9, 8, 7]))
    expect(res).toEqual({ success: true, path: 'D:\\Downloads\\hero.webp' })
  })

  it('ignores generic placeholder suggestedName (codex-image-1.png) and uses real local or remote filename', async () => {
    const pickSavePathLocal = vi.fn(async (name: string) => `D:\\Downloads\\${name}`)
    await saveContextMenuImage(
      ['local-file:///C:/uploads/6244594616df771421907fee53ab.png'],
      'codex-image-1.png',
      {
        platform: 'win32',
        fetch: vi.fn(),
        fileExists: vi.fn(async () => true),
        pickSavePath: pickSavePathLocal,
        copyFile: vi.fn(async () => undefined),
        writeFile: vi.fn(),
        basename: (p) => p.split(/[\\/]/).pop() ?? p,
      },
    )
    expect(pickSavePathLocal).toHaveBeenCalledWith('6244594616df771421907fee53ab.png')

    const pickSavePathRemote = vi.fn(async (name: string) => `D:\\Downloads\\${name}`)
    await saveContextMenuImage(
      ['https://assets.catimation.com/image-history/1796945566413-d60b3940.webp'],
      'codex-image-1.png',
      {
        platform: 'win32',
        fetch: vi.fn(async () => ({
          ok: true,
          status: 200,
          headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/webp' : null) },
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        })),
        fileExists: vi.fn(async () => false),
        pickSavePath: pickSavePathRemote,
        copyFile: vi.fn(),
        writeFile: vi.fn(async () => undefined),
        basename: (p) => p.split(/[\\/]/).pop() ?? p,
      },
    )
    expect(pickSavePathRemote).toHaveBeenCalledWith('1796945566413-d60b3940.webp')
  })
})
