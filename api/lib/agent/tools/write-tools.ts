import { repeatedWritePart } from '../write-batch-progress.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { replacementGuidance } from '../replacement-draft.js'
import { partialReplacement, PLAN_SAVE_GUIDANCE, writeBatchFields } from '../write-sections.js'
import { memorySaveParameters } from '../memory-tool-parameters.js'
import { lockNovelActiveScope } from '../../data/novel-write-lock.js'
import { planMetadataPatchSchema } from '../../../../shared/contracts/novel-plans.js'
import { applyPlanMetadataPatch, findOwnedPlan, findPlanByIdentity, planKind, novelPlanHash, planTarget, resolveDetailPlanWrite } from '../novel-plan-contract.js'
import { z } from 'zod'
import { createHash } from 'node:crypto'

import type { Prisma } from '@prisma/client'

import { DataAccessError, prisma } from '../../prisma.js'
import { resolveExistingMemoryType, saveStoryMemory } from '../story-memory.js'
import { defineTool, type ToolResult } from './types.js'
import { executeDurablePlanSave, planTargetHash } from './durable-plan.js'
import { resolveMemorySource } from './memory-source.js'
import { recordPlanContentHash } from './plan-observation.js'
import { sequentialWritingEnabled } from '../sequential-writing-rollout.js'

/**
 * 记忆与计划写工具集。
 * 阶段 P3：章节工具拆至 chapter-tools.ts、作品维度工具拆至 novel-tools.ts，
 * 本文件保留创作记忆沉淀与计划文件夹读写（工具定义逐字不动）。
 */

export const memorySaveTool = defineTool({
  name: 'memory_save',
  title: '沉淀创作记忆',
  description:
    '按后文需要保存持久变化。一次性场景和随身物件随相关事件记，需独立追踪的对象才分别建档。续写后先查原卡，有卡用 memoryId 与 section 只更新变化的小节并保持卡名，确认缺卡才新建。名称确有变化时用 renameTo。仅在作者明确要求纠正误名、原名有依据时用 restoreTitle。人物卡只写已确立的人物设定，后续更新「当前处境」或「关键经历」。物品记录「持有人」，故事线记录「当前进展」，同一故事线跨章沿用原卡。标明正文来源章节。章节改动后，先用 chapter_read 核对最新正文，同一来源章的多张卡共用本次回读得到的 revision，优先附能在正文唯一定位的逐字 sourceQuote。不要沿用早于最近一次写入的版本。必要时另标起效章。仅作者知情的段落传 knownBy=[]，揭晓后更新。试写和待定情节保持原本范围。',
  parameters: memorySaveParameters,
  coerceArgs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
    let source = raw as Record<string, unknown>
    for (const key of ['arguments', 'args', 'params', 'parameters', 'memory'] as const) {
      const wrapped = source[key]
      if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped)) {
        const candidate = wrapped as Record<string, unknown>
        if ([candidate.content, candidate.text, candidate.body, candidate.summary, candidate.title, candidate.name, candidate.subject].some((value) => value !== undefined)) {
          source = { ...candidate, sourceChapterId: source.sourceChapterId ?? candidate.sourceChapterId }
          break
        }
      }
    }
    const result: Record<string, unknown> = { ...source }
    result.memoryType = result.memoryType ?? result.type ?? result.memory_type
    // Only established equivalent names; unknown types still fail schema validation.
    if (typeof result.memoryType === 'string') {
      const aliases: Record<string, string> = { world_setting: 'worldbuilding', setting: 'worldbuilding', world_building: 'worldbuilding', character_card: 'characterCard', chapter_summary: 'chapterSummary', story_bible: 'storyBible' }
      const type = result.memoryType.trim()
      result.memoryType = type ? aliases[type] ?? type : undefined
    }
    result.title = result.title ?? result.name ?? result.subject
    result.content = result.content ?? result.text ?? result.body ?? result.summary
    result.importance = result.importance ?? result.priority ?? result.weight ?? 70
    result.sourceChapterId = result.sourceChapterId ?? result.chapterId ?? result.source_chapter_id
    if (Array.isArray(result.content)) result.content = result.content.map((item) => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    else if (result.content && typeof result.content === 'object') result.content = JSON.stringify(result.content)
    else if (typeof result.content === 'number' || typeof result.content === 'boolean') result.content = String(result.content)
    if (typeof result.title === 'number') result.title = String(result.title)
    if (typeof result.title === 'string') result.title = result.title.trim().slice(0, 120)
    // 冻结的旧调用仍使用同一归一化规则；已有卡小节的名称由持久层决定。
    if (typeof result.title !== 'string' || !result.title.trim()) {
      const content = typeof result.content === 'string' ? result.content.trim() : ''
      if (content) {
        const firstLine = content.split(/\r?\n/)[0].trim()
        const firstSentence = firstLine.split(/[。！？；!?;]/)[0].trim()
        result.title = (firstSentence || firstLine).slice(0, 40)
      }
    }
    if (typeof result.content === 'string') result.content = result.content.trim()
    const importance = Number(result.importance)
    result.importance = Number.isFinite(importance) ? Math.min(100, Math.max(1, Math.round(importance))) : 70
    if (typeof result.sourceChapterId !== 'string' || !result.sourceChapterId.trim()) delete result.sourceChapterId
    return result
  },
  permission: { plan: 'allow', build: 'allow', review: 'allow' },
  readOnly: false,
  async execute(ctx, args) {
    const evidence = await resolveMemorySource(ctx, args)
    const memoryType = args.memoryType ?? await resolveExistingMemoryType(ctx.transaction ?? prisma, ctx.novelId, ctx.userId, args.memoryId)
    const result = await saveStoryMemory({
      userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId,
      sourceChapterId: args.sourceChapterId ?? null, memoryType,
      layer: ['novelSummary', 'storyBible', 'authorProfile', 'continuityRule'].includes(memoryType) ? 'L3' : ['chapterSummary', 'volumeSummary', 'storyArc', 'sceneState', 'relationshipState'].includes(memoryType) ? 'L2' : 'L1',
      title: args.title, content: args.content, importance: args.importance,
      confidence: evidence.confidence, status: 'inferred', explicitSave: true,
      recoverSectionTarget: ctx.durableMemoryEvidence?.recoverSectionTarget
        ?? (args.revision !== undefined && !ctx.transaction && !ctx.inlineChild && !ctx.personalizationApproved),
      memoryId: args.memoryId ?? null,
      renameTo: args.renameTo, restoreTitle: args.restoreTitle,
      identityKey: args.identityKey, aliases: args.aliases, section: args.section,
      effectiveFromChapterId: args.effectiveFromChapterId, knownBy: args.knownBy,
      overwrite: args.overwrite === true,
      evidence,
    }, ctx.transaction)
    return {
      savedMemoryId: result.id,
      display: { kind: 'memoryCard', memoryId: result.id, memoryType, title: result.title },
      output: `已${result.action === 'created' ? '保存' : '更新'}创作记忆 [${memoryType}] ${result.title}（memoryId=${result.id}）。`,
      summary: `${result.action === 'created' ? '沉淀' : '更新'}记忆「${result.title}」`,
    }
  },
})

export const planSaveTool = defineTool({
  name: 'plan_save',
  title: '写入计划',
  description:
    '把内容保存到作品树「计划」文件夹。' + PLAN_SAVE_GUIDANCE + '大纲写主线、转折与结局；细纲落实本章行动、冲突、结果和章末承接。换章使用新目标及标题。回执给出planId及版本，后续按原目标使用。',
  parameters: z.object({
    ...planMetadataPatchSchema.shape,
    ...writeBatchFields,
    title: z.string().min(2).max(60).describe('计划标题，如"第六章规划"'),
    content: z.string().min(1).describe('完整 Markdown 计划。只有需分段交付时传实际小节，完成后再汇报整份计划。'),
    mode: z.enum(['replace', 'append']).optional().describe('默认 replace 保存完整正文；明确续写或需要分段追加时使用 append。'),
    expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('版本保护，可传最近plan_save或plan_read返回的contentHash；省略时只使用本次执行中服务端已记录的读取/保存版本，没有记录必须先plan_read。不要猜测或计算hash'),
    planId: z
      .string()
      .optional()
      .describe('要修订的既有计划 id（工具返回或上下文提供）。修订已有计划时必传；新建计划时不传'),
  }),
  // 校验前兜底修复：plan_save 是「参数校验失败」小概率事故的高发工具（长上下文下模型偶发
  // planId:null、标题超长/非字符串、参数嵌套一层、别名键），修好再进 zod，避免整次写入作废
  coerceArgs(raw: unknown, readback = agentReviewReadbackEnabled()): unknown {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return raw
    }

    let obj = raw as Record<string, unknown>

    const asRecord = (value: unknown): Record<string, unknown> | null => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null
      return value as Record<string, unknown>
    }
    const parseRecord = (value: unknown): Record<string, unknown> | null => {
      const direct = asRecord(value)
      if (direct) return direct
      if (typeof value !== 'string' || !value.trim().startsWith('{')) return null
      try { return asRecord(JSON.parse(value)) } catch { return null }
    }

    // 模型偶发把参数包在 arguments/args/params 键里（把 function calling 内部结构当成参数），
    // 或该键值为字符串化 JSON：优先解包一层，避免「参数校验失败」把整次写入作废
    const unwrapWrapped = (record: unknown): Record<string, unknown> | null => {
      const candidate = parseRecord(record)
      return candidate && (candidate.title !== undefined || candidate.content !== undefined || candidate.text !== undefined || candidate.markdown !== undefined)
        ? candidate
        : null
    }
    for (const wrapKey of ['arguments', 'args', 'params', 'parameters', 'parameter', 'input', 'payload', 'tool_input', 'plan'] as const) {
      const wrapped = obj[wrapKey]
      const direct = unwrapWrapped(wrapped)
      if (direct) {
        obj = { ...direct, planId: obj.planId ?? direct.planId, mode: obj.mode ?? direct.mode, expectedContentHash: obj.expectedContentHash ?? direct.expectedContentHash, ...Object.fromEntries([...Object.keys(planMetadataPatchSchema.shape), ...Object.keys(writeBatchFields)].map(key => [key, obj[key] !== undefined ? obj[key] : direct[key]])) }
        break
      }
    }

    // 某些兼容层把参数编码成 [{name, value}]，或把 content 再包成 {value/text}。
    const parameterList = Array.isArray(obj.parameters) ? obj.parameters : Array.isArray(obj.params) ? obj.params : null
    if (parameterList) {
      const flattened: Record<string, unknown> = {}
      for (const item of parameterList) {
        const entry = asRecord(item)
        const name = typeof entry?.name === 'string' ? entry.name : typeof entry?.key === 'string' ? entry.key : ''
        if (name) flattened[name] = entry?.value ?? entry?.content ?? entry?.text
      }
      if (flattened.title !== undefined || flattened.content !== undefined) obj = { ...obj, ...flattened }
    }

    // 模型偶发把参数嵌套一层（如 {"plan": {...}}）：根层缺 title/content 时展平
    if (obj.title === undefined && obj.content === undefined) {
      const nested = Object.values(obj).find(
        (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
      ) as Record<string, unknown> | undefined
      if (nested && (nested.title !== undefined || nested.content !== undefined)) {
        obj = { ...nested, planId: obj.planId ?? nested.planId, mode: obj.mode ?? nested.mode, expectedContentHash: obj.expectedContentHash ?? nested.expectedContentHash, ...Object.fromEntries([...Object.keys(planMetadataPatchSchema.shape), ...Object.keys(writeBatchFields)].map(key => [key, obj[key] !== undefined ? obj[key] : nested[key]])) }
      }
    }

    const result: Record<string, unknown> = { ...obj }

    // 别名键兜底
    if (result.title === undefined) {
      result.title = result.name ?? result.planTitle
    }
    if (result.content === undefined) {
      result.content = result.text ?? result.markdown ?? result.body
    }
    if (result.content === 'undefined' || result.content === 'null') delete result.content
    const nestedContent = asRecord(result.content)
    if (nestedContent) {
      result.content = nestedContent.value ?? nestedContent.text ?? nestedContent.markdown ?? nestedContent.body
    }

    // 最后一层保守恢复：根对象里若只有一段明显的长文本，把它视为计划正文；ID、标题与说明不参与。
    if (result.content === undefined) {
      const candidates = Object.entries(result)
        .filter(([key, value]) => !['title', 'name', 'planTitle', 'planId', 'id', 'reason', 'summary', 'mode', 'expectedContentHash', ...Object.keys(writeBatchFields), ...Object.keys(planMetadataPatchSchema.shape)].includes(key) && typeof value === 'string')
        .map(([, value]) => value as string)
        .filter((value) => value.trim().length >= 20)
        .sort((left, right) => right.length - left.length)
      if (candidates[0]) result.content = candidates[0]
    }

    // planId 空值（null 已在 loop 层剔除，这里再防空串）一律视为新建
    if (typeof result.planId !== 'string' || result.planId.trim().length === 0) {
      delete result.planId
    } else {
      result.planId = result.planId.trim()
    }

    // XML/DSML fallback can preserve indentation around enum values.
    if (readback) for (const key of ['planKind', 'mode'] as const) {
      if (typeof result[key] === 'string') result[key] = result[key].trim()
    }

    // content 段落数组拼成全文
    if (Array.isArray(result.content)) {
      result.content = result.content
        .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
        .join('\n')
    } else if (typeof result.content === 'number' || typeof result.content === 'boolean') {
      result.content = String(result.content)
    }

    // title 非字符串/超长/过短兜底：数字转串、超长截断、缺失或过短从正文首个标题行派生
    if (typeof result.title === 'number') {
      result.title = String(result.title)
    }
    if (typeof result.title === 'string') {
      result.title = result.title.trim().slice(0, 60)
    }
    if (typeof result.title !== 'string' || result.title.length < 2) {
      const heading =
        typeof result.content === 'string' ? /^#{1,6}\s*(.+)$/m.exec(result.content)?.[1]?.trim() : undefined
      result.title = (heading && heading.length >= 2 ? heading : '创作计划').slice(0, 60)
    }

    return result
  },
  permission: { plan: 'allow', build: 'allow', review: 'deny' },
  readOnly: false,
  async execute(ctx, args): Promise<ToolResult> {
    const sequential = ctx.sequentialWritingEnabled ?? sequentialWritingEnabled({ scope: ctx.writingScope })
    if (ctx.durablePlan) {
      const capturedCtx = { ...ctx, toolAuthority: new Map(ctx.toolAuthority), protectedChapterIds: new Set(ctx.protectedChapterIds) }
      const capturedArgs = { ...args }
      const routedId = ctx.durablePlan.saveRoute?.id
      const observedParentHash = ctx.durablePlan.observedParentHash
      const planId = routedId === undefined ? capturedArgs.planId : routedId ?? undefined
      return executeDurablePlanSave(capturedCtx, capturedArgs,
        raw => Object.fromEntries(Object.entries(planSaveTool.parameters.parse(planSaveTool.coerceArgs!(raw, ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled(ctx.writingScope)))).filter(([, value]) => value !== undefined)),
        (tx, verifiedContentHash, legacyCreationReplay, verifiedPlanHash) => {
          return planSaveTool.execute({ ...capturedCtx, durablePlan: undefined, transaction: tx, legacyPlanCreationReplay: legacyCreationReplay,
            planSaveTargetResolved: true,
            planContentHashes: planId && verifiedContentHash ? new Map([[planId, verifiedContentHash]]) : undefined,
            planSemanticHashes: planId && verifiedPlanHash ? new Map([[planId, verifiedPlanHash]]) : undefined },
          { ...capturedArgs, planId, expectedParentPlanHash: capturedArgs.expectedParentPlanHash ?? observedParentHash })
        })
    }
    if (!args.planId && !args.planKind && (!sequential || args.mode !== 'append') && !ctx.legacyPlanCreationReplay) return { outcome: 'failed', failureCode: 'PLAN_KIND_REQUIRED',
      summary: '新建计划需要明确类型', output: '新建计划必须明确传入 planKind=outline（大纲）或 detail（细纲）。未创建或改写任何计划；修订旧计划请先 plan_read，再明确传入 planId，不按标题猜测类型。' }
    const db = ctx.transaction ?? prisma
    if (args.planKind && !ctx.transaction) return prisma.$transaction(async tx => planSaveTool.execute({ ...ctx, transaction: tx }, args))
    if (ctx.transaction) await lockNovelActiveScope(db, ctx.novelId)
    const title = args.title.trim()
    ctx.signal.throwIfAborted()
    const missingAppendTarget: ToolResult = {
      outcome: 'failed', summary: '追加计划需要已保存的目标版本',
      output: sequential ? '请使用这章细纲的保存回执或先用 plan_read 核对它，再追加完整小节。已保存内容保持原样。'
        : '先用 plan_read 读取已保存计划，再带 planId、contentHash（作为expectedContentHash）及mode=append追加完整小节。未执行任何写入。',
    }
    const appending = args.mode === 'append'
    if (appending && (!sequential || !args.target && !ctx.planContentHashes)
      && (!args.planId || !(args.expectedContentHash ?? ctx.planContentHashes?.get(args.planId)))) return missingAppendTarget
    const explicit = args.planId ? await findOwnedPlan(db, ctx.userId, ctx.novelId, args.planId) : null
    if (!ctx.transaction && (explicit && planKind(explicit.metadata) !== 'legacy' || appending && !args.planId)) {
      return prisma.$transaction(async tx => planSaveTool.execute({ ...ctx, transaction: tx }, args))
    }
    let existing = explicit
    if (sequential && !ctx.planSaveTargetResolved) {
      try {
        const route = await resolveDetailPlanWrite(db, ctx.userId, ctx.novelId, args, explicit)
        if (route) {
          args = { ...args, planId: route.id ?? undefined }
          existing = route.plan
        }
      } catch (error) {
        if (error instanceof DataAccessError && error.code.startsWith('PLAN_TARGET_')) {
          return { outcome: 'failed', failureCode: error.code, summary: '请核对细纲写入目标', output: error.message }
        }
        throw error
      }
    }
    if (ctx.assembledReplacement && (!existing || existing.id !== ctx.assembledReplacement.target
      || ctx.assembledReplacement.planHash && planTargetHash(existing) !== ctx.assembledReplacement.planHash)) return {
      outcome: 'failed', failureCode: 'PLAN_REVISION_CONFLICT', summary: '计划未被替换',
      output: '目标或版本已变化。请重新核对原计划，不能把临时稿改写到其他计划。',
    }
    const expectedContentHash = args.expectedContentHash ?? (args.planId ? ctx.planContentHashes?.get(args.planId) : undefined)
    if (appending && (!args.planId || !expectedContentHash)) return missingAppendTarget
    if (!args.planId) existing ??= await findPlanByIdentity(db, ctx.userId, ctx.novelId, args)
    const repeat = repeatedWritePart(ctx.writeBatches, 'plan_save', args, existing?.id)
    if (repeat) return { outcome: 'failed', summary: '未重复执行计划写入', output: repeat }
    if (existing && ctx.planSaveApprovedCreate) return { outcome: 'failed', failureCode: 'PLAN_REVISION_CONFLICT',
      output: '确认后同一目标已有细纲。请先核对该细纲，已保存内容保持原样。' }
    if (args.planId && !existing) {
      return {
        output: `未找到 planId=${args.planId} 对应的计划，本次未执行任何写入。请核对 planId，或不传 planId 重试（同名计划会自动就地更新）。`,
        summary: '计划更新失败：planId 不存在',
        outcome: 'failed',
      }
    }

    if (appending && existing && (existing.content === args.content || existing.content.endsWith(`\n\n${args.content}`))) return {
      summary: '相同小节已在计划末尾，未重复追加',
      output: `planId=${existing.id} 的末尾已有本次完整小节。继续下一节，不要重复追加，也不能据此声称整份计划完成。`,
      display: { kind: 'planDiff', artifactId: existing.id, title: existing.title,
        beforeTitle: existing.title, before: existing.content, after: existing.content },
    }
    if (existing && expectedContentHash && createHash('sha256').update(existing.content).digest('hex') !== expectedContentHash) return {
      outcome: 'failed', summary: '计划版本已变化，未重复写入', output: '先用 plan_read 核对当前正文及contentHash；确认本小节是否已保存，仅追加尚未保存的小节，不原样重试旧版本。',
    }
    if (!appending && existing && partialReplacement(existing.content, args, !!ctx.assembledReplacement)) return {
      outcome: 'failed', failureCode: 'PLAN_PARTIAL_REPLACEMENT', summary: '分段未覆盖已有计划',
      output: '此计划已有正文，分段首节没有写入。若要续写请沿用原 planId 和版本，用 mode=append 追加。整体替换可一次提交完整新稿。' + replacementGuidance,
    }
    const content = appending && existing && (!sequential || existing.content) ? `${existing.content}\n\n${args.content}` : args.content
    const contentHash = createHash('sha256').update(content).digest('hex')
    const nextContent = args.content.trim()
    const looksPlaceholder = /^(placeholder|todo|tbd|n\/a|待补充|待填充|待完善|占位|暂无|略)[\s.。…]*$/i.test(nextContent)
    const beforeLength = existing?.content.trim().length ?? 0
    if (looksPlaceholder) {
      return {
        output: existing
          ? `已拦截本次计划更新：传入内容疑似占位或不完整（${nextContent.length} 字，原计划 ${beforeLength} 字），计划《${existing.title}》保持原样未被修改。${appending ? '追加必须传入一个完整小节，不能传占位文本；保留mode=append和expectedContentHash，不重发整份长计划。' : '替换必须传入完整正文；长计划新增内容应使用mode=append逐小节追加。'}请带上planId=${existing.id}重新调用；如确需删除计划请改用plan_delete。`
          : `已拦截本次计划写入：传入内容疑似占位文本（「${nextContent.slice(0, 20)}」），未创建任何计划。请携带完整的计划正文（Markdown 全文）重新调用 plan_save。`,
        summary: '计划写入已拦截：疑似占位/不完整内容',
        outcome: 'failed',
      }
    }

    const linkedDetail = sequential && existing && planKind(existing.metadata) === 'detail' && planTarget(existing.metadata)
    const outline = (args.planKind ?? planKind(existing?.metadata)) === 'outline'
    const metadata = await applyPlanMetadataPatch(db, ctx.userId, ctx.novelId, existing, { ...args,
      ...(outline || linkedDetail && args.target === null ? { target: undefined } : {}),
      ...(outline || linkedDetail && args.parentPlanId === null ? { parentPlanId: undefined } : {}),
      expectedPlanHash: args.expectedPlanHash ?? (args.planId ? ctx.planSemanticHashes?.get(args.planId) : undefined),
      expectedParentPlanHash: args.expectedParentPlanHash ?? (args.parentPlanId ? ctx.planSemanticHashes?.get(args.parentPlanId) : undefined) }, content)
    metadata.savedAsPlan = true

    const planHash = novelPlanHash({ content, metadata })
    const kind = planKind(metadata)
    const link = sequential && kind === 'detail' ? { planLink: { planKind: kind, target: planTarget(metadata),
      parentPlanId: typeof metadata.parentPlanId === 'string' ? metadata.parentPlanId : null } } : {}
    if (existing) {
      const beforeTitle = existing.title
      const before = existing.content
      ctx.signal.throwIfAborted()
      if (appending || expectedContentHash || args.expectedPlanHash || ctx.assembledReplacement) {
        const saved = await db.agentArtifact.updateMany({
          where: { id: existing.id, content: existing.content, title: existing.title, updatedAt: existing.updatedAt },
          data: { title: appending ? existing.title : title, content, metadata: metadata as Prisma.InputJsonValue },
        })
        if (saved.count !== 1) return { outcome: 'failed', summary: '计划版本已变化，未追加', output: '并发修改已发生，未写入。请plan_read核对正文和contentHash后再继续，不能重复追加已保存小节。' }
        recordPlanContentHash(ctx, existing.id, contentHash, planHash)
        return { summary: `${appending ? '追加' : '更新'}计划《${appending ? existing.title : title}》 · ${args.content.length} 字`,
          output: `${appending ? '已追加一个完整小节' : '已按核对版本更新计划'}，planId=${existing.id}，contentHash=${contentHash}，planHash=${planHash}，累计${content.length}字。继续追加剩余小节直到原计划完整，不重复已保存内容。`,
          display: { kind: 'planDiff', ...link, artifactId: existing.id, title: appending ? existing.title : title, beforeTitle: existing.title, before: existing.content, after: content } }
      }
      const updated = await db.agentArtifact.update({
        where: { id: existing.id },
        data: { title, content: args.content, metadata: metadata as Prisma.InputJsonValue },
      })
      recordPlanContentHash(ctx, updated.id, contentHash, planHash)

      return {
        output: `已就地更新既有计划《${beforeTitle}》（planId=${updated.id}，contentHash=${contentHash}，planHash=${planHash}，${args.content.length} 字），没有新建副本。如长计划尚未完整，继续mode=append追加剩余小节；只有完成原目标后才向作者汇报完成。`,
        summary: `更新计划《${title}》 · ${args.content.length} 字`,
        display: {
          kind: 'planDiff',
          ...link,
          artifactId: updated.id,
          title,
          beforeTitle,
          before,
          after: args.content,
        },
      }
    }

    const artifact = await db.agentArtifact.create({
      data: {
        runId: ctx.runId,
        artifactType: 'chapterPlan',
        title,
        content: args.content,
        metadata: metadata as Prisma.InputJsonValue,
      },
    })
    recordPlanContentHash(ctx, artifact.id, contentHash, planHash)

    return {
      output: `已把《${title}》写入计划文件夹（planId=${artifact.id}，contentHash=${contentHash}，planHash=${planHash}，${args.content.length} 字）。如长计划尚未完整，继续mode=append追加剩余小节；只有完成原目标后才向作者汇报完成。后续修订带planId就地更新，不新建副本。`,
      summary: `写入计划《${title}》 · ${args.content.length} 字`,
      display: { kind: 'planFile', ...link, artifactId: artifact.id, title, content: args.content },
    }
  },
})

export const planRenameTool = defineTool({
  name: 'plan_rename',
  title: '重命名计划',
  description:
    '就地重命名「计划」文件夹里的一份既有计划（只改标题，不动正文）。作者要求改计划名字时必须用本工具，禁止用 plan_save 另存一份新计划。',
  parameters: z.object({
    planId: z.string().min(1).describe('要重命名的计划 id（plan_save 返回或上下文提供）'),
    title: z.string().min(2).max(60).describe('新的计划标题'),
  }),
  permission: { plan: 'allow', build: 'allow', review: 'deny' },
  readOnly: false,
  async execute(ctx, args) {
    const db = ctx.transaction ?? prisma
    const existing = await db.agentArtifact.findFirst({
      where: {
        id: args.planId,
        artifactType: 'chapterPlan',
        run: { userId: ctx.userId, novelId: ctx.novelId },
      },
    })

    if (!existing) {
      return {
        output: `未找到 planId=${args.planId} 对应的计划，未执行重命名。请核对 planId。`,
        summary: '计划重命名失败：planId 不存在',
        outcome: 'failed' as const,
      }
    }

    const beforeTitle = existing.title
    const title = args.title.trim()
    await db.agentArtifact.update({
      where: { id: existing.id },
      data: { title },
    })

    return {
      output: `已把计划《${beforeTitle}》重命名为《${title}》（planId=${existing.id}），没有新建副本。回复正文只允许一句话确认。`,
      summary: `重命名计划《${beforeTitle}》→《${title}》`,
      display: { kind: 'planRename', artifactId: existing.id, beforeTitle, title },
    }
  },
})

export const planDeleteTool = defineTool({
  name: 'plan_delete',
  title: '删除计划',
  description:
    '把一份既有计划从「计划」文件夹移除（不影响对话记录）。仅在作者明确要求删除/移除某份计划时调用。',
  parameters: z.object({
    planId: z.string().min(1).describe('要删除的计划 id'),
  }),
  permission: { plan: 'allow', build: 'ask', review: 'deny' },
  readOnly: false,
  async execute(ctx, args): Promise<ToolResult> {
    const db = ctx.transaction ?? prisma
    if (ctx.transaction) await lockNovelActiveScope(db, ctx.novelId)
    const existing = await db.agentArtifact.findFirst({
      where: {
        id: args.planId,
        artifactType: 'chapterPlan',
        run: { userId: ctx.userId, novelId: ctx.novelId },
      },
    })

    if (!existing) {
      return {
        output: `未找到 planId=${args.planId} 对应的计划，未执行删除。请核对 planId。`,
        summary: '计划删除失败：planId 不存在',
        outcome: 'failed' as const,
      }
    }

    if (planKind(existing.metadata) !== 'legacy' && !ctx.transaction) return prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, ctx.novelId)
      return planDeleteTool.execute({ ...ctx, transaction: tx }, args)
    })
    ctx.signal.throwIfAborted()
    const metadata = {
      ...((existing.metadata as Record<string, unknown> | null) ?? {}),
      savedAsPlan: false,
    }
    await db.agentArtifact.update({
      where: { id: existing.id },
      data: { metadata: metadata as Prisma.InputJsonValue },
    })

    return {
      output: `已把计划《${existing.title}》从计划文件夹移除（planId=${existing.id}）。回复正文只允许一句话确认。`,
      summary: `删除计划《${existing.title}》`,
      display: { kind: 'planDelete', artifactId: existing.id, title: existing.title },
    }
  },
})

export const planExitTool = defineTool({
  name: 'plan_exit',
  title: '提交计划',
  description:
    'Plan 模式专用：完成分析后调用此工具提交结构化计划并请求切换到 Build 执行。summary 是一句话总结，steps 是按执行顺序排列的步骤。',
  parameters: z.object({
    summary: z.string().min(1).max(300).describe('计划的一句话总结'),
    steps: z
      .array(
        z.object({
          title: z.string().min(1).max(120).describe('步骤标题'),
          detail: z.string().max(600).optional().describe('步骤说明'),
        }),
      )
      .min(1)
      .max(12)
      .describe('执行步骤列表'),
  }),
  permission: { plan: 'allow', build: 'deny', review: 'deny' },
  readOnly: true,
  async execute(_ctx, args) {
    return {
      output: '计划已提交给用户确认。请停止输出更多内容，等待用户决定是否执行。',
      summary: `提交计划 · ${args.steps.length} 步`,
      display: { kind: 'plan', summary: args.summary, steps: args.steps },
    }
  },
})
