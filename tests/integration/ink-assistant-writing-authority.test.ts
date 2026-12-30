import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../api/config/env.js'
import { prisma } from '../../api/lib/prisma.js'
import { taskSpecSchema } from '../../shared/contracts/task-spec-contracts.js'
import { startAgentLoopRunSchema } from '../../shared/contracts/schemas.js'
import { getAgentToolManifest, getToolByName } from '../../api/lib/agent/tools/registry.js'
import { governedPolicyKey } from '../../api/lib/agent/agents.js'
import { readHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { readEffectiveNativeTooling } from '../../api/lib/agent/native-tool-policy.js'
import { startLoopRunLocked } from '../../api/lib/agent/run-service.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { resumeCandidate } from '../../api/lib/ink-assistant/resume-points.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { queuePayload, studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { available, manuscript, startWriting, withWriter } from '../support/ink-assistant-writing.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'

// This suite imports run-service before the shared support module. Hoist the
// worker boundary here so its static legacy import cannot start a background run.
const executeAgentRun = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun }))

const previous = env.agentDurableRolloutUserIds
afterEach(() => {
  env.agentDurableRolloutUserIds = previous
  vi.unstubAllEnvs()
})

const prompts = {
  plan: '给《雾港来信》创建并保存全文大纲和细纲',
  review: '对《雾港来信》的第一章做一次质量检查',
  build: '给《雾港来信》第一章追加一段林夕的自述并保存',
}
async function order(owner: string, mode: keyof typeof prompts) {
  const { first, novelId } = await manuscript(owner)
  const delivery = await temporaryJournal(owner, async db => {
    const f = fixture()
    const store = postgresInkStore(db)
    const studio = { ...studioBridge(db), plan: f.studio.plan, check: f.studio.check }
    const service = createInkService({ ...f, store, studio, now: () => f.state.now })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const input = command({ kind: 'chat', text: prompts[mode] })
    queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { mode, book: '雾港来信', fresh: true })]], '请确认。')
    expect((await service.execute(owner, input)).component?.kind).toBe('action')
    expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
    const accept = command({ kind: 'actionConfirm', offerId: input.id })
    const reply = await service.execute(owner, accept)
    const saved = await store.locked(owner, journal => journal.entry(accept.id))
    if (!saved?.delivery) throw Error(reply.text)
    expect(saved.phase, reply.text).toBe('queued')
    expect(saved.delivery).toMatchObject({ target: { novelId }, prompt: prompts[mode], mode: 'delegate', protocol: 1 })
    expect(saved.delivery.execution ?? 'build').toBe(mode)
    expect(f.post).toHaveBeenCalledTimes(3)
    return saved.delivery
  })
  return { first, delivery }
}

describe.runIf(available)('小墨原生会话实际模式与权限', () => {
  it.each(['plan', 'review'] as const)('keeps the ordinary %s admission and legacy checkpoint when durable rollout is absent', mode => withWriter(async owner => {
    env.agentDurableRolloutUserIds = []
    const { delivery } = await order(owner, mode)
    const queued = await prisma.agentQueuedRequest.findFirstOrThrow({ where: { id: delivery.queueId, userId: owner, status: 'pending' } })
    const input = startAgentLoopRunSchema.parse(queued.payload)
    expect(readHumanAdmission(queued.payload)?.request).toEqual(queuePayload(delivery))
    const { runId } = await startLoopRunLocked(owner, input, { humanOrigin: 'http',
      queuedRequest: { id: queued.id, revision: queued.revision, independent: true } })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
    expect(run).toMatchObject({ userId: owner, mode, runtimeProtocolVersion: 0, taskRootId: null,
      taskSpec: { responseDeliveryProtocol: 1 } })
    expect(executeAgentRun).toHaveBeenCalledWith(expect.objectContaining({ runId, userId: owner, mode, prompt: prompts[mode] }))
    // No legacy worker runs in this fixture. An interruption must be backed
    // by its terminal event; a status alone is insufficient to offer resume.
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'paused' } })
    expect(await resumeCandidate(prisma, owner, delivery.target)).toBe('attention')
    const event = await prisma.agentRunEvent.create({ data: { runId, seq: 1, type: 'run.paused', payload: {} } })
    expect(await resumeCandidate(prisma, owner, delivery.target)).toEqual({
      kind: 'legacy', sourceRunId: runId, pauseEventId: event.id, taskRootId: null,
    })
  }), 30_000)

  it.each(['plan', 'review', 'build'] as const)('checks every %s registry grant through an admitted task and respects subsequent revocation', mode => withWriter(async owner => {
    // No global rollout or production changes. Only this generated owner can
    // enter plan/review durable execution. Build uses the author protocol.
    env.agentDurableRolloutUserIds = mode === 'build' ? [] : [owner]
    vi.stubEnv('NOVEL_IMPORT_ENABLED', 'true')
    const { delivery, first } = await order(owner, mode)
    const work = await startWriting(owner, delivery)
    const initial = await loadExecutionState(owner, work.runId)
    const task = taskSpecSchema.parse(initial.originalSpec)
    const { configuration } = initial
    expect(configuration.mode).toBe(mode)
    const project = () => withRunLease(work.lease, tx => readEffectiveNativeTooling(tx, work.lease, configuration, task))
    const enabled = await project()
    const grants = new Map(enabled.toolAuthority.map(grant => [grant.name, grant]))
    const definitions = new Set(enabled.tools.map(tool => tool.function.name))
    expect(definitions).toEqual(new Set(grants.keys()))
    expect(definitions.has('execution_context_read')).toBe(true)
    const hidden = new Set(['task_respond', 'goal_read', 'goal_report', 'style_learn'])
    if (task.networkAccess === 'denied') {
      hidden.add('web_search')
      hidden.add('research_dossier_build')
    }
    if (task.networkAccess === 'denied' || task.researchReadAccess === 'denied') hidden.add('web_read')
    const registry = getAgentToolManifest()
    for (const item of registry) {
      const active = item.permission[mode] !== 'deny' && !hidden.has(item.name)
      expect(definitions.has(item.name), item.name).toBe(active)
      if (!active) continue
      const grant = grants.get(item.name)!
      expect(grant.dangerous, item.name).toBe(item.dangerous)
      expect(grant.alwaysConfirm, item.name).toBe(item.alwaysConfirm)
      const key = governedPolicyKey(getToolByName(item.name)!)
      const requireApproval = item.alwaysConfirm || item.permission[mode] === 'ask' || key && key !== 'contentWrite'
      expect(grant.permission, item.name).toBe(requireApproval ? 'ask' : 'allow')
    }
    expect([...definitions].filter(name => !registry.some(item => item.name === name))).toEqual(['execution_context_read'])
    expect((await work.call('chapter_read', { chapterId: first.id })).output).toContain('收报机')
    if (mode === 'plan') {
      const plan = { title: '海图', planKind: 'outline', content: '潮汐先于电报抵达。' }
      await work.call('plan_save', plan)
      expect(await prisma.agentArtifact.findFirstOrThrow({ where: { runId: work.runId, title: plan.title } })).toMatchObject({ content: plan.content })
      const exit = await work.call('plan_exit', { summary: '请核对大纲', steps: [{ title: '按大纲写正文' }] })
      expect(exit.display).toMatchObject({ kind: 'plan' })
    }
    await prisma.agentSession.update({ where: { id: delivery.target.sessionId, userId: owner },
      data: { sandboxMode: 'read_only', toolPolicy: { network: 'deny' } } })
    const revoked = await project()
    const remaining = revoked.toolAuthority.map(item => item.name)
    expect(remaining).toContain('chapter_read')
    for (const name of ['web_search', 'web_read', 'plan_save', 'chapter_write', 'changeset_apply', 'novel_import', 'novel_publish']) {
      expect(remaining, name).not.toContain(name)
    }
    const { frame } = await loadExecutionState(owner, work.runId)
    await pauseDurableTaskForAttention(work.lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
    expect(await resumeCandidate(prisma, owner, delivery.target)).toMatchObject({
      kind: 'durable', sourceRunId: work.runId, taskRootId: work.lease.taskRootId,
    })
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: first.id } })).content).toBe(first.content)
  }), 30_000)
})
