import type { InkCommand } from '../../../../shared/contracts/ink-assistant'
import { containsCredential } from '../../../../shared/ink-chat-privacy'
import type { createInkOutbox, Submission } from './ink-outbox'
import { retryEnvelope, retryLifetime } from './retry-envelope'

type Outbox = ReturnType<typeof createInkOutbox>
type Item = { command: InkCommand; at: string; before?: string }

// A refresh can interrupt the very first POST. Hand off an ordinary chat
// to tab storage before retiring its draft or making the request. A restored
// submission still requires an explicit retry and a server status check.
const writing = new WeakMap<Outbox, Promise<void>>()
function track(box: Outbox, work: Promise<void>) {
  writing.set(box, work)
  void work.then(() => {
    if (writing.get(box) === work) writing.delete(box)
  })
}

export function pendingChatSave(box: Outbox) {
  const current = writing.get(box)
  if (!current) return
  return current.then((): Promise<void> | undefined => {
    if (writing.get(box) !== current) return pendingChatSave(box)
  })
}

// Approval buttons and device receipts never become replayable messages.
function eligible({ command: { action, formId }, prepare, deviceApplied }: Submission) {
  return !prepare && !deviceApplied && !formId && action.kind === 'chat' &&
    !action.device && !action.deviceCheck && !action.deviceReceipt && !action.coverQuestionId && !action.image?.revise &&
    !containsCredential(action.text) && !action.attachments?.some(file => containsCredential(file.name)) &&
    (!action.document || !containsCredential(action.document.name) && !containsCredential(action.document.text))
}

async function readItems(saved: string, epoch: number) {
  const { inkCommand } = await import('../../../../shared/contracts/ink-assistant')
  const items: Item[] = []
  for (const item of JSON.parse(saved)) {
    const parsed = inkCommand.safeParse(item?.command)
    if (parsed.success && parsed.data.epoch === epoch && eligible({ command: parsed.data }) &&
      typeof item.at === 'string' && Math.abs(Date.now() - Date.parse(item.at)) < retryLifetime) {
      const before = typeof item.before === 'string' ? item.before : undefined
      items.push({ command: parsed.data, at: item.at, before })
    }
  }
  return items
}

export function keepFailedChats(box: Outbox, device: string | null) {
  const { owner, epoch } = box
  if (!owner || epoch === undefined || !device) return
  const cache = retryEnvelope(JSON.stringify([owner, device, epoch]))
  let active = true
  let ready = false
  let previous: (string | Submission)[] = []
  function save() {
    if (!ready || !active) return
    const rows = Array.from(box.read().slots, ([id, row]) => ({
      id, submission: row?.retry ?? row?.sending, at: row?.turn.at,
    }))
    // Keep the first later send after each group of failures. If it
    // arrives first, the restored group belongs before its server echo.
    const sequence: (string | Submission)[] = []
    for (const [i, { id, submission }] of rows.entries()) {
      if (submission) sequence.push(submission)
      else if (rows[i - 1]?.submission) sequence.push(id)
    }
    if (previous.length === sequence.length && previous.every((item, i) => item === sequence[i])) return
    previous = sequence
    const items: Item[] = []
    let before: string | undefined
    let size = 0
    for (const { id, submission, at } of rows.reverse()) {
      if (!submission || !at) { before = id; continue }
      let { command } = submission
      const action = command.action
      if (submission.prepare && !submission.deviceApplied && action.kind === 'chat' && action.deviceCheck) {
        const chat = { ...action }
        delete chat.device
        delete chat.deviceCheck
        command = { ...command, action: chat }
      } else if (submission.prepare || submission.deviceApplied) continue
      if (!eligible({ command })) continue
      // Leave space for encryption, base64 and unrelated tab state. A large
      // file must not evict the newer failures the author can still retry.
      const length = JSON.stringify(command).length
      if (size + length > 2_600_000) continue
      size += length
      items.push({ command, at, before })
    }
    if (items.length) track(box, cache.save(JSON.stringify(items.reverse())))
    else cache.clear()
  }
  const unsubscribe = box.subscribe(save)
  // Defer reading the slot until the owner survives React's mount probe.
  const generation = box.generation()
  track(box, Promise.resolve().then(async () => {
    if (!active) return
    const saved = await cache.read()
    if (saved && active) {
      const rows = await readItems(saved, epoch).catch(() => [])
      if (active && generation === box.generation()) box.restore(rows)
    }
    ready = true
    save()
  }))
  return () => {
    active = false
    unsubscribe()
    if (ready) cache.clear()
  }
}
