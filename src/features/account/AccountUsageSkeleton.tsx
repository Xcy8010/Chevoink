import './account-usage.css'

export function AccountUsageSkeleton({ analytics = false }: { analytics?: boolean }) {
  return <div className="membership-usage-skeleton" role="status" aria-label={analytics ? '正在加载用量分析' : '正在加载额度概览'}>
    <span className="skeleton-shimmer block h-4 w-20 rounded" />
    <span className={'skeleton-shimmer block rounded-xl ' + (analytics ? 'h-48' : 'h-24')} />
    <span className="skeleton-shimmer mt-3 block h-4 w-20 rounded" />
    <div className="grid gap-3"><span className={'skeleton-shimmer block rounded-xl '+(analytics?'h-44':'h-16')} /><span className={'skeleton-shimmer block rounded-xl '+(analytics?'h-44':'h-16')} /></div>
  </div>
}
