import { project, queue } from '../unit/ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { withWriter } from '../support/ink-assistant-writing.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { changePersonalizationRule, deletePersonalizationMemory, createPersonalizationMemory, getAgentPersonalization, listPersonalizationMemories,
  updatePersonalizationMemory } from '../../api/lib/agent/personalization.js'
import { globalMemoryAction, globalMemoryDecision, type GlobalMemoryRequest, type GlobalMemoryResult,
  type GlobalMemoryState } from '../../api/lib/ink-assistant/global-memory.js'

it('rechecks the receipt on display, explicit quotes, permission changes, one-time approval and deletion', () =>
  withWriter(async owner => temporaryJournal(owner, async db => {
    const text = '喜欢先在门廊听三声钟响'
    await createPersonalizationMemory(owner, text, db)
    const rules = async (permission: 'ask' | 'deny' | 'allow') => {
      const { revision } = await getAgentPersonalization(owner, db)
      await changePersonalizationRule(owner, 'account_memory_list', permission, revision, db)
    }
    const f = fixture()
    const bridge = studioBridge(db)
    const service = createInkService({ ...f, store: postgresInkStore(db), now: () => f.state.now,
      studio: { ...bridge, plan: f.studio.plan, check: f.studio.check } })
    const read = () => command({ kind: 'chat', text: '查看我已保存的全局记忆' })
    const quote = (turnId: string) => service.execute(owner, command({ kind: 'chat', text: '这条为什么会被保存？', replyTo: { turnId, side: 'ink' } }))
    const view = async () => JSON.stringify((await service.view(owner)).turns)
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const original = read()
    queue(f, 'writing_memory_list')
    expect((await service.execute(owner, original)).statusText).toContain(text)
    expect(await view()).toContain(text)
    await quote(original.id)
    expect(f.post).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain(text)
    await rules('deny')
    expect(await view()).not.toContain(text)
    expect(JSON.stringify(await service.execute(owner, original))).not.toContain(text)
    await quote(original.id)
    expect(f.post).toHaveBeenCalledTimes(4)
    await rules('ask')
    const request = read()
    queue(f, 'writing_memory_list')
    const { component } = await service.execute(owner, request)
    if (component?.kind !== 'global-memory') throw Error('expected explicit permission request')
    expect(await view()).not.toContain(text)
    const approve = command({ kind: 'global-memory', offerId: request.id, id: component.id, accept: true })
    expect((await service.execute(owner, approve)).text).toContain(text)
    expect(await view()).toContain(text)
    const { memories: [item] } = await listPersonalizationMemories(owner, db)
    await deletePersonalizationMemory(owner, item.id, item.revision, db)
    expect(await view()).not.toContain(text)
    await rules('allow')
    expect(await view()).not.toContain(text)
    await quote(approve.id)
    expect(f.post).toHaveBeenCalledTimes(7)
  })), 30_000)

type Db = Prisma.TransactionClient
async function isolated(run: (tx: Db, owner: string, other: string) => Promise<void>) {
  // The official preference/memory functions use Prisma delegates. Exercise the
  // real constraints in the test database with synthetic accounts, then roll back.
  const owner = randomUUID(), other = randomUUID(), rollback = new Error('discard global memory fixtures')
  await prisma.$transaction(async tx => {
    await tx.user.createMany({ data: [owner, other].map(id => ({ id, nickname: id.slice(-12), passwordHash: 'test-only' })) })
    await run(tx, owner, other)
    throw rollback
  }, { timeout: 20000 }).catch(error => { if (error !== rollback) throw error })
}

function client(tx: Db, owner: string) {
  const now = Date.now()
  async function ask(text: string, name = 'list', args: object = {}, previous?: GlobalMemoryState) {
  const prior = previous && { globalMemory: previous, memoryAccess: { version: previous.list!.version, epoch: 0, approved: true } }
  const projection = await project(text, 'writing_memory_' + name, args, prior, owner)
  const request = projection.request as GlobalMemoryRequest | undefined
  if (!request) throw Error('missing memory projection')
  return globalMemoryAction(tx, owner, request, now)
}
  const confirm = (answer: GlobalMemoryResult, accept = true) => {
    const request = globalMemoryDecision(answer.state, answer.confirm!.id, accept)
    if (!request) throw new Error('Missing server proposal')
    return globalMemoryAction(tx, owner, request, now + 1)
  }
  return { ask, confirm, read: () => listPersonalizationMemories(owner, tx) }
}

it('keeps Studio memory on the authenticated owner and compare-and-swaps selection and confirmation', () =>
  isolated(async (tx, owner, other) => {
    const app = client(tx, owner)
    await createPersonalizationMemory(other, '另一个合成用户的内容', tx)
    expect((await app.ask('新增一条创作区全局记忆：我习惯先列结论', 'save', { text: '我习惯先列结论' })).changed).toBe(true)
    const list = await app.ask('查看我已保存的全局记忆')
    expect(list.text).toContain('我习惯先列结论')
    expect(list.text).not.toContain('另一个合成用户')
    const draft = await app.ask('把第一条改成我习惯先讲结局', 'item', { operation: 'edit', index: 1, text: '我习惯先讲结局' }, list.state)
    expect(draft.confirm).toBeDefined()
    expect((await app.read()).memories[0].text).toBe('我习惯先列结论')
    expect((await client(tx, other).confirm(draft)).changed).toBeUndefined()
    expect((await app.confirm(draft)).changed).toBe(true)
    expect((await app.read()).memories[0].text).toBe('我习惯先讲结局')
    expect((await app.confirm(draft)).changed).toBeUndefined()
    const stale = await app.ask('删除创作区全局记忆第一条', 'item', { operation: 'delete', index: 1 }, (await app.ask('查看全局记忆')).state)
    const row = (await app.read()).memories[0]
    await updatePersonalizationMemory(owner, row.id, { text: '人工已修改', expectedRevision: row.revision }, tx)
    expect((await app.confirm(stale)).changed).toBeUndefined()
    expect((await app.read()).memories[0].text).toBe('人工已修改')
    expect((await client(tx, other).read()).memories[0].text).toBe('另一个合成用户的内容')
  }))

it('distinguishes disabling from deletion, restores only recoverable rows and rechecks the whole clear scope', () =>
  isolated(async (tx, owner) => {
    const app = client(tx, owner)
    await createPersonalizationMemory(owner, '保留语气自然', tx)
    const archived = await createPersonalizationMemory(owner, '不喜欢长句', tx)
    await tx.agentPersonalizationMemory.update({ where: { id: archived.id, userId: owner },
      data: { activeSlot: null, lastChange: 'capacity', recoveryUntil: new Date(Date.now() + 86400000) } })
    const before = await app.ask('清空创作区的全部全局记忆', 'clear')
    expect(before.text).toContain('1 条有效记忆')
    expect(before.text).toContain('1 条可恢复记忆')
    const recent = await app.ask('看看全局记忆里最近整理的内容', 'list', { archived: true })
    expect(recent.text).toContain('不喜欢长句')
    const restore = await app.ask('恢复第一条', 'item', { operation: 'restore', index: 1 }, recent.state)
    expect((await app.confirm(restore)).changed).toBe(true)
    expect((await app.read()).memories).toHaveLength(2)
    expect((await app.confirm(before)).changed).toBeUndefined()
    const disable = await app.ask('关闭创作区全局记忆', 'toggle', { enabled: false })
    expect((await getAgentPersonalization(owner, tx)).settings.memoryEnabled).toBe(true)
    expect((await app.confirm(disable)).changed).toBe(true)
    expect((await getAgentPersonalization(owner, tx)).settings.memoryEnabled).toBe(false)
    expect((await app.ask('新增全局记忆：不应该保存', 'save', { text: '不应该保存' })).changed).toBeUndefined()
    expect((await app.read()).memories).toHaveLength(2)
    const proposal = await app.ask('清空全部全局记忆', 'clear')
    expect((await app.confirm(proposal)).changed).toBe(true)
    const after = await app.read()
    expect(after.memories).toHaveLength(0)
    expect(after.archived).toHaveLength(0)
    expect((await getAgentPersonalization(owner, tx)).settings.memoryEnabled).toBe(false)
  }))

it('observes a rule change while confirmation is pending and never sets an allow override', () =>
  isolated(async (tx, owner) => {
    const app = client(tx, owner)
    await createPersonalizationMemory(owner, '保留我写的短句', tx)
    const deletion = await app.ask('删除全局记忆第1条', 'item', { operation: 'delete', index: 1 }, (await app.ask('查看全局记忆')).state)
    const rules = [{ toolName: 'account_memory_delete', permission: 'deny' }]
    await tx.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: rules } })
    expect((await app.confirm(deletion)).text).toContain('权限')
    expect((await app.read()).memories).toHaveLength(1)
    expect((await tx.agentPersonalization.findUnique({ where: { userId: owner } }))?.toolRules).toEqual(rules)
  }))
