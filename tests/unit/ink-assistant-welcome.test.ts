// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { welcome, type TourState } from '@/features/ink-assistant/motion/welcome.js'

const createPreview = vi.hoisted(() => vi.fn(() => ({ pause: vi.fn(), select: vi.fn(), dispose: vi.fn() })))
vi.mock('@/features/ink-assistant/motion/player.js', () => ({
  player: createPreview,
  clipURL: (id: number, act: string) => '/motion/' + id + '/' + act + '.webm', framing: () => '',
  portraitStill: (id: number) => ({ backgroundImage: 'url(/motion/' + id + '/front.webp)' }),
}))

const { showModal, close } = HTMLDialogElement.prototype
let controller: AbortController
let viewport: EventTarget & { height: number; offsetTop: number }
let reduced: EventTarget & { matches: boolean }
let resize: () => void
beforeEach(() => {
  createPreview.mockClear()
  viewport = Object.assign(new EventTarget(), { height: 760, offsetTop: 0 })
  reduced = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('visualViewport', viewport)
  vi.stubGlobal('matchMedia', () => reduced)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => {
  controller?.abort()
  Object.assign(HTMLDialogElement.prototype, { showModal, close })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function start(progress?: TourState, paid = false) {
  controller = new AbortController()
  let saved: TourState
  const result = welcome({
    name: '小墨', skin: 0, paid, desktop: false, progress,
    signal: controller.signal, checkpoint: current => { saved = current },
  })
  const shell = document.querySelector('#ink-meeting')!.shadowRoot!.querySelector('dialog')!
  const click = (key: string) => shell.querySelector<HTMLButtonElement>('[data-a="' + key + '"]')!.click()
  const cards = () => Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-skin]'))
  return { shell, click, cards, result, saved: () => saved }
}

describe('first meeting', () => {
  it('retains the whale and a custom name across an interrupted appearance choice', async () => {
    const tour = start({ step: 9, name: '小海', skin: 3 })
    expect(tour.cards().map(el => el.textContent)).toEqual(['大肥鱼·鱼酱', '大肥鱼·鱼仔'])
    expect(tour.shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('大肥鱼·鱼酱')
    tour.shell.querySelector<HTMLButtonElement>('[data-skin="4"]')!.click()
    controller.abort()
    await expect(tour.result).resolves.toEqual({ suspended: true })
    const resumed = start(tour.saved())
    expect(resumed.shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('大肥鱼·鱼仔')
    resumed.click('identity')
    await expect(resumed.result).resolves.toEqual({ name: '小海', skin: 4 })
  })

  it('keeps Qivi directly after ink and restores its stable ID and custom name on resume', async () => {
    const tour = start({ step: 9, name: '小海', skin: 0 })
    expect(tour.cards().map(card => card.textContent)).toEqual(['小墨 · Moki', '小启 · Qivi'])
    tour.cards()[1].click()
    expect(tour.saved()).toMatchObject({ name: '小海', skin: 9 })
    controller.abort()
    await expect(tour.result).resolves.toEqual({ suspended: true })
    const resumed = start(tour.saved())
    expect(resumed.shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('小启 · Qivi')
    expect(resumed.shell.querySelector<HTMLElement>('[data-main] .im-still')?.style.backgroundImage).toContain('/9/front.webp')
    resumed.click('identity')
    await expect(resumed.result).resolves.toEqual({ name: '小海', skin: 9 })
  })

  it('browses all eight looks without changing the draft, including keyboard navigation at either end', async () => {
    const tour = start({ step: 9, name: '阿蓝', skin: 9 })
    const { shell, cards } = tour
    const before = tour.saved()
    const labels = () => cards().map(card => card.textContent)
    const key = (key: string) => cards()[0].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    const left = shell.querySelector<HTMLButtonElement>('[aria-label="上一页形象"]')!
    const right = shell.querySelector<HTMLButtonElement>('[aria-label="下一页形象"]')!
    expect(left.disabled).toBe(true)
    key('ArrowLeft')
    expect(labels()).toEqual(['小墨 · Moki', '小启 · Qivi'])
    key('ArrowRight')
    expect(document.querySelector('#ink-meeting')!.shadowRoot!.activeElement).toBe(cards()[0])
    expect(labels()).toEqual(['大肥鱼·鱼酱', '大肥鱼·鱼仔'])
    expect(shell.querySelector('[aria-pressed="true"]')).toBeNull()
    right.click()
    expect(labels()).toEqual(['防御龙·龙酱', '防御龙·龙仔'])
    right.click()
    expect(right.disabled).toBe(true)
    expect(labels()).toEqual(['哈吉米·米酱', '哈吉米·米仔'])
    left.click()
    expect(labels()).toEqual(['防御龙·龙酱', '防御龙·龙仔'])
    key('Home')
    expect(shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('小启 · Qivi')
    key('End')
    expect(labels()).toEqual(['哈吉米·米酱', '哈吉米·米仔'])
    expect(tour.saved()).toBe(before)
    tour.click('identity')
    await expect(tour.result).resolves.toEqual({ name: '阿蓝', skin: 9 })
  })

  it('keeps the active look in view at the editor breakpoint and separates swipes from taps', async () => {
    let width = 329
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    const { cards, shell, saved, click, result } = start({ step: 9, name: '星星', skin: 7 })
    expect(cards().map(card => card.textContent)).toEqual(['哈吉米·米酱'])
    width = 330
    resize()
    expect(cards().map(card => card.textContent)).toEqual(['哈吉米·米酱', '哈吉米·米仔'])
    width = 320
    resize()
    expect(cards()[0].getAttribute('aria-pressed')).toBe('true')
    function swipe(x: number, y: number) {
      const event = (type: string, clientX: number, clientY: number) => Object.assign(
        new MouseEvent(type, { bubbles: true, clientX, clientY }),
        { pointerId: 7, pointerType: 'touch', isPrimary: true },
      )
      cards()[0].dispatchEvent(event('pointerdown', 100, 100))
      const move = Object.assign(new Event('touchmove', { bubbles: true, cancelable: true }), {
        touches: [{ clientX: 100 + x, clientY: 100 + y }],
      })
      cards()[0].dispatchEvent(move)
      expect(move.defaultPrevented).toBe(Math.abs(x) > Math.abs(y) * 1.3)
      cards()[0].dispatchEvent(event('pointerup', 100 + x, 100 + y))
      cards()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    }
    swipe(-35, 0)
    swipe(-37, 38)
    expect(cards()[0].textContent).toBe('哈吉米·米酱')
    swipe(-36, 0)
    expect(cards()[0].textContent).toBe('哈吉米·米仔')
    expect(saved().skin).toBe(7)
    swipe(48, 4)
    expect(cards()[0].textContent).toBe('哈吉米·米酱')
    click('later')
    swipe(0, 0)
    expect(saved().skin).toBe(8)
    expect(shell.open).toBe(true)
    click('identity')
    await expect(result).resolves.toEqual({ name: '星星', skin: 8 })
  })

  it('shares one animated preview across selections and returns to a still for reduced motion', () => {
    const { shell, click, cards } = start({ step: 9, name: '小海', skin: 5 })
    const preview = () => shell.querySelector<HTMLElement>('[data-main] .im-still')!
    expect(shell.querySelectorAll('video')).toHaveLength(0)
    expect(preview().style.backgroundImage).toContain('/5/front.webp')
    reduced.matches = false
    reduced.dispatchEvent(new Event('change'))
    const paint = shell.querySelector('[data-main] .paint')
    expect(paint).not.toBeNull()
    expect(createPreview).toHaveBeenCalledWith(paint, undefined, undefined, 5, true)
    const actor = createPreview.mock.results[0].value
    expect(actor.pause).toHaveBeenCalledWith(false)
    click('earlier')
    expect(actor.select).not.toHaveBeenCalled()
    expect(shell.querySelectorAll('.im-choose .im-still')).toHaveLength(2)
    cards()[1].click()
    cards()[1].click()
    resize()
    expect(createPreview).toHaveBeenCalledTimes(1)
    expect(actor.select).toHaveBeenCalledExactlyOnceWith(4)
    expect(shell.querySelector('[data-main] .paint')).toBe(paint)
    reduced.matches = true
    reduced.dispatchEvent(new Event('change'))
    expect(actor.dispose).toHaveBeenCalledTimes(1)
    expect(shell.querySelector('[data-main] .paint')).toBeNull()
    expect(preview().style.backgroundImage).toContain('/4/front.webp')
  })

  it('releases the preview on back, re-entry and completion without reviving old media callbacks', async () => {
    const { shell, click, result } = start({ step: 8, name: '阿蓝', skin: 9 })
    const main = shell.querySelector<HTMLElement>('[data-main]')!
    reduced.matches = false
    reduced.dispatchEvent(new Event('change'))
    const video = main.querySelector('video')!
    expect(video.src).toContain('/9/idle.webm')
    video.dispatchEvent(new Event('playing'))
    expect(main.querySelector<HTMLElement>('.im-still')!.hidden).toBe(true)
    video.dispatchEvent(new Event('error'))
    expect(main.querySelector<HTMLElement>('.im-still')!.hidden).toBe(false)
    const original = Element.prototype.animate
    Element.prototype.animate = vi.fn()
    try {
      click('appearance')
      expect(video.onplaying).toBeNull()
      expect(video.onerror).toBeNull()
      const first = createPreview.mock.results[0].value
      click('back')
      expect(first.dispose).toHaveBeenCalledTimes(1)
      expect(main.querySelector('.paint')).toBeNull()
      click('appearance')
      const second = createPreview.mock.results[1].value
      click('identity')
      await expect(result).resolves.toEqual({ name: '阿蓝', skin: 9 })
      expect(second.dispose).toHaveBeenCalledTimes(1)
      resize()
      expect(createPreview).toHaveBeenCalledTimes(2)
    } finally {
      Element.prototype.animate = original
    }
  })

  const demo = (shell: Element) => shell.querySelector('.im-content > div')!.shadowRoot!

  it.each([
    [2, 0, '看文笔', '语言和节奏'], [2, 1, '看情节', '把结局留给你'],
    [3, 0, '看看每本写到哪儿了', '保存时间'], [3, 1, '找回之前聊过的想法', '对应的作品'],
    [4, 0, '评论和回复', '原帖'], [4, 1, '私信', '对方的昵称'],
  ] as const)('embeds ordinary choices in bubble %i and persists selection %i locally', async (step, index, label, answer) => {
    vi.useFakeTimers()
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const initial = start({ step, name: '小墨', skin: 0 })
    const chat = demo(initial.shell)
    expect(chat.querySelector('.ink-receipt')?.textContent).toContain('已送达')
    vi.advanceTimersByTime(360)
    expect(chat.querySelector('.ink-receipt')?.textContent).toContain('已读')
    vi.advanceTimersByTime(720)
    expect(chat.querySelectorAll('.waiting > i')).toHaveLength(3)
    vi.advanceTimersByTime(420)
    const row = chat.querySelector('.bubble.ink.has-options > .message-options')!
    const choices = row.querySelectorAll('button')
    expect(choices).toHaveLength(2)
    expect(choices[index].textContent).toBe(label)
    expect(row.querySelector('svg')).toBeNull()
    choices[index].click()
    choices[1-index].click()
    expect(chat.querySelector('.paper')?.textContent).not.toContain(answer)
    vi.advanceTimersByTime(720)
    expect(chat.querySelectorAll('.waiting')).toHaveLength(1)
    expect(chat.querySelectorAll('.waiting > i')).toHaveLength(3)
    vi.advanceTimersByTime(420)
    expect(chat.querySelector('.waiting')).toBeNull()
    expect(chat.querySelector('.message-options')).toBe(row)
    expect(chat.querySelector('[aria-pressed="true"]')).toBe(choices[index])
    expect(Array.from(choices).every(option => option.disabled)).toBe(true)
    expect(chat.querySelectorAll('.bubble.user')).toHaveLength(1)
    expect(chat.querySelector('.thread')?.textContent).toContain(answer)
    controller.abort()
    await expect(initial.result).resolves.toEqual({ suspended: true })
    const resumed = start(initial.saved())
    expect(demo(resumed.shell).querySelector('[aria-pressed="true"]')?.textContent).toBe(label)
    expect(demo(resumed.shell).querySelector('.thread')?.textContent).toContain(answer)
    // The only permitted reads in an example are the same local emoji tiles as live chat.
    for (const [resource] of network.mock.calls) {
      expect(String(resource)).toMatch(/\/thread\/emoji\/pack-\d+\.json$/u)
    }
  })

  it('uses real reply references, reactions and inline emoji without opening a chat', () => {
    vi.useFakeTimers()
    const { shell } = start({ step: 1, name: '小墨', skin: 0 })
    const chat = demo(shell)
    vi.advanceTimersByTime(1500)
    expect(chat.querySelectorAll('.bubble.ink')).toHaveLength(1)
    expect(chat.querySelector('.waiting')).toBeNull()
    vi.advanceTimersByTime(920)
    expect(chat.querySelectorAll('.waiting')).toHaveLength(1)
    vi.advanceTimersByTime(420)
    expect(chat.querySelectorAll('.bubble.ink')).toHaveLength(2)
    const parent = chat.querySelector('.bubble.user')!
    expect(parent.querySelector('.rx-badges > .rx-badge.theirs .rx-emoji')?.textContent).toBe('👌')
    const quote = chat.querySelector<HTMLButtonElement>('.rx-quote-ink')!
    expect(quote.textContent).toBe(parent.querySelector('.content')?.textContent)
    expect(chat.querySelector('.bubble.ink .rx-emoji.inline')?.textContent).toBe('🤐')
    expect(chat.querySelector('.rx-quote-ink + .bubble.ink')?.textContent).toContain('长期记忆')
    quote.click()
    expect(chat).toHaveProperty('activeElement', parent)
  })

  it('ignores outdated choices from earlier introductions', () => {
    vi.useFakeTimers()
    const old = JSON.parse('{"step":3,"name":"小墨","skin":0,"clue":true,"detail":true,"changedTime":true}')
    const { shell } = start(old)
    const chat = demo(shell)
    vi.advanceTimersByTime(1500)
    expect(chat.querySelector('.im-detail,.im-jump,[aria-pressed="true"]')).toBeNull()
    expect(chat.querySelectorAll('.bubble.ink button:enabled')).toHaveLength(2)
  })

  it('introduces account-wide capabilities without fictional plots, labels or separate options', async () => {
    vi.useFakeTimers()
    const { shell, click, result } = start()
    expect(shell.querySelector('h2')?.textContent).toBe('嗨，我是小墨')
    expect(shell.textContent).toContain('启创墨域全平台的智能助手')
    for (const heading of ['认识你，也记得你', '陪你挑书', '一起打理多部作品', '帮你看社区消息', '把创作任务交给我']) {
      click('next')
      expect(shell.querySelector('h2')?.textContent).toBe(heading)
      vi.advanceTimersByTime(3000)
      const paper = demo(shell).querySelector('.paper')!
      expect(paper.textContent).not.toMatch(/启创(?!墨域)/u)
      if (heading === '帮你看社区消息') expect(paper.textContent).toContain('几天没上启创墨域')
      if (heading === '把创作任务交给我') {
        expect(paper.querySelector('.bubble.user')?.textContent).toContain('写进作品')
        expect(paper.querySelectorAll('.bubble.ink')).toHaveLength(2)
        expect(paper.textContent).toMatch(/角色卡.*细纲.*复查.*「计划」.*正文.*作品记忆/u)
      }
      expect(demo(shell).querySelector('.ink-notice,.paper > .message-options')).toBeNull()
      expect(demo(shell).querySelector('.paper')?.textContent).not.toMatch(/试读|《|磁带|林汐|故事|演示|不扣额度|（/)
      expect(shell.textContent).not.toMatch(/试读|《|磁带|林汐|故事|上一幕|下一幕|演示|不扣额度|（/)
    }
    click('next')
    expect(shell.textContent).toContain('仅发放一次')
    click('plans')
    await expect(result).resolves.toMatchObject({ plans: true, progress: { step: 6 } })
  })

  it.each([true, false])('asks for a name before an appearance, with a free choice only when needed (paid %s)', async paid => {
    const tour = start({ step: 5, name: '小墨', skin: 0 }, paid)
    tour.click('next')
    expect(tour.shell.dataset.step).toBe(paid ? '8' : '6')
    if (!paid) tour.click('try')
    const field = tour.shell.querySelector('input')!
    expect(field.value).toBe('小墨')
    field.value = paid ? '  ' : '阿蓝'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    expect(tour.shell.dataset.step).toBe('8')
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(tour.shell.dataset.step).toBe('9')
    tour.click('later')
    tour.shell.querySelector<HTMLButtonElement>('[data-skin="3"]')!.click()
    controller.abort()
    await expect(tour.result).resolves.toEqual({ suspended: true })
    const resumed = start(tour.saved(), paid)
    expect(resumed.shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('大肥鱼·鱼酱')
    resumed.click('back')
    expect(resumed.shell.querySelector('input')?.value).toBe(paid ? '小墨' : '阿蓝')
    resumed.click('appearance')
    resumed.click('identity')
    await expect(resumed.result).resolves.toEqual({ name: paid ? '小墨' : '阿蓝', skin: 3 })
  })

  it('follows the soft keyboard viewport without remounting the field or retaining resize listeners', async () => {
    const { shell, result } = start({ step: 8, name: '阿蓝', skin: 0 })
    const field = shell.querySelector('input')!
    field.focus()
    field.setSelectionRange(1, 1)
    viewport.height = 330
    viewport.dispatchEvent(new Event('resize'))
    viewport.offsetTop = 58
    viewport.dispatchEvent(new Event('scroll'))
    expect(shell.hasAttribute('data-compact')).toBe(true)
    expect(shell.style.getPropertyValue('--im-visible')).toBe('330px')
    expect(shell.style.getPropertyValue('--im-offset')).toBe('58px')
    expect(shell.querySelector('input')).toBe(field)
    expect(field.selectionStart).toBe(1)
    controller.abort()
    await expect(result).resolves.toEqual({ suspended: true })
    viewport.height = 700
    viewport.dispatchEvent(new Event('resize'))
    expect(shell.style.getPropertyValue('--im-visible')).toBe('330px')
  })
})
