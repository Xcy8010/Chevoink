// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceSnapshotWriter, readStoredAgentWorkspace, writeStoredAgentWorkspace } from '../../src/features/studio/lib/agent-persistence'
import { createLocalAgentTaskWindow, getAgentWorkspaceStorageKey } from '../../src/features/studio/lib/agent-session'
import { selectInitialTask, selectRememberedTaskId } from '../../src/features/studio/lib/initial-task-selection'
import type { AgentArtifact } from '../../src/features/studio/types'

afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

it('未编辑的工件正文只写一次；编辑前原文和旧版快照均可还原', () => {
  const original = '原始计划内容'
  const artifact: AgentArtifact = {
    id: 'a', task: 'plan-chapter', type: 'chapter_plan', title: '计划', content: original,
    rawContent: original, createdAt: '2026-11-23T00:00:00Z', status: 'ready',
  }
  const task = createLocalAgentTaskWindow({ artifacts: [artifact, { ...artifact, id: 'b', content: '本地编辑' }] })
  const snapshot = { tasks: [task], activeTaskId: task.id }
  const key = getAgentWorkspaceStorageKey('novel')
  localStorage.setItem(key, JSON.stringify(snapshot))
  expect(readStoredAgentWorkspace('novel')?.tasks[0].artifacts).toEqual(task.artifacts)
  expect(writeStoredAgentWorkspace('novel', snapshot)).toBe(true)
  expect(JSON.parse(localStorage.getItem(key)!).tasks[0].artifacts[0].rawContent).toBeNull()
  expect(readStoredAgentWorkspace('novel')?.tasks[0].artifacts).toEqual(task.artifacts)
})

it('restores a saved conversation from an older Settings or browser entry after a remount', () => {
  const draftId = 'local-agent-task-first-send'
  const task = createLocalAgentTaskWindow({ id: 'saved-session', sessionId: 'saved-session', localDraftId: draftId })
  const other = createLocalAgentTaskWindow({ id: 'other-session', sessionId: 'other-session' })
  expect(writeStoredAgentWorkspace('novel', { tasks: [other, task], activeTaskId: other.id })).toBe(true)

  const restored = readStoredAgentWorkspace('novel')
  expect(selectInitialTask(restored?.tasks ?? [], restored?.activeTaskId, draftId)?.sessionId).toBe(task.sessionId)
})

it('returns to the last open saved chat when an older entry lost its promoted draft ID', () => {
  const other = createLocalAgentTaskWindow({ id: 'other', sessionId: 'other' })
  const recent = createLocalAgentTaskWindow({ id: 'recent', sessionId: 'recent' })
  const draft = createLocalAgentTaskWindow({ id: 'old-draft' })
  const visit = { taskId: draft.id, blankTask: true }
  expect(selectRememberedTaskId([other, recent], recent.id, visit, () => false)).toBe(recent.id)
  expect(selectRememberedTaskId([other, recent, draft], recent.id, visit, () => false)).toBe(draft.id)
  expect(selectRememberedTaskId([other, recent], recent.id, visit, () => true)).toBe(draft.id)
  expect(selectRememberedTaskId([other, recent], recent.id, { ...visit, blankTask: false }, () => false)).toBe(draft.id)
})

it('存储已满时保持上次快照，不让错误传出到创作区', () => {
  const task = createLocalAgentTaskWindow({ prompt: '原有草稿' })
  const snapshot = { tasks: [task], activeTaskId: task.id }
  writeStoredAgentWorkspace('novel', snapshot)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  expect(writeStoredAgentWorkspace('novel', { ...snapshot, tasks: [{ ...task, prompt: '正在编辑' }] })).toBe(false)
  expect(readStoredAgentWorkspace('novel')?.tasks[0].prompt).toBe('原有草稿')
})


it.each(['QuotaExceededError', 'SecurityError'])('keeps task switches quiet and warns once for an actual edit on %s', name => {
  const writer = createWorkspaceSnapshotWriter()
  const a = createLocalAgentTaskWindow({ prompt: 'A' })
  const b = createLocalAgentTaskWindow({ prompt: 'B' })
  const snapshot = { tasks: [a, b], activeTaskId: a.id }
  const other = { ...snapshot, activeTaskId: b.id }
  expect(writer.save('owner', 'novel', snapshot)).toBe('saved')
  const fail = () => { throw new DOMException('blocked', name) }
  const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail)
  for (const view of [other, snapshot, other, snapshot]) {
    expect(writer.save('owner', 'novel', view)).toBe('silent')
  }
  const changed = { ...snapshot, catalogDocument: { title: '目录', content: '改动', manualTitle: false, manualContent: true } }
  writer.documentEdited('owner', 'novel', a.id)
  expect(writer.save('owner', 'novel', changed)).toBe('warn')
  writer.documentEdited('owner', 'novel', a.id)
  expect(writer.save('owner', 'novel', changed)).toBe('silent')
  expect(writer.save('owner', 'novel', other)).toBe('silent')
  expect(readStoredAgentWorkspace('novel')?.activeTaskId).toBe(a.id)
  expect(readStoredAgentWorkspace('novel')?.catalogDocument).toBeNull()
  save.mockRestore()
  expect(writer.save('owner', 'novel', changed)).toBe('saved')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail)
  expect(writer.save('owner', 'novel', other)).toBe('silent')
  writer.documentEdited('owner', 'novel', a.id)
  expect(writer.save('owner', 'novel', changed)).toBe('warn')
  expect(readStoredAgentWorkspace('novel')?.catalogDocument).toEqual(changed.catalogDocument)
})

it('never carries a pending document warning into another task, novel or account', () => {
  const writer = createWorkspaceSnapshotWriter()
  const snapshot = { tasks: [], activeTaskId: null }
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  for (const [owner, novel, task] of [['next', 'book', null], ['owner', 'other', null], ['owner', 'book', 'b']] as const) {
    writer.documentEdited('owner', 'book', null)
    expect(writer.save(owner, novel, { ...snapshot, activeTaskId: task })).toBe('silent')
    expect(writer.save('owner', 'book', snapshot)).toBe('silent')
  }
  writer.documentEdited('owner', 'book', null)
  expect(writer.save('owner', 'book', snapshot)).toBe('warn')
})
