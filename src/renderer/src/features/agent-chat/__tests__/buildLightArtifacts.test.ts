import { describe, expect, it } from 'vitest'
import { buildLightArtifacts, deriveArtifactFileName } from '../buildLightArtifacts'

describe('buildLightArtifacts', () => {
  it('maps local saved paths to lightweight image refs using real filenames (no base64)', () => {
    const refs = buildLightArtifacts(
      ['D:\\imgs\\6244594616df771421907fee53ab.png', 'D:\\imgs\\b.png'],
      'image',
      'codex-img-1',
    )
    expect(refs).toHaveLength(2)
    expect(refs[0]).toMatchObject({
      kind: 'image',
      mime: 'image/png',
      name: '6244594616df771421907fee53ab.png',
      uri: 'D:\\imgs\\6244594616df771421907fee53ab.png',
    })
    expect(refs[0].uri.startsWith('data:')).toBe(false)
    expect(refs[0].id).toBe('codex-img-1-0')
    expect(refs[1]).toMatchObject({ name: 'b.png', uri: 'D:\\imgs\\b.png' })
    expect(refs[1].id).toBe('codex-img-1-1')
  })

  it('passes COS/http URLs through as the uri and preserves URL filename', () => {
    const url = 'https://b.cos.ap-guangzhou.myqcloud.com/image-history/1796945566413-d60b3940.png'
    const refs = buildLightArtifacts([url], 'image')
    expect(refs[0].uri).toBe(url)
    expect(refs[0].name).toBe('1796945566413-d60b3940.png')
  })

  it('builds video refs when kind is video', () => {
    const refs = buildLightArtifacts(['D:\\v\\clip-01.mp4'], 'video')
    expect(refs[0]).toMatchObject({ kind: 'video', mime: 'video/mp4', name: 'clip-01.mp4' })
  })

  it('skips empty/blank entries', () => {
    const refs = buildLightArtifacts(['', '   ', 'D:\\imgs\\a.png'], 'image')
    expect(refs).toHaveLength(1)
    expect(refs[0].uri).toBe('D:\\imgs\\a.png')
  })

  it('returns [] for no sources', () => {
    expect(buildLightArtifacts([], 'image')).toEqual([])
  })

  it('preserves image/svg+xml mime and real/timestamped .svg filenames for SVG artifacts', () => {
    const refs = buildLightArtifacts(['D:\\imgs\\poster.svg', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='], 'image')
    expect(refs[0]).toMatchObject({ kind: 'image', mime: 'image/svg+xml', name: 'poster.svg' })
    expect(refs[1]).toMatchObject({ kind: 'image', mime: 'image/svg+xml' })
    expect(refs[1].name).toMatch(/^codex-image-\d{8}-\d{6}-\d{3}-2\.svg$/)
  })

  it('derives timestamped prompt-prefixed name for inline data: URIs and host-only URLs instead of codex-image-1', () => {
    const now = new Date(2026, 11, 11, 22, 15, 30, 456).getTime()
    expect(
      deriveArtifactFileName('data:image/png;base64,AAAA', 'image', 0, {
        prompt: '赛博朋克 夜景 霓虹',
        now,
      }),
    ).toBe('赛博朋克_夜景_霓虹-20261211-221530-456.png')
    expect(deriveArtifactFileName('https://example.com', 'image', 0, { now })).toBe(
      'codex-image-20261211-221530-456.png',
    )
    expect(deriveArtifactFileName('https://cdn.example.com/image_1796945566413.png', 'image', 0, { now })).toBe(
      'image_1796945566413.png',
    )
  })
})
