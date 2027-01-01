import { directReview } from './ink-assistant-direct.fixture.js'
import { memoryReview, closeMemory } from './ink-assistant-memory.fixture.js'
import { expect, it, vi } from 'vitest'
import { address, command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { project } from './ink-assistant-personal.fixture.js'
import { stepError } from '../../api/lib/ink-assistant/run-trace.js'

type Fixture = ReturnType<typeof fixture>
const returned = (f: Fixture) => f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
  .map(m => JSON.parse(m.content))

it.each([
  ['我在想，叫你星桥好听吗？', { speech: 'question' }],
  ['我觉得星桥更合适。', { speech: 'opinion' }],
  ['等改版后再叫星桥。', { effective: 'later' }],
  ['若我同意，就给你换成星桥。', { effective: 'conditional' }],
  ['请把同名角色改为星桥。', { subject: 'fiction' }],
  ['星桥是台词里的名字：“你叫星桥”。', { authority: 'quotation' }],
  ['你叫星桥，等等先别动。', { speech: 'withdrawal' }],
  ['我给你起名星桥。', { effective: undefined }],
  ['我给你起名星桥。', { expired: true }],
] as const)('rejects mismatched or incomplete identity evidence for %s', async (source, patch) => {
  const f = fixture()
  await f.adopt()
  const change = { source, target: 'assistant_name', value: '星桥', speech: 'decision', subject: 'companion',
    effective: 'now', authority: 'speaker' }
  f.review.mockImplementationOnce(async () => {
    if ('expired' in patch) f.state.now += 120001
    else Object.assign(change, patch)
    return { ...receipt(''), calls: [nativeCall('report_identity_requests', { changes: [change] })] }
  })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: '星桥' })]], '你确认一下就生效；要现在改吗？')
  const input = command({ kind: 'chat', text: source })
  const reply = await f.service.execute('a', input)
  expect(reply.text).not.toContain('确认一下就生效')
  expect(reply.component).toBeUndefined()
  expect(returned(f)).toMatchObject([{ status: 'failed', disposition: expect.stringContaining('没有生成确认卡') }])
  expect((await f.boot().view('a')).profile?.name).toBe('小墨')
  expect(await f.boot().execute('a', input)).toEqual(reply)
  expect(f.review).toHaveBeenCalledOnce()
  expect(f.post).toHaveBeenCalledTimes(2)
  const schema = f.model.prepare.mock.calls[1][0].tools![0].function.parameters
  expect(schema).toMatchObject({ properties: { changes: { items: { required: expect.arrayContaining(
    ['speech', 'subject', 'authority', 'effective', 'target', 'value', 'source']) } } } })
})

it('keeps literary analysis while rejecting an invented effect after discovery', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[discover('device_settings_apply')]], '我已将您的字体调大一点。她已把字体调大了。')
  const reply = await f.say('分析这句对白')
  expect(reply.text).toBe('她已把字体调大了。')
  expect(returned(f)[0]).toMatchObject({ data: { executed: false } })
})

it('keeps a usage lookup separate from the failure to preview redemption', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts: { 创作区额度: { 套餐剩余: '12%' } } })
  queueTools(f, [[discover('account_usage_get', 'reset_card_preview')],
    [nativeCall('account_usage_get', { sections: ['credits'] }), nativeCall('reset_card_preview')]],
  '创作区额度还剩12%。已为您准备好重置卡。')
  const reply = await f.say('看看额度。')
  expect(reply.text).toContain('12%')
  expect(reply.statusText).toContain('重置卡使用预览 · 未完成')
  expect(JSON.stringify(reply)).not.toMatch(/账号用量 · 未完成|准备好/)
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it('does not infer a private list is empty or replace the first receipt', async () => {
  const f = fixture()
  await f.adopt()
  const overview = vi.fn(async () => ({ text: '第一份私密记录', state: { area: 'progress', view: 'unfinished', page: 1 } }))
  Object.assign(f.studio, { overview })
  queueTools(f, [[discover('studio_progress')], ['unfinished', 'recent'].map(view =>
    nativeCall('studio_progress', { area: 'progress', view }))], '未完成清单也是空的；需要先过隐私确认才能看。')
  const reply = await f.say('看看任务进度')
  expect(overview).toHaveBeenCalledOnce()
  expect(reply.text).toContain('第一份私密记录')
  expect(reply.text).not.toMatch(/是空的|隐私确认/)
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('第一份私密记录')
  expect(returned(f).slice(-2)).toMatchObject([
    { status: 'ok', data: { privateReceipt: true, visibility: expect.stringContaining('不能推断') } },
    { status: 'failed', data: { error: 'protected_receipt_pending', reason: expect.stringContaining('另发消息') } },
  ])
})

it.each([
  [{ action: 'catalog' }, 'catalog_unavailable'],
  [{ action: 'catalog', page: 0 }, 'invalid_arguments'],
  [{ action: 'prepare', current: true }, 'invalid_tool_name'],
  [{ action: 'prepare', keyword: 'chapter_merge' }, 'missing_target'],
] as const)('explains a catalog failure without inventing session state for %j', async (args, error) => {
  const f = fixture()
  await f.adopt()
  const catalog = vi.fn()
  if (error !== 'catalog_unavailable') Object.assign(f.studio, { catalog })
  queueTools(f, [[nativeCall('ink_studio', args)]], '先核对。')
  await f.act({ kind: 'chat', text: '把重复的两个小节合并起来。', ...address })
  expect(returned(f)).toMatchObject([{ status: 'failed', data: { error } }])
  expect(catalog).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
})

it.each([
  [{ nickname: '小风', bio: '' }, { nickname: '小风' }],
  [{ nickname: '小风', clearBio: true }, { nickname: '小风', bio: '' }],
  [{ nickname: '小风', bio: '爱读书' }, { nickname: '小风', bio: '爱读书' }],
  [{ bio: '' }, { bio: '' }],
  [{ clearBio: true }, { bio: '' }],
])('binds the approved fields and the undo to the actual preview for %j', async (args, profile) => {
  const f = fixture()
  await f.adopt()
  const before = { ...('nickname' in profile && { nickname: '原昵称' }), ...('bio' in profile && { bio: '原简介' }) }
  const undo = { before: { profile: before }, after: { profile } }
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'v1' })
    .mockResolvedValueOnce({ facts: {}, changed: 'profile', undo })
  queueTools(f, [[nativeCall('account_profile_update', args)]], '先看看预览。')
  const input = command({ kind: 'chat', text: ['nickname' in profile && '改公开昵称为小风',
    'bio' in profile && (profile.bio ? '改简介为爱读书' : '清空简介')].filter(Boolean).join('，') })
  const preview = await f.service.execute('a', input)
  expect(preview.component?.kind).toBe('action')
  expect(returned(f)[0].data).toMatchObject({ fields: Object.keys(profile), executed: false,
    clearBio: 'bio' in profile && profile.bio === '' })
  expect(JSON.stringify(preview.component).includes('清空个人简介')).toBe('bio' in profile && profile.bio === '')
  expect(f.studio.account).toHaveBeenCalledOnce()
  const confirm = command({ kind: 'actionConfirm', offerId: input.id })
  const confirmed = await f.service.execute('a', confirm)
  expect(confirmed.settingsChanged).toBe('profile')
  expect(await f.boot().execute('a', confirm)).toEqual(confirmed)
  expect(f.studio.account).toHaveBeenCalledTimes(2)
  expect(f.studio.account.mock.calls[1][1]).toEqual({ settings: { profile, expectedProfileVersion: 'v1' } })
  expect(f.store.read().account.lastSetting).toMatchObject({ account: undo })
  directReview(f, { name: 'account_settings_undo', args: { fields: Object.keys(profile).map(key => 'profile.' + key) } })
  queueTools(f, [[discover('account_settings_undo')], [nativeCall('account_settings_undo')]], '核对撤销。')
  await f.say('撤销。')
  expect(f.studio.account.mock.calls.at(-1)![1]).toEqual({ undo })
})

it('rejects contradictory clear and replacement before requesting a preview', async () => {
  const attempt = await project('简介写爱读书', 'account_profile_update', { clearBio: true, bio: '爱读书' })
  expect(attempt.account).toEqual([])
  expect(attempt.result.status).toBe('failed')
})

it.each([
  ['invalid_tool_name', 'invalid'], ['missing_target', 'invalid'], ['catalog_unavailable', 'unavailable'],
  ['incompatible_context', 'conflict'], ['access_denied', 'denied'], ['catalog_unverified', 'unknown'],
  ['another_error', 'unknown'],
])('projects only the trace category for %s', (error, category) => {
  const data = { error, text: '不能保留的文本' }
  expect(stepError('failed', data)).toBe(category)
  expect(stepError('unknown', data)).toBe('no_receipt')
  expect(stepError('ok', data)).toBeUndefined()
})

it('requires a new preview for a legacy ambiguous combined deletion', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'v1' })
  queueTools(f, [[nativeCall('account_profile_update', { nickname: '小风', clearBio: true })]], '看看这份预览。')
  const input = command({ kind: 'chat', text: '改公开昵称为小风，清空简介' })
  await f.service.execute('a', input)
  await f.store.locked('a', async tx => {
    const row = (await tx.entry(input.id))!
    const action = row.actionOffer!.action
    if (action.kind !== 'publicProfile') throw Error('wrong card')
    delete action.clearBio
    await tx.save(row)
  })
  expect((await f.act({ kind: 'actionConfirm', offerId: input.id })).settingsChanged).toBeUndefined()
  expect(f.studio.account).toHaveBeenCalledOnce()
})

it('never carries an unbound recent discussion or reference from a prepared request into a later model round', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockImplementationOnce(async () => {
    const facts = f.model.prepare.mock.calls.at(-1)![0].messages[1]
    const data = JSON.parse(facts.content.slice('参考资料\n'.length))
    data.墨域资料 = { ...data.墨域资料, 最近明确讨论: { 作品名: '过期书名', 时间: '昨天' }, 最近引用: ['旧引用'] }
    facts.content = '参考资料\n' + JSON.stringify(data)
    return { ...receipt(''), calls: [discover('assistant_memory_toggle')] }
  })
  memoryReview(f, closeMemory)
  queueTools(f, [[nativeCall('assistant_memory_toggle', { enabled: false })]], '已核对。')
  await f.say('关闭小墨记忆')
  expect(f.model.prepare.mock.calls[0][0].messages[1].content).toContain('过期书名')
  expect(f.model.prepare.mock.calls[1][0].messages[1].content).not.toMatch(/过期书名|旧引用/)
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/过期书名|旧引用/)
  expect(f.store.read().account.assistantMemoryDisabled).toBe(true)
})

it.each(['最近明确讨论', '最近引用'] as const)('withdraws the actual authorized %s after disabling memory', async field => {
  const f = fixture()
  await f.adopt()
  const book = { novelId: 'book', title: '独立已核对书名' }
  f.studio.booksNamed.mockImplementation(async (owner, title) => owner === 'a' && title === book.title ? [book.novelId] : [])
  f.studio.library.mockResolvedValue({
    book, novelId: book.novelId, facts: { 作品: [book.title] },
    dependencies: [{ book: true, novelId: book.novelId }], readTools: ['account_novels'],
  })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', keyword: book.title })]], '找到了这部书。')
  const initial = command({ kind: 'chat', text: '查这本书：' + book.title, novelId: book.novelId })
  await f.service.execute('a', initial)
  const previous = f.store.read().entries.get(initial.id)!
  expect(previous.bookReference).toEqual(book)
  f.state.now += 1000
  memoryReview(f, closeMemory)
  const start = f.model.prepare.mock.calls.length
  queueTools(f, [[discover('assistant_memory_toggle')], [nativeCall('assistant_memory_toggle', { enabled: false })]], '已核对。')
  await f.say('关闭小墨记忆', field === '最近引用' ? book.novelId : undefined)
  const first = JSON.parse(f.model.prepare.mock.calls[start][0].messages[1].content.slice('参考资料\n'.length)).墨域资料
  expect(first[field]).toEqual(field === '最近引用' ? book.title : { 作品名: book.title, 时间: previous.turn.at })
  const continuation = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
  expect(continuation).not.toContain(book.title)
  expect(continuation).not.toMatch(/最近引用|最近明确讨论/)
  expect(f.store.read().account.assistantMemoryDisabled).toBe(true)
})
