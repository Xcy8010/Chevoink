// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'
import { hasEmojiTile, mountPickerEmoji, renderInlineEmoji } from '@/features/ink-assistant/thread/emoji-panel.js'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import heartEyesPack from '@/features/ink-assistant/thread/emoji/pack-26.json'

const at = '2026-12-30T01:00:00.000Z'

function conversation() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
    '2705': 'AA==', '274c': 'AA==', '23f3': 'AA==', '1f60a': 'AA==', '1f60d': heartEyesPack['1f60d'],
  }) })))
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!
  const paper = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ paper, log, thread, name: () => '小墨', input: thread.querySelector('textarea')!,
    onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn() })
  const list = transcript(paper, actions, { end: vi.fn(), act: vi.fn(), navigate: vi.fn(), photo: vi.fn() })
  return { list, paper, dispose() { list.dispose(); actions.dispose(); thread.remove() } }
}
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren() })

describe('inline XiaoMo emoji use the existing local catalogue', () => {
  it('renders natural status text using known tiles, preserves every grapheme, code/link/quote and supports native failure', async () => {
    const ui = conversation()
    const text = '完成了一项 😊\n\n- ✅ 已通过\n- ❌ 未通过\n- ⏳ 待确认\n\n代码：`✅` [链接✅](https://example.org)\n\n> 引用❌'
    try {
      const row = { id: 'one', at, message: '看看结果 😊', reply: { text } }
      ui.list.render([row])
      const bubble = ui.list.find('one', 'ink')!
      const content = bubble.querySelector('.content')!
      const faces = [...content.querySelectorAll<HTMLElement>('.rx-emoji.inline')]
      expect(faces.map(face => face.textContent)).toEqual(['😊', '✅', '❌', '⏳'])
      expect(faces.every(face => face.getAttribute('aria-hidden') === null)).toBe(true)
      expect(content.textContent).toContain('✅ 已通过')
      expect(content.querySelector('code')?.textContent).toBe('✅')
      expect(content.querySelector('a')?.textContent).toBe('链接✅')
      expect(content.querySelector('blockquote')?.textContent).toContain('引用❌')
      expect(content.querySelector('code .rx-emoji,a .rx-emoji,blockquote .rx-emoji')).toBeNull()
      expect(ui.list.find('one', 'user')?.querySelector('.rx-emoji.inline')?.textContent).toBe('😊')
      expect(faces[0].classList.contains('native-emoji')).toBe(true)
      await vi.waitFor(() => expect(faces[0].querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/webp;base64,/))
      faces[0].querySelector('img')!.dispatchEvent(new Event('load'))
      expect(faces[0].classList.contains('native-emoji')).toBe(false)
      faces[1].querySelector('img')!.dispatchEvent(new Event('error'))
      expect(faces[1].classList.contains('native-emoji')).toBe(true)
      expect(faces[1].textContent).toBe('✅')
      ui.list.render([row])
      expect(ui.list.find('one', 'ink')?.querySelector('.rx-emoji.inline')).toBe(faces[0])
      ui.list.render([{ ...row, reply: { text: '逐字内容 ✅', plain: true } }])
      expect(ui.list.find('one', 'ink')?.querySelector('.ink-verbatim')?.textContent).toBe('逐字内容 ✅')
      expect(ui.list.find('one', 'ink')?.querySelector('.rx-emoji')).toBeNull()
    } finally { ui.dispose() }
  })

  it('uses the exact catalogue artwork for the same emoji sent by the author and companion, including labeled text and retries', async () => {
    const ui = conversation()
    const face = '😍'
    const unknown = '👍🏻'
    const row = { id: 'match', at, message: '我喜欢' + face + unknown, reply: { text: '我也喜欢' + face + unknown } }
    try {
      ui.list.render([row])
      const author = ui.list.find('match', 'user')!.querySelector('.rx-emoji.inline')!
      const companion = ui.list.find('match', 'ink')!.querySelector('.rx-emoji.inline')!
      const source = 'data:image/webp;base64,' + heartEyesPack['1f60d']
      await vi.waitFor(() => {
        expect(author.querySelector('img')?.getAttribute('src')).toBe(source)
        expect(companion.querySelector('img')?.getAttribute('src')).toBe(source)
      })
      for (const node of [author, companion]) {
        expect(node.textContent).toBe(face)
        expect(node.getAttribute('aria-hidden')).toBeNull()
        node.querySelector('img')!.dispatchEvent(new Event('load'))
        expect(node.classList.contains('native-emoji')).toBe(false)
      }
      expect(ui.list.find('match', 'user')?.querySelector('.content')?.textContent).toBe(row.message)
      expect(ui.list.find('match', 'ink')?.querySelector('.content')?.textContent).toBe(row.reply.text)
      ui.list.render([row])
      expect(ui.list.find('match', 'user')?.querySelector('.rx-emoji.inline')).toBe(author)
      author.querySelector('img')!.dispatchEvent(new Event('error'))
      expect(author.classList.contains('native-emoji')).toBe(true)
      expect(author.textContent).toBe(face)
      const labeled = { ...row, id: 'labeled', contextLabels: [{ kind: 'novel' as const, name: '书名' + face, offset: 0 }] }
      ui.list.render([labeled])
      const content = ui.list.find('labeled', 'user')!.querySelector('.content')!
      expect(content.querySelector('.context-label')?.textContent).toBe('书名' + face)
      expect(content.querySelector('.context-label .rx-emoji')).toBeNull()
      expect(content.querySelector('.rx-emoji.inline')?.textContent).toBe(face)
      expect(content.textContent).toBe('书名' + face + row.message)
    } finally { ui.dispose() }
  })

  it('lazily loads the same picker art, rejects entries without a local tile, and normalizes keycap codes', async () => {
    const ui = conversation()
    const observed: Element[] = []
    let onVisible: IntersectionObserverCallback
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { onVisible = callback }
      observe(node: Element) { observed.push(node) }
      unobserve() {}
      disconnect() {}
    })
    const host = document.createElement('span')
    document.body.append(host)
    try {
      expect(hasEmojiTile('1f60d')).toBe(true)
      expect(hasEmojiTile('1faeb')).toBe(false)
      expect(hasEmojiTile('')).toBe(false)
      const dispose = mountPickerEmoji(host, '😍')
      const img = host.querySelector('img')!
      expect(img.dataset.source).toBe('1f60d')
      expect(img.getAttribute('src')).toBeNull()
      expect(observed).toEqual([img])
      onVisible!([{ target: img, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      await vi.waitFor(() => expect(img.getAttribute('src')).toBe('data:image/webp;base64,' + heartEyesPack['1f60d']))
      img.dispatchEvent(new Event('load'))
      expect(host.querySelector('.picker-art')?.getAttribute('data-ready')).toBe('true')
      dispose()
      const disposeKeycap = mountPickerEmoji(host, '1️⃣')
      expect(host.querySelector('img')?.dataset.source).toBe('0031-20e3')
      disposeKeycap()
    } finally { host.remove(); ui.dispose() }
  })

  it('leaves ordinary text and browsers without grapheme segmentation unchanged', () => {
    const root = document.createElement('div')
    root.textContent = '只是普通文本。'
    const original = root.firstChild
    renderInlineEmoji(root)
    expect(root.firstChild).toBe(original)
    root.textContent = '旧环境 ✅'
    vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { Segmenter: undefined }))
    renderInlineEmoji(root)
    expect(root.textContent).toBe('旧环境 ✅')
    expect(root.querySelector('.rx-emoji')).toBeNull()
  })
})
