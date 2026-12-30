import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { listAgentNotifications } from '../../api/lib/agent/notification-feed.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

describe.runIf(available)('authenticated committed Agent notification feed', () => {
  it('uses real owner/run/session/event and visible message receipts, omitting reasoning, unpersisted and replaced messages', () => fixture(async f => {
    const since = new Date(Date.now() - 1000).toISOString()
    const id = randomUUID(), replaced = randomUUID(), missing = randomUUID()
    const actual = '这是作者已可见的正文。'.repeat(30)
    await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running' } })
    await prisma.agentMessage.createMany({ data: [
      { id, runId: f.runId, sessionId: f.sessionId, role: 'assistant', parts: [{ type: 'text', text: actual }] },
      { id: replaced, runId: f.runId, sessionId: f.sessionId, role: 'assistant', parts: [{ type: 'text', text: '已撤回的候选文本' }] },
    ] })
    const append = async (seq: number, type: string, body: object) => prisma.agentRunEvent.create({ data: {
      runId: f.runId, seq, type, payload: { runId: f.runId, seq, type, ts: new Date().toISOString(), ...body }
    } })
    await append(1, 'text.final', { messageId: id, text: '过期事件文本不应作为当前正文摘要', asReasoning: false })
    await append(2, 'text.final', { messageId: missing, text: '未持久化的文本', asReasoning: false })
    await append(3, 'text.final', { messageId: id, text: '隐藏思考', asReasoning: true })
    await append(4, 'text.final', { messageId: replaced, text: '已撤回的候选文本', asReasoning: false })
    await append(5, 'text.final', { messageId: replaced, text: '', asReasoning: false })
    expect((await listAgentNotifications(f.userId, {})).items).toEqual([])
    const result = await listAgentNotifications(f.userId, { since })
    expect(result.items).toMatchObject([{ id: 'agent:' + f.runId + ':message:' + id, sessionId: f.sessionId,
      novelId: f.novelId, runId: f.runId, seq: 1, kind: 'message', title: '测试', body: expect.stringContaining('这是作者已可见的正文') }])
    expect(Array.from(result.items[0].body!).length).toBeLessThanOrEqual(181)
    expect(JSON.stringify(result)).not.toMatch(/未持久化|隐藏思考|已撤回的候选文本|过期事件文本/)
    expect((await listAgentNotifications('different-author', { since, runId: f.runId, sessionId: f.sessionId, throughSeq: 5 })).items).toEqual([])
    expect((await listAgentNotifications(f.userId, { since, runId: f.runId, sessionId: 'another-session', throughSeq: 5 })).items).toEqual([])
    const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE tablename='agent_run_events'`
    expect(indexes.some(index => /type.*created_at/.test(index.indexdef))).toBe(true)
    // Coalesce the truly completed reply in the same committed event batch.
    await append(6, 'text.final', { messageId: id, text: actual, asReasoning: false })
    await append(7, 'run.finished', { status: 'succeeded' })
    await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'completed', finishedAt: new Date() } })
    const terminal = await listAgentNotifications(f.userId, { since, runId: f.runId, sessionId: f.sessionId, throughSeq: 7 })
    expect(terminal.items).toMatchObject([{ id: 'agent:' + f.runId + ':7', kind: 'done', body: expect.stringContaining('这是作者已可见的正文') }])
  }))

  it('pages an owner journal with a stable high-water snapshot and without fetching historical conversation bodies', () => fixture(async f => {
    const since = new Date(Date.now() - 1000).toISOString()
    await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running' } })
    const ids = Array.from({ length: 105 }, () => randomUUID())
    await prisma.agentMessage.createMany({ data: ids.map(id => ({ id, runId: f.runId, sessionId: f.sessionId, role: 'assistant',
      parts: [{ type: 'text', text: '真实已落盘' }] })) })
    await prisma.agentRunEvent.createMany({ data: ids.map((id, i) => ({ runId: f.runId, type: 'text.final', seq: i + 1,
      payload: { runId: f.runId, type: 'text.final', seq: i + 1, ts: new Date().toISOString(), messageId: id, text: '真实已落盘', asReasoning: false } })) })
    const first = await listAgentNotifications(f.userId, { since })
    expect(first.items).toHaveLength(100)
    expect(first.nextCursor).toBeTruthy()
    const second = await listAgentNotifications(f.userId, { since, after: first.nextCursor })
    expect(second.items).toHaveLength(5)
    expect(second.serverAt).toBe(first.serverAt)
    expect(second.nextCursor).toBeUndefined()
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(105)
  }))
})
