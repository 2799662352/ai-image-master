/**
 * 纯音频结果的永久副本:下载(或落下 base64)→ 归档 → 转存 COS。
 *
 * 和视频同一条不变量:字节一旦到手,后面的归档 / 上传失败都不许把它删掉。
 * Seed Audio 的「音频生成」没有任务号可重查,地址约一天过期,所以必须在
 * 当次响应里把文件留下。
 */

import type { PersistVideoResult } from './persistVideo'

export interface PersistAudioTask {
  /** https 地址,或 `data:audio/...;base64,...`。 */
  audioUrl?: string
  /** 上游只回了裸 base64、没有 url 时用。 */
  audioBase64?: string
  model: string
  threadId?: string
}

export interface PersistAudioDeps {
  download: (url: string, destPath: string) => Promise<string>
  writeFile: (path: string, data: Uint8Array) => Promise<unknown>
  ingest: (
    threadId: string,
    files: { name: string; mime: string; size: number; path: string }[],
  ) => Promise<{ localPath: string }[]>
  relayFileToCos: (
    filePath: string,
    mime: string,
    opts: { fileSize: number },
  ) => Promise<string>
  stat: (p: string) => Promise<{ size: number }>
  mkdir: (p: string) => Promise<unknown>
  unlink: (p: string) => Promise<unknown>
  downloadsDir: string
  fallbackThreadId: string
  uuid: () => string
  join: (...parts: string[]) => string
}

function audioExt(mime: string): string {
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('ogg')) return 'ogg'
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'm4a'
  return 'mp3'
}

function parseAudioDataUrl(input: string): { bytes: Uint8Array; mime: string } | null {
  const m = /^data:([^;,]+);base64,(.+)$/i.exec(input)
  if (!m) return null
  const bytes = Buffer.from(m[2], 'base64')
  if (bytes.byteLength === 0) return null
  return { bytes, mime: m[1] || 'audio/mpeg' }
}

async function materialize(
  task: PersistAudioTask,
  deps: PersistAudioDeps,
  destPath: string,
): Promise<{ filePath: string; mime: string }> {
  const url = task.audioUrl?.trim()
  if (url?.startsWith('data:')) {
    const parsed = parseAudioDataUrl(url)
    if (!parsed) throw new Error('音频 data URL 无法解析')
    await deps.writeFile(destPath, parsed.bytes)
    return { filePath: destPath, mime: parsed.mime }
  }
  if (url && /^https?:\/\//i.test(url)) {
    const filePath = await deps.download(url, destPath)
    return { filePath, mime: 'audio/mpeg' }
  }
  const raw = task.audioBase64?.trim()
  if (raw) {
    const bytes = Buffer.from(raw, 'base64')
    if (bytes.byteLength === 0) throw new Error('音频内容为空')
    await deps.writeFile(destPath, bytes)
    return { filePath: destPath, mime: 'audio/mpeg' }
  }
  throw new Error('没有可保存的音频地址')
}

export async function persistAudioBytes(
  task: PersistAudioTask,
  deps: PersistAudioDeps,
): Promise<PersistVideoResult> {
  await deps.mkdir(deps.downloadsDir)
  const id = deps.uuid()
  const probeMime = task.audioUrl?.startsWith('data:')
    ? (parseAudioDataUrl(task.audioUrl)?.mime ?? 'audio/mpeg')
    : 'audio/mpeg'
  const ext = audioExt(probeMime)
  const safeModel = task.model.replace(/[^A-Za-z0-9_-]/g, '_') || 'audio'
  const name = `seed-audio-${safeModel}-${id.slice(0, 8)}.${ext}`
  const destPath = deps.join(deps.downloadsDir, `${id}-${name}`)

  const { filePath, mime } = await materialize(task, deps, destPath)
  const { size } = await deps.stat(filePath)
  if (size === 0) throw new Error('音频文件是空的')

  let localPath = filePath
  let archived = false
  try {
    const [saved] = await deps.ingest(task.threadId ?? deps.fallbackThreadId, [
      { name, mime, size, path: filePath },
    ])
    if (saved) {
      localPath = saved.localPath
      archived = true
    } else {
      console.warn('[seed-audio] attachment ingest produced no file; keeping raw download')
    }
  } catch (e) {
    console.warn('[seed-audio] attachment ingest failed; keeping raw download:', e)
  }

  let remoteUrl: string | undefined
  try {
    remoteUrl = await deps.relayFileToCos(localPath, mime, { fileSize: size })
  } catch (e) {
    console.warn('[seed-audio] audio COS upload failed, falling back to local path:', e)
  }

  if (archived && localPath !== filePath) await deps.unlink(filePath).catch(() => undefined)
  return { localPath, remoteUrl, archived }
}
