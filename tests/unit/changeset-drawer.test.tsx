// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet, StudioPayload } from '../../shared/contracts/index.js'
import ChangeSetDrawer from '../../src/features/studio/components/ChangeSetDrawer'
import { applyChangeSet, getChangeSet, rollbackChangeSet } from '../../src/features/studio/api'

vi.mock('../../src/features/studio/api', () => ({ applyChangeSet: vi.fn(), getChangeSet: vi.fn(), rollbackChangeSet: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const set = (status: ChangeSet['status'] = 'draft', novelId = 'book'): ChangeSet => ({
  id: 'private-set', novelId, taskSpecId: 'private-spec', status, baseRevision: 2,
  createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), validations: [],
  patches: [{
    id:'first', targetType:'chapter', targetId:'chapter-1', field:'content', expectedRevision: 2, beforeHash:'private-hash',
    before:'陆子安看见陆子安离开。\n下一段保留。', after:'陆景行看见陆景行离开。\n下一段保留。', reason:'synthetic', selected:true,
  }, {
    id:'second', targetType:'chapter', targetId:'chapter-2', field:'title', expectedRevision: 2, beforeHash:'private-hash',
    before:'旧标题', after:'新标题', reason:'synthetic', selected:true,
  }],
})
const chapters = [{ id:'chapter-1',title:'第一章' },{ id:'chapter-2',title:'第二章' }] as StudioPayload['chapters']

function open(changeSet = set(), requestedPatchIds?: string[]) {
  const client = new QueryClient({ defaultOptions:{ queries:{ retry:false, staleTime: Infinity }, mutations:{ retry:false } } })
  vi.mocked(getChangeSet).mockResolvedValue(changeSet)
  client.setQueryData(['changeset',changeSet.id],changeSet)
  const onClose = vi.fn(), onChanged = vi.fn()
  const view = render(<QueryClientProvider client={client}><ChangeSetDrawer novelId="book" changeSetId={changeSet.id} requestedPatchIds={requestedPatchIds} chapters={chapters} onClose={onClose} onChanged={onChanged}/></QueryClientProvider>)
  return { client, onClose, onChanged, ...view }
}

describe('plain global modification confirmation', () => {
  it('shows only exact repeated changed spans, full content, and submits the retained selected IDs', async () => {
    const { client } = open()
    await waitFor(() => expect((screen.getByRole('button',{ name:'确认修改 2 项' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByText(/private-set|private-spec|private-hash|原子|字段补丁/)).toBeNull()
    expect(screen.getAllByLabelText('移除').filter(el => el.textContent === '子安' && !el.closest('details'))).toHaveLength(2)
    expect(screen.getAllByLabelText('新增').filter(el => el.textContent === '景行' && !el.closest('details'))).toHaveLength(2)
    expect(screen.getByText('查看完整内容')).toBeTruthy()
    const second = screen.getByRole('checkbox',{ name:/第二章/ })
    fireEvent.click(second)
    const all = screen.getByRole('checkbox',{ name:'全选' }) as HTMLInputElement
    expect(all.indeterminate).toBe(true)
    // An unchanged refresh must not reset the choice.
    client.setQueryData(['changeset','private-set'],{ ...set(),updatedAt:new Date(1).toISOString() })
    await waitFor(() => expect((second as HTMLInputElement).checked).toBe(false))
    vi.mocked(applyChangeSet).mockResolvedValue({ ...set('applied'),patches:[set().patches[0],{ ...set().patches[1],selected:false }] })
    fireEvent.click(screen.getByRole('button',{ name:'确认修改 1 项' }))
    await waitFor(() => expect(applyChangeSet).toHaveBeenCalledWith('private-set',{ selectedPatchIds:['first'] }))
    expect(await screen.findByRole('button',{name:'撤销本次修改'})).toBeTruthy()
  })
  it('binds an explicit pending approval to precisely its requested selection', async () => {
    open(set(), ['second'])
    const first = screen.getByRole('checkbox', { name:/第一章/ }) as HTMLInputElement
    const second = screen.getByRole('checkbox', { name:/第二章/ }) as HTMLInputElement
    expect(first.checked).toBe(false)
    expect(second.checked).toBe(true)
    expect(first.disabled).toBe(true)
    expect(second.disabled).toBe(true)
    vi.mocked(applyChangeSet).mockResolvedValue(set('applied'))
    fireEvent.click(screen.getByRole('button', {name:'确认修改 1 项'}))
    await waitFor(() => expect(applyChangeSet).toHaveBeenCalledWith('private-set', {selectedPatchIds:['second']}))
  })
  it('does not permit changes in a different novel and allows closing', () => {
    const { onClose }=open(set('draft','other'))
    expect(screen.getByText('这份修改不属于当前作品。')).toBeTruthy()
    expect(screen.queryByRole('button',{ name:/确认修改/ })).toBeNull()
    fireEvent.click(screen.getByRole('button',{ name:'关闭全书修改' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(applyChangeSet).not.toHaveBeenCalled()
  })
  it('keeps explicit cancellation and rollback and explains stored conflicts', async () => {
    const conflict = set('conflicted')
    conflict.validations=[{ code:'CHANGESET_HASH_CONFLICT',status:'failed',message:'internal hash details',targetIds:[] }]
    const { onClose }=open(conflict)
    expect(screen.getByText('章节内容已变化，本次无法继续。请重新生成修改预览。')).toBeTruthy()
    expect(screen.queryByText('internal hash details')).toBeNull()
    fireEvent.click(screen.getByRole('button',{ name:'取消' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(applyChangeSet).not.toHaveBeenCalled()
    cleanup()
    open(set('applied'))
    vi.mocked(rollbackChangeSet).mockResolvedValue(set('rolled_back'))
    fireEvent.click(screen.getByRole('button',{name:'撤销本次修改'}))
    await waitFor(() => expect(rollbackChangeSet).toHaveBeenCalledWith('private-set','作者在全书修改窗口中确认撤销'))
  })
})
