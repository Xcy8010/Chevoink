import { afterEach, expect, it } from 'vitest'
import { deregisterActiveRun, registerActiveRun } from '../../api/lib/agent/active-runs.js'
import { NetworkStop, ownScheduledConnection, stopOwnedConnection, withConnectionOwner } from '../../api/lib/agent/connection-owner.js'

afterEach(() => deregisterActiveRun('same-run'))
const run = () => ({ controller: new AbortController(), userId: 'author', sessionId: 'session' })

it('gives the originating command sole control of this instance, including when the worker starts asynchronously', async () => {
  const active = run()
  let start!: () => void
  const ready = new Promise<void>(resolve => { start = resolve })
  const receipt = await withConnectionOwner('author', async () => {
    ownScheduledConnection('same-run')
    void ready.then(() => registerActiveRun('same-run', active))
    return { runId: 'same-run' }
  })
  if (!receipt.connectionStopToken) throw new Error('admission has no token')
  expect(stopOwnedConnection('author', 'same-run', receipt.connectionStopToken)).toBe('unconfirmed')
  start()
  await ready
  const observer = await withConnectionOwner('author', async () => ({ runId: 'same-run' }))
  expect(observer).not.toHaveProperty('connectionStopToken')
  expect(stopOwnedConnection('other', 'same-run', receipt.connectionStopToken)).toBe('changed')
  expect(active.controller.signal.aborted).toBe(false)
  expect(stopOwnedConnection('author', 'same-run', receipt.connectionStopToken)).toBe('requested')
  expect(active.controller.signal.reason).toBeInstanceOf(NetworkStop)
  const later = run()
  registerActiveRun('same-run', later)
  expect(stopOwnedConnection('author', 'same-run', receipt.connectionStopToken)).toBe('changed')
  expect(later.controller.signal.aborted).toBe(false)
})
