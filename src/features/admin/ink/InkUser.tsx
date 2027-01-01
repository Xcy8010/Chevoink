import { inkLookLabel } from '../../../../shared/ink-profile-look'
import { Link } from 'react-router-dom'
import type { AdminInkQuota, AdminInkUser } from '../../../../shared/contracts/admin-ink'
import { adminInkOwner } from '../../../../shared/contracts/admin-ink'
import { AdminCard, StatusPill } from '../AdminLayout'
import { inkAccountLink, inkChatLink, metric, quotaStates, recovery, runsLink, time } from './display'
import { useAdminSession } from '../admin-shared'
import { Facts, InkRead } from './InkRead'

export function InkQuotaFacts({ quota }: { quota: AdminInkQuota }) {
  return <Facts entries={[
    ['套餐', quota.planLabel], ['创作区当日剩余', metric(quota.studioRemainingPercent, '%')],
    ['小墨剩余', metric(quota.inkRemainingPercent, '%')], ['小墨已用', metric(quota.inkUsedPercent, '%')],
    ['小墨预留', metric(quota.inkHeldPercent, '%')], ['小墨状态', quotaStates[quota.state]],
    ['小墨恢复（北京时间）', recovery(quota)], ['待结算笔数', metric(quota.pendingCount)],
    ['其中异常消耗', metric(quota.disputedCount)],
  ]} />
}

function Summary({ data }: { data: AdminInkUser }) {
  const { admin } = useAdminSession()
  const { coverage, profile, user } = data
  return <>
    <h2 className="mb-2 flex flex-wrap items-center gap-3 font-semibold">
      小墨 <StatusPill tone={data.adopted ? 'success' : 'neutral'}>{data.adopted ? '已领养' : '未领养'}</StatusPill>
    </h2>
    <Facts entries={[
      ['领养时间', data.adopted ? time(data.adoptedAt) : '不适用'], ['当前名称', profile?.name ?? '未知'],
      ['形象', profile ? inkLookLabel(profile.look) : '未知'],
      ['最近活跃', time(data.lastActiveAt)], ['长期记忆数', metric(data.memoryCount)],
      ['记忆设置', data.memoryEnabled == null ? '未知' : data.memoryEnabled ? '开启' : '关闭'],
    ]} />
    <InkQuotaFacts quota={data} />
    <h3 className="mt-4 text-sm font-semibold">保留记录累计</h3>
    <Facts entries={[
      ['对话次数', metric(data.chatCount)], ['工具调用次数', metric(data.toolCount)],
      ['交办任务数', metric(data.taskCount)], ['异常记录', metric(data.errorCount)],
      ['已追踪 / 保留运行', metric(coverage.tracedRuns) + ' / ' + metric(coverage.retainedRuns)],
      ['最早记录', time(coverage.oldestAt)],
    ]} />
    <div className="admin-ink-caption">
      {coverage.reset && '账号曾重置，仅统计现存记录。'}
      {coverage.tracedRuns < coverage.retainedRuns && '部分历史记录缺少追踪数据。'}
      数据截至 {time(data.snapshotAt)} 北京时间
    </div>
    <nav className="admin-user-links" aria-label="小墨记录">
      <Link to={inkAccountLink(user.id)}>管理小墨额度</Link>
      {admin?.isSuperAdmin && data.adopted && <Link to={inkChatLink(user.id)}>看对话</Link>}
      <Link to={runsLink(user.id)}>查看全部可见运行记录</Link>
      <Link to={runsLink(user.id, 'errors')}>查看异常记录</Link>
    </nav>
  </>
}

export function InkUser({ userId }: { userId: string }) {
  return <AdminCard>
    {adminInkOwner.safeParse(userId).success
      ? <InkRead<AdminInkUser> path={'users/' + encodeURIComponent(userId)}>
        {data => data.user.id === userId ? <Summary data={data} /> : <p role="alert">用户信息不匹配。</p>}
      </InkRead>
      : <p role="alert">用户 ID 无效。</p>}
  </AdminCard>
}
