import { Eye, Hand, MousePointerClick, Pause, Play } from 'lucide-react'
import type { PageShare, ShareChange } from '../../../../shared/agentBrowser'

const button = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-lg px-2 hover:bg-zinc-800 focus-visible:outline-cyan-300'
const last = { lock: '已开启独占操作', unlock: '已结束独占操作', screenshot: '已请求网页截图', left: '已向左翻页', right: '已向右翻页', fill: '已结束输入', back: '返回来源网页', read: '已读取当前屏', up: '已向上翻页', down: '已向下翻页', snapshot: '已读取控件', click: '已结束操作', select: '自动点击已开启，可随时接管' }
const outcome = { navigated: '已观察到网页跳转', verified: '已确认控件状态变化', unverified: '结果待核对，请勿重复点击', stale: '页面已变化，未点击', blocked: '本次未点击' }

/** Keep preview and outcome in one fixed row so targets never shift on dispatch. */
export function ShareBar({ share, source, change, canClick, resumeAndContinue }: {
  source: string
  canClick: boolean
  share: PageShare
  change: (action: ShareChange) => void
  resumeAndContinue?: () => void
}) {
  const bar = 'flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-2 text-xs @max-[355px]:flex-wrap @max-[355px]:gap-y-0'
  const { control, access, lastAction, clicking, waiting } = share
  const active = control === 'active'
  const full = access === 'full'
  const scroll = access === 'scroll'
  const mode = full ? '全部权限' : scroll ? '可翻页' : '只读'
  const locked = active && full && share.locked
  const title = locked ? 'Agent 操作中' : active ? 'Agent ' + mode : control === 'paused' ? '共享已暂停' : waiting ? '等待你操作' : '你已接管'
  const Icon = active ? full ? MousePointerClick : Eye : control === 'manual' ? Hand : Pause
  const message = !active ? title : clicking ? (clicking.filling ? 'Agent 即将填写 · ' : 'Agent 即将点击 · ') + clicking.label + ' (' + clicking.ref + ')' :
    share.outcome ? outcome[share.outcome] : lastAction ? last[lastAction] : '自动点击已开启，可随时接管'
  const showAction = !!clicking || (locked ? share.outcome && ['blocked', 'unverified', 'stale'].includes(share.outcome) : !!lastAction)
  const host = clicking?.destination && clicking.destination !== source ? '前往 ' + clicking.destination : source
  return <div role="group" aria-label="网页共享控制" className={bar}>
    <div role="status" aria-live="polite" className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap @max-[355px]:basis-full">
      {active && share.locked && <span className="shrink-0 rounded bg-cyan-300/10 px-1.5 py-1 text-cyan-200" title="按 Esc 或点接管即可恢复手动操作">独占</span>}
      <Icon size={14} aria-hidden="true" className="shrink-0" />
      <span className={active && full && showAction
        ? 'shrink-0 text-zinc-400 @max-[680px]:sr-only' : 'truncate'}>{title}</span>
      {active && full && showAction &&
        <bdi className="min-w-0 truncate text-zinc-100" title={message}>{message}</bdi>}
      {active && !full && lastAction && <span className="truncate text-zinc-400 @max-[510px]:sr-only">· {last[lastAction]}</span>}
      {active && full && <bdi title={host} className={'ml-auto max-w-[42%] truncate text-zinc-400 ' +
        (clicking?.destination && clicking.destination !== source ? 'shrink-0' : '@max-[590px]:sr-only')}>{host}</bdi>}
    </div>
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
      {active ? <>
        <button type="button" className={button} onClick={() => change(access === 'read' ? 'allowScroll' : 'readOnly')}>
          {access === 'read' ? '允许翻页' : '改为只读'}
        </button>
        {canClick && !full && <button type="button" className={button} onClick={() => change('allowFull')}
          title="允许本对话读取、翻页、自动点击和协作标注，无需逐次确认">
          <MousePointerClick size={14} />全部权限
        </button>}
        <button type="button" className={button} onClick={() => change('pause')} aria-label="暂停共享">
          <Pause size={13} />暂停
        </button>
        <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('takeOver')}
          title={share.locked ? '接管并结束独占操作' : '由你接管自动操作，普通点击和滚动不会改变共享状态'}><Hand size={14} />接管</button>
      </> : <>
        <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('resume')}>
          {control === 'manual' ? '交还 Agent' : '恢复共享'} · {mode}
        </button>
        {control === 'manual' && resumeAndContinue && <button type="button"
          className={button + ' bg-zinc-100 font-medium text-zinc-950 hover:bg-zinc-300'}
          title="交还当前页并发送继续指令，保留输入框草稿" onClick={resumeAndContinue}>
          <Play size={13} />交还并继续
        </button>}
      </>}
    </div>
  </div>
}
