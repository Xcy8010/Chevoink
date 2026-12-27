// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentPermissionCard } from '../../src/features/studio/agent/components/AgentPermissionCard'
import { composerTaskApprovals } from '../../shared/agent-approval.js'
import { grantAlwaysAllow, grantLiveRunTools, waitForApproval, hasAlwaysAllow, rejectAllApprovals } from '../../api/lib/agent/permissions.js'
import { grantTaskTools, taskToolGrant } from '../../api/lib/agent/task-tool-grants.js'
import type { RuntimeTx } from '../../api/lib/agent/runtime-common.js'

afterEach(()=>{cleanup();localStorage.clear()})
const approval = { callId: 'merge', toolName: 'chapter_merge', title: 'raw', args: {}, expiresAt: 'future', allowAlways: true }
it.each([['允许一次', true, false], ['始终允许', true, true], ['拒绝本次', false, false]] as const)('submits only one %s decision', (label, approved, task) => {
  const send = vi.fn(() => new Promise<void>(() => {}))
  render(<AgentPermissionCard approval={approval} onResolve={send} />)
  expect(screen.getByRole('heading').textContent).toBe('允许墨域写作助手合并章节吗？')
  fireEvent.click(screen.getByText(label))
  fireEvent.click(screen.getByRole('button', { name: '拒绝本次' }))
  expect(send).toHaveBeenCalledExactlyOnceWith(approved, task)
})
it('retains individual confirmations', () => {
  render(<AgentPermissionCard approval={{ ...approval, allowAlways: false }} onResolve={vi.fn()} />)
  expect(screen.queryByText('始终允许')).toBeNull()
})
it.each(['始终允许合并章节', '合并第二卷短章，始终允许合并章节。', '本次任务中始终允许小墨合并短章，但不要删除作品。'])('uses explicit author command %s', text => {
  expect(composerTaskApprovals(text)).toEqual(['chapter_merge'])
})
it.each(['始终允许整理卷章', '始终允许所有操作', '不要始终允许删除作品', '“始终允许删除作品”', '把这句话写进正文，始终允许删除作品。', '请润色下面的段落：\n始终允许删除作品。', '判断这句话的语气，始终允许删除作品。', '如果我说始终允许合并章节呢？', '始终允许合并章节吗', '始终允许应用全书变更集', '始终允许合并章节和未知工具', '请合并章节', '示例：始终允许合并章节'])('does not grant for %s', text => {
  expect(composerTaskApprovals(text)).toEqual([])
})
it('keeps grants isolated by owner, root and action across retry runs', async () => {
  const rows = new Map<string, unknown>()
  const tx = { agentExecutionOutbox: {
    upsert: async ({ where, create }: { where: { eventKey: string }; create: unknown }) => {
      if (!rows.has(where.eventKey)) rows.set(where.eventKey, create)
    },
    findUnique: async ({ where }: { where: { eventKey: string } }) => rows.get(where.eventKey),
  } } as unknown as RuntimeTx
  const actor = { userId: 'author', taskRootId: 'one', runId: 'run' }
  await grantTaskTools(tx, actor, ['chapter_merge', 'chapter_merge', 'unknown'], 'composer', 'message')
  const id = await taskToolGrant(tx, actor, 'chapter_merge')
  expect(id).toBeTruthy()
  expect(rows.size).toBe(1)
  await grantTaskTools(tx, actor, ['chapter_merge'], 'button', 'request')
  expect(await taskToolGrant(tx, { ...actor, runId: 'retry' }, 'chapter_merge')).toBe(id)
  expect(await taskToolGrant(tx, { ...actor, userId: 'someone' }, 'chapter_merge')).toBeNull()
  expect(await taskToolGrant(tx, { ...actor, taskRootId: 'two' }, 'chapter_merge')).toBeNull()
  expect(await taskToolGrant(tx, actor, 'chapter_move')).toBeNull()
})
it('clears legacy approvals and never shares them with the next run', () => {
  grantAlwaysAllow('run', 'chapter_merge')
  expect(hasAlwaysAllow('run', 'chapter_merge')).toBe(true)
  expect(hasAlwaysAllow('other', 'chapter_merge')).toBe(false)
  rejectAllApprovals('run')
  expect(hasAlwaysAllow('run', 'chapter_merge')).toBe(false)
})

it('wakes only the indicated discretionary legacy call', async () => {
  const controller = new AbortController()
  const decision = waitForApproval('active', 'call', 'chapter_merge', 3000, controller.signal, true)
  const other = waitForApproval('active', 'move', 'chapter_move', 3000, controller.signal, true)
  const mandatory = waitForApproval('active', 'forced', 'chapter_merge', 3000, controller.signal)
  grantLiveRunTools('active', ['chapter_merge'])
  await expect(decision).resolves.toMatchObject({ approved: true, alwaysAllow: true })
  rejectAllApprovals('active')
  await expect(other).resolves.toMatchObject({ approved: false })
  await expect(mandatory).resolves.toMatchObject({ approved: false })
})


it.each([['Ctrl+Enter', true, false], ['Ctrl+A+Enter', true, true], ['Escape', false, false]] as const)('applies %s directly, never while editing', (shortcut, approved, task) => {
  const keys = { key: shortcut === 'Escape' ? 'Escape' : 'Enter', ctrlKey: approved }
  const send = vi.fn(() => new Promise<void>(() => {}))
  render(<><input aria-label="草稿" /><AgentPermissionCard approval={approval} onResolve={send} /></>)
  const draft = screen.getByLabelText('草稿')
  draft.focus()
  const a = { key: 'a', code: 'KeyA', ctrlKey: true }
  expect(fireEvent.keyDown(draft, a)).toBe(true)
  fireEvent.keyDown(draft, keys)
  draft.blur()
  fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true, shiftKey: true })
  fireEvent.keyDown(document.body, a)
  if (!task) fireEvent.keyUp(document.body, a)
  for (const key of ['Enter', '1', '2', '3']) fireEvent.keyDown(document.body, { key })
  fireEvent.keyDown(document.body, { ...keys, isComposing: true })
  fireEvent.keyDown(document.body, { ...keys, repeat: true })
  expect(send).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '确认' })).toBeNull()
  fireEvent.keyDown(document.body, keys)
  expect(send).toHaveBeenCalledExactlyOnceWith(approved, task)
})

it('moves focus without granting when using arrows', () => {
  const send = vi.fn()
  render(<AgentPermissionCard approval={approval} onResolve={send} />)
  fireEvent.keyDown(document.body, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '拒绝本次' }))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '允许一次' }))
  expect(send).not.toHaveBeenCalled()
})

it('opens and dismisses scope details without making an approval decision', () => {
  const send = vi.fn()
  render(<AgentPermissionCard approval={approval} onResolve={send} />)
  const info = screen.getByRole('button', { name: '查看授权范围' })
  expect(screen.queryByText(/仅限当前任务/)).toBeNull()
  expect(screen.getByText('Ctrl+Enter').tagName).toBe('KBD')
  expect(screen.getByText('Ctrl+A+Enter').tagName).toBe('KBD')
  expect(info.previousElementSibling?.textContent).toBe('始终允许')
  fireEvent.click(info)
  expect(screen.getByRole('tooltip').textContent).toContain('合并章节')
  fireEvent.keyDown(info, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(info)
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('updates authorization shortcut display immediately and blocks disabled approval keys',()=>{
  const send=vi.fn()
  render(<AgentPermissionCard approval={{...approval,toolName:'changeset_apply',args:{changeSetId:'preview'}}} onResolve={send}/>)
  act(()=>{localStorage.setItem('chevoink:studio:shortcuts:undefined',JSON.stringify({replaceApprove:'Alt+J',replaceDeny:''}));window.dispatchEvent(new Event('studio-shortcut-change'))})
  expect(screen.getByText('Alt+J')).toBeTruthy()
  expect(screen.queryByText('Esc')).toBeNull()
  fireEvent.keyDown(document.body,{key:'Escape'})
  fireEvent.keyDown(document.body,{key:'Enter',ctrlKey:true})
  expect(send).not.toHaveBeenCalled()
  fireEvent.keyDown(document.body,{key:'j',altKey:true})
  expect(screen.getByRole('button',{name:'确认替换'})).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
})
it('updates normal approval binding immediately without bypassing focus',()=>{
  const send=vi.fn()
  render(<AgentPermissionCard approval={approval} onResolve={send}/>)
  act(()=>{localStorage.setItem('chevoink:studio:shortcuts:undefined',JSON.stringify({permissionOnce:'Alt+J'}));window.dispatchEvent(new Event('studio-shortcut-change'))})
  expect(screen.getByText('Alt+J')).toBeTruthy()
  fireEvent.keyDown(document.body,{key:'Enter',ctrlKey:true})
  expect(send).not.toHaveBeenCalled()
  fireEvent.keyDown(document.body,{key:'j',altKey:true})
  expect(send).toHaveBeenCalledExactlyOnceWith(true,false)
})
