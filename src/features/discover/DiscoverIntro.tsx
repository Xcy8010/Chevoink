import './discover-gallery.css'

export default function DiscoverIntro({ pending = false }: { pending?: boolean }) {
  return (
    <div className="discover-intro" aria-hidden={!pending} role={pending ? 'status' : undefined}
      aria-busy={pending || undefined} data-route-loading={pending || undefined}>
      <div className="discover-inscription"><span>发现好书</span><i>墨域</i></div>
      <small lang="en">Chevoink Selected Works</small>
    </div>
  )
}
