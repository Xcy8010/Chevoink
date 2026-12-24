import { describe, expect, it } from 'vitest'
import { ReviewEditHistory, planEditVersion, type ReviewEditPoint } from '../../src/features/studio/lib/review-edit-history'

import { buildServerPlanFile, getSavedPlanSnapshot, mergeServerPlanFile } from '../../src/features/studio/lib/plan-review'

type Review = { id: string; before: string; after: string; alignment: unknown[]; receipt?: string }
const point = (content: string, version: number, review: Review | null): ReviewEditPoint<Review> => ({ content, version: String(version), review })
const review = (after: string, before = 'before'): Review => ({ id: 'r', before, after, alignment: [{ before: [before], after: [after] }], receipt: 'r1' })

describe('confirmed author edit history', () => {
  it('restores exact review metadata across undo, redo and a disappearing review', () => {
    const history = new ReviewEditHistory<Review>()
    const a = point('after', 1, review('after'))
    const b = point('new', 2, review('new', 'after'))
    const c = point('after', 3, null)
    history.record('chapter-a', a, b)
    history.record('chapter-a', b, c)
    const undo = history.begin('chapter-a', c, 'undo')!
    expect(undo.target).toEqual(b)
    expect(history.begin('chapter-a', c, 'undo')).toBeNull()
    const b2 = { ...b, version: '4' }
    expect(history.complete(undo, b2)).toBe(true)
    const first = history.begin('chapter-a', b2, 'undo')!
    expect(first.target).toEqual(a)
    const a2 = { ...a, version: '5' }
    history.complete(first, a2)
    const redo = history.begin('chapter-a', a2, 'redo')!
    expect(redo.target).toEqual(b)
    history.complete(redo, { ...b2, version: '6' })
    const final = history.begin('chapter-a', { ...b2, version: '6' }, 'redo')!
    expect(final.target).toEqual(c)
    history.complete(final, { ...c, version: '7' })
    expect(history.available('chapter-a', c.content, null, '7')).toEqual({ canUndo: true, canRedo: false })
  })
  it('blocks stale revision, another review receipt, another alignment and another scope', () => {
    const history = new ReviewEditHistory<Review>()
    const a = point('after', 1, review('after'))
    const b = point('new', 2, review('new'))
    history.record('owner-a/chapter-a', a, b)
    expect(history.begin('owner-b/chapter-a', b, 'undo')).toBeNull()
    expect(history.begin('owner-a/chapter-b', b, 'undo')).toBeNull()
    expect(history.begin('owner-a/chapter-a', { ...b, version: '3' }, 'undo')).toBeNull()
    expect(history.begin('owner-a/chapter-a', { ...b, review: { ...b.review!, receipt: 'r2' } }, 'undo')).toBeNull()
    expect(history.begin('owner-a/chapter-a', { ...b, review: { ...b.review!, alignment: [] } }, 'undo')).toBeNull()
    expect(history.begin('owner-a/chapter-a', { ...b, review: null }, 'undo')).toBeNull()
    expect(history.available('owner-a/chapter-a', b.content, null)).toEqual({ canUndo: false, canRedo: false })
  })
  it('discards the abandoned redo branch on a new confirmed author edit', () => {
    const history = new ReviewEditHistory<Review>()
    const a = point('a', 1, review('a')), b = point('b', 2, review('b'))
    history.record('plan', a, b)
    const undo = history.begin('plan', b, 'undo')!
    const current = { ...a, version: '3' }
    history.complete(undo, current)
    const next = point('different', 4, review('different'))
    history.record('plan', current, next)
    expect(history.begin('plan', next, 'redo')).toBeNull()
    expect(history.begin('plan', next, 'undo')?.target).toEqual(current)
  })
  it('never replays an unknown save or unconfirmed target and does not retain stale earlier edits', () => {
    const history = new ReviewEditHistory<Review>()
    const a = point('a', 1, null), b = point('b', 2, review('b'))
    history.record('chapter', a, b)
    const request = history.begin('chapter', b, 'undo')!
    history.invalidate('chapter')
    expect(history.complete(request, { ...a, version: '3' })).toBe(false)
    expect(history.begin('chapter', b, 'undo')).toBeNull()
    history.record('chapter', b, point('c', 3, review('c')))
    const pending = history.begin('chapter', point('c', 3, review('c')), 'undo')!
    expect(history.complete(pending, point('unexpected', 4, null))).toBe(false)
    expect(history.available('chapter', 'c', review('c'))).toEqual({ canUndo: false, canRedo: false })
  })
  it('keeps confirmed plan save versions across consecutive ordinary saves and rejects unverified snapshots', () => {
    const history = new ReviewEditHistory<Review>()
    const item = (content: string, updatedAt: string) => ({ id:'p1', runId:'r1', title:'Outline', content, orderIndex:null, createdAt:'0', updatedAt, planHash:content })
    const make = (content:string, time:string, priorReview: Review | null) => {
      const snapshot = getSavedPlanSnapshot(buildServerPlanFile(item(content,time)))!
      return { content: snapshot.content, review: priorReview, version: planEditVersion(snapshot) }
    }
    const a = make('A','1',null), b = make('B','2',review('B','A')), c = make('C','3',review('C','A'))
    history.record('plan', a, b)
    const server = buildServerPlanFile(item('B','2'))
    const draft = {...server, content:'C', localDraft:{basePlanHash:'B'}, savedSnapshot:getSavedPlanSnapshot(server)!}
    const saved = mergeServerPlanFile(item('C','3'),draft,'C')
    const bSnapshot = getSavedPlanSnapshot(draft)!
    expect(planEditVersion(bSnapshot)).toBe(b.version)
    expect(planEditVersion(getSavedPlanSnapshot(saved)!)).toBe(c.version)
    history.record('plan', { ...b, version:planEditVersion(bSnapshot) }, c)
    const undo = history.begin('plan',c,'undo')!
    expect(undo.target).toEqual(b)
    const restored = make('B','4',b.review)
    history.complete(undo,restored)
    expect(history.begin('plan',restored,'undo')?.target).toEqual(a)
    expect(planEditVersion({...bSnapshot,updatedAt:undefined})).toBe('')
  })
  it('captures both hash and timestamp/title in plan versions, including legacy plans', () => {
    const old = planEditVersion({ title: 'one', planHash: 'same', updatedAt: '1' })
    expect(old).not.toBe(planEditVersion({ title: 'one', planHash: 'same', updatedAt: '2' }))
    expect(old).not.toBe(planEditVersion({ title: 'two', planHash: 'same', updatedAt: '1' }))
    expect(planEditVersion({ title: 'one', planHash: 'same' })).toBe('')
  })
})
