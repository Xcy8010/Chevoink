import type { AgentStreamEvent } from '../../../shared/contracts/index.js'
import { mergePendingEvents } from '../../../shared/agent-stream-batch.js'
import { omitAgentCreditAmounts } from '../public-credit-privacy.js'

// No SSE id on an incomplete group. The reader advances its cursor only after
// the final page. Each input is already scoped and sanitized by its transport.
export function historyFrame(runId: string, events: AgentStreamEvent[], done: boolean) {
  const compact = mergePendingEvents(
    events.map((event) => ({ event })),
    runId,
    0,
  )
  return (
    'event: stream.sync\ndata: ' + JSON.stringify({ runId, events: compact, done }, omitAgentCreditAmounts) + '\n\n'
  )
}
