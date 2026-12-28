import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { fixture, address, target, command } from './ink-assistant.fixture.js'
import { writingRequest } from '../../api/lib/ink-assistant/writing-orders.js'
import { queuePayload, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'

describe('author-directed studio actions', () => {
  it.each([
    ['给《雾港来信》创建并保存全文大纲和细纲', 'plan'],
    ['为《雾港来信》写入第一章正文，完成后复查', 'build'],
    ['在《雾港来信》里新建第二卷，再把第六章移到第二卷', 'build'],
    ['批量复查《雾港来信》前三章，不改正文', 'review'],
    ['对《雾港来信》进行质量分析', 'review'],
    ['对《雾港来信》的第一章做一次质量检查', 'review'],
    ['在雾港来信里新建第一章，写入正文', 'build'],
    ['给《雾港来信》第一章追加一段林夕的自述并保存', 'build'],
    ['用文笔库里的「雨巷」和悬疑节奏技能，续写《雾港来信》第二章并保存', 'build'],
    ['给《雾港来信》创建一个擅长反转的写作技能并测试', 'build'],
    ['在《雾港来信》中新增人物设定并保存', 'build'],
    ['给《雾港来信》重命名第二卷', 'build'],
  ])('sends the exact original author request “%s” to the correct book with %s scope', async (text, mode) => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text })
    await f.service.execute('a', first)
    await f.boot().execute('a', first)
    expect(f.studio.send).toHaveBeenCalledOnce()
    const delivery = f.studio.send.mock.calls[0][1]
    expect(delivery.target).toEqual(target)
    expect(delivery.prompt).toBe(text)
    expect(matchesAuthor({ ...f.store.read().entries.get(first.id)!, phase: 'pending' }, delivery)).toBe(true)
    expect(queuePayload(delivery)).toMatchObject({ mode, agentQuestionProtocol: 2, prompt: text })
    if (mode === 'build') expect(queuePayload(delivery).agentWritingProtocol).toBe(1)
    else expect(queuePayload(delivery).agentWritingProtocol).toBeUndefined()
  })

  it.each(['如何创建一个大纲', '只看原文，别修改第一章', '你能写入正文吗？', '不要修改章节', '讲讲怎么创建卷',
    '比如“请为《雾港来信》重写第二章”', '翻译：创建第一章正文并保存', '他说“帮我写第一章”', '帮我写个故事',
    '写一个小场景，30 字以内。', '帮我写一幕场景', '润色一段人物对话',
    '查我有哪些作品', '设个提醒，明天写第一章', '帮我写一段对话，参考第一章', '把“同意授权”改成“稍后”',
    '改一下《雾港来信》第一章的结尾，例如让邮差回来，这只是举例', '改一下正文，如果是你的话会怎么改',
    '改一下第二章的对话，别保存', '改一下正文字号', '更正一下正文行距', '先不写，列出大纲建议', '帮我起一个章节标题', '查一下这本书第一章的内容', '告诉我怎么写人物设定', '暂时不要写正文',
    '不需要写，先提建议', '帮我分析一下我第一个角色', '给《雾港来信》生成封面', '只用小墨聊天，不要交给任务会话'])('does not infer write access from %s', text => {
    expect(writingRequest(text)).toBeUndefined()
  })

  it('admits a first task window for an existing empty book, never in another selected book', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValue([])
    const text = '为《雾港来信》新建第二卷'
    await f.say(text)
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ newSession: true, prompt: text, target: { novelId: 'book' } })
  })
  it('keeps review mode and the author’s prompt through target selection', async () => {
    const f = fixture()
    await f.adopt()
    const text = '帮我批量复查《雾港来信》前三章，不改正文'
    f.studio.lookup.mockResolvedValue([target, { ...target, sessionId: 'other' }])
    const read = await f.studio.readable('a', { sessions: new Set(), books: new Set(), chapters: new Set() })
    read.sessions.set('other', address.novelId)
    f.studio.readable.mockResolvedValue(read)
    await f.say(text)
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.say('第一个')
    expect(f.studio.send.mock.calls[0]?.[1]).toMatchObject({ execution: 'review', prompt: text })
  })
  it.each([true, false])('does not substitute a new pause point if the task changed (%s)', async changed => {
    const f = fixture()
    const point = { kind: 'durable' as const, taskRootId: randomUUID(), sourceRunId: randomUUID(), pauseEventId: randomUUID() }
    const resumeCandidate = vi.fn<NonNullable<StudioBridge['resumeCandidate']>>(async () => point)
    Object.assign(f.studio, { resumeCandidate })
    await f.adopt()
    const info = await f.act({ kind: 'chat', text: '帮我接手当前暂停的任务', ...address })
    expect(info.component).toMatchObject({ kind: 'session', ...address })
    expect(f.studio.send).not.toHaveBeenCalled()
    if (changed) resumeCandidate.mockResolvedValue({ ...point, pauseEventId: randomUUID() })
    await f.say('继续原任务')
    expect(f.studio.send).toHaveBeenCalledTimes(changed ? 0 : 1)
    if (!changed) expect(f.studio.send.mock.calls[0][1]).toMatchObject({ resume: point, target, prompt: '继续原任务' })
  })
})
