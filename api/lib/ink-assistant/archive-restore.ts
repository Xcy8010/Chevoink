import { z } from 'zod'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { overviewReply } from './guide.js'
import { failed, label, previous } from './personal-common.js'
import type { PrivateContext } from './private-actions.js'
import type { RecordEntry } from './store.js'
import type { StudioOverviewBinding, StudioOverviewRequest } from './studio-overview.js'
import { inkTool, type InkTool } from './tool-contract.js'

export type RestoreAction = {
  kind: 'restore'
  owner: string
  originId: string
  binding: StudioOverviewBinding
  view: 'books' | 'sessions'
  exact?: { book?: string; title?: string }
}

const unavailable = () => failed('未确定唯一有效归档，请查询归档列表并由本人选择。')
export function restoreTool(offer: typeof import('./action-tools.js').offer): InkTool {
  return inkTool('archive_restore_preview', '创作进度',
    '仅预览恢复已归档作品为草稿或恢复归档会话。需本人点确认，不发布、不重启任务。传作品全名或会话全名（可加作品名），重名请先查 studio_progress 归档，由本人选上页序号 index。',
    z.strictObject({ book: label.optional(), session: label.optional(), index: z.int().min(1).max(6).optional() }),
    'confirm', async (ctx, { book, session, index }) => {
      const { studio, now, owner, entry } = ctx
      if (!studio.overview || !!index === !!(book || session)) return unavailable()
      const prior = index ? await previous(ctx) : undefined
      const binding = prior?.turn.message && !prior.answeredBy && prior.overview?.area === 'archive' &&
        now >= Date.parse(prior.turn.at) && now - Date.parse(prior.turn.at) < 300000
        ? prior.overview.bindings?.[index! - 1] : undefined
      if (index && binding?.updatedAt == null) return unavailable()
      const view = session || binding?.sessionId ? 'sessions' : 'books'
      const exact = binding ? undefined : { book, title: session }
      const page = await studio.overview(owner, { area: 'archive', view, page: 1, binding, ...exact }, now)
      const target = page.state?.bindings?.[0]
      if (!page.archiveLabel || target?.updatedAt == null || !target.bookKey || !target.novelId ||
          !!target.sessionId !== (view === 'sessions') || binding && (target.novelId !== binding.novelId ||
            target.sessionId !== binding.sessionId || target.bookKey !== binding.bookKey ||
            target.updatedAt !== binding.updatedAt)) return unavailable()
      entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_novels', ...(target.sessionId ? ['task_context_list'] : [])])]
      return offer(ctx, { kind: 'restore', owner, originId: entry.turn.id, view, binding: target, exact },
        target.sessionId ? '恢复归档会话' : '恢复为草稿', page.archiveLabel + (target.sessionId ? '。不会重新运行任务。' : '。不会发布。'))
    })
}

export async function confirmRestore({ studio, owner, entry, now }: PrivateContext, effect: RestoreAction,
  origin: RecordEntry): Promise<InkReply | undefined> {
  if (!studio.overview || effect.owner !== owner || effect.originId !== origin.turn.id ||
      effect.binding.updatedAt == null || !!effect.binding.sessionId !== (effect.view === 'sessions')) return
  const request: StudioOverviewRequest = { area: 'archive', view: effect.view, page: 1, restore: true,
    binding: effect.binding, unique: !!effect.exact, book: effect.exact?.book, title: effect.exact?.title }
  const result = await studio.overview(owner, request, now)
  entry.readTools = origin.readTools
  return overviewReply(entry, result)
}
