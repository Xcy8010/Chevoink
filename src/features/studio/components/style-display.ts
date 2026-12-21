import type { StyleLearningWorkspace, StyleLearningView } from '../../../../shared/contracts/style-learning'

export function currentStyleName({ samples, jobs, applied, otherStyles }: StyleLearningWorkspace) {
  const active = jobs.find(job => job.enabled)
  return applied?.title ?? otherStyles?.find(item => item.enabled)?.name ?? samples.find(sample => sample.id === active?.profileId)?.name
}

export function styleProgressCount({processed, total, merge}: Pick<StyleLearningView,'processed'|'total'|'merge'>) {
  return '已完成 ' + processed + ' / ' + total + (merge?' 组':' 段')
}
