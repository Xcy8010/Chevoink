import type { AdminCreditBatchAction, AdminCreditBatchProgress } from '../../../shared/contracts/admin-credit-batch'
import { stepAdminCreditBatch } from './api'

export async function runAdminCreditBatch(id: string, onProgress: (progress: AdminCreditBatchProgress) => void) {
  let processed = -1
  for (;;) {
    const progress = await stepAdminCreditBatch(id)
    onProgress(progress)
    if (progress.done) return progress
    if (progress.processed === processed) await new Promise(resolve => setTimeout(resolve, 300))
    processed = progress.processed
  }
}

export function adminCreditBatchActionTitle(draft: AdminCreditBatchAction | { kind: 'reset'; mode: 'regular' | 'restart' } | { kind: 'adjust' | 'grant' }) {
  switch (draft.kind) {
    case 'adjust': return '调整奖励 Credits'
    case 'grant': return '发放额度重置卡'
    case 'reset': return draft.mode === 'restart' ? '立即开启新周期' : '重置额度并保留周期'
    case 'pause': return draft.paused ? '暂停用户额度' : '恢复用户额度'
  }
}
