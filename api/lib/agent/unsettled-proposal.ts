import type { AgentMessagePart } from '../../../shared/contracts/index.js'
import type { ToolCallRequest } from '../ai-service.js'
import type { AgentTool } from './tools/types.js'

// This is a record of a response, never a request for execution. Scope it to
// the definitions actually offered and keep invalid/private arguments out of
// the conversation. Never repair, coerce or replay a partial payload here.
export function unsettledProposals(calls: readonly ToolCallRequest[], tools: readonly AgentTool[],
  offered: readonly { function: { name: string } }[], subagentCallId?: string): AgentMessagePart[] {
  const evidence: AgentMessagePart[] = []
  for (const call of calls) {
    const tool = tools.find(candidate => candidate.name === call.name)
    if (!tool || !offered.some(view => view.function.name === tool.name)) continue
    let args: unknown = null
    if (!call.incomplete) {
      try {
        const checked = tool.parameters.safeParse(JSON.parse(call.arguments || '{}'))
        if (checked.success) args = checked.data
      } catch { /* Discard malformed parameters, retain the non-execution record. */ }
    }
    evidence.push({ type: 'tool-call', callId: call.id, toolName: tool.name, title: tool.title, args,
      ...(subagentCallId ? { subagentCallId } : {}), status: 'failed', preExecutionFailure: true,
      summary: '本次用量或费用尚未确认，未执行。' })
  }
  return evidence
}
