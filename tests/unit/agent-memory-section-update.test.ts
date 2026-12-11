import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'

import type { AgentMessagePart } from '../../shared/contracts/index.js'
import { projectMemoryRetryTargets, rejectedMemorySection } from '../../api/lib/agent/memory-retry-target.js'
import { typedMemorySaveParameters } from '../../api/lib/agent/memory-tool-parameters.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
import { memorySaveTool } from '../../api/lib/agent/tools/write-tools.js'

vi.mock('../../api/lib/agent/goal-fence.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/goal-fence.js')>(),
  assertRunGoalFence: vi.fn(),
}))

it.each([
  ['omitted title', undefined],
  ['scene sentence as title', '十七号上午，在他的住处'],
])('writes only the identified card section with %s', async (_label, title) => {
  const original = {
    id: 'zhou-card', novelId: 'novel', memoryType: 'characterCard',
    title: '老周', content: '修钟人。\n\n## 人物设定\n\n谨慎守时。',
    profileTracked: false, identityKey: null, aliases: ['周师傅'], sourceChapterId: null,
    runId: null, reviewStatus: 'none', status: 'inferred', importance: 70, layer: 'L1', version: 1,
  }
  const updateCard = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...original, ...data }))
  const updateEntity = vi.fn(async () => ({ id: 'zhou-entity' }))
  const writeAliases = vi.fn()
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'novel' }]),
    novel: { findFirst: vi.fn().mockResolvedValue({ id: 'novel' }) },
    agentRun: { findFirst: vi.fn().mockResolvedValue({ manuscriptRevision: 1, novel: { authorId: 'author', manuscriptRevision: 1 } }) },
    projectMemoryEntry: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValueOnce(original).mockResolvedValue(null),
      update: updateCard,
      updateMany: vi.fn(),
    },
    storyProfileChange: { createMany: vi.fn() },
    memoryEvidence: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    memoryRevision: { create: vi.fn() },
    storyEntity: {
      findUnique: vi.fn(({ where }) => where.novelId_entityType_canonicalName.canonicalName === '老周' ? { id: 'zhou-entity' } : null),
      update: updateEntity,
      upsert: vi.fn().mockResolvedValue({ id: 'zhou-new-entity' }),
    },
    entityAlias: { createMany: writeAliases },
  }
  const ctx: ToolContext = {
    userId: 'author', novelId: 'novel', runId: 'run', chapterId: null, sessionId: 'session',
    callId: 'call', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium',
    signal: new AbortController().signal, emit: vi.fn(),
    transaction: tx as unknown as Prisma.TransactionClient,
  }
  const content = '十七号上午，在他的住处。他等来一封电报。'
  const args = memorySaveTool.parameters.parse(normalizeToolInput(memorySaveTool, {
    memoryType: 'characterCard', memoryId: original.id, title, section: '当前处境', content,
  }))
  const receipt = await memorySaveTool.execute(ctx, args)

  expect(updateCard).toHaveBeenCalledWith({
    where: { id: original.id },
    data: expect.objectContaining({ title: original.title, content: `${original.content}\n\n## 当前处境\n\n${content}`, aliases: original.aliases }),
  })
  expect(updateEntity).toHaveBeenCalledWith({ where: { id: 'zhou-entity' }, data: expect.objectContaining({ canonicalName: '老周' }) })
  expect(writeAliases).toHaveBeenCalledWith({
    data: [{ entityId: 'zhou-entity', alias: '老周', sourceId: 'run' }, { entityId: 'zhou-entity', alias: '周师傅', sourceId: 'run' }],
    skipDuplicates: true,
  })
  expect(receipt).toMatchObject({
    savedMemoryId: original.id, summary: '更新记忆「老周」', output: expect.stringContaining('老周（memoryId=zhou-card）'),
    display: { kind: 'memoryCard', memoryId: original.id, memoryType: original.memoryType, title: original.title },
  })
})


it('keeps the published r120 type requirement while accepting an identified card in new calls', () => {
  const args = { title: '角色', content: '新状态', importance: 70, memoryId: 'a', section: '当前处境' }
  expect(typedMemorySaveParameters.safeParse(args).success).toBe(false)
  expect(memorySaveTool.parameters.safeParse(args).success).toBe(true)
  expect(memorySaveTool.parameters.safeParse({ ...args, memoryId: undefined }).success).toBe(false)
  expect(memorySaveTool.parameters.safeParse({ ...args, memoryType: 'unrecognized' }).success).toBe(false)
})

it('projects only the identified section of a rejected memory save on history read', async () => {
  const rawArguments = JSON.stringify({ memoryId: 'a', section: '当前处境', title: 'private title', content: 'private content' })
  const input = { callId: 'first', rejection: { code: 'TOOL_SCHEMA_INVALID', rawArguments } }
  expect(rejectedMemorySection({ input: { ...input, rejection: { ...input.rejection, rawArguments: '{' } } })).toBeNull()
  expect(rejectedMemorySection({ input: { ...input, rejection: { ...input.rejection, rawArguments: '{"section":"当前处境"}' } } })).toBeNull()
  const part = { type: 'tool-call' as const, callId: 'first', toolName: 'memory_save', title: '', status: 'failed' as const, args: {}, summary: '参数校验失败' }
  const rows: Array<{ runId: string; parts: AgentMessagePart[] }> = [{ runId: 'run', parts: [{ ...part }] }, { runId: 'other', parts: [{ ...part }] }]
  const findMany = vi.fn().mockResolvedValue([{ originRunId: 'run', inputSnapshot: { input } }])
  await projectMemoryRetryTargets('owner', rows, { agentOperation: { findMany } } as unknown as Prisma.TransactionClient)
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ action: 'memory_save', taskRoot: { userId: 'owner' } }) }))
  expect(rows[0].parts[0]).toMatchObject({ args: { memoryId: 'a', section: '当前处境' } })
  expect(rows[0].parts[0]).not.toHaveProperty('args.content')
  expect(rows[1].parts[0]).toMatchObject({ args: {} })
  const ambiguous = [{ runId: 'run', parts: [{ ...part }] }]
  findMany.mockResolvedValueOnce([{ originRunId: 'run', inputSnapshot: { input } },
    { originRunId: 'run', inputSnapshot: { input: { callId: input.callId } } }])
  await projectMemoryRetryTargets('owner', ambiguous, { agentOperation: { findMany } } as unknown as Prisma.TransactionClient)
  expect(ambiguous[0].parts[0].args).toEqual({})
  ambiguous.push({ runId: 'run', parts: [{ ...part }] })
  await projectMemoryRetryTargets('owner', ambiguous, { agentOperation: { findMany } } as unknown as Prisma.TransactionClient)
  expect(ambiguous.map(row => row.parts[0].args)).toEqual([{}, {}])
})
