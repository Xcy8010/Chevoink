import { z } from 'zod'
import { agentPersonalizationMemoryTextSchema } from '../../../shared/contracts/agent-personalization.js'
import type { ModelCommand } from './author-model-request.js'
import type { CraftCommand } from './craft-request.js'
import { privateGlobalText, type MemoryCommand } from './global-memory-request.js'
import { memory, model } from './private-actions.js'
import { failed, label, liveOffer, page, previous, receipt, supplied } from './personal-common.js'
import { inkTool, type InkTool, type ToolContext } from './tool-contract.js'

const bookTitle = label.optional().describe('作品全名，省略时使用当前作品')
const target = {
  task: z.enum(['main', 'chapter_writing']), scope: z.enum(['global', 'novel', 'session']), bookTitle,
}
const shelf = z.enum(['skill', 'style'])
const keyword = label.max(100).optional()
const archived = z.boolean().optional().describe('查询最近整理中仍可恢复的条目')
const memoryGroup = '创作区全局记忆'
const requestedAt = ({ entry }: ToolContext) => entry.trace?.startedAt ?? Date.parse(entry.turn.at)

async function writingModel(ctx: ToolContext, command: ModelCommand) {
  if (!ctx.studio.authorModel) return failed('当前环境无法管理写作模型')
  if (command.scope === 'global' && command.bookTitle || command.scope === 'session' && !ctx.action.sessionId) {
    return failed('全局设置不可指定作品，会话设置需要当前会话')
  }
  const result = await model(ctx, command, ctx.action)
  const offer = ctx.entry.authorModelOffer
  return receipt(result.reply, result.inspected, {}, result.reply.component?.kind === 'authorModel' &&
    liveOffer(ctx, offer) && (offer?.stage === 'read' || offer?.stage === 'apply'))
}

async function craft(ctx: ToolContext, command: CraftCommand) {
  const { studio, owner, entry, action, now } = ctx
  if (!studio.craft) return failed('当前环境无法管理文笔或技能')
  const denied = await studio.access(owner)
  if (denied) return receipt(denied)
  const result = await studio.craft(owner, command, {
    turnId: entry.turn.id, novelId: action.novelId, sessionId: action.sessionId, now,
  })
  entry.accountContext = entry.noArchive = true
  entry.scope = result.novelId
  entry.bookReference = result.book
  entry.craftOffer = result.offer
  const skills = (command.kind === 'toggle' || command.kind === 'shelf') && command.shelf === 'skill'
  const reply = result.reply
  if (result.novelId) reply.links = [{ kind: 'settings', page: skills ? 'skills' : 'styles', novelId: result.novelId }]
  return receipt(reply, result.offer?.stage === 'page', {}, reply.component?.kind === 'craft' &&
    liveOffer(ctx, result.offer) && (result.offer?.stage === 'preview' || result.offer?.stage === 'apply'))
}

async function globalMemory(ctx: ToolContext, command: MemoryCommand) {
  if (!ctx.studio.globalMemory) return failed('当前环境无法管理创作区全局记忆')
  const { reply, enabled } = await memory(ctx, { command })
  const changed = !!reply.settingsChanged
  const { list, pending, owner } = ctx.entry.globalMemory ?? {}
  return receipt(reply, changed || enabled !== undefined || !!list && command.action === 'list', {
    changed, enabled, ...(list && { displayed: list.refs.length, page: list.page, archived: list.archived }),
  }, reply.component?.kind === 'global-memory' && owner === ctx.owner && pending?.id === reply.component.id &&
    pending.at <= ctx.now && ctx.now - pending.at < 300000)
}

export const writingTools: InkTool[] = [
  inkTool('writing_model_get', '写作模型', '查全局、作品或当前会话的主助手/正文模型、可用清单及思考档位。可能需本人确认查看。', z.strictObject({
    ...target, page,
  }), 'read', (ctx, args) => writingModel(ctx, { kind: 'inspect', ...args })),
  inkTool('writing_model_change', '写作模型', '预览写作模型或思考强度调整，clear 表示恢复继承。只在本人点卡确认后生效，已有任务保持原配置。', z.strictObject({
    ...target, label: label.max(80).optional(), custom: z.boolean().optional(),
    effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    clear: z.literal(true).optional(),
  }), 'confirm', (ctx, args) => {
    if (args.custom !== undefined && !args.label || (args.clear ? args.label || args.effort : !args.label && !args.effort)) {
      return failed('恢复继承与选择具体模型互斥，需指定模型名、档位或恢复继承')
    }
    return writingModel(ctx, { kind: 'change', ...args })
  }),
  inkTool('craft_list', '文笔技能', '查指定作品的技能或文笔库，可筛选已启用项。翻页 previousPage=true 时沿用上次范围和来源会话。', z.strictObject({
    bookTitle, shelf, enabled: z.boolean().optional(), search: label.optional(), page, previousPage: z.literal(true).optional(),
  }), 'read', async (ctx, args) => {
    if (args.previousPage) {
      const last = (await previous(ctx))?.craftOffer
      if (!last || last.owner !== ctx.owner || last.version !== 1 || last.stage !== 'page' || last.deadline <= ctx.now || last.deadline > ctx.now + 600000 ||
          last.command.kind !== 'shelf' || last.command.shelf !== args.shelf ||
          args.bookTitle || args.search || args.enabled !== undefined) return failed('请重新选择作品和清单')
      return craft(ctx, { ...last.command, bookTitle: last.title, page: args.page ?? last.command.page + 1,
        source: { novelId: last.novelId, sessionId: last.sessionId } })
    }
    return craft(ctx, { kind: 'shelf', shelf: args.shelf, enabled: !!args.enabled, search: args.search ?? '',
      page: args.page ?? 1, bookTitle: args.bookTitle })
  }),
  inkTool('craft_toggle', '文笔技能', '预览在作品中启用或停用指定技能或文笔。仅停用当前文笔可不填名称。需本人确认。', z.strictObject({
    bookTitle, shelf, name: label.optional(), enable: z.boolean(),
  }), 'confirm', (ctx, args) => !args.name && (args.shelf === 'skill' || args.enable) ? failed('需要具体名称')
    : craft(ctx, { kind: 'toggle', ...args, name: args.name ?? '' })),
  inkTool('style_sample', '文笔技能', '从指定作品的 1–12 章提取私人文笔样本，orders 填章节序号。只提交确认预览。', z.strictObject({
    bookTitle, name: label.optional(), orders: z.array(z.int().min(1).max(2147483647)).min(1).max(12),
  }), 'confirm', (ctx, args) => new Set(args.orders).size !== args.orders.length ? failed('章节序号不能重复')
    : craft(ctx, { kind: 'sample', ...args, name: args.name ?? '' })),
  inkTool('style_study', '文笔技能', '为已有私人文笔准备学习预览，学习可能产生费用，须本人确认后才能开始。', z.strictObject({
    bookTitle, name: label,
  }), 'confirm', (ctx, args) => craft(ctx, { kind: 'study', ...args })),

  inkTool('writing_memory_status', memoryGroup, '查写作助手跨作品记忆开关，不读取条目。', z.strictObject({}),
    'read', ctx => globalMemory(ctx, { action: 'status' })),
  inkTool('writing_memory_list', memoryGroup, '查创作区全局记忆，可按关键词、已整理状态或页码检索。内容仅本人可见，可能需确认。', z.strictObject({
    keyword, archived, page,
  }), 'read', (ctx, args) => args.keyword && privateGlobalText(args.keyword) ? failed('请改用不含敏感信息的关键词')
    : globalMemory(ctx, { action: 'list', selection: { page: args.page ?? 1, keyword: args.keyword, archived: !!args.archived } })),
  inkTool('writing_memory_save', memoryGroup, '按本人要求保存跨作品的写作偏好原文，可固定。不要保存推测、敏感信息、作品设定或小墨的私人称呼，权限可能要求另行确认。', z.strictObject({
    text: agentPersonalizationMemoryTextSchema, pinned: z.boolean().optional(),
  }), 'write', (ctx, { text, pinned }) => !supplied(ctx, text) || privateGlobalText(text) ? failed('只接受本轮明确提供的非敏感原文')
    : globalMemory(ctx, { action: 'save', text, pinned: !!pinned, requestedAt: requestedAt(ctx) })),
  inkTool('writing_memory_toggle', memoryGroup, '开启或关闭写作助手全局记忆。关闭需本人点击确认，保留已有条目。', z.strictObject({
    enabled: z.boolean(),
  }), 'write', (ctx, { enabled }) => globalMemory(ctx, { action: 'toggle', enabled, requestedAt: requestedAt(ctx) })),
  inkTool('writing_memory_item', memoryGroup, '按上次列表的本页序号或独立关键词选择一条写作记忆，预览编辑、固定、删除或恢复。更改需本人确认。', z.strictObject({
    operation: z.enum(['edit', 'pin', 'unpin', 'delete', 'restore']), index: z.int().min(1).max(6).optional(),
    keyword, archived, text: agentPersonalizationMemoryTextSchema.optional(),
  }), 'confirm', async (ctx, { operation, index, keyword, archived, text }) => {
    if (!!index === !!keyword || keyword && privateGlobalText(keyword) || index && archived !== undefined) return failed('选择一个有效序号或单独提供检索词')
    if ((operation === 'edit') !== !!text || text && (!supplied(ctx, text) || privateGlobalText(text))) return failed('编辑需要提供非敏感的新原文')
    const change = operation === 'edit' ? { kind: operation, text: text! } : { kind: operation }
    if (!index) return globalMemory(ctx, { action: 'item', change,
      selection: { archived: operation === 'restore' || !!archived, page: 1, keyword } })
    const state = (await previous(ctx))?.globalMemory
    const list = state?.list
    const target = list?.refs[index - 1]
    if (!list || !target || state.owner !== ctx.owner) return failed('请先查看当前有效列表并指定本页序号')
    return globalMemory(ctx, { action: 'item', change, target, version: list.version,
      selection: { page: list.page, archived: list.archived, keyword: list.keyword } })
  }),
  inkTool('writing_memory_clear', memoryGroup, '请求确认永久清空写作助手的有效及已整理记忆。不会删除小墨聊天记忆。', z.strictObject({}),
    'confirm', ctx => globalMemory(ctx, { action: 'clear' })),
]
