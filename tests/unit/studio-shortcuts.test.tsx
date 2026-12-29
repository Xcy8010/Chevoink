// @vitest-environment jsdom
import { useDictationShortcut } from '../../src/features/studio/use-dictation-shortcut'
import { sidebarGesture } from '../../src/features/studio/sidebar-gesture'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import StudioShortcutSettings from '../../src/features/studio/components/StudioShortcutSettings'
import { commandIds, globalCommandIds, commands, shortcutChord, canDispatch, shortcutConflict } from '../../src/features/studio/studio-shortcuts'

afterEach(()=>{ cleanup(); localStorage.clear() })
const button=(name:string)=>screen.getByRole('button',{name})

function Dictation({listen=false}:{listen?:boolean}) {
  const props=useDictationShortcut(listen)
  return <div className="composer"><textarea/><button {...props} onClick={e=>{e.currentTarget.textContent+='!' }}>听写</button></div>
}

it('limits the mobile editor to dictation, updates the focused surface and ignores IME and repeated events',()=>{
  render(<><StudioShortcutSettings voiceOnly/><Dictation/><Dictation/></>)
  expect(screen.queryByText('发送消息')).toBeNull()
  const targets=screen.getAllByText('听写',{selector:'button'})
  const area=screen.getAllByRole('textbox')[0]
  const chord={key:'d',code:'KeyD',ctrlKey:true,shiftKey:true}
  fireEvent.keyDown(window,chord)
  fireEvent.keyDown(area,{...chord,repeat:true})
  fireEvent.keyDown(area,{...chord,isComposing:true})
  fireEvent.keyDown(area,{...chord,keyCode:229})
  expect(targets[0].textContent).toBe('听写')
  fireEvent.keyDown(area,chord)
  expect(targets[0].textContent).toBe('听写!')
  expect(targets[1].textContent).toBe('听写')
  fireEvent.click(button('修改听写快捷键'))
  const recorder=screen.getByLabelText('录入听写快捷键')
  fireEvent.keyDown(recorder,{key:'k',ctrlKey:true})
  expect(screen.getByRole('alert').textContent).toContain('搜索作品和任务')
  fireEvent.keyDown(recorder,{key:'j',ctrlKey:true,shiftKey:true})
  expect(targets[0].title).toBe('听写 Ctrl+Shift+J')
  fireEvent.keyDown(area,chord)
  expect(targets[0].textContent).toBe('听写!')
  fireEvent.keyDown(area,{key:'j',ctrlKey:true,shiftKey:true})
  expect(targets[0].textContent).toBe('听写!!')
})
it('only binds modified keys and ignores input composition, modal dialogs and repeats',()=>{
  const ctrl=new KeyboardEvent('keydown',{ctrlKey:true,key:'k'})
  expect(shortcutChord(ctrl)).toBe('Ctrl+K')
  expect(shortcutChord(new KeyboardEvent('keydown',{metaKey:true,key:'k'}))).toBe('Ctrl+K')
  expect(shortcutChord(new KeyboardEvent('keydown',{key:'k'}))).toBe('')
  expect(shortcutChord(new KeyboardEvent('keydown',{ctrlKey:true,isComposing:true,key:'k'}))).toBe('')
  expect(canDispatch(new KeyboardEvent('keydown',{repeat:true}))).toBe(false)
  expect(canDispatch(ctrl)).toBe(true)
  render(<div aria-modal="true"/>)
  expect(canDispatch(ctrl)).toBe(false)
  const bound = globalCommandIds.map(id=>commands[id][2]).filter(Boolean)
  expect(new Set(bound).size).toBe(bound.length)
})

it('records per-command changes, flags conflicts and persists removals and reset',()=>{
  const {unmount}=render(<StudioShortcutSettings/>)
  fireEvent.click(button('修改封面工坊快捷键'))
  const recorder=screen.getByLabelText('录入封面工坊快捷键')
  fireEvent.keyDown(recorder,{ctrlKey:true,key:'k'})
  expect(screen.getByRole('alert').textContent).toContain('搜索作品和任务')
  fireEvent.keyDown(recorder,{ctrlKey:true,altKey:true,key:'g'})
  fireEvent.click(button('移除一键导出快捷键'))
  fireEvent.change(screen.getByLabelText('发送消息'),{target:{value:'mod'}})
  unmount()
  render(<StudioShortcutSettings/>)
  expect(button('修改封面工坊快捷键').textContent).toBe('Ctrl+Alt+G')
  expect(button('修改一键导出快捷键').textContent).toBe('未分配')
  expect((screen.getByLabelText('发送消息') as HTMLSelectElement).value).toBe('mod')
  fireEvent.click(button('全部重置为默认值'))
  expect(button('修改封面工坊快捷键').textContent).toBe('Ctrl+Alt+F')
  expect(button('修改一键导出快捷键').textContent).toBe('Ctrl+Alt+E')
})

it('reopens at the point of reversal after dragging beyond the fold threshold and holding',()=>{
  const open = sidebarGesture(300)
  expect([480,330,300,260,100,100,100,102,108,111,205,307,306,300,296,305].map(open))
    .toEqual([true,true,false,false,false,false,false,false,true,true,true,true,true,false,false,true])
})
it('all top menu operations have default chords except document pickers and help',()=>{
  expect(commandIds.filter(id=>!commands[id][2])).toEqual(['chapters','plans','suggestion','bug','docs'])
})

it('registers contextual review and authorization commands, checks conflicts and restores defaults',()=>{
  render(<StudioShortcutSettings/>)
  fireEvent.click(button('修改下一处变更快捷键'))
  fireEvent.keyDown(screen.getByLabelText('录入下一处变更快捷键'),{ctrlKey:true,key:'ArrowUp'})
  expect(screen.getByRole('alert').textContent).toContain('上一处变更')
  fireEvent.keyDown(screen.getByLabelText('录入下一处变更快捷键'),{altKey:true,key:'j'})
  expect(button('修改下一处变更快捷键').textContent).toBe('Alt+J')
  fireEvent.click(button('移除下一处变更快捷键'))
  expect(button('修改下一处变更快捷键').textContent).toBe('未分配')
  fireEvent.click(button('恢复下一处变更默认快捷键'))
  expect(button('修改下一处变更快捷键').textContent).toBe('Ctrl+↓')
  expect(shortcutConflict('replaceApprove','Ctrl+Enter',id=>commands[id][2])).toBeUndefined()
  expect(commandIds.filter(id=>id.startsWith('review'))).toHaveLength(8)
  expect(commandIds.filter(id=>id.startsWith('permission')||id.startsWith('replace'))).toHaveLength(6)
})
