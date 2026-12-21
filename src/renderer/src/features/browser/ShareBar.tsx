import { Eye, Hand, Pause, Play } from 'lucide-react'
import type { PageShare, ShareChange } from '../../../../shared/agentBrowser'

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1 rounded-lg px-2 hover:bg-zinc-800 focus-visible:outline-cyan-300'
const last = { read: '已读取当前屏', up: '已向上翻页', down: '已向下翻页' }

/** Inline so the native page stays visible while permission is being granted. */
export function ShareBar({ share, source, change, cancel }: {
  source: string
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

  const { control, access, lastAction } = share
  const active = control === 'active'
  const scroll = access === 'scroll'
  const Icon = active ? Eye : control === 'manual' ? Hand : Pause
  return <div role="group" aria-label="网页共享控制" className={bar}>
    <div role="status" aria-live="polite" className="flex min-h-9 min-w-0 flex-[1_1_100px] items-center gap-1 whitespace-nowrap px-1 @max-[320px]:basis-full">
      <Icon size={14} aria-hidden="true" />
      <span>{active ? scroll ? 'Agent 可翻页' : 'Agent 只读' : control === 'manual' ? '你已接管' : '共享已暂停'}</span>
      {active && lastAction && <span className="truncate text-zinc-400 @max-[426px]:sr-only">· {last[lastAction]}</span>}
      {!active && <span className="truncate text-zinc-400 @max-[426px]:sr-only">· 已停止读取和翻页</span>}
    </div>
    <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
      {active ? <>
        <button type="button" className={button} onClick={() => change(scroll ? 'readOnly' : 'allowScroll')}
          title={scroll ? '撤回翻页权限，保留只读' : '允许 Agent 上下滚动，读取滚动后可见的文字'}>
          {scroll ? '改为只读' : '允许翻页'}
        </button>
        <button type="button" className={button} onClick={() => change('pause')} aria-label="暂停共享">
          <Pause size={13} />暂停
        </button>
        <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('takeOver')}
          title="点击网页或按键也会接管"><Hand size={14} />接管</button>
      </> : <button type="button" className={button + ' bg-zinc-800'} onClick={() => change('resume')}>
        <Play size={13} />{control === 'manual' ? '交还 Agent' : '恢复共享'} · {scroll ? '可翻页' : '只读'}
      </button>}
    </div>
  </div>
}
