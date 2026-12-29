import { isHandheldUI } from '@/lib/handheld'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { OptionTooltip } from './AgentQuestionCard'
import { Info, LoaderCircle } from 'lucide-react'
import { createPrivateStyleSchema, applyPrivateStyleSchema } from '../../../../../shared/contracts/agent-style'
import { styleStudyApprovalSchema } from '../../../../../shared/contracts/style-learning'
import { approvalLabel } from '../../../../../shared/agent-approval.js'
import { useAgentStore, type PendingApproval } from '../agentStore'
import { useShortcuts, shortcutChord, shortcutLabel, shortcutAria, scopedShortcutEvent } from '../../studio-shortcuts'
import ConfirmDialog from '../../components/ConfirmDialog'
import { decisionCard, decisionRing } from './agent-decision-styles'

type AgentPermissionCardProps = {
  approval: PendingApproval
  onResolve: (approved: boolean, alwaysAllow: boolean) => Promise<void> | void
}

const once = { label: '允许一次', shortcut: 'Ctrl+Enter', approved: true, task: false }
const task = { label: '始终允许', shortcut: 'Ctrl+A+Enter', approved: true, task: true }
const deny = { label: '拒绝本次', shortcut: 'Esc', approved: false, task: false }
const choices = [once, task, deny]
const singleUse = [once, deny]

export function AgentPermissionCard(props: AgentPermissionCardProps) {
  return props.approval.toolName === 'changeset_apply' ? <ChangeSetPermissionCard {...props} /> : <StandardPermissionCard {...props} />
}

function ChangeSetPermissionCard({ approval, onResolve }: AgentPermissionCardProps) {
  const bindings = useShortcuts()
  const title = useId()
  const [confirm, setConfirm] = useState(false)
  const card = useRef<HTMLElement>(null)
  const [pending, setPending] = useState<'approve' | 'deny'>()
  const locked = useRef(false)
  const args = approval.args as { changeSetId?: unknown; selectedPatchIds?: unknown } | null
  const valid = Boolean(args && typeof args.changeSetId === 'string' && args.changeSetId.length
    && (args.selectedPatchIds === undefined || Array.isArray(args.selectedPatchIds)
      && args.selectedPatchIds.every(id => typeof id === 'string' && id.length > 0)))
  const viewChanges = useCallback(() => {
    if (!valid || locked.current) return
    setConfirm(false)
    useAgentStore.getState().requestToolNavigation('changeset_apply', approval.args)
  }, [approval.args, valid])
  const resolve = useCallback(async (approved: boolean) => {
    if (locked.current || (approved && !valid)) return
    locked.current = true
    setPending(approved ? 'approve' : 'deny')
    try { await onResolve(approved, false) }
    finally { locked.current = false; setPending(undefined); setConfirm(false) }
  }, [onResolve, valid])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = card.current
      if (!root || confirm || locked.current || event.defaultPrevented || event.repeat || event.isComposing
        || event.keyCode === 229 || !scopedShortcutEvent(event)
        || root.closest('[inert], [aria-hidden="true"]')
        || document.querySelector('[aria-modal="true"]:not([inert]), dialog[open], [role="menu"]')) return
      const target = event.target
      const focus = document.activeElement
      if (target instanceof HTMLElement && target.closest('textarea,input,select,[contenteditable="true"],[role="textbox"]')) return
      if (!(target instanceof Node && root.contains(target))
        && (!(target === window || target === document || target === document.body) || focus !== document.body)) return
      const chord = shortcutChord(event)
      if (!chord) return
      const view = chord===bindings.key('replaceView')
      const authorize = chord===bindings.key('replaceApprove')
      const deny = chord===bindings.key('replaceDeny')
      if (!view && !authorize && !deny) return
      event.preventDefault()
      // Own these shortcuts only while the active approval card owns focus.
      // In capture phase the unrelated manuscript Ctrl+Enter handler never runs.
      event.stopPropagation()
      if (deny) void resolve(false)
      else if (valid) { if (view) viewChanges(); else setConfirm(true) }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirm, resolve, valid, viewChanges, bindings])
  const rows = [
    { label: '查看替换内容', key: 'view', action: viewChanges, disabled: !valid, shortcut: bindings.key('replaceView') },
    { label: '直接授权替换', key: 'approve', action: () => setConfirm(true), disabled: !valid, shortcut: bindings.key('replaceApprove') },
    { label: '拒绝本次替换', key: 'deny', action: () => void resolve(false), disabled: false, shortcut: bindings.key('replaceDeny') },
  ] as const
  return <section ref={card} aria-labelledby={title} aria-busy={Boolean(pending)} data-agent-approval className={decisionCard}>
    <h3 id={title} className="min-w-0 break-words px-4 py-3 text-base font-semibold leading-6 text-[var(--text-primary)]">允许墨域写作助手执行本次替换？</h3>
    {!valid && <p role="alert" className="px-4 pb-2 text-sm text-[var(--text-secondary)]">暂时无法读取本次替换内容，请拒绝本次替换后重新发起。</p>}
    <div className="px-2 pb-2">
      {rows.map(option => <button key={option.key} data-decision type="button" disabled={Boolean(pending) || option.disabled}
        aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(option.shortcut)} onClick={option.action} className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium leading-5 text-[var(--text-primary)] hover:bg-[color-mix(in_srgb,var(--text-primary)_4%,transparent)] disabled:opacity-60 ${decisionRing}`}>
        {option.label}
        {pending === option.key ? <LoaderCircle aria-hidden className="ml-auto h-4 w-4 shrink-0 motion-safe:animate-spin" /> : !isHandheldUI() && option.shortcut && <kbd aria-hidden className="ml-auto inline-grid shrink-0 whitespace-nowrap h-5 min-w-7 place-items-center rounded-[5px] bg-[var(--surface-muted)] px-1 text-[10px] font-normal leading-none text-[var(--text-secondary)]">{shortcutLabel(option.shortcut)}</kbd>}
      </button>)}
    </div>
    <ConfirmDialog open={confirm} compact title="确认替换？" description="确认后，墨域写作助手将执行本次请求中的替换，其他内容不会改变。"
      confirmLabel="确认替换" cancelLabel="查看替换内容" busy={Boolean(pending)}
      onCancel={viewChanges} onDismiss={() => setConfirm(false)} onConfirm={() => void resolve(true)} overlayClassName="z-[200]" />
  </section>
}

function StandardPermissionCard({ approval, onResolve }: AgentPermissionCardProps) {
  const bindings = useShortcuts()
  const install = approval.toolName === 'skill_install_writing' ? approval.args as Record<string,unknown> : undefined
  const createStyle = approval.toolName === 'style_create' ? createPrivateStyleSchema.safeParse(approval.args).data : undefined
  const applyStyle = approval.toolName === 'style_apply' ? applyPrivateStyleSchema.safeParse(approval.args).data : undefined
  const study = approval.toolName === 'style_learn' ? styleStudyApprovalSchema.safeParse(approval.args).data : undefined
  const title = useId()
  const detailId = useId()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const tooltip = useStudioPresence(anchor)
  const closeDetail = useCallback(() => setAnchor(null), [])
  const card = useRef<HTMLElement>(null)
  const [pending, setPending] = useState<string>()
  const locked = useRef(false)
  const options = (approval.allowAlways ? choices : singleUse).map(option=>({...option,shortcut:bindings.key(option.task?'permissionAlways':option.approved?'permissionOnce':'permissionDeny')}))

  const decide = useCallback(async (option: typeof once) => {
    if (locked.current) return
    setAnchor(null)
    locked.current = true
    setPending(option.label)
    try { await onResolve(option.approved, option.task) }
    finally { locked.current = false; setPending(undefined) }
  }, [onResolve])

  useEffect(() => {
    let aHeld = false
    const release = () => { aHeld = false }
    const isA = (event: KeyboardEvent) => event.code === 'KeyA' || event.key.toLowerCase() === 'a'
    function onRelease(event: KeyboardEvent) {
      if (isA(event) || (event.key === 'Control' || event.key === 'Meta')) release()
    }
    function onKey(event: KeyboardEvent) {
      const root = card.current
      if (!root || locked.current || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || !scopedShortcutEvent(event, true)) return
      const chord = shortcutChord(event)
      const hold = bindings.key('permissionAlways')==='Ctrl+A+Enter' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && isA(event)
      if (event.repeat && !hold) return
      const authorize = Boolean(chord && chord===bindings.key('permissionOnce'))
      const always = Boolean(approval.allowAlways && chord && (chord===bindings.key('permissionAlways') || (aHeld && chord==='Ctrl+Enter' && bindings.key('permissionAlways')==='Ctrl+A+Enter')))
      const reject = Boolean(chord && chord===bindings.key('permissionDeny'))
      if (!authorize && !always && !reject && !hold && !['ArrowUp','ArrowDown','Escape'].includes(event.key)) return
      if (anchor && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeDetail()
        return
      }
      const target = event.target
      if (!(target instanceof Node && root.contains(target))) {
        if (target !== window && target !== document && target !== document.body) return
        if (document.activeElement !== document.body && !root.contains(document.activeElement)) return
        if (document.querySelector('[aria-modal="true"], dialog[open], [role="menu"]') || root.closest('[inert], [aria-hidden="true"]')) return
      }
      if (hold) {
        if (!event.repeat) aHeld = true
        if (approval.allowAlways) event.preventDefault()
        return
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-decision]'))
        const current = buttons.findIndex(button => button === document.activeElement)
        const next = event.key === 'ArrowDown' ? current + 1 : (current < 0 ? 0 : current) - 1
        buttons[(next + buttons.length) % buttons.length]?.focus({ preventScroll: true })
      } else {
        if (authorize && aHeld && !approval.allowAlways) {
          event.preventDefault()
          return
        }
        const option = reject ? deny : always ? task : authorize ? once : undefined
        if (!option) return
        void decide(option)
      }
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onRelease, true)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onRelease, true)
      window.removeEventListener('blur', release)
    }
  }, [approval.allowAlways, decide, anchor, closeDetail, bindings])

  return (
    <section ref={card} aria-labelledby={title} aria-busy={Boolean(pending)} data-agent-approval className={decisionCard}>
      <h3 id={title} className="min-w-0 break-words px-4 py-3 text-base font-semibold leading-6 text-[var(--text-primary)]">
        允许墨域写作助手<span>{approvalLabel(approval.toolName)}</span>吗？
      </h3>
      {install && typeof install.name === 'string' && typeof install.instructions === 'string' &&
        <div className="max-h-[28dvh] overflow-y-auto break-words px-4 pb-2 text-sm">
          <p className="font-medium">{install.name}</p><p>确认后在本作品启用，从下一次任务开始使用。</p>
          <p className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)]">{install.instructions}</p>
        </div>}
      {createStyle && <div className="max-h-[28dvh] space-y-1 overflow-y-auto break-words px-4 pb-2 text-sm">
        <p className="font-medium">「{createStyle.name}」保存至私有文笔库，暂不启用。</p>
        <p>不会额外发起样章学习。启用时另行选择。</p>
        {createStyle.rules.map(({ dimension, rule }, index) => <p key={index}>{dimension} · {rule}</p>)}
      </div>}
      {applyStyle && <p className="break-words px-4 pb-2 text-sm">本作品将只启用「{applyStyle.name}」。原文笔会停用，仍保留在文笔库。</p>}
      {study && <div className="space-y-1 px-4 pb-2 text-sm">
        {study.sources.map(source => <div key={source.file} className="flex gap-3">
          <span className="min-w-0 flex-1 truncate" title={source.file}>{source.file}</span>
          <span>{source.focus}</span>
        </div>)}
        <p className="text-xs leading-5 text-[var(--text-secondary)]">请确认有权使用原文。内置模型消耗额度，自定义模型由服务商计费。可在文笔库停止学习。学完时若没有在用的文笔，会自动用于本作品。</p>
      </div>}
      <div className="px-2 pb-2">
        {options.map(option => (
          <div key={option.label} className="relative flex min-h-11 items-center gap-1 rounded-lg px-2 hover:bg-[color-mix(in_srgb,var(--text-primary)_4%,transparent)] focus-within:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)]">
            <button data-decision type="button" disabled={Boolean(pending)}
              aria-description={!isHandheldUI() && option.task ? option.shortcut : undefined}
              aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(option.shortcut)}
              onClick={() => void decide(option)}
              className="min-h-11 shrink-0 text-left text-sm font-medium leading-5 text-[var(--text-primary)] after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-1 focus-visible:after:-outline-offset-1 focus-visible:after:outline-[var(--text-secondary)] disabled:opacity-60">
              {option.label}
            </button>
            {option.task && (
              <button type="button" disabled={Boolean(pending)} aria-label="查看授权范围" aria-expanded={Boolean(anchor)}
                aria-controls={anchor ? detailId : undefined} aria-describedby={anchor ? detailId : undefined}
                className={`relative z-10 inline-flex h-11 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:h-9 sm:w-7 ${anchor ? 'text-[var(--text-primary)]' : ''} ${decisionRing}`}
                onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
                <Info aria-hidden className="h-3.5 w-3.5" />
              </button>
            )}
            {pending === option.label ? <LoaderCircle aria-hidden className="ml-auto h-4 w-4 shrink-0 motion-safe:animate-spin" />
              : !isHandheldUI() && option.shortcut && <kbd aria-hidden className="pointer-events-none ml-auto inline-grid shrink-0 whitespace-nowrap h-5 min-w-7 place-items-center rounded-[5px] bg-[var(--surface-muted)] px-1 text-[10px] font-normal leading-none text-[var(--text-secondary)]">{shortcutLabel(option.shortcut)}</kbd>}
          </div>
        ))}
        {tooltip.rendered && <OptionTooltip phase={tooltip.phase} id={detailId} anchor={tooltip.rendered}
          detail={`仅限当前任务。墨域写作助手再次执行“${approvalLabel(approval.toolName)}”时不会重复询问。其他操作和新任务不受影响。`}
          onClose={closeDetail} />}
      </div>
    </section>
  )
}
