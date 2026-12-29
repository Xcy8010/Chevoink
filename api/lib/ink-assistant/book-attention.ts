import { z } from 'zod'
import { failed, label } from './personal-common.js'
import { inkTool } from './tool-contract.js'

// Appointments, pending approvals and owed results have independent lifecycles.
export const attentionTool = inkTool('book_attention_set', '提醒关注', '暂停或恢复单本作品的主动建议。不取消约定、审批或任务结果。指定作品全名或明确使用当前作品。', z.strictObject({
  book: label.optional(), current: z.literal(true).optional(), muted: z.boolean(),
}), 'write', async ({ studio, owner, entry, action, tx: { account }, now }, { book, current, muted }) => {
  if (!!book === !!current || !await studio.accountAllowed(owner, ['account_novels'])) return failed('需选择一本可访问的作品')
  const ids = book ? await studio.booksNamed(owner, book) : action.novelId ? [action.novelId] : []
  if (ids.length !== 1 || !await studio.hasBook(owner, ids[0])) return failed('作品不唯一或不可访问')
  const novelId = ids[0]
  entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_novels'])]
  ;(entry.dependencies ??= []).push({ book: true, novelId })
  const rules = account.bookAttention ??= []
  const prior = rules.find(rule => rule.novelId === novelId)
  if (muted !== (prior?.muted ?? false)) {
    if (prior) Object.assign(prior, { muted, since: now })
    else rules.push({ novelId, muted, since: now })
    account.memoryRevision ??= account.version
    account.version++
  }
  return { data: { muted: rules.find(rule => rule.novelId === novelId)?.muted ?? false, book, current } }
})
