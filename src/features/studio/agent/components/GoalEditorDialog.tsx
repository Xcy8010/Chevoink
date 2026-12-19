import { useStudioPresence, studioInert } from '@/features/studio/components/use-studio-presence'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LoaderCircle, Save, Target, X } from 'lucide-react'

import type { AgentGoalSnapshot } from '../../../../../shared/contracts/agent-goal.js'
import { agentGoalObjectiveSchema } from '../../../../../shared/contracts/agent-goal.js'
import { useDialogFocusTrap } from '../../components/use-dialog-focus-trap'

export type GoalEditBase = Pick<AgentGoalSnapshot, 'id' | 'sessionId' | 'revision' | 'stateVersion'>

type GoalEditorDialogProps = {
  open: boolean
  goal?: AgentGoalSnapshot | null
  initialObjective?: string
  busy: boolean
  error?: string
  onClose: () => void
  onSave: (objective: string, base?: GoalEditBase) => void
}

export function GoalEditorDialog({ open, goal, initialObjective, busy, error, onClose, onSave }: GoalEditorDialogProps) {
  const [objective, setObjective] = useState('')
  const [validationError, setValidationError] = useState('')
  const [base, setBase] = useState<GoalEditBase>()
  const editIdentity = useRef<{ id?: string; sessionId?: string; initialObjective?: string } | null>(null)
  const panel = useRef<HTMLElement>(null)
  const readOnly = goal?.status === 'completed' || goal?.status === 'cancelled'
  const updating = goal?.pendingRevision != null

  useEffect(() => {
    if (!open) { editIdentity.current = null; return }
    const previous = editIdentity.current
    if (previous && previous.id === goal?.id && previous.sessionId === goal?.sessionId && previous.initialObjective === initialObjective) return
    editIdentity.current = { id: goal?.id, sessionId: goal?.sessionId, initialObjective }
    setObjective(initialObjective ?? goal?.objective ?? '')
    setBase(goal ?? undefined)
    setValidationError('')
  }, [goal, initialObjective, open])

  const { rendered, phase } = useStudioPresence(open ? true : null)
  useDialogFocusTrap({ panel, open: Boolean(rendered), onClose: () => { if (open && !busy) onClose() } })

  if (!rendered) return null

  const save = () => {
    if (updating) return
    const result = agentGoalObjectiveSchema.safeParse(objective)
    if (!result.success) { setValidationError(result.error.issues[0].message); return }
    onSave(result.data, goal && base?.revision === goal.revision ? goal : base)
  }

  return createPortal(
    <div data-studio-surface="dialog" data-phase={phase} {...studioInert(phase === 'closing')} className="studio-workspace studio-viewport-overlay fixed inset-x-0 z-[160] flex min-h-0 items-center justify-center overflow-hidden bg-[rgba(15,23,42,0.32)] px-3 py-3 backdrop-blur-[2px] sm:px-4 sm:py-6" role="presentation" onClick={onClose}>
      <section data-studio-motion-panel ref={panel} role="dialog" aria-modal="true" aria-label="编辑目标" tabIndex={-1} className="flex max-h-full min-h-0 w-full max-w-xl flex-col overflow-hidden rounded-[20px] border border-[var(--border-subtle)] bg-[var(--surface-default)] shadow-[0_28px_80px_rgba(15,23,42,0.28)]" onClick={event => event.stopPropagation()}>
        <header className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center  text-[var(--text-secondary)]"><Target aria-hidden="true" className="h-4 w-4" /></span>
          <h2 className="min-w-0 flex-1 text-sm font-semibold text-[var(--text-primary)]">{readOnly ? '目标' : goal ? '修改目标' : '新建目标'}</h2>
          <button type="button" disabled={busy} onClick={onClose} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[9px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-40" aria-label="关闭目标编辑"><X aria-hidden="true" className="h-4 w-4" /></button>
        </header>

        <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 [-webkit-overflow-scrolling:touch] sm:px-5">
          <textarea id="agent-goal-objective" aria-label="目标" value={objective} disabled={busy || readOnly} onChange={event => { setObjective(event.target.value); setValidationError('') }} className="min-h-36 w-full resize-y bg-transparent py-1 text-sm leading-6 text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-tertiary)]  disabled:opacity-60" placeholder="写下要持续完成的结果" />
          <p className="mt-1 text-right text-[10px] tabular-nums text-[var(--text-tertiary)]">{Array.from(objective).length}/12,000</p>
          {validationError || error ? <p role="alert" className="mt-3 rounded-[9px] border border-[var(--border-subtle)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]">{validationError || error}</p> : null}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
          <button type="button" disabled={busy} onClick={onClose} className="min-h-11 rounded-[9px] px-3 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 disabled:opacity-40">取消</button>
          {!readOnly ? <button type="button" disabled={busy || updating || !objective.trim()} onClick={save} className="inline-flex min-h-11 items-center gap-1.5 rounded-[9px] bg-[var(--surface-contrast)] px-3.5 text-xs font-medium text-[var(--text-contrast)] transition-opacity hover:opacity-85 focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-40" aria-label="保存目标">{busy || updating ? <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Save aria-hidden="true" className="h-3.5 w-3.5" />}{updating ? '更新中…' : busy ? '保存中…' : '保存目标'}</button> : null}
        </footer>
      </section>
    </div>,
    document.body,
  )
}

export type { GoalEditorDialogProps }
