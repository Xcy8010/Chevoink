import { memoryReview, personalNote } from './ink-assistant-memory.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { address, command, fixture, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'

async function proposal(name: string, args: object, text: string, bridge?: Partial<StudioBridge>) {
  const f = fixture()
  Object.assign(f.studio, bridge)
  await f.adopt()
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], '请查看确认卡。')
  const input = command({ kind: 'chat', text, ...address })
  const reply = await f.service.execute('a', input)
  const confirm = command({ kind: 'actionConfirm', offerId: input.id })
  return { ...f, input, reply, confirm, accept: () => f.boot().execute('a', confirm) }
}

describe('isolated action confirmation and work hand-off', () => {
  it.each([
    ['studio_delegate', { current: true }, '交给当前会话核对人名', 'delegate'],
    ['web_search', { current: true, query: '潮汐规律' }, '查查潮汐规律', 'search'],
    ['studio_task_manage', { current: true, action: 'supplement' }, '再补充一句，先别续写', 'delegate'],
  ] as const)('binds %s to the author, original command and target before dispatch', async (name, args, text, mode) => {
    const f = await proposal(name, args, text, name === 'studio_task_manage' ? { liveRun: async () => 'live' } : undefined)
    expect(f.reply.component).toMatchObject({ kind: 'action' })
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.accept()
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    const [owner, delivery] = f.studio.send.mock.calls[0]
    expect(owner).toBe('a')
    expect(delivery).toMatchObject({ mode, target })
    if (mode === 'search') expect(delivery.query).toBe('潮汐规律')
    else expect(delivery.prompt).toBe(text)
    const pending = { ...f.store.read().entries.get(f.confirm.id)!, phase: 'pending' as const }
    expect(matchesAuthor(pending, delivery)).toBe(true)
    expect(matchesAuthor(pending, { ...delivery, prompt: 'replaced' })).toBe(false)
    await f.accept()
    await f.act({ kind: 'actionConfirm', offerId: f.input.id })
    expect(f.studio.send).toHaveBeenCalledTimes(1)
  })

  it('refuses a changed destination or a stale credential without retargeting', async () => {
    const f = await proposal('studio_delegate', { current: true }, '给这份大纲补点细节')
    f.studio.target.mockResolvedValue({ ...target, title: '改过的标题' })
    await f.accept()
    expect(f.studio.send).not.toHaveBeenCalled()
    f.studio.target.mockResolvedValue(target)
    f.state.now += 300001
    await f.act({ kind: 'actionConfirm', offerId: f.input.id })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('lets the owner cancel artwork, dispatches only a separately authorized request and does not apply a cover', async () => {
    const f = await proposal('image_prepare', { source: 'new', shape: 'square' }, '画一张海岛灯塔')
    expect(f.reply.component?.kind).toBe('action')
    await f.act({ kind: 'actionCancel', offerId: f.input.id })
    await f.accept()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    const g = await proposal('image_prepare', { source: 'new', shape: 'wide' }, '画一张太阳')
    await g.accept()
    await g.accept()
    expect(g.pictures.draw).toHaveBeenCalledTimes(1)
    expect(g.pictures.draw.mock.calls[0][1]).toMatchObject({ prompt: '画一张太阳', shape: 'wide' })
    expect(g.studio.send).not.toHaveBeenCalled()
  })

  it('does not send user data to the public query or accept private identifiers', async () => {
    const f = await proposal('web_search', { current: true, query: 'private@example.com' }, '看看本书最新进度')
    expect(f.reply.component).toBeUndefined()
    await f.accept()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('verifies the original attachments again before consuming a grant, without exposing locations or hashes', async () => {
    const f = fixture()
    const id = randomUUID()
    const file = { kind: 'file' as const, id, name: '目录.txt', url: '/api/uploads/agent-attachments/a/' + id + '.txt', size: 12 }
    const bind = vi.fn<NonNullable<StudioBridge['bindAttachments']>>()
      .mockResolvedValueOnce([{ ...file, sha256: 'first-secret-hash' }])
      .mockResolvedValueOnce([{ ...file, sha256: 'changed-hash' }])
    Object.assign(f.studio, { bindAttachments: bind })
    await f.adopt()
    queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { current: true })]], '请确认。')
    const input = command({ kind: 'chat', text: '请当前会话整理原件', ...address, attachments: [file] })
    expect((await f.service.execute('a', input)).component).toMatchObject({ kind: 'action', detail: expect.stringContaining(file.name) })
    expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))).not.toMatch(/secret-hash|agent-attachments/)
    await f.act({ kind: 'actionConfirm', offerId: input.id })
    expect(bind).toHaveBeenCalledTimes(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('stops only the exact approved owned run and does not repeat an unknown stop', async () => {
    const pauseRun = vi.fn<NonNullable<StudioBridge['pauseRun']>>().mockRejectedValue(new Error('timeout'))
    const f = await proposal('studio_task_manage', { current: true, action: 'pause' }, '先暂停', { pauseRun })
    expect(pauseRun).not.toHaveBeenCalled()
    await f.accept()
    await f.accept()
    await f.service.status('a', f.confirm.id)
    expect(pauseRun).toHaveBeenCalledExactlyOnceWith('a', 'live')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('resumes the selected checkpoint only on confirmation and refuses a replaced checkpoint', async () => {
    const point = { kind: 'durable' as const, pauseEventId: 'p', taskRootId: 'r', sourceRunId: 'a1' }
    const resumeCandidate = vi.fn<NonNullable<StudioBridge['resumeCandidate']>>().mockResolvedValue(point)
    const f = await proposal('studio_task_manage', { current: true, action: 'resume' }, '接着刚才的任务', {
      taskState: async () => null, resumeCandidate,
    })
    expect(f.reply.component?.kind).toBe('action')
    resumeCandidate.mockResolvedValue({ ...point, pauseEventId: 'p2' })
    await f.accept()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(resumeCandidate).toHaveBeenCalledTimes(2)
  })

  it('presents independent action cards with distinct IDs and consumes only the selected one', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('studio_delegate', 'image_prepare')], [
      nativeCall('studio_delegate', { current: true, instruction: '整理大纲' }), nativeCall('image_prepare', { source: 'new', shape: 'wide', instruction: '另画一张码头的图。' }),
    ]], '请分别确认。')
    const input = command({ kind: 'chat', ...address, text: '整理大纲，另画一张码头的图。' })
    await f.service.execute('a', input)
    const cards = (await f.view()).turns.filter(t => t.reply.component?.kind === 'action')
    expect(cards).toHaveLength(2)
    expect(cards[0].id).not.toBe(cards[1].id)
    await f.act({ kind: 'actionConfirm', offerId: cards[1].id })
    expect(f.pictures.draw).toHaveBeenCalledTimes(1)
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.act({ kind: 'actionCancel', offerId: cards[0].id })
    await f.act({ kind: 'actionConfirm', offerId: cards[0].id })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('directly applies a clearly chosen previous user-provided name without replaying quoted text', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('星野和Nova，这两个怎么样')
    const text = '对，选第二个'
    queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova', source: text })]], '好呀，那我以后就是Nova啦。')
    const input = command({ kind: 'chat', text })
    const result = await f.service.execute('a', input)
    expect(result.component).toBeUndefined()
    expect(result.text).toBe('好呀，那我以后就是Nova啦。')
    expect(f.review).not.toHaveBeenCalled()
    expect((await f.view()).profile?.name).toBe('Nova')
    await f.say('小说里她说“以后你就叫阿梨吧”')
    queueTools(f, [[nativeCall('assistant_profile_update', { name: '阿梨' })]], '请确认。')
    expect((await f.say('就那个')).component).toBeUndefined()
    expect((await f.view()).profile?.name).toBe('Nova')
    expect(f.studio.account).not.toHaveBeenCalled()
  })

  it('keeps different targets of one tool separate in a mixed outcome', async () => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, personalNote('题材', '科幻'))
    queueTools(f, [[discover('assistant_memory_save')], [
      nativeCall('assistant_memory_save', { label: '题材', value: '科幻' }),
      nativeCall('assistant_memory_save', { label: '习惯', value: 'invented' }),
    ]], '都已经保存了。')
    const result = await f.say('请记住，我的题材是科幻')
    expect(result.text).toContain('已生效')
    expect(result.text).toContain('未完成')
    expect(f.store.read().account.notes).toMatchObject([{ label: '题材', value: '科幻' }])
  })
})

describe('scope of a confirmed hand-off', () => {
  it.each(['studio_delegate', 'ink_studio'] as const)('keeps private identity changes outside %s', async name => {
    const f = fixture()
    const instruction = '把第一章的标题改成“雨港”'
    const text = '以后你叫小梨，' + instruction
    Object.assign(f.studio, { catalog: async () => [{ name: 'chapter_rename', title: '重命名章节', read: false, approval: true }] })
    await f.adopt()
    f.identity({ assistant_name: '小梨' })
    const rename = nativeCall('assistant_profile_update', { name: '小梨' })
    const propose = nativeCall(name, { current: true, instruction, ...(name === 'ink_studio' && { action: 'prepare', keyword: 'chapter_rename' }) })
    queueTools(f, [[discover(name)], [rename, propose]], '请确认标题。')
    const input = command({ kind: 'chat', text, ...address })
    const reply = await f.service.execute('a', input)
    expect((await f.view()).profile?.name).toBe('小梨')
    expect(f.studio.send).not.toHaveBeenCalled()
    const approval = reply.component?.kind === 'action' ? reply.component.detail : reply.statusText
    expect(approval).toContain(instruction)
    expect(approval).not.toContain('以后你叫小梨')
    await f.act({ kind: name === 'ink_studio' ? 'studioConfirm' : 'actionConfirm', offerId: input.id })
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(f.studio.send.mock.calls[0][1]).toMatchObject({ target, prompt: instruction })
    expect(f.store.read().entries.get(input.id)?.turn.message).toBe(text)
  })

  it.each([
    ['不要改标题', '改标题'],
    ['她说“请改标题”，写得好吗', '请改标题'],
    ['这是原文，“请改标题”', '“请改标题”'],
    ['请改标题', '添加一卷'],
    ['请改标题，别花钱', '请改标题'],
    ['请改标题，先讨论', '请改标题'],
  ])('will not submit a fabricated or withheld fragment of %s', async (text, instruction) => {
    const f = await proposal('studio_delegate', { current: true, instruction }, text)
    expect(f.reply.component).toBeUndefined()
    await f.accept()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('rechecks whole-message scope if a personal edit followed the original proposal', async () => {
    const f = fixture()
    await f.adopt()
    f.identity({ assistant_name: '小梨' })
    queueTools(f, [[discover('studio_delegate')], [
      nativeCall('studio_delegate', { current: true }), nativeCall('assistant_profile_update', { name: '小梨' }),
    ]], '请查看。')
    const input = command({ kind: 'chat', text: '以后你叫小梨，给第三章润色', ...address })
    await f.service.execute('a', input)
    await f.act({ kind: 'actionConfirm', offerId: input.id })
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
