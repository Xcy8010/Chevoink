import { expect, it } from 'vitest'
import { reservations } from '../../api/lib/ink-assistant/allowance.js'
import { emptyReason, modelReply } from '../../api/lib/ink-assistant/model.js'
import { usageLines } from '../../api/lib/ink-assistant/visible-receipt.js'
import { command, fixture } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const base = { id: 'isolated', usage: { prompt_tokens: 17, completion_tokens: 21 } }
const chat = (message: object, finish_reason = 'stop') => modelReply({ ...base, choices: [{ message, finish_reason }] }, false)
const facts = { 创作区额度: { 套餐剩余: '12%', 额度重置时间: '2026-12-18 11:30 北京时间', 私密: '不可显示' },
  重置卡: { 可用张数: 3, 本页: [{ 卡号: '不可显示' }] } }
const input = () => command({ kind: 'chat', text: '查一下当前额度、重置时间和重置卡。' })
async function account() {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts, readTools: ['account_credits'] })
  queueTools(f, [[discover('account_usage_get')], [nativeCall('account_usage_get', { sections: ['plan', 'credits', 'cards'] })]])
  return f
}

it.each([
  ['refused', chat({ refusal: '不可显示', content: '不可显示' })],
  ['refused', modelReply({ ...base, status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] }, true)],
  ['invalid_call', chat({ tool_calls: [{}] }, 'tool_calls')],
  ['incomplete', chat({ content: null }, 'length')],
  ['error_envelope', modelReply({ ...base, error: { message: '不可显示' } }, false)],
  ['account_filtered', chat({ content: '创作区额度剩余99%' })],
  ['protocol_filtered', chat({ content: '<think>不可显示</think>' })],
] as const)('does not substitute a business result for %s', async (reason, receipt) => {
  expect(emptyReason(receipt)).toBe(reason)
  expect(receipt.answer).toBe('')
  expect(JSON.stringify(receipt)).not.toMatch(/不可显示|filtered|99%/)
  const f = await account()
  f.post.mockResolvedValueOnce(receipt)
  const reply = await f.service.execute('a', input())
  expect(reply.text).not.toMatch(/12%|不可显示|99%|3 张/)
  expect(f.store.read().charges).toHaveLength(3)
})

it('renders only authorized projected fields on a complete empty answer and never sends again', async () => {
  const f = await account()
  const request = input()
  const empty = chat({ content: null })
  expect(emptyReason(empty)).toBe('empty_body')
  f.post.mockResolvedValueOnce(empty)
  const reply = await f.service.execute('a', request)
  expect(reply.text.split('\n')[0]).toBe('模型回复 · 无正文')
  expect(reply.text).toContain('12%')
  expect(reply.text).toContain('2026-12-18 11:30 北京时间')
  expect(reply.text).toContain('3 张')
  expect(reply.text).not.toMatch(/不可显示|确认卡/)
  expect(await f.boot().execute('a', request)).toEqual(reply)
  await f.boot().retry('a', { request: request.id, epoch: 0 })
  expect(f.post).toHaveBeenCalledTimes(3)
  expect(f.studio.account).toHaveBeenCalledOnce()
  expect(f.studio.redeem).not.toHaveBeenCalled()
  expect(f.store.read().charges).toHaveLength(3)
  expect(reservations(f.store.read().account)).toHaveLength(0)
})

it('does not recover a restricted or stale projection after permission loss', async () => {
  const f = await account()
  f.post.mockImplementationOnce(async () => {
    f.studio.accountAllowed.mockResolvedValue(false)
    return chat({ content: '' })
  })
  const result = await f.service.execute('a', input())
  expect(result.text).not.toMatch(/12%|3 张/)
  expect(f.store.read().charges).toHaveLength(3)
  expect(usageLines({ 创作区额度: { 套餐剩余: '119%', 额度重置时间: '不可显示' }, 重置卡: { 可用张数: -3 } })).toEqual([])
})

it('an empty metered response alone is not evidence of model read or tool success', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(chat({ content: ' ' }))
  const result = await f.say('问候')
  expect(result.delivery).toBe('unanswered')
  expect((await f.view()).turns.at(-1)?.modelReadAt).toBeUndefined()
  expect(f.store.read().charges).toHaveLength(1)
})

it('preserves unambiguous natural content and binds an ambiguous name to the committed companion', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova' })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova' })]], '好，已经帮你把名字改成 Nova 了。以后听你叫 Nova，我就应。')
  const result = await f.say('你以后叫Nova吧')
  expect(result.text).toContain('以后听你叫 Nova，我就应。')
  expect(result.statusText).toContain('助理名称 · Nova')
  expect(result.text).not.toContain('助理名称 · Nova')
  expect(result.text).not.toContain('那我以后就叫')
  expect(result.text).not.toContain('帮你把名字')
  expect(f.studio.account).not.toHaveBeenCalled()
})

it.each(['ambiguous', 'empty', 'contradictory count'])('keeps the three independent outcomes after a %s reply', async mode => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova', user_address: '阿夏' })
  f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 2 } }, dependencies: [] })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: 'Nova' }), nativeCall('user_address_preference_update', { name: '阿夏' }),
    nativeCall('account_books_count')]])
  f.post.mockResolvedValueOnce(chat({ content: mode === 'empty' ? '' : mode === 'contradictory count' ? '全库共有 22 本作品。' :
    '已经改好，阿夏。以后我就是 Nova，私下也这么叫你。你全库目前有 2 本作品。' }))
  const request = command({ kind: 'chat', text: '以后你叫Nova，叫我阿夏，顺便看看我有多少本作品。' })
  const result = await f.service.execute('a', request)
  const status = mode === 'ambiguous' ? result.statusText : result.status && result.text
  expect(status).toContain('助理名称 · Nova')
  expect(status).toContain('私人称呼 · 阿夏')
  expect(JSON.stringify(result)).not.toMatch(/我的名字现在是|我会私下称呼你/u)
  expect(result.text).toContain('2 本')
  expect(JSON.stringify(result)).not.toMatch(/这么叫你|已生效|伙伴名字和形象|22 本/)
  if (mode === 'ambiguous') expect(result.text).toContain('你全库目前有 2 本作品。')
  const charges = f.store.read().charges.length
  expect(await f.boot().execute('a', request)).toEqual(result)
  await f.boot().retry('a', { request: request.id, epoch: 0 })
  expect(f.store.read().charges).toHaveLength(charges)
  expect(reservations(f.store.read().account)).toHaveLength(0)
  expect(f.store.read().account.notes).toMatchObject([{ value: '阿夏' }])
  expect(f.studio.library).toHaveBeenCalledOnce()
  expect(f.studio.account).not.toHaveBeenCalled()
})
