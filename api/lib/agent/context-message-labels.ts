import { Prisma } from '@prisma/client'
import type { AgentUIMessage } from '../../../shared/contracts/agent-events.js'
import { type ContextRef, validContextRefs } from '../../../shared/contracts/context-refs.js'
import { startAgentLoopRunSchema } from '../../../shared/contracts/schemas.js'
import { readHumanAdmission } from './goal-activation-authority.js'
import { liveReferenceFailure, liveRunMessageId } from './live-run-input.js'
import { historyRequestSource } from './message-client-request.js'

type RecordRow = {
  id: string; sessionId: string; runId: string; role: string
  run: { userId: string; id: string; sessionId: string; novelId: string; messages: { id: string }[]; startRequest: unknown }
}
type Request = { sessionId: string; novelId: string; prompt: string; contextRefs?: ContextRef[] }
type LiveRow = { status: string; error: string | null; id: string; sessionId: string; userId: string; payload: unknown }

// Read-only display projection. Never attach the request, a resource id,
// the query range, or the selected text to a history response.
export async function projectContextLabels(db: Prisma.TransactionClient, owner: string, sessionId: string,
  records: RecordRow[], messages: AgentUIMessage[]) {
  const rows = new Map(records.map(r => [r.id, r]))
  const found = new Map<AgentUIMessage, ContextRef[]>()
  const live = new Map<string, AgentUIMessage>()
  function admit(message: AgentUIMessage, request: Request) {
    const first = message.parts[0]
    if (!request.contextRefs?.length || request.sessionId !== sessionId || request.novelId !== rows.get(message.id)?.run.novelId ||
      first?.type !== 'text' || request.prompt !== first.text || message.parts.slice(1).some(part => part.type !== 'attachment') ||
      !validContextRefs(first.text, request.contextRefs)) return
    found.set(message, request.contextRefs)
  }
  for (const message of messages) {
    delete message.contextLabels
    const row = rows.get(message.id)
    if (message.role !== 'user' || row?.role !== 'user' || row.sessionId !== sessionId || row.run.sessionId !== sessionId ||
      row.run.userId !== owner || row.runId !== message.runId || row.run.id !== row.runId) continue
    if (message.liveInput && message.id.startsWith('live-')) {
      live.set(message.id, message)
      continue
    }
    const source = historyRequestSource(row)
    if (!source?.contextRefs) continue
    const verified = readHumanAdmission(source)
    if (verified) admit(message, verified.request)
  }
  if (live.size) {
    // Delivery may move on resume. The authored message stays on the
    // accepting run. Match its id and original target, never deliveryRunId.
    const additions = await db.$queryRaw<LiveRow[]>`
      SELECT q.id, q.status, q.error, q.session_id AS "sessionId", q.user_id AS "userId",
        jsonb_build_object(
          'targetRunId', q.payload->'targetRunId', 'sessionId', q.payload->'sessionId',
          'novelId', q.payload->'novelId', 'mode', q.payload->'mode',
          'prompt', q.payload->'prompt', 'contextRefs', q.payload->'contextRefs'
        ) || CASE WHEN q.payload->'clientRequestId' IS NULL THEN '{}'::jsonb
          ELSE jsonb_build_object('clientRequestId', q.payload->'clientRequestId') END AS payload
      FROM agent_queued_requests q
      WHERE q.user_id = ${owner} AND q.session_id = ${sessionId} AND q.run_id IS NULL
        AND q.status IN ('in_run','in_run_consumed','in_run_cancelled')
        AND jsonb_typeof(q.payload->'contextRefs') = 'array'
        AND 'live-' || COALESCE(q.payload->>'clientRequestId',q.id) IN (${Prisma.join([...live.keys()])})
    `.catch(() => [])
    const seen = new Set<string>()
    for (const row of additions) {
      if (row.sessionId !== sessionId || row.userId !== owner) continue
      const parsed = startAgentLoopRunSchema.safeParse(row.payload)
      if (!parsed.success) continue
      const id = liveRunMessageId(row.id, parsed.data.clientRequestId)
      const message = live.get(id)
      if (!message || (row.payload as { targetRunId?: string }).targetRunId !== message.runId) continue
      if (seen.has(id)) { found.delete(message); delete message.contextLabels; continue }
      seen.add(id)
      admit(message, parsed.data)
      const failure = row.status === 'in_run_cancelled' && liveReferenceFailure(row.error)
      const first = found.get(message)?.[0]
      if (failure && first) {
        found.delete(message)
        message.contextLabels = [{ kind: first.kind, offset: first.offset, name: failure }]
      }
    }
  }
  if (!found.size) return
  const { contextRefLabels } = await import('./context-refs.js')
  const names = await contextRefLabels(owner, [...found.values()].flat(), db).catch(() => new Map<ContextRef, string>())
  for (const [message, refs] of found) {
    const labels = refs.flatMap(ref => {
      const name = names.get(ref)
      return name ? [{ kind: ref.kind, offset: ref.offset, name }] : []
    })
    if (labels.length) message.contextLabels = labels
  }
}
