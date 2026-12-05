import { Skeleton } from '@/components/ui/Skeleton'

export default function CommerceSkeleton({ checkout = false }: { checkout?: boolean }) {
  return (
    <div role="status" aria-label="正在加载套餐" className="mx-auto w-full max-w-7xl p-6 md:p-14">
      <Skeleton className="mx-auto mb-14 h-9 w-52" />
      <div className={'grid gap-5 ' + (checkout ? 'md:grid-cols-2' : 'md:grid-cols-3')}>
        {Array.from({ length: checkout ? 2 : 3 }, (_, i) => (
          <div key={i} className="space-y-6 rounded-3xl border border-[var(--border-subtle)] p-6">
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-11 rounded-full" />
            {[1, 2, 3, 4].map((j) => (
              <Skeleton key={j} className="h-5 w-3/4" />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
