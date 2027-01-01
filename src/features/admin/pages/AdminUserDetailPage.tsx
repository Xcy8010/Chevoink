import { MembershipTag } from '../components/PlanFilter'
import { InkUser } from '../ink/InkUser'
import { profileLink } from '../ink/display'
import { UserRestrictionPanel } from '../governance/GovernanceRestrictionsView'
import AdminUserIdentityDialog from '../components/AdminUserIdentityDialog'
import { AdminActions } from '../components/CreditActions'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'

import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import { getAdminUserDetail, resetAdminUserPassword } from '../api'
import { AdminCard, AdminConfirmDialog, AdminPanelState, StatusPill } from '../AdminLayout'
import { formatDateTime, formatTokens, useAdminSession } from '../admin-shared'
import { useState } from 'react'

const ROLE_LABELS: Record<string, string> = {
  user: '用户',
  author: '用户',
  admin: '管理',
}

export default function AdminUserDetailPage() {
  const location = useLocation()
  const inkOpen = new URLSearchParams(location.search).get('tab') === 'ink'
  const returnTo = (location.state as { adminReturnTo?: string } | null)?.adminReturnTo
  const { userId = '' } = useParams()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { admin } = useAdminSession()
  const [showIdentity,setShowIdentity] = useState(false)
  const [showBanDialog, setShowBanDialog] = useState(false)
  const [showResetDialog, setShowResetDialog] = useState(false)
  const [tempPassword, setTempPassword] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['admin', 'users', userId],
    queryFn: () => getAdminUserDetail(userId),
    enabled: Boolean(userId),
  })

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'users', userId] })
  }

  const resetMutation = useMutation({
    mutationFn: () => resetAdminUserPassword(userId),
    onSuccess: (result) => {
      setTempPassword(result.tempPassword)
      setShowResetDialog(false)
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : '重置失败'),
  })

  const detail = query.data
  const user = detail?.user

  return (
    <div>
      <Link to={returnTo && /^\/admin\/(?:users|ink-runs)(?:\?|$)/u.test(returnTo) ? returnTo : '/admin/users'} className="mb-4 inline-flex items-center gap-1 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
        <ArrowLeft size={15} />
        返回用户列表
      </Link>

      {showBanDialog && user && <UserRestrictionPanel key={user.id} user={user} onClose={() => setShowBanDialog(false)} onSaved={invalidate} />}
      <AdminPanelState loadingLayout="profile" state={query.isLoading ? 'loading' : query.isError ? 'error' : 'ready'}>
        {user && detail ? (
          <div className="space-y-4">
            <AdminCard className="admin-profile">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  {user.avatarUrl ? (
                    <img src={user.avatarUrl} alt={user.nickname} className="h-14 w-14 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--surface-muted)] text-lg font-semibold">
                      {user.nickname.slice(0, 1)}
                    </span>
                  )}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-lg font-semibold">{user.nickname}</h1><MembershipTag detail membership={user.membership}/>
                      {user.bannedAt ? (
                        <StatusPill tone="danger">已封禁</StatusPill>
                      ) : (
                        <StatusPill tone="success">正常</StatusPill>
                      )}
                    </div>
                    <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
                      {user.isSuperAdmin?'超级管理员':ROLE_LABELS[user.role] ?? user.role}{user.tester?.effective||user.isSuperAdmin?<span className="ml-2 text-xs text-[var(--color-success)]">测试员</span>:null}
                      {user.bio ? <span className="mx-1.5">·</span> : null}
                      {user.bio ?? ''}
                    </p>
                  </div>
                </div>

                <AdminActions label="账户管理" subject={user.nickname}>
                  <Button onClick={()=>setShowIdentity(true)}>编辑身份</Button>
                  {user.role !== 'admin' && !user.isSuperAdmin && user.id !== admin?.id ? (
                    <>
                      <Button onClick={() => setShowBanDialog(true)}>管理使用限制</Button>
                      <Button variant="ghost" onClick={() => setShowResetDialog(true)}>
                        重置密码
                      </Button>
                    </>
                  ) : (
                    <StatusPill tone="warning">管理员账号</StatusPill>
                  )}
                </AdminActions>
              </div>

              <nav aria-label="用户关联管理" className="admin-user-links">
                <Link to={inkOpen ? location.pathname : profileLink(userId)} state={location.state}
                  aria-expanded={inkOpen}>小墨</Link>
                <Link to={`/admin/users/${userId}/creation-records`}>创作记录</Link>
                <Link to={`/admin/credits?search=${encodeURIComponent(userId)}`}>额度与套餐</Link>
                <Link to={`/admin/orders?ordersQuery=${encodeURIComponent(userId)}&refundsQuery=${encodeURIComponent(userId)}`}>订单与退款</Link>
                <Link to={`/admin/logs?targetType=user&object=${encodeURIComponent(userId)}`}>操作审计</Link>
              </nav>
              {inkOpen && user.id === userId && <InkUser key={userId} userId={userId} />}
              <details className="mt-4"><summary className="min-h-11 cursor-pointer py-3 text-sm">联系方式与账户信息</summary><dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ['手机号', user.phone ?? '未绑定'],
                  ['邮箱', user.email ?? '未绑定'],
                  ['注册时间', formatDateTime(user.createdAt)],
                  ['最近活跃', formatDateTime(user.lastActiveAt)],
                  ['封禁时间', user.bannedAt ? formatDateTime(user.bannedAt) : '—'],
                  ['粉丝数', String(user.followerCount)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-[var(--text-secondary)]">{label}</dt>
                    {label === '粉丝数' ? (
                      <dd className="mt-0.5">
                        <Link to={`/admin/users/${userId}/followers`} className="hover:underline">
                          {value}
                        </Link>
                      </dd>
                    ) : (
                      <dd className="mt-0.5">{value}</dd>
                    )}
                  </div>
                ))}
              </dl></details>

              <h2 className="mb-3 text-sm font-semibold">内容与用量</h2>
              <div className="wb-user-stats">
                {[
                  { label: '作品', value: detail.stats.novels, to: `/admin/novels?search=${encodeURIComponent(user.nickname)}` },
                  { label: '帖子', value: detail.stats.posts, to: `/admin/posts?search=${encodeURIComponent(user.nickname)}` },
                  { label: '评论', value: detail.stats.comments, to: `/admin/comments?search=${encodeURIComponent(user.nickname)}` },
                  { label: '收藏作品', value: detail.stats.favorites, to: `/admin/users/${userId}/favorites` },
                  { label: '总 Token', value: formatTokens(detail.stats.totalTokens), to: `/admin/users/${userId}/creation-records` },
                  { label: '联网搜索', value: detail.stats.webSearchCalls },
                  { label: '生图调用', value: detail.stats.imageCalls },
                ].map((item) => (
                  <div key={item.label} className="py-3">
                    <p className="text-xs text-[var(--text-secondary)]">{item.label}</p>
                    {item.to ? (
                      <Link to={item.to} className="mt-1 block text-xl font-semibold hover:underline">
                        {item.value}
                      </Link>
                    ) : (
                      <p className="mt-1 text-xl font-semibold">{item.value}</p>
                    )}
                  </div>
                ))}
              </div>
            </AdminCard>
          </div>
        ) : null}
      </AdminPanelState>

      {showIdentity&&user?<AdminUserIdentityDialog key={user.id} user={user} adminId={admin?.id ?? ""} isSuperAdmin={Boolean(admin?.isSuperAdmin)} onClose={()=>setShowIdentity(false)} onSaved={()=>{invalidate();setShowIdentity(false);toast.success("身份已更新")}}/>:null}
      <AdminConfirmDialog
        open={showResetDialog}
        title="重置用户密码"
        description="将生成新的临时密码并覆盖旧密码，请通过安全渠道交付给用户。"
        confirmLabel="生成临时密码"
        loading={resetMutation.isPending}
        onCancel={() => setShowResetDialog(false)}
        onConfirm={() => resetMutation.mutate()}
      />

      <AdminConfirmDialog
        open={tempPassword !== null}
        tone="primary"
        title="临时密码已生成"
        description={
          <div>
            <p>请通过安全渠道交付给用户：</p>
            <p className="mt-3 select-all rounded-lg bg-[var(--surface-muted)] px-3 py-2 font-mono text-sm text-[var(--text-primary)]">
              {tempPassword}
            </p>
          </div>
        }
        confirmLabel="我已记录"
        onCancel={() => setTempPassword(null)}
        onConfirm={() => setTempPassword(null)}
      />
    </div>
  )
}
