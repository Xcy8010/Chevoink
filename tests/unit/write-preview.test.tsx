// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWritePreview } from '../../src/features/studio/components/use-write-preview'
import { WritePreview } from '../../src/features/studio/components/WritePreview'

const base = { runId: 'r', callId: 'c', messageId: 'm', seq: 1, ts: '', toolName: 'plan_save' }
const start = { ...base, type: 'tool.call' as const, title: '保存', args: { title: '开场' } }
const content = '第一场从潮水退去开始。'.repeat(32)
const result = { ...base, type: 'tool.result' as const, ok: true, durationMs: 1, summary: '保存',
  display: { kind: 'planFile' as const, artifactId: 'p', title: '开场', content } }

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
it('shows a named blank first, reveals a single saved receipt and drains after run end', () => {
  vi.useFakeTimers()
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept, close } = hook.result.current
  act(() => accept(start))
  expect(hook.result.current.preview).toMatchObject({ content: '', title: '开场', saved: false })
  act(() => accept(result))
  const view = render(<WritePreview frame={hook.result.current.preview!} close={close} />)
  expect(screen.getByText('开场')).toBeTruthy()
  expect(view.container.textContent).not.toContain(content)
  act(() => vi.advanceTimersByTime(96))
  expect(view.container.textContent).toContain('第一场')
  expect(view.container.textContent).not.toContain(content)
  act(() => vi.advanceTimersByTime(4000))
  expect(view.container.textContent).toContain(content)
  expect(hook.result.current.preview?.hold).toBe(true)
  act(() => accept({ ...base, type: 'run.finished', status: 'succeeded', outputSummary: '', artifacts: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } }))
  view.rerender(<WritePreview frame={hook.result.current.preview!} close={close} />)
  act(() => vi.advanceTimersByTime(200))
  expect(hook.result.current.preview).toBeNull()
})
it('paces small batches, keeps the prefix still and settles only the new ink', () => {
  vi.useFakeTimers()
  const prefix = '原文保持不动。'
  const frame = { key: 'chapter', title: '潮汐', content: '海风从天边吹来', prefix, saved: false }
  const close = vi.fn()
  const view = render(<WritePreview frame={frame} close={close} />)
  const body = view.container.querySelector('section > div:last-child')!
  const ink = () => Array.from(body.querySelectorAll('.agent-reply-ink'))
  expect(body.textContent).toBe(prefix)
  act(() => vi.advanceTimersByTime(64))
  expect(ink().length).toBeGreaterThan(0)
  expect(ink().length).toBeLessThan(frame.content.length)
  expect(ink()[0].textContent).toBe('海')
  const first = ink()[0]
  view.rerender(<WritePreview frame={{ ...frame, content: frame.content + '。🌊' }} close={close} />)
  act(() => vi.advanceTimersByTime(96))
  expect(ink()[0]).toBe(first)
  act(() => vi.advanceTimersByTime(320))
  expect(body.textContent).toBe(prefix + frame.content + '。🌊')
  act(() => vi.advanceTimersByTime(200))
  expect(ink()).toHaveLength(0)
  expect(close).not.toHaveBeenCalled()
})

it('bounds live glyphs even for a full receipt and preserves literal manuscript text', () => {
  vi.useFakeTimers()
  const frame = { key: 'plan', title: '计划', content: '# **原样**\n' + content.repeat(10), prefix: '', saved: false }
  const view = render(<WritePreview frame={frame} close={vi.fn()} />)
  act(() => vi.advanceTimersByTime(400))
  expect(view.container.textContent).toContain('# **原样**')
  const count = view.container.querySelectorAll('.agent-reply-ink').length
  expect(count).toBeGreaterThan(0)
  expect(count).toBeLessThanOrEqual(64)
})

it('shows the full preview without ink when reduced motion is requested', () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const frame = { key: 'plan', title: '计划', content, prefix: '', saved: false }
  const view = render(<WritePreview frame={frame} close={vi.fn()} />)
  expect(view.container.textContent).toContain(content)
  expect(view.container.querySelector('.agent-reply-ink')).toBeNull()
})

it('uses manuscript typography only on chapter frames and hands off the saved position', () => {
  vi.useFakeTimers()
  const frame = { key: 'chapter', title: '潮汐', content: '风起', prefix: '', chapter: true, chapterId: 'ch', saved: false }
  const position = { current: null }
  const close = vi.fn()
  const view = render(<WritePreview frame={frame} position={position} close={close} />)
  const body = view.container.querySelector('section > div:last-child')!
  expect(body.className).toContain('font-serif')
  expect(body.className).toContain('text-[15px]')
  act(() => vi.advanceTimersByTime(200))
  act(() => vi.advanceTimersByTime(200))
  Object.defineProperties(body, { scrollTop: { value: 165 }, scrollHeight: { value: 800 }, clientHeight: { value: 320 } })
  view.rerender(<WritePreview frame={{ ...frame, saved: true }} position={position} close={close} />)
  expect(position.current).toEqual({ chapterId: 'ch', top: 165, atBottom: false })
  expect(close).toHaveBeenCalledWith('chapter')
  view.rerender(<WritePreview frame={{ ...frame, chapter: false }} close={close} />)
  expect(body.className).not.toContain('font-serif')
})

it('drops failed proposals and never carries a chapter into a different workspace', () => {
  const { result: hook, rerender } = renderHook(owner => useWritePreview(owner, true), { initialProps: {} })
  act(() => hook.current.accept(start))
  act(() => hook.current.accept({ ...result, ok: false }))
  expect(hook.current.preview).toBeNull()
  act(() => hook.current.accept({ ...result, toolName: 'chapter_create',
    display: { kind: 'chapterDiff', chapterId: 'ch', chapterTitle: '潮水', before: '', after: content, appliedDirectly: true } }))
  expect(hook.current.preview?.title).toBe('潮水')
  rerender({})
  expect(hook.current.preview).toBeNull()
})

it('keeps the reveal across independent plan appends until the run changes activity', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept } = hook.result.current
  act(() => accept(result))
  const key = hook.result.current.preview?.key
  act(() => accept({ ...result, callId: 'next', display: { kind: 'planDiff', artifactId: 'p',
    title: '开场', beforeTitle: '开场', before: content, after: content + '更多' } }))
  expect(hook.result.current.preview).toMatchObject({ key, hold: true, prefix: '', content: content + '更多' })
  act(() => accept({ ...start, callId: 'another', toolName: 'chapter_read' }))
  expect(hook.result.current.preview?.hold).toBe(true)
  act(() => accept({ ...start, callId: 'question', toolName: 'ask_user' }))
  expect(hook.result.current.preview?.hold).toBe(false)
})
it('masks a new chapter at call time before a saved body can arrive', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept } = hook.result.current
  act(() => accept({ ...start, toolName: 'chapter_write', args: { chapterId: 'ch', content } }))
  expect(hook.result.current.preview).toMatchObject({ chapterId: 'ch', content: '', saved: false })
  const key = hook.result.current.preview?.key
  act(() => accept({ ...result, toolName: 'chapter_write', display:
    { kind: 'chapterDiff', chapterId: 'ch', chapterTitle: '正文', before: '', after: content, appliedDirectly: true } }))
  expect(hook.result.current.preview).toMatchObject({ key, content, saved: true })
})

it('opens a recovered draft at its current length and does not reopen a historical save', () => {
  vi.useFakeTimers()
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const {accept, close} = hook.result.current
  act(()=>accept(result, [], true))
  expect(hook.result.current.preview).toBeNull()
  const draft={kind:'plan',toolName:'plan_save',title:'开场',content} as const
  act(()=>accept({...base,type:'tool.delta',argsChars:300,draft},[],true))
  const view=render(<WritePreview frame={hook.result.current.preview!} close={close}/>)
  expect(view.container.textContent).toContain(content)
  act(()=>accept({...base,type:'tool.delta',argsChars:305,seq:2,draft:{...draft,content:content+'接着写。'}}))
  view.rerender(<WritePreview frame={hook.result.current.preview!} close={close}/>)
  expect(view.container.textContent).toContain(content)
  act(()=>vi.advanceTimersByTime(500))
  expect(view.container.textContent).toContain('接着写。')
  act(()=>accept(result,[],true))
  expect(hook.result.current.preview).toBeNull()
})
