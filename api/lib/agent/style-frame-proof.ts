import { runtimeError, runtimeJson, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { localStyleSelection, styleCallIdentity, styleSelectionSchema, styleSelectionTurn, type StyleSelection } from './style-selection.js'

type Store = Pick<RuntimeTx, 'agentExecutionOutbox'>
type Anchor = { taskRootId: string; runId: string; revision: number; snapshotHash: string }
type Turn = { role: string; toolCalls?: { id: string; name: string }[] }
const type = 'style.selection.bound'
const key = (anchor: Anchor) => 'style-selection:' + anchor.taskRootId + ':' + anchor.revision
function invalid(): never {
  return runtimeError('RUNTIME_RECEIPT_INVALID', '文笔选择的原始执行证明缺失或损坏。')
}

export function frameSelection(input: unknown, turn: Turn | undefined) {
  const source = (input as { messages: unknown[] }).messages.at(-1)
  const selection = localStyleSelection(source)
  if (selection) {
    if (!turn || runtimeJsonHash(turn) !== runtimeJsonHash(styleSelectionTurn(selection))) return invalid()
    return styleSelectionSchema.parse(selection)
  }
  if (turn?.role === 'assistant' && turn.toolCalls?.some(styleCallIdentity)) return invalid()
}

export function verifyReplayedSelection(turn: unknown, selection?: StyleSelection) {
  if (runtimeJsonHash(localStyleSelection(turn) ?? {}) !== runtimeJsonHash(selection ?? {})) invalid()
}

// A private, immutable receipt like execution.state.saved, committed in the
// same transaction. Never queued for delivery or added to the UI projector.
export async function saveStyleProof(tx: Store, anchor: Anchor, selection: StyleSelection) {
  const payload = runtimeJson(selection).value
  await tx.agentExecutionOutbox.create({ data: {
    id: runtimeJsonHash({ type, ...anchor, payload }), taskRootId: anchor.taskRootId, runId: anchor.runId,
    type, eventKey: key(anchor), payload, publishedAt: new Date(),
  } })
}

export async function restoreStyleTurn(tx: Store, anchor: Anchor, turn?: Turn) {
  if (turn?.role !== 'assistant' || !turn.toolCalls?.some(styleCallIdentity)) return
  const eventKey = key(anchor)
  const proof = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
  const parsed = styleSelectionSchema.safeParse(proof?.payload)
  if (!proof || !parsed.success || proof.type !== type || proof.eventKey !== eventKey || proof.operationId !== null
    || proof.taskRootId !== anchor.taskRootId || proof.runId !== anchor.runId
    || proof.id !== runtimeJsonHash({ type, ...anchor, payload: parsed.data })) return invalid()
  const bound = styleSelectionTurn(parsed.data)
  if (runtimeJsonHash(turn) !== runtimeJsonHash(bound)) return invalid()
  return bound
}
