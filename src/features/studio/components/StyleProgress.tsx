import { styleProgressCount } from './style-display'
import type { StyleLearningView } from '../../../../shared/contracts/style-learning'

type Progress = Pick<StyleLearningView, 'processed' | 'total' | 'status' | 'pauseRequested'>


export default function StyleProgress({ job, label = '学习进度', compact }: {
  job?: Progress; label?: string; compact?: boolean
}) {
  const { processed = 0, total = 1 } = job ?? {}
  const moving = !job || ['queued', 'processing', 'analyzing'].includes(job.status)
  const single = total === 1
  const segmented = !single && total <= 12
  const count = job ? styleProgressCount(job) : undefined
  return <span className="studio-study-track" data-mode={single ? 'single' : segmented ? 'segments' : 'long'}
    data-running={moving} data-compact={compact} aria-hidden={compact} role={compact ? undefined : 'progressbar'}
    aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={single && moving ? undefined : processed}
    aria-valuetext={single && moving ? undefined : count}>
    {segmented ? Array.from({ length: total }, (_, index) =>
      <span className="studio-study-part" key={index} data-complete={index < processed}>
        {moving && index === processed && <span className="studio-study-glide"/>}
      </span>
    ) : <span className="studio-study-part">
      {processed > 0 && <span className="studio-study-fill" style={{ width: (100 * processed / total) + '%' }}/>}
      {moving && processed === 0 && <span className="studio-study-glide"/>}
    </span>}
  </span>
}
