// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { measureSitePet, observeSitePet } from '@/features/ink-assistant/motion/site-pet'
import { observePetControl, studioPetControl, studioPetSlot } from '@/features/ink-assistant/motion/studio-pet'

function viewport(width: number, height: number) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('innerHeight', height)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16')
}

function box(className: string, x: number, y: number, width: number, height: number) {
  const node = document.createElement('div')
  node.className = className
  document.body.append(node)
  node.getBoundingClientRect = () => new DOMRect(x, y, width, height)
  return node
}

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.removeAttribute('style')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([[320, 640], [360, 840], [390, 844], [430, 932], [844, 390]])(
  'keeps the pet above bottom tabs at %d × %d including a dragged or restored point', (width, height) => {
    viewport(width, height)
    box('app-bottom-nav', 0, height - 93, width, 93)
    const pet = measureSitePet()!
    expect(pet.size).toBeGreaterThanOrEqual(48)
    expect(pet.size).toBeLessThanOrEqual(56)
    for (const point of [undefined, [0, 1], [.5, 1], [1, 1]]) {
      const { top, left } = pet.position(point)
      expect(top + pet.size).toBeLessThanOrEqual(height - 105)
      expect(left).toBeGreaterThan(0)
      expect(left + pet.size).toBeLessThan(width)
    }
  },
)

it('uses the free space between the status and rail and keeps a walk inside the safe area', () => {
  viewport(466, 678)
  box('app-bottom-nav', 403, 436, 54, 230)
  box('fold-status', 403, 12, 54, 52)
  const pet = measureSitePet()!
  const idle = pet.position()
  expect(idle).toEqual({ left: 403, top: 370 })
  const saved = [1, 1] as const
  for (const point of [saved, [1, 0]]) {
    const { left, top } = pet.position(point)
    expect(left + pet.size).toBeLessThanOrEqual(391)
    expect(pet.limits(top).max + pet.size).toBeLessThanOrEqual(391)
  }
  expect(saved).toEqual([1, 1])
})

it('keeps a short cover clear of fixed actions, the search button and a relocated compose trigger', () => {
  viewport(555, 380)
  document.documentElement.style.setProperty('--safe-top', '40px')
  box('app-bottom-nav', 467, 120, 54, 230)
  box('fold-status', 467, 40, 54, 52)
  const bar = box('post-composer-bar', 22, 292, 440, 88)
  const search = document.createElement('button')
  const original = document.elementsFromPoint
  document.elementsFromPoint = x => x > 400 ? [search] : []
  onTestFinished(() => { document.elementsFromPoint = original })
  const pet = measureSitePet()!
  expect(pet.position().left + pet.size).toBeLessThan(400)
  expect(pet.position([1, 1]).top + pet.size).toBeLessThan(bar.getBoundingClientRect().top)
  const trigger = box('community-composer-trigger', 350, 46, 44, 44)
  const moved = measureSitePet()!
  expect(moved.position().left + moved.size).toBeLessThan(trigger.getBoundingClientRect().left)
  expect(moved.position().top).toBe(40)
})

it('avoids the left navigation, display cutout and community compose action', () => {
  viewport(844, 390)
  document.documentElement.style.setProperty('--safe-top', '32px')
  box('site-rail', 0, 0, 88, 390)
  box('community-composer-trigger', 772, 252, 56, 56)
  const pet = measureSitePet()!
  expect(pet.position([0, 0])).toEqual({ left: 100, top: 44 })
  expect(pet.position([1, .74]).left + pet.size).toBeLessThanOrEqual(760)
})

it('uses the active Studio shell for the pet even on wide portrait tablets', () => {
  const css = readFileSync('src/features/ink-assistant/motion/studio-pet.css', 'utf8')
  expect(css).toContain('html[data-studio-pocket]')
  expect(css).not.toMatch(/@media[^{]*max-width/)
  const menu = new DOMRect(29, 47, 68, 68)
  for (const start of [574, 686, 774]) {
    const actions = new DOMRect(start, 47, 181, 68)
    expect(studioPetSlot(menu, actions, 1280)).toEqual({ left: 103, right: start - 62, top: 53, size: 56 })
  }
})

it('fits beside a long book title and below a short cover status inset', () => {
  const menu = new DOMRect(23, 36, 54, 54)
  const book = new DOMRect(137, 36, 164, 54)
  expect(studioPetSlot(menu, book, 844)).toEqual({ left: 83, right: 83, top: 39, size: 48 })
  expect(studioPetSlot(new DOMRect(16, 12, 46, 46), new DOMRect(331, 12, 142, 54), 380, true))
    .toEqual({ left: 68, right: 279, top: 12, size: 46 })
})

it('tracks only the active page and remeasures when safe padding moves its controls', () => {
  const page = document.createElement('div')
  page.dataset.mobilePage = 'assistant'
  page.innerHTML = `
    <section data-page="editor">
      <header data-studio-region="mobile-header"><div><button class="ink-current-book"></button></div></header>
      <div class="fold-studio-actions"></div>
    </section>
    <section data-page="assistant">
      <header data-studio-region="mobile-header"><div></div></header>
      <div class="fold-studio-actions"></div>
      <div data-agent-mobile-header></div>
    </section>`
  const home = studioPetControl(page, true)!
  expect(home).toBe(page.querySelector('[data-page=assistant] > .fold-studio-actions'))
  expect(studioPetControl(page, false)).toBe(page.querySelector('[data-agent-mobile-header]'))
  const observe = vi.fn()
  const bounds = { observe, unobserve: vi.fn(), disconnect: vi.fn() }
  observePetControl(bounds, home)
  expect(observe).toHaveBeenCalledWith(page.querySelector('[data-page=assistant] header'), { box: 'border-box' })
  page.dataset.mobilePage = 'editor'
  const book = studioPetControl(page, true)!
  expect(book).toBe(page.querySelector('.ink-current-book'))
  observePetControl(bounds, book)
  expect(observe).toHaveBeenCalledWith(book.closest('header'), { box: 'border-box' })
  expect(observe).toHaveBeenCalledWith(book.parentElement)
})

it('reserves the Studio header gap between the menu and a stacked action group only in rail mode', () => {
  const menu = new DOMRect(16, 12, 46, 46)
  const actions = new DOMRect(403, 71, 54, 142)
  expect(studioPetSlot(menu, actions, 678)).toBeUndefined()
  expect(studioPetSlot(menu, new DOMRect(403, 71, 54, 54), 380, true))
    .toEqual({ left: 68, right: 351, top: 12, size: 46 })
  expect(studioPetSlot(menu, actions, 678, true)).toEqual({ left: 68, right: 351, top: 12, size: 46 })
})

it('leaves desktop geometry alone and disconnects live navigation measurements', () => {
  vi.stubGlobal('innerWidth', 1366)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows')
  expect(measureSitePet()).toBeUndefined()
  const nav = box('app-bottom-nav', 0, 740, 390, 60)
  const observe = vi.fn(), disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect })
  const stop = observeSitePet(vi.fn())
  expect(observe).toHaveBeenCalledWith(nav)
  stop?.()
  expect(disconnect).toHaveBeenCalledOnce()
})
