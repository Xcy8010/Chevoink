import { useId, useState } from 'react'
import { createPortal } from 'react-dom'

import Button from '@/components/ui/Button'
import { ApiClientError } from '@/app/api-client'
import { adminCreditBatchActionSchema, adminCreditBatchConfirmation, type AdminCreditBatchAction,
  type AdminCreditBatchPreview, type AdminCreditBatchProgress, type AdminCreditBatchSelection } from '../../../../shared/contracts/admin-credit-batch'
import { adminCreditEmailReasons } from '../../../../shared/contracts/credit-email'
import { confirmAdminCreditBatch, previewAdminCreditBatch } from '../api'
import { useAdminDialog } from '../admin-dialog'
import { formatAdminCredits, parseAdminCreditAmount } from '../admin-credit-format'
import AdminDangerActionDialog, { type AdminDangerPayload } from './AdminDangerActionDialog'
import { adminCreditBatchActionTitle, runAdminCreditBatch } from '../admin-credit-batch-runner'
import TextInput from './AdminTextInput'

export type CreditBatchDraft = { kind: 'reset'; mode: 'regular' | 'restart' }
  | Extract<AdminCreditBatchAction, { kind: 'pause' }> | { kind: 'adjust' | 'grant' }
const adjustmentModes = { add: '赠送 Credits', subtract: '减少 Credits', set: '覆盖奖励余额' } as const
const inputClass = 'mt-2 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] p-2 text-sm'

function actionDescription(action: AdminCreditBatchAction, formal: boolean) {
  switch (action.kind) {
    case 'adjust': return `每人${adjustmentModes[action.mode]} ${formatAdminCredits(action.amountMilli / 1000)}。余额已变化或额度不足的用户将跳过。原因：${action.reason ?? adminCreditEmailReasons.bonus}`
    case 'grant': {
      const expiry = action.validity === 'month' ? '1 个月' : action.validity + ' 日'
      return `每人 ${action.quantity} 张，确认发放 ${expiry}后到期。原因：${action.reason ?? adminCreditEmailReasons.grant}`
    }
    case 'reset': return `${resetExplanation(action.mode, formal)} 原因：${action.reason ?? adminCreditEmailReasons.reset}`
    case 'pause': return action.paused ? '暂停模型调用权限，当前任务会停止。' : '恢复模型调用权限，余额保持原样。'
  }
}

function resetExplanation(mode: 'regular' | 'restart', formal: boolean) {
  if (mode === 'restart') return '恢复套餐额度，从执行时开始一个完整新周期。当前运行的任务会停止。'
  if (formal) return '恢复本期套餐额度，保留原重置时间。当前运行的任务会停止。'
  return '清零本期每日已用额度。当前运行的任务会停止。'
}

export default function AdminCreditBatchDialog({ selection, draft, formal, recipientName, onClose, onApplied }: {
  selection: AdminCreditBatchSelection
  draft: CreditBatchDraft
  formal: boolean
  recipientName?: string
  onClose: () => void
  onApplied: (progress: AdminCreditBatchProgress) => void
}) {
  const [mode, setMode] = useState<keyof typeof adjustmentModes>('add')
  const [amount, setAmount] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [expiry, setExpiry] = useState('7')
  const [customDays, setCustomDays] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [prepared, setPrepared] = useState<(AdminCreditBatchPreview & { action: AdminCreditBatchAction }) | null>(null)
  const [progress, setProgress] = useState<AdminCreditBatchProgress | null>(null)
  const titleId = useId()
  const dialogRef = useAdminDialog<HTMLElement>(!prepared, () => { if (!preparing) onClose() })
  const title = recipientName ? `${adminCreditBatchActionTitle(draft)} · ${recipientName}` : adminCreditBatchActionTitle(draft)
  const validity = expiry === 'month' ? 'month' : Number(expiry === 'custom' ? customDays : expiry)
  const action = adminCreditBatchActionSchema.safeParse(
    draft.kind === 'adjust' ? { kind: 'adjust', mode, amountMilli: parseAdminCreditAmount(amount), reason, notifyReason: true } :
      draft.kind === 'grant' ? { kind: 'grant', quantity: Number(quantity),
        validity, reason, notifyReason: true } :
        draft.kind === 'reset' ? { ...draft, reason, notifyReason: true } : draft,
  )
  const prepare = async () => {
    if (preparing || !action.success) return
    setPreparing(true)
    setError('')
    try {
      setPrepared({ ...await previewAdminCreditBatch(selection, action.data), action: action.data })
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : '无法预览，请重试。')
    } finally {
      setPreparing(false)
    }
  }
  const submit = async (payload: AdminDangerPayload) => {
    if (!prepared) return
    await confirmAdminCreditBatch(prepared.id, payload)
    onApplied(await runAdminCreditBatch(prepared.id, setProgress))
  }
  if (prepared) return <AdminDangerActionDialog open title={`${title} · ${prepared.targetCount} 位用户`}
    description={`${actionDescription(prepared.action, formal)}${progress ? ` 已处理 ${progress.processed} / ${progress.targetCount} 位。` : ''}`}
    confirmation={adminCreditBatchConfirmation} onConfirm={submit} onClose={onClose} />

  return createPortal(<div className="admin-portal fixed inset-0 z-[160] flex items-center justify-center overflow-y-auto bg-black/35 p-4 backdrop-blur-[2px]">
    <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className="admin-dialog-sheet my-auto w-full max-w-lg rounded-2xl border border-[var(--border-default)] bg-[var(--surface-default)] p-6 shadow-xl">
      <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
      <form className="mt-4 space-y-4" onSubmit={event => { event.preventDefault(); void prepare() }}>
        {draft.kind === 'adjust' ? <>
          <label className="block text-sm font-medium">调整方式<select className={inputClass} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
            {Object.entries(adjustmentModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label className="block text-sm font-medium">{mode === 'set' ? '每人目标奖励余额' : '每人调整数量'}
            <TextInput className="mt-2" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.000" />
          </label>
        </> : null}
        {draft.kind === 'grant' ? <>
          <label className="block text-sm font-medium">每人张数
            <TextInput className="mt-2" type="number" min={1} max={100} step={1} value={quantity} onChange={event => setQuantity(event.target.value)} />
          </label>
          <label className="block text-sm font-medium">有效期
            <select aria-label="有效期" className={inputClass} value={expiry} onChange={event => setExpiry(event.target.value)}>
              <option value="7">7 日后到期</option>
              <option value="14">14 日后到期</option>
              <option value="month">1 个月后到期</option>
              <option value="custom">自定义天数</option>
            </select>
          </label>
          {expiry === 'custom' && <label className="block text-sm font-medium">几天后到期
            <TextInput className="mt-2" type="number" required min={1} max={36500} step={1}
              placeholder="请输入天数" value={customDays} onChange={event => setCustomDays(event.target.value)} />
          </label>}
          <p className="text-xs text-[var(--text-secondary)]">从最终确认发放时起算，到期日的同一时刻失效。</p>
        </> : null}
        {draft.kind === 'reset' ? <p className="text-sm text-[var(--text-secondary)]">{resetExplanation(draft.mode, formal)}</p> : null}
        {draft.kind !== 'pause' ? <label className="block text-sm font-medium">原因
          <textarea maxLength={500} rows={3} value={reason} onChange={event => setReason(event.target.value)}
            className={inputClass} placeholder="选填，填写后会显示在通知邮件中" />
        </label> : action.success ? <p className="text-sm text-[var(--text-secondary)]">{actionDescription(action.data, formal)}</p> : null}
        {error ? <p role="alert" className="text-sm text-[var(--color-error)]">{error}</p> : null}
        <div className="flex justify-end gap-2"><Button type="button" disabled={preparing} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={!action.success || preparing}>{preparing ? '正在生成预览' : '预览并确认'}</Button>
        </div>
      </form>
    </section>
  </div>, document.body)
}
