import './account-usage.css'

export function AccountUsageSkeleton({ analytics = false }: { analytics?: boolean }) {
  if (!analytics) {
    return (
      <div role="status" aria-label="正在加载额度概览">
        <section className="membership-usage-section">
          <h2>当前套餐</h2>
          <div className="membership-usage-plan">
            <span className="skeleton-shimmer block h-3 w-16 rounded" />
            <span className="membership-usage-action"><span className="skeleton-shimmer block h-3 w-14 rounded" /></span>
          </div>
        </section>
        <section className="membership-usage-section">
          <h2>套餐限额</h2>
          <div className="membership-usage-limits">
            {[0, 1].map(i => (
              <div key={i} className="membership-usage-card space-y-5">
                <span className="skeleton-shimmer block h-3 w-16 rounded" />
                <span className="skeleton-shimmer block h-2 w-1/2 rounded" />
                {!i && <span className="skeleton-shimmer block h-1.5 w-full rounded-full" />}
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }
  return <div className="membership-usage-skeleton" role="status" aria-label="正在加载用量分析">
    <span className="skeleton-shimmer block h-4 w-20 rounded" />
    <span className="skeleton-shimmer block h-48 rounded-xl" />
    <span className="skeleton-shimmer mt-3 block h-4 w-20 rounded" />
    <div className="grid gap-3"><span className="skeleton-shimmer block h-44 rounded-xl" /><span className="skeleton-shimmer block h-44 rounded-xl" /></div>
  </div>
}
