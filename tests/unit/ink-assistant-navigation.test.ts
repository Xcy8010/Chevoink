// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { inkDestination, studioDestination } from '@/features/ink-assistant/ink-destinations'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkLink, InkReply, InkTurn } from '../../shared/contracts/ink-assistant'

function mount(reply: InkReply) {
  const paper = document.createElement('div')
  const navigate = vi.fn()
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, { navigate, act: vi.fn(), end: vi.fn(), photo: vi.fn() })
  const turn: InkTurn = { id: 'reply', at: new Date().toISOString(), message: '打开《海边》', reply }
  const render = (next: InkReply) => list.render([{ ...turn, reply: next }])
  render(reply)
  const jumps = () => Array.from(paper.querySelectorAll<HTMLAnchorElement>('a.jump'))
  return { paper, navigate, render, jumps }
}

const book: InkLink = { kind: 'book', title: '海边', novelId: 'n-2' }
const session: InkLink = { kind: 'session', novelId: 'n-2', sessionId: 's_a', title: '看海' }

describe('internal assistant destinations', () => {
  it.each([book, session])('keeps a result shortcut below the prose inside its own bubble: %s', link => {
    const label = link.kind === 'book' ? '查看《海边》' : '查看「看海」'
    const reply = { text: '《海边》和「看海」是两个名字。', links: [{ ...link, label, below: true as const }] }
    const { jumps, render, navigate } = mount(reply)
    render(reply)
    expect(jumps()).toHaveLength(1)
    expect(jumps()[0].parentElement?.matches('.bubble.ink')).toBe(true)
    expect(jumps()[0].textContent).toBe(label)
    jumps()[0].click()
    expect(navigate).toHaveBeenCalledWith(link.kind === 'book' ? '/studio/novel/n-2' : '/studio/novel/n-2?session=s_a',
      link.kind === 'book' ? undefined : 's_a')
  })

  it('renders community previews literally and only offers the separately verified reference', () => {
    const text = '**原文**\n[访问](https://example.org/) <img src=x>\n留白  两格'
    const link: InkLink = { kind: 'post', postId: 'post-2', commentId: 'comment_1', title: '原文' }
    const { paper, jumps, navigate, render } = mount({ text, plain: true, links: [link] })
    expect(paper.querySelector('.ink-verbatim')?.textContent).toBe(text)
    expect(paper.querySelector('.ink-verbatim a, .ink strong, .ink img')).toBeNull()
    expect(paper.querySelectorAll('.ink a')).toHaveLength(1)
    expect(navigate).not.toHaveBeenCalled()
    jumps()[0].click()
    expect(navigate).toHaveBeenCalledWith('/post/post-2?commentId=comment_1', undefined)
    render({ text, links: [link] })
    expect(paper.querySelector('.ink strong')).toBeTruthy()
    render({ text, links: [link], plain: true })
    expect(paper.querySelector('.ink-verbatim')?.textContent).toBe(text)
  })

  it('binds messages and notification types to their original inbox without substituting arbitrary paths', () => {
    const conversation: InkLink = { kind: 'message', title: '消息', conversationId: 'chat', messageId: 'mid' }
    const letter: InkLink = { kind: 'notification', source: 'personal', notificationId: 'mail', title: '站内邮件' }
    expect(inkDestination(conversation)?.to).toBe('/messages?preview=ink&conversationId=chat&messageId=mid')
    expect(inkDestination({ kind: 'message', title: '消息' })?.to).toBe('/messages?preview=ink')
    expect(inkDestination({ ...conversation, conversationId: undefined })).toBeUndefined()
    expect(inkDestination(letter)?.to).toBe('/messages?preview=ink&inbox=personal&notificationId=mail')
    expect(inkDestination({ ...letter, source: 'announcement' })?.to).toBe('/messages?preview=ink&inbox=announcement&notificationId=mail')
    expect(inkDestination({ ...letter, notificationId: '../' })).toBeUndefined()
  })

  it('wraps titles in situ without changing text, formatting, user bubbles or rendering the task link twice', () => {
    const text = '**打开《海边》**，阅读「看海」，看海时听歌。'
    const { paper, navigate, render, jumps } = mount({ text, links: [book, session, session],
      component: { kind: 'session', novelId: 'n-2', sessionId: 's_a' } })
    expect(navigate).not.toHaveBeenCalled()
    expect(jumps().map(link => link.textContent)).toEqual(['《海边》', '「看海」'])
    expect(paper.querySelector('.user a')).toBeNull()
    expect(paper.querySelector('.ink strong a')?.getAttribute('href')).toBe('/studio/novel/n-2')
    expect(paper.querySelector('.ink')?.textContent).toBe('打开《海边》，阅读「看海」，看海时听歌。')
    jumps()[1].click()
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/studio/novel/n-2?session=s_a', 's_a')
    render({ text, links: [{ ...book, novelId: 'n-3' }] })
    expect(jumps()).toHaveLength(1)
    expect(jumps()[0].getAttribute('href')).toBe('/studio/novel/n-3')
    render({ text })
    expect(jumps()).toHaveLength(0)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('keeps code and web citations independent and disambiguates repeated and overlapping titles', () => {
    const { paper, jumps } = mount({ text: '`海边` [海边](https://example.org/) 《海边的风》《海边》《海边》', links: [
      book, { ...book, title: '海边的风', novelId: 'wind' }, { ...book, novelId: 'n-3' },
    ] })
    expect(paper.querySelector('code a,a a')).toBeNull()
    expect(jumps().map(link => link.getAttribute('href'))).toEqual(['/studio/novel/wind', '/studio/novel/n-2', '/studio/novel/n-3'])
    expect(paper.querySelector('a:not(.jump)')?.getAttribute('href')).toBe('https://example.org/')
  })

  it('makes only typed references clickable and keeps omitted or user-provided labels as text', () => {
    const { paper, jumps, navigate } = mount({ text: '', links: [book, { kind: 'chapter', novelId: 'n', chapterId: 'c', title: '第一章' },
      { ...session, label: '<img src=x onerror=alert(1)>' }] })
    expect(jumps().map(link => link.textContent)).toEqual(['《海边》', '《第一章》', '<img src=x onerror=alert(1)>'])
    expect(paper.querySelector('img')).toBeNull()
    jumps()[1].click()
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/studio/novel/n?chapter=c', undefined)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    let intercepted = true
    paper.onclick = e => { intercepted = e.defaultPrevented; e.preventDefault() }
    jumps()[0].dispatchEvent(event)
    expect(intercepted).toBe(false)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('never follows invalid IDs, arbitrary URLs, creation routes, or inherited page names', () => {
    const bad = [{ ...book, novelId: '../new' }, { ...session, sessionId: 'new' },
      { kind: 'chapter', novelId: 'n', chapterId: 'c&session=new' },
      { kind: 'settings', page: 'constructor' }, { kind: 'settings', page: '__proto__' },
      { kind: 'settings', page: 'memory', novelId: 'n/s' }, { kind: 'url', to: 'javascript:alert(1)' }] as InkLink[]
    const { paper, jumps, navigate } = mount({ text: '查看我的入口', links: bad })
    expect(jumps()).toEqual([])
    expect(paper.textContent).toContain('该入口已失效')
    expect(navigate).not.toHaveBeenCalled()
    expect(studioDestination('new')).toBeUndefined()
  })

  it('locates all declared pages and separates a particular book from account memory', () => {
    const routes = {
      personalization: 'personalization', permissions: 'permissions', profile: 'profile', memory: 'memory', skills: 'skills',
      styles: 'styles', archive: 'archives', model: 'models', appearance: 'appearance', companion: 'companion',
      'model-assignments': 'global-model-assignments',
      'work-memory': 'work-memory', cover: 'cover', meta: 'meta', 'import-history': 'import-history', export: 'export', invite: 'invite',
      subscription: '/plan', packs: '/packs', security: '/account/profile#security', cards: '/account/usage#reset-cards', usage: '/account/usage',
    } satisfies Record<Extract<InkLink, { kind: 'settings' }>['page'], string>
    for (const page of Object.keys(routes) as (keyof typeof routes)[]) {
      const path = routes[page]
      const link: InkLink = { kind: 'settings', page }
      expect(inkDestination(link, '/studio/novel/current')?.to).toBe(path.startsWith('/') ? path : '/studio/novel/current?settings=' + path)
      if (['work-memory', 'cover', 'meta', 'import-history', 'export', 'invite'].includes(page)) {
        expect(inkDestination(link, '/account/profile')).toBeUndefined()
        expect(inkDestination({ ...link, novelId: 'book' }, '/account/profile')?.to).toBe('/studio/novel/book?settings=' + path)
      } else expect(inkDestination(link, '/account/profile')?.to).toBe(path.startsWith('/') ? path : '/studio?settings=' + path)
      if (!path.startsWith('/')) expect(studioDestination(path)).toBeDefined()
    }
    expect(inkDestination({ kind: 'settings', page: 'memory', novelId: 'other' }, '/studio/novel/current')?.to).toBe('/studio/novel/other?settings=work-memory')
    expect(studioDestination('memory')).toEqual({ section: 'personalization', focus: 'memory' })
    expect(studioDestination('permissions')).toEqual({ section: 'personalization', focus: 'permissions' })
    expect(inkDestination({ kind: 'settings', page: 'model-assignments', novelId: 'book' }, '/studio/novel/current')?.to).toBe('/studio/novel/book?settings=model-assignments')
    expect(studioDestination('global-model-assignments')).toEqual({ section: 'model-assignments', focus: 'global-models' })
    expect(studioDestination('model-assignments')).toEqual({ section: 'model-assignments' })
    expect(studioDestination('work-memory')).toEqual({ panel: 'work-memory' })
  })
})
