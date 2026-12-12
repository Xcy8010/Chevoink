import { useDevice } from '@/components/layout/device-context'
import { Skeleton } from '@/components/ui/Skeleton'

function Actions({ mobile = false }: { mobile?: boolean }) {
  return (
    <div className={mobile ? 'flex gap-2' : 'flex gap-3 pt-1'}>
      <Skeleton className="h-11 flex-1 rounded-full" />
      {!mobile && <Skeleton className="h-11 flex-1 rounded-full" />}
      <Skeleton className="h-11 flex-1 rounded-full" />
      <Skeleton className="size-11 rounded-full" />
    </div>
  )
}

function BookInfo({ mobile = false }: { mobile?: boolean }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {['w-[86px]', 'w-[76px]', 'w-[92px]', 'w-16', 'w-16'].map((width, i) => (
          <div key={i} className="flex h-5 items-center"><Skeleton className={`h-3 ${width}`} /></div>
        ))}
      </div>
      <div>
        <div className="space-y-4 py-2">
          <Skeleton className="h-3" />
          <Skeleton className="h-3" />
          <Skeleton className="h-3 w-4/5" />
        </div>
        <div className={mobile ? 'mt-1 flex h-5 items-center' : 'mt-1 flex h-[22px] items-center'}><Skeleton className="h-3 w-14" /></div>
      </div>
      <div className={mobile ? '!mt-3 flex gap-2' : 'flex gap-2'}>
        {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-6 w-12 rounded-full" />)}
      </div>
    </>
  )
}

function Directory({ mobile = false, desktop = false }: { mobile?: boolean; desktop?: boolean }) {
  return (
    <div>
      <div className="flex h-[39px] items-center gap-6 border-b border-[var(--border-subtle)] pb-2">
        <Skeleton className="h-4 w-14" /><Skeleton className="h-4 w-12" /><Skeleton className="h-4 w-20" />
      </div>
      <div className="flex items-center justify-between pb-2 pt-5">
        <Skeleton className="h-4 w-28" /><Skeleton className="h-8 w-[70px] rounded-full" />
      </div>
      <div className="flex h-[34px] items-center border-y border-[var(--border-subtle)] px-1">
        <Skeleton className="h-3 w-32" />
      </div>
      {['w-1/5', 'w-1/4', 'w-1/6', 'w-1/3', 'w-1/4', 'w-1/5'].map((width, i) => (
        <div key={i} className={`flex items-center gap-3 border-b border-[var(--border-subtle)] ${desktop ? 'h-12' : mobile ? 'h-[61px]' : 'h-[65px]'}`}>
          <Skeleton className="ml-4 h-3 w-3" />
          <div className={width}>
            <Skeleton className="h-3.5" />
            {!desktop && <Skeleton className="mt-2 h-2.5 w-12" />}
          </div>
          <Skeleton className={desktop ? 'ml-auto h-3 w-24' : 'ml-auto h-3 w-4'} />
        </div>
      ))}
    </div>
  )
}

function AuthorAside() {
  return (
    <aside className="rounded-[var(--radius-xl)] border border-[var(--border-subtle)] px-5 py-4">
      <div className="flex items-center gap-3 pb-5">
        <Skeleton className="size-11 rounded-full" />
        <div className="space-y-2"><Skeleton className="h-3.5 w-16" /><Skeleton className="h-3 w-20" /></div>
        <Skeleton className="ml-auto h-8 w-12 rounded-full" />
      </div>
      <div className="space-y-4 border-y border-[var(--border-subtle)] py-6">
        <Skeleton className="h-4 w-16" />
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="flex justify-between"><Skeleton className="h-3.5 w-14" /><Skeleton className="h-3.5 w-20" /></div>
        ))}
      </div>
      <Skeleton className="mt-6 h-4 w-16" />
      {[0, 1, 2, 3].map(i => (
        <div key={i} className="mt-3 flex gap-3 p-2">
          <Skeleton className="aspect-[3/4] w-12 shrink-0 self-start rounded-md" />
          <div className="h-[82px] flex-1 space-y-2 pt-1">
            <Skeleton className="h-3.5 w-2/3" /><Skeleton className="h-2.5 w-1/3" />
            <Skeleton className="h-2.5" /><Skeleton className="h-2.5 w-4/5" />
          </div>
        </div>
      ))}
    </aside>
  )
}

// Both the route chunk and the data request use the same device and geometry as the detail page.
export default function NovelDetailSkeleton() {
  const { device } = useDevice()
  const desktop = device === 'desktop'
  const mobile = device === 'mobile'
  return (
    <div data-route-loading aria-busy="true" aria-label="作品详情加载中"
      className={mobile ? 'pb-40' : desktop ? 'grid items-start gap-10 pb-10 pt-2 xl:grid-cols-[minmax(0,1fr)_296px]' : 'pb-8 pt-2'}>
      {mobile ? (
        <>
          <div className="mb-2 flex h-7 items-center"><Skeleton className="h-3 w-12" /></div>
          <div className="-mx-4 flex items-center gap-4 bg-[var(--app-bg)] pb-5 pl-5 pr-4 pt-6">
            <Skeleton className="aspect-[20/27] w-[108px] shrink-0 rounded-[10px]" />
            <div className="flex-1 space-y-4">
              <Skeleton className="h-5 w-4/5" /><Skeleton className="h-8 w-24 rounded-full" /><Skeleton className="h-3 w-20" />
            </div>
          </div>
          <div className="mt-4 space-y-5"><BookInfo mobile /><Directory mobile /></div>
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--surface-default)] px-4 pb-[calc(10px+var(--bottom-bar-inset))] pt-2.5">
            <Actions mobile />
          </div>
        </>
      ) : (
        <div className="min-w-0">
          <div className={desktop ? 'flex gap-8' : 'flex gap-6'}>
            <Skeleton className={`aspect-[20/27] shrink-0 self-start rounded-[var(--radius-lg)] ${desktop ? 'w-[190px]' : 'w-[168px]'}`} />
            <div className="min-w-0 flex-1 space-y-4">
              <div>
                <div className={desktop ? 'flex h-[38px] items-center' : 'flex h-[30px] items-center'}>
                  <Skeleton className={desktop ? 'h-7 w-3/5' : 'h-6 w-3/5'} />
                </div>
                <div className={desktop ? 'mt-2.5 flex h-5 items-center' : 'mt-2 flex h-5 items-center'}>
                  <Skeleton className="h-3 w-48 max-w-full" />
                </div>
              </div>
              <BookInfo />
              <Actions />
            </div>
          </div>
          <div className={desktop ? 'mt-10' : 'mt-8'}><Directory desktop={desktop} /></div>
        </div>
      )}
      {desktop && <AuthorAside />}
    </div>
  )
}
