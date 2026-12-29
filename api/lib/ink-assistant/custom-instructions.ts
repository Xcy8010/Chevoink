import { createHash } from 'node:crypto'
import { INK_CUSTOM_INSTRUCTIONS_MAX } from '../../../shared/contracts/ink-assistant.js'
import { advanceMemory, contextRevision } from './archive.js'
import { containsCredential } from './disclosure.js'
import { privateMemory } from './decisions.js'
import type { Account, ControlAccount } from './store.js'

type Document = Pick<ControlAccount, 'customInstructions' | 'customInstructionsRevision'>
export const customInstructionsLimit = '说明已接近容量，请合并重复设定或修改旧规则后再保存。'

export function customInstructionsStamp(account: Document) {
  return createHash('sha256').update(JSON.stringify([account.customInstructionsRevision ?? 0, account.customInstructions ?? ''])).digest('hex').slice(0, 16)
}

export function hasCustomRule(document: string | undefined, value: string) {
  return !!document && !!value && document.split('\n').some(line => line.trim() === value.trim())
}

export function customInstructionsUndo(account: ControlAccount) {
  const undo = account.customInstructionsPrevious
  if (!undo) return
  return { text: undo.text, available: undo.revision === account.customInstructionsRevision &&
    undo.text !== (account.customInstructions ?? '') }
}

type Update = { ok: true; changed: boolean; stamp: string } | { ok: false; message: string }

// The editor and model update share this exact versioned boundary. Only the
// last automatic maintenance's prior document is recoverable, not a second
// notebook or a transcript copy.
export function setCustomInstructions(account: Account, value: string, mode: 'manual' | 'automatic' | 'restore', origin?: string): Update {
  value = value.trim()
  if (value.length > INK_CUSTOM_INSTRUCTIONS_MAX) return { ok: false, message: customInstructionsLimit }
  if (value.includes('\0') || containsCredential(value) || privateMemory(value))
    return { ok: false, message: '说明中包含敏感内容，请移除后保存。' }
  const current = account.customInstructions ?? ''
  if (current === value) return { ok: true, changed: false, stamp: customInstructionsStamp(account) }
  const before = contextRevision(account)
  const revision = (account.customInstructionsRevision ?? 0) + 1
  if (mode === 'automatic') {
    const previous = account.customInstructionsPrevious
    const original = origin && previous?.origin === origin && previous.revision === account.customInstructionsRevision ? previous.text : current
    account.customInstructionsPrevious = { text: original, revision, ...(origin && { origin }) }
  } else if (mode === 'restore' || !value) delete account.customInstructionsPrevious
  if (value) account.customInstructions = value
  else delete account.customInstructions
  account.customInstructionsRevision = revision
  account.version++
  advanceMemory(account, before)
  return { ok: true, changed: true, stamp: customInstructionsStamp(account) }
}

export type InstructionEdit = { before: string; after: string }

function uniqueEdits(document: string, edits: InstructionEdit[]) {
  const spans = edits.map(edit => {
    const start = document.indexOf(edit.before)
    return { ...edit, start, end: start + edit.before.length }
  }).sort((a, b) => a.start - b.start)
  if (spans.some((edit, index) => !edit.before.trim() || edit.start < 0 ||
      document.indexOf(edit.before, edit.start + 1) >= 0 ||
      index > 0 && spans[index - 1].end > edit.start)) return undefined
  let value = document
  for (const edit of spans.reverse()) value = value.slice(0, edit.start) + edit.after + value.slice(edit.end)
  return value
}

// Edits are checked against the real old document simultaneously. A model
// never supplies an arbitrary full replacement; every untouched byte survives.
export function editedInstructions(document: string, mode: 'append' | 'replace' | 'consolidate',
  value: string, before?: string, edits?: InstructionEdit[]) {
  if (mode === 'replace') return before && !edits ? uniqueEdits(document, [{ before, after: value }]) : undefined
  if (!value.trim() || before || mode === 'append' && edits) return undefined
  if (mode === 'consolidate') {
    if (document.length + value.length + 1 < INK_CUSTOM_INSTRUCTIONS_MAX * .9 || !edits?.length || edits.some(edit => !edit.after.trim() || edit.after.length >= edit.before.length)) return
    const changed = uniqueEdits(document, edits)
    if (changed === undefined) return
    document = changed
  }
  return hasCustomRule(document, value) ? document : [document.trim(), value.trim()].filter(Boolean).join('\n')
}
