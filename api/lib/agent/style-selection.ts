import { z } from 'zod'
import { formatAgentQuestionOption } from '../../../shared/contracts/agent-events.js'
import { createHash } from 'node:crypto'

// Only admission and successful tool reduction produce these markers.
// Native provider messages and ask_user parameters cannot supply them.
const id = z.string().min(1).max(64)
export const styleCandidateSchema = z.object({
  novelId: id, selectedId: id, revision: z.number().int().nonnegative(), name: z.string().min(1).max(160),
  activeId: id.optional(), activeName: z.string().optional(), activeVersion: z.string().optional(),
  version: z.string().optional(),
}).strict()
export const styleSelectionSchema = z.object({
  candidate: styleCandidateSchema, sourceId: id, answerOperationId: id.optional(),
}).strict()
export type StyleCandidate = z.infer<typeof styleCandidateSchema>
export type StyleSelection = z.infer<typeof styleSelectionSchema>
export const styleReceipt = z.object({ toolResult: z.object({ styleCandidate: styleCandidateSchema }) })

export function styleQuestion(candidate: StyleCandidate) {
  const { activeName, name } = candidate
  const question = activeName
    ? '本作品只能启用一份文笔。保留「' + activeName + '」，还是停用它并改用「' + name + '」？'
    : '「' + name + '」已保存至私有文笔库。要在本作品启用吗？'
  return { question, options: [
    { label: activeName ? '保留现有文笔' : '只保存，暂不启用' },
    { label: '使用新文笔', detail: name },
  ] }
}

export function selectedStyleAnswer(candidate: StyleCandidate, answer?: string) {
  const target = styleQuestion(candidate).options[1]
  return answer === formatAgentQuestionOption(target)
}

export function styleFollowup(action: string, operationId: string, receipt: unknown, source?: StyleSelection) {
  if (action === 'style_create') {
    const candidate = styleReceipt.safeParse(receipt).data?.toolResult.styleCandidate
    if (candidate) return styleSelectionTurn({ candidate, sourceId: operationId })
  }
  if (action === 'ask_user' && source && !source.answerOperationId) {
    const display = z.object({ toolResult: z.object({ display: z.object({ kind: z.literal('question'), answer: z.string() }) }) })
      .safeParse(receipt).data?.toolResult.display
    if (selectedStyleAnswer(source.candidate, display?.answer)) return styleSelectionTurn({ ...source, answerOperationId: operationId })
  }
}

// No JSON field can convey this authority. Only local generation or a verified
// private frame proof can attach it to an active turn.
const selections = new WeakMap<object, StyleSelection>()
export function localStyleSelection(turn: unknown) {
  return turn && typeof turn === 'object' ? selections.get(turn) : undefined
}

// Used only for proof lookup and rendering local history as observations.
// A provider-supplied call ID never grants access to a selection.
export function styleCallIdentity(call?: { id: string; name: string }) {
  return call?.name === 'ask_user' && /^style_[a-f0-9]{32}$/.test(call.id)
    || call?.name === 'style_apply' && /^apply_[a-f0-9]{32}$/.test(call.id)
}

export function styleSelectionTurn(input: StyleSelection) {
  const styleSelection = styleSelectionSchema.parse(input)
  const { candidate, sourceId, answerOperationId } = styleSelection
  const key = createHash('sha256').update(JSON.stringify([sourceId, answerOperationId, candidate.selectedId])).digest('hex').slice(0, 32)
  const turn = { role: 'assistant' as const, content: null, toolCalls: [
    answerOperationId
      ? { id: 'apply_' + key, name: 'style_apply', arguments: JSON.stringify({ name: candidate.name, selectedId: candidate.selectedId }) }
      : { id: 'style_' + key, name: 'ask_user', arguments: JSON.stringify(styleQuestion(candidate)) },
  ] }
  selections.set(turn, styleSelection)
  return turn
}
