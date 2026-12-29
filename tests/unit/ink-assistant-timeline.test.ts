// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { InkTurn, InkView } from '../../shared/contracts/ink-assistant'
import { createInkOutbox, projectOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { precedingAnswer, useMessageSequence } from '@/features/ink-assistant/thread/use-message-sequence'
import { join } from '@/features/ink-assistant/thread/use-ink-history'
import { admission, clock, groupLabel, lastUser, receiptFor, startsGroup, timeOf } from '@/features/ink-assistant/thread/timeline'
import { prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'

const at = '2026-12-28T14:00:00.000Z'
const turn = (id: string): InkTurn => ({ id, at, message: id, reply: { text: '' } })
const sent = (id: string) => ({ command: { epoch: 1, id, action: { kind: 'chat' as const, text: id } } })
const panel = (phone: boolean) => {
  const sheet = document.createElement('section')
  if (phone) sheet.dataset.inkPhone = 'true'
  const paper = document.createElement('div')
  sheet.append(paper)
  const actions = { replyTarget: vi.fn(), paint: vi.fn(), record: vi.fn(), forget: vi.fn() } as unknown as ReturnType<typeof messageActions>
  const list = transcript(paper, actions, { act: vi.fn(), navigate: vi.fn(), photo: vi.fn(), end: vi.fn() })
  return { list, paper }
}

describe('assistant timeline', () => {
  it('uses local calendar boundaries including leap days and times spanning a year', () => {
    const now = new Date(2028, 2, 1, 12)
    expect(groupLabel(new Date(2028, 2, 1, 8, 27), true, now)).toBe('今天 8:27 上午')
    expect(groupLabel(new Date(2028, 1, 29, 12), true, now)).toBe('昨天 12:00 下午')
    expect(groupLabel(new Date(2028, 2, 1, 0, 3), false, now)).toBe('今天 00:03')
    expect(groupLabel(new Date(2028, 0, 1), false, now)).toBe('1月1日 00:00')
    expect(groupLabel(new Date(2027, 11, 31), false, now)).toBe('2027年12月31日 00:00')
    expect(groupLabel(new Date(NaN), false, now)).toBe('')
    expect(startsGroup(new Date(2028, 1, 29, 23, 59), new Date(2028, 2, 1))).toBe(true)
    expect(startsGroup(now, new Date(+now + 300000))).toBe(false)
    expect(startsGroup(now, new Date(+now + 300001))).toBe(true)
  })

  it('requires a receipt on the latest authorized utterance and a visible corresponding response to retire it', () => {
    const item = turn('target')
    expect(receiptFor([item], item.id, true)).toBeUndefined()
    item.modelReadAt = 'invalid'
    expect(receiptFor([item], item.id, true)).toBeUndefined()
    item.modelReadAt = at
    item.answeredBy = 'separate'
    const reply = { id: 'separate', at, reply: { text: 'hello' } }
    expect(receiptFor([item], item.id, false)?.at).toBe(at)
    expect(receiptFor([item, reply], item.id, false)).toBeUndefined()
    expect(receiptFor([item, reply], item.id, true)?.at).toBe(at)
    expect(receiptFor([item], null, true)).toBeUndefined()
    expect(receiptFor([item, turn('new')], item.id, true)).toBeUndefined()
    expect(receiptFor([{ ...item, acknowledgement: '收到' }], item.id, false)).toBeUndefined()
    expect(receiptFor([{ ...item, reply: { text: '', delivery: 'not-sent' } }], item.id, true)).toBeUndefined()
  })

  it.each([false, true])('renders one marker outside message text and correct timestamps across pages (phone=%s)', phone => {
    const { list, paper } = panel(phone)
    const rows = Array.from({length: 147}, (_,i) => ({ ...turn(String(i)), modelReadAt: at }))
    const last = rows.at(-1)!
    list.render(rows)
    expect(paper.querySelectorAll('.ink-receipt')).toHaveLength(1)
    expect(paper.querySelector('.ink-receipt')?.textContent).toBe(phone ? '已读' : '已读 ' + clock(new Date(at)))
    expect(paper.querySelectorAll('time.time')).toHaveLength(1)
    const bubble = list.find(last.id)
    list.render([...rows, {id:'answer',resultOf:last.id,at,reply:{text:'答复'}}])
    expect(list.find(last.id)).toBe(bubble)
    expect(bubble?.textContent).toBe(last.id)
    expect(paper.querySelectorAll('.ink-receipt')).toHaveLength(phone ? 1 : 0)
    list.render(rows, undefined, { version: 2, nickname: '', latestUserTurnId: null })
    expect(paper.querySelector('.ink-receipt')).toBeNull()
    list.dispose()
  })

  it('keeps successful POSTs out of the transcript until an ordered page, including reversed responses and failed GET', () => {
    const box = createInkOutbox('owner', 1)
    const input = Array.from({length:10},(_,i)=>sent(String(i)))
    for (const item of input) box.start(item,false)
    for (const item of input.slice().reverse()) box.finish(item,{text:'late'})
    const local = projectOutbox([],new Map(),box.read())
    expect(local.rows.map(row=>row.message)).toEqual(input.map(item=>item.command.id))
    expect(local.rows.every(row=>!row.reply.text)).toBe(true)
    expect(local.retries).toHaveLength(0)
    const history: InkTurn[] = input.map(item=>turn(item.command.id))
    history.push({id:'late',resultOf:'0',at,reply:{text:'late'}})
    const saved = new Map(history.map(row=>[row.id,row]))
    box.reconcile(saved)
    expect(projectOutbox(history,saved,box.read()).rows).toEqual(history)
    expect(lastUser(history)).toBe('9')
  })

  it('moves a retried id out of an archived prefix without sorting on clocks or mutating its audit time', () => {
    const resentAt = '2026-12-28T15:00:00.000Z'
    const newer = { ...turn('retry'), resentAt, replyAt:'2026-12-28T15:06:00.000Z' }
    const joined = join({before:'b',turns:[turn('b'),newer]}, {turns:[turn('a'),turn('retry'),turn('b')]})
    expect(joined.turns.map(row=>row.id)).toEqual(['a','b','retry'])
    expect(timeOf(newer,'user')).toBe(resentAt)
    expect(timeOf(newer,'ink')).toBe(newer.replyAt)
    expect(newer.at).toBe(at)
  })
})

it('reveals queued answers before later users without fast forwarding future replies', () => {
  const first = { ...turn('a'), answeredBy:'answer1' }
  const second = { ...turn('b'), replyAt:at, reply:{ text:'answer2' } }
  const third = turn('c')
  const tail = {id:'answer1',at,reply:{text:'answer1'}}
  const waiting = [{key:'b:ink',sequence:3},{key:'answer1:ink',sequence:4},{key:'c:ink',sequence:5}]
  expect(precedingAnswer([first,second],waiting,2)).toBe(2)
  expect(precedingAnswer([first,second,third,tail],waiting,2)).toBe(3)
  expect(precedingAnswer([first,second,third,tail,turn('d')],waiting,2)).toBe(5)
})

it('reanchors pagination when the original oldest cached id is retried', () => {
  const retry = { ...turn('a'), resentAt:'2026-12-29T12:00:00.000Z' }
  const page = join({turns:[turn('c'),retry],before:'c'}, {turns:[turn('a'),turn('b'),turn('c')],before:'a'})
  expect(page.before).toBe('b')
  expect(page.turns.map(t=>t.id)).toEqual(['b','c','a'])
})

it('reorders an existing history block on resend and keeps only the latest mobile receipt', () => {
  const {list,paper} = panel(true)
  const old = Array.from({length:16},(_,i)=>({...turn(String(i)),modelReadAt:at}))
  list.render(old)
  const retry = {...old[0],resentAt:'2026-12-29T10:00:00.000Z',modelReadAt:'2026-12-29T10:00:02.000Z'}
  list.render([...old.slice(1),retry])
  expect(Array.from(paper.querySelectorAll<HTMLElement>('.bubble.user'),node=>node.dataset.turn)).toEqual([...old.slice(1),retry].map(t=>t.id))
  expect(paper.querySelectorAll('.ink-receipt')).toHaveLength(1)
  expect(paper.querySelector<HTMLElement>('.ink-receipt')?.dataset.read).toBe('0:user')
  list.dispose()
})

it('never restores a desktop receipt over an already visible fast reply, including on remount', () => {
  vi.useFakeTimers()
  try {
    const box = createInkOutbox('author', 1)
    box.start(sent('a'), false)
    const turns = [{ ...turn('a'), modelReadAt: at, replyAt: at, reply: { text: 'done' } }]
    const view: InkView = { epoch: 1, version: 1, profile: { name: '小墨', look: 'ink' }, turns, silence: null,
      inbox: { epoch: 1, received: 1, seen: 0 }, unread: [{ key: 'a:ink', sequence: 1 }] }
    const mount = () => renderHook(() =>
      useMessageSequence(box, useSyncExternalStore(box.subscribe, box.read), turns, view))
    const first = mount()
    expect(receiptFor(first.result.current.turns, 'a', false)?.at).toBe(at)
    act(() => vi.advanceTimersByTime(200))
    expect(receiptFor(first.result.current.turns, 'a', false)).toBeUndefined()
    first.unmount()
    const next = mount()
    expect(receiptFor(next.result.current.turns, 'a', false)).toBeUndefined()
    expect(next.result.current.turns[0].reply.text).toBe('done')
    next.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it.each([true, false])('uses only a live server row to show delivery, then the model receipt (phone=%s)', phone => {
  const { list, paper } = panel(phone)
  const row: InkTurn = { ...turn('upload'), message: '', attachmentNames: ['note.txt'], pending: true,
    reply: { text: '', delivery: 'unanswered', component: { kind: 'recheck' } } }
  const profile = { version: 1, nickname: '', ...admission({ turns: [row], latestUserTurnId: row.id }) }
  const status = () => paper.querySelector('.ink-receipt')?.textContent
  list.render([row], new Set([row.id]), profile)
  expect(status()).toBeUndefined()
  const first = list.find(row.id)
  list.render([{ ...row, contextLabels: [] }], undefined, profile)
  expect(list.find(row.id)).toBe(first)
  expect(status()).toBe(phone ? '已送达' : '已送达 ' + clock(new Date(at)))
  const read = { ...row, modelReadAt: '2026-12-28T14:01:23.000Z' }
  list.render([read], undefined, profile)
  expect(status()).toBe(phone ? '已读' : '已读 ' + clock(new Date(read.modelReadAt)))
  list.render([read, turn('other')], new Set(['other']), profile)
  expect(status()).toBeUndefined()
  list.render([read], undefined, { ...profile, latestUserTurnId: null })
  expect(status()).toBeUndefined()
  list.dispose()
})

it('excludes unknown, withdrawn, stale and denied records and uses fresh retry admission only', () => {
  const original = turn('retry')
  const failed: InkTurn = { ...original, reply: { text: '', delivery: 'not-sent' } }
  const uncertain: InkTurn = { ...original, reply: { text: '', delivery: 'unanswered' } }
  for (const row of [failed, uncertain, { ...original, withdrawing: true as const }]) {
    expect(admission({ turns: [row] }).latestUserTurnId).toBeNull()
  }
  expect(admission({ turns: [original], latestUserTurnId: null }).latestUserTurnId).toBeNull()
  const retry = { ...original, resentAt: '2026-12-29T03:01:00.000Z', pending: true }
  const proof = admission({ turns: [retry] })
  expect(receiptFor([retry], retry.id, true, at)).toBeUndefined()
  expect(receiptFor([{ ...retry, modelReadAt: at }], retry.id, true, proof.deliveredAt)?.label).toBe('已送达')
  expect(receiptFor([retry], retry.id, true, proof.deliveredAt)?.at).toBe(retry.resentAt)
  expect(receiptFor([{ ...retry, pending: false, reply: { text: 'done' } }], retry.id, false, proof.deliveredAt)).toBeUndefined()
})

it.each([true, false].flatMap(phone =>
  ['喵', '早安', '段落'.repeat(60), '甲\n乙\n丙', 'Nova 第 42 章。'.repeat(14) + '\n下一行'].map(text => ({ phone, text }))
))('keeps the entire message proportional during entry (phone=$phone, %#)', ({ phone, text }) => {
  const { list, paper } = panel(phone)
  Object.defineProperty(paper, 'clientWidth', { value: phone ? 366 : 756 })
  const enter = prepareArrival(paper, paper, 'id')
  list.render([{ ...turn('id'), message: text }], new Set(['id']))
  const bubble = list.find('id')!
  const motion = vi.fn<HTMLElement['animate']>(() => ({} as Animation))
  bubble.animate = motion
  enter()
  expect(motion).toHaveBeenCalledOnce()
  const [frames, options] = motion.mock.calls[0]
  expect(options).toMatchObject({ duration: 182 })
  expect(bubble.classList.contains('ink-sending')).toBe(false)
  expect(bubble.style.getPropertyValue('--ink-extra')).toBe('')
  const scales = (frames as Keyframe[]).map(frame => {
    expect(frame.transformOrigin).toBe('calc(100% + 12px) calc(100% + 7px)')
    expect(frame.opacity).toBeUndefined()
    return Number(/^scale\(([0-9.]+)\)$/.exec(String(frame.transform))?.[1])
  })
  expect(scales.every((scale, index) => scale > (scales[index - 1] ?? 0) && scale <= 1)).toBe(true)
  expect(scales.at(-1)).toBe(1)
  expect(scales).toEqual([.015, .15, .57, .81, .89, .965, .99, 1])
  const revalidate = prepareArrival(paper, paper, 'id')
  list.render([{ ...turn('id'), message: text }])
  revalidate()
  expect(list.find('id')).toBe(bubble)
  expect(motion).toHaveBeenCalledOnce()
  list.dispose()
})
