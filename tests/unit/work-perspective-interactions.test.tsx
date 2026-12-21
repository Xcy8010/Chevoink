// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WorkPerspective from '../../src/features/studio/components/WorkPerspective'
import { defaultWorkConversation, useDesktopConversationHost, useWorkConversation, WorkConversationContext } from '../../src/features/studio/components/work-conversation-context'
import { openWorkDocument } from '../../src/features/studio/components/work-viewer-events'

function Conversation() {
  const { collapsed, expand } = useWorkConversation()
  const [draft, setDraft] = useState('原有草稿')
  return <div><span>{collapsed ? '浮动输入' : '完整会话'}</span><input aria-label="草稿" value={draft} onChange={e => setDraft(e.target.value)} /><button onClick={expand}>展开对话</button></div>
}
function props(scopeKey = 'task-a') {
  return { scopeKey, conversationRail: 'rail', conversation: <Conversation />, inspector: 'inspector', viewer: 'viewer', viewerIdentity: 'chapter-1', rightOpen: true, inspectorWidth: 400, viewerWidth: 600, onToggleRight: vi.fn(), inspectorTab: 'work' as const, onSelectInspectorTab: vi.fn(), activityDock: 'activity' }
}
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 7 })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return { width: this.dataset.studioPanel ? Number.parseFloat(this.style.width) : 1600, height: 900, x: 0, y: 0, top: 0, right: 1600, bottom: 900, left: 0, toJSON: () => ({}) } })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: vi.fn() })
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => true })
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: vi.fn() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); delete document.documentElement.dataset.studioResizing })
function move(root: Element, x: number) {
  fireEvent.pointerMove(root, { clientX: x })
  act(() => vi.advanceTimersByTime(16))
  act(() => vi.advanceTimersByTime(240))
}
it('moves one mounted Agent conversation between Work and IDE slots', () => {
  const connect = vi.fn()
  const disconnect = vi.fn()
  function LiveConversation() {
    useEffect(() => { connect(); return () => { disconnect() } }, [])
    return <Conversation />
  }
  function Layout({ work }: { work: boolean }) {
    const { host, attach } = useDesktopConversationHost()
    const [layout, setLayout] = useState(defaultWorkConversation)
    return <>{work ? <WorkPerspective {...props()} onConversationLayout={setLayout} conversation={<div ref={attach} />} />
      : <section aria-label="IDE"><div ref={attach} /></section>}
      {host && createPortal(<WorkConversationContext.Provider value={work ? layout : defaultWorkConversation}><LiveConversation /></WorkConversationContext.Provider>, host)}
    </>
  }
  const view = render(<Layout work />)
  const input = screen.getByRole('textbox', { name: '草稿' }) as HTMLInputElement
  fireEvent.change(input, { target: { value: '切换时保留的草稿' } })
  view.rerender(<Layout work={false} />)
  expect(screen.getByRole('region', { name: 'IDE' }).contains(input)).toBe(true)
  view.rerender(<Layout work />)
  expect(screen.getByRole('textbox', { name: '草稿' })).toBe(input)
  expect(input.value).toBe('切换时保留的草稿')
  expect(connect).toHaveBeenCalledOnce()
  expect(disconnect).not.toHaveBeenCalled()
})

it('keeps the activity dock beside the scrollbar without narrowing the conversation pane', () => {
  const view = render(<WorkPerspective {...props()} viewer={undefined} inspectorWidth={320} />)
  act(() => vi.advanceTimersByTime(240))
  const root = view.container.querySelector('[data-studio-layout]')!
  const conversation = root.querySelector<HTMLElement>('[data-work-conversation]')!
  const dock = root.querySelector<HTMLElement>('.work-activity-dock')!
  expect(root.getAttribute('data-activity-dock')).toBe('visible')
  expect(conversation.style.flexGrow).toBe('1')
  expect(conversation.style.flexBasis).toBe('0px')
  expect(conversation.style.getPropertyValue('--work-agent-chat-width')).toBe('1236px')
  expect(dock.classList.contains('absolute')).toBe(true)
  expect(dock.style.right).toBe('332px')
  expect(dock.style.width).toBe('296px')
})

it('keeps the chat and task card on the same progress through a fold and a quick reversal', () => {
  const base = { ...props(), viewer: undefined, rightOpen: false }
  const view = render(<WorkPerspective {...base} />)
  const main = view.container.querySelector<HTMLElement>('[data-work-conversation]')!
  const dock = view.container.querySelector<HTMLElement>('.work-activity-dock')!
  function progress() {
    const value = Number(main.style.getPropertyValue('--work-agent-dock-progress'))
    expect(Number.parseFloat(dock.style.width)).toBeCloseTo(296 * value, 2)
    expect(Number(dock.style.opacity)).toBeCloseTo(value, 4)
    return value
  }
  act(() => vi.advanceTimersByTime(240))
  view.rerender(<WorkPerspective {...base} activityDockExpanded={false} />)
  expect(progress()).toBe(1)
  act(() => vi.advanceTimersByTime(80))
  const middle = progress()
  expect(middle).toBeGreaterThan(0)
  expect(middle).toBeLessThan(1)
  view.rerender(<WorkPerspective {...base} />)
  expect(progress()).toBe(middle)
  act(() => vi.advanceTimersByTime(240))
  expect(progress()).toBe(1)
  view.rerender(<WorkPerspective {...base} activityDockExpanded={false} />)
  act(() => vi.advanceTimersByTime(240))
  expect(progress()).toBe(0)
})

it('reports the actual dock state to the conversation when the layout or preference changes', () => {
  function DockState() {
    return <output aria-label="Dock state">{useWorkConversation().activityDock ?? 'unavailable'}</output>
  }
  const base = { ...props(), conversation: <DockState />, viewer: undefined, inspectorWidth: 320 }
  const view = render(<WorkPerspective {...base} />)
  const state = screen.getByLabelText('Dock state')
  const dock = view.container.querySelector('.work-activity-dock')!
  function expectState(expected: string) {
    expect(state.textContent).toBe(expected)
    expect(dock.getAttribute('aria-hidden')).toBe(String(expected !== 'expanded'))
  }
  expectState('expanded')
  view.rerender(<WorkPerspective {...base} activityDockExpanded={false} />)
  expectState('collapsed')
  view.rerender(<WorkPerspective {...base} viewer="正文" />)
  expectState('unavailable')
  view.rerender(<WorkPerspective {...base} activityDock={null} />)
  expectState('unavailable')
  view.rerender(<WorkPerspective {...base} />)
  expectState('expanded')
})

it('preserves a folded viewer through delayed hydration, task revisit and remount, but opens for an explicit scoped selection', () => {
  const saved = { viewer: 600, inspector: 400, viewerCollapsed: true, inspectorCollapsed: false, chatCollapsed: false }
  localStorage.setItem('chevoink:work-split-v2:task-a', JSON.stringify(saved))
  const view = render(<WorkPerspective {...props()} viewer={undefined} viewerIdentity={null} />)
  view.rerender(<WorkPerspective {...props()} />)
  const folded = () => view.container.querySelector('[data-studio-panel="workViewer"]')?.getAttribute('aria-hidden')
  expect(folded()).toBe('true')
  view.rerender(<WorkPerspective {...props('task-b')} />)
  act(() => openWorkDocument('task-a'))
  view.rerender(<WorkPerspective {...props()} viewerIdentity="chapter-2" />)
  expect(folded()).toBe('true')
  expect(JSON.parse(localStorage.getItem('chevoink:work-split-v2:task-a')!).viewerCollapsed).toBe(true)
  act(() => openWorkDocument('task-a'))
  expect(folded()).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: '展开对话' }))
  view.unmount()
  const reopened = render(<WorkPerspective {...props()} viewer={undefined} viewerIdentity={null} />)
  reopened.rerender(<WorkPerspective {...props()} />)
  expect(reopened.container.querySelector('[data-studio-panel="workViewer"]')?.getAttribute('aria-hidden')).toBe('true')
})

it('keeps the viewer folded when opening the inspector rail and drops outgoing viewer content on a scope change', () => {
  localStorage.setItem('chevoink:work-split-v2:task-a', JSON.stringify({ viewer: 600, inspector: 400, viewerCollapsed: true, inspectorCollapsed: true, chatCollapsed: false }))
  const view = render(<WorkPerspective {...props()} viewer={<p>上一作品正文</p>} />)
  const panel = () => view.container.querySelector('[data-studio-panel="workViewer"]')
  fireEvent.click(screen.getByRole('button', { name: '展开检查区' }))
  expect(panel()?.getAttribute('aria-hidden')).toBe('true')
  expect(panel()?.textContent).toBe('上一作品正文')
  view.rerender(<WorkPerspective {...props('task-b')} viewer={undefined} />)
  expect(panel()?.textContent).toBe('')
  view.rerender(<WorkPerspective {...props('task-b')} viewer={<p>当前作品正文</p>} />)
  expect(panel()?.textContent).toBe('当前作品正文')
})
it('restores A/B/A widths and explicit collapsed flags, including remount', () => {
  localStorage.setItem('chevoink:work-split-v2:task-a', JSON.stringify({ viewer: 260, inspector: 220, viewerCollapsed: true, inspectorCollapsed: true, chatCollapsed: false }))
  localStorage.setItem('chevoink:work-split-v2:task-b', JSON.stringify({ viewer: 380, inspector: 240, viewerCollapsed: false, inspectorCollapsed: false, chatCollapsed: false }))
  const view = render(<WorkPerspective {...props()} />)
  expect(screen.getByRole('button', { name: '展开检查区' })).toBeTruthy()
  view.rerender(<WorkPerspective {...props('task-b')} />)
  act(() => vi.advanceTimersByTime(400))
  expect(view.container.querySelector<HTMLElement>('[data-studio-panel="workViewer"]')?.style.width).toBe('380px')
  view.rerender(<WorkPerspective {...props()} />)
  expect(view.container.querySelector('[data-studio-panel="workViewer"]')?.getAttribute('aria-hidden')).toBe('true')
  expect(screen.getByRole('button', { name: '展开检查区' })).toBeTruthy()
  view.unmount()
  render(<WorkPerspective {...props()} />)
  expect(screen.getByRole('button', { name: '展开检查区' })).toBeTruthy()
})
it('reopens the viewer on a same-drag reversal without replacing the draft input', () => {
  const view = render(<WorkPerspective {...props()} />)
  const root = view.container.querySelector('[data-studio-layout]')!
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '不会丢失的附件旁草稿' } })
  fireEvent.pointerDown(screen.getByRole('separator', { name: '调整查看器与对话宽度' }), { button: 0, clientX: 600 })
  const viewer = view.container.querySelector<HTMLElement>('[data-studio-panel="workViewer"]')!
  move(root, 980)
  expect(viewer.style.width).toBe('220px')
  expect(viewer.getAttribute('aria-hidden')).toBe('false')
  move(root, 1065)
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  expect(view.container.querySelector<HTMLElement>('[data-studio-panel="workInspector"]')?.style.width).toBe('399px')
  expect(screen.getByRole('button', { name: '收起检查区' })).toBeTruthy()
  expect(root.getAttribute('data-activity-dock')).toBe('hidden')
  expect(root.getAttribute('data-dragging')).toBe('true')
  move(root, 1114)
  expect(view.container.querySelector<HTMLElement>('[data-studio-panel="workInspector"]')?.style.width).toBe('350px')
  move(root, 1104)
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  move(root, 1084)
  expect(viewer.getAttribute('aria-hidden')).toBe('false')
  expect(root.getAttribute('data-dragging')).toBe('true')
  expect(screen.getByRole('textbox')).toBe(input)
  expect((input as HTMLInputElement).value).toBe('不会丢失的附件旁草稿')
  fireEvent.pointerUp(root, { clientX: 1084 })
  expect(document.documentElement.dataset.studioResizing).toBeUndefined()
})
it('uses the release position when a fast viewer drag crosses both fold thresholds before the next frame', () => {
  const view = render(<WorkPerspective {...props()} />)
  const root = view.container.querySelector('[data-studio-layout]')!
  fireEvent.pointerDown(screen.getByRole('separator', { name: '调整查看器与对话宽度' }), { button: 0, clientX: 600 })
  fireEvent.pointerMove(root, { clientX: 1000 })
  fireEvent.pointerUp(root, { clientX: 1596 })
  expect(screen.getByRole('button', { name: '展开检查区' })).toBeTruthy()
  expect(view.container.querySelector('[data-studio-panel="workViewer"]')?.getAttribute('aria-hidden')).toBe('true')
  expect(root.getAttribute('data-dragging')).toBe('false')
})
it('folds and restores the conversation on a same-drag reversal from the viewer right seam', () => {
  const view = render(<WorkPerspective {...props()} />)
  const root = view.container.querySelector('[data-studio-layout]')!
  const viewer = view.container.querySelector('[data-studio-panel="workViewer"]')!
  const inspector = view.container.querySelector<HTMLElement>('[data-studio-panel="workInspector"]')!
  fireEvent.pointerDown(screen.getByRole('separator', { name: '调整检查区宽度' }), { button: 0, clientX: 1200 })
  move(root, 820)
  expect((viewer as HTMLElement).style.width).toBe('220px')
  expect(viewer.getAttribute('aria-hidden')).toBe('false')
  move(root, 735)
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  expect(inspector.style.width).toBe('780px')
  expect(screen.getByRole('button', { name: '收起检查区' })).toBeTruthy()
  move(root, 565)
  expect(inspector.style.width).toBe('950px')
  move(root, 90)
  expect(root.getAttribute('data-chat-collapsed')).toBe('true')
  move(root, 210)
  expect(root.getAttribute('data-chat-collapsed')).toBe('false')
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  expect(root.getAttribute('data-dragging')).toBe('true')
  fireEvent.pointerUp(root, { clientX: 210 })
})
it('keeps keyboard focus on the remaining seam when the right seam folds the viewer', () => {
  const view = render(<WorkPerspective {...props()} viewerWidth={240} />)
  const right = screen.getByRole('separator', { name: '调整检查区宽度' })
  right.focus()
  fireEvent.keyDown(right, { key: 'ArrowLeft' })
  expect(view.container.querySelector('[data-studio-panel="workViewer"]')?.getAttribute('aria-hidden')).toBe('true')
  expect(document.activeElement).toBe(screen.getByRole('separator', { name: '调整对话与右侧栏宽度' }))
  expect(screen.getByRole('button', { name: '收起检查区' })).toBeTruthy()
})
it('resets folded conversation on task change and releases a pending gesture on blur', () => {
  const view = render(<WorkPerspective {...props()} />)
  const root = view.container.querySelector('[data-studio-layout]')!
  fireEvent.keyDown(screen.getByRole('separator', { name: '调整查看器与对话宽度' }), { key: 'Home' })
  expect(root.getAttribute('data-chat-collapsed')).toBe('true')
  view.rerender(<WorkPerspective {...props('task-b')} />)
  expect(root.getAttribute('data-chat-collapsed')).toBe('false')
  fireEvent.pointerDown(screen.getByRole('separator', { name: '调整查看器与对话宽度' }), { button: 0, clientX: 600 })
  fireEvent(window, new Event('blur'))
  expect(root.getAttribute('data-dragging')).toBe('false')
  expect(document.documentElement.dataset.studioResizing).toBeUndefined()
})
it.each(['viewer', 'inspector', 'both'] as const)('restores the same conversation when %s closes while chat is folded', pane => {
  const view = render(<WorkPerspective {...props()} />)
  const input = screen.getByRole('textbox')
  fireEvent.keyDown(screen.getByRole('separator', { name: '调整查看器与对话宽度' }), { key: 'Home' })
  expect(screen.getByText('浮动输入')).toBeTruthy()
  if (pane === 'inspector') fireEvent.click(screen.getByRole('button', { name: '收起检查区' }))
  else view.rerender(<WorkPerspective {...props()} viewer={undefined} viewerIdentity={null} rightOpen={pane !== 'both'} />)
  expect(screen.getByText('完整会话')).toBeTruthy()
  expect(screen.getByRole('textbox')).toBe(input)
})
it('folds the conversation on a fresh inspector drag while leaving the viewer closed', () => {
  const view = render(<WorkPerspective {...props()} />)
  const root = view.container.querySelector('[data-studio-layout]')!
  const viewer = view.container.querySelector('[data-studio-panel="workViewer"]')!
  const handle = screen.getByRole('separator', { name: '调整查看器与对话宽度' })
  fireEvent.pointerDown(handle, { button: 0, clientX: 600 })
  move(root, 1065)
  fireEvent.pointerUp(root, { clientX: 1065 })
  fireEvent.pointerDown(handle, { button: 0, clientX: 1200 })
  move(root, 1170)
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  expect(view.container.querySelector<HTMLElement>('[data-studio-panel="workInspector"]')?.style.width).toBe('429px')
  move(root, 250)
  expect(root.getAttribute('data-chat-collapsed')).toBe('true')
  expect(screen.getByText('rail').getAttribute('aria-hidden')).toBe('true')
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  fireEvent.pointerUp(root, { clientX: 250 })
  fireEvent.pointerDown(handle, { button: 0, clientX: 4 })
  move(root, 125)
  expect(root.getAttribute('data-chat-collapsed')).toBe('false')
  expect(viewer.getAttribute('aria-hidden')).toBe('true')
  fireEvent.pointerUp(root, { clientX: 125 })
  act(() => openWorkDocument('task-a'))
  expect(viewer.getAttribute('aria-hidden')).toBe('false')
})

it('folds chat before the task list and reverses both with one held pointer',()=>{
  const change=vi.fn()
  const view=render(<div className="studio-workspace">
    <aside data-workspace-sidebar="open" />
    <WorkPerspective {...props()} viewer={undefined} sidebarOpen onSidebarChange={change}/>
  </div>)
  const sidebar=view.container.querySelector<HTMLElement>('[data-workspace-sidebar]')!
  const root=view.container.querySelector<HTMLElement>('[data-studio-layout]')!
  const rect=root.getBoundingClientRect()
  root.getBoundingClientRect=()=>({...rect,left:332,right:1932})
  sidebar.getBoundingClientRect=()=>({...rect,width:280})
  fireEvent.pointerDown(screen.getByRole('separator',{name:'调整对话与右侧栏宽度'}),{button:0,clientX:1532})
  move(root,610)
  expect(root.dataset.chatCollapsed).toBe('true')
  move(root,300)
  expect(change).not.toHaveBeenCalled()
  move(root,248)
  expect(change).toHaveBeenLastCalledWith(false)
  move(root,100)
  act(()=>vi.advanceTimersByTime(1500))
  move(root,112)
  expect(change.mock.calls).toEqual([[false],[true]])
  expect(root.dataset.chatCollapsed).toBe('true')
  move(root,180)
  expect(root.dataset.chatCollapsed).toBe('false')
  expect(root.dataset.dragging).toBe('true')
  fireEvent.pointerUp(root,{clientX:180})
})
