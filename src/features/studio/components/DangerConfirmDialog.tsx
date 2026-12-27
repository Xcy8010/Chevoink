import { useEffect, useState } from 'react'
import TextInput from '@/components/ui/TextInput'
import ConfirmDialog from './ConfirmDialog'

type DangerConfirmDialogProps = {
  open: boolean
  title: string
  description: string
  /** 需要作者逐字输入的确认文本；为空则不要求输入 */
  children?: React.ReactNode
  requiredText?: string
  /** 输入框上方的提示语，默认按 requiredText 自动生成 */
  requiredHint?: string
  /** 补充说明：列出这次操作会连带清掉什么 */
  bullets?: string[]
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function DangerConfirmDialog({
  open, title, description, children, requiredText, requiredHint, bullets, confirmLabel = '确认删除', cancelLabel = '取消',
  tone = 'danger', busy = false, onConfirm, onCancel,
}: DangerConfirmDialogProps) {
  const [value, setValue] = useState('')
  useEffect(() => { if (open) setValue('') }, [open])
  const matched = !requiredText || value.trim() === requiredText
  return <ConfirmDialog open={open} title={title} description={description} tone={tone}
    compact={tone === 'danger'} showIcon={tone !== 'danger'} focusInput={Boolean(requiredText)}
    overlayClassName="z-[200]" confirmLabel={busy ? '处理中…' : confirmLabel} cancelLabel={cancelLabel}
    busy={busy} confirmDisabled={!matched} onCancel={onCancel} onConfirm={onConfirm}>
    {bullets?.length ? <ul className="mt-3 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--text-secondary)]">
      {bullets.map(item => <li key={item} className="break-words">{item}</li>)}
    </ul> : null}
    {children}
    {requiredText && <div className="mt-4 space-y-2">
      <p className="text-sm leading-6 text-[var(--text-secondary)]">{requiredHint ?? <>请输入 <span className="font-semibold text-[var(--text-primary)]">{requiredText}</span> 以确认此操作</>}</p>
      <TextInput value={value} disabled={busy} onChange={event => setValue(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && matched && !busy) { event.preventDefault(); onConfirm() } }}
        placeholder={requiredText} aria-label={'输入' + requiredText + '以确认'} className="h-11" />
    </div>}
  </ConfirmDialog>
}
