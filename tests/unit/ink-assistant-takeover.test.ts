import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { command, fixture, target, address } from './ink-assistant.fixture.js'
import { creationRequest } from '../../api/lib/ink-assistant/writing-admission.js'
import type { Prisma } from '@prisma/client'
import { matchesAuthor, verifyResumeSource } from '../../api/lib/ink-assistant/author-queue.js'
import { ownsDraft, queuePayload, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'

const point = { kind: 'durable' as const, taskRootId: randomUUID(), pauseEventId: randomUUID(), sourceRunId: randomUUID() }
const resume = '帮我继续《雾港来信》「灯塔下的信」暂停的任务'
const start = '帮我新建一本小说《海潮》并写好大纲，背景是海边小镇。'
async function writer() {
  const f = fixture()
  const resumeCandidate = vi.fn<NonNullable<StudioBridge['resumeCandidate']>>(async () => point)
  f.studio.taskState.mockResolvedValue(null)
  Object.assign(f.studio, { resumeCandidate })
  const step = async (req: ReturnType<typeof command>, name: string, args: object) => {
    queueTools(f, [[discover(name)], [nativeCall(name, args)]], '请核对。')
    const reply = await f.service.execute('a', req)
    const confirm = command({ kind: 'actionConfirm', offerId: req.id })
    return { reply, confirm, accept: () => f.service.execute('a', confirm) }
  }
  const request = () => step(command({ kind: 'chat', text: resume }), 'studio_task_manage',
    { action: 'resume', session: target.title, book: target.novelTitle })
  const choose = (text = '第二个') => step(command({ kind: 'chat', text }), 'studio_target_choose', { index: 2 })
  const status = () => step(command({ kind: 'chat', text: '帮我接手当前暂停的任务', ...address }), 'studio_task_status', { current: true })
  await f.adopt()
  return { ...f, resumeCandidate, step, request, choose, status }
}

describe('writing from the private assistant, using the author’s own instruction', () => {
  it.each(['帮我新建一本小说《夜灯》', '创建一部新作品，写悬疑故事', '开一本新书', '帮我创作一篇科幻小说'])('understands %s', text => {
    expect(creationRequest(text, '小墨')).toBeDefined()
  })
  it.each(['帮我写一本书的简介', '新建作品要怎么做？', '帮我新建一本小说，先别执行', '只是举例，创建作品',
    '“帮我新建一本书”是什么意思', '创建一部作品不要扣费', '创建新书《甲》或《乙》', '写小说大纲', '建个书架', '写一个故事', '写个故事逗我开心', '帮我写《雾港来信》', '写本书的结尾'])('does not initialize for %s', text => {
    expect(creationRequest(text, '小墨')).toBeUndefined()
  })
  it('starts without a selected work, stays private and rejects duplicate order IDs and titles', async () => {
    const f = await writer()
    const first = command({ kind: 'chat', text: start })
    f.studio.hasBook.mockResolvedValue(false)
    f.studio.target.mockImplementation(async () => f.studio.send.mock.calls.at(-1)?.[1].target ?? null)
    const action = await f.step(first, 'novel_initialize', { title: '海潮' })
    expect(f.studio.send).not.toHaveBeenCalled()
    await action.accept()
    await f.boot().execute('a', first)
    expect(f.studio.send).toHaveBeenCalledOnce()
    const delivery = f.studio.send.mock.calls[0][1]
    expect(delivery).toMatchObject({ prompt: start, protocol: 1, initialize: true, newSession: true })
    const accepted = { ...f.store.read().entries.get(action.confirm.id)!, phase: 'pending' as const }
    expect(matchesAuthor(accepted, delivery)).toBe(true)
    const payload = queuePayload(delivery)
    expect(payload).toMatchObject({ mode: 'build', agentQuestionProtocol: 2, agentWritingProtocol: 1 })
    const receipt = { ...payload, inkOrigin: { version: 1, name: delivery.sender, newSession: true } }
    expect(ownsDraft(JSON.parse(JSON.stringify(receipt)), delivery)).toBe(true)
    expect(ownsDraft(JSON.parse(JSON.stringify({ ...receipt, agentWritingProtocol: undefined })), delivery)).toBe(false)
    await f.say('创建作品《雾港来信》')
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('reaches the selected original checkpoint only once, ignoring the editor on a different work', async () => {
    const f = await writer()
    const { confirm: first, accept } = await f.request()
    expect(f.studio.send).not.toHaveBeenCalled()
    await accept()
    await f.boot().execute('a', first)
    expect(f.resumeCandidate).toHaveBeenCalledWith('a', target)
    expect(f.studio.send).toHaveBeenCalledOnce()
    const d = f.studio.send.mock.calls[0][1]
    expect(d).toEqual({ queueId: first.id, protocol: 1, sender: '小墨', prompt: resume, mode: 'delegate', target, resume: point })
    expect(matchesAuthor({ ...f.store.read().entries.get(first.id)!, phase: 'pending' }, d)).toBe(true)
    expect(f.post).toHaveBeenCalledTimes(3)
  })
  it('binds the original instruction when the user chooses the second matching session', async () => {
    const f = await writer()
    const other = { ...target, sessionId: 'other' }
    f.studio.lookup.mockResolvedValue([other, target])
    const read = await f.studio.readable('a', { sessions: new Set([target.sessionId, other.sessionId]), books: new Set(), chapters: new Set() })
    read.sessions.set(other.sessionId, other.novelId)
    f.studio.readable.mockResolvedValue(read)
    const { reply } = await f.request()
    expect(reply.component).toMatchObject({ kind: 'target' })
    expect(f.studio.send).not.toHaveBeenCalled()
    await (await f.choose()).accept()
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ prompt: resume, target, resume: point })
  })
  it('keeps both the original author order and the narrowed title picker through repeated disambiguation', async () => {
    const f = await writer()
    const other = { ...target, sessionId: 'other' }
    f.studio.lookup.mockResolvedValue([other, target])
    const read = await f.studio.readable('a', { sessions: new Set([target.sessionId, other.sessionId]), books: new Set(), chapters: new Set() })
    read.sessions.set(other.sessionId, other.novelId)
    f.studio.readable.mockResolvedValue(read)
    await f.request()
    await f.say(target.title)
    const original = (await f.view()).turns.find(t => t.message === resume)!
    await f.say('「' + target.title + '」')
    expect(f.studio.send).not.toHaveBeenCalled()
    const choice = await f.step(command({ kind: 'chat', text: '第二个', replyTo: { turnId: original.id, side: 'ink' } }), 'studio_target_choose', { index: 2 })
    await choice.accept()
    expect(f.studio.send).toHaveBeenCalledOnce()
    const delivery = f.studio.send.mock.calls[0][1]
    expect(delivery).toMatchObject({ prompt: resume, target, resume: point })
    const turns = f.store.read().entries
    const entry = { ...turns.get(delivery.queueId)!, phase: 'pending' as const }
    const narrowed = turns.get(entry.confirmedAction!.source)!
    const first = turns.get(narrowed.targetFrom!)!
    expect([entry.turn.message, narrowed.turn.message, first.turn.message]).toEqual([undefined, '第二个', resume])
    const tx = { $queryRaw: async (_parts: unknown, owner: string, id: string) =>
      owner === 'a' && turns.has(id) ? [{ data: turns.get(id) }] : [] } as unknown as Prisma.TransactionClient
    const verify = () => verifyResumeSource(tx, 'a', entry, delivery)
    expect(await verify()).toBe(true)
    for (const source of [narrowed, first]) {
      source.hidden = true
      expect(await verify()).toBe(false)
      source.hidden = false
      const card = first.turn.reply.component
      first.turn.reply.component = { kind: 'target', options: [other] }
      expect(await verify()).toBe(false)
      first.turn.reply.component = card
    }
    first.turn.message = '只是看一下，不要恢复'
    expect(await verify()).toBe(false)
  })
  it('reports a failed initial dispatch as retained and never as an author edit', async () => {
    const f = await writer()
    f.state.status = 'held'
    const answer = await f.act({ kind: 'delegate', text: '请核对灯塔的位置。', ...address })
    expect(answer.text).toContain('待发队列')
    expect(answer.component).toMatchObject({ kind: 'task', status: 'attention' })
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('will not renumber the second choice after access to the first is revoked', async () => {
    const f = await writer()
    f.studio.lookup.mockResolvedValue([{ ...target, sessionId: 'no-longer-visible' }, target])
    await f.request()
    await (await f.choose()).accept()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['completed','running','queued','question','approval','attention','ended','missing'] as const)('keeps existing %s work untouched', async state => {
    const f = await writer()
    f.resumeCandidate.mockResolvedValue(state)
    const { reply } = await f.status()
    expect(reply.text).not.toBe('')
    expect(reply.links).toContainEqual({ kind: 'session', ...address, title: target.title })
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain(state)
    const rejected = await f.request()
    expect(rejected.reply.component).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('does not disclose the status of an inspected task without task metadata access', async () => {
    const f = await writer()
    f.studio.accountAllowed.mockImplementation(async (_owner, tools) => !tools.includes('task_context_list'))
    const result = await f.status()
    expect(result.reply.links).toBeUndefined()
    expect(f.studio.taskState).not.toHaveBeenCalled()
    expect(f.resumeCandidate).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('checks status without starting, respects quota, and never executes a quoted command', async () => {
    const f = await writer()
    await f.status()
    expect(f.resumeCandidate).toHaveBeenCalledOnce()
    f.state.limit = { reply: { text: '要等额度恢复。' } }
    expect((await (await f.request()).accept()).text).toContain('额度')
    f.state.limit = null
    await f.say('这里有句台词“' + resume + '”，看看语气')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
