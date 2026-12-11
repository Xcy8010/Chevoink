import { expect, it } from 'vitest'
import { consumeSessionDeepLink, selectInitialTask, selectTaskFallback } from '../../src/features/studio/lib/initial-task-selection'

it('never creates a blank task for an uncached existing deep link', () => {
  expect(selectInitialTask([], 'old-a', 'target-b')).toBeNull()
  const loaded = [{ id: 'other', sessionId: 'other' }, { id: 'target-b', sessionId: 'target-b' }]
  expect(selectInitialTask(loaded, 'other', 'target-b')?.id).toBe('target-b')
  expect(selectInitialTask(loaded, 'other', 'deleted')).toBeNull()
})
it('restores the latest available session on a cold entry, but preserves remembered and explicit targets', () => {
  const sessions = [{ id: 'newest', sessionId: 'newest' }, { id: 'last-opened', sessionId: 'last-opened' }]
  expect(selectInitialTask([], null, null)).toBeNull()
  expect(selectInitialTask(sessions, null, null)).toBe(sessions[0])
  expect(selectInitialTask(sessions, 'last-opened', null)).toBe(sessions[1])
  expect(selectInitialTask(sessions, 'last-opened', 'new')).toBeNull()
})

it.each([{ snapshot: [] }, { snapshot: [{ id: 'cached-other', sessionId: 'cached-other' }] }])('does not let fallback steal focus before the server resolves an uncached task: %j', ({ snapshot }) => {
  const tasks = snapshot
  let active = selectInitialTask(tasks, 'cached-other', 'target-b')
  const originalSelection = active
  // This effect used to activate tasks[0], making the late-request guard discard B.
  active = selectTaskFallback(tasks, active?.id ?? null, 'target-b', false, true) ?? active
  expect(active).toBe(originalSelection)
  active = selectInitialTask([...tasks, { id: 'target-b', sessionId: 'target-b' }], null, 'target-b')
  expect(active?.id).toBe('target-b')

})

it('reopens the same conversation when the Settings entry still refers to its former local draft', () => {
  const temporaryId = 'local-agent-task-before-first-send'
  const current = { id: 'saved-session', sessionId: 'saved-session', localDraftId: temporaryId }
  const unrelated = { id: 'another-session', sessionId: 'another-session' }
  expect(selectInitialTask([unrelated, current], unrelated.id, temporaryId)).toBe(current)
  expect(selectInitialTask([unrelated], unrelated.id, temporaryId)).toBeNull()
})

it('limits fallback to settled same-novel navigation without an explicit target', () => {
  const tasks = [{ id: 'existing' }]
  expect(selectTaskFallback(tasks, null, null, true, true)).toBeNull()
  expect(selectTaskFallback(tasks, null, null, false, false)).toBeNull()
  expect(selectTaskFallback(tasks, 'chosen', null, false, true)).toBeNull()
  expect(selectTaskFallback(tasks, null, null, false, true)).toBe(tasks[0])
})

it('consumes only the completed deep link while preserving newer navigation and unrelated parameters', () => {
  const params = new URLSearchParams('session=target-b&panel=meta')
  expect(consumeSessionDeepLink(params, 'target-b').toString()).toBe('panel=meta')
  expect(params.get('session')).toBe('target-b')
  expect(consumeSessionDeepLink(params, 'old-a')).toBe(params)
  expect(consumeSessionDeepLink(params, null)).toBe(params)
})
