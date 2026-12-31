// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { InkReply } from '../../shared/contracts/ink-assistant'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import { inkMessage } from '@/features/studio/agent/ink-message'

const render = (text: string) => inkMessage(document, text)
const bold = (view: HTMLElement) => Array.from(view.querySelectorAll('strong'), node => node.textContent)
function mount() {
  const paper = document.createElement('div')
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn() })
  return { paper, dispose: list.dispose, show(reply: InkReply) {
    list.render([{ id: 'one', at: '2026-12-30T10:00:00Z', reply }])
  } }
}

describe('Ink Markdown and book destinations', () => {
  it.each(['**《玄天问道》**', '已建**《玄天问道》**啦', '**《玄天问道》**建好了。',
    '已建** 《玄天问道》 **。', '已建 **《玄天问道》　**，请查看。'])('renders %s', source => {
    const view = render(source)
    expect(bold(view)).toEqual(['《玄天问道》'])
    expect(view.textContent).toBe(source.replaceAll('**', ''))
  })

  it('keeps adjacent highlights separate when CommonMark pairs the two middle delimiters', () => {
    const view = render('已建**《海边》**，请去**创作区**查看。')
    expect(bold(view)).toEqual(['《海边》', '创作区'])
    expect(view.textContent).toBe('已建《海边》，请去创作区查看。')
  })

  it('reconciles a partial reply, restores the original link and honors a plain receipt', () => {
    const reply: InkReply = { text: '已建**《玄天问道》**啦', links: [{ kind: 'book', novelId: 'n-1', title: '玄天问道' }] }
    const saved = JSON.stringify(reply)
    for (const live of [true, false]) {
      const ui = mount()
      try {
        if (live) {
          ui.show({ text: reply.text.slice(0, -2) })
          expect(bold(ui.paper)).toEqual([])
        }
        ui.show(live ? reply : JSON.parse(saved))
        expect(ui.paper.querySelectorAll('a.jump')).toHaveLength(1)
        expect(ui.paper.querySelector('strong a.jump')?.getAttribute('href')).toBe('/studio/novel/n-1')
        ui.show({ ...reply, plain: true })
        expect(ui.paper.querySelector('.ink-verbatim')?.textContent).toBe(reply.text)
        expect(bold(ui.paper)).toEqual([])
      } finally { ui.dispose() }
    }
    expect(JSON.stringify(reply)).toBe(saved)
  })

  it('preserves escapes, literal code, unpaired marks and long text', () => {
    const escaped = String.raw`已建\*\*《海边》\*\*啦`
    const literal = '已建**《海边》**啦'
    for (const source of [escaped, '`' + literal + '`', '~~~\n' + literal + '\n~~~']) {
      const view = render(source)
      expect(bold(view)).toEqual([])
      expect(view.textContent).toBe(literal)
    }
    for (const source of ['已建**《海边》*', '** 普通文本 **', literal + '字'.repeat(65536)]) {
      expect(render(source).textContent).toBe(source)
    }
  })

  it('keeps automatic list markers separate from explicit literal numbering and nested styles', () => {
    const view = render('3. ***甲***\n8. ~~乙~~\n\n3\\. 甲  \n8\\. 乙')
    expect(view.querySelector('ol')?.start).toBe(3)
    expect(view.querySelectorAll('li')).toHaveLength(2)
    expect(view.querySelector('li[value]')).toBeNull()
    expect(view.querySelector('em strong')?.textContent).toBe('甲')
    expect(view.querySelector('del')?.textContent).toBe('乙')
    expect(view.lastElementChild?.textContent).toBe('3. 甲8. 乙')
    expect(view.lastElementChild?.querySelector('br')).toBeTruthy()
  })
})
