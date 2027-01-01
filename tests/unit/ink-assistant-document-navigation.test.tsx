// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inkDestination, inkDocument } from '@/features/ink-assistant/ink-destinations'
import { inkNavigation } from '@/features/ink-assistant/thread/ink-navigation'
import { useWorkspaceNovelTransition } from '@/features/studio/components/use-workspace-novel-transition'
import { inkWorkspaceLink, resolveInkDocument } from '@/features/studio/lib/ink-document-navigation'
import { consumeSessionDeepLink } from '@/features/studio/lib/initial-task-selection'
import type { InkLink } from '../../shared/contracts/ink-assistant'

afterEach(cleanup)
const links = [
  { kind: 'chapter', novelId: 'book', chapterId: 'c1', title: '夜航' },
  { kind: 'plan', novelId: 'book', planId: 'p1', title: '港口细纲' },
  { kind: 'memory', novelId: 'book', memoryId: 'm1', title: '灯塔信号员' },
] satisfies InkLink[]

describe('小墨作品标题导航', () => {
  it('计划标题含书名号时，链接覆盖完整标题并保留句中其他书名', () => {
    const bubble = document.createElement('div')
    bubble.innerHTML = '<div class="ink-md">已存入《雾港来信》，标题是《雾港来信》全书大纲。</div>'
    const navigate = vi.fn()
    inkNavigation(bubble, [{ kind: 'plan', title: '《雾港来信》全书大纲', novelId: 'book', planId: 'p1' }], navigate)
    const anchor = bubble.querySelector<HTMLAnchorElement>('.ink-md a.jump')!
    expect(anchor.textContent).toBe('《雾港来信》全书大纲')
    anchor.click()
    expect(navigate.mock.calls[0][0]).toBe('/studio/novel/book?plan=p1')
  })

  it.each(links)('keeps the exact $kind resource and task across same-work selection and cross-work hydration', link => {
    const bubble = document.createElement('div')
    bubble.innerHTML = '<div class="ink-md"><strong>《' + link.title + '》</strong>已保存。</div>'
    const navigate = vi.fn()
    inkNavigation(bubble, [{ ...link, sessionId: 'chosen' }], navigate)
    const anchor = bubble.querySelector<HTMLAnchorElement>('strong > a.jump')!
    expect(anchor.textContent).toBe('《' + link.title + '》')
    anchor.click()
    const id = link.chapterId ?? link.planId ?? link.memoryId
    const path = '/studio/novel/book?' + link.kind + '=' + id + '&session=chosen'
    expect(navigate).toHaveBeenCalledExactlyOnceWith(path, 'chosen')
    const expected = { kind: link.kind, id }
    expect(inkWorkspaceLink(path, 'book', 'another', [])).toEqual({
      kind: 'select', sessionId: 'chosen', document: expected, work: 'book',
    })
    expect(inkWorkspaceLink(path, 'other', 'another', [])).toEqual({ kind: 'route', path, work: 'book' })
    const params = consumeSessionDeepLink(new URLSearchParams(path.split('?')[1]), 'chosen')
    expect(inkDocument(params)).toEqual(expected)
    const resource = inkDocument(params)!
    const resolved = resolveInkDocument(resource, [{ id: 'c1' }], [{ id: 'server-p1', backendArtifactId: 'p1' }])
    expect(resolved).toEqual(link.kind === 'plan' ? { kind: 'plan', id: 'server-p1' } : expected)
    if (link.kind !== 'memory') expect(resolveInkDocument(resource, [], [{ id: 'p1' }])).toBeUndefined()
  })

  it.each(links)('opens $kind with an existing session, or the local viewer alone when none exists', link => {
    const path = inkDestination(link)!.to
    expect(inkWorkspaceLink(path, 'book', 'current', [{ sessionId: 'prior' }])).toMatchObject({ sessionId: 'current' })
    expect(inkWorkspaceLink(path, 'book', null, [{ sessionId: null }, { sessionId: 'prior' }])).toMatchObject({ sessionId: 'prior' })
    expect(inkWorkspaceLink(path, 'book', null, [])).toMatchObject({ kind: 'select', sessionId: undefined, document: { kind: link.kind } })
    expect(path).not.toContain('session=')
    expect(inkDestination({ ...link, sessionId: 'new' })).toBeUndefined()
    expect(inkDestination({ ...link, sessionId: 'task&session=new' })).toBeUndefined()
  })

  it('rejects conflicting document targets and preserves the full cross-work import path', () => {
    for (const raw of ['chapter=c&plan=p', 'memory=first&memory=second', 'plan=../x', 'chapter=x%26session%3Dnew']) {
      expect(inkDocument(new URLSearchParams(raw))).toBeUndefined()
    }
    const path = '/studio/novel/book?inkImport=token'
    expect(inkWorkspaceLink(path, 'other', 'active', [])).toEqual({ kind: 'route', work: 'book', path })
    expect(inkWorkspaceLink(path, 'book', 'active', [])).toBeUndefined()
    expect(inkDestination({ kind: 'workFile', operation: 'import', novelId: 'book', title: '导入', turnId: 'id' })).toBeUndefined()
  })

  it.each(['same', 'other'])('fences the %s-work destination on unsaved input or a stale click', async work => {
    const owner = {}
    const error = new Error('作者新输入未保存')
    const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(error).mockResolvedValue(undefined)
    const navigate = vi.fn(), onError = vi.fn(), follow = vi.fn(), newer = vi.fn()
    const hook = renderHook(() => useWorkspaceNovelTransition({ owner, novelId: 'same', save, navigate, onError }))
    await act(async () => { await hook.result.current(work, undefined, undefined, follow) })
    expect(onError).toHaveBeenCalledExactlyOnceWith(error)
    expect(follow).not.toHaveBeenCalled()
    await act(async () => {
      await Promise.all([hook.result.current(work, undefined, undefined, follow), hook.result.current(work, undefined, undefined, newer)])
    })
    expect(follow).not.toHaveBeenCalled()
    expect(newer).toHaveBeenCalledOnce()
    expect(navigate).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledTimes(2)
  })
})
