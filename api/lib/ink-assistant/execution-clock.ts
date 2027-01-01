import type { Draft, Message } from './model.js'
import { ianaZone } from './schedule-clock.js'
import { productIdentity, type InkSurface } from './product-context.js'

export type ExecutionClock = { requestedAt?: number; attemptAt?: number; eventAt?: number; zone?: string; surface?: InkSurface | 'cloud' }

// Reserve the maximum added UTF-8 envelope when fitting a draft. The real
// provider usage, not this conservative bound, remains the only billable value.
export const firstReplyTargetMs = 10_000
export const executionClockBytes = 512
export const cloudExecutionClockBytes = 240
const heading = '参考资料\n'
const explanation = '\n服务端运行事实中的当前时间已核实；时区为空时只知道 UTC，不要猜用户当地时间。原请求时间仅是该请求最初发生的时间。'
const runtimeHeading = '\n服务端运行事实：'
const cloudExplanation = '\n时区未知，不猜当地时间。'

function localTime(at: number, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]))
  return [parts.year, parts.month, parts.day].join('-') + ' ' + [parts.hour, parts.minute, parts.second].join(':')
}

function reference(message?: Message) {
  if (message?.role !== 'user' || !message.content.startsWith(heading)) return
  try {
    const value = JSON.parse(message.content.slice(heading.length))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* Preserve an unexpected reference intact; use the system clock envelope. */ }
}

// Only the provider-bound copy is updated. The original draft, facts digest,
// history and retry timestamp remain immutable. Replacing the fields instead
// of appending keeps a long tool loop from growing or mixing stale clocks.
export function executionDraft(draft: Draft, at: number, supplied?: ExecutionClock): Draft {
  if (!Number.isFinite(at)) throw Error('Invalid assistant execution clock')
  const meta = supplied ?? draft.clock
  const messages = draft.messages.slice()
  const ref = messages[0]?.content.startsWith(productIdentity) ? reference(messages[1]) : undefined
  const library = ref?.墨域资料
  const prior = library && typeof library === 'object' && !Array.isArray(library) ? library as Record<string, unknown> : undefined
  const zone = ianaZone(meta?.zone ?? draft.runtime?.action.zone ?? prior?.时区)
  const requested = meta?.requestedAt ?? (typeof prior?.原请求时间 === 'string' ? Date.parse(prior.原请求时间) : typeof prior?.当前时间 === 'string' ? Date.parse(prior.当前时间) : undefined)
  const facts = {
    当前时间: new Date(at).toISOString(),
    时区: zone ?? null,
    用户当地时间: zone ? localTime(at, zone) : null,
    ...(typeof requested === 'number' && Number.isFinite(requested) && requested !== at
      ? { 原请求时间: new Date(requested).toISOString() } : {}),
    ...(typeof meta?.eventAt === 'number' && Number.isFinite(meta.eventAt) ? { 触发事件时间: new Date(meta.eventAt).toISOString() } : {}),
    ...(meta?.surface || draft.runtime?.action.surface ? { 客户端: meta?.surface ?? draft.runtime?.action.surface } : {}),
  }
  const system = messages[0]
  if (system?.role !== 'system') throw Error('Missing assistant system context')
  const stable = system.content.split(explanation)[0].split(cloudExplanation)[0]
  if (ref && (!library || prior)) {
    const data = { ...prior }
    delete data.原请求时间
    delete data.触发事件时间
    delete data.客户端
    messages[1] = { ...messages[1], content: heading + JSON.stringify({ ...ref, 墨域资料: { ...data, ...facts } }) }
    messages[0] = { ...system, content: stable + explanation }
  } else {
    messages[0] = { ...system, content: stable + (meta?.surface === 'cloud' ? cloudExplanation : explanation) + runtimeHeading + JSON.stringify(facts) }
  }
  // This is an advisory time target for the model's own first response.
  // No timer, send, retry, deadline cancellation or output cap is attached.
  if (draft.requestStage === 'incoming') {
    const start = meta?.attemptAt ?? meta?.requestedAt ?? at
    const spent = Number.isFinite(start) ? Math.max(0, Math.floor(at - start)) : 0
    return { ...draft, messages, firstReplyMs: Math.max(0, firstReplyTargetMs - spent) }
  }
  return { ...draft, messages }
}
