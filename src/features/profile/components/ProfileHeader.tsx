import { Link } from 'react-router-dom'
import type { MouseEvent } from 'react'
import { isWebClient } from '@/lib/web-client'
import { Camera, Settings } from 'lucide-react'

import Button from '@/components/ui/Button'
import { OwnPlanName } from '@/components/PlanName'
import Avatar from '@/features/community/components/Avatar'
import type { User } from '../../../../shared/contracts'

type ProfileStatKey = 'reading' | 'following' | 'followers' | 'likes'

type ProfileHeaderProps = {
  user: User
  coverUrl: string | null
  readingCount: number
  likesCount: number | null
  onEditProfile: (event: MouseEvent<HTMLButtonElement>) => void
  onSetCover: () => void
  onGoSettings: () => void
  onStatClick: (key: ProfileStatKey) => void
}

export default function ProfileHeader({
  user,
  coverUrl,
  readingCount,
  likesCount,
  onEditProfile,
  onSetCover,
  onGoSettings,
  onStatClick,
}: ProfileHeaderProps) {
  const stats: Array<{ key: ProfileStatKey; label: string; value: number | null }> = [
    { key: 'reading', label: '阅读', value: readingCount },
    { key: 'following', label: '关注', value: user.followingCount },
    { key: 'followers', label: '粉丝', value: user.followerCount },
    { key: 'likes', label: '获赞', value: likesCount },
  ]

  return (
    <section className="profile-header">
      {/* 封面：与上传裁剪比例保持一致的 3:1，三端都完整显示不二次裁切 */}
      <div className="profile-cover relative overflow-hidden">
        {coverUrl ? (
          <img src={coverUrl} alt="个人封面" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 bg-[var(--surface-muted)]" />
        )}
        <button
          type="button"
          onClick={onSetCover}
          className="press-feedback absolute right-3 top-3 inline-flex items-center gap-1.5 min-h-10 rounded-[var(--radius-md)] bg-black/60 px-3 text-xs font-medium text-white backdrop-blur transition-colors hover:bg-black/75"
        >
          <Camera className="h-3.5 w-3.5" />
          {coverUrl ? '更换封面' : '设置封面'}
        </button>
      </div>

      {/* 头像悬出封面下缘，操作按钮右对齐——同一行，无卡片包裹 */}
      <div className="flex items-start justify-between px-1 sm:px-2">
        <Avatar
          name={user.nickname}
          src={user.avatarUrl}
          size="lg"
          className="relative z-10 -mt-9 h-[76px] w-[76px] border-4 border-[var(--app-bg)] bg-[var(--surface-muted)] sm:-mt-12 sm:h-24 sm:w-24"
        />
        <div className="profile-header-actions">
          {isWebClient() && <Link to="/account/profile" className="profile-header-action">我的账户</Link>}
          <button
            type="button"
            onClick={onGoSettings}
            aria-label="前往设置"
            className="press-feedback profile-header-action profile-icon-action"
          >
            <Settings className="h-4 w-4" />
          </button>
          <Button variant="secondary" className="profile-header-action" size="sm" onClick={onEditProfile}>
            编辑资料
          </Button>
        </div>
      </div>

      <div className="mt-2.5 space-y-2 px-1 sm:px-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="min-w-0 break-words text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
            <OwnPlanName name={user.nickname} id={user.id} />
          </h2>
        </div>

        {user.bio && <p className="max-w-2xl break-words text-sm leading-6 text-[var(--text-secondary)]">{user.bio}</p>}

        <div role="group" aria-label="个人互动" className="profile-interactions">
          {stats.map((stat) => (
            <button
              key={stat.key}
              type="button"
              onClick={() => onStatClick(stat.key)}
              className="press-feedback whitespace-nowrap rounded-[var(--radius-md)] px-2 text-left transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
            >
              <span className="font-semibold tabular-nums text-[var(--text-primary)]">{stat.value ?? '—'}</span>{' '}
              {stat.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
