import { makeFileReference } from './references/referenceUtils'
import { useAgentChatStore } from './store'

export const MAX_ATTACHMENTS = 20
// Path-based attachments are streamed off disk by the main process (never copied
// into renderer memory or an IPC structuredClone — see the onFileChange/onDrop
// notes about webUtils.getPathForFile), so they can be large: cap at the same
// 2GB the qwen understand path supports. Buffer-based attachments (synthetic /
// clipboard File via arrayBuffer()) DO cross IPC in memory, so they keep a
// conservative cap.
export const MAX_PATH_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024 // 2GB (streamed from disk)
export const MAX_BUFFER_ATTACHMENT_BYTES = 100 * 1024 * 1024 // 100MB (in-memory + IPC structuredClone)
export const MAX_TOTAL_ATTACHMENT_BYTES = 4 * 1024 * 1024 * 1024 // 4GB across all attachments

export type FileExplorerApi = {
  fs?: {
    stat: (p: string) => Promise<
      | { ok: true; size: number; mime: string; mtime: number }
      | { ok: false; reason?: string }
    >
  }
}

// Both @ mentions and workspace tabs stage exactly the same disk-backed attachment.
export async function attachFileByPath(path: string, name: string): Promise<string | null> {
  const fs = (window as Window & { electronAPI?: FileExplorerApi }).electronAPI?.fs
  if (!fs) return '文件系统 API 不可用'
  const { threadId, collabModeNavigationSequence, editingMessageId } = useAgentChatStore.getState()
  const stat = await fs.stat(path).catch(() => null)
  if (!stat?.ok) return '无法读取'
  const chat = useAgentChatStore.getState()
  if (threadId !== chat.threadId || collabModeNavigationSequence !== chat.collabModeNavigationSequence
    || editingMessageId !== chat.editingMessageId) return '对话已切换'
  if (chat.attachments.some(item => item.path === path)) return null
  if (chat.attachments.length >= MAX_ATTACHMENTS) return '附件数量已达上限'
  if (stat.size > MAX_PATH_ATTACHMENT_BYTES) return '超过单文件 2GB'
  const total = chat.attachments.reduce((n, item) => n + item.size, 0)
  if (total + stat.size > MAX_TOTAL_ATTACHMENT_BYTES) return '超过总量 4GB'
  chat.addAttachment({ name, path, size: stat.size, mime: stat.mime || 'application/octet-stream' })
  chat.addPendingReference(makeFileReference({ path, name, mime: stat.mime || undefined }))
  return null
}
