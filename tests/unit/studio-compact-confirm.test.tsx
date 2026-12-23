// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentPermissionCard } from '../../src/features/studio/agent/components/AgentPermissionCard'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'
import ConfirmDialog from '../../src/features/studio/components/ConfirmDialog'
import DangerConfirmDialog from '../../src/features/studio/components/DangerConfirmDialog'

afterEach(() => { cleanup(); useAgentStore.getState().clearToolNavigationRequest() })
const approval = { approvalId: 'approval', callId: 'replace', toolName: 'changeset_apply', title: 'raw', args: { changeSetId: 'change', selectedPatchIds: ['p1'] }, expiresAt: 'future', allowAlways: true }

it('opens the exact replacement preview with no approval or task-wide grant', () => {
  const resolve = vi.fn()
  render(<AgentPermissionCard approval={approval} onResolve={resolve} />)
  expect(screen.queryByText('始终允许')).toBeNull()
  fireEvent.click(screen.getByRole('button', {name: '查看替换内容'}))
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({ toolName: 'changeset_apply', args: approval.args })
  expect(resolve).not.toHaveBeenCalled()
})

it('direct authorization opens a compact confirmation; x and Escape only dismiss it', () => {
  const resolve = vi.fn()
  render(<AgentPermissionCard approval={approval} onResolve={resolve}/>)
  const direct = screen.getByRole('button', {name: '直接授权替换'})
  fireEvent.click(direct)
  const dialog = screen.getByRole('dialog', {name: '确认替换？'})
  expect(dialog.querySelector('.studio-compact-confirm-panel')).toBeTruthy()
  fireEvent.click(within(dialog).getByLabelText('关闭确认弹窗'))
  expect(resolve).not.toHaveBeenCalled()
  expect(useAgentStore.getState().toolNavigationRequest).toBeNull()
  fireEvent.click(direct)
  fireEvent.keyDown(document, {key: 'Escape'})
  expect(resolve).not.toHaveBeenCalled()
})

it('opens preview from compact confirmation and approves exactly once only after explicit confirmation', () => {
  const resolve = vi.fn(() => new Promise<void>(() => {}))
  render(<AgentPermissionCard approval={approval} onResolve={resolve}/>)
  const direct = screen.getByRole('button', {name: '直接授权替换'})
  fireEvent.click(direct)
  fireEvent.click(within(screen.getByRole('dialog', {name: '确认替换？'})).getByRole('button',{name:'查看替换内容'}))
  expect(resolve).not.toHaveBeenCalled()
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({args: approval.args})
  fireEvent.click(direct)
  const confirm = within(screen.getByRole('dialog', {name: '确认替换？'})).getByRole('button',{name:'确认替换'})
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  expect(resolve).toHaveBeenCalledExactlyOnceWith(true, false)
})

it('explicitly rejects only this replacement and never approves invalid arguments', () => {
  const resolve = vi.fn()
  render(<AgentPermissionCard approval={{...approval, args: {changeSetId: ''}}} onResolve={resolve}/>)
  expect(screen.getByRole('button',{name:'直接授权替换'})).toHaveProperty('disabled',true)
  expect(screen.getByRole('button',{name:'查看替换内容'})).toHaveProperty('disabled',true)
  fireEvent.click(screen.getByRole('button',{name:'拒绝本次替换'}))
  expect(resolve).toHaveBeenCalledExactlyOnceWith(false,false)
})

it.each(['删除章节？','删除计划？','删除任务？'])('uses compact high-risk design without icon for %s and preserves cancel', title => {
  const confirm=vi.fn(),cancel=vi.fn()
  render(<ConfirmDialog open title={title} description="确认后将执行此操作。" tone="danger" confirmLabel="删除" onConfirm={confirm} onCancel={cancel}/>)
  const dialog=screen.getByRole('dialog',{name:title})
  expect(dialog.querySelector('.studio-compact-confirm-panel')).toBeTruthy()
  expect(dialog.querySelector('.lucide-triangle-alert')).toBeNull()
  expect(within(dialog).getByRole('button',{name:'删除'}).className).toContain('studio-compact-confirm-danger')
  fireEvent.click(within(dialog).getByRole('button',{name:'取消'}))
  expect(cancel).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

it('keeps the required-text guard and disables every dismissal while a high-risk transaction is busy', () => {
  const confirm=vi.fn(),cancel=vi.fn()
  const view=render(<DangerConfirmDialog open title="删除作品" description="无法恢复。" requiredText="确定删除" confirmLabel="删除作品" onConfirm={confirm} onCancel={cancel}/>)
  const input=screen.getByRole('textbox')
  expect(input).toBe(document.activeElement)
  const button=screen.getByRole('button',{name:'删除作品'})
  expect(button).toHaveProperty('disabled',true)
  fireEvent.change(input,{target:{value:'确定删除'}})
  expect(button).toHaveProperty('disabled',false)
  view.rerender(<DangerConfirmDialog open title="删除作品" description="无法恢复。" requiredText="确定删除" confirmLabel="删除作品" busy onConfirm={confirm} onCancel={cancel}/>)
  fireEvent.click(screen.getByLabelText('关闭确认弹窗'))
  fireEvent.keyDown(document,{key:'Escape'})
  expect(cancel).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it('supports all three displayed shortcuts without approving on Ctrl+Enter or stealing editor keys', () => {
  const resolve = vi.fn()
  render(<><textarea aria-label="稿件"/><AgentPermissionCard approval={approval} onResolve={resolve}/></>)
  expect(screen.getByRole('button',{name:'查看替换内容'}).getAttribute('aria-keyshortcuts')).toBe('Control+Shift+Enter')
  expect(screen.getByRole('button',{name:'直接授权替换'}).getAttribute('aria-keyshortcuts')).toBe('Control+Enter')
  expect(screen.getByRole('button',{name:'拒绝本次替换'}).getAttribute('aria-keyshortcuts')).toBe('Escape')
  const input=screen.getByLabelText('稿件'); input.focus()
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true})
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true,shiftKey:true})
  fireEvent.keyDown(input,{key:'Escape'})
  expect(resolve).not.toHaveBeenCalled()
  expect(useAgentStore.getState().toolNavigationRequest).toBeNull()
  const view=screen.getByRole('button',{name:'查看替换内容'}); view.focus()
  fireEvent.keyDown(view,{key:'Enter',ctrlKey:true,shiftKey:true,isComposing:true})
  fireEvent.keyDown(view,{key:'Enter',ctrlKey:true,repeat:true})
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.keyDown(view,{key:'Enter',ctrlKey:true,shiftKey:true})
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({args:approval.args})
  fireEvent.keyDown(view,{key:'Enter',ctrlKey:true})
  const dialog=screen.getByRole('dialog',{name:'确认替换？'})
  expect(resolve).not.toHaveBeenCalled()
  fireEvent.keyDown(within(dialog).getByRole('button',{name:'确认替换'}),{key:'Escape'})
  expect(resolve).not.toHaveBeenCalled()
})

it('Esc rejects only the focused inline approval; other modal shortcuts never reject or approve it', () => {
  const resolve = vi.fn()
  const view=render(<><AgentPermissionCard approval={approval} onResolve={resolve}/><div role="dialog" aria-modal="true"><button>其他弹窗</button></div></>)
  const other=screen.getByRole('button',{name:'其他弹窗'}); other.focus()
  fireEvent.keyDown(other,{key:'Escape'})
  expect(resolve).not.toHaveBeenCalled()
  view.rerender(<AgentPermissionCard approval={approval} onResolve={resolve}/>)
  const reject=screen.getByRole('button',{name:'拒绝本次替换'}); reject.focus()
  fireEvent.keyDown(reject,{key:'Escape'})
  expect(resolve).toHaveBeenCalledExactlyOnceWith(false,false)
})
