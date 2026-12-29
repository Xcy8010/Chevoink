import { previous, failed } from './personal-common.js'
import type { ToolContext, ToolResult } from './tool-contract.js'

export async function cancelPending(ctx: ToolContext): Promise<ToolResult> {
  const visible = await previous(ctx)
  const source = visible?.turn.resultOf ? await ctx.tx.entry(visible.turn.resultOf) : visible
  const kind = visible?.turn.reply.component?.kind
  if (!source || !visible || source.hidden || source.epoch !== ctx.tx.account.epoch ||
      source.version !== ctx.tx.account.version || source.phase !== 'done' || source.actionConsumedBy ||
      (source.answeredBy ?? source.turn.id) !== visible.turn.id ||
      !(kind === 'studio' && source.studioOffer || kind === 'action' && source.actionOffer ||
        kind === 'target' && source.targetQuestion || kind === 'draftBook' && source.confirmBookTitle)) {
    return failed('没有可取消的待确认操作。请引用原卡片或核对已执行任务。')
  }
  for (const row of new Set([source, visible])) {
    row.actionConsumedBy = ctx.entry.turn.id
    delete row.studioOffer
    delete row.confirmBookTitle
    delete row.confirmBookGenre
    delete row.turn.reply.component
    if (row.tools) delete row.tools.presentation
    await ctx.tx.save(row)
  }
  return { data: { cancelled: true, executed: false, kind } }
}
