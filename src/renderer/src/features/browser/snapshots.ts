import { createStore, get, set, keys, delMany } from 'idb-keyval'
import type { Delivery } from '../../../../shared/agentBrowser'

// Small, local visual history only. Never snapshot a website or the user's desktop.
let storage: ReturnType<typeof createStore> | undefined
function database() {
  return storage ??= createStore('catimation-delivery-snapshots', 'images')
}
export function snapshotKey(owner: string, file: Pick<Delivery, 'path' | 'mtime'>) {
  return JSON.stringify([owner, file.path, file.mtime])
}

export const SNAPSHOT_EVENT = 'catimation:preview-captured'
export async function snapshotFor(key: string): Promise<string | undefined> {
  try {
    const image = await get<string>(key, database())
    return image?.startsWith('data:image/jpeg;base64,') ? image : undefined
  } catch { return undefined }
}
export async function rememberSnapshot(key: string, image: string) {
  try {
    if (!image.startsWith('data:image/jpeg;base64,') || image.length > 256 * 1024) return
    const db = database()
    if (await get(key, db)) return
    await set(key, image, db)
    const list = await keys<string>(db)
    if (list.length > 80) {
      list.sort((a, b) => JSON.parse(a)[2] - JSON.parse(b)[2])
      await delMany(list.slice(0, -80), db)
    }
    window.dispatchEvent(new CustomEvent(SNAPSHOT_EVENT, { detail: key }))
  } catch { /* Quota and private mode must not prevent delivery. */ }
}
export async function purgeSnapshots(owner: string) {
  try {
    const db = database()
    await delMany((await keys<string>(db)).filter(k => JSON.parse(k)[0] === owner), db)
  } catch { /* already gone / not available */ }
}
