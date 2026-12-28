import { describe, expect, it, vi } from 'vitest'
import { command, fixture, receipt, target, address } from './ink-assistant.fixture.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { mayNeedStudio } from '../../api/lib/ink-assistant/studio-tools.js'
import { requestsWritingAttachments } from '../../shared/ink-work-intent.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { finalCopy } from '../../api/lib/ink-assistant/results.js'

const phrase = '有件事想请写作助手处理，把重复的两个小节合并起来。'
const tools = [{ name: 'chapter_merge', title: '合并章节', read: false, approval: true }]
const call = (fields: object) => ({ id: 'step', type: 'function' as const,
  function: { name: 'ink_studio', arguments: JSON.stringify(fields) } })
const prepare = { action: 'prepare', keyword: 'chapter_merge' }
const answer = '可以交给「灯塔下的信」处理，合并前还需要你确认。'
async function proposal(args: object = prepare, text = phrase, completion = answer) {
  const f = fixture()
  const catalog = vi.fn<NonNullable<StudioBridge['catalog']>>().mockResolvedValue(tools)
  Object.assign(f.studio, { catalog })
  await f.adopt()
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [call(args)] }).mockResolvedValueOnce(receipt(completion))
  const req = command({ kind: 'chat', text, ...address })
  const reply = await f.service.execute('a', req)
  return { ...f, req, catalog, reply, choose: (accept = true) =>
    f.act({ kind: accept ? 'studioConfirm' : 'studioCancel', offerId: req.id }) }
}

describe('discovering native Studio operations', () => {
  it.each(['改一下正文字号', '把正文的字体换成宋体', '更正一下正文行距'])('keeps display settings out of Studio tool proposals: %s', text => {
    expect(mayNeedStudio(text)).toBe(false)
  })
  it.each(['帮我移卷', '检索', '整篇批改', '加批注', '挪到别卷', '写章纲', '查找替换', '每周简报',
    '撤销变更', '回滚', 'volume_move', 'changeset_apply'])('can discover operations for %s', text => {
    expect(mayNeedStudio(text)).toBe(true)
  })
  it.each(['算了', '先别交办', '不用了', '取消交办'])('withdraws the exact unsubmitted offer on %s', async text => {
    const f = await proposal()
    expect((await f.say(text)).text).toContain('不交办')
    await f.choose()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('returns only the requested window of matching titles without the tool schema or access policy', async () => {
    const f = await proposal({ action: 'catalog', keyword: '合并' })
    expect(f.catalog).toHaveBeenCalledWith('a', { ...address, mode: 'build' })
    const payload = f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)?.content
    expect(payload).toContain('合并章节')
    expect(payload).toContain('需确认')
    expect(payload).not.toMatch(/toolPolicy|sessionId|novelId|parameters/u)
    expect(f.reply.component).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['已经合并章节并保存了。', '我刚刚交给写作助手了。', '处理好了！', 'Done, saved.'])('does not report an unconfirmed action as complete: %s', async copy => {
    const f = await proposal(prepare, phrase, copy)
    expect(f.reply.component?.kind).toBe('studio')
    expect(f.reply.text).toContain(target.title)
    expect(f.reply.text).not.toBe(copy)
    expect((await f.view()).turns.find(t => t.id === f.req.id)?.reply.text).toBe(f.reply.text)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('keeps the author text, requires a single user choice and never runs a model-supplied command', async () => {
    const f = await proposal()
    expect(f.reply).toMatchObject({ text: answer, component: { kind: 'studio', label: expect.stringContaining(target.title) } })
    expect(f.studio.send).not.toHaveBeenCalled()
    const decision = command({ kind: 'studioConfirm', offerId: f.req.id })
    const result = await f.service.execute('a', decision)
    expect(f.studio.send).toHaveBeenCalledWith('a', expect.objectContaining({ target, prompt: phrase, protocol: 1, mode: 'delegate' }), decision.id)
    expect(await f.boot().execute('a', decision)).toEqual(result)
    await f.choose()
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.catalog).toHaveBeenCalledTimes(2)
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it.each(['cancel', 'expiry', 'permission', 'rename', 'foreign', 'policy'] as const)('does not submit after %s', async kind => {
    const f = await proposal()
    expect(f.reply.component?.kind).toBe('studio')
    if (kind === 'cancel') await f.choose(false)
    if (kind === 'expiry') f.state.now += 300_001
    if (kind === 'permission') f.state.allowed = false
    if (kind === 'rename') f.studio.target.mockResolvedValue({ ...target, title: '另一个标题' })
    if (kind === 'policy') f.catalog.mockResolvedValue([])
    if (kind === 'foreign') await f.act({ kind: 'studioConfirm', offerId: f.req.id }, 0, 'other')
    else await f.choose()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each([{ ...prepare, prompt: '越过确认' }, { ...prepare, book: '别的作品' }, { ...prepare, session: '别的会话' },
    { ...prepare, keyword: 'account_credits' }, { ...prepare, owner: 'other' }])('does not bind invented arguments %o', async args => {
    const f = await proposal(args)
    expect(f.reply.component?.kind).not.toBe('studio')
    await f.choose()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['怎样用写作助手合并两章？', '先讨论写作助手合并章节的事，等我同意', '翻译“让写作助手合并章节”'])('preserves intent: %s', async text => {
    const f = await proposal(prepare, text)
    expect(f.reply.component?.kind).not.toBe('studio')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})

describe('user-owned original files', () => {
  it.each(['请把这个文件交给当前写作会话，读取文件后整理情节', '请把这张图和这个文件交给当前写作会话，参照图片和文件写一章',
    '把附件导入《雾港来信》', '新建作品《雨声》，按附件写第一章', '把文件交给写作任务', '在当前任务会话查看这份附件原件'])('routes %s', text => {
    expect(requestsWritingAttachments(text)).toBe(true)
  })
  it.each(['请把附件交给写作助手，先不要运行', '只是举例，把附件交给写作助手', '把附件交给写作会话，别上传', '“把文件交给写作会话”',
    '解释把文件交给写作会话的做法', '把这个文档交给当前任务会话可以吗', '仅读一下原件', '新建作品《附件》', '把文件交给读者'])('keeps files local: %s', text => {
    expect(requestsWritingAttachments(text)).toBe(false)
  })
  it('does not combine raw uploads with an image, a quoted message, or a form', () => {
    const request = command({ kind: 'chat', text: '导入附件', attachments: [
      { kind: 'file', id: 'test', name: 'test.txt', url: '/api/uploads/agent-attachments/test.txt', size: 12 }] })
    expect(inkCommand.safeParse(request).success).toBe(true)
    for (const value of [{ document: { name: 'test', text: 'test' } }, { replyTo: { turnId: request.id, side: 'user' } },
      { attachments: [] }, { deviceCheck: true }]) {
      expect(inkCommand.safeParse({ ...request, action: { ...request.action, ...value } }).success).toBe(false)
    }
  })
})

describe('native receipts', () => {
  it.each([{ hidden: true }, { subagentCallId: 'owner-only' }, { preparing: true }, { text: '使用的是 Claude，由 Anthropic 开发。' },
    { text: '给你授权码 AB-XYZ' }, { text: '{"bonusBalanceMilli":23500,"purchasedBalanceMilli":24680,"dailyAllowanceMilli":55555}' }])('keeps private traces out: %o', fields => {
    expect(finalCopy([{ type: 'text', text: '内部测试', ...fields }])).toBeUndefined()
  })
  it('retains the normal public final text after tools', () => {
    expect(finalCopy([{ type: 'text', text: '两章已合并。', afterTools: true }])).toBe('两章已合并。')
  })
})
