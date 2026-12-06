import type { Prisma } from '@prisma/client'
import { originalPrompt, readOriginalTaskRequest } from './original-request.js'
import type { ToolContext } from './tools/types.js'

export type CoverGenerationAuthority =
  | { kind: 'denied' | 'unchanged' }
  | { kind: 'one'; sourceMessageId: string; offer?: string }

const affirmative = /^(?:好(?:的|呀|啊|吧)?|行(?:的)?|可以(?:的)?|同意|嗯嗯?|ok(?:ay)?|yes)[。！!.\s]*$/iu
const coverSubject = /(?:封面|书封|book cover)/iu
const action = '(?:生成|制作|设计|做|画|绘制|出|创作|配|弄|整|试做|落成|generate|make|create|design)'
const noGeneration = /^(?:(?:请|这次|现在|目前|先)\s*)*(?:暂时不要|暂时不|不需要|不要|不必|不用|无需|暂不|先别|先不|不|别|禁止|停止)\s*(?:(?:再|帮我|给我|为我|直接)\s*)*(?:生成|制作|设计|做|画|绘制|出图|生图)(?:\s*(?:任何|新(?:的)?|一张|两张|作品|小说|这个|该)?\s*(?:封面|书封)(?:候选(?:图)?|图)?)?(?:\s*(?:了|就好|即可|先))?\s*$/u
const coverFirstRefusal = /^(?:作品)?(?:封面|书封)(?:先|暂时)?(?:不要|别|不用|不必|不)(?:再)?(?:生成|制作|设计|做|画)(?:了)?$/u
const proposalObject = /(?:封面|书封)(?:(?:候选|设计|生成|专用|参考)?(?:的|用的)?)(?:方案|建议|提示词|文案|构图|思路|灵感|说明|示例|教程)|(?:多少钱|价格|收费|费用|查价|询价|报价|好贵|太贵|很贵|失败了|怎么|如何|要不要|是否|问我)/iu
const onlyOtherAction = /^(?:(?:请|先|只|仅|先只|先给我|请帮我|帮我|给我)\s*)*(?:讨论|聊聊|讲(?:讲|解)?|推荐|介绍|描述|说明|构思|规划|想想|拟(?:定|个)|列(?:出|个)|应用|选择|选用|选|查看|看|检查|评价|查询|查查?|问|了解|报价|确认(?:价格))/u
const directAction = new RegExp('^(?:(?:请(?:你)?|麻烦(?:你)?|能(?:否|不能)|可以|请帮我|帮我|给我|为我|我想(?:请你|让你)?|我(?:已经)?(?:明确)?(?:同意|确认|授权)|能帮我|然后|并且?|再|先|只|直接|现在|开始|马上|立刻)\\s*){0,6}(?:(?:按照|按|用|根据|参考|给|为|替|替我|帮|把|将|给这本|给小说)\\s*[^。！？，、，；;]{0,44}?)?(' + action + '[^。！？，、，；;]{0,90})', 'iu')
const contextualAction = new RegExp('^' + action + '(?:吧|一下|一张|一个|一版|两张|候选(?:图)?|图片|一下吧)?\\s*$', 'iu')
const delegated = /(?:封面|书封).{0,18}(?:交给你(?:来做|负责|处理)?|你来(?:做|画|生成|制作|负责|处理)|你全权负责|由你全权决定|你来定(?:风格|画面)?并做)/u
const coverFirstAction = new RegExp('^(?:封面|书封)\\s*(?:(?:则|就|也|请|帮我|由你|直接|先|只|仅|最多|按.{1,40}|用.{1,40})\\s*)*' + action, 'iu')
const offerAction = new RegExp(action + '[^。！？!?；;，,\\n]{0,55}(?:封面|书封|book cover)', 'iu')
const offerCue = /^(?:(?:你)?(?:要不要|要|需要|是否(?:需要|要)?|愿意让我|想让我|希望)(?:我|让我)?|我(?:可以|来)|(?:下一步)?建议|shall i|would you like me to)\s*(?:[，,：:]\s*)?/iu
const awaitsConfirmation = /(?:先|之前|前)(?:再)?(?:让|请|等|由)(?:我|你|作者)(?:先|再)?(?:确认|批准|同意|决定|点头|审核)|(?:等(?:待)?|待|征得|经过|经)(?:我|你|作者)(?:的)?(?:确认|批准|同意|决定|点头|审核)|(?:我|你|作者)(?:先|再)?(?:确认|批准|同意|决定|点头|审核)(?:之后|以后|后|才|再)|(?:确认|同意|点头)(?:之后|以后|后)再(?:生成|制作|设计|做|画)|(?:先|提前)(?:问我|征求(?:我|你的)意见)|(?:(?:需要|请)(?:我|你|作者)(?:先|再)|(?:我|你|作者)先)(?:确认|批准|同意|点头|审核)|confirm(?:ation)?[^。！？!?]{0,28}before|until (?:i|you) (?:confirm|approve)/iu
const conditionalOffer = /(?:如果|若是|若要|只要|只有|除非|前提(?:是)?|以.+为条件|视.+而定|unless|provided that|only if)/iu
const oneOnlyCover = /(?:只(?:要|需|生成|制作|画|做|出)?|仅(?:需|限|生成|制作|画|做|出)?|最多|总共|先只)[^。！？!?；;\n]{0,14}(?:一|1)\s*张|(?:一|1)\s*张(?:[^。！？!?；;\n]{0,12})?(?:就够|即可|就好|为限|不要多|不能多)|(?:不要|不得|不能)超过(?:一|1)\s*张/iu
const alternatives = /(?:还是|或者|或是|要么|二选一|也可以|也可|另一个|以及|同时|并且|然后|再(?:写|整理|生成|创作|设计)|(?:和|与|或|并)(?:写|生成|制作|设计|规划|准备|整理|创建|列)|(?:^|\n)\s*(?:[-*]|\d+[.、])\s)/u
const priceCondition = /(?:先查(?:询)?价|先问价|(?:如果|若|只要|只有|必须|前提).{0,28}(?:免费|不收费|不扣费|额度|价格|费用|元))/iu

function outsideQuotes(value: string) {
  return value.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|「[^」]*」|『[^』]*』|“[^”]*”|^>\s.*$/gmu, '')
}

function clausesOf(text: string) {
  return text.split(/[。！？!?；;，,\n]+/u).map(clause => clause.trim()).filter(Boolean)
}

function explicitRefusal(clauses: string[]) {
  return clauses.some(clause => {
    const command = clause.replace(/^(?:是否|要不要|我的(?:要求|意思)是|我(?:还是|现在|目前|暂时|这次)(?:想)?)\s*/u, '')
    return coverFirstRefusal.test(command) || noGeneration.test(command.replace(/(?:任何|全新|新的)(?=(?:新)?(?:封面|书封))/gu, ''))
  })
}

export function precedingCoverOffer(assistantText = ''): string | undefined {
  const offer = outsideQuotes(assistantText).trim().split(/\n\s*\n/u).at(-1)?.trim() ?? ''
  if (!offer || alternatives.test(offer) || conditionalOffer.test(offer) || awaitsConfirmation.test(offer)
    || /(?:多少钱|价格|费用|收费|查价|报价|cost|price)/iu.test(offer)) return undefined
  const sentences = offer.split(/[。！？!?；;\n]+/u).map(text => text.trim()).filter(Boolean)
  const proposals = sentences.filter(sentence => offerCue.test(sentence))
  if (proposals.length !== 1 || proposals[0] !== sentences.at(-1)) return undefined
  const requested = proposals[0].replace(offerCue, '').replace(/(?:吗|么|好吗|可以吗)\s*$/u, '').trim()
  return offerAction.test(requested) && directCoverGeneration(requested) ? offer : undefined
}

function conditionsPending(author: string): boolean {
  return priceCondition.test(author) || awaitsConfirmation.test(author)
    || clausesOf(author).some(clause => /^(?:如果|若(?:是|要|有|无|没)|只要|只有|除非|前提|等到|待到|until|only if|unless|provided that)/iu.test(clause))
}

function directCoverGeneration(author: string): boolean {
  const clauses = clausesOf(author)
  if (explicitRefusal(clauses) || conditionsPending(author)) return false
  const hasCoverContext = coverSubject.test(author)
  return clauses.some(clause => {
    if (onlyOtherAction.test(clause)) return false
    if (coverSubject.test(clause)) {
      const effect = directAction.exec(clause)?.[1]
      if (effect && !proposalObject.test(effect)
        || !proposalObject.test(clause) && (coverFirstAction.test(clause) || delegated.test(clause))) return true
    }
    return hasCoverContext && contextualAction.test(clause.replace(/^(?:直接|先|只|再|就|请)\s*/u, ''))
  })
}

export function coverGenerationDecision(authorText: string, precedingAssistantText?: string): 'denied' | 'one' | 'unchanged' {
  const author = outsideQuotes(authorText).trim()
  if (affirmative.test(author)) return precedingCoverOffer(precedingAssistantText) ? 'one' : 'denied'
  if (!directCoverGeneration(author)) return 'denied'
  return oneOnlyCover.test(author) ? 'one' : 'unchanged'
}

function questionGrant(question: string, answer: string, sourceMessageId: string): CoverGenerationAuthority | undefined {
  const prompt = question.split('\n')[0]
  if (!coverSubject.test(prompt) || !offerAction.test(prompt)) return undefined
  const implied = coverGenerationDecision(answer, prompt)
  if (implied !== 'denied'
    || precedingCoverOffer(prompt) && contextualAction.test(answer.trim().replace(/[。！!]+$/u, ''))) {
    return { kind: 'one', sourceMessageId, offer: prompt }
  }
  return { kind: 'denied' }
}

export function coverQuestionGrant(ctx: Pick<ToolContext, 'userId' | 'novelId' | 'runId' | 'authorQuestionAnswers'>, newerThan?: Date): CoverGenerationAuthority | undefined {
  const latest = ctx.authorQuestionAnswers && [...ctx.authorQuestionAnswers].at(-1)
  if (!latest) return undefined
  const [callId, answer] = latest
  if (answer.userId !== ctx.userId || answer.novelId !== ctx.novelId || answer.runId !== ctx.runId
    || newerThan && (!answer.answeredAt || answer.answeredAt <= newerThan)) return undefined
  return questionGrant(answer.question, answer.answer, 'ask:' + ctx.runId + ':' + callId)
}

/** Uses authenticated source rows and the immediately preceding conversational
 * message. Model-only summaries, quoted examples and child briefs are not offers. */
export async function readCoverGenerationAuthority(tx: Prisma.TransactionClient, subject: { userId: string; novelId: string; runId: string;
  authorQuestionAnswers?: ToolContext['authorQuestionAnswers']; durableCover?: ToolContext['durableCover'] }): Promise<CoverGenerationAuthority> {
  const original = await readOriginalTaskRequest(tx, subject)
  const runIds = original.parentRunId ? [original.sourceRunId] : [original.sourceRunId, subject.runId]
  const source = await tx.agentMessage.findFirst({
    where: { role: 'user', ...(subject.durableCover
      ? { run: { taskRootId: original.taskId, userId: subject.userId, novelId: subject.novelId } }
      : { runId: { in: [...new Set(runIds)] } }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, sessionId: true, createdAt: true, parts: true },
  })
  if (!original.parentRunId) {
    const liveGrant = coverQuestionGrant(subject, source?.createdAt)
    if (liveGrant) return liveGrant
    if (subject.durableCover) {
      const answer = await (await import('./runtime-question.js')).readLatestOwnedQuestionAnswer(tx, subject.durableCover.lease, source?.createdAt)
      if (answer) {
        const grant = questionGrant(answer.question, answer.answer, answer.id)
        if (grant) return grant
      }
    }
  }
  const originalText = original.prompt ?? ''
  const sourceText = originalPrompt(source?.parts) ?? originalText
  const sourceDecision = coverGenerationDecision(sourceText)
  const originalDecision = coverGenerationDecision(originalText)
  if (sourceDecision === 'one') return source ? { kind: 'one', sourceMessageId: source.id } : { kind: 'denied' }
  if (sourceDecision === 'unchanged' && originalDecision !== 'one') return { kind: 'unchanged' }
  if (!affirmative.test(outsideQuotes(sourceText).trim())) {
    const currentClauses = clausesOf(outsideQuotes(sourceText))
    if (explicitRefusal(currentClauses) || conditionsPending(sourceText)
      || currentClauses.some(clause => {
        if (!coverSubject.test(clause)) return false
        const effect = directAction.exec(clause)?.[1]
        return onlyOtherAction.test(clause) || !!effect && proposalObject.test(effect)
      })) return { kind: 'denied' }
    if (originalDecision !== 'one') return { kind: originalDecision }
    const admitted = await tx.agentMessage.findFirst({ where: { runId: original.sourceRunId, role: 'user',
      NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } })
    return admitted ? { kind: 'one', sourceMessageId: admitted.id } : { kind: 'denied' }
  }
  if (!source || original.parentRunId) return { kind: 'denied' }
  const preceding = await tx.agentMessage.findFirst({
    where: { sessionId: source.sessionId, role: { in: ['user', 'assistant'] }, run: { userId: subject.userId, novelId: subject.novelId, incomingChildGrant: null },
      OR: [{ createdAt: { lt: source.createdAt } }, { createdAt: source.createdAt, id: { lt: source.id } }] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { role: true, parts: true },
  })
  const offer = preceding?.role === 'assistant' ? precedingCoverOffer(originalPrompt(preceding.parts) ?? undefined) : undefined
  return offer ? { kind: 'one', sourceMessageId: source.id, offer } : { kind: 'denied' }
}

export const coverGenerationDeniedMessage = '作者没有授权这次生成新封面。保留现有封面与候选，按作者原要求继续。'
