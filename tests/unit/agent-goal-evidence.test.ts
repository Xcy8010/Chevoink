import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { describe, expect, it } from 'vitest'
import { goalDelivered, inspectGoalEvidence, nextGoalProgress, objectiveRequirements } from '../../api/lib/agent/goal-evidence.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import type { AgentGoal, Prisma } from '@prisma/client'

describe('goal evidence progress fuse', () => {
  it('counts three unchanged executable rounds with the same persisted blocker', () => {
    const first = nextGoalProgress({ progressHash: null, blockFingerprint: null, blockCount: 0 }, 'facts-1', ['CHAPTER_REQUIRED:goal-1'])
    const second = nextGoalProgress(first, 'facts-1', ['CHAPTER_REQUIRED:goal-1'])
    const third = nextGoalProgress(second, 'facts-1', ['CHAPTER_REQUIRED:goal-1'])

    expect(first.blockCount).toBe(1)
    expect(second.blockCount).toBe(2)
    expect(third).toMatchObject({ blockCount: 3, blocked: true })
  })

  it('does not stop a longer goal while real saved chapter output is progressing', () => {
    const first = nextGoalProgress({ progressHash: null, blockFingerprint: null, blockCount: 0 }, 'chapter-1', ['CHAPTER_REQUIRED:goal-1'])
    const second = nextGoalProgress(first, 'chapters-1-and-2', ['CHAPTER_REQUIRED:goal-1'])
    expect(second).toMatchObject({ blockCount: 1, blocked: false })
  })

  it('resets the fuse when the persisted blocker is resolved or changes', () => {
    const first = nextGoalProgress({ progressHash: 'facts-1', blockFingerprint: null, blockCount: 2 }, 'facts-2', ['CHAPTER_REQUIRED:goal-1'])
    const resolved = nextGoalProgress(first, 'facts-3', [])
    const changed = nextGoalProgress(resolved, 'facts-4', ['PLAN_NOT_SAVED:goal-1'])

    expect(resolved).toMatchObject({ blockCount: 1, blocked: false })
    expect(changed).toMatchObject({ blockCount: 1, blocked: false })
  })
  it('counts recurring A↔B observations as no progress even when blocker wording changes', () => {
    const a = nextGoalProgress({ progressHash: null, blockFingerprint: null, blockCount: 0 }, 'A', ['MISSING'])
    const b = nextGoalProgress(a, 'B', ['MISSING'], ['A'])
    const aAgain = nextGoalProgress(b, 'A', ['MISSING:new-report-id'], ['A', 'B'])
    const bAgain = nextGoalProgress(aAgain, 'B', ['MISSING:another-report-id'], ['A', 'B'])
    expect(aAgain.blockCount).toBe(2)
    expect(bAgain).toMatchObject({ blockCount: 3, blocked: true })
  })
})

describe('objective evidence boundaries', () => {
  const requirements = (objective: string) => objectiveRequirements(objective, [buildTaskSpec({ novelId: 'novel', runId: 'run', prompt: objective })])
  it('can count a simple chapter objective, but cannot infer arbitrary content requirements from one saved plan', () => {
    expect(requirements('写三章')).toMatchObject({ chapter: true, requiredChapterCount: 3 })
    expect(requirements('制定包含每个人物关系和100章结构的创作大纲')).toMatchObject({ plan: true, chapter: false })
    expect(requirements('写三章，每章包含三处伏笔且各有2000字')).toMatchObject({ chapter: true, requiredChapterCount: 3 })
  })
  it('does not manufacture mutation requirements from questions about domain objects', () => {
    expect(requirements('查看当前作品封面')).toMatchObject({ cover: false })
    expect(requirements('解释一键导入怎么使用')).toMatchObject({ importJob: false })
    expect(requirements('看看这个计划')).toMatchObject({ plan: false })
    expect(requirements('把这张图片设为作品封面')).toMatchObject({ cover: true })
  })

  it('does not count rebuilt compilation IDs as new progress on the same unchanged chapter', async () => {
    const chapter = { id: 'chapter', revision: 1, content: '当前正文', wordCount: 4, orderIndex: 1 }
    const compilation = { id: 'compile-1', status: 'active', stage: 'validation', chapterId: chapter.id, targetOrderIndex: 1, chapter, bridge: null }
    let compilations = [compilation]
    const tx = {
      agentGoalExecution: { findMany: async () => [{ runId: 'run', trigger: 'author', run: { status: 'completed', taskRootId: null,
        taskSpec: buildTaskSpec({ novelId: 'novel', runId: 'run', prompt: '写三章' }) } }] },
      agentGoalRevision: { findUniqueOrThrow: async () => ({ objective: '写三章' }) },
      storyCompilation: { findMany: async () => compilations }, agentArtifact: { findMany: async () => [] },
      novelImportJob: { findMany: async () => [] }, novel: { findUniqueOrThrow: async () => ({ coverAssetId: null }) },
      agentGoalEvidence: { findUnique: async () => null }, agentOperation: { findMany: async () => [] }, agentGoalUsage: { count: async () => 0 },
      agentMessage: { findMany: async () => [] }, agentExecutionOutbox: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient
    const goal = { id: 'goal', userId: 'user', novelId: 'novel', currentRevision: 1, currentRunId: 'run' } as AgentGoal
    const before = await inspectGoalEvidence(tx, goal)
    compilations = [compilation, { ...compilation, id: 'compile-2', stage: 'another-stage', chapter: { ...chapter, revision: 9 } }]
    const after = await inspectGoalEvidence(tx, goal)
    expect(after.progressHash).toBe(before.progressHash)
    expect(after.blockers).toEqual(before.blockers)
    expect(after.blockers).toContainEqual({ code: 'CHAPTER_NOT_COMMITTED', id: 'chapter:chapter' })
  })
  it('uses required report content instead of new report IDs/titles, and ignores optional reports', async () => {
    let artifacts = [{ id: 'report-1', title: '初次报告', content: '真正的研究报告正文', artifactType: 'researchReport', metadata: {} }]
    const tx = {
      agentGoalExecution: { findMany: async () => [{ runId: 'run', trigger: 'author', run: { status: 'completed', taskRootId: null,
        taskSpec: { ...buildTaskSpec({ novelId: 'novel', runId: 'run', prompt: '研究报告' }), intent: 'research_analysis' } } }] },
      agentGoalRevision: { findUniqueOrThrow: async () => ({ objective: '研究报告' }) },
      storyCompilation: { findMany: async () => [] }, agentArtifact: { findMany: async () => artifacts },
      novelImportJob: { findMany: async () => [] }, novel: { findUniqueOrThrow: async () => ({ coverAssetId: null }) },
      agentGoalEvidence: { findUnique: async () => null }, agentOperation: { findMany: async () => [] }, agentGoalUsage: { count: async () => 0 },
    } as unknown as Prisma.TransactionClient
    const goal = { id: 'goal', userId: 'user', novelId: 'novel', currentRevision: 1, currentRunId: 'run' } as AgentGoal
    const first = await inspectGoalEvidence(tx, goal)
    artifacts = [...artifacts, { ...artifacts[0], id: 'report-2', title: '再次报告' }]
    expect((await inspectGoalEvidence(tx, goal)).progressHash).toBe(first.progressHash)
    artifacts = [{ ...artifacts[0], content: '新的研究内容' }]
    expect((await inspectGoalEvidence(tx, goal)).progressHash).not.toBe(first.progressHash)
    const optionalTx = { ...tx,
      agentGoalRevision: { findUniqueOrThrow: async () => ({ objective: '写三章' }) },
      agentGoalExecution: { findMany: async () => [{ runId: 'run', trigger: 'author', run: { status: 'completed', taskRootId: null,
        taskSpec: buildTaskSpec({ novelId: 'novel', runId: 'run', prompt: '写三章' }) } }] },
    } as unknown as Prisma.TransactionClient
    const optional = await inspectGoalEvidence(optionalTx, goal)
    artifacts = [{ ...artifacts[0], id: 'report-3', content: '完全不同的可选报告' }]
    expect((await inspectGoalEvidence(optionalTx, goal)).progressHash).toBe(optional.progressHash)
  })

  it.each(['制定100章大纲', '写一本小说', '制定大纲，然后写三章', '先制定大纲，再写第一章', '只制定大纲，然后写三章'])(
    'does not invent an unanswered question from subagent ambiguity or proposal pacing for %s', async objective => {
    const parentSpec = buildTaskSpec({ novelId: 'novel', runId: 'parent', prompt: '写一本小说' })
    const childSpec = { ...parentSpec, id: 'child-spec', runId: 'child', ambiguity: 'must_ask' as const }
    const executions = [
      { runId: 'parent', trigger: 'author', run: { status: 'completed', taskRootId: null, taskSpec: parentSpec, outputSummary: '计划已保存' } },
      { runId: 'child', trigger: 'subagent', run: { status: 'completed', taskRootId: null, taskSpec: childSpec, outputSummary: null } },
    ]
    const tx = {
      agentGoalExecution: { findMany: async () => executions },
      agentGoalRevision: { findUniqueOrThrow: async () => ({ objective }) },
      storyCompilation: { findMany: async () => [] },
      agentArtifact: { findMany: async () => [{ id: 'plan', title: '全书大纲', content: '完整计划', artifactType: 'chapterPlan', metadata: { savedAsPlan: true } }] },
      novelImportJob: { findMany: async () => [] }, novel: { findUniqueOrThrow: async () => ({ coverAssetId: null }) },
      agentGoalEvidence: { findUnique: async () => null }, agentOperation: { findMany: async () => [] }, agentGoalUsage: { count: async () => 0 },
      agentMessage: { findMany: async () => [] }, agentExecutionOutbox: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient
    const goal = { id: 'goal', userId: 'user', novelId: 'novel', currentRevision: 1, currentRunId: 'parent' } as AgentGoal
    const inspection = await inspectGoalEvidence(tx, goal)
    expect(inspection.needsScopeDecision).toBe(false)
    expect(inspection.requirements.plan).toBe(true)
    expect(inspection.hasDeliverable).toBe(true)
    expect(inspection.blockers).not.toContainEqual(expect.objectContaining({ code: 'GOAL_SCOPE_DECISION_REQUIRED' }))
  })

  it('keeps must_ask blocked without a new server-authorized goal revision', async () => {
    const spec = buildTaskSpec({ novelId: 'novel', runId: 'parent', prompt: '写' })
    const executions = [{ runId: 'parent', trigger: 'author', run: { status: 'completed', taskRootId: null, taskSpec: spec, outputSummary: null } }]
    const answers = [{ type: 'tool-call', toolName: 'ask_user', status: 'success', display: { kind: 'question', question: '写哪一段？', options: [{ label: '第一章' }, { label: '大纲' }], answer: '好的' } }]
    const tx = {
      agentGoalExecution: { findMany: async () => executions }, agentGoalRevision: { findUniqueOrThrow: async () => ({ objective: '写' }) },
      storyCompilation: { findMany: async () => [] }, agentArtifact: { findMany: async () => [] }, novelImportJob: { findMany: async () => [] },
      novel: { findUniqueOrThrow: async () => ({ coverAssetId: null }) }, agentGoalEvidence: { findUnique: async () => null },
      agentOperation: { findMany: async () => [] }, agentGoalUsage: { count: async () => 0 },
      agentMessage: { findMany: async () => [{ parts: answers }] }, agentExecutionOutbox: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient
    const goal = { id: 'goal', userId: 'user', novelId: 'novel', currentRevision: 1, currentRunId: 'parent' } as AgentGoal
    const unresolved = await inspectGoalEvidence(tx, goal)
    expect(unresolved.needsScopeDecision).toBe(true)
    expect(unresolved.blockers).toContainEqual({ code: 'GOAL_SCOPE_DECISION_REQUIRED', id: goal.id })

    answers[0].display.answer = '先写第一章'
    const stillUnresolved = await inspectGoalEvidence(tx, goal)
    expect(stillUnresolved.needsScopeDecision).toBe(true)
    expect(stillUnresolved.blockers).toContainEqual({ code: 'GOAL_SCOPE_DECISION_REQUIRED', id: goal.id })
  })
})

it('counts direct writes once after a revision, rejects stale or unrelated evidence, and never counts new chapters for a greeting', async () => {
  let prompt = '继续按照细纲写后五章的正文'
  const run = { id: 'run', status: 'completed', taskRootId: 'root', taskSpec: buildTaskSpec({ novelId: 'novel', runId: 'run', prompt }) }
  const chapters = Array.from({ length: 5 }, (_, i) => ({ id: 'c' + i, orderIndex: 6 + i, revision: 2, content: '正文' + i, wordCount: 3 }))
  const operations = chapters.flatMap((chapter, index) => [index % 2 ? 'chapter_create' : 'chapter_write', index ? 'chapter_edit_range' : 'quality_analyze'].map((action, i) => {
    const result = { toolResult: { display: { kind: 'chapterDiff', chapterId: chapter.id, appliedDirectly: true, revision: i + 1,
      before: i ? '初稿' : '', after: i ? chapter.content : '初稿' } } }
    return { id: action + chapter.id, action, taskRootId: 'root', originRunId: 'run',
      effectReceipt: { result, resultHash: runtimeJson(result).hash, runId: i ? 'resumed' : 'run' } }
  }))
  const renamed = { renamedChapter: { id: 'c3', content: chapters[3].content, revision: 3 } }
  chapters[3].revision = 3
  const rename = { id: 'rename', action: 'chapter_rename', taskRootId: 'root', originRunId: 'run',
    effectReceipt: { result: renamed, resultHash: runtimeJson(renamed).hash, runId: 'resumed' } }
  const tx = {
    agentGoalExecution: { findMany: async () => [{ runId: 'run', trigger: 'author', run }, { runId: 'resumed', trigger: 'author', run: { ...run, id: 'resumed' } }] },
    agentGoalRevision: { findUniqueOrThrow: async () => ({ objective: prompt }) },
    storyCompilation: { findMany: async () => [] }, agentArtifact: { findMany: async () => [] },
    novelImportJob: { findMany: async () => [] }, novel: { findUniqueOrThrow: async () => ({ coverAssetId: null }) },
    agentGoalEvidence: { findUnique: async () => null }, agentGoalUsage: { count: async () => 0 },
    agentOperation: { findMany: async ({ where }: { where: { status: unknown; action: { in: string[] } } }) =>
      where.status === 'succeeded' ? [...operations, rename].filter(op => where.action.in.includes(op.action)) : [] },
    chapter: { findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
      chapters.filter(chapter => where.id.in.includes(chapter.id)) },
  } as unknown as Prisma.TransactionClient
  const goal = { id: 'goal', userId: 'user', novelId: 'novel', currentRevision: 1, currentRunId: 'run' } as AgentGoal
  const result = await inspectGoalEvidence(tx, goal)
  expect(result.requirements.requiredChapterCount).toBe(5)
  expect(result.facts.chapters).toHaveLength(5)
  expect(result.blockers).toEqual([])
  const created = operations[2].effectReceipt
  const initial = structuredClone(created.result)
  for (const display of [{ kind: 'chapterRef' }, { after: '' }, { before: '已存在' }]) {
    created.result = structuredClone(initial)
    Object.assign(created.result.toolResult.display, display)
    created.resultHash = runtimeJson(created.result).hash
    expect((await inspectGoalEvidence(tx, goal)).facts.chapters).toHaveLength(4)
  }
  created.result = initial
  created.resultHash = runtimeJson(initial).hash
  chapters[0].revision++
  operations[3].effectReceipt.resultHash = 'invalid'
  operations[5].effectReceipt.runId = 'unrelated'
  const changed = await inspectGoalEvidence(tx, goal)
  expect(changed.facts.chapters).toHaveLength(2)
  expect(changed.blockers).toContainEqual({ code: 'CHAPTER_REQUIRED', id: 'goal' })
  run.taskSpec = buildTaskSpec({ novelId: 'novel', runId: 'run', prompt: '你好' })
  prompt = '你好'
  expect(await inspectGoalEvidence(tx, goal)).toMatchObject({ needsScopeDecision: false, replyOnly: true, blockers: [] })
})

it('accepts only the settled turn for a reply and preserves pending questions even after partial delivery', () => {
  const info = { needsScopeDecision: false, blockers: [], hasDeliverable: false, replyOnly: true }
  expect(goalDelivered(info, { needsAnswer: false, hasReply: true })).toBe(true)
  expect(goalDelivered({ ...info, hasDeliverable: true }, { needsAnswer: false, hasReply: false })).toBe(false)
  expect(goalDelivered({ ...info, replyOnly: false, hasDeliverable: true }, { needsAnswer: true, hasReply: false })).toBe(false)
})

it('uses bound delivery targets instead of a reference range or the generic writing protocol description', () => {
  const prompt = '参考第1至5章的风格，写第6章正文'
  const spec = buildTaskSpec({ novelId: 'novel', runId: 'run', prompt })
  const targets = [{ chapterId: null, orderIndex: 6 }]
  expect(objectiveRequirements(prompt, [{ ...spec, intent: 'write', writingPacing: 'explicit_writing',
    scope: { ...spec.scope, writing: { version: 1, kind: 'bounded', targets, titleAndBodyOnly: false, repairAuthorized: false } } }]))
    .toMatchObject({ requiredChapterCount: 1, targets })
  expect(objectiveRequirements('你好', [{ ...spec, intent: 'write',
    scope: { ...spec.scope, agentWritingProtocol: 1, writing: undefined }, expectedOutputs: [{ kind: 'text', description: '作用于正文前由主Agent确定意图', required: true }] }]))
    .toMatchObject({ requiredChapterCount: 0, chapter: false })
})
