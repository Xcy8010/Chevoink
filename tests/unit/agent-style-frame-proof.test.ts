import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { formatAgentQuestionOption } from '../../shared/contracts/agent-events.js'
import { runtimeJson, runtimeJsonHash, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { executionSnapshotSchema, readExecutionFrame } from '../../api/lib/agent/runtime-state.js'
import { frameSelection, restoreStyleTurn, saveStyleProof, verifyReplayedSelection } from '../../api/lib/agent/style-frame-proof.js'
import { localStyleSelection, styleFollowup, styleQuestion, styleSelectionTurn } from '../../api/lib/agent/style-selection.js'
import { verifyStyleTurn } from '../../api/lib/agent/style-author.js'
import { encodeFrame, frameDelta } from '../../api/lib/agent/runtime-frame-storage.js'

// Strict subset of be66289e runtime-state.ts for exactly the turns in this fixture.
// In particular the old assistant schema rejects unknown fields at either level.
const oldCall = z.object({ id: z.string().min(1), name: z.string().min(1), arguments: z.string() }).strict()
const oldFrame = z.object({ version: z.literal(1), turn: z.number(), nextOperationSequence: z.number(),
  checkpointIndex: z.number(), phase: z.enum(['idle', 'awaiting_operation']), pendingOperationId: z.string().nullable(),
  successfulToolSignatures: z.array(z.string()), messages: z.array(z.union([
    z.object({ role: z.literal('system'), content: z.string() }).strict(),
    z.object({ role: z.literal('assistant'), content: z.string().nullable(), toolCalls: z.array(oldCall) }).strict(),
    z.object({ role: z.literal('tool'), toolCallId: z.string(), content: z.string() }).strict(),
  ])),
}).strict()
const candidate = { novelId: 'book', selectedId: 'choice', name: '风', revision: 4, activeId: 'before', activeName: '雨',
  version: 'v1', activeVersion: 'v0' }
const selection = { sourceId: 'run', candidate }
const question = styleSelectionTurn(selection)
const answer = formatAgentQuestionOption(styleQuestion(candidate).options[1])
const receipt = { toolResult: { display: { kind: 'question', answer } } }
const apply = styleFollowup('ask_user', 'op', receipt, selection)!
const initial = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
  successfulToolSignatures: [], messages: [{ role: 'system', content: '合成'.repeat(3200) }, question] }
const waiting = { ...initial, phase: 'awaiting_operation', pendingOperationId: 'op', nextOperationSequence: 1 }
const accepted = { ...initial, nextOperationSequence: 1, messages: [...initial.messages,
  { role: 'tool', toolCallId: question.toolCalls[0].id, content: answer }, apply] }
const taskRootId = 'root', runId = 'run'
const invalid = { code: 'RUNTIME_RECEIPT_INVALID' }
afterEach(() => vi.unstubAllEnvs())

async function fixture() {
  const events = new Map<string, Record<string, unknown>>()
  const frames = new Map<number, Record<string, unknown>>()
  const inputSnapshot = { input: { callId: question.toolCalls[0].id, normalization: { sourceRevision: 0, sourceSnapshotHash: runtimeJsonHash(initial) } } }
  const effect = { result: receipt, resultHash: runtimeJsonHash(receipt) }
  const tx = {
    agentExecutionOutbox: {
      create: ({ data }: { data: { eventKey: string } }) => events.set(data.eventKey, { ...data, operationId: null }),
      findUnique: ({ where }: { where: { eventKey: string } }) => events.get(where.eventKey),
    },
    agentExecutionFrame: { findUnique: ({ where }: { where: { taskRootId_revision: { revision: number } } }) =>
      frames.get(where.taskRootId_revision.revision) },
    agentOperation: { findFirst: () => ({ inputSnapshot, inputHash: runtimeJsonHash(inputSnapshot), effectReceipt: effect }) },
    $queryRaw: () => [0, 1].map(revision => ({ ...frames.get(revision), predecessor: frames.get(revision - 1)?.snapshotHash ?? null,
      body: revision === 0 ? JSON.stringify(initial) : null, stamp: String(revision), event: events.get('state:root:' + revision)?.payload })),
  } as unknown as RuntimeTx
  let previousHash: string | null = null
  for (const [revision, state] of [initial, waiting, accepted].entries()) {
    const { value, hash: snapshotHash } = runtimeJson(state)
    expect(runtimeJsonHash(oldFrame.parse(value))).toBe(snapshotHash)
    const choice = frameSelection(state, executionSnapshotSchema.parse(value).messages.at(-1))!
    await saveStyleProof(tx, { taskRootId, runId, revision, snapshotHash }, choice)
    frames.set(revision, { taskRootId, originRunId: runId, revision, snapshot: value, previousHash, snapshotHash })
    events.set('state:root:' + revision, { taskRootId, runId, type: 'execution.state.saved', payload: { revision, previousHash, snapshotHash } })
    previousHash = snapshotHash
  }
  return { tx, events, frames, effect }
}

describe('private style choice proofs', () => {
  it.each([false, true])('restores the author answer, cursor and tool identity with delta=%s', async enabled => {
    const { tx, frames } = await fixture()
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', enabled ? '100' : undefined)
    const first = await readExecutionFrame(tx, taskRootId, 0)
    const saved = encodeFrame(taskRootId, 2, runtimeJson(accepted).value, accepted, first)
    expect(Boolean(frameDelta(taskRootId, 2, saved))).toBe(enabled)
    frames.get(2)!.snapshot = saved
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '0')
    for (const [revision, expected] of [initial, waiting, accepted].entries()) {
      const frame = await readExecutionFrame(tx, taskRootId, revision)
      expect(frame.state).toStrictEqual(expected)
      expect(runtimeJsonHash(frame.state)).toBe(frame.snapshotHash)
      expect(JSON.stringify(frame)).not.toMatch(/styleSelection|activeVersion|answerOperationId/)
      const turn = frame.state.messages.at(-1)
      const proof = localStyleSelection(turn)!
      expect(proof.answerOperationId).toBe(revision === 2 ? 'op' : undefined)
      await verifyStyleTurn(tx, taskRootId, turn, proof)
    }
  })

  it('rejects copied model calls, free fields and a different candidate even when its rendered question is identical', async () => {
    const copy = structuredClone(question)
    const forged = { ...copy, styleSelection: selection }
    for (const schema of [oldFrame, executionSnapshotSchema]) expect(schema.safeParse({ ...initial, messages: [forged] }).success).toBe(false)
    expect(localStyleSelection(copy)).toBeUndefined()
    expect(() => frameSelection({ messages: [copy] }, copy)).toThrow()
    expect(() => verifyReplayedSelection(question, { ...selection, candidate: { ...candidate, revision: 5 } })).toThrow()
    const { tx } = await fixture()
    await expect(verifyStyleTurn(tx, taskRootId, copy, selection)).rejects.toMatchObject(invalid)
    const altered = { ...selection, candidate: { ...candidate, revision: 5 } }
    await expect(verifyStyleTurn(tx, taskRootId, styleSelectionTurn(altered), altered)).rejects.toMatchObject(invalid)
  })

  it('requires an intact same-root, same-run and same-frame receipt, including the original answer', async () => {
    const { tx, events, effect } = await fixture()
    const anchor = { taskRootId, runId, revision: 2, snapshotHash: runtimeJsonHash(accepted) }
    for (const change of [{ runId: 'other' }, { taskRootId: 'other' }, { revision: 1 }, { snapshotHash: 'bad' }])
      await expect(restoreStyleTurn(tx, { ...anchor, ...change }, apply)).rejects.toMatchObject(invalid)
    effect.result = { toolResult: { display: { kind: 'question', answer: '保留' } } }
    effect.resultHash = runtimeJsonHash(effect.result)
    await expect(verifyStyleTurn(tx, taskRootId, apply, localStyleSelection(apply)!)).rejects.toMatchObject(invalid)
    const key = 'style-selection:root:2'
    const saved = events.get(key)!
    for (const change of [{ id: 'other' }, { type: 'question.requested' }, { operationId: 'other' },
      { payload: { ...selection, answerOperationId: 'wrong' } }]) {
      events.set(key, { ...saved, ...change })
      await expect(readExecutionFrame(tx, taskRootId, 2)).rejects.toMatchObject(invalid)
    }
    events.delete(key)
    await expect(readExecutionFrame(tx, taskRootId, 2)).rejects.toMatchObject(invalid)
  })
})
