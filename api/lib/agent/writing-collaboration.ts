import { chapterReviewWorkflowEnabled } from './chapter-review-rollout.js'
import { completedToolRounds } from './context-budget.js'
import { withoutEmptyContinuations } from './tool-turn-history.js'
import { sequentialWritingEnabled } from './sequential-writing-rollout.js'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { DataAccessError } from '../prisma.js'
import { activeChapterScope } from '../data/internal.js'
import { originalTaskRunIds } from './original-request.js'
import { readEffectiveWritingRequest } from './writing-scope.js'
import { qualityReportCheckedCurrentContent } from './quality-report-contract.js'
import type { ChatMessage } from '../ai-service.js'

const SEQUENTIAL_WRITING_GUIDANCE = '创作协作：连写多章默认逐章建写：chapter_create 按目标位置建空章，chapter_write 用返回的 chapterId 写完本章，再建下一章。已有章按真实 ID 复用，回读前章只作参考。保留逐章保存回执。清单按实际交付安排；共用检查集中记录，保存和检查各按自己的回执更新，例行可选检查不自动形成待办。已有同版本、同范围的有效资料直接使用。独立的只读查询可在同一轮提出，按各自回执核对；有依赖、付费、确认和写入操作依序执行。'
const PREVIOUS_WRITING_GUIDANCE = '创作协作：完整理解原作者目标；多章按原目标保存并保留逐章交付回执。待办记录作者要求的产物和检查，例行的可选检查不自动形成待办。需要新章时先用 chapter_create 建立仅标题的空章，再把真实 chapterId 交给 chapter_write；已有章节、准备和正文复用，不重复创建或覆盖已完成稿。'
const forwardWriting = '多章续写以推进到作者指定的最后一章为主。已经写好的前章只作承接依据，回读不等于要改。可在新章自然交代的细节就向前写；只有作者要求回改，或原文证实存在影响主线的严重事实、因果、人物知情或时间矛盾且无法在新章化解，才在授权内最小修正旧章，随即返回当前进度。不要因润色建议、报告过期或担心遗漏而来回重写、复查。'
export const WRITING_COLLABORATION_GUIDANCE = `${SEQUENTIAL_WRITING_GUIDANCE}
${forwardWriting}
按实际子任务发现并加载 Skill：目录元数据不等于已使用，写作、连续性审阅和表达质量各有职责；进入新子任务时读取相应 phase 的说明，并用于当前产出，不机械加载全部技能。按原请求与具体风险决定检查；作者明确要求的检查按要求完成，局部修改只核对实际受影响的要求。
完整新章或大幅修订保存后，在交付前分别判断两类复查是否有价值。作者点名的检查按要求办；多人对白趋同、情绪突变、反复解释或关键兑现欠力时优先人类感。衔接复查用 continuity_validate 核对前文事实、因果、时间线和人物知道什么；人类感复查用 quality_analyze 核对人物声口、情绪铺垫、叙述节奏和表达的自然度。两项都需要时先对同一版已保存正文取得只读报告（readOnly=true），集中判断后再统一局部修改。本次连写两章及以上时，优先用已获准的 chapter_review_batch 检查成组的已保存章节。不同检查各自给结论，每章的已有有效结果直接复用。作者指定或命中自检场景的审阅 Skill 用 creative_critique 单独检查，多章按 custom 随批次提交；加载技能不等于完成审查，技能报告不能替代衔接和人类感报告；作者指定审阅子 Agent 时，按批次给同一个子 Agent 准确的章节 ID、顺序和审阅范围，请逐章给出证据。
首轮复查后已修改并保存的章节，下一步用 chapter_read 查看改动处和受影响的前文，不再调批量或单章复查。具体问题仍存在或修改引入了矛盾时，定位、修正并回读相关位置。核对完成就继续下一章或交付。作者要求独立终检或正式提交需要的检查仍按要求执行。首轮报告记录所检正文；局部回读只能说明实际核对的位置。可选的风格意见留在报告里。部分检查失败时保留可用结果，其他正文与章节继续，未知请求先核对原回执。`

const LEGACY_WRITING_COLLABORATION_GUIDANCE = `创作协作：完整理解原作者目标；多章用原待办逐章保留正文、连续性、人类感和意见处置的完成状态，不把保存或一种检查当作全部完成。需要新章时先用 chapter_create 建立仅标题的空章，再把真实 chapterId 交给 chapter_write；已有章节、准备和正文复用，不重复创建或覆盖已完成稿。
按实际子任务发现并加载 Skill：目录元数据不等于已使用，写作、连续性审阅和表达质量各有职责；进入新子任务时读取相应 phase 的说明，并用于当前产出，不机械加载全部技能。按原请求与具体风险决定检查；作者明确要求的检查按要求完成，局部修改只核对实际受影响的要求。
完整新章或大幅修订保存后，在交付前分别判断两类复查是否有价值。作者点名的检查按要求办；多人对白趋同、情绪突变、反复解释或关键兑现欠力时优先人类感。衔接复查用 continuity_validate 核对前文事实、因果、时间线和人物知道什么；人类感复查用 quality_analyze 核对人物声口、情绪铺垫、叙述节奏和表达的自然度。工具可用且贴合当前需求时，优先用独立报告核对当前保存稿。先后顺序、是否同轮以及后续取舍由你按实际需要决定。衔接回执只覆盖衔接，不能证明表达质量已复查；未调用或未取得完整结果时如实说明。
复查保持同一标准，先核对报告与当前正文及前文版本。逐项区分旧问题仍存、修改引入、首轮遗漏、旧判断不成立和可选建议；真实新问题照实处理，不能换个说法反复升级建议，也不能为通过忽略漏检。相关修法合并后局部修改，复核优先看原问题、改动处及受影响的来源；没有实质变化复用有效报告。可选建议留在报告里，保存和必要核对已有结果时直接交付。错误可纠正时核对原目标和当前原文，纠正本批参数继续，不重复失败调用或改猜另一章。保存成功、报告取得、意见处理与任务目标完成分别据实说明；没有报告或报告不完整就保留未完成状态。上述协作不构成普通保存的阶段门或额外授权。`

export function writingCollaborationGuidance(reviewWorkflow: boolean, sequential: boolean) {
  if (reviewWorkflow) return sequential ? WRITING_COLLABORATION_GUIDANCE
    : PREVIOUS_WRITING_GUIDANCE + WRITING_COLLABORATION_GUIDANCE.slice(SEQUENTIAL_WRITING_GUIDANCE.length)
  const legacy = sequential ? SEQUENTIAL_WRITING_GUIDANCE + LEGACY_WRITING_COLLABORATION_GUIDANCE.slice(LEGACY_WRITING_COLLABORATION_GUIDANCE.indexOf('\n'))
    : LEGACY_WRITING_COLLABORATION_GUIDANCE
  return legacy + '\n' + forwardWriting
}

const outlineDraftGuidance = '复用已读资料，只核对影响因果或作者要求的缺口，独立读取可并行。细纲从前章未决处起笔，让具体阻力促成人物选择，写清每场行动改变了什么、伏笔如何落地及章末留给下章的问题。大纲按作者指定范围组织主线和阶段转折。篇幅不足时补情节，稿内不标字数。保存按工具约定，同一文件的追加沿用原标题、计划编号、父大纲、目标章节、批次和最新版本。'
const chapterDraftGuidance = '按原请求核对情节、篇幅和章末动作，写清行动完成及结果，不能停在打算或刚开始。独立的前文、计划和档案查询放同一轮。补记只查缺项，同卡合并更新，不同卡可同轮。依赖回执或新版本时分开。保存并核对后就交付，不为总结重读整章。'

export function withDraftDeliveryGuidance(messages: ChatMessage[], intent: 'outline' | 'chapter' | undefined, allowance?: number, recovering = false): ChatMessage[] {
  if (!intent) return messages
  const firstConversation = messages.findIndex(message => message.role !== 'system')
  const position = firstConversation < 0 ? messages.length : firstConversation
  const policy = messages.some(message => message.role === 'system' && message.content.includes(forwardWriting))
  const space = intent === 'outline' ? `${allowance ? `本轮共${allowance} token，推理与工具参数共享，上限不是目标，尽快开始交付。` : ''}材料齐后只核对关键因果和伏笔，直接在交付内容中展开情节，不在思考中预写全文或反复计算字数。\n` : allowance ? `常规单次${allowance} token含推理和参数。别在推理中预写，留足收尾空间。能写全就一次提交，长稿按场景续写。\n` : ''
  const guidance: ChatMessage = { role: 'system', content: space + (intent === 'outline' ? outlineDraftGuidance
    : chapterDraftGuidance + (policy ? '' : forwardWriting)) }
  const guided = [...messages.slice(0, position), guidance, ...messages.slice(position)]
  if (recovering) {
    const next = intent === 'outline'
      ? '上一轮没有交付。直接把已确定的情节写进本次交付，避免再次从头推演。'
      : '上一轮没有交付。沿用已核实的素材，新稿可先提交一个完整场景，整稿替换必须完整。'
    guided.push({ role: 'system', content: next + '沿用作者指定的交付方式和授权，已保存的内容不重复写。如果缺少不可替代的事实，只核对该缺口；需要作者决定时只问关键问题。' })
  }
  return guided
}

export const COLLABORATION_MARKER = '[系统/章节协作事实]'

// One measurement per request. Never turn a range, a floor or a multi-part
// instruction into an invented exact target. The model keeps the original goal.
export function manuscriptLength(prompt: string, content: string, before?: string) {
  const han = /(?:\d\s*(?:个)?(?:纯)?\s*汉字|按(?:纯)?汉字(?:数|统计|计)|只(?:算|计)汉字)/u.test(prompt)
    && !/(?:不按|不计|不要按)(?:纯)?汉字/u.test(prompt)
  const measure = (text: string) => han ? text.match(/\p{Script=Han}/gu)?.length ?? 0 : text.length
  const actual = measure(content)
  const matches = [...prompt.matchAll(/(?<![\d.]|\d[,，])(\d+)\s*(?:个)?(?:纯)?(?:汉)?字(?!符)/gu)]
  const match = matches.length === 1 ? matches[0] : undefined
  const target = match && (/^\s*(?:左右|上下)/u.test(prompt.slice(match.index + match[0].length))
    || /(?:约|大概)\s*$/u.test(prompt.slice(0, match.index)))
    && !/(?:[0-9]|[-—~～至到]|至少|最多|不少于|不超过|增补|再写|加写|扩写|追加|删去|删掉|缩减)\s*$/u.test(prompt.slice(0, match.index)) ? Number(match[1]) : undefined
  return { [han ? '汉字数' : '编辑器字数']: actual,
    ...(before !== undefined && before !== '' ? { 本次净增: actual - measure(before) } : {}),
    ...(target && Number.isSafeInteger(target) ? { 篇幅参考: target, 距参考字数: target - actual } : {}) }
}

/** Keep live facts next to the observed result, without giving them the
 * author role or replacing the already recorded tool output. */
export function projectModelCollaborationFacts(messages: ChatMessage[], authorProgress = false): ChatMessage[] {
  const fact = messages.find((message): message is Extract<ChatMessage, { role: 'system' }> => message.role === 'system' && message.content.startsWith(COLLABORATION_MARKER))
  // Preserve tool pairs and any later resume note, without crossing an author turn.
  let index = messages.length - 1
  while (index >= 0 && messages[index].role === 'system') index--
  const latest = messages[index]
  if (!fact || latest?.role !== 'tool') return messages
  const goalStart = COLLABORATION_MARKER + '\n原目标：'
  // The original user turn can carry appended genre and continuity notes.
  // Remove only a complete duplicate, never a prefix of a longer instruction.
  const boundary = fact.content.lastIndexOf('\n当前章节：')
  const goal = boundary > 0 && fact.content.startsWith(goalStart) ? fact.content.slice(goalStart.length, boundary) : ''
  const included = goal && messages.some(message => message.role === 'user' && typeof message.content === 'string'
    && (message.content === goal || message.content.startsWith(goal + '\n\n')))
  // Do not promote an older goal above a different author request.
  // Keep the original system order and the native tool response at the tail.
  if (goal && !included) return messages
  let facts = included ? COLLABORATION_MARKER + fact.content.slice(boundary) : fact.content
  // Only the outbound view gets this cue. A returned batch proves neither
  // completion of the chapter nor a successful review. Both are model judgments.
  if (authorProgress) {
    let start = index
    while (start > 0 && messages[start].role === 'tool') start--
    const [batch] = completedToolRounds(messages.slice(start, index + 1), 0)
    if (batch && !batch.outputs.some(output => output.argumentRejected)
      && batch.assistant.toolCalls?.some(call => chapterEvidence.has(call.name))) {
      facts += '\n写完转首检、看完意见转修订、改完转补记均是换阶段。换阶段时同轮先在 content 用第一人称说一句已证实的结果和下一步，再发 tool_calls。转补记也要说，不能只发记忆工具。仅同组续写、重试或作者要求省略时静默继续。已做完就直接交付。'
    }
  }
  return [...messages.slice(0, index).filter(message => message !== fact), latest, { ...fact, content: facts }, ...messages.slice(index + 1).filter(message => message !== fact)]
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const hash = (content: string) => createHash('sha256').update(content).digest('hex')
const chapterEvidence = new Set(['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'chapter_read',
  'continuity_validate', 'quality_analyze', 'chapter_review_batch', 'creative_critique'])

/** Task-owned observations only. This does not schedule checks, certify goals,
 * create semantic progress, or decide whether any tool is permitted. */
export async function readWritingCollaborationDigest(db: Prisma.TransactionClient, subject: { userId: string; novelId: string; runId: string }, compact = false) {
  const original = await readEffectiveWritingRequest(db, subject)
  const reviewWorkflow = chapterReviewWorkflowEnabled(original.spec)
  const guidance = writingCollaborationGuidance(reviewWorkflow, sequentialWritingEnabled(original.spec))
  const runIds = await originalTaskRunIds(db, subject, original)
  let premiumReview = false
  let reviewCandidate: { id: string; revision: number } | undefined
  const unreviewedDrafts = new Map<string, number>()
  const lastBatch = new Set<string>()
  const changes = new Map<string, { revision: number; before: string }>()
  const touched = new Set<string>()
  const acted = new Set<string>()
  const reviewed = new Set<string>()
  const changedAfterReview = new Map<string, number>()
  const written = new Set<string>()
  const corrections = new Map<string, Set<number>>()
  const unchanged = new Map<string, number>()
  const chapterReads = new Map<string, { revision: number; range?: { start: number; end: number } }>()
  const revised = new Map<string, number>()
  const batchReviews = new Map<string, Map<string, { version: number; status: string }>>()
  // Retain the frozen skill identity and reviewed range across context compaction.
  // A skill report never certifies a continuity or quality requirement.
  const skillReviews = new Map<string, Map<string, { revision: number; status: string; skillIds: string[]; skillVersions: unknown[]; range?: number[] }>>()
  const pinned = new Map<string, string>()
  function noteSkills(id: string, revision: number, status: string, source: Record<string, unknown>, range?: number[]) {
    if (!Array.isArray(source.skillIds) || !source.skillIds.length || !source.skillIds.every(v => typeof v === 'string')) return
    const skillIds = source.skillIds
    const skillVersions = Array.isArray(source.skillVersions) ? source.skillVersions : skillIds.map(key => pinned.get(key) ?? null)
    const records = skillReviews.get(id) ?? new Map()
    records.set(JSON.stringify([skillIds, skillVersions, range]), { revision, status, skillIds, skillVersions, range })
    skillReviews.set(id, records)
    touched.add(id)
    acted.add(id)
  }
  const observe = (name: unknown, result: unknown, args: unknown, frozenReview?: unknown) => {
    const display = object(object(result).display), input = object(args)
    if (name === 'creative_critique') {
      const meta = object(object(frozenReview).metadata)
      if (meta.phase === 'critique' && meta.chapterId === input.chapterId && typeof meta.chapterId === 'string'
        && typeof meta.revision === 'number' && typeof meta.start === 'number' && typeof meta.end === 'number') {
        noteSkills(meta.chapterId, meta.revision, 'complete', meta, [meta.start, meta.end])
      }
      return
    }
    if (name === 'chapter_review_batch' && display.kind === 'reviewBatch'
      && typeof display.reviewType === 'string' && Array.isArray(display.chapters)) {
      for (const value of display.chapters) {
        const row = object(value)
        if (typeof row.chapterId !== 'string' || typeof row.revision !== 'number' || typeof row.status !== 'string') continue
        if (display.reviewType === 'custom' && Array.isArray(input.skillIds) && input.skillIds.length) {
          noteSkills(row.chapterId, row.revision, row.status, input)
          if (row.status === 'complete') reviewed.add(row.chapterId)
          continue
        }
        const reviews = batchReviews.get(row.chapterId) ?? new Map()
        reviews.set(display.reviewType, { version: row.revision, status: row.status })
        batchReviews.set(row.chapterId, reviews)
        touched.add(row.chapterId)
        if (row.status === 'complete') reviewed.add(row.chapterId)
      }
      return
    }
    if (!chapterEvidence.has(String(name)) || name === 'chapter_review_batch') return
    const id = typeof display.chapterId === 'string' ? display.chapterId : input.chapterId
    if (typeof id !== 'string') return
    touched.add(id)
    if (name !== 'chapter_read') acted.add(id)
    if (name === 'quality_analyze') unreviewedDrafts.delete(id)
    const outcome = object(result).reviewOutcome
    if ((name === 'continuity_validate' || name === 'quality_analyze') &&
      (outcome === 'complete' || outcome === 'decision_required' || display.kind === 'chapterDiff')) reviewed.add(id)
    if (name === 'chapter_write' && display.kind === 'chapterDiff' && display.appliedDirectly === true
      && typeof display.revision === 'number' && typeof display.before === 'string' && display.before === display.after) {
      unchanged.set(id, display.revision)
    }
    if (display.kind === 'chapterDiff' && display.appliedDirectly === true && typeof display.revision === 'number'
      && display.after !== display.before) {
      written.add(id)
      if (typeof display.before === 'string') changes.set(id, { revision: display.revision, before: display.before })
      // Follow this task's saved draft across consecutive corrections only.
      if (name === 'chapter_write' || (name === 'chapter_append' && typeof display.before === 'string' && !display.before.trim())
        || ((name === 'chapter_edit_range' || name === 'chapter_append')
        && unreviewedDrafts.get(id) === display.revision - 1)) unreviewedDrafts.set(id, display.revision)
      if (name !== 'chapter_append' && typeof display.before === 'string' && display.before.trim()) {
        const versions = corrections.get(id) ?? new Set<number>()
        versions.add(display.revision)
        corrections.set(id, versions)
      }
      if (reviewed.has(id)) changedAfterReview.set(id, display.revision)
    }
    if (name === 'chapter_edit_range' && display.kind === 'chapterDiff' && display.appliedDirectly
      && typeof display.revision === 'number' && display.after !== display.before) revised.set(id, display.revision)
    if (name === 'chapter_read' && display.kind === 'chapterRef' && typeof display.revision === 'number' && !display.archiveOnly) {
      const range = object(display.range)
      chapterReads.set(id, { revision: display.revision, ...(typeof range.start === 'number' && typeof range.end === 'number'
        ? { range: { start: range.start, end: range.end } } : {}) })
    }
  }
  const run = await db.agentRun.findFirst({ where: { id: subject.runId, userId: subject.userId, novelId: subject.novelId }, select: { taskRootId: true } })
  if (run?.taskRootId) {
    if (!await db.agentExecutionState.findUnique({ where: { taskRootId: run.taskRootId }, select: { taskRootId: true } })) return ''
    const state = await (await import('./runtime-state.js')).readExecutionStateInTransaction(db, run.taskRootId)
    for (const skill of state.configuration?.pinnedSkillVersions ?? []) pinned.set(skill.id, skill.version)
    const evidence = await (await import('./runtime-evidence.js')).collectDurableToolEvidence(db, run.taskRootId, state.frame.revision)
    // The evidence list was verified in this transaction. Read its details by
    // page in the same snapshot, retaining original effect order for "last read".
    const successful = evidence.effects.filter(effect => effect.outcome === 'succeeded' && chapterEvidence.has(effect.action))
    // A resume can append system guidance after a saved tool result. A new
    // author turn, assistant message or different tool still supersedes it.
    const messages = withoutEmptyContinuations(state.frame.state.messages)
    let index = messages.length - 1
    while (index >= 0 && messages[index].role === 'system') index--
    const last = messages[index]
    const receipt = last?.role === 'tool' ? last.historyReceipt : undefined
    const recent = successful.at(-1)
    // Only expose the actual just-returned batch. Never carry a progress
    // boundary across an author turn or turn a historical read into a write.
    if (compact && last?.role === 'tool') {
      const results = new Set<string>()
      const returned = new Set<string>()
      for (; index >= 0; index--) {
        const message = messages[index]
        if (message.role !== 'tool') break
        returned.add(message.toolCallId)
        if (message.historyReceipt) results.add(message.historyReceipt.operationId)
      }
      // Review and memory results may have no chapter history receipt. Pair
      // by native call id only. "Returned" makes no claim about success.
      const caller = messages[index]
      if (caller?.role === 'assistant') {
        for (const call of caller.toolCalls ?? []) if (returned.has(call.id)) lastBatch.add(call.name)
      }
      if (!lastBatch.size) for (const effect of successful) if (results.has(effect.operationId)) lastBatch.add(effect.action)
    }
    if (compact && recent
      && ['chapter_write', 'chapter_edit_range', 'chapter_append', 'chapter_read'].includes(recent.action)
      && receipt?.operationId === recent.operationId && receipt.target?.kind === 'chapter'
      && state.configuration.toolAuthority?.some(grant => grant.name === 'quality_analyze' && grant.permission !== 'deny')) {
      premiumReview = state.configuration.qualityMode === 'premium'
      reviewCandidate = receipt.target
    }
    for (let offset = 0; offset < successful.length; offset += 64) {
      const page = successful.slice(offset, offset + 64)
      const rows = await db.agentOperation.findMany({
        where: { taskRootId: run.taskRootId, id: { in: page.map(effect => effect.operationId) } },
        select: { id: true, inputSnapshot: true, effectReceipt: { select: { result: true, resultHash: true } } },
      })
      const byId = new Map(rows.map(row => [row.id, row]))
      for (const effect of page) {
        const operation = byId.get(effect.operationId)
        if (!operation?.effectReceipt || operation.effectReceipt.resultHash !== effect.resultHash)
          throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '章节操作与执行记录不一致。')
        const input = object(object(operation.inputSnapshot).input)
        observe(effect.action, object(operation.effectReceipt.result).toolResult, input.args, object(input.work).review)
      }
    }
  } else {
    const messages = await db.agentMessage.findMany({ where: { runId: { in: runIds }, role: 'assistant',
      run: { userId: subject.userId, novelId: subject.novelId } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { parts: true } })
    for (const message of messages) for (const value of Array.isArray(message.parts) ? message.parts : []) {
      const part = object(value)
      if (part.type === 'tool-call' && part.status === 'success') observe(part.toolName, part, part.args)
    }
  }
  if (!touched.size) return ''
  const chapters = await db.chapter.findMany({ where: { id: { in: [...touched] }, authorId: subject.userId, ...activeChapterScope(subject.novelId) },
    orderBy: { orderIndex: 'asc' }, select: { id: true, title: true, revision: true, content: true, orderIndex: true } })
  const facts = []
  const latestWritten = chapters.filter(chapter => written.has(chapter.id) && chapter.content.trim()).at(-1)
  const continuing = object(original.spec).intent === 'write' && !!latestWritten && written.size > 1
  let needsFocus = false
  for (const chapter of chapters) {
    const [artifact, quality] = await Promise.all([
      db.agentArtifact.findFirst({ where: { runId: { in: runIds }, artifactType: 'continuityReview',
        run: { userId: subject.userId, novelId: subject.novelId }, metadata: { path: ['continuityReport', 'chapterId'], equals: chapter.id } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], select: { metadata: true } }),
      db.chapterQualityReport.findFirst({ where: { runId: { in: runIds }, userId: subject.userId, novelId: subject.novelId, chapterId: chapter.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, chapterRevision: true, status: true, deterministicMetrics: true } }),
    ])
    const report = object(object(artifact?.metadata).continuityReport)
    // Rebuild actual ordered predecessor membership and plan dependencies, not
    // merely the old report's still-existing source IDs.
    let dependencyCurrent = false, dependencyUnavailable = false
    if (artifact && chapter.content.trim()) {
      try {
        const currentSnapshot = await (await import('./continuity-review.js')).buildContinuitySnapshot({ ...subject, chapterId: chapter.id },
          { chapterId: chapter.id, ...(typeof report.focus === 'string' ? { focus: report.focus } : {}) }, db)
        dependencyCurrent = report.contextHash === currentSnapshot.contextHash
      } catch (error) {
        // A stale plan/target is an advisory unknown, not permission to stop
        // ordinary editing. Receipt corruption and ownership errors still fail.
        if (!(error instanceof DataAccessError) || !['PLAN_CONTEXT_STALE', 'PLAN_CONTEXT_INVALID', 'COMPILATION_NOT_FOUND',
          'CHAPTER_NOT_FOUND', 'QUALITY_TARGET_AMBIGUOUS', 'QUALITY_TASK_TARGET_REQUIRED'].includes(error.code)) throw error
        dependencyUnavailable = true
      }
    }
    const continuity = !artifact ? '未调用' : dependencyUnavailable ? '依赖需重新核对，未当作通过' : report.revision !== chapter.revision || report.contentHash !== hash(chapter.content) || !dependencyCurrent ? '已过期'
      : !report.billingKnown ? '费用或结果待核' : !report.complete ? '报告未完成' : '当前版本报告已取得，意见另行判断'
    const qualityState = !quality ? '未调用' : quality.chapterRevision !== chapter.revision ? '已过期'
      : !qualityReportCheckedCurrentContent(quality, chapter.revision, chapter.content) ? '当前正文尚无完整独立报告' : '正文版本报告已取得，仍需核对上下文与意见'
    const batch = batchReviews.get(chapter.id)
    if (reviewCandidate?.id === chapter.id && (quality?.chapterRevision === chapter.revision || batch?.has('quality') || unchanged.get(chapter.id) === chapter.revision)) reviewCandidate = undefined
    const skillChecks = skillReviews.get(chapter.id)
    const read = chapterReads.get(chapter.id)
    const referenceOnly = !acted.has(chapter.id) && !batch && !artifact && !quality
    const revisedAfterCheck = changedAfterReview.get(chapter.id) === chapter.revision
    const edits = corrections.get(chapter.id)
    if (continuing && edits?.has(chapter.revision) &&
      (edits.size > 1 || chapter.orderIndex < latestWritten.orderIndex)) needsFocus = true
    facts.push({ chapterId: chapter.id, orderIndex: chapter.orderIndex, title: chapter.title, revision: chapter.revision,
      body: chapter.content.trim() ? '当前已有保存正文' : '空章，正文未写入',
      ...(written.has(chapter.id) ? { writtenInTask: true } : {}),
      ...(compact && (latestWritten?.id === chapter.id || !latestWritten && !chapter.content && facts.length === 0) ? manuscriptLength(original.prompt ?? '', chapter.content,
        changes.get(chapter.id)?.revision === chapter.revision ? changes.get(chapter.id)?.before : undefined) : {}),
      ...(unchanged.get(chapter.id) === chapter.revision ? {
        unchanged: '这版正文与传入内容相同。不要再整章重发。只查看需要核实的位置，按原目标继续。',
      } : {}),
      ...(compact && referenceOnly ? { referenceOnly: true } : {
        ...(artifact || !batch?.has('continuity') ? { continuity } : {}),
        ...(quality || !batch?.has('quality') ? { humanity: qualityState } : {}),
      }),
      ...(revisedAfterCheck ? { afterReview: read?.revision === chapter.revision
        ? '改后已有回读，按已读范围判断，能推进就续写' : '改后用 chapter_read 查看改动处，勿例行再调复查' } : {}),
      ...(batch ? { batchReviewReceipts: Object.fromEntries(batch) } : {}),
      ...(skillChecks ? { skillReviewReceipts: [...skillChecks.values()].map(check =>
        check.revision === chapter.revision ? check : { ...check, status: 'stale' }) } : {}),
      ...(reviewWorkflow && read ? { lastRead: read } : {}),
      ...(reviewWorkflow && revised.get(chapter.id) === chapter.revision && read?.revision !== chapter.revision
        ? { readback: '本次修改已保存，尚未回读这个版本的改动处' } : {}) })
  }
  // Reuse the local part of the humanity check at the save boundary. It
  // cannot certify a review or spend credits. Keep only one located signal.
  let qualityCue = ''
  if (compact && written.size === 1 && latestWritten && reviewCandidate?.id === latestWritten.id
    && reviewCandidate.revision === latestWritten.revision && unreviewedDrafts.get(latestWritten.id) === latestWritten.revision) {
    const { analyzeDeterministicQuality, repeatedNarrativeEnding } = await import('./quality-signals.js')
    const { findings } = analyzeDeterministicQuality(latestWritten.content)
    const warning = findings.find(item => item.severity !== 'advisory')
    const focus = warning ?? repeatedNarrativeEnding(latestWritten.content) ?? findings[0]
    const review = premiumReview ? '严谨创作的完整新章写完后，先用 quality_analyze（readOnly=true）检查当前保存版，再补记。压缩字数、自读和技能提示都不能代替首检。核对各人声口、连续插语和关键推断是否有原文依据。工具不可用时如实说明缺项' : '可用 quality_analyze（readOnly=true）核实这处问题'
    if (premiumReview || warning) qualityCue = (focus ? `本地句式提示（非独立审查）[${focus.start},${focus.end})：${focus.explanation}` : '')
      + `当前稿尚无人类感首检报告。${review}，作者要求跳过时遵从。`
  }
  if (compact) return [COLLABORATION_MARKER, '原目标：' + original.prompt, '当前章节：' + JSON.stringify(facts),
    'referenceOnly 仅为回读记录。以上均非新增待办。',
    ...(lastBatch.size ? ['本组已返回：' + [...lastBatch].join('、')] : []),
    ...(qualityCue ? [qualityCue] : []),
    ...(reviewWorkflow && written.size >= 2 ? ['多章所需的首次复查用 chapter_review_batch 合并同类项。仅补缺项。改后用 chapter_read 回读，勿重跑复查。作者指定独立终检或正式提交条件除外。'] : []),
    ...(needsFocus ? ['前文已有修订。继续原目标中尚未写完的章节。只有作者指定回改，或原文证实有无法向前化解的严重矛盾时，才在授权内最小修正旧章。'] : [])].join('\n')
  return reviewWorkflow ? `${COLLABORATION_MARKER}\n原目标：${original.prompt}\n${guidance}\n当前任务真实章节：${JSON.stringify(facts)}\n继续原请求中的未完成事项，或处理有原文证据且影响交付的问题。未调用、未完成和过期是检查状态，不自动形成待办。本章推进了剧情时，先按当前补记规则处理相关档案，再按实际保存结果交付。结尾交代已保存成果与关键改动，像跟作者聊这章一样，用人物的选择和后果讲清故事往前走了哪一步。除非作者要看检查细节，省去检查流程、通过状态和未采纳的建议。只补充作者要求但未完成的具体检查，或确实影响交付、需要作者判断的问题。可选检查和旧版报告状态留在工具详情。`
    : `${COLLABORATION_MARKER}\n原目标：${original.prompt}\n${guidance}\n当前任务真实章节：${JSON.stringify(facts)}\n继续原请求中的未完成事项，或处理有原文证据且影响交付的问题。未调用、未完成和过期是检查状态，不自动形成待办。本章推进了剧情时，先按当前补记规则处理相关档案，再按实际保存结果交付。说明作者要求但尚未完成的检查。`
}
