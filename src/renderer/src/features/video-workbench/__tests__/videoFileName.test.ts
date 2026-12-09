import { describe, expect, it } from 'vitest'
import {
  buildWorkbenchVideoFileName,
  inferVideoExt,
  sanitizeFileNameSegment,
} from '../videoFileName'

describe('videoFileName', () => {
  it('builds full hierarchy name with zero-padded card index', () => {
    expect(
      buildWorkbenchVideoFileName({
        projectName: '未命名剧集 25',
        boardName: '分段 1',
        cardNumber: 1,
      }),
    ).toBe('未命名剧集 25_分段 1_#01.mp4')

    expect(
      buildWorkbenchVideoFileName({
        projectName: '雨夜走廊',
        boardName: '第二场',
        cardNumber: 12,
        ext: 'mov',
      }),
    ).toBe('雨夜走廊_第二场_#12.mov')
  })

  it('appends version only when multiple versions exist, and marks draft runs', () => {
    expect(
      buildWorkbenchVideoFileName({
        projectName: '雨夜走廊',
        boardName: '分段 1',
        cardNumber: 3,
        versionSeq: 1,
        versionCount: 1,
      }),
    ).toBe('雨夜走廊_分段 1_#03.mp4')

    expect(
      buildWorkbenchVideoFileName({
        projectName: '雨夜走廊',
        boardName: '分段 1',
        cardNumber: 3,
        versionSeq: 2,
        versionCount: 3,
      }),
    ).toBe('雨夜走廊_分段 1_#03_v2.mp4')

    expect(
      buildWorkbenchVideoFileName({
        projectName: '雨夜走廊',
        boardName: '分段 1',
        cardNumber: 3,
        versionSeq: 1,
        versionCount: 2,
        isDraft: true,
      }),
    ).toBe('雨夜走廊_分段 1_#03_v1_样片.mp4')

    expect(
      buildWorkbenchVideoFileName({
        projectName: '雨夜走廊',
        boardName: '分段 1',
        cardNumber: 1,
        isDraft: true,
      }),
    ).toBe('雨夜走廊_分段 1_#01_样片.mp4')
  })

  it('sanitizes illegal Windows/POSIX filename chars and trailing dots', () => {
    expect(sanitizeFileNameSegment('剧:A/B*C?"<D>|..  ', 40)).toBe('剧 A B C D')
    expect(
      buildWorkbenchVideoFileName({
        projectName: '第1集:雨夜/突围...',
        boardName: '分段*1?',
        cardNumber: 2,
      }),
    ).toBe('第1集 雨夜 突围_分段 1_#02.mp4')
  })

  it('gracefully handles missing project or board names', () => {
    expect(buildWorkbenchVideoFileName({ cardNumber: 4 })).toBe('#04.mp4')
    expect(buildWorkbenchVideoFileName({ boardName: '分段 2', cardNumber: 5 })).toBe('分段 2_#05.mp4')
  })

  it('infers video extension from localPath first, then outputFormat', () => {
    expect(inferVideoExt('D:\\videos\\clip.MOV', 'mp4')).toBe('mov')
    expect(inferVideoExt('D:\\videos\\clip.webm', undefined)).toBe('webm')
    expect(inferVideoExt(undefined, 'mov')).toBe('mov')
    expect(inferVideoExt(undefined, undefined)).toBe('mp4')
  })
})
