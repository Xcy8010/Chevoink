import { describe, expect, it } from 'vitest'
import { buildParagraphReviewRows } from '../../src/features/studio/components/diff'
import {
  alignedReviewRows, advanceAgentAlignedReview, createReviewAlignment, editAlignedReview, resolveAlignedReview, validateReviewAlignment,
  type ReviewAlignment, type ExactReviewEdit,
} from '../../src/features/studio/components/review-alignment'

const from = (before: string, after: string, author = false) => createReviewAlignment(buildParagraphReviewRows(before, after), author)
const edit = (alignment: ReviewAlignment, previous: string, next: string, exact?: ExactReviewEdit) =>
  editAlignedReview(alignment, previous, next, buildParagraphReviewRows(previous, next), exact)!
const unit = (alignment: ReviewAlignment, kind: 'added' | 'removed', text: string) => {
  const index = alignedReviewRows(alignment).find(row => row.kind === kind && row.text === text)?.unitIndex
  if (index == null) throw new Error('review unit missing')
  return index
}
const decide = (alignment: ReviewAlignment, kind: 'added' | 'removed', text: string, decision: 'accept' | 'reject') =>
  resolveAlignedReview(alignment, unit(alignment, kind, text), decision)!

describe('persistent paragraph alignment', () => {
  it('keeps an independent insertion between adjacent Agent replacements', () => {
    const a = edit(from('A\nB', 'X\nY'), 'X\nY', 'X\nUSER\nY')
    expect(a.before).toBe('A\nB')
    expect(a.after).toBe('X\nUSER\nY')
    expect(a.alignment.filter(p => p.before.join() !== p.after.join()).map(p => [p.before, p.after])).toEqual([
      [['A'], ['X']], [[], ['USER']], [['B'], ['Y']],
    ])
    const y = decide(a.alignment, 'added', 'Y', 'reject')
    expect(y.after).toBe('X\nUSER\nB')
    expect(decide(y.alignment, 'added', 'USER', 'reject').after).toBe('X\nB')
    const user = decide(a.alignment, 'added', 'USER', 'reject')
    expect(user.after).toBe('X\nY')
    expect(decide(user.alignment, 'added', 'Y', 'reject').after).toBe('X\nB')
    const x = decide(a.alignment, 'added', 'X', 'accept')
    expect(x.before).toBe('X\nB')
    expect(decide(x.alignment, 'added', 'Y', 'reject').after).toBe('X\nUSER\nB')
  })
  it('preserves author baseline across subsequent edits, while only rebasing the AI unit actually edited', () => {
    const a = edit(from('A\nB', 'X\nY'), 'X\nY', 'AUTHOR\nY')
    expect(a.before).toBe('X\nB')
    const b = edit(a.alignment, a.after, 'AUTHOR2\nY')
    expect(b.before).toBe('X\nB')
    expect(decide(b.alignment, 'added', 'Y', 'reject').after).toBe('AUTHOR2\nB')
    expect(decide(b.alignment, 'added', 'AUTHOR2', 'reject').after).toBe('X\nY')
  })
  it('preserves exact repeated-line identity when a new duplicate is inserted', () => {
    const a = edit(from('A\nB', 'X\nX'), 'X\nX', 'X\nX\nX', { start: 2, end: 2, replacement: 'X\n' })
    expect(a.alignment.map(p => p.before)).toEqual([['A'], [], ['B']])
    expect(a.alignment.map(p => p.after)).toEqual([['X'], ['X'], ['X']])
    expect(resolveAlignedReview(a.alignment, 2, 'reject')!.after).toBe('X\nX\nB')
    expect(resolveAlignedReview(a.alignment, 1, 'reject')!.after).toBe('X\nX')
  })
  it('retains deletion-only history while typing into fully emptied current text', () => {
    const a = edit(from('original', ''), '', 'new', { start: 0, end: 0, replacement: 'new' })
    expect(a.alignment.map(p => [p.before, p.after])).toEqual([[['original'], []], [[], ['new']]])
    expect(decide(a.alignment, 'removed', 'original', 'reject').after).toBe('original\nnew')
    expect(decide(a.alignment, 'added', 'new', 'reject').after).toBe('')
  })
  it('supports a split, then a merge, without moving an unrelated replacement', () => {
    const split = edit(from('A\nB', 'XY\nZ'), 'XY\nZ', 'X\nY\nZ', { start: 1, end: 1, replacement: '\n' })
    expect(split.before).toBe('XY\nB')
    expect(decide(split.alignment, 'added', 'Z', 'reject').after).toBe('X\nY\nB')
    const merged = edit(from('A\nB\nC', 'X\nY\nZ'), 'X\nY\nZ', 'XY\nZ', { start: 1, end: 2, replacement: '' })
    expect(merged.before).toBe('X\nY\nC')
    expect(decide(merged.alignment, 'added', 'XY', 'reject').after).toBe('X\nY\nZ')
    expect(decide(merged.alignment, 'added', 'Z', 'reject').after).toBe('XY\nC')
  })
  it('retains independent author units through later Agent changes and restores author text when touched', () => {
    const first = edit(from('A\nB', 'X\nY'), 'X\nY', 'X\nUSER\nY')
    const next = 'XX\nUSER2\nY'
    const agent = advanceAgentAlignedReview(first.alignment, first.after, next, buildParagraphReviewRows(first.after, next))!
    expect(agent.before).toBe('A\nUSER\nB')
    expect(decide(agent.alignment, 'added', 'USER2', 'reject').after).toBe('XX\nUSER\nY')
    const unaffected = advanceAgentAlignedReview(first.alignment, first.after, 'XX\nUSER\nY', buildParagraphReviewRows(first.after, 'XX\nUSER\nY'))!
    expect(unaffected.before).toBe('A\nB')
    expect(decide(unaffected.alignment, 'added', 'USER', 'reject').after).toBe('XX\nY')
  })
  it('validates reconstruction through mixed insertions and accept/reject sequences', () => {
    for (let n = 1; n < 50; n++) {
      const old = Array.from({ length: 20 }, (_, i) => `old-${i}`)
      const current = old.map((line, i) => i % 3 ? line : `ai-${i}`)
      const after = [...current]; after.splice(n % 19 + 1, 0, `user-${n}`)
      const a = edit(from(old.join('\n'), current.join('\n')), current.join('\n'), after.join('\n'))
      expect(a.after).toBe(after.join('\n'))
      expect(a.before).toBe(old.join('\n'))
      const b = decide(a.alignment, 'added', `user-${n}`, 'reject')
      expect(b.after).toBe(current.join('\n'))
      const c = decide(b.alignment, 'added', 'ai-0', 'reject')
      expect(c.after).toBe([old[0], ...current.slice(1)].join('\n'))
      expect(validateReviewAlignment(c.alignment, c.before, c.after)).toBe(true)
    }
  })
  it('normalizes CRLF while preserving blank separators, including a trailing newline', () => {
    const a = edit(from('A\r\n\r\nB\r\n', 'X\r\n\r\nY\r\n'), 'X\r\n\r\nY\r\n', 'X\r\n\r\n\r\nUSER\r\nY\r\n', { start: 5, end: 5, replacement: '\r\nUSER\r\n' })
    expect(a.after).toBe('X\n\n\nUSER\nY\n')
    expect(validateReviewAlignment(JSON.parse(JSON.stringify(a.alignment)), a.before, a.after)).toBe(true)
    expect(validateReviewAlignment(a.alignment, a.before, 'stale')).toBe(false)
    expect(validateReviewAlignment([{ before: ['X\nY'], after: ['Z'] }], 'X\nY', 'Z')).toBe(false)
  })
  it('canonicalizes a sole remaining blank current row for subsequent typing', () => {
    const a: ReviewAlignment = [{ before: ['old'], after: [''] }]
    const b = edit(a, '', 'new', { start: 0, end: 0, replacement: 'new' })
    expect(b.after).toBe('new')
    expect(b.before).toBe('old')
    expect(validateReviewAlignment(b.alignment, b.before, b.after)).toBe(true)
  })
  it('reconstructs arbitrary exact character edits across repeated lines and blanks', () => {
    let seed = 7
    const random = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n }
    for (let i = 0; i < 300; i++) {
      const before = 'A\nB\n\nA\nC\n\n'
      const current = 'X\nY\n\nX\nZ\n\n'
      const start = random(current.length + 1), end = start + random(current.length - start + 1)
      const replacement = ['', '\n', 'X', 'X\nX', '\nUSER\n'][random(5)]
      const after = current.slice(0, start) + replacement + current.slice(end)
      const a = edit(from(before, current), current, after, { start, end, replacement })
      expect(a?.after, JSON.stringify({start,end,replacement})).toBe(after)
      expect(validateReviewAlignment(a.alignment, a.before, a.after)).toBe(true)
    }
  })
  it('does not retarget a stale range or an invalid decision', () => {
    const a = from('A\nB', 'X\nY')
    expect(editAlignedReview(a, 'X\nY', 'X\nZ', buildParagraphReviewRows('X\nY', 'X\nZ'), { start: 0, end: 1, replacement: 'Z' })).toBeNull()
    expect(resolveAlignedReview(a, 9, 'reject')).toBeNull()
  })
  it('preserves neighboring identities across large repetitive drafts and sequential resolve order', () => {
    const old = Array.from({ length: 600 }, (_, i) => i % 12 ? 'repeat' : `old-${i}`)
    const now = [...old]
    now[240] = 'X'; now[241] = 'Y'
    const next = [...now]; next.splice(241, 0, 'USER')
    const a = edit(from(old.join('\n'), now.join('\n')), now.join('\n'), next.join('\n'))
    expect(a.after).toBe(next.join('\n'))
    expect(validateReviewAlignment(a.alignment, a.before, a.after)).toBe(true)
    const y = decide(a.alignment, 'added', 'Y', 'reject')
    const expected = [...next]; expected[242] = 'repeat'
    expect(y.after).toBe(expected.join('\n'))
    const user = decide(y.alignment, 'added', 'USER', 'reject')
    expected.splice(241, 1)
    expect(user.after).toBe(expected.join('\n'))
  })
})
