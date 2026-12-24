import { describe, expect, it } from 'vitest'
import { advanceAgentReview, chapterReviewHasChanges, planReviewHasChanges, recordAuthorChapterSave, recordAuthorPlanSave, rebaseAuthorReview } from '../../src/features/studio/lib/manual-review'
import { buildPendingChapterReview } from '../../src/features/studio/lib/plan-review'
import { buildParagraphReviewRows, resolveParagraphReview } from '../../src/features/studio/components/diff'
import type { ChapterDraftState, PlanPendingReview } from '../../src/features/studio/types'

const draft = (content: string, revision: number, title = '标题'): ChapterDraftState => ({ id: 'c1', title, summary: '', content, revision, status: 'draft', visibility: 'private', orderIndex: 1, localOnly: false })

describe('author save review receipts', () => {
  it('records the initial body baseline and coalesces later confirmed edits', () => {
    const first = recordAuthorChapterSave(undefined, draft('甲\n乙', 1), draft('甲改\n乙\n丙', 2))!
    expect(first.before?.content).toBe('甲\n乙')
    expect(first.after.revision).toBe(2)
    expect(first.runId).toBeNull()
    expect(first.rollbackSnapshot.kind).toBe('restore_chapter')
    const second = recordAuthorChapterSave(first, first.after, draft('甲改完\n丙', 3))!
    expect(second.id).toBe(first.id)
    expect(second.before?.content).toBe('甲\n乙')
    expect(second.after.content).toBe('甲改完\n丙')
    expect(recordAuthorChapterSave(second, second.after, draft('甲\n乙', 4))).toBeNull()
  })

  it('compares all-deleted or newly typed content without removing the chapter', () => {
    const erased = recordAuthorChapterSave(undefined, draft('原文', 4), draft('', 5))!
    expect(erased.before?.content).toBe('原文')
    expect(erased.after.content).toBe('')
    const created = recordAuthorChapterSave(undefined, draft('', 6), draft('正文', 7))!
    expect(created.before?.content).toBe('')
    expect(created.rollbackSnapshot.kind).toBe('restore_chapter')
  })

  it('rejects stale receipts and updates author metadata without rewinding the text review', () => {
    const pending = recordAuthorChapterSave(undefined, draft('甲', 1), draft('乙', 2))!
    expect(recordAuthorChapterSave(pending, draft('甲', 1), draft('迟到文本', 3))).toBe(pending)
    expect(recordAuthorChapterSave(undefined, null, draft('未知正文', 4))).toBeNull()
    const updated = recordAuthorChapterSave(pending, pending.after, draft('乙', 3, '新标题'))!
    expect(updated.before?.title).toBe('新标题')
    expect(updated.after.title).toBe('新标题')
    expect(updated.rollbackSnapshot.chapter.title).toBe('新标题')
  })

  it('rebases the touched Agent paragraph to its current text but preserves unrelated AI units', () => {
    const original = '最初一\n最初二\n固定\n最初四'
    const generated = 'AI一\nAI二\n固定\nAI四'
    const authored = 'AI一\n作者二\n固定\nAI四'
    const baseline = rebaseAuthorReview(original, generated, authored)
    expect(baseline).toBe('最初一\nAI二\n固定\n最初四')
    const rows = buildParagraphReviewRows(baseline, authored)
    const ai = rows.find(row => row.kind === 'added' && row.text === 'AI一')!
    expect(resolveParagraphReview(baseline, authored, ai.unitIndex!, 'reject').after).toBe('最初一\n作者二\n固定\nAI四')

    const old = draft(original, 1), after = draft(generated, 2)
    const review = buildPendingChapterReview({ before: old, after, runId: 'agent-run', description: 'AI 修改', rollbackSnapshot: {
      kind: 'restore_chapter', selectedChapterId: old.id,
      chapter: { ...old, wordCount: old.content.length, updatedAt: null },
    } })
    const newReview = recordAuthorChapterSave(review, after, draft(authored, 3))!
    expect(newReview.before?.content).toBe(baseline)
    expect(newReview.runId).toBe('agent-run')
  })

  it('tracks manual plans independently across ordinary saves and preserves their title', () => {
    const first = recordAuthorPlanSave(null, { title: '旧标题', content: '旧文' }, { id: 'plan', title: '新标题', content: '新文' })!
    expect(first.before).toBe('旧文')
    expect(first.beforeTitle).toBe('新标题')
    expect(first.runId).toBeUndefined()
    const next = recordAuthorPlanSave(first, { title: first.title, content: first.after }, { id: 'plan', title: '新标题', content: '再写' })!
    expect(next.before).toBe('旧文')
    expect(next.after).toBe('再写')
    expect(recordAuthorPlanSave(null, { title: '甲', content: '正文' }, { id: 'plan2', title: '乙', content: '正文' })).toBeNull()
  })

  it('does not turn a manually edited AI-created plan into a destructive remove-all review', () => {
    const original: PlanPendingReview = { id: 'r', backendArtifactId: 'p', title: '计划', beforeTitle: '计划', before: '', after: 'AI正文\n另一段', runId: 'agent-run', isCreate: true, description: 'AI创建', createdAt: '' }
    const result = recordAuthorPlanSave(original, { title: '计划', content: original.after }, { id: 'p', title: '计划', content: '作者正文\n另一段' })!
    expect(result.before).toBe('AI正文')
    expect(result.partialAccepted).toBe(true)
    expect(result.after).toBe('作者正文\n另一段')
  })

  it('drops only net-no-change existing content, preserving structural or metadata changes', () => {
    const previous = draft('原文', 1), generated = draft('新文', 2)
    const review = buildPendingChapterReview({ before: previous, after: generated, description: 'Agent', runId: 'run', rollbackSnapshot: {
      kind: 'restore_chapter', selectedChapterId: previous.id,
      chapter: { ...previous, wordCount: previous.content.length, updatedAt: null },
    } })
    const advanced = advanceAgentReview(previous.content, generated.content, previous.content)
    // A new Agent receipt reverting to an old version is itself new reviewable
    // work: reject it to restore the preceding generated version.
    expect(advanced.before).toBe(generated.content)
    expect(chapterReviewHasChanges({ ...review, before: { ...previous, content: advanced.before }, after: draft(advanced.after, 3) })).toBe(true)
    expect(chapterReviewHasChanges({ ...review, before: previous, after: draft(previous.content, 3) })).toBe(false)
    expect(chapterReviewHasChanges({ ...review, before: previous, after: draft(previous.content, 3, '新标题') })).toBe(true)
    expect(chapterReviewHasChanges({ ...review, before: null, after: draft('', 3) })).toBe(true)
    const plan: PlanPendingReview = { id: 'r', backendArtifactId: 'p', title: '计划', beforeTitle: '计划', before: '', after: '', description: '', createdAt: '' }
    expect(planReviewHasChanges(plan)).toBe(false)
    expect(planReviewHasChanges({ ...plan, title: '改名' })).toBe(true)
    expect(planReviewHasChanges({ ...plan, isCreate: true })).toBe(true)
  })
})
