import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

// The packaged copy is read-only. Keep Codex's runtime copy on disk, but
// hide it from both pickers only if it is managed and still matches the bundle.
// A custom or locally edited copy remains visible and editable.
export async function filterBundledMirrors<T extends { path: string }>(user: T[], system: T[]): Promise<T[]> {
  if (!system.length) return user
  const bundled = new Map(system.map(item => [path.basename(path.dirname(item.path)), item.path]))
  const visible = await Promise.all(user.map(async item => {
    const dir = path.dirname(item.path)
    const source = bundled.get(path.basename(dir))
    if (!source) return true
    try {
      const marker = await fs.readFile(path.join(dir, '.catimation-managed'), 'utf8')
      const hash = marker.split(/\r?\n/, 1)[0].trim()
      const [copy, original] = await Promise.all([fs.readFile(item.path, 'utf8'), fs.readFile(source, 'utf8')])
      return createHash('sha256').update(copy).digest('hex') !== hash ||
        copy.replace(/\r\n/g, '\n') !== original.replace(/\r\n/g, '\n')
    } catch {
      return true
    }
  }))
  return user.filter((_, index) => visible[index])
}
