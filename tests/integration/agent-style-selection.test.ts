import { describe, expect, it } from 'vitest'
import { available, withWriter, manuscript, nextOrder, startWriting } from '../support/ink-assistant-writing.js'
import { toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { prisma } from '../../api/lib/prisma.js'
import { queuePayload } from '../../api/lib/ink-assistant/workspace.js'
import { enqueueRequest } from '../../api/lib/agent/request-queue.js'
import { askUserTool } from '../../api/lib/agent/tools/interact-tools.js'
import { changeStyleLearning, getLearnedStyleDigest, getStyleLearningWorkspace } from '../../api/lib/agent/style-learning.js'
import { listContextRefs, resolveContextRefs } from '../../api/lib/agent/context-refs.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { resolveDurableQuestion } from '../../api/lib/agent/runtime-question.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { formatAgentQuestionOption } from '../../shared/contracts/agent-events.js'
import { revokeCorpusSource } from '../../api/lib/agent/craft-library.js'

const rules = [{ dimension: '对白' as const, rule: '减少长独白，多用简短应答。', evidence: '对白短些' }]
const answerSchema = askUserTool.parameters
type Subject = { userId: string; novelId: string }

async function queued(f: Subject, prompt: string, ref: { kind: 'style' | 'create_style'; id: string; version?: string }) {
  const delivery = await nextOrder(f.userId, f.novelId, prompt)
  const { sessionId, title } = delivery.target
  await prisma.agentSession.create({ data: { ...f, id: sessionId, title } })
  delivery.contextRefs = [{ ...ref, offset: 0, novelId: f.novelId }]
  const send = () => enqueueRequest(f.userId, delivery.queueId, queuePayload(delivery), 'http')
  await send()
  await send()
  return startWriting(f.userId, delivery)
}
async function seed(f: Subject, name: string, enabled: boolean) {
  const { userId, novelId } = f
  const source = await prisma.corpusSource.create({ data: { userId, novelId, name, scope: 'novel', sourceClass: 'author_private',
    rightsHolder: userId, license: 'fixture', rightsStatus: 'approved', rightsEvidence: 'synthetic', auditedAt: new Date() } })
  const profile = await prisma.styleProfile.create({ data: { userId, novelId, name, kind: 'author', sourceId: source.id,
    stats: {}, sampleCount: 0, sampleChars: 0, contentHash: 'a'.repeat(64) } })
  const job = await prisma.styleLearningJob.create({ data: { requestId: profile.id, profileId: profile.id, status: 'ready', enabled, rules,
    selection: { type: 'author-rules.v1' }, modelIdentity: {}, chunks: [{ name: '合成依据', content: '对白短些' }], processed: 1 } })
  return { job, source }
}
async function choose(f: Subject & { runId: string }, lease: Awaited<ReturnType<typeof startWriting>>['lease'], use: boolean) {
  const step = () => executeDurableToolStep(lease, new AbortController().signal)
  const pending = await step()
  if (pending.kind !== 'waiting_question' || !pending.requestId) throw Error('Missing author choice')
  expect(await step()).toMatchObject({ kind: 'waiting_question', requestId: pending.requestId })
  const events = await publishDurableEvents(f.userId, f.runId)
  const card = events.find(event => event.type === 'tool.call' && event.toolName === 'ask_user')
  if (card?.type !== 'tool.call') throw Error('Missing question projection')
  const prompt = answerSchema.parse(card.args)
  expect(prompt.question).toContain('旧文笔')
  expect(prompt.question).toContain('归舟')
  const input = { runId: f.runId, userId: f.userId, callId: card.callId, requestId: pending.requestId,
    answer: formatAgentQuestionOption(prompt.options[use ? 1 : 0]) }
  await expect(resolveDurableQuestion({ ...input, userId: 'not-owner' })).rejects.toThrow()
  const clicks = await Promise.all([resolveDurableQuestion(input), resolveDurableQuestion(input)])
  expect(clicks.map(click => click.resolved)).toEqual([true, true])
  await resolveDurableQuestion(input)
  await expect(resolveDurableQuestion({ ...input, answer: '另一份' })).rejects.toThrow()
  expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'question', answer: input.answer } } })
  return input
}

describe.runIf(available)('durable author style selection with zero-price synthetic protocol and real database effects', () => {
  it.each(['use', 'keep', 'deny', 'supplement'] as const)('creates only once and respects %s', async scenario => {
    const prompt = scenario === 'supplement' ? '创建文笔' : '创建文笔，要求对白短些'
    await withWriter(async userId => {
      const { novelId } = await manuscript(userId)
      const f = { userId, novelId }
      const old = await seed(f, '旧文笔', true)
      const { lease, runId, step, propose, approval } = await queued(f, prompt, { kind: 'create_style', id: 'create_style' })
      if (scenario === 'supplement') {
        const callId = await propose('ask_user', { question: '想突出哪点？', options: [{ label: '短句' }, { label: '长句' }] })
        const waiting = await step(callId)
        if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw Error('No author prompt')
        await resolveDurableQuestion({ userId, runId, requestId: waiting.requestId, callId, answer: '对白短些' })
        await step(callId)
        await publishDurableEvents(userId, runId)
      }
      const approve = await approval('style_create', { name: '归舟', rules })
      const workspace = () => getStyleLearningWorkspace(userId, novelId)
      expect((await workspace()).jobs).toHaveLength(1)
      const result = await approve(scenario !== 'deny')
      if (scenario === 'deny') {
        expect(result).toMatchObject({ outcome: 'failed' })
        expect((await workspace()).jobs).toHaveLength(1)
        return
      }
      expect(result).toMatchObject({ styleCandidate: { activeId: old.job.id } })
      const saved = (await workspace()).jobs.find(job => job.id !== old.job.id)!
      expect(saved).toMatchObject({ enabled: false, status: 'ready', rules, reports: [] })
      expect(saved.billing).toBeUndefined()
      const use = scenario !== 'keep'
      const answer = await choose({ ...f, runId }, lease, use)
      if (use) expect(await step()).toMatchObject({ kind: 'tool', result: { summary: expect.stringContaining('已启用') } })
      expect(await step()).toMatchObject({ kind: 'idle' })
      await resolveDurableQuestion(answer)
      expect(await step()).toMatchObject({ kind: 'idle' })
      await publishDurableEvents(userId, runId)
      const jobs = (await workspace()).jobs
      expect(jobs).toHaveLength(2)
      expect(jobs.filter(job => job.enabled).map(job => job.id)).toEqual([use ? saved.id : old.job.id])
      expect(await prisma.agentOperation.count({ where: { taskRootId: lease.taskRootId, action: 'style_apply' } })).toBe(use ? 1 : 0)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId) })).toBe(0)
      const sources = await prisma.agentOperation.findMany({ where: { taskRootId: lease.taskRootId,
        kind: 'provider', action: 'fixture_model_turn' }, select: { id: true } })
      expect(sources).toHaveLength(scenario === 'supplement' ? 2 : 1)
      const ledger = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId },
        select: { referenceId: true, deltaMilli: true, dailyDeltaMilli: true, packDeltaMilli: true, bonusDeltaMilli: true } })
      expect(ledger.map(row => row.referenceId).sort()).toEqual(sources.map(source => source.id).sort())
      for (const row of ledger) expect(row).toMatchObject({ deltaMilli: 0, dailyDeltaMilli: 0, packDeltaMilli: 0, bonusDeltaMilli: 0 })
      expect(await prisma.agentOperation.count({ where: { taskRootId: lease.taskRootId, kind: 'provider', action: { not: 'fixture_model_turn' } } })).toBe(0)
    })
  })
  it.each(['switch', 'revoke', 'stale'] as const)('binds a conflicting reference at frame zero and handles %s', async scenario => {
    await withWriter(async userId => {
      const { novelId } = await manuscript(userId)
      const f = { userId, novelId }
      const old = await seed(f, '旧文笔', true)
      const selected = await seed(f, '归舟', false)
      const refs = await listContextRefs(f.userId, { kind: 'style', novelId: f.novelId, q: '归舟', page: 1 })
      const ref = { kind: 'style' as const, id: selected.job.id, novelId: f.novelId, offset: 0, version: refs.items[0].version }
      const resolution = await resolveContextRefs(f.userId, '本次用这个', [ref])
      expect(resolution.json).not.toContain(rules[0].rule)
      const { lease, runId } = await queued(f, '本次用这个', ref)
      await choose({ ...f, runId }, lease, true)
      if (scenario === 'revoke') await revokeCorpusSource({ actorUserId: f.userId, novelId: f.novelId, sourceId: selected.source.id, reason: '测试撤回', admin: false })
      if (scenario === 'stale') await changeStyleLearning(f.userId, f.novelId, old.job.id, { action: 'disable', revision: old.job.revision })
      const outcome = await executeDurableToolStep(lease, new AbortController().signal)
      if (scenario !== 'switch') expect(outcome).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
      const digest = await getLearnedStyleDigest(f.userId, f.novelId)
      if (scenario === 'stale') expect(digest).toBe('')
      else expect(digest).toContain(scenario === 'switch' ? '归舟' : '旧文笔')
      await publishDurableEvents(userId, runId)
    })
  })
})
