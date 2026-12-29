import { Link, useSearchParams } from 'react-router-dom'
import type { AdminInkRun, AdminInkStep, AdminInkTab } from '../../../../shared/contracts/admin-ink'
import { StatusPill } from '../AdminLayout'
import { Facts } from './InkRead'
import { InkQuotaFacts } from './InkUser'
import { errors, kinds, metric, profileLink, statuses, subjects, time } from './display'

const outcome = { ok: '成功', failed: '失败', pending: '等待中', unknown: '未知' }
const taskStatus = { queued: '排队中', withdrawn: '已撤回', running: '运行中', done: '结束', pending: '等待中', attention: '需处理',
  uncreated: '创建失败', held: '派发失败，留在队列', approval: '等待批准', question: '等待回答', changed: '目标已变更',
  paused: '已暂停', failed: '执行失败' }
const decisions = { confirmed: '已确认', cancelled: '已取消', denied: '已拒绝', awaiting: '等待确认',
  expired: '已过期', invalidated: '版本已失效', unknown: '未知' }
const replySources = { model: '模型原话', tool_receipt: '工具回执', mixed: '补充或改写', system: '系统状态提示' }
const settlement = { pending: '待结算', disputed: '结算异常', settled: '已结算' }

function Steps({ steps }: { steps: AdminInkStep[] | null }) {
  if (!steps?.length) return <p className="admin-ink-caption">{steps ? '未记录工具步骤' : '工具调用未知'}</p>
  return <ol className="admin-ink-steps">{steps.map((step, index) => {
    const source = step.source === 'model' ? '模型选择' : step.source === 'confirmation' ? '确认操作' : '来源未知'
    const tool = step.name && /^[a-zA-Z0-9_-]{1,100}$/u.test(step.name) ? step.name : '未知工具'
    return <li key={index}>
      <p><strong>{index + 1}. {source} · {tool}</strong> · {step.subject ? subjects[step.subject] : '对象未知'}</p>
      <Facts entries={[
        ['步骤当时状态', outcome[step.state]], ['耗时', metric(step.durationMs, ' ms')],
        ['执行时间', time(step.at)], ['数据库提交', step.commit ? outcome[step.commit] : step.readOnly ? '只读' : '未知'],
        ...(step.error || step.state === 'failed' ? [['失败原因', step.error ? errors[step.error] : '未知'] as [string, string]] : []),
      ]} />
    </li>
  })}</ol>
}

function ReceiptScope() {
  return <p className="admin-ink-caption">
    收件仅表示客户端收到回复。身份应用成功表示至少一个客户端已应用该账号对应版本的身份，可早于收件。
    两者均不能证明所有界面已同步或用户已读。缺少回执时结果未知，不能据此判定失败。
  </p>
}

function Decisions({ row, showScope = false }: { row: AdminInkRun; showScope?: boolean }) {
  const [params] = useSearchParams()
  if (!row.decisions?.length) return row.kind === 'actionConfirm' || row.kind === 'actionCancel' ||
    row.steps?.some(step => step.state === 'pending') ? <p className="admin-ink-caption">确认关联未知</p> : null
  return <section aria-label="确认关联">
    {showScope && row.decisions.some(link => link.runId) && <ReceiptScope />}
    {row.decisions.map((link, i) => {
      const original = link.originId === row.id
      const other = original ? link.runId : link.originId
      const next = new URLSearchParams(params)
      next.set('owner', row.user.id)
      if (other) next.set('runId', other)
      return <div key={i} className="mt-2">
        <strong>原请求第 {link.index + 1} 步 · {decisions[link.state]}</strong>{' '}
        {other && <Link className="admin-ink-action" to={'?' + next}>{original ? '查看决策记录' : '查看原始工具选择'}</Link>}
        {link.runId && <Facts entries={[
          ['决策后提交', link.commit === 'unchanged' ? '无变更' : link.commit ? outcome[link.commit]
            : link.state === 'confirmed' ? '未知' : '不适用'],
          ['决策回执收件', time(link.receivedAt)],
          ...(link.state === 'confirmed' ? [
            ['决策后身份应用成功', time(link.appliedAt)], ['决策后身份应用失败', time(link.applyFailedAt)],
          ] as [string, string][] : []),
          ...(link.error ? [['决策异常', errors[link.error]] as [string, string]] : []),
        ]} />}
      </div>
    })}
  </section>
}

function Memory({ memory }: { memory: AdminInkRun['memory'] }) {
  return <Facts entries={[
    ['当前记忆数', metric(memory?.count)], ['检索耗时', metric(memory?.readMs, ' ms')],
    ['写入', memory?.write ? outcome[memory.write] : '未知'], ['同步', memory?.sync ? outcome[memory.sync] : '未知'],
  ]} />
}

function Task({ task }: { task: AdminInkRun['task'] }) {
  return <Facts entries={[
    ['交办类型', task?.mode ? { delegate: '创作', search: '搜索', cover: '封面' }[task.mode] : '未知'],
    ['任务进度', task?.status ? taskStatus[task.status] : '未知'],
    ['结果回传', task?.returned ? '已回传' : '未知'],
    ['完成通知', task?.notified ? '已发布' : '未知'],
    ['结果发布时间', time(task?.resultPublishedAt ?? null)],
  ]} />
}

function Receipts({ row }: { row: AdminInkRun }) {
  return <>
    <ReceiptScope />
    <Facts entries={[
      ['模型首份回执', metric(row.firstResponseMs, ' ms')], ['客户端收件', time(row.receivedAt)],
      ['回复来源', row.replySource ? replySources[row.replySource] : '未知'],
      ['身份应用成功', time(row.appliedAt)], ['身份应用失败', time(row.applyFailedAt)],
      ['重复请求次数', metric(row.duplicates)], ['错误原因', row.error ? errors[row.error] : '未知'],
      ['结算', row.settlement ? settlement[row.settlement] : '未知'],
      ...(row.hadDispute ? [['历史争议', '有'] as [string, string]] : []),
    ]} />
  </>
}

function Costs({ row }: { row: AdminInkRun }) {
  const { cost, quota } = row
  const complete = row.settlement === 'settled' && cost?.coverage === 'linked'
  const amounts = cost?.subtotal ?? cost
  return <>
    <Facts entries={[
      ['结算', row.settlement ? settlement[row.settlement] : '未取得回执'],
      ['计费回执', metric(cost?.receipts)],
      ['关联情况', cost ? { linked: '已关联', partial: '部分关联', legacy: '仅历史回执', missing: '缺少回执' }[cost.coverage] : '未知'],
      ['已结算输入 Token（含缓存）', metric(cost?.inputTokens)], ['已结算输出 Token', metric(cost?.outputTokens)],
      ['已结算缓存命中 Token', metric(cost?.cacheReadTokens)], ['已结算缓存写入 Token', metric(cost?.cacheWriteTokens)],
      [complete ? '模型成本' : '模型成本已结算小计', metric(amounts?.costCny, ' 元', 8)],
      [complete ? '平台承担' : '平台承担已结算小计', metric(amounts?.platformCny, ' 元', 8)],
      ...(!complete ? [['本次总成本', '未知'] as [string, string]] : []),
      ...(row.hadDispute ? [['历史争议', '有'] as [string, string]] : []),
    ]} />
    <h3 className="mt-2 font-medium">当前额度</h3>
    {quota?.user.id === row.user.id ? <InkQuotaFacts quota={quota} /> : <p>未知</p>}
  </>
}

function RunHeading({ row }: { row: AdminInkRun }) {
  return <header className="flex flex-wrap items-center gap-x-4 gap-y-1">
    <Link className="admin-ink-action" to={profileLink(row.user.id)}>{row.user.nickname} · {row.user.id}</Link>
    <time className="admin-ink-caption">{time(row.at)}</time>
    <strong>{kinds[row.kind]}</strong>
    <StatusPill tone={row.status === 'failed' ? 'danger' : 'neutral'}>{statuses[row.status]}</StatusPill>
    <span>耗时 {metric(row.durationMs, ' ms')}</span>
    {!row.traced && <StatusPill tone="warning">历史追踪不完整</StatusPill>}
  </header>
}

export function RunRow({ row, tab, href }: { row: AdminInkRun; tab: AdminInkTab; href: string }) {
  return <article className="admin-ink-entry">
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <RunHeading row={row} />
      <Link className="admin-ink-action" to={href}>运行详情</Link>
    </div>
    {tab === 'costs' && <Costs row={row} />}
    {tab === 'tools' && <><Steps steps={row.steps} /><Decisions row={row} showScope /></>}
    {tab === 'tasks' && <Task task={row.task} />}
    {tab === 'memory' && <Memory memory={row.memory} />}
    {tab === 'errors' && <>
      <Receipts row={row} />
      {row.memory && <Memory memory={row.memory} />}
      <Steps steps={row.steps?.filter(step => step.state !== 'ok' || step.commit === 'failed') ?? null} />
      {row.task && <Task task={row.task} />}
      <Decisions row={row} />
    </>}
  </article>
}

export function RunDetail({ row }: { row: AdminInkRun }) {
  return <article className="admin-ink-entry">
    <h1 className="font-semibold">运行详情 · {row.id}</h1>
    <RunHeading row={row} />
    <h2 className="mt-4 font-semibold">工具与数据库提交</h2>
    <Steps steps={row.steps} />
    <Decisions row={row} />
    {row.task && <Task task={row.task} />}
    {row.memory && <Memory memory={row.memory} />}
    <h2 className="mt-4 font-semibold">回执与异常（北京时间）</h2>
    <Receipts row={row} />
  </article>
}
