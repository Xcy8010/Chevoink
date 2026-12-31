import type { Account, Note, RecordEntry } from './store.js'
import type { Message } from './model.js'
import type { ToolContext, ToolResult } from './tool-contract.js'

// Lives only for this model exchange. Neither the reference nor note IDs
// are part of the journal, administration trace, or a provider result.
export type MemoryTurn = {
  owner: string
  epoch: number
  turn: string
  closing: boolean
  previous?: Pick<Note, 'id' | 'updated' | 'scope'> & {
    kind: 'previous' | 'named'; owner: string; epoch: number; version: number; turn: string
  }
  pendingId?: string
  commits?: Map<string, number>
  effects: Map<number, { id: string; removed: boolean } | { enabled: boolean }>
}
type Ledger = NonNullable<RecordEntry['tools']>
type Snapshot = Pick<Account, 'version' | 'epoch' | 'assistantMemoryDisabled' | 'syncReceipt'>

// Only the cloned provider transcript is rewritten. Results from unrelated
// tools remain usable, but a model may have copied a revoked value into ANY
// call, even a malformed call or a search that echoes its query.
export function withdrawMemory(messages: Message[], ledger: Ledger, memory: MemoryTurn | undefined,
  disabled: boolean, cutoff: string | undefined, notes?: string[][]) {
  const withdrawn = new Set<string>()
  const verified = new Set<string>()
  const sensitive = new Set<string>()
  const collect = (value: unknown) => {
    if (typeof value === 'string' && value) sensitive.add(value)
  }
  for (const [, label, value] of notes ?? []) {
    collect(label)
    collect(value)
  }
  let before = !!cutoff
  for (const message of messages) for (const call of message.tool_calls ?? []) {
    if (call.id === cutoff) before = false
    const { name, arguments: args } = call.function
    call.function.arguments = '{}'
    if (name === 'ink_find') {
      try {
        const area = JSON.parse(args)?.area
        if (area === 'history' || area === 'memory') {
          if (before || disabled) withdrawn.add(call.id)
          // A read after a save is still valid. Keep only its category so
          // a later revocation in this exchange can retire its result too.
          else call.function.arguments = JSON.stringify({ area })
        }
      } catch { withdrawn.add(call.id) }
    }
    if (['assistant_memory_toggle', 'assistant_memory_forget', 'assistant_memory_save',
      'user_address_preference_update', 'assistant_memory_find', 'assistant_profile_update',
      'assistant_look_update', 'account_usage_get', 'account_books_count'].includes(name)) verified.add(call.id)
    if (before || disabled) {
      if (name === 'assistant_memory_find' || name === 'assistant_tasks' && before) withdrawn.add(call.id)
      if (name === 'assistant_memory_save' || name === 'user_address_preference_update') {
        const index = memory?.commits?.get(call.id)
        if (index === undefined || ledger.memoryState?.superseded.includes(index)) withdrawn.add(call.id)
      }
    }
  }
  for (const message of messages) if (message.tool_call_id && withdrawn.has(message.tool_call_id)) {
    const result = JSON.parse(message.content)
    if (result.status === 'ok') {
      for (const row of Array.isArray(result.data) ? result.data : [result.data]) {
        collect(row?.value)
        collect(row?.id)
        collect(row?.label)
        // ink_find(history) returns pairs rather than notebook objects.
        if (Array.isArray(row?.已确认)) for (const pair of row.已确认) if (Array.isArray(pair)) {
          collect(pair[0])
          collect(pair[1])
        }
        collect(row?.助理原文)
        if (Array.isArray(row?.之前的对话)) for (const pair of row.之前的对话) {
          collect(pair?.作者)
          collect(pair?.助理)
        }
      }
      message.content = JSON.stringify({ status: 'failed', reason: 'memory_revision_changed',
        ...(result.commit === 'ok' && { commit: 'superseded' }) })
    } else if (cutoff && disabled && result.data?.error === 'access_denied') {
      message.content = JSON.stringify({ ...result, reason: 'memory_revision_changed' })
    }
  }
  const containsCopy = (value: unknown): boolean => {
    if (typeof value === 'string') {
      for (const item of sensitive) if (value.includes(item)) return true
    } else if (value && typeof value === 'object') return Object.entries(value).some(([key, v]) =>
      sensitive.has(key) || containsCopy(v))
    return false
  }
  for (const message of messages) if (message.tool_call_id && !withdrawn.has(message.tool_call_id) && !verified.has(message.tool_call_id)) {
    const { status, commit, data } = JSON.parse(message.content)
    if (containsCopy(data)) message.content = JSON.stringify({ status, commit, details: 'memory_revision_changed' })
  }
  const current = messages.map(m => m.role).lastIndexOf('user')
  if (current > 2) messages.splice(2, current - 2)
  return containsCopy
}

// Only call on an entry and account loaded by the same owner transaction.
// commit records what happened then. This snapshot describes what survives.
export function currentMemoryState(entry: RecordEntry, account: Snapshot) {
  const ledger = entry.tools
  const state = ledger?.memoryState
  if (!state || !ledger || entry.phase === 'unknown' || entry.epoch !== account.epoch || entry.version !== account.version ||
      state.version !== account.version || state.enabled !== !account.assistantMemoryDisabled ||
      state.closed && state.enabled || ledger.steps.some(s => s.state === 'unknown')) return
  if (ledger.steps.some(s => s.commit === 'ok' && (s.subject === 'memory' || s.subject === 'userAddress'))) {
    const receipt = account.syncReceipt
    if (receipt?.request !== entry.turn.id || receipt.epoch !== entry.epoch || !receipt.memory || receipt.version !== entry.version) return
  }
  for (const index of state.removed) {
    const step = ledger.steps[index]
    if (step?.name !== 'assistant_memory_forget' || step.state !== 'ok' || step.commit !== 'ok' ||
        step.readOnly || state.superseded.includes(index)) return
  }
  return state
}

export function stillClosed(ctx: ToolContext) {
  return !!(ctx.tx.account.assistantMemoryDisabled || ctx.entry.tools?.memoryState?.closed || ctx.runtime?.memory?.closing)
}

export function pendingRemoval(ctx: ToolContext) {
  const pointer = ctx.runtime?.memory?.previous
  if (pointer && pointer.owner === ctx.owner && pointer.turn === ctx.entry.turn.id &&
      pointer.epoch === ctx.tx.account.epoch && pointer.version === ctx.tx.account.version &&
      ctx.entry.epoch === pointer.epoch && ctx.entry.version === pointer.version &&
      ctx.runtime?.version === pointer.version) return pointer
}

export function closedResult(ctx: ToolContext): ToolResult {
  return { status: 'failed', data: { error: 'access_denied',
    reason: (ctx.tx.account.assistantMemoryDisabled ? '小墨记忆已关闭' : '本轮含关闭操作') +
      '，不能读取、写入或为删除而重开。' + removalHint(ctx) } }
}

export function removalHint(ctx: ToolContext) {
  const pointer = pendingRemoval(ctx)
  return pointer ? '仅按已核实的本人单项要求，调用 assistant_memory_forget，传 ' +
    (pointer.kind === 'previous' ? 'previous' : 'selected') + '=true，无需查询。' : '如需删除，请本人在「自定义」下的「管理记忆」中选择具体记忆。'
}

export function recordMemoryEffect(memory: MemoryTurn, ledger: Ledger, account: Account, changed: boolean) {
  const index = ledger.steps.length - 1
  const step = ledger.steps[index]
  if (changed && step.name === 'assistant_memory_toggle') {
    memory.effects.set(index, { enabled: !account.assistantMemoryDisabled })
  } else if (changed && memory.pendingId) {
    memory.effects.set(index, { id: memory.pendingId, removed: step.name === 'assistant_memory_forget' })
  }
  delete memory.pendingId
  if (step.name === 'assistant_memory_toggle' && step.state === 'ok' && account.assistantMemoryDisabled) {
    memory.closing = true
  }
}

export function checkMemoryEffects(memory: MemoryTurn, ledger: Ledger, account: Account) {
  const superseded = new Set(ledger.memoryState?.superseded)
  const removed: number[] = []
  const latest = new Map<string, number>()
  const enabled = !account.assistantMemoryDisabled
  for (const [index, effect] of memory.effects) {
    const key = 'id' in effect ? effect.id : 'toggle'
    const old = latest.get(key)
    if (old !== undefined) superseded.add(old)
    latest.set(key, index)
    if ('enabled' in effect) {
      if (enabled !== effect.enabled) superseded.add(index)
    } else if (effect.removed) {
      if (!account.notes.some(n => n.id === effect.id)) removed.push(index)
      else superseded.add(index)
    } else if (!enabled || !account.notes.some(n => n.id === effect.id && n.origin === memory.turn)) superseded.add(index)
  }
  ledger.memoryState = { version: account.version, enabled, closed: !enabled && memory.closing,
    removed: removed.filter(index => !superseded.has(index)), superseded: [...superseded] }
}
