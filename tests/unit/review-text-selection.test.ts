import { expect, it } from 'vitest'
import { reviewDocumentEdit, reviewDocumentEdits, reviewLineStarts, reviewRangeEdit } from '../../src/features/studio/components/review-text-selection'
it('maps the native document selection to exact offsets and preserves untouched CRLF', () => {
  const base = '甲\r\n乙\r\n丙'
  expect(reviewLineStarts(base)).toEqual([0, 3, 6])
  expect(reviewDocumentEdit(base, '甲\n编辑\n丙', { start: 2, end: 3 })).toEqual({ content: '甲\r\n编辑\r\n丙', exact: { start: 3, end: 4, replacement: '编辑' } })
})
it('prefers the actual selected duplicate range over guessing from equal text', () => {
  expect(reviewRangeEdit('甲\n甲\n甲','甲\n甲',{start:2,end:4})).toEqual({start:2,end:4,replacement:''})
})

it('preserves independent normalized range edits and raw CRLF across recovery', () => {
  const previous = 'X\r\nY\r\nZ'
  const edits = [{ start: 1, end: 1, replacement: '!' }, { start: 6, end: 6, replacement: '?' }]
  const recovered = JSON.parse(JSON.stringify({ edits }))
  expect(reviewDocumentEdits(previous, 'X!\nY\nZ?', recovered.edits)).toEqual({ content: 'X!\r\nY\r\nZ?', edits: [
    {start:1,end:1,replacement:'!'}, {start:8,end:8,replacement:'?'}
  ] })
  expect(reviewDocumentEdits(previous, 'X!\nY\nZ?', [{start:3,end:0,replacement:'!'}])).toBeNull()
})
