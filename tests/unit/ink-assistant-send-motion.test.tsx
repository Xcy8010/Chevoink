// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inkPage, latestIdentity } from '@/features/ink-assistant/ink-situation'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import { bindDrawing, createInkOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'
import type { VoiceInputOptions } from '@/features/studio/agent/hooks/useVoiceInput'
import type { InkAction, InkCommand, InkTurn } from '../../shared/contracts/ink-assistant'

const voice = vi.hoisted(() => ({ state: 'idle', active: false, start: vi.fn(), download: vi.fn(), begin: undefined as VoiceInputOptions['onStart'], accept: (_text: string, _send?: true) => {} }))
vi.mock('@/features/studio/agent/hooks/useVoiceInput', () => ({ useVoiceInput(options: VoiceInputOptions) {
  voice.begin = options.onStart
  voice.accept = options.onTranscript
  return voice
} }))

const turn = (id: string): InkTurn => ({ id, at: new Date().toISOString(), message: id, reply: { text: '' } })
function mount() {
  const send = vi.fn((_action: InkAction) => true)
  function Host() {
    const draft = useInkDraftScope('only', 1)
    const ink = { owner: 'only', binding: { current: null }, draft } as unknown as InkSessionState
    const thread = { view: { epoch: 1 }, send, setNotice: vi.fn() } as unknown as InkThread
    return <InkContext.Provider value={ink}><InkComposer thread={thread} target={() => undefined}
      latest={vi.fn()} processed={vi.fn()}/></InkContext.Provider>
  }
  const ui = render(<Host/>)
  const area = screen.getByRole<HTMLTextAreaElement>('textbox')
  return { send, area, update: () => ui.rerender(<Host/>), type: (value: string) => fireEvent.change(area, { target: { value } }) }
}
function log() {
  const paper = document.createElement('div')
  const viewport = document.createElement('div')
  viewport.append(paper)
  const act = vi.fn()
  const preview = vi.fn().mockReturnValue('data:image/webp;base64,AAAA')
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, { act, preview, photo: vi.fn(), navigate: vi.fn(), end: vi.fn() })
  return { paper, viewport, act, list, preview }
}
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  voice.state = 'idle'
  voice.active = false
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('assistant send lifecycle', () => {
  it('keeps a renamed companion through late cross-window reads without undoing seen messages', () => {
    const before = { epoch: 1, version: 3, profile: { name: '小墨', look: 'ink' as const }, inbox: { epoch: 1, received: 4, seen: 4 } }
    const renamed = { ...before, version: 4, profile: { ...before.profile, name: 'Nova' }, inbox: { ...before.inbox, seen: 3 } }
    for (const state of [latestIdentity(before, renamed), latestIdentity(renamed, before)]) {
      expect(state.profile?.name).toBe('Nova')
      expect(state.inbox.seen).toBe(4)
    }
    expect(latestIdentity(renamed, { ...before, epoch: 2, version: 0 }).profile?.name).toBe('小墨')
    expect(inkPage('/studio/novel/other', 'appearance', { id: 'chapter' })).toBe('settings')
    expect(inkPage('/studio/novel/other', undefined, { id: 'chapter' })).toBe('editor')
    expect(inkPage('/novel/book/read/chapter')).toBe('reading')
  })

  it('only launches the just-sent bubble and keeps both identities through quick receipts and history paging', () => {
    const { list, paper, viewport } = log()
    const append = (id: string, rows: InkTurn[]) => {
      const animate = prepareArrival(paper, viewport, id)
      list.render(rows)
      const node = list.find(id)!
      node.animate = vi.fn(() => ({} as Animation))
      animate()
      return node
    }
    const rows = [turn('old'), turn('a')]
    const first = append('a', rows)
    const next = append('b', [...rows, turn('b')])
    expect(first.animate).toHaveBeenCalledOnce()
    expect(next.animate).toHaveBeenCalledOnce()
    expect(list.find('old')?.classList.contains('ink-sending')).toBe(false)
    const animate = prepareArrival(paper, viewport)
    list.render([turn('older'), ...rows, turn('b')])
    animate()
    expect(list.find('a')).toBe(first)
    expect(list.find('b')).toBe(next)
    expect(next.animate).toHaveBeenCalledOnce()
    list.dispose()
  })
  it('keeps a local WebP until the server image is ready, never loading a remote preview or replaying documents', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const { list, preview } = log()
    const doc = { ...turn('doc'), attachmentNames: ['正文.md'] }
    list.render([doc, turn('pic')], new Set(['doc', 'pic']))
    const node = list.find('pic')!
    const image = node.querySelector('img')
    expect(image?.getAttribute('src')).toMatch(/^data:image\/webp;/)
    const label = list.find('doc')
    list.render([{ ...doc }, { ...turn('pic'), image: '/api/ink-assistant/uploads/test' }])
    expect(list.find('doc')).toBe(label)
    expect(list.find('pic')).toBe(node)
    expect(node.querySelector('img')).toBe(image)
    preview.mockReturnValue('https://invalid.example/picture')
    list.render([turn('url')], 'url')
    expect(list.find('url')?.querySelector('img')).toBeNull()
    list.dispose()
  })
  it('preserves media-only rows as previews become server receipts', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const { list, preview } = log()
    preview.mockImplementation(id => id === 'pic' ? 'data:image/webp;base64,AAAA' : undefined)
    const doc = { ...turn('doc'), message:'', attachmentNames:['提纲.md'] }
    const pic = { ...turn('pic'), message:'' }
    list.render([doc,pic], new Set(['doc','pic']))
    const node = list.find('pic')!
    const documentRow = list.find('doc')!
    expect(node.querySelector('img')).toBeTruthy()
    expect(documentRow.textContent).toContain('提纲.md')
    list.render([{...doc}, {...pic,image:'/api/ink-assistant/uploads/test'}])
    expect(list.find('pic')).toBe(node)
    expect(list.find('doc')).toBe(documentRow)
    list.dispose()
  })

  it('preserves a backwards selection and final newline through enlargement, dictation and undo', () => {
    const { area, type, send } = mount()
    type('甲文😊乙\n')
    area.focus()
    area.setSelectionRange(1,4,'backward')
    const selection = () => [area.selectionStart,area.selectionEnd,area.selectionDirection]
    fireEvent.click(screen.getByRole('button', { name:'展开输入框' }))
    expect(selection()).toEqual([1,4,'backward'])
    fireEvent.keyDown(area, {key:'Escape'})
    expect(screen.getByRole('button', { name:'展开输入框' })).toBeTruthy()
    voice.begin?.()
    act(() => voice.accept('转写'))
    expect(area.value).toBe('甲转写乙\n')
    expect(area.selectionStart).toBe(3)
    fireEvent.keyDown(area, {key:'z',ctrlKey:true})
    expect(area.value).toBe('甲文😊乙\n')
    expect(selection()).toEqual([1,4,'backward'])
    fireEvent.keyDown(area, {key:'z',ctrlKey:true,shiftKey:true})
    expect(area.value).toBe('甲转写乙\n')
    fireEvent.keyDown(area, {key:'Enter',shiftKey:true})
    expect(send).not.toHaveBeenCalled()
    type('   \n\n')
    fireEvent.keyDown(area, {key:'Enter'})
    expect(send).not.toHaveBeenCalled()
    type('短句')
    expect(screen.queryByRole('button', {name:'展开输入框'})).toBeNull()
  })

  it('drops a stale recording if the shared draft changed during transcription', () => {
    const { area, type, send } = mount()
    type('录音前')
    voice.begin?.()
    type('另一窗口写入')
    act(() => voice.accept('转写结果',true))
    expect(area.value).toBe('另一窗口写入')
    expect(send).not.toHaveBeenCalled()
  })
  it('keeps spoken drafts undoable and submits only when explicitly requested', () => {
    const { area, type, send } = mount()
    type('已有')
    act(() => voice.accept('追加'))
    fireEvent.keyDown(area, {key:'z',ctrlKey:true})
    expect(area.value).toBe('已有')
    expect(send).not.toHaveBeenCalled()
    act(() => voice.accept('指令',true))
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({text:'已有指令'}))
  })

  it('keeps IME candidates, ignores repeats and does not overwrite the next draft', () => {
    const { area, send, type, update } = mount()
    type('第一条')
    fireEvent.compositionStart(area)
    fireEvent.keyDown(area, { key: 'Enter' })
    fireEvent.compositionEnd(area)
    fireEvent.keyDown(area, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(area, { key: 'Enter', repeat: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(area.value).toBe('')
    type('第二条')
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    type('下一条')
    update()
    expect(area.value).toBe('下一条')
    expect(send.mock.calls.map(([action]) => 'text' in action && action.text)).toEqual(['第一条', '第二条'])
  })
  it('waits for intentional voice-pack download and appends transcription without submitting', () => {
    const { area, send, type, update } = mount()
    type('原稿')
    fireEvent.click(screen.getByRole('button', { name: '语音输入' }))
    voice.state = 'needs-download'
    voice.active = true
    update()
    expect(voice.download).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '下载设备端语音包' }))
    expect(voice.download).toHaveBeenCalledOnce()
    voice.state = 'idle'
    voice.active = false
    act(() => voice.accept('转写'))
    expect(area.value).toBe('原稿转写')
    expect(document.activeElement).toBe(area)
    expect(send).not.toHaveBeenCalled()
  })
  it('keeps independent action cards bound to the visible id even after later messages', () => {
    const { list, act, paper } = log()
    const rows = ['one', 'two'].map(id => ({ ...turn(id), resultOf: 'other', reply: {
      text: '', component: { kind: 'action' as const, label: '操作' + id, detail: '<x>' + id },
    } }))
    list.render([...rows, turn('later')])
    expect(paper.textContent).toContain('<x>one')
    expect(paper.querySelector('x')).toBeNull()
    const buttons = paper.querySelectorAll('button')
    buttons[0].click()
    buttons[3].click()
    expect(act.mock.calls).toEqual([[{ kind: 'actionConfirm', offerId: 'one' }], [{ kind: 'actionCancel', offerId: 'two' }]])
    list.dispose()
  })
  it('only forwards known pending drawing context, independent of language', () => {
    const box = createInkOutbox('me', 1)
    for (const text of ['画一张猫咪', '查一下会员']) {
      const command: InkCommand = { id: crypto.randomUUID(), epoch: 1, action: { kind: 'chat', text } }
      box.start({ command }, false)
      expect(box.read().slots.get(command.id)?.turn.drawing).toBeUndefined()
      const root = crypto.randomUUID()
      bindDrawing(command, [{ ...turn(root), pending: true, drawing: { root, rank: 1 } }])
      expect(command.action).toMatchObject({ drawing: { root } })
    }
  })
})
