import { z } from 'zod'
import { overviewReply } from './guide.js'
import { failed, label, previous, receipt } from './personal-common.js'
import { overviewReadTools, type StudioOverviewRequest } from './studio-overview.js'
import { inkTool } from './tool-contract.js'

const stale = () => failed('作品或查询范围未确定，需重新确认范围。')

export const studioProgressTool = inkTool('studio_progress', '创作进度',
  '只读。archive 查归档列表 all、books、sessions。progress 查北京时间字数 words、章节 chapters、最近进度 recent、长期未更新 stale、未完成任务 unfinished、缺细纲 missing。可传作品全名或 current 当前作品。按原列表选同名作品传 choice 序号。previous 沿用上一页范围。具体内容只展示给本人。',
  z.strictObject({
    area: z.enum(['progress', 'archive']),
    view: z.enum(['all', 'books', 'sessions', 'words', 'chapters', 'recent', 'stale', 'unfinished', 'missing']),
    page: z.int().positive().max(10000).optional(), book: label.optional(), title: label.optional(),
    days: z.int().positive().max(3650).optional(), current: z.boolean().optional(), previous: z.boolean().optional(),
    choice: z.int().min(1).max(6).optional(),
    period: z.enum(['今天', '昨天', '本周', '上周', '本月', '上月', '近7天', '近30天']).optional(),
  }), 'read', async (ctx, { choice, previous: reuse, current, ...args }) => {
    const { owner, studio, entry, now } = ctx
    if (!studio.overview) return failed('当前服务无法查询创作进度。')
    if (['all', 'books', 'sessions'].includes(args.view) !== (args.area === 'archive') ||
        args.title && args.view !== 'sessions' || args.days && args.view !== 'stale' ||
        args.period && !['words', 'chapters'].includes(args.view)) return stale()
    const request: StudioOverviewRequest = { ...args, page: args.page ?? 1 }
    if (current) {
      if (!ctx.action.novelId || args.book || choice || reuse) return stale()
      request.novelId = ctx.action.novelId
    }
    if (choice || reuse) {
      const prior = await previous(ctx)
      const state = prior?.overview
      if (!prior?.turn.message || !state || state.area !== args.area || state.view !== args.view ||
          args.book || args.title || state.restore || prior.answeredBy ||
          !(now >= Date.parse(prior.turn.at) && now - Date.parse(prior.turn.at) < 300000)) return stale()
      if (choice) {
        const binding = state.bindings?.[choice - 1]
        if (state.area !== 'progress' || !state.choose || !binding?.novelId || binding.updatedAt == null || binding.sessionId) return stale()
        request.binding = binding
        request.novelId = binding.novelId
      } else {
        if (state.choose && state.area === 'progress') return stale()
        request.novelId = state.novelId
      }
      request.title = state.title
      request.book = state.book
      request.days ??= state.days
      request.period ??= state.period
    }
    const result = await studio.overview(owner, request, now)
    if (result.state) {
      entry.readTools = [...new Set([...(entry.readTools ?? []), ...overviewReadTools(request)])]
      if (result.state.area === 'progress') {
        const books = new Set(result.state.bindings?.map(b => b.novelId))
        if (result.state.novelId) books.add(result.state.novelId)
        for (const novelId of books) (entry.dependencies ??= []).push({ book: true, novelId })
      }
    }
    return receipt(overviewReply(entry, result), !!result.state, {
      area: request.area, view: request.view, page: request.page, selectionRequired: result.state?.choose === true,
      visibility: result.state
        ? '结果已在本人专属回执中，无法通过重复查询获取正文或数量，不能推断是否为空。无需另行确认。需要具体进度可查 ink_find 的 sessions 或 task_history。'
        : '未取得进度，不能推断清单为空。请根据其他已核实的信息回答。',
    })
  })
