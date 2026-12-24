import { useQuotaStore } from '../../stores/useQuotaStore'
import type { HyBridge, ModelJob, Scope } from '../../../../shared/hy3d'
export function scope(): Scope {
  const { selectedPool, billingSource } = useQuotaStore.getState()
  return { wallet: billingSource, ...(selectedPool || {}) }
}
export function request<T = unknown>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const api = (window as unknown as { electronAPI: { hy3d: HyBridge } }).electronAPI
  return api.hy3d.request({ ...params, action, scope: scope() }) as Promise<T>
}
export function buffer(bytes: Uint8Array) {
  return new Uint8Array(bytes).buffer
}
export const readModel = async (id: string, thread?: string) =>
  buffer(await request<Uint8Array>('bytes', { id, thread }))
export const history3d = (thread?: string) => request<ModelJob[]>('list', { thread })
export const err = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
export function downloadBlob(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
