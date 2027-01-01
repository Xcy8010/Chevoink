import { z } from 'zod'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { builtInModelTierSchema, type BuiltInModelTier } from '../../../shared/contracts/model-tier.js'
import { canForward, destinationFor, offer } from './action-tools.js'
import { containsCredential } from './disclosure.js'
import { inkTool, type ToolContext, type ToolResult } from './tool-contract.js'

export type MissionPointer = { pending?: string; goalId: string; novelId: string; sessionId: string; next: number; epoch: number; last?: string }
export type MissionReview = { goalId: string; sessionId: string; novelId: string; runId: string; revision: number
  goalEpoch: string; progress: string; evidence: string }
type Common = { kind: 'mission'; owner: string; origin: string; target: InkTarget }
export type MissionAction = Common & (
  | { operation: 'start'; objective: string; stages: string[]; fresh: boolean; handoff?: boolean
      windowModel?: import('../../../shared/contracts/agent-model-assignments.js').AgentModelSelection; tokenLimit?: number; models: BuiltInModelTier[] }
  | { operation: 'pause' | 'resume' | 'cancel'; goalId: string; version: number; model?: BuiltInModelTier; answer?: string })
const target = { book: z.string().trim().min(1).max(120).optional(), session: z.string().trim().min(1).max(160).optional(),
  current: z.boolean().optional().describe('指定当前会话时仅传 current=true，不另传书名或会话名') }
const failed = (reason: string): ToolResult => ({ status: 'failed', data: { executed: false, reason } })
const absent = () => failed('请核对托管的作品和会话。没有明确目标时先询问，不改派普通任务。')
export function missionDetail(a: MissionAction) {
  const where = '《' + a.target.novelTitle + '》' + (a.operation === 'start' && a.fresh ? '新会话' : '「' + a.target.title + '」')
  if (a.operation !== 'start') return where + ' · ' + ({ pause: '暂停', cancel: '结束', resume: '恢复' })[a.operation] + '创作托管' +
    (a.model ? '，本次恢复使用 ' + a.model : '') + (a.answer ? '。将以下答复交给原任务，仍限原授权范围「' + a.answer + '」' : '')
  return where + ' · 持续托管，离线也会执行。\n作者要求「' + a.objective + '」\n' +
    a.stages.map((s, i) => (i + 1) + '. ' + s).join('\n') +
    '\n授权小墨编排、交办、读回审查及按原目标返工。写作消耗创作区额度' +
    (a.tokenLimit ? '，写作上限 ' + a.tokenLimit + ' tokens' : '，不另设累计上限') +
    '，审稿另计小墨额度。' + (a.models.length ? '模型顺序（允许失败后切换）' + a.models.join(' → ') : a.windowModel ? '沿用窗口模型 ' + a.windowModel.modelTier + '。' : '使用创作区目标任务的模型分配，未配置则使用默认档。') +
    (a.handoff ? '若执行失败且已结算，允许一次新会话交接，沿用剩余限制。' : '不自动新开会话重试。') +
    '不代替本人审批。可随时暂停或取消。'
}
async function lookup(ctx: ToolContext, args: { book?: string; session?: string; current?: boolean }) {
  const chosen = await destinationFor(ctx, args)
  if (!chosen || 'text' in chosen || chosen.newSession || !ctx.studio.missions) return
  const state = await ctx.studio.missions.status(ctx.owner, chosen.target)
  if (state) return { target: chosen.target, state }
}
const start = inkTool('mission_start', '创作托管',
  '仅作者本轮明确授权你持续托管、安排写作助手并审查时，提出一次托管确认。普通写作自己办，单次委派用 studio_delegate。stages 只列作者要求的实际产物及验收标准，同一产物合并为一项。规划、审稿和解释由你完成，不额外派单。仅作者指定新会话才 fresh。models 只填作者本轮明确列出的内置模型名，沿用当前时必须省略，不可猜测。tokenLimit 仅作者给出的写作 token 上限，金额限制不能换算或忽略，应先询问。未确认不执行。',
  z.strictObject({ ...target, fresh: z.boolean().optional(),
    handoff: z.boolean().optional().describe('只在作者明确允许失败后新开会话交接时填 true，不得自行扩大授权。'), stages: z.array(z.string().trim().min(1).max(480)).min(1).max(24),
    models: z.array(builtInModelTierSchema).optional(), tokenLimit: z.int().positive().optional() }), 'confirm', async (ctx, args) => {
    const { action, studio, owner, entry } = ctx
    if (!studio.missions?.enabled()) return failed('当前环境未开放目标执行，不会转交或启动任务。')
    const editor = action.situation?.chapter
    if (editor?.start !== undefined && editor.end !== undefined && editor.end > editor.start) return failed('托管无法锁定选区。请明确作品和章节范围，或由你亲自编辑选区。')
    if (!canForward(ctx) || !action.text.trim() || action.attachments || action.image || action.localOriginals || action.document ||
        action.contextRefs || action.replyTo || containsCredential(args.stages.join('\n'))) return failed('请在一条独立消息中明确托管范围，不转交附件、引用或私人资料。')
    if (args.models?.some(model => !action.text.toLowerCase().includes(model)) ||
        args.tokenLimit && !action.text.includes(String(args.tokenLimit))) return failed('不可推断模型或额度。仅逐字提供作者明确指定的模型名和上限，未指定则省略。')
    const chosen = await destinationFor(ctx, args, args.fresh)
    if (!chosen || 'text' in chosen || !!args.fresh !== !!chosen.newSession) return absent()
    if (ctx.tx.account.work?.some(w => w.novelId === chosen.target.novelId)) return failed('请先核对这部作品正在进行的审阅，不重复安排。')
    const windowModel = !args.models?.length && !args.fresh && await studio.missions.selection?.(owner, chosen.target)
    const effect: MissionAction = { kind: 'mission', operation: 'start', ...(args.handoff && { handoff: true }),
      ...(windowModel && { windowModel }), owner, origin: entry.turn.id, target: chosen.target,
      fresh: !!args.fresh, objective: action.text, stages: args.stages, models: [...new Set(args.models)], tokenLimit: args.tokenLimit }
    return offer(ctx, effect, '确认持续托管', missionDetail(effect))
  })
const status = inkTool('mission_status', '创作托管', '查询指定作品会话已确认的小墨托管目标、计划、进度与阻塞，未授权不启动。',
  z.strictObject(target), 'read', async (ctx, args) => {
    const current = await lookup(ctx, args)
    if (!current) return absent()
    const { target: t, state } = current
    return { data: { status: state.status, phase: state.phase, reason: state.reasonCode, plan: state.plan },
      reply: { text: '', links: [{ kind: 'session', novelId: t.novelId, sessionId: t.sessionId, title: t.title }] } }
  })
const control = inkTool('mission_control', '创作托管', '作者要求暂停、取消或恢复指定托管时用。仅恢复时可明确选择新模型。作者回答托管验收的待确认问题时用 resume 和 answer=true，将本人本轮原话送审。操作需要本人确认。',
  z.strictObject({ ...target, operation: z.enum(['pause', 'resume', 'cancel']), answer: z.boolean().optional(), model: builtInModelTierSchema.optional() }),
  'confirm', async (ctx, args) => {
    const current = await lookup(ctx, args)
    if (!current || args.operation === 'resume' && !['paused', 'blocked', 'usage_limited', 'budget_limited'].includes(current.state.status) ||
        args.operation === 'pause' && current.state.status !== 'active' || args.model && args.operation !== 'resume' || ['cancelled', 'completed'].includes(current.state.status)) return absent()
    if (args.model && !ctx.action.text.toLowerCase().includes(args.model)) return failed('请核对作者本轮明确指定的内置模型。')
    if (args.operation === 'resume' && current.state.reasonCode === 'INK_NEEDS_AUTHOR' && !args.answer) return failed('需先答复审稿中提出的问题。')
    if (args.answer && (args.operation !== 'resume' || current.state.reasonCode !== 'INK_NEEDS_AUTHOR' || !canForward(ctx) ||
        ctx.action.text.length > 3000 || ctx.action.attachments || ctx.action.image || ctx.action.document || ctx.action.localOriginals ||
        ctx.action.contextRefs || ctx.action.replyTo)) return failed('请单独发送要交给原托管的答复。')
    const effect: MissionAction = { kind: 'mission', operation: args.operation, ...(args.answer && { answer: ctx.action.text }), owner: ctx.owner, origin: ctx.entry.turn.id,
      target: current.target, goalId: current.state.goalId, version: current.state.version, model: args.model }
    return offer(ctx, effect, ({ pause: '暂停托管', cancel: '结束托管', resume: '恢复托管' })[args.operation], missionDetail(effect))
  })
export const missionTools = [start, status, control]
