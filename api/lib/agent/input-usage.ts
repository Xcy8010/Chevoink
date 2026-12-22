import { createHash } from 'node:crypto'

type Body = Record<string, unknown>
const size = (value: unknown) => value == null ? 0 : Buffer.byteLength(JSON.stringify(value))
const record = (value: unknown): Body => value && typeof value === 'object' ? value as Body : {}

/** Transport diagnostics only. Never feed estimates back into a receipt or a wallet.
 * Keep a bounded, process-local last observation (hashes and sizes only). */
type Part = { hash: string; bytes: number; kind: string }
const previous = new Map<string, Part[]>()
function part(kind: string, value: unknown): Part {
  const json = JSON.stringify(value)
  return { kind, bytes: Buffer.byteLength(json), hash: createHash('sha256').update(json).digest('hex') }
}

export function inputUsageProfile(body: Body, requestBytes: number, reported: number | null, cached: number | null,
  window?: number, series?: string) {
  const items = body.messages ?? body.input
  const messages = Array.isArray(items) ? items : []
  const parts: Part[] = []
  if (body.tools) parts.push(part('tools', body.tools))
  const toolBytes = parts[0]?.bytes ?? 0
  if (body.instructions) parts.push(part('system', body.instructions))
  let results = 0, assistant = 0, media = false
  for (const message of messages) {
    const { role, type, content } = record(message)
    const kind = role === 'tool' || type === 'function_call_output' ? 'result'
      : role === 'assistant' || type === 'reasoning' || type === 'function_call' ? 'assistant'
      : role === 'system' || role === 'developer' ? 'system' : 'user'
    if (Array.isArray(content) && content.some(p => ['image_url', 'input_image', 'input_audio', 'input_file'].includes(String(record(p).type)))) media = true
    const entry = part(kind, message)
    parts.push(entry)
    if (kind === 'result') results += entry.bytes
    if (kind === 'assistant') assistant += entry.bytes
  }
  const prior = series ? previous.get(series) : undefined
  let commonBytes = 0, i = 0
  if (prior) while (i < parts.length && parts[i].hash === prior[i]?.hash) commonBytes += parts[i++].bytes
  if (series) {
    previous.delete(series)
    if (previous.size >= 128) previous.delete(previous.keys().next().value!)
    previous.set(series, parts)
  }
  const anomaly = window && cached != null && cached > window ? 'cache_above_window'
    : window && reported != null && reported > window ? 'input_above_window'
    : !media && reported != null && reported > requestBytes ? 'text_input_above_bytes' : null
  return { requestBytes, toolBytes, toolResultBytes: results, assistantBytes: assistant,
    messages: messages.length, media, inputBytes: messages.length ? undefined : size(items),
    commonBlockBytes: prior ? commonBytes : null, firstChangedBlock: prior ? parts[i]?.kind ?? (prior[i] ? 'removed' : null) : undefined,
    reportedInput: reported, reportedCached: cached, window, anomaly }
}
