// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { InkCustomInstructionsDialog } from '@/features/ink-assistant/InkCustomInstructionsDialog'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { inkApi } from '@/features/ink-assistant/ink-client'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'
import { ToastContext } from '@/components/ui/toast-context'
import { INK_CUSTOM_INSTRUCTIONS_MAX, inkCommand, type InkView } from '../../shared/contracts/ink-assistant'

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
const view: InkView = { version:3, epoch:2, profile:{ name:'小墨',look:'ink' }, silence:null,
  inbox:{epoch:2,received:0,seen:0}, turns:[], assistantMemoryDisabled:true }
const clients: QueryClient[] = []
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','')}})
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open')}})
})
afterEach(() => { cleanup(); for(const client of clients.splice(0)) client.clear(); vi.restoreAllMocks() })
afterAll(() => {
  if(originalShow) Object.defineProperty(HTMLDialogElement.prototype,'showModal',originalShow)
  else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal')
  if(originalClose) Object.defineProperty(HTMLDialogElement.prototype,'close',originalClose)
  else Reflect.deleteProperty(HTMLDialogElement.prototype,'close')
})
function mount(text = '回答自然简洁。', undo?: { text: string; available: boolean }) {
  const client = new QueryClient()
  clients.push(client)
  const close=vi.fn(),refresh=vi.fn(),send=vi.fn()
  const toast={toast:vi.fn(),success:vi.fn(),error:vi.fn(),info:vi.fn(),pinSuccess:vi.fn()}
  const read=vi.spyOn(inkApi,'memories').mockResolvedValue({epoch:2,version:3,items:[],customInstructions:text,customInstructionsUndo:undo})
  const write=vi.spyOn(inkApi,'execute').mockResolvedValue({text:'已保存说明',memoryChanged:true})
  function tree(current:InkView,owner='writer'){
    const ink={owner,identity:current,refresh} as unknown as InkSessionState
    const thread={view:current,send,reconnect:false} as unknown as InkThread
    return <QueryClientProvider client={client}><ToastContext.Provider value={toast}><InkContext.Provider value={ink}>
      <InkCustomInstructionsDialog thread={thread} close={close}/>
    </InkContext.Provider></ToastContext.Provider></QueryClientProvider>
  }
  const ui=render(tree(view))
  return {ui,read,write,close,refresh,send,toast,change:(current:InkView,owner='writer')=>ui.rerender(tree(current,owner))}
}
const editor=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'希望小墨如何协助你？'})
describe('companion custom instructions',()=>{
  it('loads account instructions even while learned memory is disabled, shows the true limit, and writes only on save',async()=>{
    const {write,close,refresh,send}=mount()
    await screen.findByDisplayValue('回答自然简洁。')
    expect(editor().maxLength).toBe(INK_CUSTOM_INSTRUCTIONS_MAX)
    expect(screen.getByText('7 / 4000')).toBeTruthy()
    expect(screen.getByText(/关闭长期记忆/)).toBeTruthy()
    expect(screen.getByRole('button',{name:'保存'}).matches(':disabled')).toBe(true)
    fireEvent.change(editor(),{target:{value:'先给结论。'}})
    expect(write).not.toHaveBeenCalled()
    const save = screen.getByRole('button',{name:'保存'})
    fireEvent.click(save)
    expect(save.matches(':disabled')).toBe(true)
    fireEvent.click(save)
    await waitFor(()=>expect(close).toHaveBeenCalledTimes(1))
    expect(write).toHaveBeenCalledTimes(1)
    expect(inkCommand.parse(write.mock.calls[0][0])).toMatchObject({epoch:2,action:{kind:'customInstructions',text:'先给结论。',version:3}})
    expect(refresh).toHaveBeenCalledWith(true)
    expect(send).not.toHaveBeenCalled()
  })
  it('cancels an unsaved edit and never writes',async()=>{
    const {write,close}=mount()
    await screen.findByDisplayValue('回答自然简洁。')
    fireEvent.change(editor(),{target:{value:'不要保存'}})
    fireEvent.click(screen.getByRole('button',{name:'取消'}))
    expect(close).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
  })
  it('rejects over-limit drafts without dropping text, and permits an explicit empty save to clear',async()=>{
    const {write,close}=mount()
    await screen.findByDisplayValue('回答自然简洁。')
    fireEvent.change(editor(),{target:{value:'字'.repeat(INK_CUSTOM_INSTRUCTIONS_MAX+1)}})
    expect(screen.getByRole('button',{name:'保存'}).matches(':disabled')).toBe(true)
    expect(editor().value.length).toBe(INK_CUSTOM_INSTRUCTIONS_MAX+1)
    fireEvent.change(editor(),{target:{value:''}})
    fireEvent.click(screen.getByRole('button',{name:'保存'}))
    await waitFor(()=>expect(close).toHaveBeenCalledOnce())
    expect(write.mock.calls[0][0].action).toEqual({kind:'customInstructions',text:'',version:3})
  })
  it('preserves editing text on uncertain save and blocks stale account-version writes',async()=>{
    const {write,close,change,toast}=mount()
    await screen.findByDisplayValue('回答自然简洁。')
    write.mockRejectedValueOnce(new Error('network'))
    fireEvent.change(editor(),{target:{value:'保留这个草稿。'}})
    fireEvent.click(screen.getByRole('button',{name:'保存'}))
    await waitFor(()=>expect(toast.error).toHaveBeenCalledWith('还没确认保存结果，编辑内容已保留。'))
    expect(editor().value).toBe('保留这个草稿。')
    expect(close).not.toHaveBeenCalled()
    change({...view,version:4})
    expect(screen.getByRole('button',{name:'保存'}).matches(':disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button',{name:'保存'}))
    expect(write).toHaveBeenCalledTimes(1)
    change({...view,version:4},'different-writer')
    expect(close).toHaveBeenCalledOnce()
  })
})

it('retains the confirmed document and the draft across a settings-only revision and saves the fresh CAS version',async()=>{
  const {read,write,close,change}=mount()
  await screen.findByDisplayValue('回答自然简洁。')
  fireEvent.change(editor(),{target:{value:'继续编辑这份说明。'}})
  let deliver!: (page: {epoch:number;version:number;items:[];customInstructions:string}) => void
  read.mockImplementationOnce(()=>new Promise(resolve=>{deliver=resolve}))
  change({...view,version:4,assistantMemoryDisabled:false})
  await waitFor(()=>expect(deliver).toBeTypeOf('function'))
  expect(editor().value).toBe('继续编辑这份说明。')
  expect(editor().disabled).toBe(false)
  expect(screen.getByRole('button',{name:'保存'}).matches(':disabled')).toBe(true)
  deliver({epoch:2,version:4,items:[],customInstructions:'回答自然简洁。'})
  await waitFor(()=>expect(screen.getByRole('button',{name:'保存'}).matches(':disabled')).toBe(false))
  expect(editor().value).toBe('继续编辑这份说明。')
  fireEvent.click(screen.getByRole('button',{name:'保存'}))
  await waitFor(()=>expect(close).toHaveBeenCalledOnce())
  expect(write.mock.calls[0][0].action).toEqual({kind:'customInstructions',text:'继续编辑这份说明。',version:4})
})

it('offers recovery only for an available automatic snapshot, blocks unsaved edits and reads the real restored version',async()=>{
  const {read,write,close,change,toast}=mount('自动更新后的说明。',{text:'原说明。',available:true})
  await screen.findByDisplayValue('自动更新后的说明。')
  const restore=screen.getByRole('button',{name:'恢复上次'})
  expect(restore.matches(':disabled')).toBe(false)
  fireEvent.change(editor(),{target:{value:'尚未保存的手动稿'}})
  expect(restore.matches(':disabled')).toBe(true)
  fireEvent.click(restore)
  expect(write).not.toHaveBeenCalled()
  expect(editor().value).toBe('尚未保存的手动稿')
  fireEvent.change(editor(),{target:{value:'自动更新后的说明。'}})
  fireEvent.click(restore)
  await waitFor(()=>expect(toast.success).toHaveBeenCalledWith('已恢复上次说明。'))
  expect(close).not.toHaveBeenCalled()
  expect(write.mock.calls[0][0].action).toEqual({kind:'customInstructionsRestore',version:3})
  expect(restore.matches(':disabled')).toBe(true)
  expect(editor().value).toBe('自动更新后的说明。')
  read.mockResolvedValue({epoch:2,version:4,items:[],customInstructions:'原说明。',customInstructionsUndo:{text:'原说明。',available:false}})
  change({...view,version:4})
  await screen.findByDisplayValue('原说明。')
  expect(screen.queryByRole('button',{name:'恢复上次'})).toBeNull()
  expect(editor().disabled).toBe(false)
})
