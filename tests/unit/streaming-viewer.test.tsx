// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LocalFirstTextarea from '../../src/features/studio/components/LocalFirstTextarea'
import { useStreamingAutoFollow } from '../../src/features/studio/components/useStreamingAutoFollow'
import StudioChapterViewer from '../../src/features/studio/components/StudioChapterViewer'
import { resolveStreamingChapterText } from '../../src/features/studio/components/use-streaming-text'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })
function Scroll({ content, scope = 'task:chapter', rich = false, smooth = false }: { content: string; scope?: string; rich?: boolean; smooth?: boolean }) {
  const follow = useStreamingAutoFollow<HTMLElement>(true, content, scope, smooth)
  return rich ? <div ref={follow.ref} onScroll={follow.onScroll} data-testid="scroller">{content}</div>
    : <textarea aria-label="正文" readOnly value={content} ref={follow.ref} onScroll={follow.onScroll} />
}
function metrics(node: HTMLElement) {
  let height = 600, top = 0
  Object.defineProperties(node, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => 200 },
    scrollTop: { configurable: true, get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 200)) } },
  })
  return { grow: (next: number) => { height = next } }
}
const frame = () => act(() => vi.advanceTimersByTime(20))
it('keeps manual scroll when a restored same-chapter append starts animating', () => {
  const view = render(<Scroll content="上段" />)
  const node = screen.getByRole('textbox')
  const size = metrics(node)
  frame()
  fireEvent.wheel(node, { deltaY: -100 })
  node.scrollTop = 300
  fireEvent.scroll(node)
  size.grow(950)
  view.rerender(<Scroll content="上段续文" smooth />)
  frame()
  expect(node.scrollTop).toBe(300)
})
it('resumes when a line wraps between scrolling to the bottom and the scroll event', () => {
  const view = render(<Scroll content="一" />)
  const node = screen.getByRole('textbox')
  const size = metrics(node)
  frame()
  fireEvent.wheel(node, { deltaY: -100 })
  node.scrollTop = 300
  fireEvent.scroll(node)
  fireEvent.wheel(node, { deltaY: 200 })
  node.scrollTop = 400
  size.grow(632)
  view.rerender(<Scroll content="一二" />)
  fireEvent.scroll(node)
  frame()
  expect(node.scrollTop).toBe(432)
})

it('follows growth despite layout scroll events, pauses for human wheel/keyboard scroll and resumes at the real bottom', () => {
  const view = render(<StrictMode><Scroll content="一" /></StrictMode>)
  const node = screen.getByRole('textbox')
  const size = metrics(node)
  frame()
  expect(node.scrollTop).toBe(400)
  size.grow(900)
  view.rerender(<StrictMode><Scroll content="一二" /></StrictMode>)
  fireEvent.scroll(node)
  frame()
  expect(node.scrollTop).toBe(700)
  fireEvent.wheel(node, { deltaY: -200 })
  node.scrollTop = 300
  fireEvent.scroll(node)
  size.grow(1200)
  view.rerender(<StrictMode><Scroll content="一二三" /></StrictMode>)
  frame()
  expect(node.scrollTop).toBe(300)
  // Programmatic growth alone cannot resume following.
  act(() => vi.advanceTimersByTime(1300))
  node.scrollTop = 1000
  fireEvent.scroll(node)
  size.grow(1400)
  view.rerender(<StrictMode><Scroll content="一二三四" /></StrictMode>)
  frame()
  expect(node.scrollTop).toBe(1000)
  fireEvent.keyDown(node, { key: 'End' })
  node.scrollTop = 1200
  fireEvent.scroll(node)
  size.grow(1600)
  view.rerender(<StrictMode><Scroll content="五" /></StrictMode>)
  fireEvent.scroll(node)
  frame()
  expect(node.scrollTop).toBe(1400)
})
it('resets manual intent and pending work on document/task change without remounting the editor', () => {
  const view = render(<Scroll content="一" />)
  const node = screen.getByRole('textbox')
  const size = metrics(node)
  frame()
  fireEvent.pointerDown(node)
  node.scrollTop = 10
  fireEvent.scroll(node)
  size.grow(1000)
  view.rerender(<Scroll content="另一个文档" scope="other:chapter" />)
  expect(screen.getByRole('textbox')).toBe(node)
  frame()
  expect(node.scrollTop).toBe(800)
  fireEvent.scroll(node)
  size.grow(1100)
  view.rerender(<Scroll content="另一个文档继续" scope="other:chapter" />)
  frame()
  expect(node.scrollTop).toBe(900)
})
it('follows rich editor DOM delivery after the content render, and cancels detached work', async () => {
  const view = render(<Scroll content="一" rich />)
  const node = screen.getByTestId('scroller')
  const size = metrics(node)
  frame()
  size.grow(900)
  await act(async () => { node.textContent = '富文本延迟交付'; await Promise.resolve() })
  frame()
  expect(node.scrollTop).toBe(700)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
it('keeps the exact textarea and saved content through the read-only stream handoff before parent layout/paint', () => {
  const commit = vi.fn(), seen: string[] = []
  function Probe({ value, readOnly }: { value: string; readOnly: boolean }) {
    const node = useRef<HTMLTextAreaElement>(null)
    useLayoutEffect(() => { seen.push(node.current!.value) })
    return <LocalFirstTextarea ref={node} aria-label="正文" value={value} readOnly={readOnly} resetKey="chapter" onCommit={commit} />
  }
  const view = render(<Probe value="" readOnly={false} />)
  const node = screen.getByRole('textbox') as HTMLTextAreaElement
  node.focus()
  view.rerender(<Probe value="流式正文" readOnly />)
  view.rerender(<Probe value="完整已保存正文" readOnly />)
  seen.length = 0
  view.rerender(<Probe value="完整已保存正文" readOnly={false} />)
  expect(seen).toEqual(['完整已保存正文'])
  expect(screen.getByRole('textbox')).toBe(node)
  expect(document.activeElement).toBe(node)
  view.unmount()
  expect(commit).not.toHaveBeenCalled()
})
it('retains ordinary local typing/echo, IME debounce and reset authority', () => {
  const commit = vi.fn()
  const view = render(<LocalFirstTextarea aria-label="正文" value="原文" resetKey="a" onCommit={commit} />)
  const node = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.compositionStart(node)
  fireEvent.change(node, { target: { value: '中文输入' } })
  act(() => vi.advanceTimersByTime(300))
  expect(commit).not.toHaveBeenCalled()
  fireEvent.compositionEnd(node)
  act(() => vi.advanceTimersByTime(40))
  expect(commit).toHaveBeenLastCalledWith('中文输入')
  fireEvent.change(node, { target: { value: '中文输入继续' } })
  view.rerender(<LocalFirstTextarea aria-label="正文" value="中文输入" resetKey="a" onCommit={commit} />)
  expect(node.value).toBe('中文输入继续')
  view.rerender(<LocalFirstTextarea aria-label="正文" value="另一章" resetKey="b" onCommit={commit} />)
  expect(node.value).toBe('另一章')
  act(() => vi.advanceTimersByTime(300))
  expect(commit).toHaveBeenCalledTimes(1)
})
it('flushes pending author input before the streaming lock without committing preview text', () => {
  const commit = vi.fn()
  const view = render(<LocalFirstTextarea aria-label="正文" value="原文" resetKey="a" onCommit={commit} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '作者尚未防抖提交的修改' } })
  view.rerender(<LocalFirstTextarea aria-label="正文" value="流式预览" readOnly resetKey="a" onCommit={commit} />)
  expect(commit).toHaveBeenCalledExactlyOnceWith('作者尚未防抖提交的修改')
  view.rerender(<LocalFirstTextarea aria-label="正文" value="作者尚未防抖提交的修改" resetKey="a" onCommit={commit} />)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('作者尚未防抖提交的修改')
  view.unmount()
  expect(commit).toHaveBeenCalledTimes(1)
})
it.each([['a', 115], ['b', 0]] as const)('restores only a matching write position for chapter %s', (chapterId, top) => {
  const change = vi.fn()
  const draft = { id: 'a', title: '章', summary: '', content: '原文', orderIndex: 1, revision: 1, localOnly: false, status: 'draft' as const, visibility: 'private' as const }
  const props = { draft, positionScope: 'task-a', selection: { start: 0, end: 0, text: '' }, onChange: change, onSelectionChange: vi.fn(), onAddSelection: vi.fn(), onClose: vi.fn(), onBlur: vi.fn() }
  const position = { current: { chapterId, top: 115, atBottom: false } }
  render(<StudioChapterViewer {...props} writePosition={position} />)
  const node = screen.getByRole('textbox')
  expect(node.scrollTop).toBe(top)
  expect(position.current).toBeNull()
  expect(change).not.toHaveBeenCalled()
})

it('keeps Work viewer IME input across lock and failed-write unlock without committing streamed text', () => {
  const change = vi.fn()
  const draft = { id: 'a', title: '章', summary: '', content: '原文', orderIndex: 1, revision: 1, localOnly: false, status: 'draft' as const, visibility: 'private' as const }
  const props = { draft, positionScope: 'task-a', selection: { start: 0, end: 0, text: '' }, onChange: change, onSelectionChange: vi.fn(), onAddSelection: vi.fn(), onClose: vi.fn(), onBlur: vi.fn() }
  const view = render(<StudioChapterViewer {...props} />)
  const node = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.compositionStart(node)
  fireEvent.change(node, { target: { value: '中文候选尚未完成' } })
  view.rerender(<StudioChapterViewer {...props} streamingContent="Agent只读预览" writeLocked />)
  expect(node.value).toBe('Agent只读预览')
  expect(change).not.toHaveBeenCalled()
  view.rerender(<StudioChapterViewer {...props} />)
  expect(node.value).toBe('中文候选尚未完成')
  fireEvent.compositionEnd(node)
  act(() => vi.advanceTimersByTime(40))
  expect(change).toHaveBeenCalledExactlyOnceWith({ ...draft, content: '中文候选尚未完成' })
})

it('offers a retry when the selected chapter cannot be loaded', () => {
  const retry = vi.fn()
  render(<StudioChapterViewer draft={null} selection={{ start: 0, end: 0, text: '' }}
    errorMessage="章节暂时无法打开，请重试。" onRetryLoad={retry}
    onChange={vi.fn()} onSelectionChange={vi.fn()} onAddSelection={vi.fn()} onClose={vi.fn()} onBlur={vi.fn()} />)
  expect(screen.queryByText(/从右侧作品树选择章节/)).toBeNull()
  expect(screen.getByText('章节暂时无法打开，请重试。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(retry).toHaveBeenCalledOnce()
})
it('shows the current chapter count beside its title across edits, preview and document switches', () => {
  const props = { positionScope: 'task-a', selection: { start: 0, end: 0, text: '' }, onSelectionChange: vi.fn(), onAddSelection: vi.fn(), onClose: vi.fn(), onBlur: vi.fn() }
  const initial = { id: 'a', title: '第一章', summary: '', content: '初稿', orderIndex: 1, revision: 1, localOnly: false, status: 'draft' as const, visibility: 'private' as const }
  function Viewer({ preview }: { preview?: string }) {
    const [draft, setDraft] = useState(initial)
    return <StudioChapterViewer {...props} draft={draft} onChange={setDraft} streamingContent={preview} writeLocked={preview !== undefined} />
  }
  const view = render(<Viewer />)
  expect(screen.getByText('第一章').nextElementSibling?.textContent).toBe('2 字')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '作者改稿' } })
  act(() => vi.advanceTimersByTime(160))
  expect(screen.getByText('4 字')).toBeTruthy()
  view.rerender(<Viewer preview={'新'.repeat(4011)} />)
  expect(screen.getByText('4,011 字')).toBeTruthy()
  view.rerender(<Viewer />)
  expect(screen.getByText('4 字')).toBeTruthy()
  view.rerender(<StudioChapterViewer {...props} draft={{ ...initial, id: 'b', title: '第二章', content: '' }} onChange={vi.fn()} />)
  expect(screen.getByText('第二章').nextElementSibling?.textContent).toBe('0 字')
  view.rerender(<StudioChapterViewer {...props} draft={null} onChange={vi.fn()} workspaceDocument={{ id: 'catalog', kind: 'catalog', title: '目录', content: '', description: '' }} />)
  expect(screen.queryByText(/\d 字/)).toBeNull()
})
it('commits the author candidate if IME ends under the lock and fences callbacks across a task/document reset', () => {
  const author = vi.fn(), locked = vi.fn(), other = vi.fn()
  const view = render(<LocalFirstTextarea aria-label="正文" value="原文" resetKey="task-a:chapter" onCommit={author} />)
  const node = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.compositionStart(node)
  fireEvent.change(node, { target: { value: '作者候选' } })
  view.rerender(<LocalFirstTextarea aria-label="正文" value="预览" readOnly resetKey="task-a:chapter" onCommit={locked} />)
  fireEvent.compositionEnd(node)
  act(() => vi.advanceTimersByTime(40))
  expect(author).toHaveBeenCalledExactlyOnceWith('作者候选')
  expect(locked).not.toHaveBeenCalled()
  view.rerender(<LocalFirstTextarea aria-label="正文" value="作者候选" resetKey="task-a:chapter" onCommit={author} />)
  fireEvent.change(node, { target: { value: '旧任务未提交输入' } })
  view.rerender(<LocalFirstTextarea aria-label="正文" value="新任务预览" readOnly resetKey="task-b:chapter" onCommit={other} />)
  act(() => vi.advanceTimersByTime(200))
  expect(author).toHaveBeenCalledTimes(1)
  expect(other).not.toHaveBeenCalled()
  expect(node.value).toBe('新任务预览')
})

it('keeps the whole chapter for range edits and previews append against only the targeted chapter', () => {
  const chapter = { id: 'chapter', content: '开头\n\n原文\n\n结尾' }
  const delta = { kind: 'chapter' as const, targetId: chapter.id, content: '修改片段' }
  expect(resolveStreamingChapterText(chapter, { ...delta, toolName: 'chapter_edit_range' })).toBeUndefined()
  expect(resolveStreamingChapterText(chapter, { ...delta, toolName: 'chapter_write' })).toBeUndefined()
  expect(resolveStreamingChapterText({ ...chapter, content: '' }, { ...delta, toolName: 'chapter_write' })).toBe(delta.content)
  expect(resolveStreamingChapterText(chapter, { ...delta, targetId: 'other', toolName: 'chapter_append' })).toBeUndefined()
  expect(resolveStreamingChapterText(chapter, { ...delta, toolName: 'chapter_append' })).toBe(chapter.content + '\n\n修改片段')
})

it('does not render second live text underneath the covered writing preview, then updates on reveal', () => {
  const change = vi.fn()
  const draft = { id: 'a', title: 'chapter', summary: '', content: 'committed', orderIndex: 1, revision: 1, localOnly: false, status: 'draft' as const, visibility: 'private' as const }
  const props = { draft, positionScope: 'task-a', selection: { start: 0, end: 0, text: '' }, onChange: change, onSelectionChange: vi.fn(), onAddSelection: vi.fn(), onClose: vi.fn(), onBlur: vi.fn() }
  const view = render(<StudioChapterViewer {...props} covered />)
  const node = view.container.querySelector('textarea')!
  expect(node.value).toBe('committed')
  view.rerender(<StudioChapterViewer {...props} covered streamingContent="transient new text" writeLocked />)
  expect(node.value).toBe('committed')
  const saved = { ...draft, revision: 2, content: 'saved replacement' }
  view.rerender(<StudioChapterViewer {...props} draft={saved} covered />)
  expect(node.value).toBe('saved replacement')
  view.rerender(<StudioChapterViewer {...props} draft={saved} />)
  expect(view.container.querySelector('textarea')).toBe(node)
  expect(node.value).toBe('saved replacement')
  expect(change).not.toHaveBeenCalled()
})
