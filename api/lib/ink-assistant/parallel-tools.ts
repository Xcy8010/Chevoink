import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { declinesCharge } from '../../../shared/ink-work-intent.js'
import { inkTool, type ToolContext, type ToolResult } from './tool-contract.js'
import { sourceSchema, type ParallelSource } from './parallel-source.js'
import { containsCredential, confidentialRequest } from './disclosure.js'
import { disclosureScope } from './reading.js'
import { inheritAccess, readableSource } from './history.js'
import type { Tariff } from './allowance.js'

export type ParallelItem = { id: string; prompt: string; source?: ParallelSource; after: number[]
  version?: string; request?: string; result?: string; failed?: boolean; retries: number; feedback?: string }
export type ParallelGroup = { id: string; parent: string; epoch: number; generation: number; created: number; due: number
  title: string; novelId?: string; sessionId?: string; items: ParallelItem[]; tariff?: Tariff; review?: string
  revision?: string; reworks: number; state: 'running' | 'paused' | 'waiting' | 'blocked'
  question?: string; plan?: import('./allowance.js').Plan; awaitingReceipt?: boolean }
export type ParallelBinding = { group: string; generation: number; item?: string }
const fault = (reason: string): ToolResult => ({ status: 'failed', data: { executed: false, reason } })
const text = z.string().trim().min(1).max(700)
// Veto only. Refusing a handoff to the writing Agent is independent of
// internal work. Quoted dialogue and book titles have no authority.
function vetoParallel(message: string) {
  const s = maskAuthorQuotations(message).masked.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  return declinesCharge(message) ||
    /(?:禁止|不要|不准|不许|不能|不用|无需|别|勿|不)(?:再|进行|开|启用|使用|用|调用|启动|安排|让){0,2}(?:并行|并发|分工|分派子任务|(?:小墨)?子(?:代理|助手|Agent))/iu.test(s) ||
    /(?:你|小墨|请)(?:独自|一个人|单独)(?:执行|处理|完成|做|来|办)|(?:请|只|必须|按|改为|采用)串行|(?:^|[,。!:;])(?:独自执行|串行处理|串行执行)/u.test(s) ||
    /(?:预算|费用上限|限制费用|限额|限费)(?:为|是|在|不超(?:过)?|最多|只有|[:¥￥])?[\d一二三四五六七八九十半零]|(?:最多|至多|不超(?:过)?|上限|只能|仅能)(?:花费?|用|消耗|扣费|支付)?[¥￥]?[\d.一二三四五六七八九十半零]+(?:元|块|额度|积分|credits?|tokens?)/iu.test(s)
}
const item = z.strictObject({ prompt: text.describe('仅本项所需的任务、限制、验收标准，不带其他任务资料、历史对话或私人信息。'),
  source: sourceSchema.optional(), after: z.array(z.int().min(1).max(8)).max(4).optional().describe('必须等待的前置项序号，从1开始。独立项省略。') })
function plain(ctx: ToolContext) {
  const { action, entry, tx } = ctx
  return !!action.text.trim() && !action.contextRefs && !action.attachments && !action.image && !action.document &&
    !action.localOriginals && !action.situation?.chapter?.start && !action.situation?.chapter?.end &&
    !confidentialRequest(action.text) && disclosureScope(action.text) === 'normal' &&
    entry.epoch === tx.account.epoch && tx.account.latestAuthorTurn === entry.turn.id && !entry.hidden &&
    !entry.actionOffer && !entry.studioOffer && !entry.replyQuestionId
}
const dispatch = inkTool('ink_parallel', '创作协作',
  '小墨自己并行处理多项独立分析、审校或候选稿，或在其他任务进行时处理一项独立新请求。只读，无写入、委派或发布。主小墨负责复核并统一回复。简单任务、实际保存、作者要求独自或串行、限制费用、免费体验、含私人信息、未回答问题或与托管重复的任务不可用。涉及旧任务或指代不明先用 ink_work 核对。明确独立的新任务不要带入旧任务资料。每个 prompt 只给本项必要信息，资料只用当前或精确书名的 source，不能给子任务嵌入其他作品内容。每项只引用自己的输入与明确前置项。ack 为一句自然的开始回应，不能宣称完成。单独调用，之后等待结果。',
  z.strictObject({ book: z.string().trim().min(1).max(120).optional(), items: z.array(item).min(1).max(8),
    ack: z.string().trim().min(1).max(100) }), 'write', async (ctx, args) => {
    const { tx, studio, owner, entry, action, now } = ctx
    const account = tx.account
    const list = account.work ?? []
    if (ctx.plan === 'free' || vetoParallel(action.text)) return fault('本次不能后台并行处理，请遵循作者的执行和费用限制。')
    if (!plain(ctx) || list.length >= 8 || list.some(w => w.parent === entry.turn.id) ||
        args.items.length === 1 && !list.some(w => w.state === 'running') ||
        args.items.some((v, i) => v.after?.some(n => n > i)) ||
        containsCredential(JSON.stringify(args)) || !studio.parallelSource || await studio.access(owner)) return fault('请核对任务范围、前置顺序和授权。简单工作请亲自完成。')
    const ids = args.book ? await studio.booksNamed(owner, args.book) : undefined
    if (ids && ids.length !== 1) return fault('请确认唯一的作品。')
    const novelId = ids?.[0] ?? action.novelId
    const sessionId = novelId === action.novelId ? action.sessionId : undefined
    if (entry.scope && novelId !== entry.scope || entry.memoryAccess || entry.globalMemory || entry.globalMemoryPrivate ||
        entry.accountContext || entry.referenceSources || entry.communitySources || entry.communityPrivate || entry.privateReceipt ||
        entry.dependencies?.some(ref => 'novelId' in ref && ref.novelId !== novelId) ||
        entry.tools?.steps.some(s => s.state === 'ok' && !s.readOnly && !['assistant_message_send', 'ink_work'].includes(s.name))) {
      return fault('本轮包含其他工作范围或私人资料，请分别处理。')
    }
    if (novelId && (!await studio.accountAllowed(owner, ['account_novels']) || !await studio.hasBook(owner, novelId) ||
        sessionId && !await studio.target(owner, novelId, sessionId))) return fault('目标作品或会话暂不可用。')
    if (novelId && account.missions?.some(m => m.novelId === novelId)) return fault('已有托管，请核对目标进度，不重复安排。')
    const title = novelId && sessionId ? (await studio.target(owner, novelId, sessionId))?.novelTitle : args.book
    const group: ParallelGroup = { id: randomUUID(), parent: entry.turn.id, epoch: account.epoch, generation: 1, created: now,
      due: now, state: 'running', title: title ?? '创作分析', novelId, sessionId, tariff: ctx.runtime?.tariff, plan: ctx.plan, reworks: 0, items: [] }
    const reads = new Set<string>()
    for (const job of args.items) {
      let version: string | undefined
      if (job.source) {
        if (!novelId) return fault('需要明确书名。')
        try {
          const actual = await studio.parallelSource(owner, { novelId, sessionId }, job.source)
          version = actual.version
          actual.readTools.forEach(t => reads.add(t))
        } catch { return fault('有一项资料未能准确读取，请先核对作品与名称。') }
      }
      group.items.push({ id: randomUUID(), prompt: job.prompt, after: [...new Set(job.after)], source: job.source, version, retries: 0 })
    }
    if (novelId) {
      entry.scope = novelId
      ;(entry.dependencies ??= []).push(sessionId ? { novelId, sessionId } : { novelId, book: true })
      reads.add('account_novels')
    }
    entry.readTools = [...new Set([...(entry.readTools ?? []), ...reads])]
    entry.workStage = 'running'
    account.work = [...list, group]
    return { data: { scheduled: true, completed: false }, reply: { text: args.ack } }
  })

const manage = inkTool('ink_work', '创作协作',
  '核对小墨自己在做的工作，区别于创作托管及写作助手。先list。用户明确要求暂停、取消、继续、补充或回答问题才用对应操作。用本次查询的编号和版本，指代不明先问。补充或答复仅传作者本次原话，不得扩大范围。独立新任务不改旧工作。',
  z.strictObject({ operation: z.enum(['list', 'pause', 'cancel', 'resume', 'amend', 'answer']),
    id: z.string().uuid().optional(), generation: z.int().positive().optional() }), 'write', async (ctx, args) => {
    const { tx, owner, studio, entry, now, action } = ctx
    if (!plain(ctx) || await studio.access(owner)) return fault('无法核对当前任务。')
    const account = tx.account
    const visible = []
    for (const w of account.work ?? []) {
      const origin = await tx.entry(w.parent)
      if (!origin || origin.hidden || origin.epoch !== account.epoch || !await readableSource(studio, owner, origin) || w.novelId && (!await studio.hasBook(owner, w.novelId) ||
          w.sessionId && !await studio.target(owner, w.novelId, w.sessionId)) ||
          origin.readTools && !await studio.accountAllowed(owner, origin.readTools)) continue
      if (args.operation === 'list' || args.id === w.id) {
        inheritAccess(entry, [origin])
        entry.readTools = [...new Set([...entry.readTools ?? [], ...origin.readTools ?? []])]
        ;(entry.dependencies ??= []).push(...origin.dependencies ?? [])
      }
      visible.push({ w, origin })
    }
    if (args.operation === 'list') return { unchanged: true, data: visible.map(({ w, origin }) => ({ id: w.id, generation: w.generation,
      title: w.title, request: origin.turn.message?.slice(0, 180), state: w.state, done: w.items.filter(t => t.result).length,
      total: w.items.length, question: w.question })) }
    const found = visible.find(({ w }) => w.id === args.id && w.generation === args.generation)
    if (!found) return fault('请先查询当前任务，核对目标及版本。')
    const { w, origin } = found
    if (args.operation === 'cancel') {
      account.work = account.work?.filter(item => item.id !== w.id)
      origin.workStage = 'cancelled'
    } else if (args.operation === 'pause') {
      if (w.state !== 'running') return fault('当前工作不在运行。')
      w.state = 'paused'
      origin.workStage = 'paused'
    } else {
      if (w.state === 'blocked' || w.state === 'waiting' && args.operation !== 'answer' ||
          args.operation === 'answer' && w.state !== 'waiting' ||
          args.operation === 'resume' && w.state !== 'paused') return fault('请核对待回答问题或等待未决结果，不会重复执行。')
      if (vetoParallel(action.text)) {
        if (w.state !== 'running') return fault('本次限制不允许继续并行处理。')
        w.state = 'paused'
        origin.workStage = 'paused'
        w.generation++
        await tx.save(origin)
        return { data: { accepted: false, operation: 'pause', reason: '已暂停，不能按原方式继续并行处理。' } }
      }
      if (args.operation !== 'resume') {
        if (action.text.length > 1500) return fault('请只写本次补充要求。')
        const update = args.operation === 'answer'
          ? JSON.stringify({ 提问仅供理解不代表授权: w.question, 作者回答: action.text }) : action.text
        const revised = [w.revision, update].filter(Boolean).join('\n')
        if (revised.length > 3500) return fault('补充过长。')
        w.revision = revised
      }
      delete w.question
      if (args.operation !== 'amend' || w.state !== 'paused') {
        w.state = 'running'
        origin.workStage = 'running'
      }
    }
    // A clarification invalidates the pending *review*, not independent reads.
    w.generation++
    w.due = now
    await tx.save(origin)
    return { data: { accepted: true, operation: args.operation } }
  })
export const parallelTools = [dispatch, manage]
