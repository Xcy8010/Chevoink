import { afterEach, expect, it, vi } from 'vitest'
import { createPlanReviewActions } from '../../src/features/studio/components/plan-review-actions'

const expectedVersion = {expectedPlanHash:"observed-hash",expectedTitle:"New",expectedUpdatedAt:"2026-12-24T00:00:00.000Z"}
const mocks = vi.hoisted(() => ({ update: vi.fn(), accept: vi.fn() }))
vi.mock('../../src/features/studio/api', () => ({ updateNovelPlanFile: mocks.update }))
vi.mock('../../src/features/studio/agent/agentStore', () => ({
  useAgentStore: { getState: () => ({ markWorkspaceActivitiesAccepted: mocks.accept }) },
}))
afterEach(() => vi.resetAllMocks())
function fixture(overrides: Partial<Parameters<typeof createPlanReviewActions>[0]> = {}) {
  const currentVersion = { expectedPlanHash: "observed-hash", expectedTitle: "New", expectedUpdatedAt: "2026-12-24T00:00:00.000Z" }
  const options: Parameters<typeof createPlanReviewActions>[0] = {
    pendingPlanReview: { id: 'review', backendArtifactId: 'server', title: 'New', beforeTitle: 'Old', before: 'before', after: 'after', description: '', createdAt: '' },
    readCurrentPlan: async()=> ({
      id:'server',runId:'run',title:(overrides.pendingPlanReview??options.pendingPlanReview)?.title??'New',
      content:(overrides.pendingPlanReview??options.pendingPlanReview)?.after??'after',createdAt:currentVersion.expectedUpdatedAt,updatedAt:currentVersion.expectedUpdatedAt,
      planHash:currentVersion.expectedPlanHash,orderIndex:1,planKind:'legacy',parentPlanId:null,parentPlanHash:null,target:null,reviewState:'unlinked'
    }),
    pendingPlanReviewBusy: false, setPendingPlanReview: vi.fn(), setPendingPlanReviewBusy: vi.fn(),
    setServerPlanFiles: vi.fn(), setAgentArtifacts: vi.fn(), setSelectedTreeItemId: vi.fn(),
    setChapterSaveState: vi.fn(), setChapterSaveMessage: vi.fn(), setWorkspaceDialog: vi.fn(),
    ...overrides,
  }
  return { options, actions: createPlanReviewActions(options) }
}
it('accepts a manual-only plan without rewriting server content or marking another Agent write', () => {
  const { options, actions } = fixture()
  actions.handleKeepPendingPlanReview()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.accept).not.toHaveBeenCalled()
  expect(options.setPendingPlanReview).toHaveBeenCalledWith(null)
})

it('marks only the accepted plan and its precise Agent receipts, not another pending plan', () => {
  const base = fixture().options.pendingPlanReview!
  const receipts = [{ runId: 'run-one', callId: 'call-one' }, { runId: 'run-two', callId: 'call-two' }]
  const { actions } = fixture({ pendingPlanReview: { ...base, runId: 'run-two', agentReceipts: receipts } })
  actions.handleKeepPendingPlanReview()
  expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ planId: base.backendArtifactId, receipts })
  expect(mocks.update).not.toHaveBeenCalled()
})

it('legacy Agent plan permits only an unambiguous match to its owning run and actual resulting text', () => {
  const base = fixture().options.pendingPlanReview!
  fixture({ pendingPlanReview: { ...base, runId: 'legacy-run' } }).actions.handleKeepPendingPlanReview()
  expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({ planId: base.backendArtifactId, runId: 'legacy-run', reviewAfter: base.after })
})
it.each([null, 'busy'])('does not act on absent or busy review (%s)', async (mode) => {
  const { options, actions } = fixture(mode === null ? { pendingPlanReview: null } : { pendingPlanReviewBusy: true })
  actions.handleKeepPendingPlanReview()
  actions.handleRequestRejectPendingPlanReview()
  actions.handleAcceptPlanReviewHunk(0)
  actions.handleRequestRejectPlanReviewHunk(0)
  await actions.handleRevertPendingPlanReview()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(options.setWorkspaceDialog).not.toHaveBeenCalled()
  expect(options.setPendingPlanReview).not.toHaveBeenCalled()
})
it('confirms before restoring the original full plan', async () => {
  const { options, actions } = fixture()
  actions.handleRequestRejectPendingPlanReview()
  expect(mocks.update).not.toHaveBeenCalled()
  await vi.mocked(options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server', { title: 'Old', content: 'before', ...expectedVersion })
  expect(options.setPendingPlanReview).toHaveBeenCalledWith(null)
  expect(options.setPendingPlanReviewBusy).toHaveBeenLastCalledWith(false)
})
it('removes newly created plans rather than saving an empty body', async () => {
  const setup = fixture()
  const { options, actions } = fixture({ pendingPlanReview: { ...setup.options.pendingPlanReview!, isCreate: true } })
  await actions.handleRevertPendingPlanReview()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server', { saved: false, ...expectedVersion })
  const update = vi.mocked(options.setSelectedTreeItemId).mock.calls[0][0]
  expect(typeof update === 'function' ? update('chapter:x') : update).toBe('chapter:x')
  expect(typeof update === 'function' ? update('plan:x') : update).toBe(null)
})
it('retains pending review after failed server write', async () => {
  mocks.update.mockRejectedValue(new Error('offline'))
  const { options, actions } = fixture()
  await actions.handleRevertPendingPlanReview()
  expect(options.setPendingPlanReview).not.toHaveBeenCalled()
  expect(options.setServerPlanFiles).not.toHaveBeenCalled()
  expect(options.setChapterSaveState).toHaveBeenCalledWith('error')
  expect(options.setPendingPlanReviewBusy).toHaveBeenLastCalledWith(false)
})
it('accepts the final hunk without mutating saved content', () => {
  const { options, actions } = fixture()
  actions.handleAcceptPlanReviewHunk(0)
  expect(options.setPendingPlanReview).toHaveBeenCalledWith(null)
  expect(mocks.update).not.toHaveBeenCalled()
})
it('confirms before rejecting a single hunk', async () => {
  const { options, actions } = fixture()
  actions.handleRequestRejectPlanReviewHunk(0)
  expect(mocks.update).not.toHaveBeenCalled()
  await vi.mocked(options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server', { content: 'before', ...expectedVersion })
  expect(options.setPendingPlanReview).toHaveBeenCalledWith(null)
})


it('rolls back only against the observed plan hash and preserves exact whitespace', async () => {
  mocks.update.mockResolvedValue({ planHash: 'restored-hash' })
  const setup = fixture()
  const { options, actions } = fixture({ savedPlanFiles: [{ id: 'server-server', backendArtifactId: 'server', artifactId: 'local', title: 'New', content: 'after', createdAt: '', planHash: 'observed-hash' }], pendingPlanReview: { ...setup.options.pendingPlanReview!, before: '\nbefore\n' } })
  await actions.handleRevertPendingPlanReview()
  expect(mocks.update).toHaveBeenCalledWith('server', { title: 'Old', content: '\nbefore\n', ...expectedVersion })
  const update = vi.mocked(options.setServerPlanFiles).mock.calls[0][0]
  expect(typeof update === 'function' ? update(options.savedPlanFiles!) : update).toEqual([expect.objectContaining({ content: '\nbefore\n', planHash: 'restored-hash' })])
})

it('ignores a late rollback response after switching novel scopes', async () => {
  let resolve!: () => void
  mocks.update.mockImplementationOnce(() => new Promise<void>(done => { resolve = done }))
  let current = true
  const { options, actions } = fixture({ isCurrentNovel: () => current })
  const saving = actions.handleRevertPendingPlanReview()
  await Promise.resolve();await Promise.resolve()
  current = false; resolve()
  await saving
  expect(options.setPendingPlanReview).not.toHaveBeenCalled()
  expect(options.setServerPlanFiles).not.toHaveBeenCalled()
  expect(options.setPendingPlanReviewBusy).toHaveBeenCalledExactlyOnceWith(true)
})


it('accepts one paragraph then rejects the remaining plan without undoing the accepted text', async () => {
  const base = fixture()
  const draft = {...base.options.pendingPlanReview!, before:'old1\nold2\nold3',after:'new1\nnew2\nnew3'}
  const first = fixture({pendingPlanReview:draft})
  first.actions.handleAcceptPlanReviewHunk(1,true)
  const accepted = {...draft,before:'old1\nnew2\nold3',partialAccepted:true,alignment:[
    {before:['old1'],after:['new1'],author:true as const},
    {before:['new2'],after:['new2']},
    {before:['old3'],after:['new3'],author:true as const},
  ]}
  expect(first.options.setPendingPlanReview).toHaveBeenCalledWith(accepted)
  const second = fixture({pendingPlanReview:accepted})
  second.actions.handleRequestRejectPendingPlanReview()
  expect(mocks.update).not.toHaveBeenCalled()
  await vi.mocked(second.options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server',{title:'Old',content:'old1\nnew2\nold3',...expectedVersion})
})

it('rejects the exact displayed unit after duplicate text shifts alignment', async () => {
  const base = fixture().options.pendingPlanReview!
  const pending = { ...base, before: 'same\nold\nsame', after: 'same\nsame\nsame', alignment: [
    { before: ['same'], after: ['same'] },
    { before: ['old'], after: ['same'], author: true as const },
    { before: ['same'], after: ['same'] },
  ] }
  const { options, actions } = fixture({ pendingPlanReview: pending })
  actions.handleRequestRejectPlanReviewHunk(0, true)
  await vi.mocked(options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server', { content: pending.before, ...expectedVersion })
})
it('does not remove a new plan after a paragraph was accepted', async () => {
  const base=fixture()
  const {options,actions}=fixture({pendingPlanReview:{...base.options.pendingPlanReview!, title:'New',beforeTitle:'New',isCreate:true,partialAccepted:true,before:'kept',after:'kept\npending'}})
  actions.handleRequestRejectPendingPlanReview()
  await vi.mocked(options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server',{title:'New',content:'kept',...expectedVersion})
})
it('does not apply stale paragraph confirmation to a newer preview', async () => {
  const base=fixture()
  let current=base.options.pendingPlanReview
  const {options,actions}=fixture({pendingPlanReview:current,getCurrentReview:()=>current})
  actions.handleRequestRejectPlanReviewHunk(0,true)
  current={...current!,after:'new revision'}
  await vi.mocked(options.setWorkspaceDialog).mock.calls[0][0].onConfirm()
  expect(mocks.update).not.toHaveBeenCalled()
})

it('ignores late rollback when the same novel receives a newer review',async()=>{
  let resolve!:()=>void
  mocks.update.mockImplementationOnce(()=>new Promise<void>(done=>{resolve=done}))
  const base=fixture()
  let current=base.options.pendingPlanReview
  const {options,actions}=fixture({pendingPlanReview:current,getCurrentReview:()=>current})
  const saving=actions.handleRevertPendingPlanReview()
  await Promise.resolve();await Promise.resolve()
  current={...current!,title:'newer title',lastAppliedEvent:{runId:'new-run',seq:2}}
  resolve();await saving
  expect(options.setPendingPlanReview).not.toHaveBeenCalled()
  expect(options.setServerPlanFiles).not.toHaveBeenCalled()
  expect(options.setPendingPlanReviewBusy).toHaveBeenLastCalledWith(false)
})

it('refuses rollback against a current server revision which contains different content',async()=>{
  const base=fixture()
  const {options,actions}=fixture({readCurrentPlan:async()=>({...await base.options.readCurrentPlan('server')!,content:'new remote draft'} as Awaited<ReturnType<typeof base.options.readCurrentPlan>>)})
  await actions.handleRevertPendingPlanReview()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(options.setChapterSaveState).toHaveBeenCalledWith('error')
})

it('records only a successful author write and preserves its exact prior and resulting review metadata', async () => {
  const onAuthorEdit = vi.fn()
  const { options, actions } = fixture({ onAuthorEdit })
  mocks.update.mockResolvedValue({ id: 'server', title: 'New', content: 'new-author', planHash: 'new-hash', updatedAt: '2026-12-24T00:01:00.000Z' })
  await expect(actions.handleEditPlanReviewRange('after', 'new-author', { start: 0, end: 5, replacement: 'new-author' })).resolves.toBe(true)
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('server', { content: 'new-author', ...expectedVersion })
  expect(onAuthorEdit).toHaveBeenCalledExactlyOnceWith(
    { content: 'after', review: options.pendingPlanReview, version: JSON.stringify(['observed-hash', expectedVersion.expectedUpdatedAt, 'New']) },
    { content: 'new-author', review: expect.objectContaining({ after: 'new-author', alignment: expect.any(Array) }), version: JSON.stringify(['new-hash', '2026-12-24T00:01:00.000Z', 'New']) },
  )
  expect(mocks.accept).not.toHaveBeenCalled()
})

it('does not record failed or unconfirmed plan history writes', async () => {
  const onAuthorEdit = vi.fn()
  const { actions } = fixture({ onAuthorEdit })
  mocks.update.mockRejectedValue(new Error('offline'))
  await expect(actions.handleEditPlanReviewRange('after', 'new-author')).resolves.toBe(false)
  expect(onAuthorEdit).not.toHaveBeenCalled()
})
