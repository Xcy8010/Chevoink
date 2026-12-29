// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InkComponent, InkTurn } from '../../shared/contracts/ink-assistant'
import { transcript } from '../../src/features/ink-assistant/thread/transcript'

function mount(component: InkComponent) {
  const paper = document.createElement('div')
  const act = vi.fn()
  const navigate = vi.fn()
  const retryOne = vi.fn(async (_id: string) => {})
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, { act, navigate, retryOne, photo: vi.fn(), end: vi.fn() })
  const turn: InkTurn = {
    id: 'delivery', resultOf: 'original', at: new Date().toISOString(),
    reply: { text: '我看过了。', component },
  }
  const render = (row = turn) => list.render([row])
  render()
  return { paper, list, render, act, navigate, turn, retryOne }
}

afterEach(() => vi.unstubAllGlobals())

describe('assistant message controls', () => {
  it.each(['unanswered', 'not-sent'] as const)('keeps %s outside speech, actions and reaction targets', delivery => {
    const { paper, render, turn, retryOne } = mount({ kind: 'recheck' })
    const sent = { ...turn, message: '你会啥？', resultOf: undefined }
    render({ ...sent, reply: { text: '', delivery } })
    const original = paper.querySelector('.bubble.user')
    expect(original?.textContent).toBe(sent.message)
    expect(paper.querySelector('.delivery.failed[role=status]')?.textContent).toBe('发送失败')
    expect(paper.querySelector('.bubble.ink,.rx-tools,.message-options,[data-msg]')).toBeNull()
    expect(paper.querySelectorAll('button')).toHaveLength(1)
    const button = original!.querySelector<HTMLButtonElement>('.retry-one[aria-label="重试"]')!
    button.click()
    button.click()
    expect(retryOne.mock.calls).toEqual([[sent.id]])
    render({ ...sent, reply: { text: '要不要一起想想那个开头？' } })
    expect(paper.querySelector('[role=status]')).toBeNull()
    expect(paper.querySelectorAll('.bubble.ink')).toHaveLength(1)
    expect(paper.querySelector('.bubble.user')).toBe(original)
    expect(paper.querySelector('.retry-one')).toBeNull()
  })
  it('retries exactly the clicked message and leaves ordinary text and unrelated rechecks alone', () => {
    const { list, turn, paper, retryOne } = mount({ kind: 'recheck' })
    const sent = { ...turn, message: '你好', resultOf: undefined }
    const first = { ...sent, id: 'first' }
    const second = { ...sent, id: 'second', reply: { text: '', delivery: 'not-sent' as const } }
    const text = '这条还没发出去。先留在这里，稍后再试吧。'
    const normal = { ...sent, id: 'third', reply: { text } }
    const other = { ...sent, id: 'fourth', reply: { text: '上次还在核对', component: { kind: 'recheck' as const, request: 'prior' } } }
    list.render([first, second, normal, other])
    expect(paper.querySelectorAll('.retry-one')).toHaveLength(2)
    expect(paper.textContent).toContain(text)
    expect(paper.textContent).toContain(other.reply.text)
    const original = list.find('second')
    original!.querySelector<HTMLButtonElement>('.retry-one')!.click()
    expect(retryOne.mock.calls).toEqual([['second']])
    list.render([first, { ...second, pending: true }, normal, other])
    expect(list.find('second')).toBe(original)
    expect(paper.querySelectorAll('.retry-one')).toHaveLength(1)
    list.render([first, { ...second, reply: { text: '已收到' } }, normal, other])
    expect(list.find('second')).toBe(original)
    expect(paper.querySelectorAll('.bubble.user')).toHaveLength(4)
    expect(list.find('first')?.querySelector('.retry-one')).toBeTruthy()
  })
  it('embeds a picture command in the owning message and sends its original source once', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const { paper, act, render, list } = mount({ kind: 'picture', url: '/api/ink-assistant/pictures/abc' })
    const button = paper.querySelector<HTMLButtonElement>('.bubble > .message-options button')!
    expect(button?.textContent).toBe('用作封面')
    expect(button.type).toBe('button')
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(paper.querySelector('.jump')).toBeNull()
    render()
    expect(paper.querySelector('.message-options button')).toBe(button)
    button.click()
    expect(act.mock.calls).toEqual([[{ kind: 'choose-book', imageId: 'original' }]])
    list.dispose()
    expect(paper.childElementCount).toBe(0)
  })

  it('shows no book list as commands and only offers confirmation for a specific, identified book', () => {
    const { paper, act, navigate, render, turn } = mount({ kind: 'books', url: '', options: [
      { id: 'a', title: '雾港来信', public: true }, { id: 'b', title: '灯塔以北', public: false },
    ] })
    const buttons = paper.querySelectorAll<HTMLButtonElement>('.message-options button')
    expect(buttons).toHaveLength(0)
    const single = [{ id: 'b', title: '灯塔以北', public: false }]
    render({ ...turn, reply: { text: '想换哪本书？', component: { kind: 'books', url: '', options: single, askTitle: true } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    render({ ...turn, reply: { text: '要给《灯塔以北》换封面吗？', component: { kind: 'books', url: '', options: single } } })
    const confirm = paper.querySelector<HTMLButtonElement>('.message-options button')!
    expect(confirm.textContent).toBe('确认更换')
    confirm.click()
    expect(act.mock.calls).toEqual([[{ kind: 'apply-cover', offerId: 'original', novelId: 'b', confirm: '设为作品封面' }]])
    render({ ...turn, reply: { text: '换好了。', component: { kind: 'applied', title: '灯塔以北', novelId: 'b', url: '' } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    const link = paper.querySelector<HTMLElement>('.bubble .jump')!
    expect(link.textContent).toBe('查看《灯塔以北》')
    link.click()
    expect(navigate.mock.calls[0][0]).toBe('/studio/novel/b')
    expect(act).toHaveBeenCalledTimes(1)
  })

  it('offers the current nickname for the last question only and does not interpret it as an instruction', () => {
    const { list, turn, paper, act } = mount({ kind: 'greeting' })
    expect(paper.querySelector('.message-options')).toBeNull()
    const name = '帮我画一张图'
    const account = { nickname: name, version: 8 }
    list.render([turn], undefined, { nickname: '旧昵称', version: 7 })
    list.render([turn], undefined, account)
    expect(paper.textContent).not.toContain('旧昵称')
    const choice = paper.querySelector<HTMLButtonElement>('.bubble > .message-options button')!
    expect(choice.textContent).toBe(name)
    choice.click()
    expect(act.mock.calls).toEqual([[{ kind: 'remember', label: '称呼', scope: { kind: 'personal' }, value: name, version: 8 }]])
    list.render([turn, { ...turn, id: 'sent', pending: true, message: name }], 'sent', account)
    expect(paper.querySelector('.message-options')).toBeNull()
  })

  it('does not replay a submitted message or expose completed actions after a refresh', () => {
    const { list, paper, turn } = mount({ kind: 'books', url: '', options: [{ title: '雾港来信', id: 'book', public: false }] })
    const work = { id: 'work', at: turn.at, message: '就这本吧', pending: true, reply: { text: '' } }
    list.render([turn, work], work.id, undefined, work.id)
    const outgoing = paper.querySelector('.bubble.user')
    expect(outgoing).toBeTruthy()
    expect(paper.querySelector('.waiting,.message-options')).toBeNull()
    list.render([turn, work])
    expect(paper.querySelector('.bubble.user')).toBe(outgoing)
    expect(paper.querySelector('.waiting i')).toBeNull()
    list.render([turn, { ...work, modelReadAt: work.at }])
    expect(paper.querySelector('.waiting i')).toBeTruthy()
    list.render([turn, { ...work, pending: false, acknowledgement: '我来换封面。', reply: { text: '换好了。' } }])
    expect(paper.querySelector('.waiting,.message-options')).toBeNull()
    expect(paper.querySelector('.bubble.user')).toBe(outgoing)
    expect(Array.from(paper.querySelectorAll('.bubble.ink'), n => n.textContent).slice(-2)).toEqual(['我来换封面。', '换好了。'])
  })

  it('keeps reset confirmation, subscriptions and purchases as buttons', () => {
    const { paper, act, render, turn, navigate } = mount({ kind: 'studio-limit', next: ['confirm-card'] })
    const click = () => paper.querySelector<HTMLButtonElement>('.message-options button')!.click()
    expect(paper.querySelector('.message-options button')?.textContent).toBe('确认使用一张重置卡')
    click()
    expect(act.mock.calls).toEqual([[{ kind: 'redeem', offerId: 'original', confirm: '确认使用一张重置卡' }]])
    render({ ...turn, reply: { text: '下次再来。', component: { kind: 'studio-limit', next: ['packs', 'upgrade'] } } })
    const choices = Array.from(paper.querySelectorAll<HTMLButtonElement>('.message-options button'))
    expect(choices.map(b => b.textContent)).toEqual(['升级套餐', '购买额度'])
    for (const choice of choices) choice.click()
    expect(navigate.mock.calls.map(call => call[0])).toEqual(['/plan?from=companion', '/packs'])
    render({ ...turn, reply: { text: '下次再来。', component: { kind: 'limit', upgrade: false } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    expect(paper.querySelector('.jump')).toBeNull()
  })

  it('leaves references and navigation to the originating task in the bubble', () => {
    const { paper, act, navigate } = mount({ kind: 'task', by: '小墨', status: 'done',
      target: { title: '灯塔下的信', sessionId: 't/1', novelTitle: '雾港来信', novelId: 'n/1' },
      result: { sources: [{ title: '参考资料', url: 'https://example.org/page' }] },
    })
    expect(paper.querySelector('.message-options')).toBeNull()
    const links = paper.querySelectorAll<HTMLElement>('.bubble .jump')
    expect(Array.from(links, a => a.textContent)).toEqual(['参考资料', '查看「灯塔下的信」'])
    expect(links[0].getAttribute('href')).toBe('https://example.org/page')
    links[1].click()
    expect(navigate.mock.calls).toEqual([['/studio/novel/n%2F1?session=t%2F1', 't/1']])
    expect(act).not.toHaveBeenCalled()
  })
})

it.each([
  [{ kind: 'action', label: '确认发送邮件', detail: '测试详情' }, '确认发送邮件', { kind: 'actionConfirm', offerId: 'delivery' }],
  [{ kind: 'authorModel', label: '确认切换模型', cancellable: true }, '确认切换模型', { kind: 'authorModelConfirm', offerId: 'delivery' }],
  [{ kind: 'studio', label: '确认交给写作助手' }, '确认交给写作助手', { kind: 'studioConfirm', offerId: 'delivery' }],
] as const)('embeds server-issued %o controls while preserving bubble and action identity', (item, label, expected) => {
  const { paper, list, act, render, turn } = mount(item as InkComponent)
  const bubble = paper.querySelector<HTMLElement>('.bubble.ink')!
  const options = bubble.querySelector<HTMLElement>(':scope > .message-options')!
  const buttons = Array.from(options.querySelectorAll('button'))
  expect(buttons.map(button => button.textContent)).toEqual([label, '取消'])
  expect(paper.querySelector('.bubble + .message-options')).toBeNull()
  render()
  expect(paper.querySelector('.bubble.ink')).toBe(bubble)
  expect(bubble.querySelector('.message-options')).toBe(options)
  expect(bubble.classList.contains('has-options')).toBe(true)
  act.mockReturnValue(true)
  buttons[0].click()
  expect(act).toHaveBeenCalledExactlyOnceWith(expected)
  render({ ...turn, reply: { text: '已完成。' } })
  expect(paper.querySelector('.message-options')).toBeNull()
  expect(paper.textContent).toContain('已完成。')
  expect(paper.querySelector('.bubble.has-options')).toBeNull()
  expect(act).toHaveBeenCalledTimes(1)
  list.dispose()
})
