import { MembershipTag, PlanFilter } from '../components/PlanFilter'
import { UserRestrictionPanel } from '../governance/GovernanceRestrictionsView'
import AdminUserIdentityDialog from '../components/AdminUserIdentityDialog'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import { AdminRowActions } from './AdminPageControls'
import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'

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
import { AdminCard, AdminConfirmDialog, AdminPageHeader, AdminPager, AdminPanelState, StatusPill } from '../AdminLayout'
import { formatDateTime, useAdminSession } from '../admin-shared'

export default function AdminUsersPage() {
  const location = useLocation()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { admin } = useAdminSession()
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const time = useAdminUserTimeQuery()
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
        role: role || undefined,
        banned: status === 'true' ? 'true' : status === 'false' ? 'false' : undefined,
        plan:plan||undefined,
        online: status === 'online' ? 'true' : undefined,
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
      <AdminPageHeader title="用户管理" />

      {pendingBan && <UserRestrictionPanel key={pendingBan.id} user={pendingBan} onClose={() => setPendingBan(null)} onSaved={invalidate} />}
      <AdminCard>
        <div className="flex flex-wrap items-center gap-3">
          <form
            className="grid w-full gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (!time.apply()) return
              setSearch(keyword.trim())
              setPage(1)
            }}
          >
            <div className="flex w-full max-w-sm gap-2">
              <TextInput aria-label="搜索用户" value={keyword} placeholder="昵称 / 手机号 / 邮箱"
                onChange={(event) => setKeyword(event.target.value)} />
              <Button type="submit" variant="primary" disabled={!time.draftValid}>搜索</Button>
            </div>
            <AdminUserTimeFields value={time.draft} onChange={time.setDraft} />
            {!time.draftValid || !time.applied.success ? <p role="alert" className="text-sm text-[var(--color-error)]">{ADMIN_USER_TIME_ERROR}</p> : null}
            {Object.values(time.draft).some(Boolean) || Object.keys(time.applied.data ?? {}).length > 0
              ? <Button type="button" size="sm" className="justify-self-start" onClick={() => { time.clear(); setPage(1) }}>清空时间条件</Button> : null}
          </form>

          <div className="grid w-full grid-cols-3 gap-2 [&>select]:min-w-0 [&>select]:px-1.5 sm:flex sm:w-auto sm:[&>select]:px-3">
            <PlanFilter value={plan} onChange={id=>{setPlan(id);setPage(1)}}/>
            <select
              value={role}
              onChange={(event) => {
                setRole(event.target.value)
                setPage(1)
              }}
              aria-label="角色筛选" className="h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] px-3 text-sm text-[var(--text-primary)] outline-none"
            >
              <option value="">全部角色</option>
              <option value="user">用户</option>
              <option value="admin">管理</option>
            </select>
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value)
                setPage(1)
              }}
              aria-label="状态筛选" className="h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] px-3 text-sm text-[var(--text-primary)] outline-none"
            >
              <option value="">全部状态</option>
              <option value="false">正常</option>
              <option value="true">已封禁</option>
              <option value="online">在线</option>
            </select>
          </div>
        </div>
        <div className="my-4 border-t border-[var(--border-subtle)]" />
        <AdminPanelState
          state={query.isLoading ? 'loading' : query.isError ? 'error' : data && data.items.length === 0 ? 'empty' : 'ready'}
        >
          {data ? (
            <>
              {/* 手机端：卡片式列表，避免宽表格横向裁切 */}
              <ul className="space-y-2 xl:hidden" aria-label="用户列表">
                {data.items.map((user) => (
                  <li key={user.id} className="rounded-lg border border-[var(--border-default)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <Link to={`/admin/users/${user.id}`} state={{ adminReturnTo: location.pathname + location.search }} className="min-w-0 truncate text-sm font-medium hover:underline">
                        {user.nickname}<MembershipTag membership={user.membership}/>
                      </Link>
                      {user.bannedAt ? (
                        <StatusPill tone="danger">已封禁</StatusPill>
                      ) : user.isOnline ? (
                        <StatusPill tone="success">在线</StatusPill>
                      ) : (
                        <StatusPill>正常</StatusPill>
                      )}
                    </div>
                    <p className="mt-1 break-all text-xs text-[var(--text-secondary)]">{user.email ?? '未绑定邮箱'}</p>
                    <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">
                      最近活跃 {formatDateTime(user.lastActiveAt)}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">
                      作品 / 帖子 {user.novelCount} / {user.postCount} · 注册 {formatDateTime(user.createdAt)}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className="text-sm text-[var(--text-secondary)]">{user.isSuperAdmin?'超级管理员':user.role === 'admin' ? '管理员' : '用户'}</span>{user.tester?.effective||user.isSuperAdmin?<StatusPill tone="success">测试员</StatusPill>:user.tester?.enabled?<StatusPill>测试已过期</StatusPill>:null}
                      <details className="group relative ml-auto">
                        <summary aria-label={`${user.nickname}的用户操作`} className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2">
                          操作<ChevronDown size={14} aria-hidden="true" className="group-open:rotate-180" />
                        </summary>
                        <div className="absolute right-0 top-full z-10 grid min-w-max gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-default)] p-2 shadow-lg">
                          {renderUserActions(user)}
                        </div>
                      </details>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="hidden overflow-x-auto xl:block">
                <table className="admin-users-table w-full min-w-[960px] text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[var(--text-secondary)]">
                      <th className="pb-2 font-normal">用户</th>

                      <th className="pb-2 font-normal">角色</th>
                      <th className="pb-2 font-normal">状态</th>
                      <th className="pb-2 font-normal">作品 / 帖子</th>
                      <th className="pb-2 font-normal">注册时间</th>
                      <th className="pb-2 font-normal">最近活跃</th>
                      <th className="pb-2 font-normal">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((user) => (
                      <tr key={user.id} className="border-t border-[var(--border-default)]">
                        <td className="py-2.5">
                          <Link to={`/admin/users/${user.id}`} state={{ adminReturnTo: location.pathname + location.search }} className="font-medium hover:underline">
                            {user.nickname}<MembershipTag membership={user.membership}/>
                          </Link>
                          <div className="mt-0.5 max-w-64 truncate text-xs text-[var(--text-secondary)]" title={user.email ?? undefined}>
                            {user.email ?? '未绑定邮箱'}
                          </div>
                        </td>

                        <td className="py-2.5">
                          <span className="text-sm text-[var(--text-secondary)]">{user.isSuperAdmin?'超级管理员':user.role === 'admin' ? '管理员' : '用户'}</span>{user.tester?.effective||user.isSuperAdmin?<StatusPill tone="success">测试员</StatusPill>:user.tester?.enabled?<StatusPill>测试已过期</StatusPill>:null}
                        </td>
                        <td className="py-2.5">
                          {user.bannedAt ? (
                            <StatusPill tone="danger">已封禁</StatusPill>
                          ) : user.isOnline ? (
                            <StatusPill tone="success">在线</StatusPill>
                          ) : (
                            <StatusPill>正常</StatusPill>
                          )}
                        </td>
                        <td className="py-2.5 text-[var(--text-secondary)]">
                          {user.novelCount} / {user.postCount}
                        </td>
                        <td className="py-2.5 text-[var(--text-secondary)]">{formatDateTime(user.createdAt)}</td>
                        <td className="py-2.5 text-[var(--text-secondary)]">{formatDateTime(user.lastActiveAt)}</td>
                        <td className="py-2.5">
                          <AdminRowActions label="用户操作">
                            {renderUserActions(user)}
                          </AdminRowActions>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
