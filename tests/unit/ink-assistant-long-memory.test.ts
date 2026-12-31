import { recoverConversation, recallExcerpt, recallTerms, recallScore } from '../../api/lib/ink-assistant/archive.js'
import { memoryReview, eraseItem, personalNote, workNote } from './ink-assistant-memory.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'
import { discover, queueTools, nativeCall } from './ink-assistant-native.fixture.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fixture, command, receipt, iso } from './ink-assistant.fixture.js'
import { relevantNotes } from '../../api/lib/ink-assistant/memory-notebook.js'
import { compact, noteContext, selectedNotes } from '../../api/lib/ink-assistant/memory-context.js'
import { conversationContext } from '../../api/lib/ink-assistant/model.js'
import { workReference } from '../../api/lib/ink-assistant/studio-context.js'
import type { Note, RecordEntry } from '../../api/lib/ink-assistant/store.js'

describe('decisions and personal memories in one long conversation', () => {
  it('remembers a name and a voice preference in one natural message, retracting just the selected preference', async () => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, { subject: 'author_private', target: 'user_address', value: '阿夏' }, personalNote('交流偏好', '汇报先说结果，少用表情'))
    queueTools(f, [[discover('assistant_memory_save')], [nativeCall('user_address_preference_update', { name: '阿夏' }),
      nativeCall('assistant_memory_save', { label: '交流偏好', value: '汇报先说结果，少用表情' })]])
    await f.say('以后叫我阿夏，汇报先说结果，少用表情。')
    const initial = await f.service.memories('a')
    expect(initial.items.map(n => n.value)).toEqual(['汇报先说结果，少用表情', '阿夏'])
    expect(new Set(initial.items.map(n => n.origin))).toEqual(new Set([(await f.view()).turns.at(-1)!.id]))
    expect(f.post).toHaveBeenCalledTimes(3)
    const voice = JSON.stringify(f.model.prepare.mock.calls[0][0])
    expect(voice).toContain('阿夏')
    expect(voice).toContain('少用表情')
    await f.say('这次详细讲讲')
    expect((await f.view()).version).toBe(initial.version)
    memoryReview(f, eraseItem('author_private', '交流偏好'))
    queue(f, 'assistant_memory_forget', { id: initial.items[0].id })
    await f.say('恢复默认语气')
    expect((await f.service.memories('a')).items).toMatchObject([{ label: '称呼', value: '阿夏' }])
    f.state.plan = null
    await f.say('忘掉刚才那个称呼')
    expect((await f.service.memories('a')).items).toHaveLength(1)
    const last = await f.service.memories('a')
    const calls = f.post.mock.calls.length
    await f.act({ kind: 'forget', noteId: last.items[0].id, version: last.version, manage: true })
    expect(f.post).toHaveBeenCalledTimes(calls)
    expect((await f.service.memories('a')).items).toHaveLength(0)
  })
  it('keeps independent likes, updates a changed preference, and never changes a public profile', async () => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, personalNote('喜好·推理小说', '我喜欢推理小说'))
    queue(f, 'assistant_memory_save', { label: '喜好·推理小说', value: '我喜欢推理小说' })
    await f.say('我喜欢推理小说。')
    memoryReview(f, personalNote('喜好·桂花乌龙茶', '我喜欢桂花乌龙茶'))
    queue(f, 'assistant_memory_save', { label: '喜好·桂花乌龙茶', value: '我喜欢桂花乌龙茶' })
    await f.say('我喜欢桂花乌龙茶。')
    memoryReview(f, personalNote('喜好·推理小说', '我不喜欢推理小说', 'memory_correct'))
    queue(f, 'assistant_memory_save', { label: '喜好·推理小说', value: '我不喜欢推理小说' })
    await f.say('我不喜欢推理小说。')
    memoryReview(f, personalNote('笔名', '望舒'))
    queue(f, 'assistant_memory_save', { label: '笔名', value: '望舒' })
    await f.say('我的笔名是望舒。')
    const { items } = await f.service.memories('a')
    expect(items.map(n => n.value)).toEqual(['望舒', '我不喜欢推理小说', '我喜欢桂花乌龙茶'])
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(await f.service.workMemory('a', 'book', 'thread')).toMatchObject({ facts: [] })
  })
  it('keeps a deliberate clue scoped to a single book, corrects it and never turns a proposal into a decision', async () => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, workNote('周五伏笔', '周五停航，林汐却登了船，这是我埋的伏笔', '雾港来信'))
    queue(f, 'assistant_memory_save', { label: '周五伏笔', value: '周五停航，林汐却登了船，这是我埋的伏笔', book: '雾港来信' })
    await f.say('《雾港来信》周五停航，林汐却登了船，这是我埋的伏笔。')
    const notes = () => f.store.read().account.notes
    expect(notes()).toHaveLength(1)
    const id = notes()[0].id
    expect(workReference(notes(), 'book', '林汐在周五登船是时间矛盾吗？')).toContain('我埋的伏笔')
    expect(workReference(notes(), 'elsewhere', '周五登船')).toBeNull()
    await f.say('要不让林汐其实没上船？', 'book')
    await f.say('试试结局 B', 'book')
    await f.say('角色说「以后叫我阿夏」', 'book')
    await f.say('这次只查时间线。', 'book')
    expect(notes()).toHaveLength(1)
    memoryReview(f, workNote('周五伏笔', '周五那段确实写错了', undefined, 'memory_correct'))
    queue(f, 'assistant_memory_save', { label: '周五伏笔', value: '周五那段确实写错了', book: '雾港来信' })
    await f.say('我换主意了，周五那段确实写错了。', 'book')
    expect(notes()).toMatchObject([{ id, value: '周五那段确实写错了' }])
    expect(workReference(notes(), 'book', '核对周五')).not.toContain('我埋的伏笔')
    memoryReview(f, workNote('结局', '决定采用结局 B'))
    queue(f, 'assistant_memory_save', { label: '结局', value: '决定采用结局 B', book: '雾港来信' })
    await f.say('决定采用结局 B。', 'book')
    expect(notes()).toHaveLength(2)
    expect(workReference(notes(), 'book', '选定结局了吗')).toContain('结局 B')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
  it('revalidates source revisions, edits an exact item and does not add synthetic management messages', async () => {
    const f = fixture()
    await f.adopt()
    const source = command({ kind: 'chat', text: '帮我看看第一章。', novelId: 'book' })
    queue(f, 'chapter_read', { book: '雾港来信', index: 1 })
    await f.service.execute('a', source)
    const confirm = command({ kind: 'chat', text: '这是伏笔，别提前揭开。', replyTo: { turnId: source.id, side: 'ink' } })
    memoryReview(f, workNote('伏笔', '这是伏笔，别提前揭开'))
    queue(f, 'assistant_memory_save', { label: '伏笔', value: '这是伏笔，别提前揭开', book: '雾港来信' })
    await f.service.execute('a', confirm)
    const live = await f.service.memories('a')
    expect(live.items).toMatchObject([{ origin: confirm.id, scope: { kind: 'work', novelId: 'book' } }])
    expect(live.items[0].stale).toBeUndefined()
    f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
    expect((await f.service.memories('a')).items[0].stale).toBe(true)
    expect((await f.service.workMemory('a', 'book', 'thread'))?.facts).toEqual([])
    const before = await f.view()
    const note = live.items[0]
    const update = { kind: 'remember', noteId: note.id, scope: note.scope, label: note.label, value: '新的设定', version: live.version } as const
    const edit = command(update)
    const saved = await f.service.execute('a', edit)
    expect(saved.memoryChanged).toBe(true)
    expect(await f.boot().execute('a', edit)).toEqual(saved)
    expect((await f.act({ ...update, value: '旧设备' })).memoryChanged).toBeUndefined()
    const changed = await f.service.memories('a')
    expect(changed.items[0].stale).toBeUndefined()
    expect(changed.items[0].origin).toBeUndefined()
    expect((await f.service.workMemory('a', 'book', 'thread'))?.facts[0].value).toBe('新的设定')
    const remove = await f.act({ kind: 'forget', version: changed.version, manage: true, noteId: note.id })
    expect(remove.memoryChanged).toBe(true)
    expect((await f.service.memories('a')).items).toEqual([])
    expect((await f.view()).turns).toEqual(before.turns)
    expect((await f.view()).inbox).toEqual(before.inbox)
  })
  it.each(['create', 'edit'])('keeps unrelated chapter evidence and recall boundaries on a rejected %s', async mode => {
    const f = fixture()
    await f.adopt()
    const scope = { kind: 'personal' } as const
    await f.act({ kind: 'remember', scope, label: 'OTP', value: '旧码头', version: 1 })
    await f.store.locked('a', async tx => {
      tx.account.notes.push({ id: randomUUID(), scope: { kind: 'work', novelId: 'book' }, label: '旧设定',
        value: '西岸航线', updated: f.state.now, origin: randomUUID(),
        basis: { chapterId: 'chapter-2', savedAt: f.state.now - 1, source: randomUUID() } })
    })
    const before = structuredClone(f.store.read().account)
    expect(before.notes).toHaveLength(2)
    const work = async () => (await f.boot().workMemory('a', 'book', 'thread'))?.facts
    expect(await work()).toEqual([])
    // Only the combination is sensitive. Neither field is a credential on its own.
    const reply = await f.act({ kind: 'remember', scope, version: before.version,
      ...(mode === 'edit' ? { noteId: before.notes[0].id, label: 'OTP' } : { label: 'OT' }),
      value: mode === 'edit' ? 'abc' : 'Pabc' })
    expect.soft(reply.memoryChanged).toBeUndefined()
    expect.soft(reply.text).toContain('没有保存')
    expect.soft(f.store.read().account).toMatchObject({ version: before.version, notes: before.notes, recallFloor: before.recallFloor })
    expect(await work()).toEqual([])
    expect(f.post).not.toHaveBeenCalled()
  })

  it('paginates the memory notebook with equal timestamps and omits books after access is lost', async () => {
    const f = fixture()
    await f.adopt()
    for (let i = 0; i < 35; i++) {
      memoryReview(f, workNote('路线' + i, '经过海岸'))
      queue(f, 'assistant_memory_save', { book: '雾港来信', label: '路线' + i, value: '经过海岸' })
      await f.say('记住：路线' + i + '：经过海岸', 'book')
    }
    const first = await f.service.memories('a')
    expect(first.items).toHaveLength(30)
    const next = await f.service.memories('a', first.before)
    expect(next.items).toHaveLength(5)
    expect(new Set([...first.items, ...next.items].map(n => n.id)).size).toBe(35)
    expect((await f.service.memories('b')).items).toHaveLength(0)
    expect((await f.service.memories('a', randomUUID())).items).toHaveLength(0)
    f.state.allowed = false
    expect((await f.service.memories('a')).items).toHaveLength(0)
  })
  it('recovers the exact prior long reply only on a scoped detail read, without changing the stored list', async () => {
    const f = fixture()
    await f.adopt()
    const lines = Array.from({ length: 100 }, (_, i) => '第' + (i + 1) + '段，旧港最后一班客轮驶离码头。')
    const answer = lines.join('\n')
    f.post.mockResolvedValueOnce(receipt(answer))
    await f.say('写一份旧港悬疑清单。')
    const saved = f.store.read().account
    const original = [...f.store.read().entries.values()].at(-1)!
    expect(original.turn.reply.text).toBe(answer)
    const read = (details: boolean, keyword = '旧港悬疑') => nativeCall('ink_find', { area: 'history', keyword, details })
    queueTools(f, [[read(false)], [read(true, '其他作品')], [read(true)]], '核对完了。')
    await f.say('上一份漏了很多序号，先核对中间的内容。')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    const results = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
    expect(JSON.stringify(results.slice(0, 2))).not.toContain(lines[49])
    expect(results.at(-1)?.data).toMatchObject({ 助理原文: answer, 页码: 1, 总页数: 1 })
    expect(messages.find(m => m.role === 'assistant' && m.content)?.content).toContain('摘录')
    expect(f.store.read().entries.get(original.turn.id)!.turn.reply.text).toBe(answer)
    expect(f.store.read().account.version).toBe(saved.version)
  })

  it('searches exact old conversation terms without reviving retracted claims or sending the archive to the model', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('印章的暗号是木芙蓉。', 'book')
    memoryReview(f, workNote('印章', '印章是木芙蓉'))
    queue(f, 'assistant_memory_save', { label: '印章', value: '印章是木芙蓉', book: '雾港来信' })
    await f.say('记住，印章是木芙蓉。', 'book')
    f.identity({ user_address: '阿夏' })
    queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]])
    await f.say('叫我阿夏')
    for (let i = 0; i < 27; i++) await f.say('闲聊第' + i + '句。', 'book')
    const lookup = async () => {
      f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ id: 'earlier', type: 'function',
        function: { name: 'ink_find', arguments: JSON.stringify({ area: 'history', keyword: '印章' }) } }] })
      await f.say('我隐约有点印象，能帮我想想吗？', 'book')
      return JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool'))
    }
    expect(await lookup()).toContain('木芙蓉')
    memoryReview(f, eraseItem('fiction', '印章'))
    queue(f, 'assistant_memory_forget', { id: f.store.read().account.notes.find(n => n.label === '印章')!.id })
    await f.say('忘掉印章', 'book')
    expect(await lookup()).not.toContain('木芙蓉')
    expect((await f.service.memories('a')).items).toMatchObject([{ value: '阿夏' }])
  })
  it('finds both a named subject and an older clue cited only in another note, across case differences', () => {
    const notes = Array.from({ length: 96 }, (_, i): Note => ({ label: i ? '旁注' + i : '旧船票',
      value: i === 1 ? '暗号写作 Bluebird' : '潮汐一览', id: 'm' + i, scope: { kind: 'personal' }, updated: i }))
    expect(selectedNotes(notes, '旧船票和“BLUEBIRD”还记得吗？', 2).map(n => n.id)).toEqual(['m0', 'm1'])
  })
  it('validates the shortlisted chapter revisions and replaces a stale favorite without ever returning it', async () => {
    const f = fixture()
    const notes = Array.from({ length: 1200 }, (_, i): Note => ({ label: i ? '题记' + i : '旧船票',
      value: '潮汐一览', id: 'm' + i, scope: { kind: 'work', novelId: 'book' }, updated: i,
      basis: { chapterId: 'c' + i, savedAt: i } }))
    const read = f.studio.readable.mockImplementation(async (_owner, refs) => ({
      books: new Set(['book']), sessions: new Map(), chapters: new Map([...refs.chapters].map(id =>
        [id, { novelId: 'book', savedAt: Number(id.slice(1)) }])),
    }))
    const find = () => relevantNotes(f.studio, 'a', notes, '旧船票', 'book', 3)
    expect((await find()).map(n => n.id)).toEqual(['m0', 'm1199', 'm1198'])
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][1].chapters.size).toBe(3)
    notes[0].basis!.savedAt++
    expect((await find()).map(n => n.id)).toEqual(['m1199', 'm1198', 'm1197'])
    expect(read.mock.calls.at(-1)![1].chapters.size).toBeLessThanOrEqual(12)
  })
  it('bounds model input even after many long notes and keeps complete Unicode code points', () => {
    const notes = Array.from({ length: 2000 }, (_, i): Note => ({ label: i ? '旁注' + i : '旧船票',
      value: i ? '🧩'.repeat(310) : '暗号在背面', id: 'm' + i, scope: { kind: 'work', novelId: 'book' }, updated: i }))
    const history = Array.from({ length: 24 }, () => ({ turn: { message: '🧩'.repeat(600), reply: { text: '长'.repeat(1200) } } })) as RecordEntry[]
    const text = '之前的旧船票有什么线索？'
    expect(selectedNotes(notes, text)[0].label).toBe('旧船票')
    const input = JSON.stringify(conversationContext({ name: '小墨', look: 'ink' }, text, notes, history))
    expect(input).toContain('暗号在背面')
    expect(Buffer.byteLength(input)).toBeLessThan(12500)
    expect(compact('🧩'.repeat(400), 150)).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(input).not.toMatch(/\\ud[89a-f]\w{2}/iu)
  })
})

describe('bounded two-level recall', () => {
  it('keeps the last committed tie first and preserves the matching passage of a long note after reopening', async () => {
    const f = fixture()
    await f.adopt()
    const updated = Date.parse(iso(-3 * 86400000))
    const notes: Note[] = [
      { id: 'old', scope: { kind: 'personal' }, label: '航线甲', value: '旧港', updated },
      { id: 'new', scope: { kind: 'personal' }, label: '航线乙', value: '新港', updated },
      { id: 'long', scope: { kind: 'personal' }, label: '线索',
        value: '🪶'.repeat(150) + 'Bluebird 在西堤' + '🪶'.repeat(150), updated },
    ]
    await f.store.locked('a', async tx => { tx.account.notes.push(...notes) })
    const run = async (text: string) => {
      await f.boot().execute('a', command({ kind: 'chat', text }))
      const facts = f.model.prepare.mock.calls.at(-1)![0].messages[1].content
      return JSON.parse(facts.slice('参考资料\n'.length)).memory as string[][]
    }
    const first = await run('航线甲和航线乙')
    expect(first.map(n => n[1])).toEqual(['航线乙', '航线甲'])
    const [hit] = await run('“BLUEBIRD”')
    expect(hit[2]).toContain('Bluebird 在西堤')
    expect(hit[2].length).toBeLessThanOrEqual(384)
    expect(hit[2]).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(hit[3]).toContain(new Date(updated).toISOString())
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('limits each archived excerpt including omission marks and retains its mid-sentence match', () => {
    const text = '🌅'.repeat(215) + '两岸灯塔' + '🌅'.repeat(175)
    const [hit] = recallExcerpt([{ phase: 'done', epoch: 0, version: 1, fingerprint: 'synthetic',
      turn: { id: randomUUID(), at: iso(-86400000), message: text, reply: { text } } }], ['两岸灯塔'])
    expect(hit.作者).toContain('两岸灯塔')
    expect(hit.助理).toContain('两岸灯塔')
    expect(hit.作者.length).toBeLessThanOrEqual(190)
    expect(hit.助理.length).toBeLessThanOrEqual(110)
    expect(hit.作者 + hit.助理).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('shares the recent dialogue allowance with reaction follow-ups while leaving the current question intact', () => {
    const history = Array.from({ length: 6 }, (_, i): RecordEntry => ({
      phase: 'done', epoch: 0, version: 1, fingerprint: 'synthetic',
      turn: { id: randomUUID(), at: iso(-60000 + i), message: '🪶'.repeat(600), reply: { text: '信'.repeat(500) },
        reactions: { ink: { emoji: '👍', revision: 1, question: '回忆'.repeat(60) } } },
    }))
    const text = '今天接着聊聊。'
    const messages = conversationContext({ name: '小墨', look: 'ink' }, text, [], history)
    const recent = messages.slice(2, -1).map(m => m.content).join('')
    expect(recent).toContain('👍')
    expect(recent).toContain('回忆')
    expect(recent).toContain(history.at(-1)!.turn.at)
    expect(recent.length).toBeLessThanOrEqual(1850)
    expect(messages.at(-1)?.content).toBe(text)
  })

  it('keeps tiny excerpt budgets bounded even when there is no room for a tail', () => {
    const value = '🙂'.repeat(320)
    for (let size = 0; size <= 6; size++) {
      expect(compact(value, size).length).toBeLessThanOrEqual(size)
      expect(compact(value, size)).not.toMatch(/[\uD800-\uDFFF]/u)
    }
    expect(noteContext([{ id: 'n', scope: { kind: 'personal' }, label: '说明', value, updated: 0 }], '无关')).toEqual([])
  })

  it('excludes a work without current access even for notes without chapter provenance', async () => {
    const f = fixture()
    const notes: Note[] = [
      { id: 'book-note', scope: { kind: 'work', novelId: 'book' }, label: '灯塔', value: '西岸', updated: 2 },
      { id: 'personal', scope: { kind: 'personal' }, label: '灯塔', value: '自选', updated: 1 },
    ]
    f.state.allowed = false
    expect(await relevantNotes(f.studio, 'a', notes, '灯塔', 'book', 1, true)).toEqual([])
    expect(await relevantNotes(f.studio, 'a', notes, '灯塔', 'book', 1)).toEqual([notes[1]])
    expect(f.studio.readable).toHaveBeenCalledTimes(2)
    expect(await relevantNotes(f.studio, 'a', notes, '灯塔')).toEqual([notes[1]])
    expect(f.studio.readable).toHaveBeenCalledTimes(2)
  })

  it('recovers old distinct Chinese entities in a reordered query without broad weak-word matches', async () => {
    const f = fixture()
    await f.adopt()
    const query = '蓝色船舱和旧船票的约定'
    const work = 'book'
    const row = (message: string, index: number, scope = work): RecordEntry => ({
      phase: 'done', context: true, epoch: 0, version: 1, memoryRevision: 1,
      scope, fingerprint: 'synthetic', turn: { id: randomUUID(), at: iso(-10000 + index), message, reply: { text: '' } }
    })
    const first = row('旧船票藏在灯塔下面。', 1)
    const second = row('蓝色船舱的钥匙放在木盒里。', 2)
    await f.store.locked('a', async tx => {
      await tx.save(first); await tx.save(second)
      await tx.save(row(second.turn.message!, 3))
      await tx.save(row('别处作品的旧船票其实是红色。', 4, 'other'))
      await tx.save({ ...row('旧船票是已撤回的私密设定。', 5), noArchive: true })
      await tx.save({ ...row('旧船票是上一代身份的记录。', 6), epoch: 1 })
      for (let i = 0; i < 240; i++) await tx.save(row('蓝色的墙上挂着船票，普通闲聊' + i, 10 + i))
      tx.account.notes.push({ id: 'n1', scope: { kind: 'work', novelId: work }, label: '舱门', value: '蓝色船舱的钥匙放在木盒里。', updated: Date.parse(iso(-1000)) })
      tx.account.notes.push({ id: 'other', scope: { kind: 'work', novelId: 'other' }, label: '别处', value: '旧船票的其他作品信息', updated: Date.parse(iso(-1000)) })
    })
    const run = async () => f.store.locked('a', async tx => {
      const baselineStart = performance.now()
      const literal = await tx.recall({ epoch: 0, scope: work, floor: 1, terms: [query] })
      const baselineMs = performance.now() - baselineStart
      const begin = performance.now()
      const result = await recoverConversation(tx, f.studio, 'a', row('查询', 999), work, query)
      return { literal, result, baselineMs, recallMs: performance.now() - begin }
    })
    const before = f.post.mock.calls.length
    const { literal, result, baselineMs, recallMs } = await run()
    expect(literal).toHaveLength(0)
    expect(result?.之前的对话).toHaveLength(2)
    expect(JSON.stringify(result)).toContain(first.turn.message)
    expect(JSON.stringify(result)).toContain(second.turn.message)
    expect(JSON.stringify(result)).not.toMatch(/普通闲聊|别处作品|私密设定|上一代身份|其他作品信息/u)
    expect(result?.已确认?.[0][2]).toMatchObject({ 范围: '作品', 来源: '笔记', 更新时间: iso(-1000) })
    expect(JSON.stringify(result).length).toBeLessThan(700)
    expect(f.post.mock.calls.length).toBe(before)
    console.info('recall synthetic 246 records: literal=%d/2, recall=%d/2, chars=%d, in-memory baseline=%sms recall=%sms, extra model calls=%d',
      literal.length, result?.之前的对话.length, JSON.stringify(result).length, baselineMs.toFixed(2), recallMs.toFixed(2), f.post.mock.calls.length - before)
    await f.store.locked('a', async tx => {
      tx.account.notes = []
      tx.account.recallFloor = { personal: 2, works: [] }
    })
    expect((await run()).result).toBeUndefined()
  })

  it('uses compound entity recall for explicit notebook lookups, not unrelated communication rules or an extra automatic inference', async () => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async tx => {
      tx.account.notes.push({ id: 'personal', label: '航行安排', scope: { kind: 'personal' },
        value: '蓝羽号停泊在北门。', updated: Date.parse(iso(-100)) })
      tx.account.notes.push({ id: 'voice', label: '昵称', scope: { kind: 'personal' },
        value: '称呼我星野。', updated: Date.parse(iso(-99)) })
      tx.account.notes.push({ id: 'work', label: '另一作品', scope: { kind: 'work', novelId: 'book' },
        value: '蓝羽号停泊在南门。', updated: Date.parse(iso(-98)) })
    })
    const before = f.post.mock.calls.length
    await f.say('你好。')
    expect(f.post.mock.calls.length - before).toBe(1)
    const start = f.post.mock.calls.length
    queueTools(f, [[discover('assistant_memory_find')], [nativeCall('assistant_memory_find', { query: '之前关于蓝羽号的约定是什么' })]])
    await f.say('去找一下之前记录的事情。')
    const output = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool'))
    expect(output).toContain('蓝羽号停泊在北门')
    expect(output).not.toContain('蓝羽号停泊在南门')
    expect(output).not.toContain('星野')
    expect(f.post.mock.calls.length - start).toBe(3)
  })

  it('retains contiguous single-character names, literal symbols and quoted two-character subjects; weak fragments alone do not qualify', () => {
    const name = recallTerms('之前关于蓝羽号的约定是什么')!
    expect(name.terms).toContain('蓝羽号')
    expect(recallScore(name, '蓝羽号停泊在北门。')).toBeGreaterThan(0)
    expect(recallScore(name, '关于原来的约定，不要再改了。')).toBe(0)
    const compound = recallTerms('暗号 印章')!
    expect(recallScore(compound, '印章是木质的。')).toBe(0)
    expect(recallScore(compound, '印章背面刻着暗号。')).toBeGreaterThan(0)
    const quoted = recallTerms('“印章”和蓝羽号')!
    expect(recallScore(quoted, '印章是木质的。')).toBeGreaterThan(0)
    const literal = recallTerms('10%_A')!
    expect(recallScore(literal, '10%_a')).toBeGreaterThan(0)
    expect(recallScore(literal, '10xxa')).toBe(0)
  })
})
