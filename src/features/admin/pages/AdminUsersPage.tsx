import AdminFilters from '../components/AdminFilters'
import { inkAccountLink } from '../ink/display'
import { AdminMultiFilter } from '../components/AdminMultiFilter'
import { planOrder, plans } from '../../../../shared/membership'
import { MembershipTag } from '../components/PlanFilter'
import { UserRestrictionPanel } from '../governance/GovernanceRestrictionsView'
import AdminUserIdentityDialog from '../components/AdminUserIdentityDialog'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import { AdminActions } from '../components/CreditActions'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import Button from '@/components/ui/Button'
import TextInput from '../components/AdminTextInput'
import AdminUserTimeFields from '../components/AdminUserTimeFields'
import { ADMIN_USER_TIME_ERROR, useAdminUserTimeQuery } from '../admin-user-time-query'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import type { AdminUserRow } from '../../../../shared/contracts/index.js'
import {
  listAdminUsers,
  resetAdminUserPassword,
} from '../api'
import { AdminCard, AdminConfirmDialog, AdminPager, AdminPanelState, StatusPill } from '../AdminLayout'
import { formatDateTime, useAdminSession } from '../admin-shared'

export default function AdminUsersPage() {
  const location = useLocation()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { admin } = useAdminSession()
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const time = useAdminUserTimeQuery()
  useEffect(() => setKeyword(search), [search])
  const [role, setRole] = useAdminQueryState('role', '')
  const [plan,setPlan]=useAdminQueryState('plan','')
  const [status, setStatus] = useAdminQueryState('status', '')
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const [pageSize, setPageSize] = useAdminNumberQuery('pageSize', 10)
  const [identityUser,setIdentityUser] = useState<AdminUserRow|null>(null)
  const [pendingBan, setPendingBan] = useState<AdminUserRow | null>(null)
  const [pendingReset, setPendingReset] = useState<AdminUserRow | null>(null)
  const [tempPassword, setTempPassword] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['admin', 'users', search, role, status, plan, page, pageSize, time.applied.data],
    enabled: time.applied.success,
    queryFn: () =>
      listAdminUsers({
        ...time.applied.data,
        search: search || undefined,
        role: role ? role.split(',').flatMap(id => id === 'user' ? ['user', 'author'] : [id]).join(',') : undefined,
        status: status || undefined,
        plan: plan || undefined,
        page,
        pageSize,
      }),
  })

  const handlePageSizeChange = (size: number) => {
    setPageSize(size)
    setPage(1)
  }

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
  }

  const resetMutation = useMutation({
    mutationFn: (userId: string) => resetAdminUserPassword(userId),
    onSuccess: (result) => {
      setTempPassword(result.tempPassword)
      setPendingReset(null)
      invalidate()
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : '重置失败'),
  })

  const data = query.data

  function renderUserActions(user: AdminUserRow) {
    const canManageAccess = user.role !== 'admin' && !user.isSuperAdmin && user.id !== admin?.id
    return <>
      <Button size="sm" onClick={() => setIdentityUser(user)}>编辑身份</Button>
      {canManageAccess && <>
        <Button size="sm" variant="ghost" onClick={() => setPendingBan(user)}>管理使用限制</Button>
        {!user.bannedAt && <Button size="sm" variant="ghost" onClick={() => setPendingReset(user)}>重置密码</Button>}
      </>}
    </>
  }

  return (
    <div>
      <h1 className="sr-only">用户管理</h1>

      {pendingBan && <UserRestrictionPanel key={pendingBan.id} user={pendingBan} onClose={() => setPendingBan(null)} onSaved={invalidate} />}
      <AdminCard>
        <form className="wb-query" onSubmit={event=>{event.preventDefault();if(time.apply()){setSearch(keyword.trim());setPage(1)}}}>
          <TextInput aria-label="搜索用户" type="search" value={keyword} placeholder="昵称、手机号或邮箱" onChange={event=>setKeyword(event.target.value)}/>
          <Button type="submit" disabled={!time.draftValid}>搜索</Button>
          <AdminFilters active={!!(plan||role||status||Object.values(time.draft).some(Boolean))} initial={!time.applied.success}>
            <AdminMultiFilter label="套餐" value={plan} options={planOrder.map(id => [id, plans[id].name])}
              onChange={value => { setPlan(value); setPage(1) }} />
            <AdminMultiFilter label="角色" value={role} options={[['user', '用户'], ['admin', '管理员']]}
              onChange={value => { setRole(value); setPage(1) }} />
            <AdminMultiFilter label="状态" value={status} options={[['false', '正常'], ['true', '已封禁'], ['online', '在线']]}
              onChange={value => { setStatus(value); setPage(1) }} />
            <AdminUserTimeFields value={time.draft} onChange={time.setDraft}/>
            {!time.draftValid || !time.applied.success ? <p role="alert" className="text-sm text-[var(--color-error)]">{ADMIN_USER_TIME_ERROR}</p> : null}
          {(search || keyword || role || status || plan || Object.values(time.draft).some(Boolean) || !time.applied.success) &&
            <Button type="button" variant="ghost" onClick={() => {
              setSearch('')
              setKeyword('')
              setRole('')
              setStatus('')
              setPlan('')
              time.clear()
              setPage(1)
            }}>重置筛选</Button>}
          </AdminFilters>
        </form>

        <AdminPanelState
          state={query.isLoading ? 'loading' : query.isError ? 'error' : data && data.items.length === 0 ? 'empty' : 'ready'}
        >
          {data ? (
            <>
              <div className="wb-directory">
                <div className="wb-directory-head" aria-hidden="true">
                  <span>用户</span><span>角色</span><span>状态</span><span>作品 / 帖子</span><span>最近活跃</span><span/>
                </div>
                <ul aria-label="用户列表">
                  {data.items.map(user=><li key={user.id}>
                    <div className="wb-name">
                      <Link to={`/admin/users/${user.id}`} state={{adminReturnTo:location.pathname+location.search}}>
                        {user.nickname}<MembershipTag membership={user.membership}/>
                      </Link>
                      <small>{user.email??'未绑定邮箱'}</small>
                    </div>
                    <div className="wb-meta"><span className="text-sm text-[var(--text-secondary)]">{user.isSuperAdmin?'超级管理员':user.role === 'admin' ? '管理员' : '用户'}</span>{user.tester?.effective||user.isSuperAdmin?<StatusPill tone="success">测试员</StatusPill>:user.tester?.enabled?<StatusPill>测试已过期</StatusPill>:null}</div>
                    <div className="wb-state">{user.bannedAt?<StatusPill tone="danger">已封禁</StatusPill>:user.isOnline?<StatusPill tone="success">在线</StatusPill>:<StatusPill>正常</StatusPill>}</div>
                    <div className="wb-totals">
                      <Link to={'/admin/novels?search='+encodeURIComponent(user.nickname)}>{user.novelCount} 部作品</Link>
                      <Link to={'/admin/posts?search='+encodeURIComponent(user.nickname)}>{user.postCount} 条帖子</Link>
                    </div>
                    <div className="wb-when">{formatDateTime(user.lastActiveAt)}<small>注册于 {formatDateTime(user.createdAt)}</small></div>
                    <div className="wb-more"><AdminActions subject={user.nickname}>
                      <Link to={'/admin/credits?search='+encodeURIComponent(user.id)}>查看额度</Link>
                      <Link to={inkAccountLink(user.id)}>小墨管理</Link>
                      {renderUserActions(user)}
                    </AdminActions></div>
                  </li>)}
                </ul>
              </div>
              <AdminPager
                pagination={data.pagination}
                page={page}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={handlePageSizeChange}
              />
            </>
          ) : null}
        </AdminPanelState>
      </AdminCard>

      {identityUser?<AdminUserIdentityDialog key={identityUser.id} user={identityUser} adminId={admin?.id ?? ""} isSuperAdmin={Boolean(admin?.isSuperAdmin)} onClose={()=>setIdentityUser(null)} onSaved={()=>{invalidate();setIdentityUser(null);toast.success("身份已更新")}}/>:null}
      <AdminConfirmDialog
        open={pendingReset !== null}
        title="重置用户密码"
        description={
          pendingReset ? (
            <>
              将为 <span className="font-medium text-[var(--text-primary)]">{pendingReset.nickname}</span>{' '}
              生成一个新的临时密码并覆盖旧密码，请通过安全渠道交付给用户。
            </>
          ) : null
        }
        confirmLabel="生成临时密码"
        loading={resetMutation.isPending}
        onCancel={() => setPendingReset(null)}
        onConfirm={() => pendingReset && resetMutation.mutate(pendingReset.id)}
      />

      <AdminConfirmDialog
        open={tempPassword !== null}
        tone="primary"
        title="临时密码已生成"
        description={
          <div>
            <p>请通过安全渠道交付给用户，登录后建议用户尽快修改：</p>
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
