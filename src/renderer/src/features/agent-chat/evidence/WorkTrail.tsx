import { useEffect, useRef, useState } from 'react'
import type { TimelineItem } from '../../../../../types/agent-timeline'
import { FileDiffBlock } from '../cards/FileDiffBlock'
import { useFileExplorerStore } from '../../file-explorer/store'
import { activityTitle, reasoningTitle, workTrailHeadline } from './workTrailModel'

/**
 * One collapsible run of the agent's work, in the shape Grok Build uses:
 * a single summary line, and a vertical list of steps after the click.
 * Commands and thoughts open a second level; file edits reuse the diff block.
 */
function isItemRunning(item: TimelineItem): boolean {
  if (item.type === 'activity') return !item.endedAt || item.status === 'running'
  return item.endedAt == null
}

/** Follow start and finish. A manual toggle in between is left alone. */
function useOpenWithRunning(running: boolean): [boolean, (value: boolean | ((value: boolean) => boolean)) => void] {
  const [open, setOpen] = useState(running)
  const wasRunning = useRef(running)
  useEffect(() => {
    if (running === wasRunning.current) return
    setOpen(running)
    wasRunning.current = running
  }, [running])
  return [open, setOpen]
}

export function WorkTrail({ items }: { items: TimelineItem[] }) {
  const running = items.some(isItemRunning)
  const [open, setOpen] = useOpenWithRunning(running)
  const headline = workTrailHeadline(items)

  return (
    <div className="my-2">
      <button
        type="button"
        aria-expanded={open}
        aria-busy={running}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[13px] text-zinc-300 transition hover:bg-zinc-800/60 hover:text-zinc-100"
      >
        {running ? (
          <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-400" aria-hidden="true" />
        ) : null}
        <span className="min-w-0 truncate">{headline}</span>
        <span className="shrink-0 text-[10px] text-zinc-500" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
      </button>
      {open ? (
        <div className="mt-1 ml-1 border-l border-zinc-700/80 pl-3">
          {items.map((item) => (
            <WorkStep key={item.id} item={item} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function WorkStep({ item }: { item: TimelineItem }) {
  if (item.type === 'fileEdit') return <FileEditSteps item={item} />
  if (item.type === 'shell') return <ShellStep item={item} />
  if (item.type === 'reasoning') return <ReasoningStep item={item} />
  if (item.type === 'activity') return <ActivityStep item={item} />
  return null
}

function FileEditSteps({ item }: { item: Extract<TimelineItem, { type: 'fileEdit' }> }) {
  const openAiChange = useFileExplorerStore((state) => state.openAiChange)
  const running = item.endedAt == null
  return (
    <>
      {item.changes.map((change, index) => (
        <FileDiffBlock
          key={`${item.id}:${index}`}
          change={change}
          defaultExpanded={running && change.diff.length > 0}
          followTail={running}
          onOpen={() => void openAiChange(change)}
        />
      ))}
    </>
  )
}

function ShellStep({ item }: { item: Extract<TimelineItem, { type: 'shell' }> }) {
  const running = item.endedAt == null
  const failed = item.exitCode != null && item.exitCode !== 0
  const [open, setOpen] = useOpenWithRunning(running)
  const title = running ? `正在运行 ${item.command}` : `已运行 ${item.command}`
  return (
    <div className="my-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={
          'flex max-w-full items-center gap-1.5 text-left text-[12px] ' +
          (failed ? 'text-red-300' : 'text-zinc-300 hover:text-zinc-100')
        }
      >
        <span className="w-2 shrink-0 text-[9px] text-zinc-500">{open ? '▾' : '▸'}</span>
        <span className="min-w-0 truncate">{title}</span>
      </button>
      {open ? (
        <div className="mt-1 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/80">
          <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap">
            <span className="text-zinc-500">$ </span>
            {item.command || 'command'}
            {item.stdout ? `\n${item.stdout}` : ''}
            {item.stderr ? `\n${item.stderr}` : ''}
            {!item.stdout && !item.stderr && !running ? '\n（没有输出）' : ''}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

function ReasoningStep({ item }: { item: Extract<TimelineItem, { type: 'reasoning' }> }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="my-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1.5 text-left text-[12px] text-zinc-400 hover:text-zinc-200"
      >
        <span className="w-2 shrink-0 text-[9px] text-zinc-500">{open ? '▾' : '▸'}</span>
        <span>{reasoningTitle(item)}</span>
      </button>
      {open ? (
        <p className="mt-1 max-h-48 overflow-auto text-[12px] leading-relaxed whitespace-pre-wrap text-zinc-400">
          {item.content || '…'}
        </p>
      ) : null}
    </div>
  )
}

function ActivityStep({ item }: { item: Extract<TimelineItem, { type: 'activity' }> }) {
  const hasDetail = typeof item.detail === 'string' && item.detail.length > 0
  const [open, setOpen] = useState(false)
  return (
    <div className="my-1">
      <button
        type="button"
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => hasDetail && setOpen((value) => !value)}
        className={
          'flex max-w-full items-center gap-1.5 text-left text-[12px] text-zinc-300 ' +
          (hasDetail ? 'hover:text-zinc-100' : 'cursor-default')
        }
      >
        {hasDetail ? (
          <span className="w-2 shrink-0 text-[9px] text-zinc-500">{open ? '▾' : '▸'}</span>
        ) : (
          <span className="w-2 shrink-0" />
        )}
        <span className="min-w-0 truncate">{activityTitle(item)}</span>
      </button>
      {open && hasDetail ? (
        <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-zinc-950/70 px-2 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-400">
          {item.detail}
        </pre>
      ) : null}
    </div>
  )
}
