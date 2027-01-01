import { memoryReview, closeMemory, personalNote } from './ink-assistant-memory.fixture.js'
import { expect, it, vi } from 'vitest'
import { cardDecision } from '../../api/lib/ink-assistant/workspace.js'
import { platformFacts } from '../../api/lib/ink-assistant/product-context.js'
import { liveOffer, receipt as privateReceipt } from '../../api/lib/ink-assistant/personal-common.js'
import { presentTools, toolRegistry, verifiedResponse } from '../../api/lib/ink-assistant/tool-loop.js'
import type { ToolContext } from '../../api/lib/ink-assistant/tool-contract.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, credit, fixture, origin } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

// Script only provider choices. The in-memory journal, guards and card
// eligibility are the actual implementations, not model decision evidence.
const returned = (f: ReturnType<typeof fixture>) => f.model.prepare.mock.calls.at(-1)![0].messages
  .filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
const use = () => nativeCall('reset_card_preview')
const usage = (...sections: string[]) => nativeCall('account_usage_get', { sections })
function decision(percent: number) {
  const summary = credit()
  Object.assign(summary.formalMembership!, { remainingPercent: percent, spendable: true, walletExhausted: false })
  return cardDecision(summary, origin, true)!
}

it('keeps an ineligible display distinct from a pending redemption and allows a later authorized projection', async () => {
  const f = fixture()
  await f.adopt()
  f.state.limit = decision(12)
  f.studio.account.mockResolvedValueOnce({ facts: { 创作区额度: { 套餐剩余: '12%' } }, readTools: ['account_credits'] })
    .mockResolvedValueOnce({ facts: { 重置卡: { 可用张数: 3 } }, readTools: ['account_credits', 'account_credit_history'] })
  queueTools(f, [[discover('account_usage_get', 'reset_card_preview')], [usage('plan', 'credits'), use()],
    [usage('cards', 'resets')]], '套餐剩余12%。系统已经把可用重置卡的确认卡发给你了。卡上有具体是哪张卡，看过后点确认才会使用。还有3张。')
  const input = command({ kind: 'chat', text: '查一下额度、重置时间和重置卡。' })
  const reply = await f.service.execute('a', input)
  expect(reply.text).toContain('12%')
  expect(reply.text).toContain('还有3张')
  expect(reply.text).not.toMatch(/确认卡|点确认|卡上有/)
  expect(reply.component).toMatchObject({ kind: 'studio-limit', next: ['usage', 'wait'] })
  const stored = f.store.read().entries.get(input.id)!
  expect(stored.offer).toBeUndefined()
  expect(stored.readTools).toEqual(['account_credits', 'account_credit_history'])
  expect(stored.tools?.steps.at(-2)).toMatchObject({ state: 'ok', readOnly: true })
  expect(returned(f).slice(-2)).toMatchObject([
    { status: 'ok', data: { privateReceipt: true, awaitingUser: false, executed: false } },
    { status: 'ok', data: { 重置卡: { 可用张数: 3 } } },
  ])
  expect(await f.boot().execute('a', input)).toEqual(reply)
  expect(f.studio.account).toHaveBeenCalledTimes(2)
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it('preserves a valid card across another read without exposing its ID or consuming it', async () => {
  const f = fixture()
  await f.adopt()
  f.state.limit = decision(9)
  f.studio.account.mockResolvedValue({ facts: { 库存: 1 }, readTools: ['account_credits'] })
  queueTools(f, [[discover('account_usage_get', 'reset_card_preview')], [use(), usage('cards')]], '请查看确认卡。')
  const reply = await f.say('申请用卡并查看库存')
  expect(reply.component).toMatchObject({ next: ['confirm-card', 'wait'] })
  expect(returned(f).slice(-2)).toMatchObject([{ status: 'pending', data: { awaitingUser: true, executed: false } }, { status: 'ok' }])
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('fixture-card')
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it.each(['expired', 'denied', 'mismatched'] as const)('never claims a confirmation for a %s offer', async mode => {
  const f = fixture()
  await f.adopt()
  f.state.limit = decision(9)
  if (mode === 'expired') f.state.limit.offer!.deadline = origin
  if (mode === 'denied') f.studio.accountAllowed.mockResolvedValue(false)
  if (mode === 'mismatched') f.state.limit.reply = decision(12).reply
  queueTools(f, [[discover('reset_card_preview')], [use()]], '已发重置卡确认卡。')
  const reply = await f.say('申请使用一张卡')
  expect(reply.component).toBeUndefined()
  expect(reply.text).not.toContain('已发')
  expect(returned(f).at(-1)).toMatchObject({ status: 'failed' })
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it('checks owner, turn and expiry independently of UI components', () => {
  const ctx = { owner: 'a', entry: { turn: { id: 't' } }, now: origin } as ToolContext
  const offer = { owner: 'a', turnId: 't', deadline: origin + 1 }
  expect(liveOffer(ctx, offer)).toBe(true)
  for (const patch of [{ owner: 'b' }, { turnId: 'other' }, { deadline: origin }]) expect(liveOffer(ctx, { ...offer, ...patch })).toBe(false)
  expect(privateReceipt(decision(9).reply, true).status).toBe('ok')
  expect(privateReceipt(decision(9).reply).status).toBe('failed')
})

it('cannot use an unrelated public profile approval as a card redemption receipt', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'v1' })
  queueTools(f, [[nativeCall('account_profile_update', { nickname: '小风' })]], '重置卡确认卡已发出。请点确认使用重置卡。')
  const reply = await f.say('改公开昵称为小风')
  expect(reply.component?.kind).toBe('action')
  expect(reply.text).not.toContain('重置卡')
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it.each(['改好了，以后我就叫 Nova。', '改完了，从此我叫Nova！'])('preserves verified adjacent identity acknowledgement %s', async answer => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova' })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova' })]], answer)
  expect((await f.say('你把你名字改成Nova，我以后就叫你Nova了。')).text).toBe(answer)
  expect(f.store.read().account.profile).toEqual({ name: 'Nova', look: 'ink' })
  expect(f.studio.account).not.toHaveBeenCalled()
})

it.each(['阿夏', '错名'])('checks both independent identity commits against the correct target for %s', async address => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova', user_address: '阿夏' })
  const answer = '两件事都改好了：以后我叫 Nova，私下称呼你「' + address + '」。'
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova' }), nativeCall('user_address_preference_update', { name: '阿夏' })]], answer)
  const input = command({ kind: 'chat', text: '你叫Nova，叫我阿夏。' })
  const reply = await f.service.execute('a', input)
  if (address === '阿夏') expect(reply.text).toBe(answer)
  else expect(reply.text).not.toContain(address)
  const row = f.store.read().entries.get(input.id)!
  expect(row.tools?.steps.map(s => s.commit)).toEqual(['ok', 'ok'])
  expect(f.store.read().account.notes).toMatchObject([{ value: '阿夏' }])
  expect(JSON.stringify([row, f.model.prepare.mock.calls])).not.toContain('addressProof')
  expect(verifiedResponse(row, answer, { name: 'Nova', look: 'ink' })).not.toContain('私下称呼你')
})

it.each(['改好了，以后我就叫另一个。', '已改成NovaX。', '改好了，以后我叫Nova，还把形象改好了。', '改好了，以后我就叫Nova，已经发出私信。',
  '改好了，以后我就叫Nova，私下称呼你阿夏。'])('rejects contradictory or unsupported claims %s', answer => {
  const row = { tools: { steps: [{ name: 'assistant_profile_update', state: 'ok', commit: 'ok', profileFields: ['name'] }] } } as RecordEntry
  expect(verifiedResponse(row, answer, { name: 'Nova', look: 'ink' })).not.toMatch(/改好了|NovaX/)
})

it('invalidates the transient address proof after disabling memory in another tool step', async () => {
  const f = fixture()
  await f.adopt()
  memoryReview(f, { target: 'user_address', subject: 'author_private', value: '阿夏' }, closeMemory)
  queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })],
    [discover('assistant_memory_toggle')], [nativeCall('assistant_memory_toggle', { enabled: false })]], '以后我就叫你阿夏。')
  const result = await f.say('以后叫我阿夏，然后关闭记忆。')
  expect(f.store.read().account.assistantMemoryDisabled).toBe(true)
  expect(result.text).not.toContain('阿夏')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain('addressProof')
})

it.each(['failed', 'unknown', 'pending', 'ok'])('never counts an uncommitted %s receipt as an applied name', state => {
  const row = { tools: { steps: [{ name: 'assistant_profile_update', state, profileFields: ['name'] }] } } as RecordEntry
  expect(verifiedResponse(row, '改好了，以后我就叫Nova。', { name: 'Nova', look: 'ink' })).not.toContain('改好了')
})

it('distinguishes failed history searches from an empty authorized search', async () => {
  const f = fixture()
  await f.adopt()
  const history = (keyword?: string) => nativeCall('ink_find', { area: 'history', keyword })
  queueTools(f, [[history(), history('改')]], '我翻了一下之前的对话记录，没有找到咱们聊过要改哪一处。你具体想改哪一项？告诉我改什么，我就直接动手。')
  const reply = await f.say('就改那个')
  expect(reply.statusText).toContain('历史对话 · 未核实')
  expect(reply.text).toContain('你具体想改哪一项')
  expect(reply.text).not.toMatch(/没有找到|直接动手/)
  expect(returned(f).map(r => r.status)).toEqual(['failed', 'failed'])
  queueTools(f, [[history('稀有词组')]], '这个词没有匹配。')
  await f.say('找找稀有词组')
  expect(returned(f).at(-1)).toMatchObject({ status: 'ok', data: { matched: false } })
})

it('detects alternating protected reads even when the model changes the batch shape', async () => {
  const f = fixture()
  await f.adopt()
  const overview = vi.fn(async () => ({ text: '仅本人可见', state: { area: 'progress', view: 'unfinished', page: 1 } }))
  Object.assign(f.studio, { overview })
  const progress = () => nativeCall('studio_progress', { area: 'progress', view: 'unfinished' })
  const invalid = () => nativeCall('ink_find', { area: 'history' })
  queueTools(f, [[discover('studio_progress')], [progress()], [invalid(), progress()], [invalid()], [progress()]], '看一下进度。')
  await f.say('看看进度')
  expect(overview).toHaveBeenCalledOnce()
  expect(f.model.prepare.mock.calls.at(-1)![0].tools).toBeUndefined()
  expect(returned(f).at(-1).notice).toContain('重复请求')
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('仅本人可见')
})

it('permits the same authorized read when the underlying projection changes', async () => {
  const f = fixture()
  await f.adopt()
  for (const count of [1, 1, 2, 2]) {
    f.studio.account.mockResolvedValueOnce({ facts: { 重置卡: { 可用张数: count } }, readTools: ['account_credits'] })
  }
  queueTools(f, [[discover('account_usage_get')], [usage('cards')], [usage('cards')], [usage('cards')], [usage('cards')]], '现在有2张。')
  await f.say('看看重置卡')
  expect(f.studio.account).toHaveBeenCalledTimes(4)
  expect(returned(f).at(-1).data.重置卡.可用张数).toBe(2)
  expect(f.model.prepare.mock.calls.at(-1)![0].tools).toBeDefined()
})

it('retains verbatim-only memory and separates local listening from signed-in reading sync', async () => {
  const f = fixture()
  await f.adopt()
  memoryReview(f, personalNote('创作篇幅', '短篇', 'memory_correct'))
  const save = (value: string) => nativeCall('assistant_memory_save', { label: '创作篇幅', value })
  queueTools(f, [[discover('assistant_memory_save')], [save('我写短篇，长篇是角色写的')], [save('短篇')]], '记下了。')
  await f.say('刚才记反了，我写短篇，长篇是书里的人写的。')
  expect(returned(f).at(-2)).toMatchObject({ status: 'failed', data: { reason: expect.stringContaining('连续原文') } })
  expect(f.store.read().account.notes).toMatchObject([{ value: '短篇' }])
  expect(JSON.stringify(toolRegistry.find(t => t.definition.function.name === 'assistant_memory_save')?.definition)).toContain('不拼接')
  for (const topic of ['reading', 'reader'] as const) {
    expect(platformFacts(topic)).toContain('登录同一账号')
    expect(platformFacts(topic)).toMatch(/听书.{0,20}本机/)
  }
})

it('separates the exact approval suffix from generated tool receipts', () => {
  const text = '预计费用 1 元'
  const row = { tools: { presentation: { text, component: { kind: 'action', label: '确认', detail: '画封面' } } } } as RecordEntry
  const ledger = '进度与归档查询 7 · 未完成\n记忆 · 已新增'
  const reply = presentTools(row, { text: '请确认。', statusText: ledger })
  expect(reply).toMatchObject({ text: '请确认。', statusText: ledger + '\n\n' + text, cardTermsLength: text.length })
  expect(presentTools(row, { text: ledger, status: true })).toMatchObject({
    text: ledger + '\n\n' + text, status: true, cardTermsLength: text.length,
  })
})
