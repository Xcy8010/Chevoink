import { describe, expect, it } from 'vitest'
import { command, fixture, iso, receipt } from './ink-assistant.fixture.js'

describe('assistant continuity across short, ordinary replies', () => {
  it('accepts an unambiguous nickname only in response to the greeting, even in a book', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('阿夏，你这个名字一听就像盛夏。'))
    expect((await f.say('阿夏', 'book')).text).toBe('阿夏，你这个名字一听就像盛夏。')
    expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'personal' }, label: '称呼', value: '阿夏' }])
    expect(f.post).toHaveBeenCalledOnce()
    await f.say('阿岚', 'book')
    expect(f.store.read().account.notes[0].value).toBe('阿夏')
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it.each(['你好', '晚上好！', '你叫什么？', '小墨', '谢谢', '试一试', '随便', '不要了', 'hello', '帮我写'])(
    'does not turn a greeting, refusal or ordinary request into a permanent name (%s)', async text => {
      const f = fixture()
      await f.adopt()
      await f.say(text)
      expect(f.store.read().account.notes).toHaveLength(0)
    })
  it('collects a missing time, preserves the agreed day and book, and schedules exactly once across restart', async () => {
    const f = fixture()
    await f.adopt()
    expect((await f.say('明天提醒我核对船票。', 'book')).text).toContain('几点')
    expect(f.store.read().account.agreements).toHaveLength(0)
    const request = command({ kind: 'chat', text: '早上八点吧', novelId: 'book' })
    const answer = await f.boot().execute('a', request)
    expect(answer.component).toMatchObject({ kind: 'reminder', text: '核对船票', due: iso(1290 * 60000) })
    expect(await f.service.execute('a', request)).toEqual(answer)
    expect(f.store.read().account.agreements).toMatchObject([{ novelId: 'book', text: '核对船票' }])
    expect(f.post).not.toHaveBeenCalled()
    expect(JSON.stringify(await f.view())).not.toContain('privateQuestion')
  })
  it('asks for a time without treating the first verb as a person or a second request', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('提醒我交稿')
    await f.say('半小时后')
    expect(f.store.read().account.agreements).toMatchObject([{ text: '交稿', due: Date.parse(iso(1800000)) }])
    await f.say('今晚提醒我改稿')
    await f.say('8点')
    expect(f.store.read().account.agreements[1]).toMatchObject({ text: '改稿', due: Date.parse(iso(570 * 60000)) })
  })
  it.each([
    ['明天下午', '下午三点', 1710], ['明晚', '晚上八点', 2010], ['明天早上', '下午三点', 1710],
    ['明天下午', '三点', 1710], ['明天晚上', '20:00', 2010], ['明天下午', '后天上午九点', 2790],
  ] as const)('preserves the specified date when the period is repeated or corrected (%s, %s)', async (date, answer, minutes) => {
    const f = fixture()
    await f.adopt()
    await f.say(date + '提醒我交稿')
    await f.say(answer)
    expect(f.store.read().account.agreements).toMatchObject([{ text: '交稿', due: Date.parse(iso(minutes * 60000)) }])
  })
  it.each(['这本书里', '本书设定', '作品设定', '这本书的设定'])('keeps a first-person narrator out of personal preferences (%s)', async tag => {
    const f = fixture()
    await f.adopt()
    await f.say('记住' + tag + '我喜欢的人是凶手', 'book')
    expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'work', novelId: 'book' }, value: '我喜欢的人是凶手' }])
    await f.say('那我喜欢谁？')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)).not.toContain('凶手')
  })
  it.each(['画一张横版水墨江景', '联网搜索青岛海潮', '交给「灯塔下的信」写一段介绍', '记住这本书里我喜欢的是林汐'])(
    'keeps a reminder subject as data, never interpreting it as a new command (%s)', async subject => {
      const f = fixture()
      await f.adopt()
      expect((await f.say('提醒我明天早上八点', 'book')).text).toContain('做什么')
      const answer = await f.say(subject, 'book')
      expect(answer.component).toMatchObject({ kind: 'reminder', text: subject, due: iso(1290 * 60000) })
      expect(f.studio.send).not.toHaveBeenCalled()
      expect(f.store.read().account.notes).toEqual([])
      expect(f.post).not.toHaveBeenCalled()
      expect(f.store.read().account.drawing).toBeUndefined()
    })
  it.each(['画一张横版水墨江景', '联网搜索青岛海潮', '交给「灯塔下的信」核对日期', '忘掉我的笔名'])(
    'keeps a subject inert after a hidden name and avatar change (%s)', async subject => {
      const f = fixture()
      await f.adopt()
      await f.say('记住：我的笔名：夜风')
      const profile = () => f.act({ kind: 'profile', name: '小云', look: 'fish', version: f.store.read().account.version })
      await profile()
      await f.say('提醒我明天早上八点', 'book')
      await profile()
      const reply = await f.boot().execute('a', command({ kind: 'chat', text: subject, novelId: 'book' }))
      expect(reply.component).toMatchObject({ kind: 'reminder', text: subject })
      expect(f.store.read().account.notes).toMatchObject([{ value: '夜风' }])
      expect(f.pictures.draw).not.toHaveBeenCalled()
      expect(f.studio.send).not.toHaveBeenCalled()
      expect(f.post).not.toHaveBeenCalled()
    })
  it('a new book does not turn a possible reminder subject into an immediate paid order', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('提醒我明天早上八点', 'book')
    const answer = await f.say('画一张横版水墨江景')
    expect(answer.text).toContain('提醒')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().account.agreements).toHaveLength(0)
  })
  it('an unrelated notification cannot change a reminder answer into a paid order', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', text: '去拿快递', due: iso(30000), zone: 'Asia/Shanghai' })
    await f.say('提醒我明天早上八点', 'book')
    f.state.now += 31000
    expect(await f.boot().due()).toHaveLength(1)
    const answer = await f.say('画一张横版水墨江景', 'book')
    expect(answer.component).toMatchObject({ kind: 'reminder', text: '画一张横版水墨江景' })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
    await f.say('画一张横版水墨江景', 'book')
    expect(f.pictures.draw).toHaveBeenCalledTimes(1)
  })
  it('binds explicit replies, including potential paid instructions, to the original question', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('明天八点提醒我', 'book')
    const turnId = (await f.view()).turns.at(-1)!.id
    const text = '画一张横版水墨江景'
    const answer = await f.act({ kind: 'chat', text, novelId: 'book', replyTo: { turnId, side: 'ink' } })
    expect(answer.component).toMatchObject({ kind: 'reminder', text })
    await f.act({ kind: 'chat', text, novelId: 'book', replyTo: { turnId, side: 'ink' } })
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect(f.store.read().account.drawing).toBeUndefined()
    expect(f.post).not.toHaveBeenCalled()
  })
  it('keeps a forget request inside the reminder, but honors a later real opt-out without paid access', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('我叫你别记住我的名字')
    expect(f.store.read().account.notes).toEqual([])
    await f.say('记住：我的笔名：夜风')
    await f.say('明天八点提醒我', 'book')
    await f.say('忘掉我的笔名', 'book')
    expect(f.store.read().account.notes).toHaveLength(1)
    expect(f.store.read().account.agreements).toMatchObject([{ text: '忘掉我的笔名' }])
    await f.say('明天八点提醒我', 'book')
    f.state.now += 601000
    f.state.plan = null
    await f.say('忘掉我的笔名', 'book')
    expect(f.store.read().account.notes).toHaveLength(0)
  })
  it('forgets only the personal pen name when a work fact has the same label', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('记住：我的笔名：夜风')
    await f.say('记住这本书的设定：笔名：初雪', 'book')
    await f.say('忘掉我的笔名', 'book')
    expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'work', novelId: 'book' }, label: '笔名', value: '初雪' }])
  })
  it('retains a specific time when the reminder content is missing and handles cancellation', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('后天下午三点提醒我')
    expect((await f.say('交第二章')).component).toMatchObject({ kind: 'reminder', text: '交第二章', due: iso(3150 * 60000) })
    await f.say('明天提醒我关窗')
    await f.say('算了')
    await f.say('九点')
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['expired', 'unrelated', 'different scope', 'reply', 'reset', 'not direct', 'new question'])(
    'never originates a reminder from a stale or unrelated message (%s)', async reason => {
      const f = fixture()
      await f.adopt()
      const id = (await f.view()).turns[0].id
      await f.say(reason === 'not direct' ? '她说明天提醒我改稿' : '明天提醒我改稿')
      if (reason === 'expired') f.state.now += 601000
      if (reason === 'unrelated') await f.say('我在读书。')
      if (reason === 'reset') await f.act({ kind: 'reset', agreements: 'cancel', confirm: '确认重置', version: f.store.read().account.version })
      await f.act({ kind: 'chat', text: reason === 'new question' ? '下午三点合适吗？' : '下午三点',
        novelId: reason === 'different scope' ? 'book' : undefined,
        replyTo: reason === 'reply' ? { turnId: id, side: 'ink' } : undefined }, reason === 'reset' ? 1 : 0)
      expect(f.store.read().account.agreements).toHaveLength(0)
    })
  it('retrieves an older named fact and the author voice without bringing in unrelated books', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('叫我阿夏')
    await f.say('以后先说结论')
    await f.say('记住，陈伯是老邮差。', 'book')
    for (let i = 0; i < 18; i++) {
      f.state.now += 1000
      await f.say('记住：路人' + i + '：不知情', 'book')
    }
    expect(f.store.read().account.notes).toHaveLength(21)
    await f.say('陈伯是做什么的？', 'book')
    const context = JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)
    expect(context).toContain('陈伯是老邮差')
    expect(context).toContain('阿夏')
    expect(context).toContain('先说结论')
    await f.say('陈伯是做什么的？')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)).not.toContain('老邮差')
    await f.say('忘掉陈伯', 'book')
    await f.say('再聊陈伯', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)).not.toContain('老邮差')
  })
})
