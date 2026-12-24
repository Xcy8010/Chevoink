import { describe, expect, it } from 'vitest'
import { buildParagraphReviewRows, resolveParagraphReview } from '../../src/features/studio/components/diff'

describe('paragraph review decisions', () => {
  it('resolves exactly one of three adjacent replacement paragraphs', () => {
    const before = 'head\nold A\nold B\nold C\ntail'
    const after = 'head\nnew A\nnew B\nnew C\ntail'
    expect(buildParagraphReviewRows(before, after).filter(r => r.unitAnchor)).toHaveLength(3)
    const decision = resolveParagraphReview(before, after, 1, 'accept')
    expect(decision.before).toBe('head\nold A\nnew B\nold C\ntail')
    expect(decision.after).toBe(after)
    // Rejecting all remaining changes restores the updated baseline.
    expect(resolveParagraphReview(decision.before, after, 0, 'reject').after).toBe('head\nold A\nnew B\nnew C\ntail')
    const last = resolveParagraphReview(decision.before, 'head\nold A\nnew B\nnew C\ntail', 0, 'reject')
    expect(last.after).toBe(decision.before)
  })
  it('supports excess old-only and new-only paragraphs without altering other rows', () => {
    const before = 'A\nold1\nold2\nold3\nZ'
    const after = 'A\nnew1\nZ'
    const rows = buildParagraphReviewRows(before, after)
    expect(rows.filter(r => r.unitAnchor).map(r => r.kind)).toEqual(['added','removed','removed'])
    expect(resolveParagraphReview(before, after, 1, 'reject').after).toBe('A\nnew1\nold2\nZ')
    expect(resolveParagraphReview(before, after, 2, 'accept').before).toBe('A\nold1\nold2\nZ')
    expect(resolveParagraphReview('','A\nB\nC',1,'accept').before).toBe('B')
    expect(resolveParagraphReview('', 'A\nB\nC',1,'reject').after).toBe('A\nC')
  })
  it('preserves all unchanged separators and reconstructs both sides exactly', () => {
    const before = 'a\n\nbefore\n\nlast\n'
    const after = 'a\n\nnew\n\nlast\n'
    const rows = buildParagraphReviewRows(before,after)
    expect(rows.filter(r=>r.kind!=='added').map(r=>r.text).join('\n')).toBe(before)
    expect(rows.filter(r=>r.kind!=='removed').map(r=>r.text).join('\n')).toBe(after)
    expect(resolveParagraphReview(before,after,0,'reject').after).toBe(before)
  })
  it('only identifies the actual replacement in a 347-paragraph document', () => {
    const lines = Array.from({length:347}, (_, i) => 'line '+i)
    const old = lines.join('\n')
    lines[173] = 'replacement'
    const after = lines.join('\n')
    const rows = buildParagraphReviewRows(old, after)
    expect(rows.filter(r=>r.unitAnchor)).toHaveLength(1)
    expect(rows.filter(r=>r.kind==='unchanged')).toHaveLength(346)
    expect(resolveParagraphReview(old,after,0,'reject').after).toBe(old)
  })
  it('uses unchanged anchors in a large chapter with distant edits', () => {
    const lines = Array.from({length:700}, (_, i) => 'line '+i)
    const old = lines.join('\n')
    lines[1] = 'new first'
    lines[698] = 'new last'
    const after = lines.join('\n')
    expect(buildParagraphReviewRows(old,after).filter(r=>r.unitAnchor)).toHaveLength(2)
    expect(resolveParagraphReview(old,after,1,'reject').after.split('\n')[1]).toBe('new first')
  })
  it('does not consume unchanged repeated-line anchors far away from the edit', () => {
    const lines=Array.from({length:500},(_,i)=>'p'+i)
    lines[0]=lines[250]='repeat'
    const before=lines.join('\n')
    lines[0]='edited first';lines[499]='edited last'
    const after=lines.join('\n'),rows=buildParagraphReviewRows(before,after)
    expect(rows.filter(row=>row.unitAnchor)).toHaveLength(2)
    expect(rows.filter(row=>row.kind==='unchanged')).toHaveLength(498)
    expect(rows.find(row=>row.text==='p2')?.kind).toBe('unchanged')
    expect(resolveParagraphReview(before,after,0,'reject').after.split('\n')[2]).toBe('p2')
  })
  it('keeps exact old/new reconstruction when Myers needs the linear-space fallback',()=>{
    const before=Array.from({length:620},(_,i)=>i===311?'anchor':'old-'+i).join('\n')
    const after=Array.from({length:620},(_,i)=>i===311?'anchor':'new-'+i).join('\n')
    const rows=buildParagraphReviewRows(before,after)
    expect(rows.filter(row=>row.kind!=='added').map(row=>row.text).join('\n')).toBe(before)
    expect(rows.filter(row=>row.kind!=='removed').map(row=>row.text).join('\n')).toBe(after)
    expect(rows.filter(row=>row.kind==='unchanged').map(row=>row.text)).toEqual(['anchor'])
  })
})

import { removeInlineBoundary, editParagraphReview } from '@/features/studio/components/diff'

it('removes the exact neighboring newline, even on empty rows, and retains the resulting insertion point', () => {
  expect(removeInlineBoundary('a\n\n\nb', 1, '', '', true)).toMatchObject({ content: 'a\n\nb', caret: 1 })
  expect(removeInlineBoundary('a\n\n\nb', 1, '', '', false)).toMatchObject({ content: 'a\n\nb', caret: 2 })
  expect(removeInlineBoundary('abc\ndef', 1, 'def', 'edited', true)).toMatchObject({ content: 'abcedited', caret: 3 })
  expect(removeInlineBoundary('abc\r\ndef', 0, 'abc', 'x', false)).toMatchObject({ content: 'xdef', caret: 1 })
  expect(removeInlineBoundary('abc', 0, 'abc', 'x', false)).toBeNull()
  expect(removeInlineBoundary('abc\ndef', 1, 'other', 'x', true)).toBeNull()
})

it('allows replacing an entirely empty current document without dropping historical removals', () => {
  expect(editParagraphReview('first\nsecond','',0,'','replacement')).toEqual({before:'first\nsecond',after:'replacement'})
})
