import type { Prisma, PrismaClient } from '@prisma/client'
import { assertStudioAccountAccess } from '../account-access.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { readRules } from './read-policy.js'
import { reader } from './read-scope.js'
import { DataAccessError } from '../prisma.js'
import { owned, visible } from './catalog-access.js'

type Db = Prisma.TransactionClient

// A journal turn must commit its receipt and the content together. Direct bridge
// calls still need one transaction for the locks, observed versions and save.
export async function inTransaction<T>(db: PrismaClient, write: boolean, run: (tx: Db) => Promise<T>) {
  const client = reader(db)
  if (client === db) return db.$transaction(run)
  if (!write) return run(client)
  // Tool refusals become journal receipts. If a save fails after inserting
  // a partial record, the journal can still commit just that refusal.
  await client.$executeRaw`SAVEPOINT ink_content_save`
  try {
    return await run(client)
  } catch (error) {
    await client.$executeRaw`ROLLBACK TO SAVEPOINT ink_content_save`
    throw error
  } finally {
    await client.$executeRaw`RELEASE SAVEPOINT ink_content_save`
  }
}

export async function contentAccess(tx: Db, owner: string, novelId: string, sessionId: string | undefined,
  { mode, tools: required, draft, review }: { mode: 'plan' | 'build'; tools: string[]; draft?: { expectedBookTitle?: string }
    review?: import('./workbench-input.js').Selection['action'] | 'novel_publish' }) {
  const code = mode === 'plan' ? 'PLAN' : 'CONTENT'
  await assertGovernanceAllowed(owner, 'agent', tx)
  await assertStudioAccountAccess(owner, undefined, tx)
  if (draft) await lockNovelActiveScope(tx, novelId)
  const book = await tx.novel.findFirst({ where: { ...owned(owner), id: novelId }, select: { title: true } })
  if (!book) throw new DataAccessError(404, 'NOT_FOUND', '作品不存在或无权访问。')
  if (draft?.expectedBookTitle !== undefined && draft.expectedBookTitle !== book.title) {
    throw new DataAccessError(409, code + '_REVISION_CONFLICT', '作品名称已变化，请重新核对作品。')
  }
  if (sessionId !== undefined) {
    await tx.$queryRaw`SELECT id FROM agent_sessions WHERE id = ${sessionId} AND user_id = ${owner} FOR SHARE`
  }
  const session = sessionId === undefined ? null : await tx.agentSession.findFirst({
    where: { ...visible(owner), novelId, id: sessionId, spawnedFromSessionId: null },
    select: { sandboxMode: true, toolPolicy: true },
  })
  if (sessionId !== undefined && !session) throw new DataAccessError(404, 'NOT_FOUND', '当前会话不可用。')
  const sandbox = session?.sandboxMode
  // Even a read-only Agent preview persists a draft changeset. A companion
  // write must not create one from a read-only workspace.
  if (draft && sandbox === 'read_only') throw new DataAccessError(403, code + '_ACCESS_DENIED', '当前会话只读。')
  // Loading an Ink catalog or a journal must not initialise the writing
  // runtime. Only an actual scoped content access needs the tool registry.
  const { applySessionToolPolicy, getAgentDefinition, getToolsForAgent } = await import('../agent/agents.js')
  const tools = getToolsForAgent(getAgentDefinition('orchestrator'), mode, resolveAgent2FeatureFlags(owner))
  const allowed = applySessionToolPolicy(tools, mode, session?.toolPolicy,
    sandbox === 'read_only' || sandbox === 'full_access' ? sandbox : 'workspace')
  const rules = await readRules(tx, owner)
  for (const name of required) {
    const tool = allowed.find(item => item.name === name)
    if (!tool || rules.get(name) === 'deny') {
      throw new DataAccessError(403, code + '_ACCESS_DENIED', '当前权限不允许这项作品操作。')
    }
    // Only a non-mutating review or the bound decision may pass the one
    // pending action here. Read permissions and explicit denials still apply.
    if (review !== name && (rules.has(name) || tool.alwaysConfirm || tool.dangerous || tool.permission[mode] === 'ask')) {
      throw new DataAccessError(403, code + '_APPROVAL_REQUIRED', '这项作品操作需要本人授权，请先在创作区核对权限。')
    }
  }
  return book.title
}
