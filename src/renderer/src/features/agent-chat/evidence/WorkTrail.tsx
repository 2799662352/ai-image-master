import { useState } from 'react'
import { Brain, ChevronRight, CircleAlert, CircleSlash, FileText, PanelRightOpen, Search, Terminal, Wrench } from 'lucide-react'
import type { ActivityItem, ShellItem, TimelineItem } from '../../../../../types/agent-timeline'
import { FileDiffBlock } from '../cards/FileDiffBlock'
import { useFileExplorerStore } from '../../file-explorer/store'
import { primaryReferenceFromTimelineItem } from '../references/referenceUtils'
import { workStatus } from './workStatus'
import { activityBucket, stepTitle, workTrailSummary } from './workTrailModel'

const row = 'flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] leading-snug'
const interactive = ' cursor-pointer hover:bg-zinc-800/60 hover:text-zinc-100 focus-visible:outline focus-visible:outline-sky-300'

function Chevron({ open }: { open: boolean }) {
  return <ChevronRight size={14} aria-hidden className={`shrink-0 text-zinc-400 ${open ? 'rotate-90' : ''}`} />
}

function LiveDot() {
  return <span className="size-1.5 shrink-0 rounded-full bg-sky-400 motion-safe:animate-pulse" aria-hidden />
}

export function WorkTrail({ items }: { items: TimelineItem[] }) {
  const { title, running, errors, cancelled } = workTrailSummary(items)
  // undefined follows the stream. Once clicked, the reader owns this disclosure.
  const [manual, setManual] = useState<boolean>()
  const single = items.length === 1 ? items[0] : undefined
  // A single label already shows live progress. Keep arguments and thoughts
  // behind a click even when this is the first event in the stream.
  const open = manual ?? (running > 0 && single?.type !== 'activity' && single?.type !== 'reasoning')

  return (
    <div className="my-2 min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-busy={running > 0}
        onClick={() => setManual(!open)}
        className={row + interactive + ' w-full text-zinc-300'}
      >
        <Chevron open={open} />
        {running > 0 && <LiveDot />}
        {single && errors > 0 && <CircleAlert size={14} className="shrink-0 text-red-300" aria-hidden />}
        {single && cancelled > 0 && <CircleSlash size={14} className="shrink-0 text-amber-200" aria-hidden />}
        <span className="min-w-0 truncate" title={title}>{title}</span>
        {!single && errors > 0 && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-red-300">
            <CircleAlert size={14} aria-hidden />{errors} 项异常
          </span>
        )}
        {!single && cancelled > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-amber-200">
            <CircleSlash size={14} aria-hidden />{cancelled} 项取消
          </span>
        )}
        {running > 1 && !errors && !cancelled && (
          <span className="ml-auto shrink-0 text-xs text-zinc-400">另有 {running - 1} 项进行中</span>
        )}
      </button>
      {open && (
        <div className="ml-2.5 border-l border-zinc-700/80 pl-2">
          {items.map((item) => (
            <WorkStep
              key={item.id}
              item={item}
              direct={Boolean(single)}
              inspected={Boolean(single && manual)}
              onInspect={() => setManual(true)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function WorkStep({ item, direct, inspected, onInspect }: {
  item: TimelineItem
  direct: boolean
  inspected: boolean
  onInspect: () => void
}) {
  const openAiChange = useFileExplorerStore((state) => state.openAiChange)
  // A detail the reader opened before a second item arrived stays expanded.
  const [manual, setManual] = useState<boolean | undefined>(inspected || undefined)
  if (item.type === 'fileEdit') {
    if (item.status) {
      return (
        <div className={row + (item.status === 'error' ? ' text-red-300' : ' text-amber-200')}>
          <span className="wrap-anywhere">{direct ? item.changes.map((c) => c.path).join('、') || '未应用改动' : stepTitle(item)}</span>
        </div>
      )
    }
    const live = item.endedAt == null
    return item.changes.map((change, index) => (
      <FileDiffBlock
        key={index}
        change={change}
        defaultExpanded={live && change.diff.length > 0}
        followTail={live}
        onInspect={onInspect}
        onOpen={() => void openAiChange(change)}
      />
    ))
  }
  if (item.type !== 'activity' && item.type !== 'shell' && item.type !== 'reasoning') return null
  const status = workStatus(item)
  const title = stepTitle(item)
  const bucket = item.type === 'activity' ? activityBucket(item) : item.type
  const icons = { shell: Terminal, reasoning: Brain, read: FileText, search: Search, other: Wrench }
  const Icon = status === 'error' ? CircleAlert : status === 'cancelled' ? CircleSlash : icons[bucket]
  const color = status === 'error' ? ' text-red-300' : status === 'cancelled' ? ' text-amber-200' : ' text-zinc-300'
  const open = direct || (manual ?? (item.type === 'shell' && status === 'running'))
  const canExpand = item.type !== 'activity' || Boolean(item.error || item.detail || status === 'error')
  const label = (
    <>
      <Icon size={14} aria-hidden className="shrink-0" />
      {status === 'running' && <LiveDot />}
      <span className="truncate" title={title}>{title}</span>
    </>
  )

  return (
    <div className="min-w-0">
      {!direct && (canExpand ? (
        <button type="button" aria-expanded={open} className={row + interactive + color + ' w-full'}
          onClick={() => {
            setManual(!open)
            if (!open) onInspect()
          }}>
          <Chevron open={open} />{label}
        </button>
      ) : <div className={row + color + ' pl-6'}>{label}</div>)}
      {open && (item.type === 'reasoning' ? (
        <p className="max-h-48 overflow-auto p-1 text-[13px] leading-relaxed whitespace-pre-wrap text-zinc-400">
          {item.content || '…'}
        </p>
      ) : <ToolDetails item={item} />)}
    </div>
  )
}

function ToolDetails({ item }: { item: ShellItem | ActivityItem }) {
  const openReference = useFileExplorerStore((state) => state.openReference)
  const [failed, setFailed] = useState(false)
  const reference = primaryReferenceFromTimelineItem(item)
  return (
    <div className="my-1 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70">
      <pre className="max-h-64 overflow-auto px-3 py-2 font-['JetBrains_Mono',monospace] text-[13px] leading-relaxed whitespace-pre-wrap wrap-anywhere text-zinc-300">
        {item.type === 'shell' ? (
          <>
            <span className="text-zinc-400">$ </span>{item.command || 'command'}
            {item.stdout && `\n${item.stdout}`}
            {item.stderr && <span className="text-red-300">{'\n'}{item.stderr}</span>}
            {!item.stdout && !item.stderr && item.endedAt != null && '\n（没有输出）'}
          </>
        ) : (
          <>
            {item.error && <span className="text-red-300">{item.error}{'\n'}</span>}
            {item.detail || (!item.error && (item.label ?? item.kind))}
          </>
        )}
      </pre>
      {reference && (
        <button type="button" className={row + interactive + ' ml-1 text-zinc-400'}
          onClick={() => {
            setFailed(false)
            void openReference(reference).catch(() => setFailed(true))
          }}>
          <PanelRightOpen size={14} aria-hidden />
          {item.type === 'shell' ? '在侧栏打开输出' : '在侧栏打开详情'}
        </button>
      )}
      {failed && <p role="alert" className="px-2 pb-1 text-xs text-amber-200">无法在侧栏打开，请重试。</p>}
    </div>
  )
}
