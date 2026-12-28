import { Check, ChevronDown, FileImage, PencilLine, Settings } from 'lucide-react'
import { activityCopy, type ActivityState, type InkActivity } from '../../../shared/ink-activity'
import type { InkSource, InkTurn } from '../../../shared/contracts/ink-assistant'
import { repeatLabels, tabs, type useInspector } from './thread/use-activity-panel'
import type { InkThread } from './use-ink-thread'
import { InkMemoryPanel } from './InkMemoryPanel'

const sections = [
  ['running', '进行中'], ['attention', '需要你确认'], ['done', '已完成'], ['cancelled', '已取消'],
] as const
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
function date(at: string) {
  const time = Date.parse(at)
  return Number.isFinite(time) ? <time dateTime={at}>{clock.format(time)}</time> : null
}
function Mark({ state }: { state: ActivityState }) {
  return <span aria-hidden="true" className={'event-mark ' + state}>{state === 'done' && <Check/>}</span>
}

type Props = {
  thread: InkThread
  inspector: ReturnType<typeof useInspector>
  jump: (id: string, side: InkSource['side']) => void
  resume: () => void
  edit: () => void
  settings: () => void
}

function Activity({ row, activity, reply, controls }: {
  row: InkTurn; activity: InkActivity; reply?: InkTurn; controls: Props
}) {
  const { jump, thread, resume, inspector: { selection, select } } = controls
  const { title, summary, state, steps } = activity
  const { component } = row.reply
  const expanded = selection.expanded === row.id
  const queued = state === 'running' && component?.kind === 'task' && component.status === 'queued'
  const waiting = !!row.withdrawing
  const repeat = component?.kind === 'reminder' && component.repeat
  const disabled = waiting || thread.sending || !!thread.pending || !!thread.retry || thread.reconnect || !thread.view
  const detail = activityCopy(row.message ?? '')
  const result = row.answeredBy ?? row.id
  const answered = !row.pending && !!(row.answeredBy || row.reply.text || component)
  function withdraw() {
    if (queued && !disabled && thread.send({ kind: 'withdraw', deliveryId: row.id })) resume()
  }
  return <div className="event-item">
    <button type="button" className={'activity event-row ' + state} title="回到原始委托" onClick={() => jump(row.id, 'user')}>
      <Mark state={state}/>
      <span className="rowcopy"><b>{title}</b>
        {date(row.at)}
        {detail && detail !== title && <small className="event-request">{detail}</small>}
        <small>{repeat && repeatLabels[repeat] + ' · '}{waiting ? '正在撤回…' : queued ? '排队中，尚未开始' : summary}</small>
      </span>
    </button>
    <div className="event-links">
      <button type="button" aria-expanded={expanded} onClick={() => select({ ...selection, expanded: expanded ? undefined : row.id })}>
        {steps.length} 步<ChevronDown/>
      </button>
      {answered && !waiting && <button type="button" onClick={() => jump(result, 'ink')}>
        {state === 'done' || state === 'attention' ? '查看结果' : '查看回复'}
      </button>}
      {queued && <button type="button" disabled={disabled} onClick={withdraw}>{waiting ? '撤回中…' : '撤回委托'}</button>}
    </div>
    {expanded && <div className="event-path">
      {steps.map(({ side, title, state }) => {
        const copy = side === 'user' ? detail : side === 'ack' ? row.acknowledgement : summary
        return <button key={side} type="button" className="event-step" disabled={side === 'ink' && !answered}
          onClick={() => jump(side === 'ink' ? result : row.id, side)}>
          <Mark state={state}/>
          <span className="step-copy"><b>{title}</b>
            {side === 'ink' && reply && date(reply.at)}
            {copy && copy !== title && <small>{copy}</small>}
          </span>
        </button>
      })}
    </div>}
  </div>
}

export function InkActivityPanel(props: Props) {
  const { thread, jump, edit, settings, inspector: { selection, select } } = props
  const { tab } = selection
  const rows = [...thread.turns].reverse()
  const indexed = new Map(rows.map(row => [row.id, row]))
  const work = rows.flatMap(row => row.activity ? [{ row, activity: row.activity }] : [])
  // A result may have arrived long after the request left the newest page.
  // Offer both destinations until the initiating turn joins the loaded list.
  const recent = rows.filter(row => row.resultOf && !indexed.has(row.resultOf) &&
    (row.reply.component?.kind === 'task' || row.reply.component?.kind === 'picture'))
  const photos = rows.filter(row => row.reply.component?.kind === 'picture' || row.reply.component?.kind === 'task' && row.reply.component.result?.covers?.length)
  return <>
    <div className="tabs" role="tablist" aria-label="伙伴详情">
      {tabs.map(label =>
        <button role="tab" aria-selected={tab === label} key={label} onClick={() => select({ ...selection, tab: label })}>{label}</button>)}
    </div>
    <div role="tabpanel" className="tabpage" key={tab}>
      {tab === '活动' && <div className="event-list">
        {!work.length && !recent.length && <p className="event-empty">还没有活动</p>}
        {sections.map(([state, caption]) => {
          const group = work.filter(event => event.activity.state === state)
          if (!group.length) return null
          return <section key={caption}><h4>{caption}</h4>
            {group.map(({ row, activity }) => <Activity key={row.id} row={row} activity={activity}
              reply={row.answeredBy ? indexed.get(row.answeredBy) : undefined} controls={props}/>)}
          </section>
        })}
        {!!recent.length && <section><h4>近期回复</h4>
          {recent.map(row => <div key={row.id} className="event-item">
            <button type="button" className="activity event-row" title="回到原始委托" onClick={() => jump(row.resultOf!, 'user')}>
              <span className="rowcopy"><b>{row.reply.component?.kind === 'task' ? row.reply.component.target.title : '插图'}</b>
                {date(row.at)}<small>{activityCopy(row.reply.text)}</small>
              </span>
            </button>
            <div className="event-links">
              <button type="button" onClick={() => jump(row.resultOf!, 'user')}>回到委托</button>
              <button type="button" onClick={() => jump(row.id, 'ink')}>查看结果</button>
            </div>
          </div>)}
        </section>}
      </div>}
      {tab === '文件' && <div className="event-list">
        {!photos.length && <p className="event-empty">还没有图片</p>}
        {photos.map(row => <button key={row.id} className="activity" onClick={() => jump(row.id, 'ink')}>
          <FileImage/><span className="rowcopy"><b>{row.message || (row.resultOf && indexed.get(row.resultOf)?.message) || '插图'}</b>{date(row.at)}</span>
        </button>)}
      </div>}
      {tab === '记忆' && props.inspector.drawer && <InkMemoryPanel thread={thread} jump={id => jump(id, 'user')}/>}
      {tab === '自定义' && <div className="ink-custom">
        <button onClick={edit}><PencilLine/>编辑名字和形象</button>
        <button onClick={settings}><Settings/>伙伴设置</button>
      </div>}
      {(tab === '活动' || tab === '文件') && (thread.older || thread.loadingOlder) &&
        <button className="link muted" disabled={thread.loadingOlder} onClick={() => void thread.older?.()}>
          {thread.loadingOlder ? '正在读取…' : '查看更早的记录'}
        </button>}
    </div>
  </>
}
