import type { Prisma } from '@prisma/client'
import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'
import { assertStudioAccountAccess } from '../account-access.js'
import { applySessionToolPolicy, getAgentDefinition, getToolsForAgent, governedPolicyKey } from '../agent/agents.js'
import { applyModelAssignmentsPatch, getModelAssignments } from '../agent/model-assignments.js'
import { applyPersonalizationToolRules, hasPersonalizationSessionOverride } from '../agent/personalization-tool-policy.js'
import { readPersonalizationRules } from '../agent/personalization.js'
import { applyWindowConfiguration, getWindowConfiguration } from '../agent/window-configuration.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { owned, visible } from './catalog-access.js'
import { safeName } from './craft-plan.js'
import type { AuthorModelOffer, ModelCommand } from './author-model-request.js'

type Db = Prisma.TransactionClient
export type ModelContext = { turnId: string; novelId?: string; sessionId?: string; now: number }
export type Target = Pick<AuthorModelOffer, 'scope' | 'sessionId' | 'novelId' | 'title'>
export const changed = '设置或可用模型已变化，请重新查看后确认。这次没有修改。'

export async function modelTarget(tx: Db, owner: string, command: ModelCommand, context: ModelContext, prior?: AuthorModelOffer) {
  await assertGovernanceAllowed(owner, 'agent', tx)
  await assertStudioAccountAccess(owner, undefined, tx)
  const sessionId = prior ? prior.sessionId : context.sessionId
  if (sessionId) await tx.$queryRaw`SELECT id FROM agent_sessions WHERE id = ${sessionId} AND user_id = ${owner} FOR SHARE`
  const session = sessionId ? await tx.agentSession.findFirst({
    where: { ...visible(owner), id: sessionId, spawnedFromSessionId: null },
    select: { novelId: true, sandboxMode: true, toolPolicy: true },
  }) : null
  if (sessionId && !session) return '当前会话不可用，请在工作台重新选择。'
  const id = prior ? prior.novelId : command.bookTitle ? undefined : context.novelId ?? session?.novelId
  const title = prior ? prior.title : command.bookTitle
  // Never pick a book by recency. Without a selected book, a default-setting
  // request gets an explicitly global confirmation card.
  const scope = prior?.scope ?? command.scope ?? (id || title ? 'novel' : 'global')
  if (scope === 'session' && !session) return '请先在工作台选中需要设置的会话。'
  if (scope !== 'global' && !id && !title) return '请先指定作品或在工作台打开作品。'
  const books = scope === 'global' ? [] : await tx.novel.findMany({
    where: { ...owned(owner), id, title }, take: 2, select: { id: true, title: true },
  })
  if (books.length > 1) return '有多部同名作品，请先选中目标作品，再用“这本书”指定。'
  const novel = books[0]
  if (scope !== 'global' && (!novel || session && session.novelId !== novel.id)) return '找不到对应的作品或会话，请重新选择。'
  const policy = session?.toolPolicy
  const sandbox = session?.sandboxMode === 'read_only' || session?.sandboxMode === 'full_access' ? session.sandboxMode : 'workspace'
  const available = getToolsForAgent(getAgentDefinition('orchestrator'), 'build', resolveAgent2FeatureFlags(owner))
  const grants = applyPersonalizationToolRules(applySessionToolPolicy(available, 'build', policy, sandbox),
    'build', await readPersonalizationRules(owner, tx, 'share'), tool => hasPersonalizationSessionOverride(policy, governedPolicyKey(tool)))
  const read = grants.find(tool => tool.name === 'model_list')
  const write = grants.find(tool => tool.name === (scope === 'session' ? 'agent_configure' : 'model_assign'))
  if (!read || command.kind === 'change' && !write) return '当前工具权限不允许这项操作。'
  const target: Target = { scope, sessionId, novelId: novel?.id, title: novel?.title }
  return { target, ask: !!read.alwaysConfirm || read.permission.build === 'ask' }
}

export function subject(target: Target, command: ModelCommand) {
  const book = '《' + safeName(target.title ?? '') + '》'
  if (target.scope === 'session') return book + '当前会话的模型'
  const scope = target.scope === 'global' ? '全部作品的全局默认' : book + '的默认'
  return scope + (command.task === 'main' ? '主 Agent 模型' : '正文写作模型')
}

export async function settings(tx: Db, owner: string, target: Target, command: ModelCommand) {
  const assignments = await getModelAssignments(owner, target.novelId, tx)
  const window = target.scope === 'session' ? await getWindowConfiguration(owner, target.sessionId!, tx) : undefined
  const row = target.scope === 'novel' ? assignments.novel! : assignments.global
  const local = window ? window.configuration.model : row.assignments[command.task]
  const inherited = assignments.effective[command.task]?.selection ?? assignments.effective.main?.selection
  return {
    stored: local ?? null, effective: local ?? inherited, revision: window?.revision ?? row.revision,
    windowTitle: window?.title,
  }
}

export async function saveSetting(tx: Db, owner: string, target: Target, command: ModelCommand, expectedRevision: number,
  model: AgentModelSelection | null) {
  if (target.scope === 'session') {
    await applyWindowConfiguration(tx, owner, target.sessionId!, { expectedRevision, model })
  } else {
    const assignments = { [command.task]: model }
    await applyModelAssignmentsPatch(tx, owner, { scope: target.scope, novelId: target.novelId, expectedRevision, assignments }, assignments)
  }
  return settings(tx, owner, target, command)
}
