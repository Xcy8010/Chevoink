import { expect, it } from 'vitest'
import { presentTools } from '../../api/lib/ink-assistant/tool-loop.js'
import { command, fixture, iso, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall } from './ink-assistant-native.fixture.js'

const source = '请写一封半小时后才能拆开的惊喜短信。'
const body = '夜航的白鲸偷偷把星图藏进你那本蓝色笔记。'
const name = 'assistant_letter_prepare'
const letter = () => nativeCall(name, { source, body, instant: iso(1800000), zone: 'UTC' })
const echo = () => nativeCall('assistant_message_send', { text: body })
const choice = () => nativeCall('assistant_message_send', { text: '你猜是什么？', quickReplies: [body] })

it.each(['before', 'after', 'alone'])('ends a sealed offer without same-batch or subsequent disclosure (%s)', async order => {
  const f = fixture()
  await f.adopt()
  const calls = order === 'before' ? [echo(), choice(), letter()] : order === 'after' ? [letter(), choice(), echo()] : [letter()]
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [discover(name)] })
    .mockResolvedValueOnce({ ...receipt(body), calls })
    .mockResolvedValueOnce({ ...receipt(''), calls: [echo(), choice()] })
    .mockResolvedValueOnce(receipt(body))
  const chat = command({ kind: 'chat', text: source })
  await f.service.execute('a', chat)
  const view = await f.boot().view('a')
  expect(JSON.stringify(view).includes(body)).toBe(false)
  expect(view.turns.filter(turn => turn.modelMessageOf === chat.id)).toHaveLength(0)
  const row = f.store.read().entries.get(chat.id)!
  expect(row.preparedLetter).toBe(body)
  expect(row.turn.reply).toMatchObject({ text: '', component: { kind: 'action', label: '确认定时收信' } })
  expect(row.tools?.steps.find(step => step.name === name)?.state).toBe('pending')
  expect(row.tools?.steps.filter(step => step.name === 'assistant_message_send').map(step => step.state))
    .toEqual(order === 'alone' ? [] : ['failed', 'failed'])
  expect(presentTools(row, { text: body, quickReplies: [body] })).toEqual(row.turn.reply)
  expect(f.post).toHaveBeenCalledTimes(2)
  expect(f.store.read().charges).toHaveLength(2)
  expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages)).includes(body)).toBe(false)
  expect(JSON.stringify(row.tools).includes(body)).toBe(false)
  expect(f.store.read().account.agreements).toEqual([])
  await f.boot().execute('a', chat)
  expect(f.post).toHaveBeenCalledTimes(2)
  await f.act({ kind: 'actionConfirm', offerId: chat.id })
  expect(f.store.read().account.agreements).toHaveLength(1)
  expect(JSON.stringify(await f.view()).includes(body)).toBe(false)
  f.post.mockReset().mockResolvedValueOnce(receipt('可以，就从雨声开始吧。'))
  await f.say('我们聊聊雨声。')
  expect(f.post).toHaveBeenCalledOnce()
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages).includes(body)).toBe(false)
})

it.each(['malformed', 'restricted', 'multiple'])('does not recycle rejected arguments or sibling proposals into review or chat (%s)', async reason => {
  const f = fixture()
  await f.adopt()
  const text = reason === 'restricted' ? source + '不要查我的历史记录和作品。' : source
  const broken = nativeCall(name, { source: text, body, instant: iso(1800000), zone: 'UTC' })
  if (reason === 'malformed') broken.function.arguments = broken.function.arguments.slice(0, -1)
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [discover(name)] })
    .mockResolvedValueOnce({ ...receipt(body), calls: [choice(), broken, ...(reason === 'multiple' ? [letter()] : []),
      nativeCall('assistant_profile_update', { name: '小墨' })] })
    .mockResolvedValueOnce(receipt(body))
  await f.say(text)
  expect(JSON.stringify(await f.view()).includes(body)).toBe(false)
  expect(f.post).toHaveBeenCalledTimes(2)
  expect(f.review).not.toHaveBeenCalled()
  expect(f.store.read().account.letterDrafts).toBeUndefined()
  expect([...f.store.read().entries.values()].some(row => row.preparedLetter || row.actionOffer)).toBe(false)
})
