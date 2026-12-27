import { describe, expect, it } from 'vitest'
import { replacementDraftSchema, replacementStep, type ReplacementDraft } from '../../api/lib/agent/replacement-draft.js'

it.each(['chapter_append', 'chapter_edit_range'])('blocks an implicit %s while a chapter replacement owns the target', action => {
  const draft: ReplacementDraft = { action: 'chapter_write', target: 'b', version: '7', parts: ['暂存内容'], key: 'book' }
  expect(replacementStep(draft, action, { content: '尾段' })).toMatchObject({ kind: 'defer' })
  expect(replacementStep(draft, action, { content: '尾段' }, 'b', 7)).toMatchObject({ kind: 'defer' })
  expect(replacementStep(draft, action, { content: '尾段' }, 'a', 2)).toBeUndefined()
})

describe.each(['chapter_write', 'plan_save'] as const)('%s staged replacement', action => {
  const id = action === 'chapter_write' ? { chapterId: 'a' } : { planId: 'a' }
  const initial = { ...id, content: '原目标第一段', writeBatchId: 'replace:book:1' }
  const final = { ...id, content: '最后一段', writeBatchId: 'replace:book:2', writeBatchFinal: true }
  const saved: ReplacementDraft = { action, target: 'a', version: '1', key: 'book', parts: [initial.content] }

  it('requires a version and retains the exact prior parts through serialization', () => {
    expect(replacementStep(undefined, action, initial, 'a')).not.toHaveProperty('draft')
    const step = replacementStep(undefined, action, initial, 'a', 1)
    expect(step).toMatchObject({ kind: 'defer', draft: saved })
    const restored = replacementDraftSchema.parse(JSON.parse(JSON.stringify(step)).draft)
    expect(replacementStep(restored, action, final, 'a', 1)).toEqual({ kind: 'commit', content: initial.content + '\n\n' + final.content })
    expect(restored).toEqual(saved)
  })

  it('never treats an orphan, replay, gap, append or cross-target fragment as a new draft or a commit', () => {
    for (const decision of [
      replacementStep(undefined, action, final, 'a', 1),
      replacementStep(saved, action, initial, 'a', 1),
      replacementStep(saved, action, { ...final, writeBatchId: 'replace:book:3' }, 'a', 1),
      replacementStep(saved, action, { ...final, writeBatchId: 'replace:other:2' }, 'a', 1),
      replacementStep(saved, action, { ...id, content: '缺少段号' }, 'a', 1),
      replacementStep(saved, action, { ...final, content: ' ' }, 'a', 1),
      replacementStep(saved, action, final, 'b', 1),
      replacementStep(saved, action === 'chapter_write' ? 'chapter_append' : action, { ...final, mode: 'append' }, 'a', 1),
    ]) {
      expect(decision?.kind).toBe('defer')
      expect(decision).not.toHaveProperty('draft')
    }
    expect(saved.parts).toEqual([initial.content])
  })

  it('refuses a stale final even after rereading and starts an independent edition on the new baseline', () => {
    expect(replacementStep(saved, action, final, 'a', 2)).toMatchObject({ kind: 'defer', reason: expect.stringContaining('版本已变化') })
    expect(replacementStep(saved, action, initial, 'a', 2)).not.toHaveProperty('draft')
    const fresh = { ...initial, writeBatchId: 'replace:new:1', content: '按新版本重新起草' }
    expect(replacementStep(saved, action, fresh, 'a', 2)).toMatchObject({
      kind: 'defer', draft: { ...saved, version: '2', key: 'new', parts: [fresh.content] },
    })
  })
})
