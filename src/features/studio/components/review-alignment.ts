import type { ParagraphReviewRow } from './diff'

export type ReviewAlignmentPart = { before: string[]; after: string[]; author?: true }
export type ReviewAlignment = ReviewAlignmentPart[]
export type AlignedReviewResult = { before: string; after: string; alignment: ReviewAlignment }
export type ExactReviewEdit = { start: number; end: number; replacement: string }

const normalize = (text: string) => text.replace(/\r\n/g, '\n')
const lines = (text: string) => text === '' ? [] : normalize(text).split('\n')
const same = (a: string[], b: string[]) => a.length === b.length && a.every((line, i) => line === b[i])
const changed = (part: ReviewAlignmentPart) => !same(part.before, part.after)
const result = (input: ReviewAlignment): AlignedReviewResult => {
  const beforeLines = input.flatMap(part => part.before), afterLines = input.flatMap(part => part.after)
  const emptyBefore = beforeLines.length === 1 && beforeLines[0] === ''
  const emptyAfter = afterLines.length === 1 && afterLines[0] === ''
  // Text '' has zero current paragraphs. A resolution can leave one
  // surviving empty line, which is indistinguishable from an empty document;
  // canonicalize it so subsequent typing can use the empty-side insertion path.
  const alignment = emptyBefore || emptyAfter ? input.flatMap(part => {
    const before = emptyBefore ? [] : part.before, after = emptyAfter ? [] : part.after
    return before.length || after.length ? [{ ...part, before, after }] : []
  }) : input
  return { before: beforeLines.join('\n'), after: afterLines.join('\n'), alignment }
}
const copyPart = (part: ReviewAlignmentPart): ReviewAlignmentPart => ({
  before: [...part.before], after: [...part.after], ...(part.author ? { author: true as const } : {}),
})

/** Legacy review rows establish the first alignment only; subsequent edits keep
 * these unit boundaries instead of inferring them from ambiguous whole text. */
export function createReviewAlignment(rows: ParagraphReviewRow[], author = false): ReviewAlignment {
  const alignment: ReviewAlignment = []
  let active: number | null = null
  for (const row of rows) {
    if (row.kind === 'unchanged') {
      alignment.push({ before: [row.text], after: [row.text] })
      active = null
      continue
    }
    if (active !== row.unitIndex || !alignment.length) {
      alignment.push({ before: [], after: [], ...(author ? { author: true as const } : {}) })
      active = row.unitIndex
    }
    alignment[alignment.length - 1][row.kind === 'removed' ? 'before' : 'after'].push(row.text)
  }
  return alignment
}

export function validateReviewAlignment(value: unknown, before: string, after: string): value is ReviewAlignment {
  if (!Array.isArray(value)) return false
  for (const part of value) {
    if (!part || typeof part !== 'object' || !Array.isArray(part.before) || !Array.isArray(part.after) ||
        (!part.before.length && !part.after.length) || (part.author !== undefined && part.author !== true) ||
        ![...part.before, ...part.after].every(line => typeof line === 'string' && !line.includes('\n'))) return false
  }
  const rebuilt = result(value as ReviewAlignment)
  return rebuilt.before === normalize(before) && rebuilt.after === normalize(after)
}

const anchor = (rows: string[]) => Math.max(0, rows.findIndex(row => Boolean(row.trim())))
export function alignedReviewRows(alignment: ReviewAlignment): ParagraphReviewRow[] {
  let unitIndex = 0
  return result(alignment).alignment.flatMap<ParagraphReviewRow>(part => {
    if (!changed(part)) return part.after.map(text => ({ kind: 'unchanged', text, unitIndex: null, unitAnchor: false }))
    const unit = unitIndex++
    return [
      ...part.before.map((text, i) => ({ kind: 'removed' as const, text, unitIndex: unit, unitAnchor: !part.after.length && i === anchor(part.before) })),
      ...part.after.map((text, i) => ({ kind: 'added' as const, text, unitIndex: unit, unitAnchor: i === anchor(part.after) })),
    ]
  })
}

export function resolveAlignedReview(alignment: ReviewAlignment, unitIndex: number, decision: 'accept' | 'reject'): AlignedReviewResult | null {
  let current = 0, found = false
  const resolved = result(alignment).alignment.flatMap(part => {
    if (!changed(part) || current++ !== unitIndex) return [copyPart(part)]
    found = true
    const surviving = decision === 'accept' ? part.after : part.before
    return surviving.map(line => ({ before: [line], after: [line] }))
  })
  return found ? result(resolved) : null
}

function paragraphPieces(input: string[]): string[][] {
  const pieces: string[][] = []
  let pending: string[] = []
  for (const line of input) {
    pending.push(line)
    if (line.trim()) { pieces.push(pending); pending = [] }
  }
  if (pending.length) {
    if (pieces.length) pieces[pieces.length - 1].push(...pending)
    else pieces.push(pending)
  }
  return pieces
}

function changedParts(before: string[], after: string[], author: boolean): ReviewAlignment {
  if (same(before, after)) return before.map(line => ({ before: [line], after: [line] }))
  let prefix = 0, suffix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  while (suffix < before.length - prefix && suffix < after.length - prefix &&
      before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++
  const unchanged = (line: string): ReviewAlignmentPart => ({ before: [line], after: [line] })
  const old = paragraphPieces(before.slice(prefix, before.length - suffix))
  const next = paragraphPieces(after.slice(prefix, after.length - suffix))
  const middle: ReviewAlignment = []
  for (let i = 0; i < Math.max(old.length, next.length); i++) {
    middle.push({ before: old[i] ?? [], after: next[i] ?? [], ...(author ? { author: true as const } : {}) })
  }
  return [...before.slice(0, prefix).map(unchanged), ...middle, ...before.slice(before.length - suffix).map(unchanged)]
}

/** Preserve exact positional identity for known insert/replace ranges, including
 * insertion of a line identical to its neighbours. The exact edit is validated
 * against both full strings before using its character offsets. */
function exactEditParts(previous: string, next: string, edit: ExactReviewEdit): ReviewAlignment | null {
  if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) || edit.start < 0 || edit.end < edit.start || edit.end > previous.length ||
      normalize(previous.slice(0, edit.start) + edit.replacement + previous.slice(edit.end)) !== normalize(next)) return null
  const old = lines(previous), current = lines(next)
  const start = normalize(previous.slice(0, edit.start)).length
  const end = normalize(previous.slice(0, edit.end)).length
  const starts: number[] = []
  let offset = 0
  for (const line of old) { starts.push(offset); offset += line.length + 1 }
  let prefix = 0, suffix = 0
  while (prefix < old.length && prefix < current.length && starts[prefix] + old[prefix].length + 1 <= start && old[prefix] === current[prefix]) prefix++
  while (suffix < old.length - prefix && suffix < current.length - prefix &&
      starts[old.length - suffix - 1] >= end && old[old.length - suffix - 1] === current[current.length - suffix - 1]) suffix++
  // A boundary insertion can leave the adjacent text intact even when the
  // separator itself is the edited character.
  while (prefix < old.length - suffix && prefix < current.length - suffix &&
      starts[prefix] + old[prefix].length <= start && old[prefix] === current[prefix]) prefix++
  while (suffix < old.length - prefix && suffix < current.length - prefix &&
      starts[old.length - suffix - 1] >= end - 1 && old[old.length - suffix - 1] === current[current.length - suffix - 1]) suffix++
  const before = old.slice(prefix, old.length - suffix), after = current.slice(prefix, current.length - suffix)
  const equal = (line: string): ReviewAlignmentPart => ({ before: [line], after: [line] })
  return [...old.slice(0, prefix).map(equal), ...(before.length || after.length ? [{ before, after }] : []),
    ...old.slice(old.length - suffix).map(equal)]
}

/** Apply a new author revision to the current side of an existing alignment.
 * Only units whose actual current text the edit touched are rebased to author
 * baseline; true insertions between units remain independent additions.
 * Existing author units retain their own original comparison baseline.
 */
function updateAlignment(alignment: ReviewAlignment, previousAfter: string, nextAfter: string,
  editRows: ParagraphReviewRow[], author: boolean, exact?: ExactReviewEdit): AlignedReviewResult | null {
  const initial = result(alignment)
  if (initial.after !== normalize(previousAfter)) return null
  alignment = initial.alignment
  if (normalize(previousAfter) === normalize(nextAfter)) return result(alignment.map(copyPart))
  const edits = exact ? exactEditParts(previousAfter, nextAfter, exact) : createReviewAlignment(editRows, true)
  if (!edits || !validateReviewAlignment(edits, previousAfter, nextAfter)) return null

  const replacements: Array<{ rows: string[]; touched: boolean; merge?: number }> = []
  const inserts = new Map<number, string[]>()
  let merge = 0
  for (const part of edits) {
    if (!changed(part)) {
      for (const line of part.before) replacements.push({ rows: [line], touched: false })
    } else if (!part.before.length) {
      const at = replacements.length
      inserts.set(at, [...(inserts.get(at) ?? []), ...part.after])
    } else {
      const mergeId = part.before.filter(line => line.trim()).length > 1 && part.after.filter(line => line.trim()).length === 1 ? ++merge : undefined
      part.before.forEach((_, index) => {
        const rows = index === part.before.length - 1 ? part.after.slice(index) : part.after.slice(index, index + 1)
        replacements.push({ rows, touched: true, merge: mergeId })
      })
    }
  }

  const output: ReviewAlignment = []
  let position = 0
  let mergeGroup: { id: number; before: string[]; after: string[] } | undefined
  const flushMerge = () => {
    if (mergeGroup) {
      output.push({ before: mergeGroup.before, after: mergeGroup.after, ...(author ? { author: true as const } : {}) })
      mergeGroup = undefined
    }
  }
  const appendInsertion = (at: number) => {
    const addition = inserts.get(at)
    if (addition) { flushMerge(); output.push(...changedParts([], addition, author)); inserts.delete(at) }
  }

  for (const part of alignment) {
    if (!part.after.length) {
      flushMerge()
      output.push(copyPart(part))
      continue
    }
    appendInsertion(position)
    let touched = false
    const updated: string[] = []
    let mergeId: number | undefined
    for (let i = 0; i < part.after.length; i++) {
      if (i > 0 && inserts.has(position)) {
        updated.push(...inserts.get(position)!)
        inserts.delete(position)
        touched = true
      }
      const edit = replacements[position++]
      if (!edit) return null
      touched ||= edit.touched
      if (edit.merge !== undefined) mergeId = edit.merge
      updated.push(...edit.rows)
    }
    if (!touched) {
      flushMerge()
      output.push(copyPart(part))
      continue
    }
    const baseline = Boolean(part.author) === author ? part.before : part.after
    if (mergeId !== undefined) {
      if (mergeGroup?.id !== mergeId) { flushMerge(); mergeGroup = { id: mergeId, before: [], after: [] } }
      mergeGroup.before.push(...baseline)
      mergeGroup.after.push(...updated)
    } else {
      flushMerge()
      output.push(...changedParts(baseline, updated, author))
    }
  }
  flushMerge()
  appendInsertion(position)
  if (position !== replacements.length || inserts.size) return null
  const rebuilt = result(output)
  return rebuilt.after === normalize(nextAfter) ? rebuilt : null
}

export function editAlignedReview(alignment: ReviewAlignment, previousAfter: string, nextAfter: string,
  editRows: ParagraphReviewRow[], exact?: ExactReviewEdit): AlignedReviewResult | null {
  return updateAlignment(alignment, previousAfter, nextAfter, editRows, true, exact)
}

/** A later Agent receipt never absorbs an untouched author unit. For a touched
 * author unit, compare against the text the author had actually written. */
export function advanceAgentAlignedReview(alignment: ReviewAlignment, previousAfter: string, nextAfter: string,
  editRows: ParagraphReviewRow[]): AlignedReviewResult | null {
  return updateAlignment(alignment, previousAfter, nextAfter, editRows, false)
}
