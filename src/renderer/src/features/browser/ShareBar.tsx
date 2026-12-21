import { Eye, Hand, MousePointerClick, Pause, Play } from 'lucide-react'
import type { PageShare, ShareChange } from '../../../../shared/agentBrowser'

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1 rounded-lg px-2 hover:bg-zinc-800 focus-visible:outline-cyan-300'
const last = { read: '已读取当前屏', up: '已向上翻页', down: '已向下翻页', snapshot: '已读取控件', click: '已结束操作' }
const outcome = { verified: '已确认控件状态变化', unverified: '结果待核对，请勿重复点击', stale: '页面已变化，未点击', blocked: '本次未点击' }

/** Inline so the native page stays visible while permission is being granted. */
export function ShareBar({ share, source, change, cancel, canClick }: {
  source: string
  canClick: boolean
  share?: PageShare
  change: (action: ShareChange) => void
  cancel: () => void
}) {
  const bar = 'flex shrink-0 flex-wrap items-center gap-x-1 border-b border-zinc-800 bg-zinc-950 px-2 py-1 text-xs'
  if (!share) return <div role="group" aria-label="共享当前页" className={bar}
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); cancel() } }}>
    <p className="min-w-0 flex-[1_1_220px] px-1 py-1 leading-5 text-zinc-300">
      <strong className="block truncate font-medium text-zinc-100" title={source}>共享给本对话 · {source}</strong>
      Agent 可按需读取当前屏的文字。请避开敏感内容。切换标签、刷新或隐藏页面会结束共享。
    </p>
    <div className="ml-auto flex items-center gap-1">
      <button type="button" className={button} onClick={cancel}>取消</button>
      <button type="button" className={button + ' min-h-10 bg-zinc-100 text-zinc-950 hover:bg-zinc-300'}
        onClick={() => change('start')}>只读共享</button>
    </div>
  </div>

  const { control, access, lastAction, review, clicking } = share
  const active = control === 'active'
  const scroll = access !== 'read'
  const clickable = access === 'click'
  // A prompt must not resize the native viewport and invalidate its own
  // target. Keep both rows the same height during preview and dispatch.
  if (active && clickable) {
    const message = review ? '确认点击 · ' + review.label + ' (' + review.ref + ')' :
      clicking ? '正在点击 · ' + clicking :
        share.outcome ? outcome[share.outcome] : lastAction ? last[lastAction] : '允许翻页，点击需逐次确认'
    const host = review?.destination && review.destination !== source ? '前往 ' + review.destination : source
    return <div role="group" aria-label="网页共享控制" className={bar + ' flex-col gap-1'}
      onKeyDown={e => {
        if (e.key === 'Escape' && review) { e.stopPropagation(); change('denyClick') }
      }}>
      <div role="status" aria-live="polite" className="flex h-6 w-full min-w-0 items-center gap-2 px-1">
        <MousePointerClick size={14} className="shrink-0" aria-hidden />
        <bdi className="min-w-0 flex-1 truncate text-[13px] text-zinc-100" title={message}>{message}</bdi>
        <bdi className="max-w-[38%] truncate text-zinc-400" title={host}>{host}</bdi>
      </div>
      <div className="flex h-10 w-full items-center justify-end gap-1">
        <span className="mr-auto truncate px-1 text-zinc-400 @max-[340px]:sr-only">{review ? '请核对高亮目标 · 60 秒内确认' : lastAction || clicking ? '逐次确认点击' : ''}</span>
        {review ? <>
          <button type="button" className={button} onClick={() => change('denyClick')}>拒绝</button>
          <button type="button" key={review.id} className={button + ' h-10 bg-zinc-100 font-medium text-zinc-950 hover:bg-zinc-300'}
            onClick={() => change('approveClick')}>仅点击一次</button>
        </> : <>
          <button type="button" className={button} onClick={() => change('readOnly')}>改为只读</button>
          <button type="button" className={button} aria-label="暂停共享" onClick={() => change('pause')}>暂停</button>
        </>}
        <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('takeOver')}>
          <Hand size={14} />接管
        </button>
      </div>
    </div>
  }
  const Icon = active ? Eye : control === 'manual' ? Hand : Pause
  return <div role="group" aria-label="网页共享控制" className={bar}>
    <div role="status" aria-live="polite" className="flex min-h-9 min-w-0 flex-[1_1_100px] items-center gap-1 whitespace-nowrap px-1 @max-[320px]:basis-full">
      <Icon size={14} aria-hidden="true" />
      <span>{active ? scroll ? 'Agent 可翻页' : 'Agent 只读' : control === 'manual' ? '你已接管' : '共享已暂停'}</span>
      {active && lastAction && <span className="truncate text-zinc-400 @max-[426px]:sr-only">· {last[lastAction]}</span>}
      {!active && <span className="truncate text-zinc-400 @max-[426px]:sr-only">· 已暂停网页操作</span>}
    </div>
    <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
      {active ? <>
        <button type="button" className={button} onClick={() => change(scroll ? 'readOnly' : 'allowScroll')}
          title={scroll ? '撤回翻页权限，保留只读' : '允许 Agent 上下滚动，读取滚动后可见的文字'}>
          {scroll ? '改为只读' : '允许翻页'}
        </button>
        {canClick && <button type="button" className={button} onClick={() => change('allowClick')}
          title="允许 Agent 读取可见控件和翻页，每次点击前由你确认">
          <MousePointerClick size={14} />允许点击
        </button>}
        <button type="button" className={button} onClick={() => change('pause')} aria-label="暂停共享">
          <Pause size={13} />暂停
        </button>
        <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('takeOver')}
          title="点击网页或按键也会接管"><Hand size={14} />接管</button>
      </> : <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('resume')}>
        <Play size={13} />{control === 'manual' ? '交还 Agent' : '恢复共享'} · {clickable ? '逐次确认点击' : scroll ? '可翻页' : '只读'}
      </button>}
    </div>
  </div>
}
