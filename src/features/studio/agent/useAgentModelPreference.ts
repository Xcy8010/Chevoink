import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/app/api-client'
import type { AgentStreamEvent, CreditModelOption, CreditModelTier, CustomModelView, ModelReasoningEffort } from '../../../../shared/contracts/index.js'
import type { ModelAssignmentsPayload } from '../../../../shared/contracts/agent-model-assignments.js'
import { useAgentStore } from './agentStore'
import { useAgentWindowConfiguration } from './useAgentWindowConfiguration'

type ModelChoice = { modelTier: CreditModelTier; customModelId?: string | null; reasoningEffort?: ModelReasoningEffort }
type ConfigurationEvent = Extract<AgentStreamEvent, { type: 'run.configuration' }>
type ComposerModelCatalog = {
  builtIn?: readonly CreditModelOption[]
  custom?: readonly CustomModelView[]
}

export function resolveComposerModelEffort(preferred: ModelReasoningEffort | undefined, configuredModel: boolean,
  saved: ModelReasoningEffort | undefined, capability?: { reasoningEfforts: readonly ModelReasoningEffort[]; defaultReasoningEffort?: ModelReasoningEffort }): ModelReasoningEffort {
  if (preferred && (!capability || capability.reasoningEfforts.includes(preferred))) return preferred
  if (!configuredModel && saved && capability?.reasoningEfforts.includes(saved)) return saved
  return capability?.defaultReasoningEffort ?? 'high'
}

export function useAgentModelPreference(novelId: string, sessionId: string | null, draftScope = '', catalog?: ComposerModelCatalog) {
  const queryClient = useQueryClient()
  const windowConfiguration = useAgentWindowConfiguration(novelId, sessionId, draftScope)
  const scope = `${novelId}:${sessionId ?? `draft:${draftScope}`}`
  const [efforts, setEfforts] = useState<Record<string, Record<string, ModelReasoningEffort>>>({})
  const seenConfiguration = useRef<{ runId: string; seq: number } | null>(null)
  const assignments = useQuery({
    queryKey: ['agent', 'model-assignments', `novel:${novelId}`, scope],
    queryFn: () => requestJson<ModelAssignmentsPayload>(`/api/agent/model-assignments?novelId=${encodeURIComponent(novelId)}`),
    enabled: Boolean(novelId), retry: false,
  })
  const inherited = assignments.data?.effective.main?.selection
  const recent = !sessionId || windowConfiguration.source === 'default' ? assignments.data?.recentModel : null
  const configured = windowConfiguration.configuration.model
  const selected = configured ?? recent ?? inherited
  const available = catalog?.builtIn?.filter(model => model.available)
  const platformDefault = available?.find(model => model.selectedByDefault) ?? available?.[0]
  const missing = selected?.modelTier === 'custom'
    ? catalog?.custom !== undefined && !catalog.custom.some(model => model.id === selected.customModelId && model.enabled && model.apiKeyConfigured)
    : Boolean(selected && available && !available.some(model => model.tier === selected.modelTier))
  const fallback = !selected || missing
  const choice: ModelChoice = !fallback && selected ? selected : { modelTier: platformDefault?.tier ?? 'speed' }
  const explicit = Boolean(configured && !missing)
  const inheritMain = Boolean(!fallback && !configured && !recent && inherited)
  const sendModelExplicit = explicit || Boolean(recent) || missing
  const unavailable = Boolean(catalog?.builtIn && fallback && !platformDefault)
  const catalogPending = Boolean(catalog && (selected?.modelTier === 'custom' && !catalog.custom
    || (selected?.modelTier !== 'custom' || missing) && !catalog.builtIn))
  const choiceRef = useRef({ scope, choice })
  choiceRef.current = { scope, choice }
  const modelKey = choice.modelTier === 'custom' ? `custom:${choice.customModelId ?? ''}` : `tier:${choice.modelTier}`
  // Preserve a pending pick through navigation and reload. Live input never consumes it.
  const pickKey = 'chevoink:pending-model:' + scope
  const localPick = useRef<{ key: string; model: string } | null>(null)
  function rememberPick(model: string) {
    if (!sessionId) return
    localPick.current = { key: pickKey, model }
    try { sessionStorage.setItem(pickKey, model) } catch { /* In-memory choice still works. */ }
  }
  function pickedModel() {
    try { return sessionStorage.getItem(pickKey) }
    catch { return localPick.current?.key === pickKey ? localPick.current.model : null }
  }
  function acknowledgePick() {
    if (pickedModel() !== modelKey) return
    if (localPick.current?.key === pickKey) localPick.current = null
    try { sessionStorage.removeItem(pickKey) } catch { /* Storage unavailable. */ }
  }
  const effectiveReasoningSelections = choice.reasoningEffort ? { ...efforts[scope], [modelKey]: choice.reasoningEffort } : efforts[scope] ?? {}
  const saveChoice = (model: ModelChoice) => {
    if (model.modelTier === 'basic') return
    choiceRef.current = { scope, choice: model }
    void windowConfiguration.update({ model: { ...model, modelTier: model.modelTier, customModelId: model.customModelId ?? undefined } }).catch(() => {})
    return model
  }

  const selectModelTier = (tier: CreditModelTier) => {
    const id = tier === 'custom' ? choiceRef.current.choice.customModelId ?? null : null
    if (tier !== 'basic') rememberPick(tier === 'custom' ? 'custom:' + id : 'tier:' + tier)
    const selectedEffort = efforts[scope]?.[tier === 'custom' ? `custom:${id ?? ''}` : `tier:${tier}`]
    return saveChoice({ modelTier: tier, customModelId: id, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) })
  }
  const selectCustomModel = (id: string | null) => {
    if (id) rememberPick('custom:' + id)
    const selectedEffort = efforts[scope]?.[`custom:${id ?? ''}`]
    return saveChoice({ modelTier: 'custom', customModelId: id, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) })
  }
  const selectReasoningEffort = (key: string, effort: ModelReasoningEffort) => {
    setEfforts(value => ({ ...value, [scope]: { ...value[scope], [key]: effort } }))
    const selected = choiceRef.current.choice
    const selectedKey = selected.modelTier === 'custom' ? `custom:${selected.customModelId ?? ''}` : `tier:${selected.modelTier}`
    if (key === selectedKey) return saveChoice({ ...selected, reasoningEffort: effort })
  }
  const applyConfiguration = (event: ConfigurationEvent) => {
    const live = useAgentStore.getState()
    if (!sessionId || live.activeSessionId !== sessionId || live.runId !== event.runId || live.lastSeq !== event.seq) return false
    if (seenConfiguration.current?.runId === event.runId && seenConfiguration.current.seq >= event.seq) return false
    seenConfiguration.current = { runId: event.runId, seq: event.seq }
    // A run snapshot is immutable history; refresh the separately owned window preference.
    void windowConfiguration.refresh()
    void queryClient.invalidateQueries({ queryKey: ['agent', 'model-assignments'] })
    return true
  }
  const loadError = !windowConfiguration.readyForScope ? windowConfiguration.error
    : !explicit && !assignments.data && assignments.error instanceof Error ? assignments.error.message : null
  const loading = Boolean(novelId) && (windowConfiguration.loading || !explicit && assignments.isPending && !assignments.data)
  return { modelTier: choice.modelTier, customModelId: choice.customModelId ?? null, reasoningSelections: effectiveReasoningSelections,
    hasPickedModel: () => explicit && pickedModel() === modelKey, acknowledgePick,
    preferredEffort: choice.reasoningEffort, explicit, inheritMain, sendModelExplicit, unavailable, catalogPending, fallback, missing,
    importAssignment: assignments.data?.effective.import_analysis?.selection,
    loading, loadError,
    retryLoad: () => Promise.all([
      windowConfiguration.refresh(),
      queryClient.invalidateQueries({ queryKey: ['agent', 'model-assignments', `novel:${novelId}`] }),
      queryClient.invalidateQueries({ queryKey: ['credits', 'summary'] }),
      queryClient.invalidateQueries({ queryKey: ['credits', 'custom-models'] }),
    ]),
    windowConfiguration,
    selectModelTier, selectCustomModel, selectReasoningEffort, applyConfiguration }
}
