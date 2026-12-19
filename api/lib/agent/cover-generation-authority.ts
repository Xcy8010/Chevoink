import { hasCoverScene } from '../../../shared/cover-scene.js'
import type { Prisma } from '@prisma/client'
import { originalPrompt, readOriginalTaskRequest } from './original-request.js'
import type { ToolContext } from './tools/types.js'

export type CoverGenerationAuthority =
  | { kind: 'denied' | 'unchanged' }
  | { kind: 'one'; sourceMessageId: string; candidateCount?: 2; offer?: string; authorBrief?: string }

const affirmative = /^(?:好(?:的|呀|啊|吧)?|行(?:的)?|可以(?:的)?|同意|嗯嗯?|ok(?:ay)?|yes)[。！!.\s]*$/iu
const coverSubject = /(?:封面|书封|book cover)/iu
const action = '(?:生成|制作|设计|做|画(?!面|风|质)|绘制|出(?!版)|创作|配(?!合|色)|弄|整(?!理)|试做|落成|generate|make|create|design)'
const noGeneration = /^(?:(?:请|这次|现在|目前|先)\s*)*(?:暂时不要|暂时不|不需要|不要|不必|不用|无需|暂不|先别|先不|不|别|禁止|停止)\s*(?:(?:再|帮我|给我|为我|直接)\s*)*(?:生成|制作|设计|做|画|绘制|出图|生图)(?:\s*(?:任何|新(?:的)?|一张|两张|作品|小说|这个|该)?\s*(?:封面|书封)(?:候选(?:图)?|图)?)?(?:\s*(?:了|就好|即可|先))?\s*$/u
const coverFirstRefusal = /^(?:作品)?(?:封面|书封)(?:先|暂时)?(?:不要|别|不用|不必|不)(?:再)?(?:生成|制作|设计|做|画)(?:了)?$/u
const proposalObject = /(?:封面|书封)(?:(?:候选|设计|生成|专用|参考)?(?:的|用的)?)(?:方案|建议|提示词|文案|构图|思路|灵感|说明|示例|教程)|(?:多少钱|价格|收费|费用|查价|询价|报价|好贵|太贵|很贵|失败了|怎么|如何|要不要|是否|问我)/iu
const onlyOtherAction = /^(?:(?:请|先|只|仅|先只|先给我|请帮我|帮我|给我)\s*)*(?:讨论|聊聊|讲(?:讲|解)?|推荐|介绍|描述|说明|构思|规划|想想|拟(?:定|个)|列(?:出|个)|应用|选择|选用|选|查看|看|检查|评价|查询|查查?|问|了解|报价|确认(?:价格))/u
const contextualAction = new RegExp('^' + action + '(?:吧|一下|一张|一个|一版|两张|候选(?:图)?|图片|一下吧)?\\s*$', 'iu')
const delegated = /(?:封面|书封).{0,18}(?:交给你(?:来做|负责|处理)?|你来(?:做|画|生成|制作|负责|处理)|你全权负责|由你全权决定|你来定(?:风格|画面)?并做)/u
const offerAction = new RegExp(action + '[^。！？!?；;，,\\n]{0,55}(?:封面|书封|book cover)', 'iu')
const offerCue = /^(?:(?:你)?(?:要不要|要|需要|是否(?:需要|要)?|愿意让我|想让我|希望)(?:我|让我)?|我(?:可以|来)|(?:下一步)?建议|shall i|would you like me to)\s*(?:[，,：:]\s*)?/iu
const awaitsConfirmation = /(?:先|之前|前)(?:再)?(?:让|请|等|由)(?:我|你|作者)(?:先|再)?(?:确认|批准|同意|决定|点头|审核)|(?:等(?:待)?|待|征得|经过|经)(?:我|你|作者)(?:的)?(?:确认|批准|同意|决定|点头|审核)|(?:我|你|作者)(?:先|再)?(?:确认|批准|同意|决定|点头|审核)(?:之后|以后|后|才|再)|(?:确认|同意|点头)(?:之后|以后|后)再(?:生成|制作|设计|做|画)|(?:先|提前)(?:问我|征求(?:我|你的)意见)|(?:(?:需要|请)(?:我|你|作者)(?:先|再)|(?:我|你|作者)先)(?:确认|批准|同意|点头|审核)|confirm(?:ation)?[^。！？!?]{0,28}before|until (?:i|you) (?:confirm|approve)/iu
const conditionalOffer = /(?:如果|若是|若要|只要|只有|除非|前提(?:是)?|以.+为条件|视.+而定|unless|provided that|only if)/iu
const oneOnlyCover = /(?:只(?:要|需|生成|制作|画|做|出)?|仅(?:需|限|生成|制作|画|做|出)?|最多|总共|先只)[^。！？!?；;\n]{0,14}(?:一|1)\s*张|(?:一|1)\s*张(?:[^。！？!?；;\n]{0,12})?(?:就够|即可|就好|为限|不要多|不能多)|(?:不要|不得|不能)超过(?:一|1)\s*张/iu
const alternatives = /(?:还是|或者|或是|要么|二选一|也可以|也可|另一个|以及|同时|并且|然后|再(?:写|整理|生成|创作|设计)|(?:和|与|或|并)(?:写|生成|制作|设计|规划|准备|整理|创建|列)|(?:^|\n)\s*(?:[-*]|\d+[.、])\s)/u
const priceCondition = /(?:先查(?:询)?价|先问价|(?:如果|若|只要|只有|必须|前提).{0,28}(?:免费|不收费|不扣费|额度|价格|费用|元))/iu

function outsideQuotes(value: string) {
  return value.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|《[^》]*》|「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"|'[^'\n]*'|^[ \t]*>.*$/gmu, '')
}

function authorRequest(text: string) {
  const request = outsideQuotes(text).trim()
  // A polite imperative and an instruction to edit then render still have a generation verb.
  return request.replace(/^(?:可以|能不能|能否)(帮我|给我|为我)([^？?。]+)吗[?？]?$/u, '$1$2')
    .replace(/^(?:请|帮我|请帮我)?(?:修改|优化|润色|调整)提示词(?:之)?后[，,]?\s*(?=(?:直接|再)?(?:生成|画|制作))/u, '')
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

// Check the requested deliverable, not just a verb and a nearby mention of a cover.
const textTask = /(?:续写|撰写|写作|写(?:一|个|场景|诗|首|第)|取名|起名|命名|书名推荐|取.{0,4}书名|简介|小传|分镜|描写如下|档案|译成|英文版|改成英文|关键词|转成|存档|素材|小说内容|只做|只想|建议|打分|评分|几分|分数|校对|查错|提示语)/u
const deferred = /(?:等我|先确认|先核对价格|先查价|先报(?:个)?价|暂缓|先别动|下一步再做|仅供参考|仅作参考|只作参考|(?:先别|不要|不用|别|禁止|暂不|请勿)(?:直接|真的|实际)?(?:生图|出图|做图|生成(?:图片)?(?:$|[。！？!?；;，,\s])))/iu
const inquiry = /价格|查价|询价|费用|额度|扣费|成本|预算|免费|积分|多少钱|多钱|价钱|收费|报价|credits?|行吗|可以吗|能否|请问|多贵|几块钱|多久|多少|几分钟|吗(?:[。！\s]|$)/iu

function coverDiscussionOnly(author: string) {
  // An unrelated question in a writing brief is not a question about buying an image.
  const request = author.replace(/[^。！？!?；;\n]+[?？]/gu, question =>
    coverSubject.test(question) || /费用|价格|多少钱|收费|付费|额度|扣费|积分|报价|credits?|生图|出图|生成|确认/iu.test(question) ? question : '。')
    .replace(/(?:不要|不用|无需)(?:主动)?(?:报价|询价|查价)/gu, '')
  return deferred.test(request) || clausesOf(request).some(clause => inquiry.test(clause)
    && !/^(?:画面|背景|标题|书名|不要写)/u.test(clause)) || /(?:封面|书封|book cover)[^。！？!?；;\n]*[?？]/iu.test(request)
    || /(?:只|仅)(?:需|要|用|帮我)?(?:看|写|翻译|润色|改写|优化|讨论|分析|评价|点评)|(?:改|写|优化|调整|润色|编辑|完善|整理|修改)(?:一下|下|这个|这段|封面|生图|图片|的)*提示词|举例|例子|示例|引用|转述|(?:说|写道|表示|原话|提到)[：:]|讨论封面|封面是什么/iu.test(request)
}

function standaloneCoverBrief(author: string) {
  const clauses = clausesOf(author)
  if (!hasCoverScene(author) || conditionsPending(author) || explicitRefusal(clauses)) return false
  if (clauses.some(clause => onlyOtherAction.test(clause) || proposalObject.test(clause.replace(/(?:书封|封面)构图/gu, '构图')))) return false
  const reference = /提示词|prompt|引用|摘自|范文|例如|示例|样例|范例|原文|摘录|参考资料|仅供|仅作|只作|只供|别人|这段|举例|案例|摘录自|转发|样本|借鉴|仅参考/iu
  const otherTask = /讨论|看看|评价|分析|解释|检查|翻译|润色|优化|改写|修改|扩写|缩写|正文|大纲|细纲|文案|保存|收藏|记住|记录|暂存|应用|对比|点评|复述|总结|提取/u
  const withheld = /请勿|先等|确认|暂缓|稍后|暂时不|先不|暂不|不要|不用|不必|不许|无需|禁止|别(?:再|画|做|出|生成|生图|制作)|不(?:出图|生图|生成|需要|想|可|做|画|制作)|未授权|等我|先问|再说|拒绝|取消|暂停|停止/u
  // A caption or a pasted passage attached to a writing request is not a standalone brief.
  const heading = /^[\p{Script=Han}A-Za-z0-9 ]{0,12}(?:封面|书封|book cover)(?:设计|构图|画面|插画|图)?(?:[：:]|$)/iu
  const [first, second] = clauses
  if (!first) return false
  // Allow a short genre label before the cover heading. Prose introducing a pasted brief is not a label.
  const genre = /^[\p{Script=Han}A-Za-z0-9 ]{1,12}$/u
  const directive = /^(?:请|把|将|帮|给|按|告诉|先|只|仅|这是|以下|下面|已有|原来|写|接着|换|下一步)|资料|内容|要求|任务|描述如下|例子/u
  if (!directCoverGeneration(first) && (directive.test(first)
    || !(heading.test(first) || genre.test(first) && second && heading.test(second)))) return false
  // An instruction following the artwork can make the artwork input to another job.
  // Explicit rendering requests are still handled separately by directCoverGeneration.
  if (clauses.slice(1).some(clause => /^(?:请|麻烦|帮我|给我|替我|为我|能不能|可否|根据|按照|用这|写|编写|配一段)/u.test(clause))) return false
  if (textTask.test(author)) return false
  return !reference.test(author) && !otherTask.test(author) && !withheld.test(author)
}

// The tool call supplies the action. At the paid boundary check its object
// and the author's constraints, not a grammar for the entire instruction.
const renderAction = /(?:生成|设计|制作|绘制|做|画(?!面|风|质)|出图|生图|配(?=一[张版幅])|创作|落成|generate|make|create|design)(?!师|(?:过|好|出来|完成|完)?的|过了|好了)/iu
const existingImage = /(?:生成|制作|设计|做|绘制|画)(?:好|过|出来|完成|完)?的[^，。；]*?(?:封面|书封)|(?:已有|现有|之前的|上传的|现成的)(?:作品)?(?:封面|书封)/u
const withheldImage = /(?:不要|不许|不想|不必|不用|无需|禁止|请勿|别|暂不|不需要)(?:再|先|直接|帮我|给我|为我|替我|立即|去|自动)*(?:生成|制作|设计|做|画|绘制|出图|生图)|(?:封面|书封)(?:先|暂时)?(?:不要|别|不用|不必|不|暂缓|以后再)/u
const textDeliverable = /(?:宣传语|标语|广告词|文案|介绍|说明|教程|分析|点评|方案|提示词|建议|制作方法|故事|场景|情节|剧情|为线索|为主题|为背景)/u
const commentary = /(?:问|讨论|解释|介绍|翻译|引用|示例|举例|分析|点评|评价|描述|讲讲|看看|谈谈|提到|(?<!现)在)(?:如何|怎么)?(?:制作|生成|设计|画|做)(?:一张)?(?:作品)?(?:封面|书封)|(?:封面|书封)(?:做点评|做分析|设计师|生成记录|资料|分析报告|排版指南|的剧情|的故事|的场景|的例子|的提示词)/u

function directCoverGeneration(author: string): boolean {
  if (!coverSubject.test(author) || conditionsPending(author) || coverDiscussionOnly(author)) return false
  const clauses = clausesOf(author)
  if (explicitRefusal(clauses) || clauses.some(clause => withheldImage.test(clause) && !/(?:不要|别)(?:生成|画|做)[^，。]+的(?:封面|书封)/u.test(clause))) return false
  return clauses.some(clause => {
    if (withheldImage.test(clause)) return false
    if (!coverSubject.test(clause)) return contextualAction.test(clause.replace(/^(?:直接|先|只|再|就|请)\s*/u, ''))
    const [command] = clause.split(/[：:]/u, 1)
    if (!coverSubject.test(command) || proposalObject.test(command) || onlyOtherAction.test(command)
      || existingImage.test(command) || commentary.test(command)) return false
    if (delegated.test(command)) return true
    // A bare label such as “封面设计” can head a pasted reference.
    if (/^(?:作品)?(?:封面|书封)(?:设计|生成|制作)$/u.test(command)) return false
    // Attribute each action to its own object. Generating a synopsis then
    // applying an upload must not authorize buying a second image.
    return command.split(/(?:并(?!且?应用)且?|然后|接着|同时|顺便|最后|之后|以及)/u).some(part => {
      const target = coverSubject.exec(part)
      if (!target) return false
      const before = part.slice(0, target.index)
      const after = part.slice(target.index + target[0].length)
      if (textDeliverable.test(after) || /(?:上传|设为|作为|用作)$/u.test(before)) return false
      const verb = [...before.matchAll(new RegExp(renderAction, 'giu'))].at(-1)
      if (verb) {
        const object = before.slice(verb.index + verb[0].length).replace(/(?:带有?|含有?|印有)书名的?/gu, '')
        return !/(?:关于|一段|一篇|一份|提示词|书名|简介|标签|资料|一[个篇]以|教程|上传|设为|作为|用作)/u.test(object)
      }
      return renderAction.test(after) && !/(?:引用|参考|根据|分析|评价|检查|翻译|整理|使用|上传|已有|之前|现成)/u.test(before)
    })
  })
}

/** A compound task must not end at the metadata receipt. This never authorizes a purchase. */
export function requestsCoverWork(prompt: string) {
  const text = authorRequest(prompt)
  return coverSubject.test(text) && (mayOfferCoverGeneration(prompt) || /应用|设为|选用/u.test(text))
}

/** Tool presentation only. Authoritative checks still run against the owned message before dispatch. */
export function mayOfferCoverGeneration(prompt: string) {
  const author = authorRequest(prompt)
  // Short replies require the preceding authenticated turn to decide.
  return affirmative.test(author) || directCoverGeneration(author)
    || !coverDiscussionOnly(author) && standaloneCoverBrief(author)
}

// A text job may include cover artwork as source material. Keep prompt editing available
// when requested without treating that edit as permission to buy an image.
export function offerCoverTool(name: string, generate: boolean, prompt: string) {
  if (generate) return true
  if (name === 'cover_generate') return false
  return name !== 'cover_prompt_set' || /提示词|提示语|prompt/iu.test(prompt)
}

export function coverGenerationDecision(authorText: string, precedingAssistantText?: string): 'denied' | 'one' | 'unchanged' {
  const author = authorRequest(authorText)
  if (affirmative.test(author)) return precedingCoverOffer(precedingAssistantText) ? 'one' : 'denied'
  if (!directCoverGeneration(author)) return 'denied'
  return oneOnlyCover.test(author) ? 'one' : 'unchanged'
}

// A continuation reuses the admitted author message, even when its text is just “继续”.
function multipleCovers(author: string) {
  return /(?:两|二|[2-9]|多|几)\s*(?:张|款|版|种|幅|个候选)(?:不同的?|作品|小说|候选|的)*(?:封面|书封)|(?:封面|书封)[^。！？；\n]*(?:生成|制作|画|做|出)(?:两|二|[2-9]|多|几)\s*(?:张|款|版|种|幅)/u.test(author)
}

// The source authorizes one generation request. A direct request normally
// produces two options. A short confirmation keeps its original single grant.
function sourceGrant(sourceMessageId: string, text: string): Extract<CoverGenerationAuthority, { kind: 'one' }> {
  const author = authorRequest(text)
  const single = oneOnlyCover.test(author) || !multipleCovers(author) && clausesOf(author).some(clause =>
    /(?:生成|制作|设计|画|绘制|来|做|出|要|给我)\s*(?:一|1)\s*(?:张|版|款|幅)[^，。！？\n]{0,24}(?:封面|书封|候选图)|(?:封面|书封)[^，。！？\n]{0,10}(?:一|1)\s*(?:张|版|款|幅)|(?:^|请|只)(?:一|1)\s*(?:张|版|款|幅)(?:封面|书封)/u.test(clause))
  return { kind: 'one', sourceMessageId, ...(!single && { candidateCount: 2 as const }) }
}

export function coverCandidateCount(authority: CoverGenerationAuthority | undefined, requested?: number) {
  if (!authority) return requested ?? 1 // Historical tasks have no Studio selection protocol.
  return authority.kind === 'one' ? authority.candidateCount ?? 1 : requested ?? 2
}

function questionGrant(question: string, answer: string, sourceMessageId: string): CoverGenerationAuthority | undefined {
  const prompt = question.split('\n')[0]
  const reply = authorRequest(answer)
  if (withheldImage.test(reply) || /(?:取消|暂停|放弃|停止)(?:生成|制作|生图|出图|封面)/u.test(reply)) return { kind: 'denied' }
  if (!coverSubject.test(prompt)) return undefined
  if (/^(?:算了|暂不|不用了?|先不|不要|取消|不需要|否|不)[。！!，,\s]*$/u.test(reply)) return { kind: 'denied' }
  if (directCoverGeneration(reply)) return { ...sourceGrant(sourceMessageId, reply), offer: prompt }
  if (!offerAction.test(prompt)) return undefined
  const implied = coverGenerationDecision(answer, prompt)
  if (implied !== 'denied'
    || precedingCoverOffer(prompt) && contextualAction.test(answer.trim().replace(/[。！!]+$/u, ''))) {
    return { kind: 'one', sourceMessageId, offer: prompt }
  }
  // A style or direction choice does not revoke the original request.
  return affirmative.test(reply) || /拒绝|暂不|不用|先不|不要|取消|不生成|不需要|先别|再说|以后再/u.test(reply)
    ? { kind: 'denied' } : undefined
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
  let confirmation: CoverGenerationAuthority | undefined
  if (!original.parentRunId) {
    confirmation = coverQuestionGrant(subject, source?.createdAt)
    if (!confirmation && subject.durableCover) {
      const answer = await (await import('./runtime-question.js')).readLatestOwnedQuestionAnswer(tx, subject.durableCover.lease, source?.createdAt)
      if (answer) confirmation = questionGrant(answer.question, answer.answer, answer.id)
    }
    if (confirmation?.kind === 'denied') return confirmation
  }
  const originalText = original.prompt ?? ''
  const currentText = originalPrompt(source?.parts)
  const sourceText = currentText ?? originalText
  // Never infer consent from a child brief, an old request, or an assistant offer.
  const author = authorRequest(sourceText)
  // A confirmation of an existing generation request spends that request's
  // one key. A later selection must not make the original key available again.
  const grant = (id: string, text: string) => {
    const direct = sourceGrant(id, text)
    return confirmation?.kind === 'one' && confirmation.offer && !sourceGrant(id, confirmation.offer).candidateCount
      ? { kind: 'one' as const, sourceMessageId: id, offer: confirmation.offer } : direct
  }
  if (coverDiscussionOnly(author)) return confirmation ?? { kind: 'denied' }
  if (!original.parentRunId && source && currentText && standaloneCoverBrief(author)
    && !(multipleCovers(author) && directCoverGeneration(author))) {
    return { ...grant(source.id, sourceText), authorBrief: sourceText.trim() }
  }
  const sourceDecision = coverGenerationDecision(sourceText)
  const originalDecision = sourceText === originalText ? sourceDecision : coverGenerationDecision(originalText)
  if (sourceDecision !== 'denied') return source ? grant(source.id, sourceText) : { kind: 'denied' }
  if (confirmation && originalDecision === 'denied') return confirmation
  if (!affirmative.test(author)) {
    if (currentText && currentText !== originalText
      && !/^(?:继续|接着|请继续|继续执行|继续任务)[。！!\s]*$/u.test(currentText)) return { kind: 'denied' }
    if (originalDecision === 'denied') return { kind: 'denied' }
    const admitted = await tx.agentMessage.findFirst({ where: { runId: original.sourceRunId, role: 'user',
      NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } })
    return admitted ? grant(admitted.id, originalText) : { kind: 'denied' }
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
