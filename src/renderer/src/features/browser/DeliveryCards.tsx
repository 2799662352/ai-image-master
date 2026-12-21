import { useEffect, useState } from 'react'
import { SNAPSHOT_EVENT, snapshotFor, snapshotKey } from './snapshots'
import { useAgentChatStore } from '../agent-chat/store'
import { ArrowUpRight, FileText, Globe } from 'lucide-react'
import { matchesTarget, useReceipts } from './receipts'
import { isHtml, type Delivery, type PreviewTarget } from '../../../../shared/agentBrowser'
import type { Message } from '../../../../types/agent-timeline'
import { useFileExplorerStore } from '../file-explorer/store'
import { nameOf, openBrowser, pageOwner, revealFile } from './pages'

function usePage(target: PreviewTarget) {
  const owner = useAgentChatStore(s => s.threadId ?? 'new-chat')
  const tabs = useFileExplorerStore(s => s.tabs)
  const pages = useReceipts(s => s.pages)
  const match = tabs.filter(t => t.browser?.owner === owner && matchesTarget(t.browser.target, target, pages[t.id]))
  const live = match.map(t => pages[t.id]).filter(Boolean)
  return live.find(p => p.state === 'displayed') ?? live.at(-1)
}

function displayLabel(page: ReturnType<typeof usePage>) {
  if (!page) return '未展示'
  switch (page.state) {
    case 'requested': return '等待打开'
    case 'loading': return '加载中'
    case 'displayed': return '已展示'
    case 'hidden': return '未展示'
    case 'failed': return page.error || '加载失败'
    case 'expired': return '已过期'
  }
}

function WebResult({ url }: { url: string }) {
  const target = { kind: 'web' as const, url }
  const page = usePage(target)
  return <button type="button" title={url} onClick={() => openBrowser(target)}
    className="grid min-w-0 gap-1 rounded-lg border border-zinc-700 p-3 text-left text-cyan-200 hover:bg-zinc-800">
    <span className="flex min-w-0 items-center gap-2">
      <Globe size={16} /><span className="min-w-0 flex-1 truncate">{url}</span><ArrowUpRight size={14} />
    </span>
    <span className="text-xs text-zinc-400" role="status">{displayLabel(page)}
      {page?.state === 'failed' ? ' · 点击重试' : page?.state === 'hidden' ? ' · 返回标签' : ''}
    </span>
  </button>
}

function ResultFile({ file }: { file: Delivery }) {
  const [warning, setWarning] = useState('')
  const [changed, setChanged] = useState(false)
  const html = isHtml(file.path)
  const page = usePage({ kind: 'html', path: file.path, mtime: file.mtime })
  const thread = useAgentChatStore(s => s.threadId)
  const [preview, setPreview] = useState<string>()
  useEffect(() => {
    setPreview(undefined)
    if (!thread || !html) return
    const key = snapshotKey(thread, file)
    let active = true
    const read = () => void snapshotFor(key).then(data => { if (active) setPreview(data) })
    const update = (e: Event) => { if ((e as CustomEvent).detail === key) read() }
    window.addEventListener(SNAPSHOT_EVENT, update)
    read()
    return () => { active = false; window.removeEventListener(SNAPSHOT_EVENT, update) }
  }, [thread, file, html])
  async function open() {
    const owner = pageOwner()
    try {
      const current = await (window as any).electronAPI.fs.stat(file.path)
      if (pageOwner() !== owner) return
      if (!current.ok) throw new Error()
      if (!changed && (current.mtime !== file.mtime || current.size !== file.size)) {
        setWarning('文件已修改，继续将打开当前版本。')
        setChanged(true)
        return
      }
      if (html) openBrowser({ kind: 'html', path: file.path, mtime: current.mtime })
      else await revealFile(file.path)
    } catch { setWarning('文件不可用，请检查工作区或文件位置。') }
  }
  return <div className="rounded-lg border border-zinc-700 bg-zinc-900/50 p-3">
    {preview && <details className="mb-2 text-xs text-zinc-400">
      <summary className="cursor-pointer">交付快照 · {new Date(file.mtime).toLocaleString()}</summary>
      <img className="mt-2 w-full rounded" src={preview} alt="该版本的预览快照" />
    </details>}
    <div className="flex items-center gap-2 text-zinc-100">
      {html ? <Globe size={16} /> : <FileText size={16} />}
      <span className="min-w-0 truncate" title={file.path}>{nameOf(file.path)}</span>
    </div>
    {file.description && <p className="mt-1 wrap-anywhere text-xs text-zinc-400">{file.description}</p>}
    {html && <p role="status" className="mt-1 text-xs text-zinc-400">{displayLabel(page)}</p>}
    {warning && <p role="status" className="mt-2 text-xs text-amber-200">{warning}</p>}
    <div className="mt-2 flex items-center gap-4 text-xs">
      <button type="button" className="flex min-h-8 items-center gap-1 text-cyan-200 hover:underline" onClick={() => void open()}>
        {changed ? '打开当前文件' : page?.state === 'failed' ? '重试预览' : page ? '返回预览' : '打开预览'}<ArrowUpRight size={14} />
      </button>
      {html && <button type="button" className="min-h-8 text-zinc-300 hover:underline"
        onClick={() => void useFileExplorerStore.getState().revealPath(file.path).catch(() => setWarning('无法读取源码'))}>查看源码</button>}
      <span className="ml-auto text-zinc-400">{Math.max(1, Math.round(file.size / 1024))} KB</span>
    </div>
  </div>
}

export function DeliveryCards({ message }: { message: Message }) {
  const files = new Map<string, Delivery>()
  const urls = new Set<string>()
  for (const item of message.items) {
    if (item.type !== 'activity' || item.status !== 'success' || !item.presentation) continue
    for (const file of item.presentation.files) files.set(file.path, file)
    if (item.presentation.url) urls.add(item.presentation.url)
  }
  if (!files.size && !urls.size) return null
  return <section className="my-3 grid gap-2" aria-label="本次交付">
    {[...files.values()].map(f => <ResultFile key={f.path + f.mtime} file={f} />)}
    {[...urls].map(url => <WebResult key={url} url={url} />)}
  </section>
}
