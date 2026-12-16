import { expect, it, vi } from 'vitest'
import type { RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { assertToolApproval, requestToolApproval, pollToolApproval, resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { grantTaskTools } from '../../api/lib/agent/task-tool-grants.js'
import type { RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'

const db = vi.hoisted(() => ({ tx: {}, mandatory: false, hash: 'frame-one' }))
vi.mock('../../api/lib/agent/runtime-common.js', async base => ({ ...await base<object>(),
  runtimeTransaction: (fn: (tx: unknown) => unknown) => fn(db.tx),
  databaseNow: async () => new Date(),
  lockRunRoot: async () => ({ root: { id: 'root', status: 'active' }, run: { id: 'run', status: 'running' } }),
}))
vi.mock('../../api/lib/agent/goal-fence.js', () => ({ readGoalExecution: async () => null }))
vi.mock('../../api/lib/agent/runtime-lease.js', () => ({ withRunLease: (_lease: unknown, fn: (tx: unknown) => unknown) => fn(db.tx) }))
vi.mock('../../shared/contracts/task-spec-contracts.js', async base => ({ ...await base<object>(), taskSpecSchema: { parse: (value: unknown) => value } }))
vi.mock('../../api/lib/agent/native-tool-policy.js', () => ({
  readEffectiveNativeTooling: async () => ({ toolAuthority: [{ name: 'chapter_merge', permission: 'ask', alwaysConfirm: db.mandatory }],
    tools: [{ function: { name: 'chapter_merge' } }] }),
}))
const frame = () => ({ revision: 1, snapshotHash: db.hash, state: { phase: 'idle',
  messages: [{ role: 'assistant', toolCalls: [{ name: 'chapter_merge', id: 'call', arguments: '{}' }] }] } })
vi.mock('../../api/lib/agent/runtime-state.js', () => ({
  readExecutionStateInTransaction: async () => ({ frame: frame(), configuration: {}, originalSpec: {} }),
  readExecutionFrame: async () => frame(),
}))
const actor = { userId: 'author', runId: 'run', taskRootId: 'root' } as RunLeaseToken
const input = () => ({ expectedRevision: 1, expectedHash: db.hash, timeoutMs: 60000, callId: 'call', normalize: () => ({}) })
const poll = () => pollToolApproval(actor, input())
function setup() {
  db.mandatory = false
  db.hash = 'first'
  const rows = new Map<string, { id: string; eventKey: string }>()
  db.tx = { agentExecutionOutbox: {
    create: ({ data }: { data: { id: string; eventKey: string } }) => {
      expect(rows.has(data.eventKey)).toBe(false)
      rows.set(data.eventKey, data)
      return data
    },
    upsert: ({ create }: { create: { id: string; eventKey: string } }) => rows.set(create.eventKey, create),
    findUnique: ({ where }: { where: { eventKey: string } }) => rows.get(where.eventKey),
    findFirst: ({ where }: { where: { id: string } }) => [...rows.values()].find(row => row.id === where.id),
  } }
  return db.tx as RuntimeTx
}
it.each(['once', 'task', 'composer', 'denied'])('issues fresh bound decisions for %s', async choice => {
  const tx = setup()
  if (choice === 'composer') await grantTaskTools(tx, actor, ['chapter_merge'], 'composer', 'message')
  const first = await requestToolApproval(actor, input())
  if (choice !== 'composer') {
    expect((await poll()).status).toBe('pending')
    await resolveDurableApproval({ ...actor, requestId: first.id, callId: 'call', approved: choice !== 'denied', alwaysAllow: choice === 'task' })
  }
  expect((await poll()).status).toBe(choice === 'denied' ? 'denied' : 'approved')
  db.hash = 'second'
  const second = await requestToolApproval(actor, input())
  expect(second.id).not.toBe(first.id)
  const auto = choice === 'task' || choice === 'composer'
  expect((await poll()).status).toBe(auto ? 'approved' : 'pending')
  if (auto) {
    const check = (argsHash: string, mandatory: boolean) => assertToolApproval(tx, actor, db.hash, 'call', 'chapter_merge', '{}', argsHash, mandatory)
    await expect(check(runtimeJson({}).hash, false)).resolves.toBeUndefined()
    await expect(check('wrong', false)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    await expect(check(runtimeJson({}).hash, true)).rejects.toMatchObject({ code: 'RUNTIME_APPROVAL_REQUIRED' })
    db.hash = 'third'
    db.mandatory = true
    await requestToolApproval(actor, input())
    expect(await poll()).toMatchObject({ status: 'pending', event: { allowAlways: false } })
  }
})
