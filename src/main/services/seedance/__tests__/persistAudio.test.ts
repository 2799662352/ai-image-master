import { beforeEach, describe, expect, it, vi } from 'vitest'
import { persistAudioBytes, type PersistAudioDeps } from '../persistAudio'

function makeDeps(over: Partial<PersistAudioDeps> = {}): PersistAudioDeps {
  return {
    download: vi.fn(async (_u: string, dest: string) => dest),
    writeFile: vi.fn(async () => undefined),
    ingest: vi.fn(async () => [{ localPath: 'D:/attachments/a.mp3' }]),
    relayFileToCos: vi.fn(async () => 'https://cos/a.mp3'),
    stat: vi.fn(async () => ({ size: 2048 })),
    mkdir: vi.fn(async () => undefined),
    unlink: vi.fn(async () => undefined),
    downloadsDir: 'D:/downloads',
    fallbackThreadId: 'fallback',
    uuid: () => 'abcdef1234567890',
    join: (...p: string[]) => p.join('/'),
    ...over,
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('persistAudioBytes', () => {
  it('https 地址下载后归档并上传，删掉临时副本', async () => {
    const deps = makeDeps()
    const r = await persistAudioBytes(
      { audioUrl: 'https://upstream/a.mp3', model: 'seed-audio-1.5' },
      deps,
    )

    expect(r).toEqual({
      localPath: 'D:/attachments/a.mp3',
      remoteUrl: 'https://cos/a.mp3',
      archived: true,
    })
    expect(deps.download).toHaveBeenCalledWith(
      'https://upstream/a.mp3',
      'D:/downloads/abcdef1234567890-seed-audio-seed-audio-1_5-abcdef12.mp3',
    )
    expect(deps.writeFile).not.toHaveBeenCalled()
    expect(deps.relayFileToCos).toHaveBeenCalledWith(
      'D:/attachments/a.mp3',
      'audio/mpeg',
      { fileSize: 2048 },
    )
    expect(deps.unlink).toHaveBeenCalled()
  })

  it('裸 base64 先落盘再上传，不走下载', async () => {
    const deps = makeDeps()
    const b64 = Buffer.from('hello-audio').toString('base64')
    await persistAudioBytes({ audioBase64: b64, model: 'seed-audio-1.5' }, deps)

    expect(deps.download).not.toHaveBeenCalled()
    expect(deps.writeFile).toHaveBeenCalledTimes(1)
    const written = (deps.writeFile as ReturnType<typeof vi.fn>).mock.calls[0][1] as Uint8Array
    expect(Buffer.from(written).toString()).toBe('hello-audio')
  })

  it('上传失败仍留下本地文件', async () => {
    const deps = makeDeps({
      relayFileToCos: vi.fn(async () => { throw new Error('cos 503') }),
    })
    const r = await persistAudioBytes(
      { audioUrl: 'https://upstream/a.mp3', model: 'seed-audio-1.5' },
      deps,
    )
    expect(r.localPath).toBe('D:/attachments/a.mp3')
    expect(r.remoteUrl).toBeUndefined()
    expect(r.archived).toBe(true)
  })

  it('归档失败时保留原始下载', async () => {
    const deps = makeDeps({
      ingest: vi.fn(async () => { throw new Error('sidecar db locked') }),
    })
    const r = await persistAudioBytes(
      { audioUrl: 'https://upstream/a.mp3', model: 'seed-audio-1.5' },
      deps,
    )
    expect(r.archived).toBe(false)
    expect(r.localPath).toContain('seed-audio-')
    expect(deps.unlink).not.toHaveBeenCalled()
    expect(r.remoteUrl).toBe('https://cos/a.mp3')
  })

  it('没有地址也没有内容时拒绝', async () => {
    await expect(persistAudioBytes({ model: 'seed-audio-1.5' }, makeDeps())).rejects.toThrow(/没有可保存/)
  })
})
