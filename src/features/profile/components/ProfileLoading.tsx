import { Skeleton } from '@/components/ui/Skeleton'
import '../profile-layout.css'

export function ProfileRouteSkeleton() {
  return (
    <div data-route-loading className="profile-page space-y-5 md:space-y-6" role="status" aria-busy="true" aria-label="个人中心加载中">
      <div className="profile-header">
        <Skeleton className="profile-cover rounded-none" />
        <div className="flex items-start justify-between px-1 sm:px-2">
          <Skeleton className="relative -mt-9 h-[76px] w-[76px] rounded-full border-4 border-[var(--app-bg)] sm:-mt-12 sm:h-24 sm:w-24" />
          <div className="profile-header-actions h-11 items-center">
            <Skeleton className="mr-3 h-2.5 w-12" />
            <Skeleton className="mx-2 size-4" />
            <Skeleton className="mx-2 h-2.5 w-14" />
          </div>
        </div>
        <div className="mt-2.5 space-y-2 px-1 sm:px-2">
          <div className="flex h-8 items-center sm:h-9"><Skeleton className="h-4 w-24 rounded-full" /></div>
          <div className="flex h-6 items-center"><Skeleton className="h-2.5 w-2/3 max-w-sm rounded-full" /></div>
          <div className="profile-interactions min-h-11 items-center px-2">
            {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-3 w-9" />)}
          </div>
        </div>
      </div>
      <div className="profile-summary">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex min-h-[50px] flex-col items-center justify-center gap-3 px-2 sm:items-start sm:px-4">
            <Skeleton className="h-3 w-7 rounded-full" />
            <Skeleton className="h-2 w-9 rounded-full" />
          </div>
        ))}
      </div>
      <div>
        <div className="profile-tabs">
          {['书架', '创作', '收藏', '喜欢', '已回复'].map(label => (
            <div key={label} className="profile-tab text-sm" aria-hidden>{label}</div>
          ))}
        </div>
        <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="aspect-[3/4] w-full rounded-[var(--radius-lg)]" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
