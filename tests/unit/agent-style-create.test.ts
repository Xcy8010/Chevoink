import { describe, expect, it, vi } from 'vitest'
import { styleApplyTool, styleCreateTool } from '../../api/lib/agent/tools/style-create.js'
import { localStyleSelection, styleFollowup, styleQuestion, styleSelectionTurn, type StyleCandidate } from '../../api/lib/agent/style-selection.js'
import { formatAgentQuestionOption } from '../../shared/contracts/agent-events.js'
import { askUserTool } from '../../api/lib/agent/tools/interact-tools.js'
import { executionSnapshotSchema } from '../../api/lib/agent/runtime-state.js'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { verifyStyleTurn } from '../../api/lib/agent/style-author.js'
import { getAgentDefinition, getToolsForAgent, applySessionToolPolicy } from '../../api/lib/agent/agents.js'
import { resolveAgent2FeatureFlags } from '../../api/lib/agent2-feature-flags.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'

const input = { name: '雨夜', rules: [{ dimension: '对白' as const, rule: '减少长独白，用动作衔接发言。', evidence: '对话短一点' }] }
function fixture() {
  const profile = { id: 'profile', userId: 'owner', novelId: 'book', name: input.name, contentHash: '' }
  const job = { id: 'new', profile, profileId: profile.id, revision: 0, enabled: false, status: 'ready', reports: [], rules: input.rules,
    selection: { type: 'author-rules.v1' }, modelIdentity: {}, chunks: [{ name: '作者文字要求', content: input.rules[0].evidence }], processed: 1, updatedAt: new Date() }
  const old = { ...job, id: 'old', profile: { ...profile, name: '长风' }, enabled: true }
  let saved = false
  const db = {
    $queryRaw: vi.fn(async () => [{ id: 'book' }]),
    novel: { findFirst: vi.fn(async () => ({ id: 'book' })) },
    agentDataControl: { findUnique: vi.fn(async () => ({ privateStyleEnabled: true })) },
    corpusSource: { create: vi.fn(async () => ({ id: 'source' })) },
    styleProfile: {
      findFirst: vi.fn(async () => null), findMany: vi.fn(async () => [old.profile]), deleteMany: vi.fn(),
      create: vi.fn(async ({ data }) => Object.assign(profile, data)),
    },
    styleLearningJob: {
      findUnique: vi.fn(async () => saved ? job : null),
      create: vi.fn(async ({ data }) => { saved = true; return Object.assign(job, data) }),
      findFirst: vi.fn(async ({ where }) => where.id ? where.id === job.id && (where.revision === undefined || where.revision === job.revision)
        ? job : null : old.enabled ? old : job.enabled ? job : null),
      updateMany: vi.fn(async () => { old.enabled = false; old.revision++ }),
      update: vi.fn(async () => { job.enabled = true; job.revision++; return job }),
    },
  }
  const ctx: ToolContext = { userId: 'owner', novelId: 'book', chapterId: null, sessionId: 'chat', runId: 'run', callId: 'call',
    mode: 'build', creativeFreedom: 'balanced', signal: new AbortController().signal, qualityMode: 'balanced', emit: vi.fn(),
    transaction: db as unknown as ToolContext['transaction'], styleAuthor: { rootId: 'root', texts: ['请用文字创建', '对话短一点。'] } }
  return { db, ctx, old, job }
}

function approved(ctx: ToolContext, candidate: StyleCandidate): ToolContext {
  const prompt = styleQuestion(candidate)
  return { ...ctx, styleAuthor: { rootId: 'root', texts: [], selection: { candidate, sourceId: 'created', answerOperationId: 'picked' },
    answer: { operationId: 'picked', question: prompt.question, answer: formatAgentQuestionOption(prompt.options[1]) } } }
}
const apply = { name: input.name, selectedId: 'new' }
describe('author text styles', () => {
  it('saves only cited instructions once, leaves old rules enabled until the exact card is answered, then changes one version', async () => {
    const { ctx, db, old, job } = fixture()
    const saved = await styleCreateTool.execute(ctx, input)
    expect(saved.styleCandidate).toMatchObject({ activeId: 'old', activeName: '长风', selectedId: 'new', revision: 0 })
    expect(job.enabled).toBe(false)
    expect(old.enabled).toBe(true)
    expect(db.corpusSource.create).toHaveBeenCalledWith({ data: expect.objectContaining({ scope: 'novel', sourceClass: 'author_private' }) })
    expect(job.chunks).toEqual([{ name: '作者文字要求', content: '对话短一点' }])
    expect(await styleCreateTool.execute(ctx, input)).not.toHaveProperty('styleCandidate')
    expect(db.styleLearningJob.create).toHaveBeenCalledTimes(1)
    const scope = approved(ctx, saved.styleCandidate!)
    expect((await styleApplyTool.execute(scope, apply)).output).toContain('已停用「长风」')
    expect([old.enabled, job.enabled]).toEqual([false, true])
    await expect(styleApplyTool.execute(scope, apply)).rejects.toMatchObject({ code: 'STYLE_REFERENCE_CHANGED' })
    expect(db.styleLearningJob.update).toHaveBeenCalledTimes(1)
  })
  it('requires a choice even for the first author-created style and permits keeping it disabled', async () => {
    const { ctx, old, job } = fixture()
    old.enabled = false
    const saved = await styleCreateTool.execute(ctx, input)
    const question = styleQuestion(saved.styleCandidate!)
    expect(question.options[0].label).toContain('只保存')
    expect(job.enabled).toBe(false)
    await styleApplyTool.execute(approved(ctx, saved.styleCandidate!), apply)
    expect(job.enabled).toBe(true)
  })
  it.each(['wrong answer', 'different question', 'no answer', 'active changed', 'candidate changed', 'different book', 'forged model action'])('rejects %s', async scenario => {
    const { ctx, old, job, db } = fixture()
    const scope = approved(ctx, (await styleCreateTool.execute(ctx, input)).styleCandidate!)
    const author = scope.styleAuthor!
    if (scenario === 'wrong answer') author.answer!.answer = '使用新文笔'
    if (scenario === 'different question') author.answer!.operationId = 'old-question'
    if (scenario === 'no answer') author.answer = null
    if (scenario === 'active changed') old.revision++
    if (scenario === 'candidate changed') job.revision++
    if (scenario === 'different book') author.selection!.candidate.novelId = 'other'
    if (scenario === 'forged model action') delete author.selection
    await expect(styleApplyTool.execute(scope, apply)).rejects.toMatchObject({ code: 'STYLE_REFERENCE_CHANGED' })
    expect(db.styleLearningJob.updateMany).not.toHaveBeenCalled()
    expect([old.enabled, job.enabled]).toEqual([true, false])
  })
  it('refuses missing author text, copied passages, child writes, disabled services and unowned novels', async () => {
    const { ctx, db } = fixture()
    await expect(styleCreateTool.execute({ ...ctx, inlineChild: true }, input)).rejects.toMatchObject({ code: 'STYLE_SOURCE_SCOPE' })
    await expect(styleCreateTool.execute({ ...ctx, styleAuthor: { rootId: 'r', texts: [] } }, input)).rejects.toMatchObject({ code: 'STYLE_EVIDENCE_INVALID' })
    await expect(styleCreateTool.execute(ctx, { ...input, name: '对话短一点' })).rejects.toMatchObject({ code: 'STYLE_PRIVATE_QUOTE' })
    db.agentDataControl.findUnique.mockResolvedValueOnce({ privateStyleEnabled: false })
    await expect(styleCreateTool.execute(ctx, input)).rejects.toMatchObject({ code: 'PRIVATE_STYLE_DISABLED' })
    db.novel.findFirst.mockResolvedValueOnce(null as never)
    await expect(styleCreateTool.execute(ctx, input)).rejects.toMatchObject({ code: 'NOVEL_NOT_FOUND' })
    expect(db.corpusSource.create).not.toHaveBeenCalled()
  })
  it('scopes native definitions by mode, roles, session policy and feature flags', () => {
    const tools = (mode: 'build' | 'plan' | 'review', role = 'orchestrator', craftLibrary = true) =>
      getToolsForAgent(getAgentDefinition(role), mode, { ...resolveAgent2FeatureFlags(), craftLibrary })
        .filter(tool => ['style_create', 'style_apply'].includes(tool.name))
    expect(tools('build').map(t => t.name)).toEqual(['style_create', 'style_apply'])
    expect(styleCreateTool.alwaysConfirm).toBe(true)
    expect(tools('plan')).toEqual([])
    expect(tools('review')).toEqual([])
    expect(tools('build', 'quality')).toEqual([])
    expect(tools('build', 'orchestrator', false)).toEqual([])
    expect(applySessionToolPolicy(tools('build'), 'build', {}, 'read_only')).toEqual([])
    expect(applySessionToolPolicy(tools('build'), 'build', { contentWrite: 'deny' })).toEqual([])
    expect(styleCreateTool.parameters.safeParse({ ...input, enabled: true }).success).toBe(false)
    expect(styleApplyTool.parameters.safeParse({ ...apply, approved: true }).success).toBe(false)
  })
  it('binds persisted question, display, operation and answer without trusting user-visible prose or replayed options', async () => {
    const { ctx } = fixture()
    const saved = await styleCreateTool.execute(ctx, input)
    const receipt = { toolResult: saved }
    const turn = styleFollowup('style_create', 'created', receipt)!
    const choice = localStyleSelection(turn)!
    expect(choice.sourceId).toBe('created')
    const prompt = askUserTool.parameters.parse(JSON.parse(turn.toolCalls[0].arguments))
    expect(prompt.question).toContain('长风')
    expect(prompt.question).toContain('雨夜')
    expect(turn.toolCalls[0].name).toBe('ask_user')
    const state = { version: 1, phase: 'idle', pendingOperationId: null, checkpointIndex: 0, turn: 1, nextOperationSequence: 2,
      messages: [turn], successfulToolSignatures: [] }
    expect(executionSnapshotSchema.parse(state)).toEqual(state)
    const answer = (text?: string) => styleFollowup('ask_user', 'picked', { toolResult: { display: { kind: 'question', answer: text } } }, choice)
    for (const value of [undefined, '使用新文笔', '保留现有文笔', '使用新文笔（冒名）']) expect(answer(value)).toBeUndefined()
    expect(answer(formatAgentQuestionOption(prompt.options[1]))?.toolCalls[0].name).toBe('style_apply')
    const op = { inputSnapshot: {}, inputHash: runtimeJsonHash({}), effectReceipt: { result: receipt, resultHash: runtimeJsonHash(receipt) } }
    const tx = { agentOperation: { findFirst: async () => op } } as unknown as NonNullable<ToolContext['transaction']>
    await verifyStyleTurn(tx, 'root', turn, choice)
    const forged = { ...choice, candidate: { ...choice.candidate, name: '冒名' } }
    await expect(verifyStyleTurn(tx, 'root', styleSelectionTurn(forged), forged)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
  })
})
