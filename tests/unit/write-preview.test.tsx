// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWritePreview } from '../../src/features/studio/components/use-write-preview'
import { WritePreview } from '../../src/features/studio/components/WritePreview'

import { useWritingText } from '../../src/features/studio/components/use-streaming-text'

const base = { runId: 'r', callId: 'c', messageId: 'm', seq: 1, ts: '', toolName: 'plan_save' }
const start = { ...base, type: 'tool.call' as const, title: '保存', args: { title: '开场', writeBatchId: 'draft' } }
const content = '第一场从潮水退去开始。'.repeat(32)
it('keeps the live chapter in place across arguments, call and saved receipt, without replaying a whole fallback', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept } = hook.result.current
  const current = { id: 'ch', title: '雨', content: '昨夜。' }
  const draft = { kind: 'chapter' as const, targetId: 'ch', content: '今晨', toolName: 'chapter_append' }
  const delta = { ...base, type: 'tool.delta' as const, draft, argsChars: 50, previewOnly: 'live' as const }
  act(() => accept(delta, [], false, current))
  const key = hook.result.current.preview!.key
  expect(hook.result.current.preview).toMatchObject({ prefix: '昨夜。', content: '\n\n今晨', saved: false })
  act(() => accept({ ...base, type: 'message.start', role: 'assistant' }))
  act(() => accept({ ...result, messageId: 'prior', toolName: 'chapter_write', display: {
    kind: 'chapterDiff', chapterId: 'last', chapterTitle: '旧章', before: '', after: '旧段', appliedDirectly: true,
  } }))
  act(() => accept({ ...result, messageId: 'prior', ok: false }))
  expect(hook.result.current.preview).toMatchObject({ key, content: '\n\n今晨', saved: false })
  const receipt = { ...result, toolName: draft.toolName, display: { kind: 'chapterDiff' as const, chapterId: 'ch',
    chapterTitle: '雨', before: '昨夜。', after: '昨夜。\n\n今晨。', appliedDirectly: true, revision: 3 } }
  act(() => accept({ ...start, toolName: draft.toolName, args: { chapterId: 'ch' } }))
  act(() => accept(receipt))
  expect(hook.result.current.preview).toMatchObject({ key, restored: false, content: '\n\n今晨。', saved: true })
  const more = { ...delta, messageId: 'm2', callId: 'new', draft: { ...draft, content: '正午' } }
  act(() => accept(more, [], false, { ...current, content: receipt.display.after }))
  expect(hook.result.current.preview).toMatchObject({ viewKey: key, prefix: '昨夜。', content: '\n\n今晨。\n\n正午', saved: false })
  act(() => accept({ ...receipt, messageId: 'm2', callId: 'new', display: {
    ...receipt.display, before: receipt.display.after, after: receipt.display.after + '\n\n正午。',
  } }))
  expect(hook.result.current.preview).toMatchObject({ viewKey: key, restored: false, content: '\n\n今晨。\n\n正午。', saved: true })
  act(() => accept({ ...receipt, callId: 'whole' }))
  expect(hook.result.current.preview).toMatchObject({ saved: true, restored: true })
})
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
  expect(position.current).toEqual({ chapterId: 'ch', top: 165, atBottom: false, follow: true, source: 'preview', revision: undefined })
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

it('keeps the writing preview near the live edge when animation frames arrive a second apart', () => {
  let tick!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { tick = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const start = performance.now()
  const hook = renderHook(({ text }) => useWritingText(text, 'draft'), { initialProps: { text: '' } })
  for (let i = 1; i <= 10; i++) {
    const text = '字'.repeat(i * 55)
    hook.rerender({ text })
    act(() => tick(start + i * 1000))
    expect(text.startsWith(hook.result.current.text)).toBe(true)
    expect(text.length - hook.result.current.text.length).toBeLessThan(55)
  }
})

it('labels an incomplete live chapter until the next proposal without saving, replaying or mixing the two drafts', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept } = hook.result.current
  const draft = { kind: 'chapter' as const, targetId: 'ch', content: '未完稿', toolName: 'chapter_write' }
  const current = { id: 'ch', title: '第一章', content: '' }
  const delta = { ...base, type: 'tool.delta' as const, draft, argsChars: 50, previewOnly: 'live' as const }
  const incomplete = { ...result, ok: false, display: undefined, toolName: draft.toolName,
    failureCode: 'TOOL_ARGUMENTS_INCOMPLETE', argumentRejected: true as const }
  act(() => accept(delta, [], false, current))
  act(() => accept(incomplete))
  act(() => accept({ ...base, type: 'message.start', role: 'assistant', messageId: 'read' }))
  expect(hook.result.current.preview).toMatchObject({ content: '未完稿', saved: false })
  const view = render(<WritePreview frame={hook.result.current.preview!} close={vi.fn()} />)
  expect(view.container.textContent).toContain('预览中断，未保存')
  const retry = { ...delta, callId: 'retry', messageId: 'next', draft: { ...draft, content: '新段' } }
  act(() => accept(retry, [], false, current))
  expect(hook.result.current.preview).toMatchObject({ content: '新段', prefix: '', saved: false })
  expect(hook.result.current.preview?.interruptedRun).toBeUndefined()
  act(() => accept({ ...incomplete, callId: 'retry', messageId: 'next', argumentRejected: undefined }))
  expect(hook.result.current.preview).toBeNull()
  act(() => accept(delta, [], false, current))
  act(() => accept(incomplete))
  act(() => accept({ ...base, type: 'run.paused', reason: 'user_stop' }))
  expect(hook.result.current.preview).toBeNull()
  expect(current.content).toBe('')
  act(() => accept(delta, [], true, current))
  act(() => accept(incomplete, [], true))
  expect(hook.result.current.preview).toBeNull()
  act(() => accept(delta, [], false, current))
  act(() => accept(incomplete))
  act(() => accept({ ...base, runId: 'different', type: 'message.start', role: 'assistant' }))
  expect(hook.result.current.preview).toBeNull()
})

it('uses the viewer appearance on the live chapter and keeps the same ink when settings change', () => {
  vi.useFakeTimers()
  const key = 'chevoink:viewer-appearance:v1'
  localStorage.setItem(key, JSON.stringify({ size: 3, weight: 3, ink: 2 }))
  try {
    const frame = { key: 'live', title: '写作', content: '海风吹过长堤', prefix: '前文\n', saved: false, chapter: true }
    const view = render(<WritePreview frame={frame} close={vi.fn()} />)
    act(() => vi.advanceTimersByTime(64))
    const preview = screen.getByLabelText('写入预览')
    expect(preview.style.getPropertyValue('--vl-size')).toBe('6px')
    expect(preview.style.getPropertyValue('--vl-weight')).toBe('800')
    expect(preview.style.getPropertyValue('--vl-color')).toContain('#c9dfeb')
    const first = view.container.querySelector('.vl-writing .agent-reply-ink')
    expect(first).toBeTruthy()
    act(() => screen.getByLabelText('更多设置').click())
    act(() => screen.getByText('小').click())
    expect(preview.style.getPropertyValue('--vl-size')).toBe('-2px')
    expect(view.container.querySelector('.vl-writing .agent-reply-ink')).toBe(first)
  } finally {
    localStorage.removeItem(key)
  }
})

it('releases the overlay when the reader switches files and leaves later runs enabled', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const { accept, browse, canFollow } = hook.result.current
  act(() => { accept(start); accept(result) })
  expect(hook.result.current.preview?.hold).toBe(true)
  act(() => browse(base.runId))
  expect(canFollow(base.runId)).toBe(false)
  act(() => accept({ ...result, callId: 'later' }))
  expect(hook.result.current.preview).toBeNull()
  act(() => accept({ ...result, runId: 'new-run' }))
  expect(hook.result.current.preview?.planId).toBe('p')
  act(() => {
    accept({ ...start, runId: 'new-run', callId: 'last', args: { planId: 'p', writeBatchId: 'b', writeBatchFinal: true } })
    accept({ ...result, runId: 'new-run', callId: 'last', display: { kind: 'planDiff', artifactId: 'p',
      title: '开场', beforeTitle: '开场', before: content, after: content + '收尾' } })
  })
  expect(hook.result.current.preview?.hold).toBe(false)
})

it('keeps a live whole-chapter replacement mounted until its successful receipt is revealed and restored', () => {
  const owner = {}
  const hook = renderHook(() => useWritePreview(owner, true))
  const current = { id: 'chapter', title: 'chapter', content: 'previous manuscript' }
  const delta = { ...base, type: 'tool.delta' as const, draft: { kind: 'chapter' as const, targetId: current.id,
    toolName: 'chapter_write', content: 'replacement' }, argsChars: 70, previewOnly: 'live' as const }
  act(() => hook.result.current.accept(delta, [], false, current))
  const key = hook.result.current.preview?.key
  const receipt = { ...result, toolName: 'chapter_write', display: { kind: 'chapterDiff' as const, chapterId: current.id,
    chapterTitle: current.title, before: current.content, after: 'replacement completed', appliedDirectly: true, revision: 8 } }
  act(() => hook.result.current.accept(receipt))
  expect(hook.result.current.preview).toMatchObject({ key, prefix: '', content: 'replacement completed', saved: true, revision: 8, restored: false })
  act(() => hook.result.current.close(key!))
  act(() => hook.result.current.accept({ ...receipt, callId: 'receipt-only' }))
  expect(hook.result.current.preview).toBeNull()
})


it('uses the earlier foreground writing pace on a delayed but active animation frame', () => {
  let tick!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { tick = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const start = performance.now()
  const hook = renderHook(({ text }) => useWritingText(text, 'live'), { initialProps: { text: '' } })
  hook.rerender({ text: '字'.repeat(55) })
  act(() => tick(start + 100))
  expect(hook.result.current.text.length).toBeGreaterThan(0)
  expect(hook.result.current.text.length).toBeLessThanOrEqual(8)
})
