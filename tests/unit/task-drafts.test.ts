// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'
import { activateComposerDraft, promoteComposerDraft, sameComposerDraftScope, updateComposerDraft } from '../../src/features/studio/agent/composer-drafts'
import type { AgentAttachmentMeta } from '../../shared/contracts/agent-attachments'
it('isolates same-novel windows and synchronously persists even the last keystroke', () => {
  activateComposerDraft('draft-test:u:n:a')
  useAgentStore.getState().setComposerContent('123', [])
  activateComposerDraft('draft-test:u:n:b')
  expect(useAgentStore.getState().composerDraft).toBe('')
  useAgentStore.getState().setComposerDraft('321')
  activateComposerDraft('draft-test:u:n:a')
  expect(useAgentStore.getState().composerDraft).toBe('123')
  expect(JSON.parse(localStorage.getItem('chevoink:task-draft:v1:draft-test:u:n:b')!).composerDraft).toBe('321')
  activateComposerDraft('draft-test:other-user:n:a')
  expect(useAgentStore.getState().composerDraft).toBe('')
})
it('restores persisted content after entry and never restores a stale uploading spinner', () => {
  localStorage.setItem('chevoink:task-draft:v1:reload-test', JSON.stringify({ composerDraft: '换行\n草稿', composerAttachments: [], composerReferences: [], composerSkillIds: ['skill'], composerUploading: 2 }))
  activateComposerDraft('reload-test')
  expect(useAgentStore.getState().composerDraft).toBe('换行\n草稿')
  expect(useAgentStore.getState().composerUploading).toBe(0)
  expect(useAgentStore.getState().composerSkillIds).toEqual(['skill'])
})
it('promotes a temporary window and routes late async results only to its original task', () => {
  activateComposerDraft('temporary-test')
  useAgentStore.getState().setComposerDraft('待发')
  promoteComposerDraft('temporary-test', 'session-test')
  activateComposerDraft('session-test')
  expect(useAgentStore.getState().composerDraft).toBe('待发')
  activateComposerDraft('other-test')
  useAgentStore.getState().setComposerDraft('别覆盖')
  updateComposerDraft('temporary-test', draft => ({ ...draft, composerDraft: '' }))
  expect(useAgentStore.getState().composerDraft).toBe('别覆盖')
  activateComposerDraft('session-test')
  expect(useAgentStore.getState().composerDraft).toBe('')
})

it('promotes goal drafts with uploaded attachment metadata into the created session', () => {
  const attachment: AgentAttachmentMeta = {
    id: 'attachment-promotion-1', kind: 'image', name: '参考.webp', url: '/api/agent/attachments/attachment-promotion-1', size: 128,
  }
  activateComposerDraft('temporary-goal-attachment')
  useAgentStore.getState().setComposerDraft('写三章')
  useAgentStore.getState().setComposerAttachments([attachment])
  useAgentStore.getState().setGoalMode(true)

  promoteComposerDraft('temporary-goal-attachment', 'session-goal-attachment')
  activateComposerDraft('session-goal-attachment')

  expect(useAgentStore.getState().composerDraft).toBe('写三章')
  expect(useAgentStore.getState().composerAttachments).toEqual([attachment])
  expect(useAgentStore.getState().goalMode).toBe(true)
})

it('treats lazy-session promotion as one send owner while keeping another window independent', () => {
  activateComposerDraft('pending-local-identity')
  promoteComposerDraft('pending-local-identity', 'pending-session-identity')
  expect(sameComposerDraftScope('pending-local-identity', 'pending-session-identity')).toBe(true)
  expect(sameComposerDraftScope('pending-local-identity', 'different-task')).toBe(false)
})

it('restores quote order and converts the old edit-only chip without giving a new task its scope', () => {
  const legacy = { id: 'legacy', kind: 'chapter', name: '甲章', text: '旧选文', startLine: 2, endLine: 2, offset: 6,
    editRange: { chapterId: 'chapter-a', start: 4, end: 7 } }
  const next = { id: 'next', kind: 'chapter', name: '乙章', text: '另一段', startLine: 3, endLine: 3, offset: 0, excerpt: true,
    source: { id: 'chapter-b', spans: [{ side: 'current', startLine: 3, endLine: 3, startOffset: 12, endOffset: 15 }] } }
  localStorage.setItem('chevoink:task-draft:v1:quote-order-test', JSON.stringify({ composerDraft: '依次处理', composerReferences: [legacy, next], composerAttachments: [], composerSkillIds: [] }))
  activateComposerDraft('quote-order-test')
  const refs = useAgentStore.getState().composerReferences
  expect(refs[0]).toMatchObject({ id: 'legacy', excerpt: true, offset: 0, source: { id: 'chapter-a', spans: [
    { side: 'current', startLine: 2, endLine: 2, startOffset: 4, endOffset: 7 },
  ] } })
  expect(refs[0]).not.toHaveProperty('editRange')
  expect(refs[1]).toEqual(next)
  activateComposerDraft('quote-other-test')
  activateComposerDraft('quote-order-test')
  expect(useAgentStore.getState().composerReferences).toEqual(refs)
})
