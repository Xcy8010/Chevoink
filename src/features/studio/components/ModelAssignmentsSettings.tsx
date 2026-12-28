import { modelPriceOptionText } from '../../../../shared/model-price-format'
import { ModelActivityBadge, ModelPriceDetails, ModelPriceSummary } from './ModelPriceDetails'
import { useContext, useState } from 'react'
import { StudioSettingsFocus } from '@/features/ink-assistant/ink-link-focus'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiClientError, requestJson } from '@/app/api-client'
import { fetchCustomModels } from '@/features/account/credits-api'
import { useModelCreditSummary } from '@/features/account/use-model-prices'
import { cn } from '@/lib/utils'
import { MODEL_ASSIGNMENT_TASKS, type AgentModelSelection, type ModelAssignmentTask, type ModelAssignmentsPayload, type PatchModelAssignments } from '../../../../shared/contracts/agent-model-assignments.js'
import type { ModelReasoningEffort } from '../../../../shared/contracts/credits.js'

type ModelOption = { id: string; label: string; price?: string; planRestricted?: boolean; membershipOnly?: boolean; selection: AgentModelSelection; efforts: ModelReasoningEffort[]; vision: boolean }
type Draft = { revision: number; changes: PatchModelAssignments['assignments'] }
const effortLabels: Record<ModelReasoningEffort, string> = { none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }
const fieldClass = 'min-w-0 w-full'
function modelKey(selection: AgentModelSelection | null | undefined) { return selection ? selection.modelTier === 'custom' ? `custom:${selection.customModelId}` : selection.modelTier : '' }

export default function ModelAssignmentsSettings({ novelId, novelTitle }: { novelId?: string; novelTitle?: string }) {
  const novelScopeLabel = `当前作品（${novelTitle?.trim() || '未命名作品'}）`
  const entry = useContext(StudioSettingsFocus)
  const [scope, setScope] = useState<'global' | 'novel'>(novelId && entry !== 'global-models' ? 'novel' : 'global')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const queryClient = useQueryClient()
  const targetNovelId = scope === 'novel' ? novelId : undefined
  const owner = targetNovelId ? `novel:${targetNovelId}` : 'global'
  const queryKey = ['agent', 'model-assignments', owner]
  const assignments = useQuery({ queryKey, queryFn: () => requestJson<ModelAssignmentsPayload>(`/api/agent/model-assignments${targetNovelId ? `?novelId=${encodeURIComponent(targetNovelId)}` : ''}`), enabled: scope !== 'novel' || Boolean(novelId) })
  const models = useModelCreditSummary()
  const customModels = useQuery({ queryKey: ['credits', 'custom-models'], queryFn: fetchCustomModels, staleTime: 30_000 })
  const options: ModelOption[] = [
    ...(models.data?.models ?? []).filter(model => (model.available || model.planRestricted) && model.tier !== 'basic').map(model => ({ id: model.tier, label: model.label,
      planRestricted: model.planRestricted, membershipOnly: model.membershipOnly,
      price: modelPriceOptionText(model),
      selection: { modelTier: model.tier as AgentModelSelection['modelTier'] }, efforts: model.reasoningEfforts, vision: model.visionEnabled })),
    ...(customModels.data?.models ?? []).filter(model => model.enabled).map(model => ({ id: `custom:${model.id}`, label: model.displayName || model.modelName, price: 'BYOK', selection: { modelTier: 'custom' as const, customModelId: model.id }, efforts: model.reasoningEfforts, vision: model.visionEnabled })),
  ]
  const record = scope === 'global' ? assignments.data?.global : assignments.data?.novel
  const draft = drafts[owner]
  const busy = saving !== null
  const ready = Boolean(record && models.data && customModels.data)
  const change = (task: ModelAssignmentTask, selection: AgentModelSelection | null) => {
    if (!record) return
    setErrors(current => ({ ...current, [owner]: '' }))
    setDrafts(current => ({ ...current, [owner]: { revision: current[owner]?.revision ?? record.revision, changes: { ...current[owner]?.changes, [task]: selection } } }))
  }
  const save = async () => {
    if (!draft || busy) return
    const savedOwner = owner
    const savedKey = queryKey
    setSaving(savedOwner)
    setErrors(current => ({ ...current, [savedOwner]: '' }))
    try {
      const result = await requestJson<ModelAssignmentsPayload>('/api/agent/model-assignments', { method: 'PATCH', body: JSON.stringify({ scope, ...(targetNovelId ? { novelId: targetNovelId } : {}), expectedRevision: draft.revision, assignments: draft.changes } satisfies PatchModelAssignments) })
      queryClient.setQueryData(savedKey, result)
      setDrafts(current => { const next = { ...current }; delete next[savedOwner]; return next })
      void queryClient.invalidateQueries({ queryKey: ['agent', 'model-assignments'] })
    } catch (error) {
      const message = error instanceof Error ? error.message : '模型设置保存失败。'
      setErrors(current => ({ ...current, [savedOwner]: message }))
      if (error instanceof ApiClientError && error.status === 409) {
        const refreshed = await queryClient.fetchQuery<ModelAssignmentsPayload>({ queryKey: savedKey, queryFn: () => requestJson<ModelAssignmentsPayload>(`/api/agent/model-assignments${targetNovelId ? `?novelId=${encodeURIComponent(targetNovelId)}` : ''}`), staleTime: 0 }).catch(() => null)
        const latest = scope === 'global' ? refreshed?.global : refreshed?.novel
        if (latest) setDrafts(current => current[savedOwner] ? { ...current, [savedOwner]: { ...current[savedOwner], revision: latest.revision } } : current)
      }
    } finally { setSaving(null) }
  }
  const error = errors[owner] || (assignments.error instanceof Error ? assignments.error.message : '') || (models.error instanceof Error ? models.error.message : '') || (customModels.error instanceof Error ? customModels.error.message : '')
  const row = (task: typeof MODEL_ASSIGNMENT_TASKS[number]) => {
    if (task.key === 'quality' || task.key === 'continuity' || task.key === 'creative_critique') return <div key={task.key}
      className="studio-settings-model-row grid min-h-14 gap-2 py-3 sm:grid-cols-[140px_minmax(0,1fr)] sm:items-center">
      <span className="text-sm font-medium">{task.label}</span>
      <span className="text-sm text-[var(--text-secondary)]">跟随对话中当前选择的模型与 Credits 倍率</span>
    </div>
    const selection = draft && Object.prototype.hasOwnProperty.call(draft.changes, task.key) ? draft.changes[task.key] : record?.assignments[task.key]
    const value = modelKey(selection)
    const choices = task.kind === 'vision' ? options.filter(option => option.vision) : options
    const selected = choices.find(option => option.id === value)
    const inherited = scope === 'novel' ? assignments.data?.global.assignments[task.key] : undefined
    const inheritedLabel = inherited ? options.find(option => option.id === modelKey(inherited))?.label : undefined
    return <div key={task.key} className="studio-settings-model-row grid min-h-14 grid-cols-[minmax(0,1fr)_96px] gap-2 py-3 sm:grid-cols-[140px_minmax(0,1fr)_112px] sm:items-center">
      <span className="col-span-2 text-sm font-medium sm:col-span-1">{task.label}</span>
      <select aria-label={`${task.label}模型`} className={fieldClass} value={value} disabled={!ready || busy} onChange={event => { const chosen = choices.find(option => option.id === event.target.value); change(task.key, chosen ? { ...chosen.selection } : null) }}>
        <option value="">{inheritedLabel ? `跟随全局 · ${inheritedLabel}` : '跟随默认模型'}</option>
        {value && !selected ? <option value={value} disabled>模型不可用</option> : null}
        {choices.map(option => <option key={option.id} value={option.id} disabled={option.planRestricted}>{option.label}{option.price ? ` · ${option.price}` : ''}{option.planRestricted ? ' 🔒' : ''}{option.membershipOnly ? ' · 仅限会员' : ''}</option>)}
      </select>
      <select aria-label={`${task.label}推理强度`} className={fieldClass} value={selection?.reasoningEffort ?? ''} disabled={!ready || busy || !selected || selected.planRestricted} onChange={event => { if (selection) change(task.key, { ...selection, ...(event.target.value ? { reasoningEffort: event.target.value as ModelReasoningEffort } : { reasoningEffort: undefined }) }) }}>
        <option value="">默认</option>
        {(selected?.efforts ?? []).map(effort => <option key={effort} value={effort}>{effortLabels[effort]}</option>)}
      </select>
    </div>
  }
  return <div className="space-y-5">
    <div className="inline-flex max-w-full gap-1 rounded-lg bg-[var(--surface-muted)] p-1" role="group" aria-label="模型设置作用域">
      {(['global', 'novel'] as const).filter(item => item !== 'novel' || Boolean(novelId)).map(item => <button key={item} type="button" disabled={busy} aria-pressed={scope === item} title={item === 'novel' ? novelScopeLabel : undefined} onClick={() => setScope(item)} className={cn('rounded-md px-4 py-2 text-sm', item === 'global' ? 'shrink-0' : 'min-w-0 truncate', scope === item ? 'bg-[var(--surface-default)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>{item === 'global' ? '全局' : novelScopeLabel}</button>)}
    </div>
    {error ? <p role="alert" className="text-sm text-rose-500">{error}</p> : null}
    {assignments.isPending ? <p role="status" className="text-sm text-[var(--text-secondary)]">加载中…</p> : null}
    <details className="studio-settings-card studio-settings-scroll-card"><summary className="cursor-pointer py-3 text-sm">内置模型说明</summary><div className="space-y-1 pb-3">{(models.data?.models ?? []).filter(model => model.available || model.planRestricted).map(model => <ModelPriceDetails key={model.tier} model={model} className={cn('rounded-lg px-3 py-2 hover:bg-[var(--surface-muted)]', model.planRestricted && 'text-[var(--text-tertiary)]')}><span tabIndex={model.planRestricted ? undefined : 0} className="flex items-center justify-between gap-3 text-sm"><span className="flex flex-wrap items-center gap-1.5">{model.label}<ModelActivityBadge model={model} /></span><ModelPriceSummary model={model} /></span></ModelPriceDetails>)}</div></details>
    <div className="studio-settings-card">{MODEL_ASSIGNMENT_TASKS.slice(0, 6).map(row)}</div>
    <details className="studio-settings-card"><summary className="cursor-pointer py-3 text-sm">其它工具</summary><div>{MODEL_ASSIGNMENT_TASKS.slice(6).map(row)}</div></details>
    <button type="button" className="studio-settings-button" disabled={!ready || !draft || busy} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
  </div>
}
