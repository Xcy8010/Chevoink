import type { Prisma } from '@prisma/client'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { assertStudioAccountAccess } from '../account-access.js'
import { applySessionToolPolicy, getAgentDefinition, getToolsForAgent, governedPolicyKey } from '../agent/agents.js'
import { applyPersonalizationToolRules, hasPersonalizationSessionOverride } from '../agent/personalization-tool-policy.js'
import { readPersonalizationRules } from '../agent/personalization.js'
import { assertAccess, lockNovel } from '../agent/style-access.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { DataAccessError } from '../prisma.js'
import { owned, visible } from './catalog-access.js'
import { pending, safeName, stale, type Book, type Plan, type PreparedStudy } from './craft-plan.js'
import type { CraftCommand, CraftOffer, CraftRequest } from './craft-request.js'
import { skillsPlan } from './craft-skills.js'
import { samplePlan, stylesPlan } from './craft-styles.js'
import { studyPlan } from './craft-study.js'

export { type CraftOffer, type CraftRequest } from './craft-request.js'
export { type PreparedStudy } from './craft-plan.js'
export { prepareStudy } from './craft-study.js'

type Context = { turnId: string; novelId?: string; sessionId?: string; now: number; study?: PreparedStudy }
type Receipt = { reply: InkReply; novelId?: string; offer?: CraftOffer; book?: { novelId: string; title: string }
  choice?: 'read' | 'committed'; error?: 'conflict' | 'denied' | 'unavailable' }
const restricted = '当前会话或工具设置不允许这项操作。'
const unavailable = (text: string, error: Receipt['error'] = 'unavailable'): Receipt => ({ reply: { text }, error })

function toolsFor(command: CraftCommand) {
  if (command.kind === 'sample') return { read: 'chapter_read', change: 'style_profile_extract' }
  if (command.kind === 'study') return { read: 'style_profile_get', change: 'style_learn' }
  if (command.shelf === 'skill') return { read: 'skill_catalog', change: command.kind === 'toggle' ? 'skill_enable' : undefined }
  return { read: 'style_profile_get' }
}

async function access({ tx, owner, novelId }: Book, command: CraftCommand,
  rules: Awaited<ReturnType<typeof readPersonalizationRules>>, sessionId?: string) {
  if (sessionId) await tx.$queryRaw`SELECT id FROM agent_sessions WHERE id = ${sessionId} AND user_id = ${owner} AND novel_id = ${novelId} FOR SHARE`
  const session = sessionId && await tx.agentSession.findFirst({
    where: { ...visible(owner), id: sessionId, novelId, spawnedFromSessionId: null },
    select: { toolPolicy: true, sandboxMode: true },
  }) || undefined
  if (sessionId && !session) return 'deny'
  const sandbox = session?.sandboxMode === 'read_only' || session?.sandboxMode === 'full_access' ? session.sandboxMode : 'workspace'
  const policy = session?.toolPolicy
  const tools = getToolsForAgent(getAgentDefinition('orchestrator'), 'build', resolveAgent2FeatureFlags(owner))
  const grants = applyPersonalizationToolRules(applySessionToolPolicy(tools, 'build', policy, sandbox),
    'build', rules, tool => hasPersonalizationSessionOverride(policy, governedPolicyKey(tool)))
  const { read, change } = toolsFor(command)
  const reader = grants.find(tool => tool.name === read)
  if (!reader || change && !grants.some(tool => tool.name === change)) return 'deny'
  // Changing the active style is a Studio setting, not a new extraction.
  // Apply the session's content-write ceiling as well as the consent card.
  if (command.kind === 'toggle' && command.shelf === 'style' &&
    (sandbox === 'read_only' || policy && typeof policy === 'object' && 'contentWrite' in policy && policy.contentWrite === 'deny')) return 'deny'
  if (read !== 'skill_catalog' && !await assertAccess(owner, novelId, false, tx)) return 'disabled'
  return reader.alwaysConfirm || reader.permission.build === 'ask' ? 'ask' : 'allow'
}

function preview(book: Book, command: CraftCommand): Promise<Plan> {
  if (command.kind === 'sample') return samplePlan(book, command)
  if (command.kind === 'study') return studyPlan(book, command.name)
  return command.shelf === 'skill' ? skillsPlan(book, command) : stylesPlan(book, command)
}

// Only known precondition errors that occur before any write may be converted
// to a receipt. Everything else rolls back the entire owner journal transaction.
const preconditions: Record<string, string> = {
  STYLE_SAMPLE_TOO_SHORT: '样章的有效字符不足 500 个，请补充章节。',
  STYLE_SAMPLE_TOO_LARGE: '样章合计超过 12 万字符，请减少章节。',
  STYLE_SAMPLE_CHAPTER_NOT_FOUND: stale, STYLE_NAME_TAKEN: '已有同名文笔，请换个名称。',
  STYLE_LEARNING_BUSY: '已有学习任务，请在工作台核对原任务。没有启动新的学习。',
  STYLE_LEGACY_SAMPLE: '这份文笔没有完整样章，请重新选择章节。没有发起学习。',
  STYLE_CONTEXT_TOO_SMALL: '学习需要至少 16K 上下文，请重新选择模型。没有发起学习。',
  IMPORT_SCOPE_CHANGED: stale, STYLE_PRIVATE_QUOTE: '这份文笔包含来源原文，无法跨作品启用。',
}

export async function runCraft(tx: Prisma.TransactionClient, owner: string, request: CraftRequest, context: Context): Promise<Receipt> {
  const prior = request.kind === 'confirm' ? request.offer : undefined
  if (prior && (!pending(owner, prior, context.now) || prior.stage === 'page')) return unavailable(stale, 'conflict')
  const command = request.kind === 'confirm' ? request.offer.command : request
  const page = command.kind === 'shelf' ? command.source : undefined
  const id = prior?.novelId ?? page?.novelId ?? (command.bookTitle ? undefined : context.novelId)
  await assertGovernanceAllowed(owner, 'agent', tx)
  await assertStudioAccountAccess(owner, undefined, tx)
  const rules = await readPersonalizationRules(owner, tx, 'share')
  if (command.bookTitle && rules.some(rule => rule.toolName === 'account_novels' && rule.permission !== 'allow')) {
    return unavailable(restricted, 'denied')
  }
  const applying = prior?.stage === 'apply'
  if (applying) {
    if (!await tx.novel.findFirst({ where: { id, ...owned(owner) }, select: { id: true } })) return unavailable(stale)
    await lockNovel(tx, owner, prior.novelId)
  }
  const books = await tx.novel.findMany({
    where: { ...owned(owner), id, title: prior?.title ?? command.bookTitle }, select: { id: true, title: true }, take: 2,
  })
  if (books.length !== 1) return unavailable(prior || page ? stale : books.length && command.bookTitle
    ? '有多部同名作品，请先在工作台选中目标作品，再用“这本书”指定。'
    : '请指定一部可用的作品，或先在工作台打开作品。')
  const { id: novelId, title } = books[0]
  // An explicitly named book can differ from the open editor. Its unrelated
  // window is not a policy source. A confirmed or paged request, however,
  // stays bound to its original session and cannot shed that session's policy.
  const sessionId = prior ? prior.sessionId : page ? page.sessionId :
    command.bookTitle && context.novelId && context.novelId !== novelId ? undefined : context.sessionId
  const book = { tx, owner, novelId, title }
  const permission = await access(book, command, rules, sessionId)
  if (permission === 'deny') return unavailable(restricted, 'denied')
  if (permission === 'disabled') return unavailable('这部作品的文笔库已关闭。请先在工作台的更多设置里开启。')
  const result = (text: string, stage?: CraftOffer['stage'], label?: string, stamp = ''): Receipt => ({
    novelId, book: { novelId, title },
    reply: { text, ...(label ? { component: { kind: 'craft', label } } : {}) },
    ...(stage ? { offer: { version: 1, turnId: context.turnId, owner, novelId, title, sessionId,
      deadline: context.now + 600_000, command, stage, stamp,
      ...(prior?.stage === 'preview' && (stage === 'apply' || stage === 'page') ? { readApproved: true as const } : {}) } } : {}),
  })
  if (permission === 'ask' && (!prior || applying && !prior.readApproved)) {
    const noun = command.kind === 'sample' ? '指定章节的版本' : toolsFor(command).read === 'skill_catalog' ? '技能清单' : '文笔清单'
    return result('确认查看《' + safeName(title) + '》的' + noun + '吗？本次只读。', 'preview', '确认查看')
  }
  const plan = await preview(book, command)
  if (!applying) {
    if (plan.confirm) return result(plan.text, 'apply', plan.confirm.label, plan.confirm.stamp)
    return command.kind === 'shelf' ? { ...result(plan.text, 'page'), choice: 'read' }
      : result(plan.text)
  }
  if (!plan.confirm || prior.stamp !== plan.confirm.stamp) return { ...result(stale), error: 'conflict' }
  try {
    const receipt = await plan.confirm.commit(prior, context.study)
    return 'error' in receipt ? { ...result(receipt.text), error: receipt.error }
      : { ...result(receipt.text), choice: 'committed' }
  } catch (error) {
    if (error instanceof DataAccessError && preconditions[error.code]) return { ...result(preconditions[error.code]), error: 'conflict' }
    throw error
  }
}
