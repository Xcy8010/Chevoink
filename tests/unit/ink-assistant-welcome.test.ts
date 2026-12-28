// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { welcome, type TourState } from '@/features/ink-assistant/motion/welcome.js'

vi.mock('@/features/ink-assistant/motion/player.js', () => ({
  clipURL: () => 'about:blank', framing: () => '',
}))

const { showModal, close } = HTMLDialogElement.prototype
let controller: AbortController
let viewport: EventTarget & { height: number; offsetTop: number }
beforeEach(() => {
  viewport = Object.assign(new EventTarget(), { height: 760, offsetTop: 0 })
  vi.stubGlobal('visualViewport', viewport)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => {
  controller?.abort()
  Object.assign(HTMLDialogElement.prototype, { showModal, close })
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
  return { shell, click, result, saved: () => saved }
}

describe('first meeting', () => {
  it('resumes the active detail and the response to the third scene without bringing back a tool card', async () => {
    const initial = start()
    expect(initial.shell.querySelector('h2')?.textContent).toBe('你好，我是小墨')
    for (let step = 1; step <= 3; step++) {
      initial.click('next')
      expect(initial.shell.querySelector('.im-count')?.textContent).toBe(step + ' / 5')
      expect(initial.shell.querySelector('.im-item,.tool-card')).toBeNull()
      expect(initial.shell.querySelector('.im-bubble .im-jump')).not.toBeNull()
    }
    initial.click('clue')
    initial.click('open-detail')
    controller.abort()
    await expect(initial.result).resolves.toEqual({ suspended: true })
    expect(document.querySelector('#ink-meeting')).toBeNull()
    const resumed = start(initial.saved())
    expect(resumed.shell.querySelector('.im-detail')?.textContent).toContain('周五全天停航')
    resumed.click('return-chat')
    expect(resumed.shell.querySelector('.im-thread')?.textContent).toContain('读者才会好奇')
    expect(resumed.shell.querySelector('[data-a="clue"]')).toBeNull()
    resumed.click('next')
    resumed.click('change-hour')
    resumed.click('next')
    expect(resumed.shell.querySelector('.im-bubble .im-jump')?.textContent).toBe('查看核对结果')
    resumed.click('prev')
    expect(resumed.shell.textContent).toContain('改到今晚九点')
    resumed.click('next')
    resumed.click('next')
    resumed.click('plans')
    await expect(resumed.result).resolves.toMatchObject({ plans: true, progress: { step: 6, changedTime: true } })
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
    tour.shell.querySelector<HTMLButtonElement>('[data-skin="3"]')!.click()
    controller.abort()
    await expect(tour.result).resolves.toEqual({ suspended: true })
    const resumed = start(tour.saved(), paid)
    expect(resumed.shell.querySelector('[aria-pressed="true"]')?.textContent).toBe('大肥鱼')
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
