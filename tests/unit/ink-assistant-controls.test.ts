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
    expect(paper.querySelector('.delivery.failed')).toBeNull()
    expect(original?.getAttribute('aria-description')).toBe('发送失败')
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
  it('separates picture and caption, keeps the original action on older pictures and suppresses legacy receipts', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const { paper, act, render, list, turn } = mount({ kind: 'picture', url: '/api/ink-assistant/pictures/abc' })
    expect(paper.querySelectorAll('.bubble.ink')).toHaveLength(2)
    expect(list.find(turn.id, 'ink')?.querySelector('.content')).toBeNull()
    expect(list.find(turn.id, 'ink')?.querySelector('.picture')).toBeTruthy()
    const button = paper.querySelector<HTMLButtonElement>('.ink-media > .message-options button')!
    expect(button?.textContent).toBe('用作封面')
    expect(button.type).toBe('button')
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(paper.querySelector('.jump')).toBeNull()
    render()
    expect(paper.querySelector('.message-options button')).toBe(button)
    list.render([turn, { id: 'extra', at: turn.at, reply: { text: '下一条' } }])
    expect(paper.querySelector('.message-options button')).toBe(button)
    button.click()
    expect(act.mock.calls).toEqual([[{ kind: 'choose-book', applyBound: true, imageId: 'original' }]])
    render({ ...turn, reply: { ...turn.reply, text: '图片已生成。' } })
    expect(paper.querySelectorAll('.bubble.ink')).toHaveLength(1)
    expect(paper.textContent).not.toContain('图片已生成。')
    list.dispose()
    expect(paper.childElementCount).toBe(0)
  })

  it('allows one explicit choice for unique book names without guessing ambiguous targets', () => {
    const { paper, act, navigate, render, turn } = mount({ kind: 'books', url: '', options: [
      { id: 'a', title: '雾港来信', public: true }, { id: 'b', title: '灯塔以北', public: false },
    ] })
    const buttons = paper.querySelectorAll<HTMLButtonElement>('.message-options button')
    expect(buttons).toHaveLength(2)
    expect(buttons[1].textContent).toContain('灯塔以北')
    buttons[1].click()
    expect(act).toHaveBeenCalledWith({ kind: 'apply-cover', offerId: 'original', novelId: 'b', confirm: '设为作品封面' })
    act.mockClear()
    render({ ...turn, reply: { text: '同名作品', component: { kind: 'books', url: '', options: [
      { id: 'a', title: '同名', public: false }, { id: 'b', title: '同名', public: false },
    ] } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    const single = [{ id: 'b', title: '灯塔以北', public: false }]
    render({ ...turn, reply: { text: '想换哪本书？', component: { kind: 'books', url: '', options: single, askTitle: true } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    render({ ...turn, reply: { text: '要给《灯塔以北》换封面吗？', component: { kind: 'books', url: '', options: single } } })
    const confirm = paper.querySelector<HTMLButtonElement>('.message-options button')!
    expect(confirm.textContent).toContain('灯塔以北')
    confirm.click()
    expect(act.mock.calls).toEqual([[{ kind: 'apply-cover', offerId: 'original', novelId: 'b', confirm: '设为作品封面' }]])
    render({ ...turn, reply: { text: '换好了。', component: { kind: 'applied', title: '灯塔以北', novelId: 'b', url: '' } } })
    expect(paper.querySelector('.message-options')).toBeNull()
    const bubble = paper.querySelector('.bubble.ink')!
    expect(bubble.textContent).toBe('换好了。查看《灯塔以北》')
    expect(paper.querySelectorAll('.jump')).toHaveLength(1)
    expect(paper.querySelector('[role=status],.ink-notice')).toBeNull()
    const link = bubble.querySelector<HTMLElement>('.jump')!
    expect(link.textContent).toBe('查看《灯塔以北》')
    link.click()
    expect(navigate.mock.calls.map(([path]) => path)).toEqual(['/studio/novel/b'])
    expect(act).toHaveBeenCalledTimes(1)
  })

  it('keeps structured facts and explicit grant actions out of assistant speech', () => {
    const { paper, act, turn, render, list } = mount({ kind: 'action', label: '仅本次', detail: '生成一本书的封面', remember: '始终允许这本书' })
    render({ ...turn, reply: { ...turn.reply, statusText: '预计费用' } })
    expect(paper.querySelector('.bubble.ink')?.textContent).toBe(turn.reply.text)
    const status = paper.querySelector('[role=status]')!
    expect(status.textContent).toContain('预计费用')
    expect(status.querySelector('.rx-tools')).toBeNull()
    const buttons = status.querySelectorAll('button')
    expect(buttons[1]?.textContent).toBe('始终允许这本书')
    buttons[0].click()
    buttons[1].click()
    expect(act.mock.calls).toEqual([[{ kind: 'actionConfirm', offerId: turn.id }],
      [{ kind: 'actionConfirm', offerId: turn.id, remember: true }]])
    render({ ...turn, reply: { text: '', status: true, component: { kind: 'applied', title: '书', novelId: 'b', url: '' } } })
    expect(paper.querySelector('.bubble')).toBeNull()
    expect(paper.querySelector('[role=status],.jump')).toBeNull()
    render({ ...turn, reply: { text: '', status: true, component: { kind: 'books', url: '', options: [{ id: 'b', title: '书', public: false }] } } })
    expect(paper.querySelector('[role=status] button')?.textContent).toContain('《书》')
    expect(paper.querySelector('.bubble.ink.ink-confirm > .message-options')).toBeTruthy()
    expect(paper.querySelector('[data-msg]')).toBeNull()
    list.dispose()
  })

  it('preserves the cover control through submitting, restoring and a confirmed response', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const url = '/api/ink-assistant/pictures/stable'
    const { list, paper, turn, act } = mount({ kind: 'picture', url })
    const row = paper.querySelector('.message-options')!
    const button = row.querySelector('button')!
    const profile = { version: 1, nickname: '' }
    for (const sending of [true, false, true]) {
      list.render([turn], undefined, { ...profile, sending })
      expect(paper.querySelector('.message-options')).toBe(row)
      expect(row.querySelector('button')).toBe(button)
      expect(button.disabled).toBe(sending)
      expect(button.getAttribute('aria-pressed')).toBe('false')
      button.click()
    }
    list.render([{ ...turn, reply: { ...turn.reply, component: { kind: 'picture', url,
      applied: { novelId: 'n', title: '潮汐邮局' } } } }], undefined, profile)
    expect(paper.querySelector('.message-options button')).toBe(button)
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.textContent).toBe('已用作封面')
    button.click()
    expect(act).toHaveBeenCalledOnce()
    list.dispose()
  })

  it('offers revocation but no duplicate application on an already applied picture', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const url = '/api/ink-assistant/pictures/art'
    const { paper, act, list, turn, render } = mount({ kind: 'picture', url })
    const picture = paper.querySelector('.picture')
    render({ ...turn, reply: { text: '', component: { kind: 'picture', url,
      applied: { novelId: 'b', title: '潮汐' }, revokeGrant: 'grant' } } })
    expect(paper.querySelector('.picture')).toBe(picture)
    const controls = paper.querySelectorAll<HTMLButtonElement>('.message-options button')
    expect(controls).toHaveLength(2)
    expect(controls[0].disabled).toBe(true)
    controls[0].click()
    controls[1].click()
    expect(act.mock.calls).toEqual([[{ kind: 'revokePictureGrant', grantId: 'grant' }]])
    render({ ...turn, reply: { text: '', statusText: '《潮汐》封面已更新', component: { kind: 'picture', url,
      applied: { novelId: 'b', title: '潮汐' } } } })
    expect(paper.querySelector('.picture')).toBe(picture)
    expect(paper.querySelector('.message-options button:enabled')).toBeNull()
    expect(paper.querySelector('button[aria-pressed=true]')?.textContent).toBe('已用作封面')
    expect(paper.querySelector('[role=status],.jump')).toBeNull()
    expect(paper.textContent).not.toContain('封面已更新')
    list.dispose()
  })

  it('distinguishes a catalogue sticker from inline emoji and a reaction', () => {
    const { paper, turn, render, list } = mount({ kind: 'greeting' })
    render({ ...turn, reply: { text: '🥳', sticker: true } })
    expect(paper.querySelector('.ink-sticker > .rx-emoji')?.textContent).toBe('🥳')
    expect(paper.querySelector('.rx-badge,.content')).toBeNull()
    render({ ...turn, reply: { text: '🥳' } })
    expect(paper.querySelector('.ink-sticker')).toBeNull()
    expect(paper.querySelector('.content')?.textContent).toBe('🥳')
    list.dispose()
  })

  it('lets an unanswered attachment retry without requiring an invented caption', () => {
    const { paper, render, turn, retryOne, list } = mount({ kind: 'recheck' })
    render({ ...turn, attachmentNames: ['导读.txt'], reply: { text: '', delivery: 'not-sent' } })
    const retry = paper.querySelector<HTMLButtonElement>('.bubble.user button.retry-one')
    expect(retry).not.toBeNull()
    retry!.click()
    expect(retryOne).toHaveBeenCalledWith(turn.id)
    list.dispose()
  })

  it('renders a structured welcome and service notices outside ordinary speech', () => {
    const { list, paper, turn } = mount({ kind: 'greeting' })
    list.render([{ ...turn, reply: { text: '', component: { kind: 'greeting', name: '小鱼' } } }], undefined, { nickname: '小满', version: 3 })
    expect(paper.querySelector('.ink-welcome')?.textContent).toContain('小鱼')
    expect(paper.querySelector('.ink-welcome button')?.textContent).toBe('小满')
    expect(paper.querySelector('.bubble.ink,[data-msg]')).toBeNull()
    list.render([{ ...turn, reply: { text: '创作任务等待回答', status: true, plain: true } }])
    expect(paper.querySelector('.ink-notice')).toBeNull()
    expect(paper.textContent).not.toContain('创作任务等待回答')
    expect(paper.querySelector('.bubble.ink,[data-msg]')).toBeNull()
    list.render([{ ...turn, reply: { text: '这封信是提前写好的。', plain: true } }])
    expect(paper.querySelector('.bubble.ink')?.textContent).toBe('这封信是提前写好的。')
    list.dispose()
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
  const container = item.kind === 'action' ? paper.querySelector<HTMLElement>('.bubble.ink.ink-confirm')! : bubble
  if (item.kind === 'action') {
    expect(container.textContent).toContain(item.detail)
    expect(bubble.textContent).not.toContain(item.detail)
  }
  const options = container.querySelector<HTMLElement>(':scope > .message-options')!
  const buttons = Array.from(options.querySelectorAll('button'))
  expect(buttons.map(button => button.textContent)).toEqual([label, '取消'])
  expect(paper.querySelector('.bubble + .message-options')).toBeNull()
  render()
  expect(paper.querySelector('.bubble.ink')).toBe(bubble)
  expect(container.isConnected || paper.contains(container)).toBe(true)
  expect(container.querySelector('.message-options')).toBe(options)
  expect(container.classList.contains('has-options')).toBe(true)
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

it('suppresses historical tool lines and cover failures, retaining speech and real consent terms', () => {
  const { list, paper, turn } = mount({ kind: 'action', label: '确认', detail: '确认使用额度' })
  const statusText = '进度与归档查询 7 · 未完成\n进度与归档查询 9 · 未完成'
  const rows = [
    { ...turn, id: 'speech', reply: { text: '已经查好了。', statusText } },
    { ...turn, id: 'failure', reply: { text: '原作品、署名或权限已变更，封面未更换。', status: true as const } },
    { ...turn, reply: { ...turn.reply, statusText: statusText + '\n预计费用 1 元' } },
  ]
  list.render(rows)
  expect(paper.textContent).not.toMatch(/归档查询|未更换/)
  expect(paper.querySelector('.ink-notice')).toBeNull()
  expect(paper.textContent).toContain('已经查好了。')
  expect(paper.querySelectorAll('.bubble.ink.ink-confirm')).toHaveLength(1)
  expect(paper.querySelector('.bubble.ink.ink-confirm')?.textContent).toContain('预计费用 1 元')
  expect(paper.querySelector('.bubble.ink.ink-confirm button')?.textContent).toBe('确认')
  list.render([{ ...turn, reply: { ...turn.reply, statusText: '记忆 · 已新增\n历史对话 · 未核实\n其他内部记录\n\n预计费用 1 元',
    cardTermsLength: '预计费用 1 元'.length } }])
  expect(paper.textContent).not.toMatch(/记忆|未核实|其他内部记录/)
  expect(paper.textContent).toContain('预计费用 1 元')
  list.dispose()
})

it('keeps one text-free skeleton and closes a legacy picture across pages after its receipt arrives', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const url = '/api/ink-assistant/pictures/demo'
  const { list, paper, turn } = mount({ kind: 'picture', url, revokeGrant: 'valid' })
  expect(paper.querySelector('.picture')?.textContent).toBe('')
  expect(paper.querySelectorAll('.ink-picture-skeleton')).toHaveLength(1)
  const buttons = () => Array.from(paper.querySelectorAll<HTMLButtonElement>('.message-options button'))
  list.render([turn], undefined, { nickname: '', version: 1, sending: true })
  expect(buttons().map(b => b.disabled)).toEqual([true, false])
  list.render([turn], undefined, { nickname: '', version: 1, sending: false })
  expect(buttons()[0].disabled).toBe(false)
  const applied: InkTurn = { id: 'book', at: turn.at, reply: { text: '', status: true,
    component: { kind: 'applied', novelId: 'n', title: '潮汐邮局', url } } }
  const rows = Array.from({ length: 15 }, (_, i) => ({ id: 'other'+i, at: turn.at, reply: { text: '消息' } }))
  list.render([turn, ...rows, applied])
  expect(buttons().map(b => b.textContent)).toEqual(['取消本书生图授权'])
  expect(paper.querySelectorAll('.ink-picture-skeleton')).toHaveLength(1)
  list.dispose()
})
