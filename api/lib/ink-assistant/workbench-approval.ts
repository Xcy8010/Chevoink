import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { planWriteOnHold } from '../../../shared/ink-work-intent.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { DataAccessError } from '../prisma.js'
import { offer, type ActionOffer } from './action-tools.js'
import { containsCredential } from './disclosure.js'
import type { PrivateContext } from './private-actions.js'
import type { RecordEntry } from './store.js'
import type { ToolContext, ToolResult } from './tool-contract.js'
import { requiredReads, type Selection, type WorkbenchWindow } from './workbench-input.js'

export type ReviewRequest = { target: WorkbenchWindow; change: Selection; source?: { id: string; revision: number; order: number } }
export type Review = { label: string; detail: string; fingerprint: string }
export type WorkbenchAction = ReviewRequest & Review & { kind: 'workbench'; owner: string; origin: string }
const issued = new WeakSet<WorkbenchAction>()
export function takeDecision(action: WorkbenchAction) { return issued.delete(action) }

function held(text: string) {
  const { masked } = maskAuthorQuotations(text)
  return !masked.trim() || planWriteOnHold(masked, true)
}
export function reviewReads({ target, change }: ReviewRequest) {
  return [...new Set([...requiredReads(target.query), ...('chapterOrder' in change ? ['chapter_read'] : [])])]
}
const failed = (reason: string): ToolResult => ({ status: 'failed', data: { reason, executed: false } })

export async function propose(ctx: ToolContext, { book, change }: { book: string; change: Selection }): Promise<ToolResult> {
  const { entry, owner, action, studio, runtime, tx } = ctx
  const target = runtime?.workbenchWindow
  const editor = action.situation?.chapter
  if (!target || book !== target.book || !('view' in target.query) || target.query.intent !== 'edit' ||
      !studio.workbenchReview || !studio.workbenchCommit || entry.phase !== 'pending' || entry.hidden ||
      tx.account.latestAuthorTurn !== entry.turn.id || entry.epoch !== tx.account.epoch ||
      (target.query.view !== 'publication' && held(action.text)) || containsCredential(JSON.stringify(change)) ||
      editor?.start !== undefined && editor.end !== undefined && editor.end > editor.start) return failed('先核对当前完整作品、作者要求和对应资料，暂未申请。')
  const request: ReviewRequest = { target, change }
  if (change.action === 'chapter_split') {
    const prose = runtime.proseWindow
    const chapter = prose?.chapter
    if (prose?.novelId !== target.novelId || prose.sessionId !== target.sessionId || !chapter?.complete ||
        chapter.empty || chapter.orderIndex !== change.chapterOrder) return failed('拆章前请用 prose_read 读完该章。')
    request.source = { id: chapter.id, revision: chapter.revision, order: chapter.orderIndex }
  }
  const reads = ['account_novels', ...reviewReads(request)]
  if (!await studio.accountAllowed(owner, reads)) return failed('读取权限已变化。')
  let review
  try { review = await studio.workbenchReview(owner, request) } catch (e) {
    if (!(e instanceof DataAccessError)) throw e
    return failed('审批目标、版本、权限或范围不符。请核对本次作品资料和预览。')
  }
  if (containsCredential(review.detail) || review.detail.length > 1500) return failed('无法安全显示完整预览，请缩小范围。')
  entry.readTools = [...new Set([...(entry.readTools ?? []), ...reads])]
  return offer(ctx, { kind: 'workbench', owner, origin: entry.turn.id, ...request, ...review }, review.label, review.detail)
}

// Only the server decision path enters here after authenticating the card and
// the pending model step. A serialised card alone cannot call the DB commit.
export async function confirmWorkbench(ctx: PrivateContext, action: WorkbenchAction, origin: RecordEntry,
  card: ActionOffer): Promise<InkReply | undefined> {
  const { owner, entry, studio, tx } = ctx
  const { target: { novelId }, change } = action
  if (entry.trace?.kind !== 'actionConfirm' || origin.phase !== 'done' || origin.hidden || action.origin !== origin.turn.id ||
      owner !== action.owner || card.action !== action || card.label !== action.label || card.detail !== action.detail ||
      card.deadline <= ctx.now || (!('view' in action.target.query && action.target.query.view === 'publication') && held(origin.turn.message ?? '')) || !studio.workbenchCommit ||
      !await studio.accountAllowed(owner, ['account_novels', ...reviewReads(action)])) return
  issued.add(action)
  let saved
  try { saved = await studio.workbenchCommit(owner, action) } catch (e) {
    if (e instanceof DataAccessError) return
    throw e
  } finally { issued.delete(action) }
  // This receipt contains only the operation name, never expired prose,
  // removed plans, chapter previews, or the former versions of edited assets.
  entry.dependencies = entry.dependencies?.filter(r => r.novelId !== novelId || 'book' in r || 'sessionId' in r)
  if (change.action === 'plan_delete') {
    entry.planSaved = { novelId }
    tx.studioChanged?.({ novelId, planSaved: true })
  } else {
    entry.contentSaved = { novelId, ...(saved.chapterId && { chapterId: saved.chapterId }) }
    tx.studioChanged?.({ ...entry.contentSaved, contentSaved: true })
  }
  if (change.action === 'publication' || change.action === 'publication_cancel') {
    return { text: JSON.stringify(saved.data), plain: true }
  }
  return { text: action.label + '已完成。', plain: true }
}
