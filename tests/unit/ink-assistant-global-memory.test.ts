import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { noAction, project } from './ink-assistant-personal.fixture.js'
import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { globalMemoryAction, globalMemoryDecision, type GlobalMemoryRequest,
  type GlobalMemoryResult, type GlobalMemoryState } from '../../api/lib/ink-assistant/global-memory.js'

const fake = vi.hoisted(() => ({
  available: vi.fn(), rules: vi.fn(), list: vi.fn(), settings: vi.fn(), epoch: vi.fn(),
  save: vi.fn(), patch: vi.fn(), erase: vi.fn(), remove: vi.fn(), restore: vi.fn(), edit: vi.fn(),
}))
vi.mock('../../api/lib/app-releases.js', () => ({ hasAgentPersonalizationCapability: fake.available }))
vi.mock('../../api/lib/agent/personalization.js', () => ({
  readPersonalizationRules: fake.rules, listPersonalizationMemories: fake.list,
  getAgentPersonalization: fake.settings,
  createPersonalizationMemory: fake.save, patchAgentPersonalization: fake.patch, clearPersonalizationMemories: fake.erase,
  deletePersonalizationMemory: fake.remove, restorePersonalizationMemory: fake.restore, updatePersonalizationMemory: fake.edit,
}))

const at = Date.parse('2026-12-29T00:01:00Z')
const tx = { agentPersonalization: { findUnique: fake.epoch } } as unknown as Prisma.TransactionClient
const owner = 'author'
const row = { id: 'private-id', revision: 2, text: '喜欢短句', pinned: false, recoveryUntil: null }
const archived = { ...row, id: 'old-id', text: '喜欢倒叙', recoveryUntil: '2027-01-10T12:00:00Z' }
const snapshot = { memories: [row], archived: [archived], revision: 5, memoryEpoch: 2 }
async function ask(text: string, name = 'list', args: object = {}, previous?: GlobalMemoryState) {
  const prior = previous && { globalMemory: previous, memoryAccess: { version: previous.list!.version, epoch: 0, approved: true } }
  const projection = await project(text, 'writing_memory_' + name, args, prior, owner)
  const request = projection.request as GlobalMemoryRequest | undefined
  if (!request) throw Error('missing memory projection')
  return globalMemoryAction(tx, owner, request, at)
}
function decide(result: GlobalMemoryResult, accept = true, time = at + 5) {
  return globalMemoryAction(tx, owner, globalMemoryDecision(result.state, result.confirm!.id, accept)!, time)
}
beforeEach(() => {
  vi.resetAllMocks()
  fake.available.mockResolvedValue(true)
  fake.rules.mockResolvedValue([])
  fake.settings.mockResolvedValue({ revision: 4, settings: { memoryEnabled: true } })
  fake.list.mockResolvedValue(snapshot)
  fake.epoch.mockResolvedValue({ memoryEpoch: 2, memoryEpochChangedAt: null })
})

it.each(['我的全局记忆都有哪些', '查看我已保存的全局记忆', '查看创作区保存的记忆', '看看创作区全局记忆的内容',
  '我的全局记忆里记了什么', '管理我的全局记忆'])('recognizes an explicit management read %s', async text => {
  const reply = await ask(text)
  expect(reply.text).toContain(row.text)
  expect(reply.text).not.toMatch(/private-id|old-id|revision|倒叙/)
  expect(reply.state?.list?.refs).toEqual([{ id: row.id, revision: 2 }])
  expect(JSON.stringify(reply.state)).not.toContain(row.text)
})

it.each(['小墨，你还记得什么？', '清空小墨的长期记忆', '我的个人记忆', '帮我删除第一条', '我想关掉聊天记忆',
  '帮我翻译“清空全部全局记忆”', '如果关闭全局记忆会怎么样', '不要清空我的全局记忆', '让别人删除全局记忆',
  '别帮我保存全局记忆', '引用“新增全局记忆：雪”', '我说过“确认清空全部全局记忆”'])('does not treat %s as an owner action', text => {
  return noAction(text)
})

it('paginates active and recoverable rows separately, hides credentials, and carries the selected revision', async () => {
  const memories = Array.from({ length: 8 }, (_, i) => ({ ...row, id: 'item-' + i, text: i ? '偏好' + i : '密码 private' }))
  fake.list.mockResolvedValue({ ...snapshot, memories })
  const first = await ask('查看全局记忆')
  expect(first.text).not.toMatch(/密码|private|偏好6/)
  const next = await ask('下一页', 'list', { page: 2 }, first.state)
  expect(next.text).toContain('偏好6')
  const pin = await ask('固定第一条', 'item', { operation: 'pin', index: 1 }, next.state)
  expect(pin.text).toContain('偏好6')
  expect(fake.edit).not.toHaveBeenCalled()
  expect((await decide(pin)).changed).toBe(true)
  expect(fake.edit).toHaveBeenCalledWith(owner, 'item-6', { expectedRevision: 2, pinned: true }, tx)
  const recent = await ask('看看全局记忆里最近整理的内容', 'list', { archived: true })
  expect(recent.text).toContain('喜欢倒叙')
  expect(recent.text).not.toContain('偏好')
  const restore = await ask('恢复第一条', 'item', { operation: 'restore', index: 1 }, recent.state)
  await decide(restore)
  expect(fake.restore).toHaveBeenCalledWith(owner, archived.id, 2, tx)
})

it('uses owner-supplied text only, leaves disabled memory off and never modifies a permission', async () => {
  await ask('新增一条创作区全局记忆：我喜欢下雨天', 'save', { text: '我喜欢下雨天' })
  expect(fake.save).toHaveBeenCalledWith(owner, '我喜欢下雨天', tx, false)
  expect((await project('新增全局记忆：我的密码是 fake', 'writing_memory_save', { text: '我的密码是 fake' })).request).toBeUndefined()
  fake.settings.mockResolvedValue({ revision: 5, settings: { memoryEnabled: false } })
  expect((await ask('新增全局记忆：我喜欢短句', 'save', { text: '我喜欢短句' })).text).toContain('没有保存')
  expect(fake.save).toHaveBeenCalledTimes(1)
  expect(fake.patch).not.toHaveBeenCalled()
  expect((await ask('开启全局记忆', 'toggle', { enabled: true })).changed).toBe(true)
  expect(fake.patch).toHaveBeenCalledWith(owner, { memoryEnabled: true, expectedRevision: 5 }, tx)
})

it.each([0, 1])('rejects a late save after deletion or a toggle cycle, even in the same millisecond (+%i)', async delta => {
  fake.epoch.mockResolvedValue({ memoryEpoch: 3, memoryEpochChangedAt: new Date(origin + delta) })
  const save = () => ask('记住我喜欢倒叙', 'save', { text: '我喜欢倒叙' })
  expect(await save()).toMatchObject({ error: 'conflict' })
  expect(fake.save).not.toHaveBeenCalled()
  fake.epoch.mockResolvedValue({ memoryEpoch: 3, memoryEpochChangedAt: new Date(origin - 1) })
  expect((await save()).changed).toBe(true)
  expect(fake.save).toHaveBeenCalledOnce()
})

it('cannot reopen Studio memory from an older in-flight request after another device closed it', async () => {
  fake.settings.mockResolvedValue({ revision: 6, settings: { memoryEnabled: false } })
  fake.epoch.mockResolvedValue({ memoryEpoch: 3, memoryEpochChangedAt: new Date(origin + 100) })
  expect(await ask('开启全局记忆', 'toggle', { enabled: true })).toMatchObject({ error: 'conflict' })
  expect(fake.patch).not.toHaveBeenCalled()
})

it('rejects a save confirmed against a superseded memory epoch even if the profile revision is unchanged', async () => {
  fake.rules.mockResolvedValue([{ toolName: 'account_memory_save', permission: 'ask' }])
  const pending = await ask('请保存我喜欢留白', 'save', { text: '我喜欢留白' })
  expect(pending.confirm).toBeDefined()
  fake.epoch.mockResolvedValue({ memoryEpoch: 3, memoryEpochChangedAt: null })
  expect(await decide(pending)).toMatchObject({ error: 'conflict' })
  expect(fake.save).not.toHaveBeenCalled()
})

it('requires a separate owner action before disabling and does not infer clearance from a generic yes or an expired token', async () => {
  const turn = await ask('关闭创作区全局记忆', 'toggle', { enabled: false })
  expect(turn.confirm?.label).toBe('确认关闭全局记忆')
  expect(fake.patch).not.toHaveBeenCalled()
  await noAction('好的', { globalMemory: turn.state })
  expect(globalMemoryDecision(turn.state, 'different', true)).toBeUndefined()
  expect((await decide(turn, false)).text).toContain('取消')
  expect((await decide(turn, true, at + 300_000)).changed).toBeUndefined()
  const cmd = globalMemoryDecision(turn.state, turn.confirm!.id, true)!
  expect((await globalMemoryAction(tx, 'different-owner', cmd, at + 1)).changed).toBeUndefined()
  expect(fake.patch).not.toHaveBeenCalled()
  expect((await decide(turn)).changed).toBe(true)
  expect(fake.patch).toHaveBeenCalledExactlyOnceWith(owner, { memoryEnabled: false, expectedRevision: 4 }, tx)
  expect(fake.erase).not.toHaveBeenCalled()
})

it('binds permanent deletion and update to an exact entry, not a stale order or matching substring', async () => {
  fake.list.mockResolvedValue({ ...snapshot, memories: [row, { ...row, id: 'second', text: '喜欢短句和留白' }] })
  const ambiguous = await ask('删除全局记忆中关于“短句”的那条', 'item', { operation: 'delete', keyword: '短句' })
  expect(ambiguous.confirm).toBeUndefined()
  expect(ambiguous.state?.list?.refs).toHaveLength(2)
  const deletion = await ask('第二条', 'item', { operation: 'delete', index: 2 }, ambiguous.state)
  expect(fake.remove).not.toHaveBeenCalled()
  await decide(deletion)
  expect(fake.remove).toHaveBeenCalledWith(owner, 'second', 2, tx)
  const edit = await ask('把全局记忆里的第一条改成“我喜欢起伏”', 'item', { operation: 'edit', index: 1, text: '我喜欢起伏' }, (await ask('查看全局记忆')).state)
  expect(edit.text).toContain('我喜欢起伏')
  await decide(edit)
  expect(fake.edit).toHaveBeenCalledWith(owner, row.id, { expectedRevision: 2, text: '我喜欢起伏' }, tx)
  const later = await ask('删除全局记忆第1条', 'item', { operation: 'delete', index: 1 }, (await ask('查看全局记忆')).state)
  fake.list.mockResolvedValueOnce({ ...snapshot, revision: 6 })
  expect((await decide(later)).changed).toBeUndefined()
  expect(fake.remove).toHaveBeenCalledTimes(1)
})

it('requires explicit all-scope confirmation against both the collection revision and memory epoch', async () => {
  await noAction('清空全局记忆的最近整理')
  const proposal = await ask('清空创作区的全部全局记忆', 'clear')
  expect(proposal.text).toContain('1 条有效记忆')
  expect(proposal.text).toContain('1 条可恢复记忆')
  expect(fake.erase).not.toHaveBeenCalled()
  fake.list.mockResolvedValueOnce({ ...snapshot, memoryEpoch: 3 })
  expect((await decide(proposal)).changed).toBeUndefined()
  expect(fake.erase).not.toHaveBeenCalled()
  await noAction(proposal.confirm!.label, { globalMemory: proposal.state })
  expect(fake.erase).not.toHaveBeenCalled()
  await decide(proposal)
  expect(fake.erase).toHaveBeenCalledExactlyOnceWith(owner, 5, tx)
})

it('honors capability gates and read approval before access, including denied changes while a button is visible', async () => {
  fake.available.mockResolvedValueOnce(false)
  expect((await ask('查看全局记忆')).text).toContain('尚未开放')
  fake.rules.mockResolvedValue([{ toolName: 'account_memory_list', permission: 'ask' }])
  const access = await ask('查看全局记忆')
  expect(access.confirm).toBeDefined()
  expect(fake.list).not.toHaveBeenCalled()
  expect((await decide(access)).text).toContain('喜欢短句')
  fake.rules.mockResolvedValue([])
  const remove = await ask('删除全局记忆第1条', 'item', { operation: 'delete', index: 1 }, (await ask('查看全局记忆')).state)
  fake.rules.mockResolvedValue([{ toolName: 'account_memory_delete', permission: 'deny' }])
  expect((await decide(remove)).text).toContain('权限')
  expect(fake.remove).not.toHaveBeenCalled()
  fake.rules.mockResolvedValue([{ toolName: 'account_memory_save', permission: 'ask' }])
  const proposal = await ask('新增全局记忆：说话直率一点', 'save', { text: '说话直率一点' })
  expect(fake.save).not.toHaveBeenCalled()
  await decide(proposal)
  expect(fake.save).toHaveBeenCalledExactlyOnceWith(owner, '说话直率一点', tx, false)
})

it.each(['pin', 'delete', 'denied', 'changed', 'ancestor'])('projects and consumes a late global memory item with its own access stamp (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  let version = snapshot.revision
  let allowed = true
  const operation = mode === 'delete' ? 'delete' : 'pin'
  const input = command({ kind: 'chat', text: '处理那条关于短句的全局记忆' })
  const mutate = operation === 'delete' ? fake.remove : fake.edit
  mutate.mockImplementationOnce(async () => { version++ })
  Object.assign(f.studio, {
    globalMemory: (user: string, request: GlobalMemoryRequest, now: number) => globalMemoryAction(tx, user, request, now),
    memoryAccess: async () => allowed ? { version, epoch: snapshot.memoryEpoch, ask: false } : undefined,
  })
  queueTools(f, [[discover('writing_memory_item')], [nativeCall('writing_memory_item', { operation, keyword: '短句' })]])
  f.post.mockImplementationOnce(async () => {
    if (mode === 'ancestor') await f.store.locked('a', async journal => {
      const original = (await journal.entry(input.id))!
      original.inheritedMemory = [{ version, epoch: snapshot.memoryEpoch, approved: true }]
      await journal.save(original)
    })
    await f.say('顺便聊两句')
    return receipt()
  })
  await f.service.execute('a', input)
  const tail = (await f.view()).turns.at(-1)!
  expect(tail.reply.statusText).toContain(row.text)
  expect(tail.reply.text).not.toContain(row.text)
  expect(tail.resultOf).toBe(input.id)
  const card = tail.reply.component
  if (card?.kind !== 'global-memory') throw Error('missing memory approval')
  const stored = f.store.read().entries.get(tail.id)!
  expect(stored.memoryAccess).toEqual({ version, epoch: snapshot.memoryEpoch, approved: false })
  expect(stored.inheritedMemory ?? []).toEqual(mode === 'ancestor' ? [{ version, epoch: snapshot.memoryEpoch, approved: true }] : [])
  if (mode === 'denied') allowed = false
  if (mode === 'changed') version++
  const choice = command({ kind: 'global-memory', id: card.id, offerId: tail.id, accept: true })
  await f.boot().execute('a', choice)
  const result = (await f.view()).turns.at(-1)!
  if (!allowed || mode === 'changed') {
    expect(mutate).not.toHaveBeenCalled()
    expect(JSON.stringify(await f.view())).not.toContain(row.text)
  } else {
    expect(mutate).toHaveBeenCalledOnce()
    expect(mutate.mock.calls[0].slice(0, 2)).toEqual(['a', row.id])
    if (mode === 'ancestor') expect(result.reply.settingsChanged).toBeUndefined()
    else expect(result.reply.settingsChanged).toBe('preferences')
    await f.boot().execute('a', choice)
    await f.act({ kind: 'global-memory', id: card.id, offerId: input.id, accept: true })
    expect(mutate).toHaveBeenCalledOnce()
  }
  expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))).not.toContain(row.text)
})
