import { expect, it } from 'vitest'
import { advanceMemory, recallable } from '../../api/lib/ink-assistant/archive.js'
import { read } from '../../api/lib/ink-assistant/lookup-tools.js'
import { relevantNotes } from '../../api/lib/ink-assistant/memory-notebook.js'
import type { Note, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { fixture, iso, target } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

const personal: Note = { id: 'personal', label: '信号灯', value: '私人偏好', updated: 3, scope: { kind: 'personal' } }
const work: Note = { ...personal, id: 'work', scope: { kind: 'work', novelId: target.novelId }, value: '码头蓝灯', updated: 2 }
const other: Note = { ...work, id: 'other', scope: { kind: 'work', novelId: 'other' }, value: '山顶红灯' }
function query(scope?: string): RecordEntry {
  return { phase: 'done', scope, epoch: 0, version: 1, memoryRevision: 1, fingerprint: 'fixture',
    turn: { id: 'query', at: iso(0), message: '核对信号灯', reply: { text: '' } } }
}
const lookup = (book?: string) => nativeCall('ink_find', { area: 'history', keyword: '信号灯', book })

it('reopens a matched non-adjacent answer by opaque reference and rechecks visibility on every page', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => {
    const old = query()
    old.context = true
    old.turn.id = 'unrelated-internal-id'
    old.turn.reply.text = '港'.repeat(2800) + '第二页结尾'
    await tx.save(old)
    const result = await read(tx, f.studio, 'a', query(), lookup()) as { 之前的对话: { 消息引用: string }[] }
    const messageRef = result.之前的对话[0].消息引用
    expect(messageRef).toHaveLength(24)
    const page = () => read(tx, f.studio, 'a', query(), nativeCall('ink_find', {
      area: 'history', keyword: '信号灯', details: true, messageRef, page: 2,
    }))
    expect(await page()).toMatchObject({ 助理原文: '第二页结尾', 页码: 2, 总页数: 2 })
    old.hidden = true
    await tx.save(old)
    expect(await page()).toMatchObject({ error: 'missing_target' })
  })
})

it.each(['excerpt', 'original'])('excludes a different work embedded in a readable turn from a named %s lookup', async mode => {
  const f = fixture()
  await f.adopt()
  f.studio.booksNamed.mockImplementation(async (_owner, title) => title === target.novelTitle ? [target.novelId] : ['other'])
  f.studio.readable.mockImplementation(async () => ({
    books: new Set([target.novelId, 'other']), sessions: new Map(), chapters: new Map(),
  }))
  await f.store.locked('a', async tx => {
    tx.account.notes.push(other)
    const mixed = query(target.novelId)
    const result = await read(tx, f.studio, 'a', mixed, lookup('山中来信'))
    expect(result).toMatchObject({ 已确认: [['信号灯', other.value, { 范围: '作品' }]] })
    expect(mixed.dependencies).toContainEqual({ book: true, novelId: 'other' })
    mixed.context = true
    mixed.turn.id = 'mixed'
    mixed.turn.reply.text = '另一部的信号灯是' + other.value
    const local = query(target.novelId)
    local.context = true
    local.turn.id = 'local'
    local.dependencies = [{ book: true, novelId: target.novelId }]
    local.turn.reply.text = '本书的信号灯是' + work.value
    await tx.save(local)
    await tx.save(mixed)
    const find = async (book?: string, prior = mixed) => {
      const entry = query(target.novelId)
      const action = { kind: 'chat' as const, text: '核对信号灯', novelId: target.novelId }
      const call = nativeCall('ink_find', { area: 'history', keyword: '信号灯', book, details: mode === 'original' })
      return read(tx, f.studio, 'a', entry, call, { owner: 'a', entry, tx, studio: f.studio, action,
        now: f.state.now, policy: f.policy, plan: 'plus', runtime: { action, version: 1, quoteTargets: [prior.turn.id, entry.turn.id] } })
    }
    expect(JSON.stringify(await find())).toContain(other.value)
    const named = await find(target.novelTitle)
    expect(JSON.stringify(named)).not.toContain(other.value)
    if (mode === 'original') {
      expect(named).toMatchObject({ error: 'missing_target' })
      expect(await find(target.novelTitle, local)).toMatchObject({ 助理原文: local.turn.reply.text })
    } else expect(named).toMatchObject({ 之前的对话: [{ 助理: local.turn.reply.text }] })
  })
})

it.each([undefined, target.novelId, 'other'])('restricts a named history search to the requested work from %s', async scope => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => {
    tx.account.notes.push(personal, work, other)
    const entry = query(scope)
    const result = await read(tx, f.studio, 'a', entry, lookup('《' + target.novelTitle + '》'))
    expect(result).toMatchObject({ 已确认: [['信号灯', work.value, { 范围: '作品' }]] })
    expect(recallable(tx.account, entry, scope)).toBe(true)
    tx.account.version++
    advanceMemory(tx.account, 1, work.scope)
    expect(recallable(tx.account, entry, scope)).toBe(false)
  })
  expect(f.post).not.toHaveBeenCalled()
})

it('never substitutes a private note for a missing, revoked or ambiguous named result', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => {
    tx.account.notes.push(personal, other)
    const search = () => read(tx, f.studio, 'a', query(), lookup(target.novelTitle))
    expect(await search()).toMatchObject({ matched: false })
    tx.account.notes.push(work)
    f.studio.readable.mockResolvedValueOnce({ books: new Set(), sessions: new Map(), chapters: new Map() })
    expect(await search()).toMatchObject({ matched: false })
    f.studio.booksNamed.mockResolvedValueOnce(['book', 'other'])
    expect(await search()).toMatchObject({ error: 'missing_target' })
    f.studio.accountAllowed.mockResolvedValueOnce(false)
    expect(await search()).toMatchObject({ error: 'access_denied' })
  })
})

it('keeps personal preferences available for ordinary conversation in the current editor', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async tx => {
    tx.account.notes.push(personal, work, other)
    const result = await read(tx, f.studio, 'a', query(target.novelId), lookup())
    expect(result).toMatchObject({ 已确认: [
      ['信号灯', personal.value, { 范围: '个人' }], ['信号灯', work.value, { 范围: '作品' }],
    ] })
  })
})

it.each(['changed', 'deleted', 'moved'])('revalidates a surviving chapter when filling a stale shortlist (%s)', async change => {
  const f = fixture()
  const notes = ['first', 'stale', 'reserve', 'last'].map((id, i): Note => ({
    ...work, id, basis: { chapterId: id, savedAt: 1 }, updated: 10 - i,
  }))
  let reads = 0
  f.studio.readable.mockImplementation(async (_owner, refs) => {
    reads++
    const chapters = new Map<string, { novelId: string; savedAt: number }>()
    for (const id of refs.chapters) {
      const changed = id === 'first' && reads > 1
      if (changed && change === 'deleted') continue
      chapters.set(id, { novelId: changed && change === 'moved' ? 'other' : target.novelId,
        savedAt: id === 'stale' || changed && change === 'changed' ? 2 : 1 })
    }
    return { books: new Set([target.novelId]), sessions: new Map(), chapters }
  })
  const result = await relevantNotes(f.studio, 'a', notes, '信号灯', target.novelId, 2, true)
  expect(result.map(note => note.id)).toEqual(['reserve', 'last'])
  expect(reads).toBe(2)
})
