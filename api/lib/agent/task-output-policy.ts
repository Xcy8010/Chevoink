import { parseAuthorWritingRequest } from './author-writing-request.js'
import type { TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'
import { env } from '../../config/env.js'

type Route = {
  tier: string
  reasoningEffort?: string
  modelName?: string | null
  maxOutputTokens?: number
  contextWindowTokens?: number | null
}

export function agentWork(task: Pick<TaskSpec, 'intent' | 'goals' | 'writingPacing'> & {
  scope: Pick<TaskSpec['scope'], 'authorEffects'>
}) {
  const effects = task.scope.authorEffects
  if (effects?.manuscript || effects?.artifact || task.intent === 'plan' || task.intent === 'revise'
    || task.intent === 'global_transform' || task.writingPacing === 'explicit_writing') return 'creative'
  if (task.intent === 'review') return 'review'
  // Older task snapshots use 'write' for both detail plans and conversation.
  // This only sizes the request and cannot grant new tool permissions.
  if (!effects && task.intent === 'write' && task.goals.length === 1 && task.goals[0].length < 1000
    && parseAuthorWritingRequest(task.goals[0]).evidence.operations.some(op => op.accepted
      && op.polarity === 'affirmative' && ['write', 'revise', 'artifact'].includes(op.kind))) return 'creative'
  // The generic 'write' fallback also covers advice and analysis. Only short,
  // unambiguous standalone lookups qualify. A read during drafting does not.
  if (task.intent === 'write' && !effects?.structure && task.goals.length === 1
    && /^(?:你好|谢谢|在吗|收到|好的|(?:请|帮我)?(?:查看|读取|列出|打开|查询)(?:一下)?(?:第[零一二三四五六七八九十百千两0-9]+章(?:正文|摘要|细纲)?|当前章节|章节列表|作品目录|全书大纲|任务记录))[。？！!?]*$/u.test(task.goals[0].trim())) return 'simple'
  return 'normal'
}

export type AgentWork = ReturnType<typeof agentWork>

export function recoveryCap(work: AgentWork, route: Route) {
  if (route.tier === 'custom' || route.reasoningEffort !== 'high') return Infinity
  return { creative: 32768, review: 16384, simple: 4096, normal: 16384 }[work]
}

// Admission freezes this ceiling. Explicit operator limits and route limits
// remain hard caps. Never assume extra capacity on an unknown endpoint.
export function taskOutputLimit(work: AgentWork, route: Route, config = env) {
  const base = config.aiTextMaxOutputTokens
  const fallback = Math.min(base, route.maxOutputTokens ?? base)
  if (route.tier === 'custom' || route.reasoningEffort !== 'high') return fallback
  if (work === 'simple') return Math.min(4096, fallback)
  if (work === 'normal') return fallback
  const knownFlash = route.tier === 'speed' && (route.modelName ?? config.aiTextModel) === 'deepseek-flash'
  const capacity = route.maxOutputTokens ?? (knownFlash ? 32768 : base)
  const window = Math.min(route.contextWindowTokens ?? config.agentContextWindowTokens, config.agentContextWindowTokens)
  return Math.min(recoveryCap(work, route), capacity,
    config.aiTextOutputLimitExplicit ? base : Infinity, Math.max(1, Math.floor(window / 4)))
}

// Per-turn wire overrides never change the admitted model, pricing or route.
// Keep High on mixed reading/writing and open-ended author requests.
export function taskTurnBudget(work: AgentWork, route: Route, ceiling: number,
  phase: 'normal' | 'brief' | 'repair' | 'cutoff') {
  if (route.tier !== 'speed' || route.reasoningEffort !== 'high'
    || (route.modelName ?? env.aiTextModel) !== 'deepseek-flash') return { tokens: ceiling }
  if (phase === 'brief' || work === 'simple') return { tokens: Math.min(4096, ceiling), economicalTurn: true as const }
  if (phase === 'repair' || phase === 'cutoff' && work === 'creative') {
    return { tokens: Math.min(phase === 'repair' ? 16384 : 32768, ceiling), economicalTurn: true as const }
  }
  return { tokens: ceiling }
}
