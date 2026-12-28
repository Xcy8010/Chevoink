import { describe, expect, it } from 'vitest'
import { address, command, fixture, target } from './ink-assistant.fixture.js'
import { additionalOrder } from '../../api/lib/ink-assistant/work-orders.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'

const chat = (text: string) => ({ kind: 'chat' as const, text, zone: 'Asia/Shanghai', ...address })
const open = '这章继续写，同时另开一个会话整理人物小传。'

describe('plan examples addressed to an author-owned Studio conversation', () => {
  it('retains the actual constraints and both quote styles without leaking chat context', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('让《雾港来信》的『灯塔下的信』核对前三章，只列时间矛盾。')
    expect(f.studio.lookup).toHaveBeenCalledWith('a', target.title, target.novelId)
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ prompt: '核对前三章，只列时间矛盾。', target })
    await f.say('再核对一下前三章的时间线，只列矛盾。')
    expect(f.studio.send.mock.calls[1]?.[1]).toMatchObject({ prompt: '再核对一下前三章的时间线，只列矛盾。', target })
    expect(f.studio.liveRun).not.toHaveBeenCalled()
    expect(f.studio.newTarget).not.toHaveBeenCalled()
  })

  it.each([
    ['让这个创作会话核对前三章', 'second'],
    ['让当前任务会话核对前三章', 'second'],
    ['让刚才的会话核对前三章', 'thread'],
    ['请原会话核对前三章', 'thread'],
    ['再核对前三章', null],
    ['这个会话是什么', null],
  ])('distinguishes a changed active session from the previous destination for %s', async (text, expected) => {
    const f = fixture()
    await f.adopt()
    f.studio.target.mockImplementation(async (_, __, sessionId) => ({ ...target, sessionId }))
    await f.say('让「灯塔下的信」写拆信那一幕。')
    f.studio.send.mockClear()
    await f.act({ ...chat(text), sessionId: 'second' })
    if (expected) expect(f.studio.send.mock.calls[0]?.[1].target.sessionId).toBe(expected)
    else expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('supplements only the matching live run when the editor is no longer open', async () => {
    const f = fixture()
    await f.adopt()
    f.state.status = 'running'
    await f.say('让「灯塔下的信」写拆信那一幕。')
    const answer = await f.say('等等，先别让林汐拆信。')
    expect(f.studio.send.mock.calls[1]?.[1]).toMatchObject({ target, prompt: '先别让林汐拆信。', targetRunId: 'live' })
    expect(answer.text).toContain('补充')
    f.state.status = 'done'
    const missed = await f.act(chat('现在补一句：陈伯已经退休了。'))
    expect(missed.text).toContain('没有能接收')
    expect(f.studio.send).toHaveBeenCalledTimes(2)
    expect(f.studio.newTarget).not.toHaveBeenCalled()
  })

  it('opens once, only on an explicit new-window order, and reuses the queue receipt', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.newTarget.mockResolvedValue(target)
    const c = command(chat(open))
    expect(await f.service.execute('a', c)).toMatchObject({ component: { kind: 'task', status: 'queued' } })
    await f.service.execute('a', c)
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ prompt: '整理人物小传。', target, newSession: true })
    expect(f.studio.newTarget).toHaveBeenCalledOnce()
    expect(f.studio.send).toHaveBeenCalledOnce()
  })

  it.each(['uncreated', 'pending'] as const)('does not claim a nonexistent destination or hide the author message on %s', async status => {
    const f = fixture()
    await f.adopt()
    f.state.status = status
    const c = command(chat(open))
    const answer = await f.service.execute('a', c)
    expect(answer.text).toContain('新会话')
    expect(answer.component).toBeUndefined()
    const { turns } = await f.view()
    expect(turns.find(t => t.id === c.id)).toMatchObject({ message: open, reply: answer })
    await f.service.execute('a', c)
    expect(f.studio.send).toHaveBeenCalledOnce()
  })

  it('resolves a repeated title by position in the rendered list and still checks the destination', async () => {
    const f = fixture()
    await f.adopt()
    const other = { ...target, sessionId: 'other' }
    const ok = await f.studio.readable('a', { books: new Set(), sessions: new Set(), chapters: new Set() })
    ok.sessions.set(other.sessionId, target.novelId)
    f.studio.readable.mockResolvedValue(ok)
    f.studio.lookup.mockResolvedValue([other, target])
    await f.say('让「灯塔下的信」改写雨夜那一段。')
    await f.say('第二个')
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ prompt: '改写雨夜那一段。', target })
    await f.say('让「灯塔下的信」改写回家那一段。')
    ok.sessions.delete(other.sessionId)
    await f.say('第一个')
    expect(f.studio.send).toHaveBeenCalledOnce()
  })

  it.each(['这章写到哪了？', '新开一个会话整理人物小传，可以吗？', '新开一个会话整理人物小传，先别发。', '补充：授权',
    '如果另开一个会话整理人物小传', '等等，先别让林汐拆信，别花钱。', '举例：让这个会话生成封面', '补充：重试', '新开一个会话先审批',
    '写完提醒我。', '添加标签', '我喜欢「另开一个会话整理人物小传」'])('never forwards %s', async text => {
    const f = fixture()
    f.state.status = 'running'
    const value = await additionalOrder(f.studio, 'a', chat(text), text)
    expect(value && 'kind' in value).toBeFalsy()
    expect(f.studio.newTarget).not.toHaveBeenCalled()
    expect(f.studio.liveRun).not.toHaveBeenCalled()
  })

  it('the public wire cannot smuggle a destination or running task through the private fields', () => {
    for (const extra of [{ open: target }, { supplement: 'live' }]) {
      expect(inkCommand.safeParse(command({ kind: 'delegate', ...address, text: '核对时间线', ...extra })).success).toBe(false)
    }
  })
})
