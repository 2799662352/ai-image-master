import { execFile } from 'node:child_process'
import path from 'node:path'
import { app, ipcMain, net } from 'electron'
import { getFfmpegBinaryName, resolveBundledFfmpegDir } from '../agent/paths'
import { isR2AssetsUrl } from '../services/r2/assetsUploadClient'
import { uploadBufferToBucket } from '../services/tencent/cosClient'
import {
  ensureVideoPoster,
  type EnsureVideoPosterResult,
  type SnapshotResponse,
} from '../services/tencent/videoPoster'

/**
 * `media:ensure-video-poster` — generate-once + persist a video bubble's still
 * frame as a static object (R2 or legacy COS), so the chat renderer can show a
 * few-KB JPEG poster without re-running snapshot extraction on every render.
 *
 * - For R2 URLs (`https://assets.catimation.com/...`): uses bundled ffmpeg to
 *   extract a 512px JPEG frame at t=1s (falls back to t=0s) via HTTP Range
 *   requests (zero cloud processing cost), then uploads `<key>.poster.jpg`.
 * - For legacy Tencent COS URLs: uses Electron's `net.fetch` against
 *   `?ci-process=snapshot` and persists the sibling poster.
 */

function resolveFfmpegBin(): string {
  const resourcesPath = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const bundledDir = resolveBundledFfmpegDir(resourcesPath)
  if (bundledDir) return path.join(bundledDir, getFfmpegBinaryName())
  return getFfmpegBinaryName()
}

function runFfmpegSnapshot(videoUrl: string, timeSec: number): Promise<Buffer> {
  const bin = resolveFfmpegBin()
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [
        '-loglevel',
        'error',
        '-ss',
        String(timeSec),
        '-i',
        videoUrl,
        '-frames:v',
        '1',
        '-vf',
        'scale=512:-2',
        '-q:v',
        '4',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 25_000, windowsHide: true },
      (err, stdout) => {
        if (err) return reject(err)
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
        if (buf.length === 0) return reject(new Error('ffmpeg produced empty poster frame'))
        resolve(buf)
      },
    )
  })
}

async function fetchR2SnapshotWithFfmpeg(videoUrl: string): Promise<SnapshotResponse> {
  const cleanUrl = videoUrl.split('#')[0].split('?')[0]
  try {
    const body = await runFfmpegSnapshot(cleanUrl, 1).catch(() => runFfmpegSnapshot(cleanUrl, 0))
    return { ok: true, status: 200, body, contentType: 'image/jpeg' }
  } catch (err) {
    return {
      ok: false,
      status: 500,
      body: Buffer.alloc(0),
      contentType: `text/plain; reason=${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

async function headExists(url: string): Promise<boolean> {
  try {
    const res = await net.fetch(url, { method: 'HEAD' })
    return res.ok
  } catch {
    return false
  }
}

async function fetchSnapshot(url: string): Promise<SnapshotResponse> {
  if (isR2AssetsUrl(url)) {
    return fetchR2SnapshotWithFfmpeg(url)
  }
  const res = await net.fetch(url, { method: 'GET' })
  const ab = await res.arrayBuffer()
  return {
    ok: res.ok,
    status: res.status,
    body: Buffer.from(ab),
    contentType: res.headers.get('content-type') ?? undefined,
  }
}

export function registerVideoPosterIpc(): void {
  ipcMain.handle(
    'media:ensure-video-poster',
    async (_event, videoUrl: string): Promise<EnsureVideoPosterResult> => {
      if (typeof videoUrl !== 'string' || videoUrl.length === 0) {
        return { ok: false, reason: 'empty url' }
      }
      return ensureVideoPoster(videoUrl, {
        headExists,
        fetchSnapshot,
        upload: uploadBufferToBucket,
      })
    },
  )
}
