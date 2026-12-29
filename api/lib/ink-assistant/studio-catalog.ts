import type { Prisma } from '@prisma/client'
import { env } from '../../config/env.js'
import { PERSONALIZATION_TOOL_NAMES } from '../agent/personalization-operations.js'
import type { AgentTool } from '../agent/tools/types.js'
import { getAgentToolManifest } from '../agent/tools/registry.js'
import { getAgentDefinition, getToolsForAgent, applySessionToolPolicy, governedPolicyKey } from '../agent/agents.js'
import { applyPersonalizationToolRules, hasPersonalizationSessionOverride } from '../agent/personalization-tool-policy.js'
import { readPersonalizationRules } from '../agent/personalization.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { readAdmittedWritingWorkflows } from '../agent/sequential-writing-rollout.js'
import { owned, visible } from './catalog-access.js'
import type { StudioMode } from './studio-tools.js'

export type CatalogScope = { mode: StudioMode; novelId?: string; sessionId?: string }
export type CatalogItem = { name: string; title: string; approval: boolean; read: boolean; condition?: string }

// Discovery is advisory. Only the native executor has a task spec and
// lease, and it re-evaluates permissions at admission and at each call.
// Never serialize policies, schemas, model configuration, arguments or IDs.
export async function writingCatalog(db: Prisma.TransactionClient, owner: string, scope: CatalogScope): Promise<CatalogItem[] | null> {
  const { mode, novelId, sessionId } = scope
  const session = sessionId && novelId ? await db.agentSession.findFirst({
    where: { ...visible(owner), id: sessionId, novelId, spawnedFromSessionId: null },
    select: { toolPolicy: true, sandboxMode: true },
  }) : null
  if (sessionId && !session) return null
  if (!session && novelId && !await db.novel.findFirst({ where: { ...owned(owner), id: novelId }, select: { id: true } })) return null
  const scoped = getToolsForAgent(getAgentDefinition('orchestrator'), mode, resolveAgent2FeatureFlags(owner))
  const sandbox = session?.sandboxMode
  const allowed = applySessionToolPolicy(scoped, mode, session?.toolPolicy,
    sandbox === 'read_only' || sandbox === 'full_access' ? sandbox : 'workspace')
  const rules = await readPersonalizationRules(owner, db)
  const current = applyPersonalizationToolRules(allowed, mode, rules,
    tool => hasPersonalizationSessionOverride(session?.toolPolicy, governedPolicyKey(tool)))
  const workflows = await readAdmittedWritingWorkflows(owner, db)
  const personalizationEnabled = env.appEnv !== 'production' ||
    await (await import('../app-releases.js')).hasAgentPersonalizationCapability(owner, db)
  return projectCatalog(current, mode, personalizationEnabled, !!workflows.chapterReviewWorkflow)
}

// Keep only static, public display information in the cache. Each request
// supplies its own filtered tools and permissions, including session changes.
let manifest: Map<string, ReturnType<typeof getAgentToolManifest>[number]> | undefined
export function projectCatalog(current: AgentTool[], mode: StudioMode, personalizationEnabled: boolean, chapterReview: boolean): CatalogItem[] {
  const definitions = manifest ??= new Map(getAgentToolManifest().map(item => [item.name, item]))
  return current.flatMap(tool => {
    if (!personalizationEnabled && PERSONALIZATION_TOOL_NAMES.has(tool.name)) return []
    const item = definitions.get(tool.name)
    if (!item || tool.permission[mode] === 'deny' || (tool.name === 'task_scope_bind' && mode !== 'build') ||
        (tool.name === 'chapter_review_batch' && !chapterReview)) return []
    const condition = prerequisite(tool.name)
    return [{ name: item.name, title: item.title, read: item.readOnly,
      approval: item.alwaysConfirm || item.dangerous || tool.permission[mode] === 'ask', ...(condition && { condition }) }]
  })
}

function prerequisite(name: string) {
  if (/^(?:account_|creation_settings|model_|agent_configure|goal_)/u.test(name)) return '本人设置与权限'
  if (/^(?:web_|platform_novel_)/u.test(name)) return '允许检索的任务'
  if (/^(?:read_file|view_image|style_learn|novel_import)$/u.test(name)) return '本次提交的原件'
  if (/^(?:skill_publish|novel_publish|novel_delete|novel_archive|cover_apply)$/u.test(name)) return '本人单独确认'
  if (name === 'style_apply') return '必须由作者先在文笔选择卡中明确授权，不能直接启用'
  if (name === 'novel_create') return '建书流程'
}
