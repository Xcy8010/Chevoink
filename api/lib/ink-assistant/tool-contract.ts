import { z } from 'zod'
import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { OpenAIToolDefinition } from '../ai-service.js'
import type { Plan, Policy } from './allowance.js'
import type { PrivateContext } from './private-actions.js'
import type { RecordEntry } from './store.js'
import type { disclosureScope } from './reading.js'

export type ChatInput = Extract<InkAction, { kind: 'chat' }>
export type ToolContext = PrivateContext & {
  // Verified excerpts are supplied only by the independent reviewer.
  timing?: import('./direct-review.js').TimingEvidence
  deviceDispatch?: import('./device-control.js').DeviceDispatch
  receiptRequest?: string
  runtime?: import('./tool-loop.js').ToolRuntime
  action: ChatInput
  prior?: RecordEntry
  upload?: Buffer
  policy: Policy
  plan: Plan
}
export type ToolResult = {
  data: unknown
  unchanged?: true
  profileFields?: ('name' | 'look')[]
  device?: import('../../../shared/ink-device-plan.js').DevicePlan
  status?: 'ok' | 'failed' | 'pending' | 'unknown'
  reply?: InkReply
  /** Render a protected receipt on the client. Never include that receipt in provider input. */
  private?: boolean
}
export type InkTool = {
  definition: OpenAIToolDefinition
  group: string
  source: 'personal' | 'memory' | 'workspace' | 'community' | 'public'
  kind: 'read' | 'write' | 'confirm'
  normalize(input: unknown): unknown
  run(ctx: ToolContext, input: unknown): Promise<ToolResult>
}

// A new family defaults to workspace-sensitive until its data source is
// reviewed. Presentation or tool loading never depends on user text.
function sourceFor(name: string, group: string): InkTool['source'] {
  if (name === 'ink_tools' || name === 'assistant_message_send' || group === '平台' || group === '设置导航') return 'public'
  if (group === '社区消息') return 'community'
  if (name === 'assistant_tasks' || name === 'assistant_agreements') return 'workspace'
  if (group === '伙伴记忆' || group === '创作区全局记忆' || name === 'user_address_preference_update') return 'memory'
  if (['账号用量', '账号资料', '伙伴', '设备设置'].includes(group)) return 'personal'
  return 'workspace'
}

// Apply this to proposed calls before both semantic review and execution.
// A validated opt-out needs the switch alone. It still needs its own
// current, independent decision before the executor can change that switch.
export function permitsProjection(scope: ReturnType<typeof disclosureScope>, name: string,
  source: InkTool['source'], input: unknown) {
  if (scope === 'normal' || source === 'public') return true
  // A disclosure restriction protects content, not every business operation
  // belonging to a workspace family. These parameterized effects neither
  // retrieve manuscript/history for the model nor start paid work. Their own
  // executors still check the target owner, permissions, live state and any
  // necessary confirmation. Never unlock an entire mixed read/write family.
  if (input && typeof input === 'object') {
    const args = input as Record<string, unknown>
    switch (name) {
      case 'book_attention_set':
        return typeof args.muted === 'boolean' &&
          (args.current === true) !== (typeof args.book === 'string')
      case 'agreement_cancel':
        // Ordinal cancellation must use a prior list, which is excluded.
        return typeof args.agreementId === 'string' && args.index === undefined
      case 'assistant_silence':
        return args.apply === true && (args.target === 'daily' || args.target === 'once')
      case 'studio_task_manage':
        return (args.action === 'watch' || args.action === 'pause') &&
          (args.current === true || typeof args.session === 'string' || typeof args.book === 'string')
    }
  }
  if (name === 'assistant_memory_toggle') {
    return !!input && typeof input === 'object' && 'enabled' in input && input.enabled === false
  }
  if (source === 'personal') {
    // These projections can contain free text, previous images or
    // task/work names. Independent device changes and scalar usage do not.
    if (name === 'account_profile_get' || name === 'account_avatar_preview') return false
    return !(name === 'account_usage_get' && input && typeof input === 'object' && 'usageBy' in input &&
      Array.isArray(input.usageBy) && input.usageBy.some(group => group === 'book' || group === 'task'))
  }
  if (scope !== 'titles') return false
  if (name === 'workspace_context') return !!input && typeof input === 'object' && 'source' in input && input.source === 'current'
  return name === 'chapter_read' || name === 'ink_find' || name === 'account_books_count'
}

// One schema for discovery, argument checking and the executor. Never expose
// the account, authorization, version or operation id as writable arguments.
export function inkTool<S extends z.ZodObject>(
  name: string, group: string, description: string, schema: S, kind: InkTool['kind'],
  execute: (ctx: ToolContext, input: z.output<S>) => ToolResult | Promise<ToolResult>,
  canonicalize?: (raw: unknown) => unknown,
): InkTool {
  const parse = (raw: unknown) => schema.safeParse(canonicalize ? canonicalize(raw) : raw)
  const parameters = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  delete parameters.$schema
  return {
    definition: { type: 'function', function: { name, description, parameters } }, group, kind, source: sourceFor(name, group),
    normalize(raw) {
      const result = parse(raw)
      if (!result.success) return
      const data = result.data
      if ((name === 'reminder_create' || name === 'reminder_reschedule' || name === 'reminder_question') &&
          typeof data.due === 'string') {
        const due = Date.parse(data.due)
        if (Number.isFinite(due)) return { ...data, due, ...(!data.repeat && name !== 'reminder_reschedule' && data.oneOff !== true && { zone: undefined }) }
      }
      return data
    },
    async run(ctx, raw) {
      const parsed = parse(raw)
      if (!parsed.success) return { status: 'failed', data: { error: 'invalid_arguments',
        fields: parsed.error.issues.slice(0, 6).map(issue => ({ field: issue.path.join('.'), code: issue.code })) } }
      return execute(ctx, parsed.data)
    },
  }
}
