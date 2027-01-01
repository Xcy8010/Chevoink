// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { measureTextField } from '../../src/features/studio/agent/components/composer-caret'
import { chatFlow } from '../../src/features/ink-assistant/thread/chat-flow.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('uses the empty field’s line height and padding without laying out a second element', () => {
  const input = document.body.appendChild(document.createElement('textarea'))
  input.style.cssText = 'line-height:26px;padding:2px 6px 3px'
  const append = vi.spyOn(document.body, 'append')
  expect(measureTextField(input, 172)).toEqual({ height: 31, top: 2, line: 26, padding: { top: 2, bottom: 3 } })
  expect(append).not.toHaveBeenCalled()
})

it('measures in the editor shadow tree and leaves no draft behind', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  const input = document.createElement('textarea')
  root.append(input)
  input.value = '草稿😀\n'
  const append = vi.spyOn(root, 'append')
  const body = vi.spyOn(document.body, 'append')
  measureTextField(input, 172, input.value.length)
  expect(append).toHaveBeenCalledTimes(1)
  expect(body).not.toHaveBeenCalled()
  expect(root.childNodes).toHaveLength(1)
  expect(input.value).toBe('草稿😀\n')
})

it('moves only the phone dock while reading and respects interruptions and reduced motion', () => {
  let resize!: () => void
  let reduced = false
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  const sheet = document.createElement('section')
  sheet.dataset.inkPhone = 'true'
  sheet.innerHTML = '<div class="thread" style="--bar-duration:275ms;--ease:ease"><div class="history"><div class="paper"></div></div><footer></footer></div>'
  document.body.append(sheet)
  const thread = sheet.querySelector<HTMLElement>('.thread')!
  const log = sheet.querySelector<HTMLElement>('.history')!
  const paper = sheet.querySelector<HTMLElement>('.paper')!
  const footer = sheet.querySelector('footer')!
  let height = 760
  Object.defineProperty(thread, 'clientHeight', { get: () => height })
  Object.defineProperties(log, {
    clientHeight: { get: () => height - 70 }, scrollHeight: { value: 1700 },
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: (entries: { target: HTMLElement }[]) => void) {
      resize = () => cb([{ target: thread }, { target: log }])
    }
    observe() {}
    disconnect() {}
  })
  const animate = () => ({ cancel: vi.fn() })
  const dock = vi.fn(animate)
  const history = vi.fn(animate)
  Object.assign(footer, { animate: dock })
  Object.assign(log, { animate: history })
  const flow = chatFlow({ sheet, log, paper })
  const focus = (active: boolean) => {
    height = active ? 824 : 760
    thread.toggleAttribute('data-ink-typing', active)
    resize()
  }
  resize()
  expect(dock).not.toHaveBeenCalled()
  focus(true)
  expect(dock).toHaveBeenCalledWith([{ translate: '0 -64px' }, { translate: '0 0' }], { duration: 275, easing: 'ease' })
  expect(history).toHaveBeenCalledOnce()
  log.scrollTop = 390
  log.dispatchEvent(new Event('wheel'))
  focus(false)
  expect(history.mock.results[0].value.cancel).toHaveBeenCalled()
  expect(history).toHaveBeenCalledOnce()
  expect(log.scrollTop).toBe(390)
  expect(dock).toHaveBeenCalledTimes(2)
  height = 403
  resize()
  expect(dock.mock.results[1].value.cancel).toHaveBeenCalled()
  height = 760
  resize()
  reduced = true
  focus(true)
  expect(dock).toHaveBeenCalledTimes(2)
  flow.dispose()
})
