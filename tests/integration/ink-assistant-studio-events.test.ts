import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { createNovelData } from '../../api/lib/data-access.js'
import { BOOTSTRAP_NOVEL_SUMMARY } from '../../shared/contracts/novel-publish.js'
import { observeStudioChanges, type StudioChange } from '../../api/lib/agent/studio-events.js'
import { createAgentSessionData, forkAgentSessionData, updateAgentSessionData } from '../../api/lib/agent/run-service.js'
import { actOnQueuedRequest, enqueueRequest } from '../../api/lib/agent/request-queue.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { admit, available, manuscript, nextOrder, startWriting, withWriter } from '../support/ink-assistant-writing.js'

function isolated(run: (owner: string, hints: StudioChange[]) => Promise<void>) {
  return withWriter(async owner => {
    const hints: StudioChange[] = []
    const stop = observeStudioChanges((userId, hint) => { if (userId === owner) hints.push(hint) })
    try { await run(owner, hints) }
    finally { stop() }
  })
}

describe.runIf(available)('Studio invalidations after actual commits', () => {
  it('notifies creation, successful rename and queue changes once, but no stale or rolled-back writes', () => isolated(async (owner, hints) => {
    const { id: novelId } = await createNovelData(owner, { title: '无声海图', summary: BOOTSTRAP_NOVEL_SUMMARY,
      visibility: 'private', status: 'draft', tags: [] })
    expect(hints.splice(0)).toEqual([{ novelId, library: true, created: true }])
    const { session } = await createAgentSessionData(owner, { novelId, title: '起草' })
    const target = { novelId, sessionId: session.id }
    expect(hints.splice(0)).toEqual([target])
    await updateAgentSessionData(owner, session.id, { title: '校对' })
    await updateAgentSessionData(owner, session.id, { title: '校对' })
    expect(hints.splice(0)).toEqual([target])
    const rollback = Error('rolled back before session commit')
    await expect(forkAgentSessionData(owner, session.id, { onCreated: async () => { throw rollback } })).rejects.toThrow(rollback.message)
    expect(await prisma.agentSession.count({ where: { userId: owner, novelId } })).toBe(1)
    expect(hints).toEqual([])
    const id = randomUUID()
    const input = { ...target, mode: 'build' as const, prompt: '复查第一章', clientRequestId: id }
    expect(await enqueueRequest(owner, id, input, 'http')).toEqual({ id })
    await enqueueRequest(owner, id, input, 'http')
    expect(hints.splice(0)).toEqual([target])
    await actOnQueuedRequest(owner, session.id, id, 'delete', 0)
    await expect(actOnQueuedRequest(owner, session.id, id, 'delete', 0)).rejects.toMatchObject({ code: 'QUEUE_CHANGED' })
    expect(hints).toEqual([target])
  }), 30_000)

  it('wakes the selected active window once for an author supplement and rejects a stale target', () => isolated(async (owner, hints) => {
    const { novelId } = await manuscript(owner)
    const delivery = await nextOrder(owner, novelId, '检查第二章')
    const input = { novelId, sessionId: delivery.target.sessionId }
    await admit(owner, delivery)
    const work = await startWriting(owner, delivery)
    expect(hints.splice(0)).toEqual([input])
    const id = randomUUID()
    const message = { ...input, mode: 'build' as const, prompt: '补充一句，请核对汽笛时间', clientRequestId: id }
    const saved = await enqueueRequest(owner, id, message, 'http', work.runId, true)
    expect(saved.targetRunId).toBe(work.runId)
    expect(await enqueueRequest(owner, id, message, 'http', work.runId, true)).toEqual(saved)
    await expect(enqueueRequest(owner, randomUUID(), message, 'http', randomUUID(), true)).rejects.toThrow()
    expect(hints).toEqual([input])
    expect(await prisma.agentMessage.count({ where: { id: saved.messageId, runId: work.runId, role: 'user' } })).toBe(1)
  }), 30_000)

  it('publishes metadata, pending approval and pause directly, without a second signal when projection catches up', () => isolated(async (owner, hints) => {
    const { first, novelId } = await manuscript(owner, '灯塔灭了，收报室里响起了绵长的汽笛声。'.repeat(150))
    const delivery = await nextOrder(owner, novelId, '将当前会话重命名为汽笛，再从第一章提取文笔。')
    const target = { novelId, sessionId: delivery.target.sessionId }
    await admit(owner, delivery)
    const work = await startWriting(owner, delivery)
    expect(hints.splice(0)).toEqual([target])
    await work.call('session_rename', { title: '汽笛' })
    expect(await prisma.agentSession.findUniqueOrThrow({ where: { id: target.sessionId } })).toMatchObject({ title: '汽笛' })
    expect(hints.splice(0)).toEqual([target])
    const decide = await work.approval('style_profile_extract', { title: '海港', chapterIds: [first.id], authorConfirmed: true })
    expect(hints).toEqual([target])
    const events = await publishDurableEvents(owner, work.runId)
    expect(events.some(event => event.type === 'permission.ask')).toBe(true)
    expect(hints.splice(0)).toEqual([target])
    await decide(false)
    await publishDurableEvents(owner, work.runId)
    expect(hints.splice(0)).toEqual([target])
    const { frame } = await loadExecutionState(owner, work.runId)
    await pauseDurableTaskForAttention(work.lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
    expect(hints).toEqual([target])
    await publishDurableEvents(owner, work.runId)
    await publishDurableEvents(owner, work.runId)
    expect(hints).toEqual([target])
  }), 30_000)
})
