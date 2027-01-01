// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { InkTurn, InkView } from '../../shared/contracts/ink-assistant'
import { createInkOutbox, projectOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { useMessageSequence } from '@/features/ink-assistant/thread/use-message-sequence'
import { join } from '@/features/ink-assistant/thread/use-ink-history'
import { admission, clock, groupLabel, lastUser, receiptFor, startsGroup, timeOf } from '@/features/ink-assistant/thread/timeline'
import { prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'

const at = '2026-12-28T14:00:00.000Z'
const turn = (id: string): InkTurn => ({ id, at, message: id, reply: { text: '' } })
const sent = (id: string) => ({ command: { epoch: 1, id, action: { kind: 'chat' as const, text: id } } })
const panel = (phone: boolean, activity = false, repaint?: () => void) => {
  const sheet = document.createElement('section')
  if (phone) sheet.dataset.inkPhone = 'true'
  const paper = document.createElement('div')
  sheet.append(paper)
  const actions = { replyTarget: vi.fn(), paint: vi.fn(), record: vi.fn(), forget: vi.fn() } as unknown as ReturnType<typeof messageActions>
  const list = transcript(paper, actions, { activity, repaint, act: vi.fn(), navigate: vi.fn(), photo: vi.fn(), end: vi.fn() })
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

  it('leaves the last visible mobile receipt in place when a button starts another turn', () => {
    const { list, paper } = panel(true)
    const typed = { ...turn('typed'), modelReadAt: at }
    const clicked: InkTurn = { ...turn('clicked'), buttonReply: true, modelHandedAt: at }
    list.render([typed, clicked])
    expect(paper.querySelectorAll('.ink-receipt')).toHaveLength(1)
    expect(paper.querySelector('.ink-receipt')?.getAttribute('data-read')).toBe('typed:user')
    list.render([turn('typed'), clicked])
    expect(paper.querySelector('.ink-receipt')).toBeNull()
    list.dispose()
  })
  it('retains only the latest genuine model receipt, including after a corresponding reply', () => {
    const item = turn('target')
    expect(receiptFor([item], item.id, true)).toBeUndefined()
    item.modelReadAt = 'invalid'
    expect(receiptFor([item], item.id, true)).toBeUndefined()
    item.modelReadAt = at
    item.answeredBy = 'separate'
    const reply = { id: 'separate', at, reply: { text: 'hello' } }
    expect(receiptFor([item], item.id, false)?.at).toBe(at)
    expect(receiptFor([item, reply], item.id, false)?.label).toBe('已读')
    expect(receiptFor([item, reply], item.id, true)?.at).toBe(at)
    expect(receiptFor([item], null, true)).toBeUndefined()
    expect(receiptFor([item, turn('new')], item.id, true)).toBeUndefined()
    expect(receiptFor([{ ...item, acknowledgement: '收到' }], item.id, false)?.label).toBe('已读')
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
    expect(paper.querySelectorAll('.ink-receipt')).toHaveLength(1)
    expect(paper.querySelector<HTMLElement>('.ink-receipt')?.dataset.read).toBe(last.id + ':user')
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

it('renders both committed welcome messages immediately without staging an artificial greeting', () => {
  vi.useFakeTimers()
  try {
    const box = createInkOutbox('writer', 1)
    const greeting: InkTurn = { id: 'intro', at, acknowledgement: '你好。', reply: { text: '怎么称呼你？', component: { kind: 'greeting' } } }
    const page: InkView = { epoch: 1, version: 1, profile: null, silence: null, turns: [greeting],
      inbox: { epoch: 1, received: 2, seen: 0 }, unread: [{ key: 'intro:ack', sequence: 1 }, { key: 'intro:ink', sequence: 2 }] }
    const hook = renderHook(() => useMessageSequence(box, useSyncExternalStore(box.subscribe, box.read), page.turns, page))
    expect(hook.result.current.turns).toEqual([greeting])
    expect(hook.result.current.displayed).toEqual(page.inbox)
    expect(hook.result.current.opening).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    hook.unmount()
  } finally { vi.useRealTimers() }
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

it('retains the latest actual desktop receipt beside an already visible fast reply, including on remount', () => {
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
    expect(first.result.current.turns[0].reply.text).toBe('done')
    expect(receiptFor(first.result.current.turns, 'a', false)?.label).toBe('已读')
    expect(vi.getTimerCount()).toBe(0)
    first.unmount()
    const next = mount()
    expect(receiptFor(next.result.current.turns, 'a', false)?.label).toBe('已读')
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
  expect(receiptFor([{ ...retry, pending: false, reply: { text: 'done' } }], retry.id, false, proof.deliveredAt)?.label).toBe('已送达')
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

it.each([true, false])('starts normal chat dots only with its visible read receipt and stops on answer/failure (phone=%s)', phone => {
  const { list, paper } = panel(phone)
  const sending: InkTurn = { ...turn('chat'), pending: true,
    activity: { kind: 'thinking', state: 'running', title: '正在思考', summary: '正在思考', steps: [] } }
  const read = { ...sending, modelReadAt: at }
  const reply = { ...read, pending: false, reply: { text: 'done' } }
  const awaiting = () => !!paper.querySelector('.waiting')
  const status = () => paper.querySelector('.ink-receipt')?.textContent
  const render = (rows: InkTurn[], ephemeral?: string) =>
    list.render(rows, ephemeral, { nickname: '', version: 1, ...admission({ turns: rows }) })
  render([sending], sending.id)
  expect(awaiting()).toBe(false)
  expect(status()).toBeUndefined()
  render([sending])
  expect(awaiting()).toBe(false)
  expect(status()).toContain('已送达')
  render([read])
  expect(awaiting()).toBe(true)
  expect(status()).toContain('已读')
  render([reply])
  expect(awaiting()).toBe(false)
  render([read, { ...turn('next'), pending: true }], 'next')
  expect(awaiting()).toBe(true)
  render([{ ...read, resentAt: '2026-12-29T00:00:00.000Z' }])
  expect(awaiting()).toBe(false)
  expect(status()).toContain('已送达')
  render([{ ...read, reply: { text: '', delivery: 'not-sent' }, pending: false }])
  expect(awaiting()).toBe(false)
  expect(status()).toBeUndefined()
  list.dispose()
})

it.each([true, false])('shows real pending read dots and renders the fast delivered reply without delay (phone=%s)', phone => {
  vi.useFakeTimers()
  try {
    const box = createInkOutbox('writer', 1)
    box.start(sent('chat'), false)
    const { list, paper } = panel(phone)
    const base: InkView = { epoch: 1, version: 1, profile: { name: '小墨', look: 'ink' },
      turns: [{ ...turn('chat'), pending: true }], silence: null,
      inbox: { epoch: 1, received: 0, seen: 0 } }
    const hook = renderHook((page: InkView) =>
      useMessageSequence(box, useSyncExternalStore(box.subscribe, box.read), page.turns, page),
      { initialProps: base })
    const render = (page: InkView) => {
      const sequence = hook.result.current
      list.render(sequence.turns, undefined, { nickname: '', version: page.version, ...admission(page) },
        sequence.composing, false, sequence.typing)
    }
    render(base)
    expect(paper.querySelector('.waiting')).toBeNull()
    const admitted: InkView = { ...base, version: 2, turns: [{ ...turn('chat'), modelReadAt: at, pending: true }] }
    hook.rerender(admitted)
    render(admitted)
    expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
    expect(paper.querySelector('.waiting')).toBeTruthy()
    const response: InkView = { ...admitted, version: 3, inbox: { ...base.inbox, received: 1 }, unread: [{ key: 'chat:ink', sequence: 1 }],
      turns: [{ ...turn('chat'), modelReadAt: at, replyAt: at, reply: { text: 'done' } }] }
    hook.rerender(response)
    render(response)
    expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
    expect(paper.querySelector('.waiting')).toBeNull()
    expect(paper.textContent).toContain('done')
    expect(vi.getTimerCount()).toBe(0)
    const next: InkView = { ...response, version: 3, turns: [...response.turns, { ...turn('next'), pending: true }] }
    hook.rerender(next)
    render(next)
    expect(paper.querySelector('.waiting')).toBeNull()
    list.dispose()
    hook.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it.each([true, false])('keeps one indicator through committed progress while matching only the latest receipt (phone=%s)', phone => {
  const { list, paper } = panel(phone)
  const read = { ...turn('parent'), pending: true, modelReadAt: at }
  const first = { id: 'first', at, modelMessageOf: read.id, reply: { text: '先回答一段。' } }
  const next = { ...turn('next'), pending: true }
  const render = (rows: InkTurn[]) => list.render(rows, undefined, { nickname: '', version: 1, ...admission({ turns: rows }) })
  render([read])
  const bubble = list.find(read.id)
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  render([read, first])
  expect(list.find(read.id)).toBe(bubble)
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
  expect(paper.textContent).toContain(first.reply.text)
  render([read, next, first])
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已送达')
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  render([{ ...read, pending: false }, next, first])
  expect(paper.querySelector('.waiting')).toBeNull()
  render([read, { ...next, modelReadAt: at }, first])
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  expect(paper.querySelector<HTMLElement>('.ink-receipt')?.dataset.read).toBe('next:user')
  const resent = { ...read, resentAt: '2026-12-29T02:00:00.000Z', modelReadAt: '2026-12-29T02:00:01.000Z' }
  render([first, resent])
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  list.dispose()
})

it('keeps the activity receipt without fabricating typing on admission or direct actions', () => {
  const { list, paper } = panel(false, true)
  const sent = { ...turn('request'), pending: true }
  const render = (row: InkTurn) => list.render([row], undefined, { nickname: '', version: 2, ...admission({ turns: [row] }) })
  render(sent)
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已送达')
  expect(paper.querySelector('.waiting')).toBeNull()
  render({ ...sent, modelReadAt: at, acknowledgement: '开始整理目录。' })
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  render({ ...sent, message: undefined })
  expect(paper.querySelector('.ink-receipt,.waiting')).toBeNull()
  list.dispose()
})

it.each([true, false])('does not animate a previous drawing while checking an uncertain receipt (phone=%s)', phone => {
  const { list, paper } = panel(phone)
  const box = createInkOutbox('writer', 1)
  const row: InkTurn = { ...turn('old'), modelReadAt: at, drawing: { root: 'old', rank: 0 },
    activity: { kind: 'cover', state: 'running', title: '', summary: '', steps: [] },
    reply: { text: '', delivery: 'unanswered', component: { kind: 'recheck' } } }
  box.check(row.id)
  const history = projectOutbox([row], new Map([[row.id, row]]), box.read())
  list.render(history.rows, history.ephemeral, { nickname: '', version: 1, ...admission({ turns: [row] }) })
  expect(paper.querySelector('.waiting,.ink-receipt')).toBeNull()
  const live = { ...row, message: undefined, modelReadAt: undefined, pending: true }
  list.render([live])
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  list.render([{ ...live, reply: { text: '', component: { kind: 'recheck', request: 'old-id' } } }])
  expect(paper.querySelector('.waiting')).toBeNull()
  list.render([{ ...live, reply: { text: '', component: { kind: 'recheck' } } }])
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  expect(paper.querySelector('.bubble.user,.ink-receipt')).toBeNull()
  list.render([{ ...live, pending: false, reply: { text: '' } }])
  expect(paper.querySelector('.waiting,.ink-receipt')).toBeNull()
  list.dispose()
})

it('starts each mounted bubble animation immediately without an additional CSS delay', () => {
  const { list, paper } = panel(false)
  Object.defineProperty(paper, 'clientHeight', { value: 600 })
  const arrive = prepareArrival(paper, paper)
  const messages = ['早发一条', '补充另一条', '完成第三条'].map((text, i) => ({
    id: 'delivery-' + i, at, reply: { text },
  }))
  list.render(messages)
  const bubbles = Array.from(paper.querySelectorAll<HTMLElement>('.bubble.ink'))
  expect(bubbles.map(bubble => bubble.textContent)).toEqual(messages.map(message => message.reply.text))
  const animations = bubbles.map(bubble => {
    const motion = vi.fn<HTMLElement['animate']>(() => ({} as Animation))
    bubble.animate = motion
    return motion
  })
  arrive()
  for (const motion of animations) {
    expect(motion).toHaveBeenCalledOnce()
    expect(motion.mock.calls[0][1]).toMatchObject({ delay: 0, duration: 220 })
  }
  const revalidate = prepareArrival(paper, paper)
  list.render(messages)
  revalidate()
  for (const motion of animations) expect(motion).toHaveBeenCalledOnce()
  list.dispose()
})

it.each([true, false])('orders a coalesced admission and handoff, never leaving duplicate dots (phone=%s)', phone => {
  const { list, paper } = panel(phone)
  const row = { ...turn('live'), pending: true, modelHandedAt: at }
  const profile = { nickname: '', version: 1, ...admission({ turns: [row] }) }
  list.render([row], undefined, { ...profile, admitted: row.id })
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已送达')
  expect(paper.querySelector('.waiting')).toBeNull()
  list.render([row], undefined, profile)
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
  const dots = paper.querySelector('.waiting')!
  paper.append(dots.cloneNode(true))
  list.render([row, { ...row, id: 'other' }], undefined, profile)
  expect(paper.querySelectorAll('.waiting i')).toHaveLength(3)
  expect(paper.lastElementChild).toBe(dots)
  list.render([{ ...row, pending: false, reply: { text: '完成' } }], undefined, profile)
  expect(paper.querySelector('.waiting')).toBeNull()
  expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
  list.dispose()
})

it.each([false, true])('pauses after a read and each actual reply without restarting on refresh (phone=%s)', phone => {
  vi.useFakeTimers()
  const sent = { ...turn('question'), pending: true, modelHandedAt: at }
  const rows: InkTurn[] = [sent]
  const profile = { version: 1, nickname: '', ...admission({ turns: rows }) }
  const { list, paper } = panel(phone, false, () => draw())
  function draw() { list.render([...rows], undefined, profile) }
  const receipt = () => paper.querySelector('.ink-receipt')?.textContent
  const count = () => paper.querySelectorAll('.waiting').length
  try {
    draw()
    expect(receipt()).toContain('已读')
    vi.advanceTimersByTime(719)
    draw()
    expect(count()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(count()).toBe(1)
    expect(!!receipt()).toBe(phone)
    rows[0] = { ...sent, acknowledgement: '我去翻翻。', ackAt: at }
    draw()
    vi.advanceTimersByTime(419)
    expect(count()).toBe(1)
    expect(paper.textContent).not.toContain('我去翻翻。')
    vi.advanceTimersByTime(1)
    expect(count()).toBe(0)
    expect(!!receipt()).toBe(phone)
    vi.advanceTimersByTime(919)
    draw()
    expect(count()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(count()).toBe(1)
    rows.push({ id: 'reply', at, modelMessageOf: sent.id, reply: { text: '找到一张。' } })
    draw()
    expect(count()).toBe(1)
    vi.advanceTimersByTime(420)
    expect(count()).toBe(0)
    vi.advanceTimersByTime(400)
    rows[0] = { ...rows[0], pending: false, reply: { text: '就是这张。' } }
    draw()
    vi.advanceTimersByTime(1000)
    expect(count()).toBe(0)
    expect(!!receipt()).toBe(phone)
    expect(paper.textContent).toContain('就是这张。')
  } finally { list.dispose(); vi.useRealTimers() }
})

describe('live transcript delivery', () => {
  const speech = (id: string): InkTurn => ({ id, at, reply: { text: id } })
  function live(phone = false, scope?: object, full = false) {
    const { list, paper } = panel(phone, false, () => paint())
    let head: InkTurn[] = []
    let history: InkTurn[] = []
    function paint(rows = head, options: { baseline?: boolean; paused?: boolean; hidden?: boolean; admitted?: string } = {}) {
      head = rows
      list.render(history.concat(head), undefined, { nickname: '', version: 1, ...admission({ turns: rows }), admitted: options.admitted },
        undefined, false, false, { head, live: !options.baseline, paused: !!options.paused, hidden: options.hidden, scope, full })
    }
    function expectFrame(messages: string[], typing = false) {
      expect(Array.from(paper.querySelectorAll('.bubble.ink:not(.waiting):not(.ink-confirm)'), n => n.textContent)).toEqual(messages)
      expect(paper.querySelectorAll('.waiting i')).toHaveLength(typing ? 3 : 0)
    }
    return { list, paper, paint, expectFrame, prepend(rows: InkTurn[]) { history = rows; paint() } }
  }

  it.each([false, true])('buffers an already completed read, ack and final on the same row (phone=%s)', phone => {
    vi.useFakeTimers()
    const { list, paper, paint, expectFrame } = live(phone)
    const sent = { ...turn('chat'), pending: true }
    try {
      paint([sent], { baseline: true })
      const user = list.find('chat')
      paint([{ ...sent, pending: false, modelHandedAt: at, acknowledgement: '先说一句。', ackAt: at,
        replyAt: at, reply: { text: '再说一句。' } }])
      expectFrame([])
      expect(paper.querySelector('.ink-receipt')?.textContent).toContain('已读')
      vi.advanceTimersByTime(719)
      paint()
      expectFrame([])
      vi.advanceTimersByTime(1)
      expectFrame([], true)
      expect(!!paper.querySelector('.ink-receipt')).toBe(phone)
      vi.advanceTimersByTime(420)
      expectFrame(['先说一句。'])
      const ack = list.line('chat:ack')
      expect(list.line('chat:ink')).toBeUndefined()
      vi.advanceTimersByTime(919)
      paint()
      expectFrame(['先说一句。'])
      vi.advanceTimersByTime(1)
      expectFrame(['先说一句。'], true)
      vi.advanceTimersByTime(419)
      expectFrame(['先说一句。'], true)
      vi.advanceTimersByTime(1)
      expectFrame(['先说一句。', '再说一句。'])
      expect(list.find('chat')).toBe(user)
      expect(list.line('chat:ack')).toBe(ack)
      expect(!!paper.querySelector('.ink-receipt')).toBe(phone)
      expect(vi.getTimerCount()).toBe(0)
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it('spaces a burst, a fast follow-up and a result after pending has cleared, without replaying history', () => {
    vi.useFakeTimers()
    const { list, paint, expectFrame, prepend } = live()
    const parent = { ...turn('parent'), pending: true, modelReadAt: at }
    const one = { ...speech('一'), modelMessageOf: parent.id }
    const two = { ...speech('二'), modelMessageOf: parent.id }
    const result = { ...speech('三'), resultOf: parent.id }
    try {
      paint([parent], { baseline: true })
      vi.advanceTimersByTime(550)
      paint([parent], { baseline: true })
      expectFrame([])
      vi.advanceTimersByTime(170)
      expectFrame([], true)
      vi.advanceTimersByTime(480)
      paint([parent, one, two])
      expectFrame(['一'])
      vi.advanceTimersByTime(200)
      paint([{ ...parent, pending: false, answeredBy: result.id }, one, two, result])
      prepend([speech('历史1'), speech('历史2')])
      const first = ['历史1', '历史2', '一']
      expectFrame(first)
      vi.advanceTimersByTime(720)
      expectFrame(first, true)
      vi.advanceTimersByTime(420)
      expectFrame([...first, '二'])
      vi.advanceTimersByTime(920)
      expectFrame([...first, '二'], true)
      vi.advanceTimersByTime(420)
      expectFrame([...first, '二', '三'])
      expect(vi.getTimerCount()).toBe(0)
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it('holds a coalesced child through admission and cancels a revoked delivery before it can appear', () => {
    vi.useFakeTimers()
    const { list, paint, expectFrame } = live()
    const parent = { ...turn('chat'), pending: true, modelHandedAt: at }
    const child = { ...speech('child'), modelMessageOf: parent.id }
    try {
      paint([])
      paint([parent, child], { admitted: parent.id })
      expectFrame([])
      vi.advanceTimersByTime(360)
      paint([parent, child])
      vi.advanceTimersByTime(720)
      expectFrame([], true)
      paint([{ ...parent, pending: false, reply: { text: '', delivery: 'unanswered' } }])
      expectFrame([])
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(2000)
      expectFrame([])
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it('shows an action with its introduction while keeping separate approvals available', () => {
    vi.useFakeTimers()
    const { list, paper, paint, expectFrame } = live()
    const parent = turn('chat')
    const offer = (id: string, resultOf: string): InkTurn => ({ id, at, resultOf,
      reply: { text: '', component: { kind: 'action', label: '确认', detail: id } } })
    try {
      paint([parent], { baseline: true })
      paint([parent, { ...speech('开头'), modelMessageOf: parent.id }, { ...speech('介绍'), modelMessageOf: parent.id },
        offer('配套授权', parent.id), offer('单独授权', 'other')])
      expectFrame(['开头'])
      expect(paper.textContent).not.toContain('配套授权')
      const approvals = () => Array.from(paper.querySelectorAll('.bubble.ink.ink-confirm'), node => node.textContent)
      expect(approvals()).toEqual(['单独授权确认取消'])
      vi.advanceTimersByTime(920)
      expectFrame(['开头'], true)
      expect(approvals()).toEqual(['单独授权确认取消'])
      expect(list.line('配套授权:ink')).toBeUndefined()
      vi.advanceTimersByTime(420)
      expectFrame(['开头', '介绍'])
      expect(approvals()).toEqual(['配套授权确认取消', '单独授权确认取消'])
      expect(list.line('配套授权:ink')?.querySelector('button')?.textContent).toContain('确认')
      expect(vi.getTimerCount()).toBe(0)
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it.each([300, 1030])('counts visible typing time when backgrounded %ims after the first bubble', elapsed => {
    vi.useFakeTimers()
    const { list, paint, expectFrame } = live()
    const rows = [speech('一'), speech('二')]
    try {
      paint([])
      paint(rows)
      vi.advanceTimersByTime(elapsed)
      paint(rows, { baseline: true, hidden: true })
      vi.advanceTimersByTime(5000)
      expectFrame(['一'])
      paint(rows, { baseline: true })
      expectFrame(['一'], true)
      vi.advanceTimersByTime(419)
      expectFrame(['一'], true)
      vi.advanceTimersByTime(1)
      expectFrame(['一', '二'])
      expect(vi.getTimerCount()).toBe(0)
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it('starts typing at the actual delayed repaint and replaces long-visible dots immediately', () => {
    vi.useFakeTimers()
    const { list, paint, expectFrame } = live()
    const parent = { ...turn('chat'), pending: true, modelHandedAt: at }
    try {
      paint([parent])
      vi.advanceTimersByTime(2000)
      const rows = [parent, speech('一')]
      paint(rows)
      expectFrame(['一'])
      vi.advanceTimersByTime(700)
      paint([...rows, speech('二')])
      vi.setSystemTime(Date.now() + 5000)
      paint()
      expectFrame(['一'], true)
      vi.advanceTimersByTime(419)
      expectFrame(['一'], true)
      vi.advanceTimersByTime(1)
      expectFrame(['一', '二'])
    } finally { list.dispose(); vi.useRealTimers() }
  })

  it('carries only the outstanding interval across a popup to workspace switch', () => {
    vi.useFakeTimers()
    const scope = {}
    const popup = live(false, scope)
    const workspace = live(false, scope, true)
    const rows = [speech('一'), speech('二')]
    try {
      popup.paint([], { baseline: true })
      popup.paint(rows)
      popup.expectFrame(['一'])
      vi.advanceTimersByTime(600)
      popup.list.dispose()
      expect(vi.getTimerCount()).toBe(0)
      workspace.paint(rows, { baseline: true })
      workspace.paint(rows, { baseline: true })
      workspace.expectFrame(['一'])
      vi.advanceTimersByTime(320)
      workspace.expectFrame(['一'], true)
      vi.advanceTimersByTime(420)
      workspace.expectFrame(['一', '二'])
      expect(vi.getTimerCount()).toBe(0)
    } finally { workspace.list.dispose(); vi.useRealTimers() }
  })

  it('paces standalone deliveries across polls and flushes pending keys on interruption or reconnect', () => {
    vi.useFakeTimers()
    const { list, paint, expectFrame } = live()
    const rows = [speech('一'), speech('二')]
    const user = turn('new')
    try {
      paint([], { baseline: true })
      paint(rows.slice(0, 1))
      expectFrame(['一'])
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(250)
      paint(rows)
      expectFrame(['一'])
      vi.advanceTimersByTime(670)
      expectFrame(['一'], true)
      paint([...rows, user])
      expectFrame(['一', '二'])
      expect(vi.getTimerCount()).toBe(0)
      const burst = [...rows, user, speech('三'), speech('四')]
      paint(burst)
      expectFrame(['一', '二', '三'])
      paint(burst, { baseline: true, paused: true })
      expectFrame(['一', '二', '三', '四'])
      paint([...burst, speech('五'), speech('六')], { baseline: true })
      paint()
      expectFrame(['一', '二', '三', '四', '五', '六'])
      expect(vi.getTimerCount()).toBe(0)
    } finally { list.dispose(); vi.useRealTimers() }
  })
})
