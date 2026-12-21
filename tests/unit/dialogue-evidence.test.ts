import { expect, it } from 'vitest'
import { dialogueEvidence } from '../../api/lib/agent/tools/creative-review.js'

it('counts only quoted sentences against explicit unambiguous dialogue limits', () => {
  const rule = '检查每句对白是否超过十二字。'
  const source = '“一二三四五六七八九十，十一二。走吗？”'
  expect(dialogueEvidence(rule, source)).toContain('13 字')
  expect(dialogueEvidence('每句台词不超过13字',source)).toBeUndefined()
  expect(dialogueEvidence(rule+'每句对白最多8字',source)).toBeUndefined()
  expect(dialogueEvidence('检查对白',source)).toBeUndefined()
  expect(dialogueEvidence(rule,'一二三四五六七八九十，十一二。')).toBeUndefined()
})
