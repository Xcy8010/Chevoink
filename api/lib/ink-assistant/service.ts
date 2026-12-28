import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { accountIntent, type AccountResult } from './account-context.js'
import { asksPrivateUsage, privateUsage, usageNotice } from './private-usage.js'
import { deviceFacts, deviceUndoRequest, requiresDeviceCheck } from '../../../shared/ink-device-settings.js'
import { choiceMessage } from '../../../shared/ink-dialogue.js'
import { answerCoverQuestion, closedSelection, coverDialogue, declinesCover, updateCoverQuestion } from './cover-dialogue.js'
import { inkPresentation } from '../../../shared/ink-markup.js'
import { asksAboutWorkCost, privateAttachment, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { cancelImageEdit, deferImageEdit, imageRequest, type ImageQuestion, type ImageRequest } from '../../../shared/ink-image-request.js'
import { guideFor, linksForAccount, overviewReply, referenceBinding } from './guide.js'
import { profileAvatarRequest } from './profile-avatar-request.js'
import { privateChoice, privateCommand } from './private-actions.js'
import { studioOverviewRequest } from './studio-overview.js'
import { confidentialRequest, containsCredential } from './disclosure.js'
import { publicModelAnswer, dialogueCopy } from './conversation-copy.js'
import { acknowledge, canOfferHelp, conversationalParts, reactToTurn, separateOffer, sourceFor, type Quote } from './dialogue.js'
import { currentFeedback, finishFeedback, planFeedback } from './feedback.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'
import { acknowledgeThrough, delivered, followUp, publish, snapshot } from './inbox.js'
import { readDigest, rebuildChat, rememberLookup, type ChatRetry } from './chat-retry.js'
import { inkCommand, inkHistoryCheck, inkReaction, inkRetry, inkSeen, type InkHistoryDelta, type InkTurn, type InkAction, type InkCommand, type InkReply, type InkResult, type InkView, type InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { cost, deferUnknown, hasActiveRequest, limitReply, metering, release, reservations, reserve, settle, type Policy } from './allowance.js'
import { claimReceipt, onResponse, recoverOriginal, reservationFor } from './recovery.js'
import { ProviderRefusal, conversationContext, dialogueCapacity, fit, minimumChat, type Draft, type InkModel, type ModelReceipt } from './model.js'
import { bookAttention, watchCondition } from './book-attention.js'
import { addressedText, isManuscriptCorrection, privateRequest } from './requests.js'
import { advanceMemory, contextRevision, recallable, recoverConversation, referringToPast } from './archive.js'
import { bindLibrary, continueLookup, lookupTools, referenceTurn, referredWork } from './lookup-tools.js'
import { readingRequest, withoutWorkspace } from './reading.js'
import { accountClarification, addressedReading, discussedBook, libraryRequest, pageRequest, quotedLocation, titleLookup } from './catalog-query.js'
import { relevantNotes, includeNoteSources, memoryPage, recordOrigin } from './memory-notebook.js'
import { nextReminder } from './schedule-clock.js'
import { authoredDecision, noLongTermMemory, privateMemory, preferenceLabel, retractPreference, type Decision } from './decisions.js'
import { noteFor, settings } from './memory.js'
import { orderBinding } from './author-queue.js'
import { attachedOrder } from './writing-destination.js'
import { creationRequest, initializeDraft } from './writing-admission.js'
import { resumeOffered, takeover } from './takeover.js'
import { confirmedStudioDraft, offerLabel, proposalText } from './studio-tools.js'
import { craftRequest } from './craft-request.js'
import { writingOrder, writtenSubject } from './writing-orders.js'
import { additionalOrder, sensitiveOrder } from './work-orders.js'
import { checkTaskWatch, taskWatch } from './task-watch.js'
import { taskDraft, type Status, type StudioState, type StudioAction, type StudioBridge } from './workspace.js'
import { decodePrivateArt, uploadPath, validPreview } from './private-art.js'
import { contextFor, inheritAccess, readableSource, readableTurns } from './history.js'
import { env } from '../../config/env.js'
import { prepareDrawing, steerDrawing, stopDrawing, settleDrawing, type PictureJob } from './drawing-steer.js'
import { imageReply, newPicture, type ArtState, type Picture, type Pictures } from './pictures.js'
import { observationReply, planObservation, quietNow, type ChapterSignal } from './attention.js'
import type { Account, CardOffer, ControlJournal, Delivery, InkStore, Journal, RecordEntry } from './store.js'

export type Dependencies = {
  store: InkStore
  studio: StudioBridge
  pictures: Pictures
  model: InkModel
  policy: Policy
  now?: () => number
}

const workPrice: InkReply = { text: '联网搜索和画图用的是创作区额度，交给创作会话的任务也是。这次没扣费。' }
const paused: InkReply = { text: '好，我先不执行。这次没有扣费。' }
const inactive: InkReply = { text: '还没领养小墨。要去选个名字吗？' }
const outdated: InkReply = { text: '这里刚有变化，先看一下新的内容吧。' }
const unavailable: InkReply = { text: '我现在看不到这部作品。可以换一部，或者先聊聊你的想法。' }
const unanswered: InkReply = { text: '', delivery: 'unanswered' }
const verifying: InkReply = { ...unanswered, component: { kind: 'recheck' } }
const notSent: InkReply = { text: '', delivery: 'not-sent' }
const usedCard: InkReply = { creditsChanged: true, text: '用好了一张重置卡，创作额度已经恢复。要继续刚才的事吗？' }
const rejected = (reply: InkReply) => ({ reply })
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
function localText(text: string) {
  const plain = text.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  // A bare reference can be answered without retrieving its chapter.
  // Do not allow quoted or pasted text through a wildcard in this exception.
  const [question, restriction, extra] = plain.split(',', 3)
  if (extra === undefined && restriction && !/[\r\n\u2028\u2029]/u.test(text.trim()) &&
      /^(?:别|不要|不用)(?:把|将)(?:里面的)?(?:内容|正文|稿子|章节|原文)(?:发|传|交)给(?:大?模型|AI)[。!]*$/iu.test(restriction) &&
      /^(?:请|帮我)?(?:检查|核对|查|看|读)(?:一下)?(?:第[0-9一二三四五六七八九十百千万零两〇]{1,8}章|正文|作品|稿子)(?:的|里|中)?(?:有没有|是否有|有无)?(?:伏笔|错别字|标题|矛盾|问题|漏洞|时间线|进度|字数|设定|大纲)?[吗呢?]*$/u.test(question) &&
      withoutWorkspace(text)) return false
  return privateAttachment(plain) && /(?:发|传|给|交|提交|调用|提供)(?:给|到|向)?(?:外部|任何)?(?:大?模型|AI)|仅限?本地|只在本地|只存本地|外传|上云/iu.test(plain)
}
function deviceClaim(command: InkCommand) {
  const a = command.action
  if (a.kind !== 'chat' || !a.device || a.attachments || a.image || a.document || a.coverQuestionId || a.replyTo || command.formId) return
  return hash([command.epoch, a.text, a.novelId, a.sessionId, a.zone, a.device.undoOf])
}
const fingerprint = (command: InkCommand) => hash([command.epoch, command.action, command.formId])

type Chat = { kind: 'chat'; draft: Draft; request: string; previous?: string }
type Next = { draft: Draft; calls: NonNullable<ModelReceipt['calls']>; job?: Chat }
type Job =
  | Chat
  | { kind: 'draw'; picture: Picture; plan?: PictureJob['plan'] }
  | { kind: 'submit' | 'withdraw'; delivery: Delivery; parent?: string }
  | { kind: 'redeem'; offer: CardOffer }
type Planned = { reply: InkReply; job?: Job }

function report(delivery: Delivery, status: Status, result?: InkResult | null): InkReply {
  const label = '「' + delivery.target.title + '」'
  if (status === 'uncreated' && delivery.initialize) return { text: '这次没有建成新作品，创作任务也没提交。' }
  if (status === 'running' && delivery.resume) return { text: '我从' + label + '上次停下的地方接着做了。',
    component: { kind: 'task', status, by: delivery.sender, target: delivery.target } }
  if (status === 'uncreated') return { text: '新会话还没建成，这件事也没发出去。' }
  if (status === 'pending' && delivery.newSession) return { text: '我还在确认新会话有没有收到这件事。' }
  if (status === 'running' && delivery.targetRunId) return { text: '我把补充发到' + label + '了，等这段写好再看结果。',
    component: { kind: 'task', status, by: delivery.sender, target: delivery.target } }
  const replies: Record<Exclude<Status, 'uncreated'>, string> = {
    pending: '还没确认是否送到' + label + '。我先核对原会话，不会再发一遍。',
    queued: '我把这件事排进' + label + '了，等前面的工作做完就开始。',
    held: '这条还没开始，请求留在' + label + '的待发队列里。点开会话可以查看原因。',
    running: '我在跟进' + label + '，有结果就告诉你。',
    done: '我收到' + label + '的回复了。',
    withdrawn: '这条已经撤回了。原来的任务没受影响。',
    question: label + '有个问题需要你回答，点开就能看到。',
    changed: '这条请求在创作区里改过或移动过了。我就不再跟进原来的版本了。',
    approval: label + '有一步需要你确认。确认后我会接着留意结果。',
    attention: '这件事还没做完。去' + label + '看看有什么需要你决定的吧。',
  }
  const text = result?.covers?.length ? '候选图在这里。你可以先看看，再决定要不要用。'
    : result?.sources?.length ? '查到的出处在这里，可以逐条打开。'
    : status === 'done' && delivery.mode !== 'delegate' ? '那边已经有回复了。还没取到可展示的' +
      (delivery.mode === 'cover' ? '图片' : '来源') + '，先看看原会话吧。'
    : replies[status]
  const display = status === 'approval' || status === 'question' || status === 'changed' || status === 'held' ? 'attention' : status
  return { text, component: { kind: 'task', status: display, ...(result ? { result } : {}), by: delivery.sender, target: delivery.target } }
}

function plainText(action: InkAction) {
  if ('text' in action) return action.text
  if (action.kind === 'search') return action.query
  if (action.kind === 'cover') return action.brief
  if (action.kind === 'draw') return action.prompt
  return choiceMessage(action)
}

async function persist(tx: Journal, entry: RecordEntry, reply: InkReply, job?: Job): Promise<Planned> {
  if (entry.settingsChanged && reply.delivery) reply = { ...reply, settingsChanged: entry.settingsChanged }
  entry.turn.reply = reply
  if (reply.settingsChanged === 'library' && !job && !entry.hidden) {
    tx.studioChanged?.({ novelId: entry.scope, library: true, ...(entry.createdBook && { created: true }) })
  }
  if (job?.kind === 'draw') entry.turn.acknowledgement = job.picture.shape === 'jacket' ? '好，我来画封面。' : '好，我来画。'
  if (job?.kind === 'submit') entry.turn.acknowledgement = job.delivery.initialize ? '我来建这本书。'
    : job.delivery.resume ? '我核对一下原任务停在哪儿了。' : job.delivery.targetRunId ? '我把这句补给正在写的会话。'
    : job.delivery.newSession ? '我开个会话单独处理。' : job.delivery.mode === 'search'
    ? '我去查一下。' : '我来跟「' + job.delivery.target.title + '」交代。'
  entry.version = tx.account.version
  entry.epoch = tx.account.epoch
  entry.phase = job ? 'pending' : 'done'
  if (job) await tx.issue(entry.turn.id, entry.picture?.operation)
  if (!entry.hidden) {
    await updateCoverQuestion(tx, entry)
    if (entry.privateQuestion && entry.privateQuestion.kind !== 'name') tx.account.reminderQuestionId = entry.turn.id
    else delete tx.account.reminderQuestionId
  }
  await publish(tx, entry)
  return { reply, job }
}

async function safeRead<T>(read: () => Promise<T>): Promise<T> {
  try { return await read() }
  catch (error) {
    if (!['ETIMEDOUT', 'ECONNRESET', 'P1001', 'P1002'].includes((error as { code?: string })?.code ?? '')) throw error
    return read()
  }
}

function selectedTarget(last: RecordEntry | null | undefined, action: InkAction, name: string) {
  const card = last?.turn.reply.component
  if (!last?.targetQuestion || card?.kind !== 'target' || action.kind !== 'chat' || action.image || action.document) return
  if (action.replyTo && (action.replyTo.side !== 'ink' || action.replyTo.turnId !== last.turn.id)) return
  const raw = action.text.trim()
  const text = addressedText(raw, name).replace(/[。！!]$/u, '').trim()
  const quoted = text.replace(/^[「“『]|[」”』]$/gu, '')
  const exact = card.options.filter(o => raw === o.title || quoted === o.title ||
    text.replace('『', '「').replace('』', '」').replace('》的「', '》「') === '《' + o.novelTitle + '》「' + o.title + '」')
  const ordinal = /^(?:就)?(?:选|发给|交给|用)?第?([1-6一二三四五六])(?:个|条|个会话|个任务)?(?:吧)?$/u.exec(text)?.[1]
  const index = ordinal && !exact.length ? '123456一二三四五六'.indexOf(ordinal) % 6 : -1
  const pick = card.options[index]
  const options = pick ? [pick] : exact
  if (options.length) return { options, pending: last.targetQuestion, source: last.turn.id, qualified: text.startsWith('《'), pick }
}

// A phrase in a manuscript or a model completion cannot enter this function.
// Match only a direct, fully addressed author command, never a quoted example,
// a vague suggestion, or a request to resume/approve a previous operation.
function answeringReminder(question?: RecordEntry['privateQuestion']) {
  return question?.kind === 'subject' || question?.kind === 'agreement' || question?.kind === 'timezone' || question?.kind === 'quiet'
}

async function address(studio: StudioBridge, owner: string, action: Extract<InkAction, { kind: 'chat' }>, account: Account, time: number, previous?: ImageQuestion, last?: RecordEntry): Promise<InkAction | (InkReply & { targetQuestion?: RecordEntry['targetQuestion']; privateQuestion?: RecordEntry['privateQuestion'] }) | Extract<ImageRequest, { kind: 'clarify' }>> {
  const { version } = account
  let text = addressedText(action.text, account.profile!.name)
  // The answer to “what should I remind you about?” is inert text, even
  // when it looks exactly like a work order or an image request.
  if (last && answeringReminder(last.privateQuestion)) {
    return privateRequest({ ...action, text }, account, time, last.privateQuestion)
      ?? { text: '这次先没设置提醒。想好了把时间和事项一起发给我吧。' }
  }
  // A named work is an explicit address, independent of the open editor.
  // Resolve it before interpreting any instruction that could change saved data.
  if (text.includes('《')) {
    const condition = watchCondition(text.replace(/^(?:麻烦你|请你?|帮我)[，,\s]*/u, '').replace(/[。！!~～]+$/u, '').trim())
    if (condition?.includes('《')) {
      const titles = [...condition.matchAll(/《([^《》\n]{1,160})》/gu)]
      if (titles.length !== 1) return { text: '想让我留意哪一本书？' }
      const ids = await safeRead(() => studio.booksNamed(owner, titles[0][1]))
      if (ids.length !== 1) return { text: ids.length ? '有同名的作品。想用哪一本？' : '在你的作品里没找到这个书名。' }
      const subject = condition.replace(/《[^《》\n]+》(?:里的?|中|的)?/u, '').trim()
      return subject ? { kind: 'watch', text: subject, novelId: ids[0] } : { text: '这本书里，想让我留意什么？' }
    }
  }
  const directed = /^((?:请你?|帮我|替我|麻烦你)?(?:记住|记一下|记下|改一下|更正一下|改个设定|盯着|留意一下|盯一下|持续关注|关注一下|留意|关注|交给|发给|让)[，,：:\s]*)《([^《》\n]{1,160})》(?:里的?|的)?[，,：:\s]*(.+)$/us.exec(text)
  if (directed && !isManuscriptCorrection(text)) {
    if (withoutWorkspace(text) || /[?？]$/u.test(text)) return action
    const ids = await safeRead(() => studio.booksNamed(owner, directed[2]))
    if (ids.length !== 1) return { text: ids.length ? '有同名的作品。想用哪一本？' : '在你的作品里没找到这个书名。' }
    const prefix = directed[1].replace(/^(?:请你?|帮我|替我|麻烦你)/u, '')
    const content = directed[3]
    const workNote = /记住|记一下|记下|改一下|更正一下|改个设定/u.test(prefix)
    action = { ...action, novelId: ids[0], sessionId: undefined }
    text = prefix + (workNote ? '这本书里，' : '') + content
  }
  const book = /^(?:请)?(?:记住|记一下|记下)[，,：:\s]*(?:本书(?:的)?设定|这本书(?:的设定|里)?|作品设定|人物关系)[，,：:\s]+(.+)$/u.exec(text)
  if (book) {
    if (!action.novelId) return { text: '这是哪本书的设定？在那本书里告诉我吧。' }
    const named = /^([^：:\n]{1,48})[：:]\s*(.+)$/u.exec(book[1])
    const value = (named?.[2] ?? book[1]).trim()
    if (!value || value.length > 640) return { text: '这条设定有点长，分开告诉我吧。' }
    const label = named?.[1].trim() || /^([^，。：:,\s]{1,24}?)(?:是|在|从|的)/u.exec(value)?.[1] || value.slice(0, 24)
    return { kind: 'remember', label, value, version, scope: { kind: 'work', novelId: action.novelId } }
  }
  const preference = /^(?:请)?(?:记住|记一下)[：:]\s*([^：:\n]{1,48})[：:]\s*([^\n]{1,640})$/u.exec(text)
  if (preference && preference[1].trim() && preference[2].trim()) {
    const label = preference[1].trim()
    const personal = /^(?:我的)?(?:称呼|昵称|笔名|名字|喜好|偏好|习惯|交流偏好|语气|回复风格|个人偏好)$/u.test(label)
    if (!personal && !action.novelId) return { text: '这条设定属于哪本书？在那本书里告诉我吧。' }
    return { kind: 'remember', label, value: preference[2].trim(), version,
      scope: personal ? { kind: 'personal' } : { kind: 'work', novelId: action.novelId! } }
  }
  const privateAction = privateRequest({ ...action, text }, account, time, last?.privateQuestion ??
    (last?.turn.reply.component?.kind === 'reminder' ? { kind: 'last-reminder', id: last.turn.reply.component.agreementId } : undefined))
  if (privateAction) return privateAction
  if (asksAboutWorkCost(text)) return workPrice
  if (refusesSpending(action.text) || refusesSpending(text)) return paused
  if (recallsWork(text)) return action
  if (!previous && !withoutWorkspace(text)) {
    const writing = !action.replyTo && !sensitiveOrder(text) && await writingOrder(studio, owner, action, text, last)
    if (writing) return writing
    const job = await additionalOrder(studio, owner, action, text, last)
    if (job) return job
  }
  // Only a direct request from the author or the immediate answer to a
  // scoped question can draw. Never parse the quoted source or model text.
  if (workOnHold(text) && /^(?:(?:请你?|帮我|麻烦你|给我|替我|为我|现在|直接|再)\s*){0,3}(?:交给|发给|让|联网|上网|查一下|搜索|画|绘|生成|设计|做|制作|出图|\/画图)/u.test(text)) return paused
  const art = imageRequest(text, previous)
  if (art?.kind === 'cancel') return { text: '好，先不画。' }
  if (art) return art

  const localSearch = /^(?:请你?|帮我|麻烦你)?搜索一下/u.test(text) &&
    (titleLookup(text) || libraryRequest(text, action.novelId, action.sessionId) || /(?:墨域|站内|创作区|书架|这本书|那本书|我的作品|我的书|我在写)/u.test(text))
  const ask = localSearch ? null : /^(?:请你?|帮我|麻烦你)?(?:联网搜(?:索)?|联网查(?:一下)?|上网查(?:一下)?|查一下网上的资料|搜索一下|联网检索)[，,：:\s]*(.*)$/u.exec(text)
  if (ask && (!ask[1].trim() || ask[1].length > 120 || /[「」“”]|(?:本书|我的|这部|原文|整章|稿件|上面|这段|私稿)/u.test(ask[1]))) {
    return { text: '要查什么公开资料？给我几个关键词就行，我会把稿子留在这里。' }
  }
  const match = /^(?:请你?|帮我|麻烦你)?(?:交给|发给|让)(?:创作会话|任务会话|会话)?「([^「」\n]{1,160})」[，,：:\s]*(.+)$/us.exec(text.replace(/^([^「『\n]*?)『([^『』\n]+)』/u, '$1「$2」'))
  const current = /^(?:请你?|帮我|麻烦你)?(?:交给|发给|让)(?:当前|这个|当前的)?(?:创作会话|任务会话)[，,：:\s]*(.+)$/us.exec(text)
  const order = (match?.[2] || current?.[1] || '').trim()
  if (!ask && (!order || /[?？]$/u.test(text))) return action
  if (!ask && sensitiveOrder(order)) {
    return { text: '这一步会影响账号或作品，请在对应页面亲自确认。' }
  }
  const scoped = action.novelId && action.sessionId && !match
    ? await safeRead(() => studio.target(owner, action.novelId!, action.sessionId!)) : null
  if (action.sessionId && !match && !scoped) return { text: '刚才的会话找不到了。换一个会话再交给我吧。' }
  const options = scoped ? [scoped] : await safeRead(() => studio.lookup(owner, match?.[1], match && !directed ? undefined : action.novelId))
  if (options.length === 1 && (!current || !action.sessionId || scoped)) {
    const { novelId, sessionId } = options[0]
    return ask ? { kind: 'search', novelId, sessionId, query: ask[1].trim() }
      : { kind: 'delegate', novelId, sessionId, text: order }
  }
  if (!options.length) return { text: '没找到能接这件事的会话。告诉我作品名和会话名吧。' }
  return { text: '想交给哪个创作会话？', component: { kind: 'target', options },
    targetQuestion: ask ? { kind: 'search', query: ask[1].trim(), novelId: action.novelId }
      : { kind: 'delegate', text: order, novelId: match && !directed ? undefined : action.novelId } }
}

export function createInkService({ store, studio, model, pictures, policy, now = Date.now }: Dependencies) {
  async function replay(owner: string, entry: RecordEntry) {
    // Timeline projection hides a late answer at its original position.
    // An idempotent resend should still receive the same, revalidated answer.
    const receipt = entry.answeredBy ? { ...entry, answeredBy: undefined } : entry
    return (await readableTurns(studio, owner, [receipt], { active: new Set(), now: now() }))[0].reply
  }
  async function acceptDraft(tx: Journal, owner: string, entry: RecordEntry, draft: Delivery) {
    const denied = await studio.access(owner)
    if (denied) return persist(tx, entry, denied)
    const gate = await studio.check(owner, now())
    if (gate) {
      entry.offer = gate.offer
      return persist(tx, entry, gate.reply)
    }
    entry.scope = draft.target.novelId
    entry.delivery = draft
    entry.approvedOrder = orderBinding(entry, draft)
    return persist(tx, entry, report(draft, 'pending'), { kind: 'submit', delivery: draft })
  }

  async function prepareDelivery(tx: Journal, owner: string, entry: RecordEntry, action: StudioAction & { open?: InkTarget; supplement?: string; execution?: Delivery['execution'] }) {
    if (action.kind === 'delegate' && readCreditResetCardCommand(action.text) === 'use') {
      return persist(tx, entry, { text: '用卡需要你单独确认。这条没有发给创作会话。' })
    }
    const target = action.open ?? await safeRead(() => studio.target(owner, action.novelId, action.sessionId))
    if (!target) return persist(tx, entry, unavailable)
    if (entry.targetFrom) {
      const source = await tx.entry(entry.targetFrom)
      const card = source?.turn.reply.component
      if (!source || !await readableSource(studio, owner, source) || card?.kind !== 'target' ||
          !card.options.some(o => o.novelId === target.novelId && o.sessionId === target.sessionId &&
            o.title === target.title && o.novelTitle === target.novelTitle)) return rejected(outdated)
    }
    const limit = await studio.check(owner, now())
    if (limit) {
      entry.offer = limit.offer
      return persist(tx, entry, limit.reply)
    }
    entry.scope = target.novelId
    entry.delivery = taskDraft(action, tx.account.profile!.name, target, randomUUID())
    if (action.open) entry.delivery.newSession = true
    if (action.kind === 'delegate' && action.execution && !action.supplement) entry.delivery.execution = action.execution
    if (action.supplement) entry.delivery.targetRunId = action.supplement
    entry.approvedOrder = orderBinding(entry, entry.delivery)
    return persist(tx, entry, report(entry.delivery, 'pending'), { kind: 'submit', delivery: entry.delivery })
  }

  async function start(owner: string, command: InkCommand, failedReceipt?: string): Promise<Planned> {
    const study = command.action.kind === 'craftConfirm' && !command.formId
      ? await studio.prepareStudy?.(owner, command.action.offerId, now()) : undefined
    return store.locked(owner, async tx => {
      const { account } = tx
      const old = await tx.entry(command.id)
      // An independent device action is accepted once and only in the
      // validated conversation. A later callback reports its result, never
      // answers an intervening reminder or picks a different task.
      if (old?.deviceClaim && (!old.hidden || old.epoch !== account.epoch || old.version !== account.version ||
          command.action.kind !== 'chat' || command.action.deviceCheck || deviceClaim(command) !== old.deviceClaim ||
          now() - Date.parse(old.turn.at) > 120000 || account.reminderQuestionId || account.coverQuestionId)) return rejected(outdated)
      if (old?.hidden && old.turn.reply.memoryChanged && old.fingerprint === fingerprint(command)) return rejected(old.turn.reply)
      if (old && !old.deviceClaim) return rejected(!old.hidden && old.fingerprint === fingerprint(command) ? await replay(owner, old) : outdated)
      if (account.epoch !== command.epoch || await tx.issued(command.id)) return rejected(outdated)
      const entry: RecordEntry = { fingerprint: fingerprint(command), phase: 'done', version: account.version, epoch: account.epoch,
        turn: { id: command.id, at: new Date(now()).toISOString(), message: plainText(command.action), reply: verifying } }
      let requested = command.action
      if (containsCredential(entry.turn.message ?? '') ||
          requested.kind === 'chat' && requested.document &&
            (containsCredential(requested.document.name) || containsCredential(requested.document.text)) ||
          requested.kind === 'remember' && (privateMemory(requested.value) || privateMemory(requested.label))) {
        return rejected({ text: '这条内容可能含有隐私信息，请删去敏感部分再发。' })
      }
      if (requested.kind === 'chat' && !requested.image && !requested.document && localText(requested.text)) return rejected(notSent)
      if (requested.kind === 'chat' && (noLongTermMemory(requested.text) || privateMemory(requested.text))) entry.noArchive = true
      if (requested.kind !== 'adopt' && !account.profile) return rejected(inactive)
      if ('version' in requested && account.version !== requested.version) return rejected(outdated)
      const form = command.formId ? await tx.entry(command.formId) : null
      if (command.formId) {
        const binding = form?.turn.reply.form
        if (!form || form.epoch !== account.epoch || form.hidden || form.phase !== 'done' ||
          !binding || binding.submitted || binding.source !== command.formId || binding.id !== command.id ||
          binding.kind !== requested.kind || form.scope && !await studio.hasBook(owner, form.scope)) return rejected(outdated)
      }
      async function submitted() {
        if (!form?.turn.reply.form) return
        form.turn.reply.form.submitted = true
        await tx.save(form)
      }
      if (requested.kind === 'reset') {
        // Do not discard or replenish the budget, replay a submission or
        // silently cancel a task owned by Studio.
        const visible = await permittedAgreements(owner, account)
        const selection = requested.keepIds && new Set(requested.keepIds)
        if (selection && (selection.size !== requested.keepIds!.length ||
            visible.filter(a => selection.has(a.id)).length !== selection.size)) return rejected(outdated)
        const keepAll = requested.agreements === 'keep'
        const kept = visible.filter(a => selection ? selection.has(a.id) : keepAll)
        await tx.erase()
        account.notes = []
        delete account.recallFloor
        delete account.bookAttention
        delete account.feedbackAt
        delete account.reactionOffer
        delete account.reminderQuestionId
        delete account.coverQuestionId
        // The unresolved request keeps only its ID and fingerprint.
        // Its text, previews and every ability to apply are gone.
        if (account.drawing) delete account.drawing.replacement
        delete account.inbox
        delete account.lastSetting
        account.observationsAfter = now()
        account.epoch++
        account.memoryRevision = ++account.version
        for (const agreement of kept) {
          delete agreement.anchor
          if (agreement.kind === 'remind') delete agreement.latestDelivery
        }
        account.agreements = kept
        return rejected({ text: kept.length ? '对话和记忆已重置，选中的约定还在。' : '对话和记忆已重置，提醒和关注也已取消。' })
      }
      if (requested.kind === 'withdraw') {
        const item = await tx.entry(requested.deliveryId)
        if (!item?.delivery || item.phase !== 'queued' || item.turn.reply.component?.kind !== 'task'
          || item.turn.reply.component.status !== 'queued') return rejected({ text: '这条已经不在待发队列里了。' })
        item.phase = 'cancel-pending'
        entry.withdrawing = item.turn.id
        await tx.save(item)
        return persist(tx, entry, verifying, { kind: 'withdraw', delivery: item.delivery, parent: item.turn.id })
      }
      if (requested.kind === 'profileAvatarConfirm' || requested.kind === 'profileAvatarCancel' ||
          requested.kind === 'communitySendConfirm' || requested.kind === 'communitySendCancel' ||
          requested.kind === 'draftBook' || requested.kind === 'global-memory' || requested.kind === 'authorModelConfirm' || requested.kind === 'authorModelCancel') {
        entry.noArchive = entry.accountContext = true
        return persist(tx, entry, await privateChoice({ tx, studio, owner, entry, now: now() }, requested))
      }
      if (requested.kind === 'studioConfirm' || requested.kind === 'studioCancel') {
        const selected = await tx.entry(requested.offerId)
        const source = selected?.turn.resultOf ? await tx.entry(selected.turn.resultOf) : selected
        if (!selected || !source?.studioOffer || source.epoch !== account.epoch || source.version !== account.version ||
            selected.epoch !== account.epoch || selected.hidden || selected.turn.reply.component?.kind !== 'studio' ||
            (source.answeredBy ?? source.turn.id) !== selected.turn.id ||
            !await readableSource(studio, owner, source)) return rejected(outdated)
        entry.targetFrom = source.turn.id
        entry.noArchive = true
        const consume = async () => {
          for (const item of new Set([source, selected])) {
            delete item.turn.reply.component
            delete item.studioOffer
            await tx.save(item)
          }
        }
        if (requested.kind === 'studioCancel') {
          await consume()
          return persist(tx, entry, { text: '好，这次不交办。' })
        }
        if (failedReceipt && reservationFor(account, failedReceipt)?.slot.proof) return rejected(notSent)
        const subscription = await studio.plan(owner)
        if (!subscription || await studio.access(owner)) return rejected(notSent)
        const capacity = dialogueCapacity(account.budget, subscription, policy, now())
        if (!capacity.free) return rejected(capacity.awaitingReceipt ? notSent : limitReply(subscription, account.profile!.name, capacity.next))
        const draft = await confirmedStudioDraft(studio, owner, source, account.profile!.name, now())
        await consume()
        if (!draft) return persist(tx, entry, { text: '会话或权限有变化，这次没有交办。' })
        return acceptDraft(tx, owner, entry, draft)
      }
      if (requested.kind === 'craftConfirm') {
        const source = await tx.entry(requested.offerId)
        if (!source?.craftOffer || !studio.craft || source.epoch !== account.epoch || source.hidden ||
            source.phase !== 'done' || source.turn.reply.component?.kind !== 'craft' ||
            !await readableSource(studio, owner, source)) return rejected(outdated)
        const denied = await studio.access(owner)
        if (denied) return rejected(denied)
        const receipt = await studio.craft(owner, { kind: 'confirm', offer: source.craftOffer }, { turnId: command.id, now: now(), study })
        delete source.craftOffer
        delete source.turn.reply.component
        await tx.save(source)
        entry.noArchive = true
        entry.scope = receipt.novelId
        entry.bookReference = receipt.book
        entry.craftOffer = receipt.offer
        return persist(tx, entry, { ...receipt.reply, settingsChanged: 'library' })
      }
      if (requested.kind === 'redeem') {
        const denied = await studio.access(owner)
        if (denied) return rejected(denied)
        const previous = await tx.entry(requested.offerId)
        if (!previous?.offer || previous.offer.usedBy || previous.offer.deadline <= now()) return rejected(outdated)
        previous.offer.usedBy = command.id
        entry.redemption = previous.offer
        await tx.save(previous)
        return persist(tx, entry, verifying, { kind: 'redeem', offer: previous.offer })
      }
      // Even a zero-cost shortcut must not start a paid Studio run after
      // the author loses assistant access. Reading, cancellation, editing
      // private data and reminders already agreed remain available.
      let plan
      // Cancellation and erasure are local. They still work during a quota
      // pause or an unresolved provider call, without resuming paid work.
      // A plain reply may have been typed while a different device was
      // canceling or replacing the picker. It cannot become a new command.
      if (requested.kind === 'chat' && requested.coverQuestionId &&
          requested.coverQuestionId !== account.coverQuestionId) return rejected(closedSelection)
      const ledgerBlocked = !!failedReceipt && Boolean(reservationFor(account, failedReceipt)?.slot.proof)
      const pendingQuestion = account.reminderQuestionId ?? account.coverQuestionId
      const prior = requested.kind !== 'chat' || old?.deviceClaim ? undefined : pendingQuestion
        ? await tx.entry(pendingQuestion) : (await tx.recent(1))[0]
      const age = prior ? now() - Date.parse(prior.turn.at) : Infinity
      // Presentation changes can be invisible between a reminder question and
      // its answer. Only private follow-ups may survive such a version change.
      const current = prior && prior.epoch === account.epoch && prior.phase === 'done' && !prior.hidden &&
        (prior.version === account.version || prior.privateQuestion && prior.privateQuestion.kind !== 'agreement' &&
          (prior.memoryRevision ?? prior.version) === contextRevision(account))
      const recentSubject = answeringReminder(prior?.privateQuestion) && age >= 0 && age <= 600000
      const fresh = current && age >= 0 && age <= 600000
      const source = requested.kind === 'chat' && !pendingQuestion && !requested.replyTo
        ? await referenceTurn(tx, prior) : undefined
      // Settings and shelf receipts can identify a book without making their
      // private content eligible for model history.
      const bookTurn = source && (source.context || source.createdBook || source.noArchive && source.bookReference) ? source : undefined
      if (requested.kind === 'chat' && !requested.replyTo && !requested.image && !requested.document && !form && !pendingQuestion) {
        const text = addressedText(requested.text, account.profile!.name)
        const reference = writtenSubject(text, !!bookTurn?.createdBook)
        if (reference === 'new-book' || reference && source === null) {
          return persist(tx, entry, { text: '你指的是哪本书？告诉我书名吧。' })
        }
        if (reference && bookTurn) {
          const work = referredWork(bookTurn)
          if (work.ambiguous) return persist(tx, entry, { text: '你指的是哪本书？告诉我书名吧。' })
          if (work.id) {
            if (!fresh || !await readableSource(studio, owner, bookTurn)) return rejected(outdated)
            if (reference === 'current-session' && work.id !== requested.novelId) {
              return persist(tx, entry, { text: '当前会话和刚才那本书不在同一部作品里。想用哪本书？' })
            }
            if (requested.novelId !== work.id) requested = { ...requested, novelId: work.id, sessionId: undefined }
          }
        }
      }
      if (requested.kind === 'chat' && requested.attachments) {
        if (ledgerBlocked) return rejected(notSent)
        // A file is never an answer to another window's pending question,
        // material for a personal chat prompt, or an implicit live supplement.
        const subscription = await studio.plan(owner)
        if (!subscription || form) return rejected(notSent)
        deferUnknown(account)
        const capacity = dialogueCapacity(account.budget, subscription, policy, now())
        if (!capacity.free) return rejected(capacity.awaitingReceipt ? notSent : limitReply(subscription, account.profile!.name, capacity.next))
        const denied = await studio.access(owner)
        if (denied) return rejected(denied)
        entry.noArchive = true
        const result = await attachedOrder(studio, owner, requested, account.profile!.name)
        if (!('queueId' in result)) return persist(tx, entry, result)
        entry.turn.attachmentNames = result.attachments!.map(file => file.name)
        return acceptDraft(tx, owner, entry, result)
      }
      if (account.drawing && requested.kind === 'chat' && !requested.document && !requested.replyTo && !requested.image && !form) {
        const cancelled = await stopDrawing(tx, addressedText(requested.text, account.profile!.name), pendingQuestion ? undefined : prior,
          requested.novelId, requested.drawing)
        if (cancelled) {
          entry.scope = requested.novelId
          return persist(tx, entry, cancelled)
        }
      }
      // A change belongs only to the original drawing on the sending device.
      // An out-of-order message cannot purchase another one or revive a stop.
      if (requested.kind === 'chat' && requested.drawing && (!account.drawing?.direction ||
          account.drawing.direction.root !== requested.drawing.root || account.drawing.direction.rank >= requested.drawing.rank)) {
        return rejected({ text: '这条改图要求已过期，没有另画一张。' })
      }
      // An author can withdraw a pending change even if chat has no
      // allowance, a provider is still settling, or access has been revoked.
      if (requested.kind === 'chat' && !requested.image && !requested.document && prior?.choice &&
          account.coverQuestionId === prior.turn.id && prior.epoch === account.epoch &&
          (!requested.replyTo || requested.replyTo.side === 'ink' && requested.replyTo.turnId === prior.turn.id) &&
          declinesCover(addressedText(requested.text, account.profile!.name))) {
        return persist(tx, entry, { text: '好，先不换。图还在对话里。' })
      }
      // Interpret an exact offered title as data first, even when it reads
      // like a drawing request, a reminder or a command to forget a note.
      const targetSource = requested.kind === 'chat' && requested.replyTo?.side === 'ink' && requested.replyTo.turnId !== prior?.turn.id
        ? await tx.entry(requested.replyTo.turnId) : prior
      const selection = requested.kind === 'chat'
        ? selectedTarget(targetSource, requested, account.profile!.name) : undefined
      if (selection) {
        if (!fresh || !prior || targetSource !== prior) return rejected(outdated)
        const card = (await readableSource(studio, owner, prior))?.reply.component
        if (card?.kind !== 'target') return rejected(outdated)
        // Numbers refer to the ordered list the author actually received.
        // If a choice has disappeared, asking again is safer than renumbering it.
        if (selection.pick && !isDeepStrictEqual(card, prior.turn.reply.component)) return rejected(outdated)
        if (selection.options.length !== 1) {
          const options = selection.options.filter(o => card.options.some(t => t.sessionId === o.sessionId && t.novelId === o.novelId))
          if (options.length !== selection.options.length) return rejected(outdated)
          entry.scope = selection.pending.novelId
          entry.targetQuestion = selection.pending
          if (selection.pending.kind === 'delegate' && selection.pending.resume) {
            // The title narrows the list. Only the original instruction may authorize a resume.
            entry.targetFrom = prior.targetFrom ?? prior.turn.id
          }
          return persist(tx, entry, { text: '这几个会话重名了。想选第几个？', component: { kind: 'target', options } })
        }
      }
      let discussed: string | undefined
      if (requested.kind === 'chat' && !selection && !requested.image && !requested.document && !requested.replyTo &&
          !pendingQuestion && !recentSubject) {
        const text = addressedText(requested.text, account.profile!.name)
        const reference = fresh && bookTurn && discussedBook(text)
        if (reference && bookTurn) {
          const explicitTarget = reference === 'current-session'
          const work = referredWork(bookTurn)
          if (explicitTarget && work.id && requested.novelId && work.id !== requested.novelId) {
            return persist(tx, entry, { text: '刚才找到的书和当前会话不是同一部作品。想交给哪本书的会话？' })
          }
          if (work.ambiguous) return persist(tx, entry, { text: '你指的是哪本书？告诉我完整书名吧。' })
          if (work.id && !await readableSource(studio, owner, bookTurn)) return rejected(outdated)
          if (!explicitTarget && !/^(?:请你?|帮我|替我|麻烦你)?(?:让|交给|发给|转给|通知会话)/u.test(text)) discussed = work.id
        }
        const updated = await bookAttention(studio, owner, account, text, entry, discussed ?? requested.novelId, now())
        if (updated) return persist(tx, entry, updated)
      }
      const agenda = requested.kind === 'chat' && account.agreements.some(a => a.kind === 'watch' && a.follow)
        ? { ...account, agreements: await permittedAgreements(owner, account) } : account
      const local = !selection && requested.kind === 'chat' && !requested.image && !requested.document && !requested.replyTo &&
        !recentSubject && (!prior?.choice || prior.choice.deadline <= now())
        ? retractPreference(account, addressedText(requested.text, account.profile!.name)) ??
          privateRequest({ ...requested, novelId: discussed ?? requested.novelId, text: addressedText(requested.text, account.profile!.name) }, agenda, now()) : undefined
      const revoke = local && 'kind' in local && (local.kind === 'cancel' || local.kind === 'forget') ? local : undefined
      if (revoke && prior?.choice && requested.kind === 'chat') {
        // Expired pickers must not block opting out. Preserve a conflicting
        // title (including a work outside the first page) as a title.
        const title = requested.text.trim().replace(/[。！!]$/u, '').trim()
        if (prior.choice.books.some(b => b.title === title || b.title === requested.text) ||
            (await tx.gallery.books(title, undefined, true)).some(b => b.title === title)) return rejected(closedSelection)
      }
      if (requested.kind === 'chat' && !requested.image && !requested.document && confidentialRequest(requested.text)) {
        entry.accountContext = entry.noArchive = true
        return persist(tx, entry, { text: '账号安全和支付资料只供你本人查看。', links: [{ kind: 'settings', page: 'security' }] })
      }
      if (requested.kind === 'chat' && !pendingQuestion && !selection && !form && !old?.deviceClaim && !revoke) {
        const result = await privateCommand({ tx, studio, owner, entry, now: now() }, requested,
          addressedText(requested.text, account.profile!.name), fresh ? prior : undefined)
        if (result) return persist(tx, entry, result)
      }
      if (studio.overview && requested.kind === 'chat' && !requested.image && !requested.document && !requested.deviceCheck &&
          !form && !pendingQuestion && !selection && !old?.deviceClaim && !requested.drawing && !requested.coverQuestionId) {
        const source = requested.replyTo ? await sourceFor(tx, studio, owner, requested.replyTo) : undefined
        if (requested.replyTo && !source) return rejected(outdated)
        const text = addressedText(requested.text, account.profile!.name)
        const binding = source && referenceBinding(source.row)
        const request = studioOverviewRequest(text, requested.novelId, !source && fresh ? prior.overview : undefined, binding)
        if (request && (!source || binding)) {
          const denied = await studio.access(owner)
          if (denied) return rejected(denied)
          if (source) entry.turn.replyTo = requested.replyTo
          return persist(tx, entry, overviewReply(entry, await studio.overview(owner, request, now())))
        }
      }
      const balanceRequest = requested.kind === 'chat' && !requested.replyTo && !requested.image && !requested.document &&
        !pendingQuestion && !requested.deviceCheck && !form && asksPrivateUsage(requested.text, account.profile!.name, Boolean(fresh && prior.privateBalance))
      const nameChoice = requested.kind === 'remember' && !!entry.turn.message
      if (!revoke && (nameChoice || ['chat', 'delegate', 'cover', 'draw', 'search', 'watch', 'remind'].includes(requested.kind))) {
        if (ledgerBlocked) return rejected(notSent)
        plan = await studio.plan(owner)
        if (!plan) return rejected(notSent)
        deferUnknown(account)
        const capacity = dialogueCapacity(account.budget, plan, policy, now())
        if (!capacity.free && balanceRequest && plan && !await studio.access(owner)) {
          entry.accountContext = entry.noArchive = entry.privateBalance = true
          return persist(tx, entry, { text: usageNotice(privateUsage(account.budget, plan, policy, now(), minimumChat)) })
        }
        if (!capacity.free) return rejected(capacity.awaitingReceipt ? notSent : limitReply(plan, account.profile!.name, capacity.next))
      }
      if (requested.kind === 'delegate' || requested.kind === 'cover' || requested.kind === 'search' || requested.kind === 'draw') {
        const instruction = plainText(requested)!
        if (asksAboutWorkCost(instruction)) return rejected(workPrice)
        if (refusesSpending(instruction) || workOnHold(instruction) ||
            requested.kind === 'draw' && deferImageEdit(instruction)) return rejected(paused)
      }
      let action: InkAction & { execution?: Delivery['execution'] } = revoke ?? requested
      if (selection) {
        const { novelId, sessionId, novelTitle, title } = selection.options[0]
        const { pending, source } = selection
        if (requested.kind !== 'chat' || refusesSpending(requested.text) || workOnHold(requested.text)) return rejected(paused)
        // The picker is truncated. Recheck uniqueness against the live
        // account, not just the first six displayed choices.
        if (selection.qualified) {
          const books = await safeRead(() => studio.booksNamed(owner, novelTitle))
          if (books.length !== 1 || books[0] !== novelId) return rejected(outdated)
        }
        if (!selection.pick) {
          const candidates = await safeRead(() => studio.lookup(owner, title, selection.qualified ? novelId : pending.novelId))
          if (candidates.length !== 1 || candidates[0].sessionId !== sessionId || candidates[0].novelId !== novelId) return rejected(outdated)
        }
        entry.targetFrom = source
        if (pending.kind === 'delegate' && pending.resume) {
          const answer = await takeover(studio, owner, requested, entry, account.profile!.name, undefined, selection)
          if (!answer) return rejected(outdated)
          return 'delivery' in answer ? acceptDraft(tx, owner, entry, answer.delivery) : persist(tx, entry, answer.reply)
        }
        action = pending.kind === 'search'
          ? { kind: 'search', novelId, sessionId, query: pending.query }
          : { kind: 'delegate', novelId, sessionId, text: pending.text, ...(pending.execution && { execution: pending.execution }) }
      }
      if (revoke && requested.kind === 'chat') entry.scope = discussed ?? requested.novelId
      let attached: Awaited<ReturnType<typeof decodePrivateArt>> | undefined
      let extra: Buffer | undefined
      if (requested.kind === 'chat' && (requested.image || requested.document)) {
        // An attachment can bypass the text intent parser. Stop here, before
        // decoding, storing or forwarding either the file or a reference.
        if (asksAboutWorkCost(requested.text)) return persist(tx, entry, workPrice)
        if (privateAttachment(requested.text)) return persist(tx, entry, { text: '这份附件我没交给模型，也没保存。' })
        if (refusesSpending(requested.text) || requested.image?.revise && cancelImageEdit(requested.text)) {
          return persist(tx, entry, paused)
        }
      }
      if (requested.kind === 'chat' && requested.image) {
        if (!tx.attach) return rejected(notSent)
        if (requested.image.revise && requested.text.length > 1800) return rejected({ text: '改图要求有点长，先告诉我最想改的几处吧。' })
        try {
          attached = await decodePrivateArt(requested.image.data)
          if (Math.max(attached.width, attached.height) > 1536) return rejected({ text: '这张图太大了，换一张小一点的吧。' })
          if (requested.image.reference) extra = (await decodePrivateArt(requested.image.reference)).bytes
        } catch { return rejected({ text: '图片没有打开，换一张再发一次吧。' }) }
      }
      async function begin(reply: InkReply, job?: Job) {
        if (attached) entry.turn.image = uploadPath(command.id)
        const result = await persist(tx, entry, reply, job)
        if (attached) await tx.attach!(command.id, attached.bytes, extra)
        return result
      }
      let device: ReturnType<typeof deviceFacts>
      let personal: AccountResult | undefined
      let decision: Decision | undefined
      let quote: Quote | undefined
      let guideUsed: true | undefined
      let quoteSource: ChatRetry['quote']
      const parents: RecordEntry[] = []
      if (requested.kind === 'chat' && !revoke && !selection) {
        const parent = requested.replyTo ? await sourceFor(tx, studio, owner, requested.replyTo) : undefined
        if (requested.replyTo && (!parent || parent.row.scope && requested.novelId && requested.novelId !== parent.row.scope)) return rejected(outdated)
        entry.scope = discussed ?? requested.novelId ?? parent?.row.scope
        if (entry.scope && !await safeRead(() => studio.hasBook(owner, entry.scope!))) return rejected(unavailable)
        if (parent) {
          entry.turn.replyTo = requested.replyTo
          quote = parent.quote
          quoteSource = requested.replyTo
          parents.push(parent.row)
          inheritAccess(entry, parents)
        }
        if (studio.profileAvatar && !requested.document && !requested.drawing && !requested.deviceCheck &&
            !pendingQuestion && !form && profileAvatarRequest(addressedText(requested.text, account.profile!.name))) {
          const denied = await studio.access(owner)
          if (denied) return rejected(denied)
          const source = parent?.row ?? (fresh && await readableSource(studio, owner, prior) ? prior : undefined)
          entry.accountContext = entry.noArchive = true
          if (parent && attached) return persist(tx, entry, { text: '一次选一张图就好。想用引用的那张，还是刚上传的这张？' })
          const receipt = await studio.profileAvatar(owner, { kind: 'preview', turnId: command.id,
            ...(attached ? { upload: attached.bytes } : { source, side: requested.replyTo?.side }) }, now())
          entry.readTools = ['account_profile']
          entry.profileAvatarOffer = receipt.offer
          return receipt.offer ? begin(receipt.reply) : persist(tx, entry, receipt.reply)
        }
        // A book name only prepares a fresh, scoped confirmation. Ignore
        // unrelated messages and quoted text when interpreting that name.
        const offer = requested.replyTo ? requested.replyTo.side === 'ink' ? parent?.row : undefined : prior
        if (!attached && !requested.document && offer && offer.epoch === account.epoch) {
          const answer = answerCoverQuestion(requested.text.trim(), offer, now(), requested.novelId, !!requested.replyTo)
          if (answer) {
            if (!await readableSource(studio, owner, offer)) return rejected(unavailable)
            const denied = await studio.access(owner)
            if (denied) return rejected(denied)
            const reply = 'kind' in answer ? await coverDialogue(tx, studio, owner, entry, answer, now()) : answer
            if (!reply) return rejected(outdated)
            return persist(tx, entry, reply)
          }
        }
        const matches = current && (prior.scope === entry.scope || prior.privateQuestion?.kind === 'name')
        const answering = matches && fresh && (!requested.replyTo ||
          requested.replyTo.side === 'ink' && requested.replyTo.turnId === prior.turn.id)
        const question = answering ? prior.imageQuestion : undefined
        const addressed = requested.replyTo?.side === 'ink' ? parent?.row : !requested.replyTo && recentSubject ? prior : undefined
        if (answeringReminder(addressed?.privateQuestion) && (!answering || attached || requested.document)) {
          return persist(tx, entry, { text: '这条提醒还没设置。把时间和事项一起告诉我吧。' })
        }
        if (plan && account.drawing && requested.drawing && !pendingQuestion && !requested.document && !requested.replyTo && !attached && !question && !prior?.targetQuestion && !form) {
          const direction = await steerDrawing(tx, studio, owner, entry, addressedText(requested.text, account.profile!.name), prior, plan, requested.drawing)
          if (direction?.reply) return persist(tx, entry, direction.reply)
          if (direction?.send) return begin(imageReply({ state: 'pending' }), { kind: 'draw', picture: direction.send, plan })
          if (direction?.queued) return { reply: { text: '' } }
        }
        if (requested.drawing) return rejected({ text: '这次修改没能对应到正在画的图，没有重新生成。' })
        const chat = { ...requested, novelId: entry.scope, sessionId: discussed && discussed !== requested.novelId ? undefined : requested.sessionId }
        if (!requested.document && !requested.replyTo && !attached && !addressed?.privateQuestion && !question &&
            !refusesSpending(requested.text) && !withoutWorkspace(requested.text)) {
          const text = addressedText(requested.text, account.profile!.name)
          const sender = account.profile!.name
          if (!pendingQuestion && !form && !old?.deviceClaim) {
            const request = studio.craft && craftRequest(text, fresh ? prior.craftOffer : undefined)
            if (request && studio.craft) {
              const denied = await studio.access(owner)
              if (denied) return rejected(denied)
              const receipt = await studio.craft(owner, request, { turnId: command.id, novelId: chat.novelId, sessionId: chat.sessionId, now: now() })
              entry.scope = receipt.novelId
              entry.noArchive = true
              entry.bookReference = receipt.book
              entry.craftOffer = receipt.offer
              const shelf = request.kind === 'toggle' || request.kind === 'shelf' ? request.shelf : 'style'
              const page = shelf === 'skill' ? 'skills' as const : 'styles' as const
              const changed = request.kind !== 'shelf' && !receipt.offer
              return persist(tx, entry, { ...receipt.reply,
                ...(changed && { settingsChanged: 'library' as const }),
                ...(receipt.novelId && { links: [{ kind: 'settings', page, novelId: receipt.novelId }] }),
              })
            }
            const init = creationRequest(requested.text, sender)
            if (init) {
              if (init.title && (await studio.booksNamed(owner, init.title)).length) {
                return persist(tx, entry, { text: '你的作品里已经有《' + init.title + '》了。要另起书名，还是用原来的作品？' })
              }
              return acceptDraft(tx, owner, entry, initializeDraft(requested.text, sender))
            }
            const previous = fresh && prior.delivery && await readableSource(studio, owner, prior)
              ? prior.delivery.target : fresh && prior.sessionReference
                ? await studio.target(owner, prior.sessionReference.novelId, prior.sessionReference.sessionId) ?? undefined : undefined
            const offered = fresh && prior.resumeOffer && await readableSource(studio, owner, prior)
              ? await resumeOffered(studio, owner, prior, chat, entry, sender) : undefined
            const resume = offered ?? await takeover(studio, owner, chat, entry, sender, previous)
            if (resume) {
              if ('delivery' in resume) return acceptDraft(tx, owner, entry, resume.delivery)
              if (resume.selection) {
                entry.targetQuestion = resume.selection
                entry.scope = resume.selection.novelId
              }
              return persist(tx, entry, resume.reply)
            }
          }
          if (readCreditResetCardCommand(text) === 'use') {
            const denied = await studio.access(owner)
            if (denied) return persist(tx, entry, denied)
            const card = await studio.check(owner, now(), true)
            entry.accountContext = true
            entry.noArchive = true
            entry.readTools = ['account_credits']
            entry.offer = card?.offer
            return persist(tx, entry, card?.reply ?? { text: '暂时没查到卡的状态，这次没用卡。' })
          }
          const undo = deviceUndoRequest(text)
          const recent = account.lastSetting
          const last = recent && recent.at <= now() && now() - recent.at <= 600000 ? recent : undefined
          if (recent && !last) delete account.lastSetting
          const restore = !old?.deviceClaim && undo && !undo.explicit && last && 'account' in last ? last.account : undefined
          if (undo && !restore && (!last || !('device' in last) || last.id !== requested.device?.undoOf)) {
            return persist(tx, entry, { text: '没找到本机刚才改过的设置。' })
          }
          if (!restore && requested.deviceCheck && requested.device && !requested.device.window &&
              !requested.device.outcome && !requested.device.modified && !pendingQuestion && !prior?.targetQuestion &&
              !prior?.imageQuestion && requiresDeviceCheck(text, requested.device)) {
            const claim = deviceClaim(command)
            if (!claim) return rejected(outdated)
            // The preflight and callback bind the exact originating device edit.
            await tx.save({ ...entry, hidden: true, deviceClaim: claim,
              turn: { id: command.id, at: entry.turn.at, reply: { text: '' } } })
            return rejected({ text: '', deviceReady: true })
          }
          if (requested.deviceCheck && !restore) return rejected(notSent)
          if (!restore && requested.device) {
            device = deviceFacts(text, requested.device)
            if (old?.deviceClaim && device) {
              if (undo && requested.device.outcome?.status === 'undone') delete account.lastSetting
              else if (!undo && requested.device.modified) account.lastSetting = { id: command.id, at: now(), device: true }
            }
          }
          const intent = restore ? { undo: restore } : old?.deviceClaim ? undefined : accountIntent(text, fresh ? prior.inquiry : undefined)
          if (intent) {
            // The preimage and the write live in the same private journal.
            personal = await studio.account(owner, intent, now())
            if (personal.readTools?.length) entry.readTools = personal.readTools
            if ('sections' in intent) entry.inquiry = intent
            if (personal.changed) {
              entry.settingsChanged = personal.changed
              if (personal.undo) account.lastSetting = { id: command.id, at: now(), account: personal.undo }
              else delete account.lastSetting
            }
          }
          if (balanceRequest && plan) {
            personal ??= { facts: {} }
            personal.facts.小墨额度 = privateUsage(account.budget, plan, policy, now(), minimumChat)
            entry.privateBalance = true
          }
          if (!personal && !device && !old?.deviceClaim && !requested.deviceCheck) {
            const guide = guideFor(text, chat.novelId)
            if (guide) {
              personal = { facts: guide.facts }
              guideUsed = true
              entry.destinations = guide.links
            }
          }
          if (personal || device) {
            entry.accountContext = entry.noArchive = true
            const links = linksForAccount(entry.inquiry, entry.settingsChanged)
            if (links.length) entry.destinations = links
          }
        }
        if (!attached && !requested.document && !entry.accountContext && !question &&
            !answeringReminder(addressed?.privateQuestion) && (!answering || !prior.privateQuestion || prior.privateQuestion.kind === 'name') &&
            !withoutWorkspace(requested.text) && !refusesSpending(requested.text)) {
          const saved = await authoredDecision(studio, owner, account, addressedText(requested.text, account.profile!.name),
            entry.scope, parent?.row ?? (answering ? prior : undefined))
          if (saved && !('main' in saved)) return persist(tx, entry, saved)
          decision = saved
        }
        const previousTask = !requested.replyTo && prior?.delivery && prior.epoch === account.epoch &&
          prior.version === account.version && !prior.hidden && age >= 0 && age <= 600000 &&
          (prior.phase === 'queued' || prior.phase === 'done') &&
          (!entry.scope || entry.scope === prior.scope) && await readableSource(studio, owner, prior) ? prior : undefined
        if (!decision && !attached && !requested.document && !requested.replyTo && !entry.accountContext && !question &&
            !answeringReminder(addressed?.privateQuestion)) {
          const watch = await taskWatch(tx, studio, owner, chat, addressedText(chat.text, account.profile!.name), entry, previousTask, now())
          if (watch) return persist(tx, entry, watch)
        }
        const parsed = decision ? decision.main : requested.document || entry.accountContext ? chat : attached
          ? requested.image?.revise && !deferImageEdit(chat.text) ? { kind: 'draw' as const, prompt: chat.text,
            shape: attached.width > attached.height * 1.12 ? 'wide' as const : attached.height > attached.width * 1.12 ? 'tall' as const : 'square' as const }
          : chat
          : await address(studio, owner, chat, agenda, now(), question,
            answering && (!requested.replyTo || prior.privateQuestion) ? prior : previousTask)
        if (!('kind' in parsed)) {
          const { targetQuestion, privateQuestion, ...reply } = parsed
          for (const item of agenda.agreements) {
            if (item.kind === 'watch' && item.follow && item.novelId === chat.novelId && reply.text.includes(item.text)) {
              (entry.dependencies ??= []).push({ novelId: item.novelId, sessionId: item.follow.sessionId })
            }
          }
          if (privateQuestion) {
            entry.privateQuestion = privateQuestion
            entry.memoryRevision = contextRevision(account)
          }
          if (targetQuestion) {
            entry.scope = targetQuestion.novelId
            entry.targetQuestion = targetQuestion
          }
          return persist(tx, entry, reply)
        }
        if (parsed.kind === 'clarify') {
          entry.imageQuestion = parsed.question
          return persist(tx, entry, { text: parsed.text })
        }
        if (!attached && !requested.document && parsed.kind === 'chat') {
          const reaction = acknowledge(parent?.row ?? (matches ? prior : undefined), parsed.text)
          if (reaction) return persist(tx, entry, { text: '', reaction })
        }

        if (parsed.kind === 'remember' && (entry.noArchive || privateMemory(parsed.value) || decision?.voice && privateMemory(decision.voice.value))) {
          decision = undefined
          entry.noArchive = true
          action = chat
        } else action = parsed
      }
      const agreementId = action.kind === 'reschedule' || action.kind === 'cancel' ? action.agreementId : undefined
      const original = agreementId ? account.agreements.find(a => a.id === agreementId) : undefined
      const forgotten = action.kind === 'forget' ? noteFor(action, account)?.scope : undefined
      const erasing = action.kind === 'cancel' || action.kind === 'forget'
      const novelId = erasing ? original?.novelId ?? (forgotten?.kind === 'work' ? forgotten.novelId : entry.scope)
        : action.kind === 'reschedule' ? original?.novelId : 'novelId' in action ? action.novelId
          : action.kind === 'remember' && action.scope.kind === 'work' ? action.scope.novelId : entry.scope
      if (!erasing && novelId && novelId !== entry.scope && !await safeRead(() => studio.hasBook(owner, novelId))) return persist(tx, entry, unavailable)
      entry.scope = novelId
      if (['draw', 'choose-book', 'apply-cover', 'search', 'delegate', 'cover'].includes(action.kind)) {
        const denied = await studio.access(owner)
        if (denied) return persist(tx, entry, denied)
      }
      if (action.kind === 'draw') {
        if (account.drawing) return rejected({ text: '刚才那张图还没收到结果。先核对一下，避免重复花费。',
          component: { kind: 'recheck', request: account.drawing.request } })
        const limit = await studio.check(owner, now())
        if (limit) {
          entry.offer = limit.offer
          return persist(tx, entry, limit.reply)
        }
        await submitted()
        const sources = attached ? [uploadPath(command.id), ...(extra ? [uploadPath(command.id, true)] : [])] : undefined
        const picture = newPicture(action, sources)
        prepareDrawing(tx, entry, picture)
        return begin(imageReply({ state: 'pending' }), { kind: 'draw', picture, plan })
      }
      if (action.kind === 'choose-book' || action.kind === 'apply-cover') {
        const reply = await coverDialogue(tx, studio, owner, entry, action, now())
        return reply ? persist(tx, entry, reply) : rejected(outdated)
      }
      if (action.kind === 'forget' && !noteFor(action, account)) return rejected(outdated)
      // A remembered value is also future model input. Honour a private
      // instruction before writing it, even if it came from the name button.
      if (action.kind === 'remember' && localText(action.value)) return rejected(notSent)
      if (action.kind === 'remember' && action.scope.kind === 'personal' && /^(?:我喜欢|我不喜欢)$/u.test(action.label)) {
        action = { ...action, label: preferenceLabel(action.value) ?? action.label }
      }
      const beforeSettings = contextRevision(account)
      const priorNote = noteFor(action, account)
      if (action.kind === 'remember' && action.noteId && action.noteId !== priorNote?.id) return rejected(outdated)
      const revoked = action.kind === 'forget' || action.kind === 'remember' && priorNote?.value !== action.value
        ? priorNote?.scope : undefined
      const voice = decision?.voice
      const oldVoice = voice && noteFor(voice, account)
      const revokedScope = oldVoice && oldVoice.value !== voice?.value ? oldVoice.scope : revoked
      const settingsReply = settings(account, action, now())
      // settings() appends the saved note. A chapter anchor is attached
      // below, so its source key cannot be used to look it up yet.
      const savedItem = action.kind === 'remember' ? account.notes.at(-1) : undefined
      if (voice) {
        settings(account, voice, now())
        recordOrigin(noteFor(voice, account)!, entry)
      }
      const renamed = requested.kind === 'chat' && action.kind === 'profile'
      const savedNote = action.kind === 'remember' ? action : renamed
        ? { scope: { kind: 'personal' as const }, label: '助理昵称' } : undefined
      if (settingsReply) {
        // A nickname or appearance change is still the same conversation.
        // Remembering, correcting or erasing facts fences older model context.
        if (action.kind === 'remember' || action.kind === 'forget') advanceMemory(account, beforeSettings, revokedScope)
        else account.memoryRevision = action.kind === 'adopt' ? account.version : beforeSettings
        if (savedItem) {
          recordOrigin(savedItem, entry, parents[0] ?? (fresh && prior?.scope === entry.scope &&
            /这[里段处个]|刚才|上面|伏笔/u.test(entry.turn.message ?? '') ? prior : undefined))
        }
        if (requested.kind === 'remember' && requested.noteId || requested.kind === 'forget' && requested.manage) {
          entry.hidden = true
          return persist(tx, entry, { text: '', memoryChanged: true })
        }
        if (requested.kind === 'adopt' && account.version !== entry.version) {
          entry.turn.acknowledgement = '嗨，我是你的私人助理' + requested.name + ' 👋，我不只是普通的助理，我可以帮你干很多事情。'
          entry.privateQuestion = { kind: 'name' }
        }
        if (requested.kind === 'profile' || requested.kind === 'silence') entry.hidden = true
        const card = settingsReply.component
        if (card?.kind === 'reminder') await submitted()
        if (card?.kind === 'reminder' || card?.kind === 'watch') {
          const agreement = account.agreements.find(a => a.id === card.agreementId)
          if (agreement?.anchor) entry.followUp = true
          else if (agreement) agreement.anchor = entry.turn.id
        }
        if (action.kind === 'cancel' && original?.anchor) {
          const source = await tx.entry(original.anchor)
          if (source && source.epoch === account.epoch) {
            source.outcome = 'cancelled'
            await tx.save(source)
          }
        }
        if (!savedNote) return persist(tx, entry, settingsReply)
        // Only a message the author actually sent (including the nickname
        // button) gets a model turn. Private settings edits stay local.
        if (!entry.turn.message) {
          entry.hidden = true
          return persist(tx, entry, settingsReply)
        }
        // A private note is a write, not a request to send the manuscript to
        // a provider. Only conversation preferences need a spoken response.
        if (!decision && (savedNote.scope.kind !== 'personal' || (!renamed && !['称呼', '交流偏好'].includes(savedNote.label)))
          || refusesSpending(entry.turn.message)) return persist(tx, entry, { text: '', reaction: '✅' })
        action = { kind: 'chat', text: entry.turn.message, novelId }
      }
      if (action.kind === 'search' || action.kind === 'cover' || action.kind === 'delegate') return prepareDelivery(tx, owner, entry, action)
      if (action.kind !== 'chat') return rejected(outdated)
      // A preference was already written in this transaction. Even if a
      // model response cannot fit, keep the command id with that write.
      const decline = (reply: InkReply) => savedNote || entry.settingsChanged
        ? persist(tx, entry, { text: '', reaction: '✅', ...(entry.settingsChanged && { settingsChanged: entry.settingsChanged }) }) : rejected(reply)
      if (!plan) return decline(notSent)
      const moment = now()
      const available = dialogueCapacity(account.budget, plan, policy, moment)
      if (!available.free) return decline(limitReply(plan, account.profile!.name, available.next))
      const question = !entry.accountContext && !savedNote && !attached && !action.document && (!withoutWorkspace(action.text) || quotedLocation(action.text))
        ? addressedText(action.text, account.profile!.name) : ''
      const previous = fresh && !quote && bookTurn?.context ? bookTurn.library : undefined
      if (previous && bookTurn && pageRequest(question) && !await readableSource(studio, owner, bookTurn)) return rejected(outdated)
      // A follow-up like “这是我自己在墨域写的，你能看到吗” can refer
      // to an earlier, unpunctuated search, including on pre-upgrade turns.
      // Only reuse the author's book name; never an assistant guess or command.
      const clarify = fresh && !quote && bookTurn?.context && question && accountClarification(question)
        && !titleLookup(question) && !/任务|会话|资料|章节|设定|角色|附件|哪些|几本|所有|全部/u.test(question)
      const named = clarify && bookTurn?.turn.message ? titleLookup(addressedText(bookTurn.turn.message, account.profile!.name)) : undefined
      const { single: subject, id: bound, ambiguous } = referredWork(fresh && !quote ? bookTurn : undefined)
      const referring = /^(?:请你?|帮我|给我|麻烦你)?(?:读读|看下|看一下|看看|查一下|读一下|梳理|总结)?(?:这本(?:书|小说)|那本(?:书|小说)|这部作品|它)(?:的|里|第|最新|上次|有|写|呢|怎么样|进度|最近)/u.test(question)
      const resume = referring && bound
      if (referring && ambiguous) return persist(tx, entry, { text: '你指的是哪本书？告诉我完整书名吧。' })
      if ((clarify || resume) && bookTurn && !await readableSource(studio, owner, bookTurn)) return rejected(outdated)
      const query: ReturnType<typeof libraryRequest> = clarify && (subject || named)
        ? { page: 1, titles: subject?.titles ?? [named!.title], titleIds: subject?.titleIds, books: true }
        : question ? libraryRequest(question, resume || novelId, resume && resume !== novelId ? undefined : action.sessionId, previous) : undefined
      if (query?.missing === 'session') return persist(tx, entry, { text: '想看哪个会话的进度？告诉我会话名吧。' })
      if (query?.missing === 'book') return persist(tx, entry, { text: '想看哪部作品？告诉我书名吧。' })
      const page = query && await safeRead(() => studio.library(owner, query))
      if (query && page) {
        if (page.restricted) return persist(tx, entry, { text: page.restricted, links: [{ kind: 'settings', page: 'permissions' }] })
        if (page.changed) return rejected(outdated)
        bindLibrary(entry, query, page)
      }
      const focus = !page && question ? readingRequest(addressedReading(question), resume || novelId, action.zone ?? 'Asia/Shanghai', moment) : undefined
      if (focus?.ask) return persist(tx, entry, { text: focus.ask })
      const reference = focus?.chapter ? await safeRead(() => studio.excerpt(owner, focus.book, focus.chapter!)) : undefined
      if (focus?.chapter && !reference) return persist(tx, entry, { text: '没找到对应的章节。把作品名和章节告诉我吧。' })
      if (reference && 'problem' in reference) return persist(tx, entry, { text: reference.problem })
      if (reference?.readTools?.length) entry.readTools = [...new Set([...(entry.readTools ?? []), ...reference.readTools])]
      if (reference && parents.some(parent => parent.scope && parent.scope !== reference.novelId)) {
        return persist(tx, entry, { text: '引用的消息和原文属于不同作品。想先看哪一本？' })
      }
      const scope = entry.accountContext ? undefined : page ? page.passage?.novelId ?? page.link?.novelId ?? page.book?.novelId ?? page.novelId
        : reference?.novelId ?? novelId
      entry.scope = scope
      if (focus?.chapter?.titleOnly && reference) {
        const refs = entry.dependencies ??= []
        refs.push({ novelId: reference.novelId, chapterId: reference.chapterId, savedAt: reference.savedAt })
        return persist(tx, entry, { text: reference.chapterTitle ? '这一章叫「' + reference.chapterTitle + '」。' : '这一章还没有标题。' })
      }
      const privateOnly = entry.accountContext || query?.titleOnly || withoutWorkspace(action.text)
      const temporary = privateOnly || entry.noArchive
      const sessionOnly = query?.title || query?.session
      const recent = temporary || sessionOnly ? [] : await tx.recent(20)
      const candidates = recent.filter(row => recallable(account, row, scope))
      if (temporary) entry.noArchive = true
      if (!savedNote && !quote && /(?:刚才|刚刚|上次|最近|之前).{0,24}(?:交办|交给|委托|发给|派给|哪个会话)|(?:交给|发给)了?哪[一个]/u.test(action.text)) {
        const job = candidates.filter(row => row.delivery && row.turn.reply.component?.kind === 'task').at(-1)
        if (job) {
          const original = await sourceFor(tx, studio, owner, { turnId: job.turn.id, side: 'user' })
          if (original) {
            quote = original.quote
            quoteSource = { turnId: job.turn.id, side: 'user' }
            parents.push(original.row)
          }
        }
      }
      // A second message may refine an unfinished thought. Only include
      // same-scope, readable user text, never a pending placeholder as an answer.
      // Delayed answers render on their own row. Join their reactions back
      // onto the author/answer pair for context, never in persisted history.
      const late = new Map(candidates.filter(row => row.turn.resultOf).map(row => [row.turn.id, row]))
      const history = await contextFor(studio, owner, candidates.filter(row =>
        row.phase === 'done' ? row.context : row.phase === 'pending' && row.turn.message &&
          row.memoryRevision === contextRevision(account) && !row.turn.image).map(row => {
          const tail = row.answeredBy ? late.get(row.answeredBy) : undefined
          const ink = tail?.turn.reactions?.ink
          return ink && tail.turn.resultOf === row.turn.id
            ? { ...row, turn: { ...row.turn, reactions: { ...row.turn.reactions, ink } } } : row
        }))
      inheritAccess(entry, [...parents, ...history])
      if (reference) {
        const { novelId, chapterId, savedAt, novelTitle: title } = reference
        const refs = entry.dependencies ??= []
        if (!refs.some(r => 'chapterId' in r && r.chapterId === chapterId && r.savedAt === savedAt)) {
          refs.push({ novelId, chapterId, savedAt })
        }
        entry.passage = { novelId, chapterId, savedAt, title, chapterTitle: reference.chapterTitle }
      }
      const invite = !query && !page && !reference && !quote && !savedNote && !account.drawing && !account.coverQuestionId &&
        !account.reminderQuestionId && !privateOnly && canOfferHelp(question, recent, moment)
      if (invite) entry.offeredHelp = true
      if (question && !temporary && !query && !page && !reference && !quote && !savedNote && !action.document && !attached) entry.chatBubbles = true
      let recall: ChatRetry['recall']
      const recalled = !temporary && !sessionOnly && !quote && !reference && !page && question && referringToPast(question)
        ? await recoverConversation(tx, studio, owner, entry, scope, question, history, false,
          (rows, terms) => { recall = { ids: rows.map(row => row.turn.id), terms } }) : undefined
      const facts = entry.accountContext ? { ...personal?.facts, ...(device && { 当前设备的创作区设置: device }) } : recalled ?? page?.facts
      const activeNotes = temporary ? [] : await relevantNotes(studio, owner, account.notes, action.text, sessionOnly ? undefined : scope)
      includeNoteSources(entry, activeNotes)
      const event: ChatRetry['event'] = savedNote ? { saved: savedNote.scope.kind, label: savedNote.label }
        : invite ? { idle: true } : fresh && prior?.privateQuestion?.kind === 'name' ? { introducing: true } : undefined
      const withQuote = !privateOnly || entry.accountContext
      const messages = conversationContext(account.profile!, action.text, activeNotes, history,
        reference?.text, withQuote ? quote : undefined, action.document, event, facts, action.surface)
      const tools = !temporary && !quote && !reference && (!sessionOnly || query?.taskHistory) && !invite && !recalled ? lookupTools(question) : undefined
      entry.memoryRevision = contextRevision(account)
      if (entry.turn.message) {
        entry.chatRetry = {
          attempt: command.id, surface: action.surface, document: action.document, event, device, guide: guideUsed, scope,
          ...(action.text !== entry.turn.message && { question: action.text }),
          history: history.map(row => ({ id: row.turn.id, ...(row.phase === 'pending' && { pending: true as const }) })),
          notes: activeNotes.map(note => note.id), quote: withQuote ? quoteSource : undefined, recall,
          page: page ? entry.library ?? query : undefined, pageHash: page && readDigest(page.facts),
          chapter: reference ? focus?.chapter : undefined,
          ...(tools?.length && { lookup: true }),
        }
      }
      const tariff = await model.current()
      if (!tariff) return begin({ ...notSent, failure: 'unavailable' })
      const draft = fit(messages, tariff, available.free, attached?.bytes, tools)
      if (!draft) return decline({ text: '这次要看的内容有点多。可以先发最想聊的那一段，或稍后再试。' })
      if (draft.tools?.some(tool => tool.function.name === 'ink_studio') && !action.document && !entry.accountContext) {
        entry.studioFocus = { novelId: scope, ...(scope && scope === action.novelId && { sessionId: action.sessionId }) }
      }
      if ((entry.inquiry || entry.privateBalance) && personal) draft.studioFigures = personal.facts
      const held = reserve(account.budget, { request: command.id, epoch: command.epoch, version: entry.memoryRevision, started: moment,
        plan, cap: available.cap, minimum: minimumChat, ceiling: draft.ceiling, pool: available.pool, tariff }, policy)
      if (!held) return begin(notSent)
      if (reference) {
        entry.work = /核对|检查|对照|矛盾|泄底|暴露/u.test(action.text) ? 'checking' : 'reading'
        entry.turn.acknowledgement = entry.work === 'checking' ? '我看看原文里是怎么写的。' : focus?.chapter?.index ? '我翻一下这一章。' : '我翻一下最近那段。'
      } else if (/^(?:请)?(?:帮我)?(?:整理成表|列个表|做个表|整理一下.{1,26}线索)/u.test(action.text)) {
        entry.work = 'organizing'
        entry.turn.acknowledgement = '我来整理一下。'
      }
      // Match the exact readable turn used in conversationContext. Keep it transient, outside the receipt and draft.
      return begin(verifying, { kind: 'chat', draft, request: command.id, previous: history.at(-1)?.turn.message?.slice(-200) })
    })
  }

  async function safeToSend(owner: string, command: Pick<InkCommand, 'id' | 'epoch'>, job: Job) {
    return store.control(owner, async tx => {
      const entry = await tx.entry(command.id)
      const account = tx.account
      if (!entry || entry.phase !== 'pending' || account.epoch !== command.epoch || !account.profile) return false
      if (entry.scope && !(job.kind === 'submit' && job.delivery.initialize && entry.delivery?.initialize) &&
          !await studio.hasBook(owner, entry.scope)) return false
      if (entry.turn.replyTo && !await sourceFor(tx, studio, owner, entry.turn.replyTo)) return false
      if (entry.dependencies && !await readableSource(studio, owner, entry)) return false
      if (job.kind === 'chat') {
        if (entry.readTools && !await studio.accountAllowed(owner, entry.readTools)) return false
        const hold = reservationFor(account, job.request)?.hold
        const current = await model.current()
        if (hold?.request !== job.request || (hold.turnId ?? job.request) !== command.id || hold.version !== contextRevision(account) || hold.plan !== await studio.plan(owner)
          || !current || !isDeepStrictEqual(current, hold.tariff) || hold.phase !== 'prepared') return false
        hold.phase = 'dispatched'
        hold.dispatchedAt = now()
      }
      if (job.kind === 'draw') {
        const plan = await studio.plan(owner)
        const active = account.drawing
        if (!active?.preparing || active.request !== command.id || active.operation !== job.picture.operation ||
            !plan || (job.plan && job.plan !== plan) || dialogueCapacity(account.budget, plan, policy, now()).free <= 0) return false
        delete active.preparing
        return true
      }
      if (job.kind === 'submit') {
        const d = job.delivery
        const plan = await studio.plan(owner)
        return !!plan && dialogueCapacity(account.budget, plan, policy, now()).free > 0
          && (d.newSession ? entry.scope === d.target.novelId : !!await studio.target(owner, d.target.novelId, d.target.sessionId))
      }
      return true
    })
  }

  // Record the provider's one receipt before settlement. A failed ledger
  // transaction can be retried from stored facts without another model call.
  function hasNotebook(tx: ControlJournal): tx is Journal {
    return 'notes' in tx.account
  }

  async function settleKnown(owner: string, request: string, next?: Next, previous?: string): Promise<InkReply> {
    const transaction = next ? store.locked.bind(store) : store.control.bind(store)
    const result = await transaction<InkReply | Chat>(owner, async (tx: ControlJournal) => {
      const { account } = tx
      const row = reservationFor(account, request)
      const entry = await tx.entry(row?.hold.turnId ?? request)
      if (!row || row.slot.proof?.request !== request) return entry?.turn.reply ?? outdated
      const { hold, budget, slot } = row
      const proof = row.slot.proof
      // Status polling must not race the request that is assembling a read.
      // After a crash settle only its known cost, never replay the operation.
      if (proof.continuing && !next && now() - proof.receivedAt < 120_000) return verifying
      const debit = proof.refundedQuota ? { price: 0, hold } : settle(budget, request, proof.usage, proof.receivedAt)
      if (proof.refundedQuota) release(budget, request)
      await tx.charge({ request, receipt: proof.receipt, price: debit.price, card: debit.hold.tariff, usage: proof.usage, at: proof.receivedAt,
        ...(hold.disputed && { disputed: hold.disputed }), ...(hold.gateway && { gatewayId: hold.gateway.id }), ...(proof.refundedQuota && { refundedQuota: proof.refundedQuota }) })
      delete slot.proof
      if (!entry || account.epoch !== debit.hold.epoch) return outdated
      const valid = (entry.observation || entry.feedback ? account.version : contextRevision(account)) === debit.hold.version && (!entry.scope || await studio.hasBook(owner, entry.scope))
        && (!entry.readTools || await studio.accountAllowed(owner, entry.readTools))
        && (!entry.dependencies || Boolean(await readableSource(studio, owner, entry.observation ? { ...entry, hidden: false } : entry)))
      if (entry.feedback) {
        await finishFeedback(tx, owner, studio, entry, valid, policy, now())
        return entry.turn.reply
      }
      if (entry.observation) {
        const plan = valid && await studio.plan(owner)
        const visible = plan && dialogueCapacity(account.budget, plan, policy, now()).free > 0
          ? await observationReply(studio, owner, entry.observation, entry.accepted) : undefined
        const { watchId, ...message } = visible ?? { text: '' }
        if (visible) entry.turn.at = new Date(now()).toISOString()
        if (watchId && account.agreements.some(w => w.id === watchId && w.kind === 'watch' && w.novelId === entry.scope)) {
          entry.watchId = watchId
          entry.notification = 'result'
        }
        entry.hidden = !visible
        entry.phase = 'done'
        entry.turn.reply = message
        delete entry.accepted
        await publish(tx, entry, now())
        return entry.turn.reply
      }
      // A completed first provider call (including a tool request) is
      // never replayable. Only a verified refund can release that attempt.
      const retried = entry.chatRetry?.retried
      if (valid && proof.refundedQuota && entry.chatRetry?.attempt === request) {
        entry.phase = 'done'
        delete entry.accepted
        entry.turn.reply = entry.settingsChanged ? { ...notSent, settingsChanged: entry.settingsChanged } : notSent
        await tx.save(entry)
        return entry.turn.reply
      }
      if (next && hasNotebook(tx) && valid && proof.continuing && !hold.disputed && !proof.refundedQuota &&
          hold.phase === 'dispatched' && entry.phase === 'pending' &&
          await studio.plan(owner) === hold.plan && !await studio.access(owner)) {
        const started = now()
        const available = dialogueCapacity(account.budget, hold.plan, policy, started)
        const draft = await continueLookup(tx, studio, owner, entry, next.draft, next.calls, available.free, now())
        if (draft && isDeepStrictEqual(hold.tariff, draft.tariff)) {
          const id = randomUUID()
          if (reserve(account.budget, { request: id, turnId: entry.turn.id, epoch: account.epoch, version: hold.version,
            started, plan: hold.plan, cap: available.cap, minimum: minimumChat, pool: available.pool,
            ceiling: draft.ceiling, tariff: hold.tariff }, policy)) {
            await tx.issue(id)
            rememberLookup(entry, id, next.calls, draft)
            entry.work = 'reading'
            delete entry.accepted
            await tx.save(entry)
            return { kind: 'chat', request: id, draft }
          }
        }
      }
      delete entry.chatRetry
      const generated = valid && entry.accepted ? inkPresentation(entry.accepted).text : ''
      const answer = publicModelAnswer(addressedText(entry.turn.message ?? '', account.profile?.name ?? ''), generated, account.profile?.name, previous)
      const text = entry.studioOffer && answer ? proposalText(entry.studioOffer, answer) : answer
      entry.context = Boolean(text) && !entry.accountContext
      entry.phase = 'done'
      delete entry.studioFocus
      if (!text || entry.studioOffer && entry.studioOffer.deadline <= now()) delete entry.studioOffer
      const offer = !retried && entry.offeredHelp && !entry.studioOffer ? separateOffer(text) : undefined
      if (!offer) delete entry.offeredHelp
      const main = offer?.first ?? text
      const [first, ...rest] = !retried && !offer && entry.chatBubbles && !entry.studioOffer && !entry.readTools && !entry.passage && !entry.bookReference && !entry.sessionReference
        ? conversationalParts(entry.turn.message ?? '', main) : [main]
      entry.turn.reply = text ? { text: first } : unanswered
      if (entry.studioOffer) entry.turn.reply.component = { kind: 'studio', label: offerLabel(entry.studioOffer) }
      if (entry.destinations?.length && text) entry.turn.reply.links = entry.destinations
      if (entry.settingsChanged) entry.turn.reply = { ...entry.turn.reply, settingsChanged: entry.settingsChanged }
      if (entry.context && entry.passage && !entry.turn.reply.component) {
        const { title, novelId, chapterId } = entry.passage
        entry.turn.reply.component = { kind: 'passage', title, novelId, chapterId, quote: '' }
      }
      if (entry.context && entry.bookReference && !entry.sessionReference && !entry.turn.reply.component) {
        entry.turn.reply.component = { kind: 'book', ...entry.bookReference }
      }
      if (entry.context && entry.sessionReference && !entry.turn.reply.component) {
        entry.turn.reply.component = { kind: 'session', ...entry.sessionReference }
      }
      delete entry.accepted
      await publish(tx, entry, retried ? undefined : now())
      if (offer && !entry.answeredBy) rest.push(offer.next)
      for (const part of rest) await followUp(tx, entry, { text: part }, now(), null, delivered(account))
      return entry.turn.reply
    })
    if (!('kind' in result)) return result
    // Make the next call available only after this transaction commits.
    if (next) next.job = result
    return verifying
  }

  async function reconcileModel(owner: string, request: string, receipt: ModelReceipt, next?: Next, figures?: Draft['studioFigures'], previous?: string): Promise<InkReply> {
    const disputed = await store.control(owner, async tx => {
      const { account } = tx
      const row = reservationFor(account, request)
      if (!row) return
      const { hold, slot } = row
      if (slot.proof) {
        if (slot.proof.receipt !== receipt.receipt || !isDeepStrictEqual(slot.proof.usage, receipt.usage)) {
          throw Error('Conflicting assistant receipt')
        }
        return
      }
      if (!receipt.receipt.trim() || receipt.receipt.length > 256) throw Error('Missing assistant receipt')
      const entry = await tx.entry(hold.turnId ?? request)
      const usage = metering.parse(receipt.usage)
      let valid = false
      try { valid = cost(hold.tariff, usage) <= hold.ceiling } catch { /* invalid metering is not a debit */ }
      if (!valid) {
        hold.disputed ??= { receipt: receipt.receipt, usage, receivedAt: now() }
        hold.phase = 'unresolved'
        return true
      }
      slot.proof = { request, receipt: receipt.receipt, usage, receivedAt: now(), ...(next && { continuing: true }) }
      if (entry && entry.epoch === account.epoch) {
        entry.accepted = receipt.calls?.length ? '' : dialogueCopy(receipt.answer, figures)
        if (entry.accepted && figures?.创作区额度 && entry.readTools?.includes('account_credits')) entry.verifiedReward = true
        await tx.save(entry)
      }
    })
    return disputed ? mark(owner, request, verifying, true) : settleKnown(owner, request, next, previous)
  }

  async function mark(owner: string, request: string, outcome: InkReply, unknown = false, offer?: CardOffer) {
    return store.control(owner, async tx => {
      const row = reservationFor(tx.account, request)
      const entry = await tx.entry(row?.hold.turnId ?? request)
      if (row && !row.slot.proof) {
        if (unknown) row.hold.phase = 'unresolved'
        else release(row.budget, request)
      }
      if (tx.account.drawing?.request === request) await settleDrawing(tx, request, !unknown, false, now())
      if (!entry) return outdated
      if (entry.chatRetry && entry.chatRetry.attempt !== request) return entry.turn.reply
      if (entry.phase !== 'pending' && !(entry.phase === 'unknown' && entry.redemption && !unknown)) return entry.turn.reply
      if (!unknown && entry.withdrawing) {
        const original = await tx.entry(entry.withdrawing)
        if (original?.phase === 'cancel-pending') {
          original.phase = 'queued'
          await tx.save(original)
        }
      }
      entry.phase = unknown ? 'unknown' : 'done'
      if (!unknown && entry.delivery?.newSession) {
        if (entry.delivery.initialize) delete entry.scope
        delete entry.delivery
        delete entry.approvedOrder
      }
      entry.offer = offer
      entry.turn.reply = entry.settingsChanged ? { ...outcome, settingsChanged: entry.settingsChanged } : outcome
      await publish(tx, entry, now())
      return entry.turn.reply
    })
  }

  async function taskResult(owner: string, request: string, delivery: Delivery, observation: StudioState, parent?: string, fromPoll = false) {
    const status = typeof observation === 'string' ? observation : observation.kind
    const waiting = status === 'approval' || status === 'question'
    const key = typeof observation === 'string' ? status : observation.key
    const proof = ['attention', 'done'].includes(status) ? await safeRead(() => studio.result(owner, delivery)) : null
    return store.control(owner, async tx => {
      const entry = await tx.entry(request)
      if (!entry) return outdated
      const original = parent ? await tx.entry(parent) : entry
      if (!original || original.delivery?.queueId !== delivery.queueId) return outdated
      if (!parent && original.phase === 'cancel-pending') return replay(owner, original)
      if (original.phase === 'done' || parent && entry.phase === 'done') return replay(owner, entry)
      if (fromPoll && status === 'queued' && original.turn.reply.component?.kind === 'task'
        && original.turn.reply.component.status === 'running') return replay(owner, entry)
      const answer = delivery.newSession && (status === 'pending' || status === 'uncreated') ||
        await studio.target(owner, delivery.target.novelId, delivery.target.sessionId)
        ? report(delivery, status, proof) : unavailable
      if (status === 'uncreated' && delivery.newSession) {
        delete original.delivery
        delete original.approvedOrder
        if (delivery.initialize) delete original.scope
      }
      const last = original.turn.reply.component
      if (answer.component?.kind === 'task' && (last?.kind !== 'task' || last.status !== answer.component.status ||
          waiting && original.approvalKey !== key || !fromPoll)) {
        const { novelId, sessionId } = delivery.target
        tx.studioChanged?.({ novelId, sessionId, ...((delivery.initialize || status === 'done') && { library: true }) })
      }
      original.turn.reply = answer
      if (waiting && answer.component?.kind === 'task') {
        // A request for input is a live checkpoint. Deliver it once and
        // continue observing the same run, without another submission.
        if (original.approvalKey !== key || !original.approvalId) {
          original.approvalId = await followUp(tx, original, answer, now(), 'user', delivered(tx.account), 'attention')
          original.approvalKey = key
        }
        original.answeredBy = original.approvalId
      } else if (original.approvalId) {
        delete original.approvalId
        delete original.approvalKey
        delete original.answeredBy
      }
      // A steering note follows the same run as the original task and must
      // not produce a second completion alert for that result.
      if (status === 'done' && answer.component?.kind === 'task' && !delivery.targetRunId &&
          delivery.mode === 'delegate' && !parent) original.notification = 'result'
      original.phase = status === 'pending' ? 'unknown' : status === 'queued' || status === 'running' || waiting ? 'queued' : 'done'
      if (parent) await tx.save(original)
      else await publish(tx, original, now())
      if (parent) {
        entry.phase = 'done'
        entry.turn.reply = status === 'withdrawn' ? answer : status === 'pending' ? verifying : { text: '没能撤回，请看原会话的最新状态。' }
        await publish(tx, entry, now())
      }
      return entry.turn.reply
    })
  }

  async function receivePicture(owner: string, request: string, state: ArtState, live = false): Promise<{ reply: InkReply; next?: PictureJob }> {
    const gate = state.state === 'credits' ? await studio.check(owner, now()) : null
    return store.control(owner, async tx => {
      const entry = await tx.entry(request)
      if (!entry?.picture || tx.account.epoch !== entry.epoch) {
        await settleDrawing(tx, request, state.state !== 'pending', false, now())
        return { reply: outdated }
      }
      if (entry.phase === 'done' || entry.waitingForPicture) return { reply: entry.turn.reply }
      if (state.state === 'ready') {
        if (!validPreview(state.asset)) return { reply: entry.turn.reply }
        entry.picture.asset = state.asset
      }
      if (gate?.offer) entry.offer = gate.offer
      entry.turn.reply = gate?.reply ?? imageReply(state)
      entry.phase = state.state === 'pending' ? 'unknown' : 'done'
      // Keep an already purchased original on its own turn. A newer brief
      // should not receive the old image as the answer to the change.
      const active = tx.account.drawing
      const replaced = active?.request === request && active.replacement && state.state === 'ready'
      await publish(tx, entry, replaced ? undefined : now())
      const next = await settleDrawing(tx, request, entry.phase === 'done', live && state.state === 'ready', now())
      return { reply: entry.turn.reply, next }
    })
  }

  async function dispatchDrawing(owner: string, first: PictureJob) {
    let job: PictureJob = first
    let original: InkReply | undefined
    for (;;) {
      const { id, picture } = job
      let attempted = false
      try {
        const denied = await studio.access(owner)
        if (denied) {
          const reply = await mark(owner, id, denied)
          return original ?? reply
        }
        const blocked = await studio.check(owner, now())
        if (blocked) {
          const reply = await mark(owner, id, blocked.reply, false, blocked.offer)
          return original ?? reply
        }
        // Claim immediately before the one irreversible send. A change made
        // while checking access can replace the first brief at no extra cost.
        if (!await safeToSend(owner, job, { kind: 'draw', picture, plan: job.plan })) {
          const reply = await mark(owner, id, notSent)
          return original ?? reply
        }
        attempted = true
        const result = await receivePicture(owner, id, await pictures.draw(owner, picture), true)
        original ??= result.reply
        if (!result.next) return original
        job = result.next
      } catch {
        const reply = await mark(owner, id, attempted ? verifying : notSent, attempted)
        return original ?? reply
      }
    }
  }


  // Called by the indexed background consumer. No contact with the model,
  // neither when a process died before sending nor after a lost response.
  async function review(owner: string, only?: string) {
    const { proofs, erased, lookups } = await store.control(owner, async tx => {
      const lookups: NonNullable<ReturnType<typeof claimReceipt>>[] = []
      const proofs: string[] = []
      for (const { budget, hold, slot } of [tx.account, tx.account.platform].flatMap(reservations)) {
        if (only && (hold.turnId ?? hold.request) !== only) continue
        if (slot.proof?.request === hold.request) { proofs.push(hold.request); continue }
        if (now() - (hold.dispatchedAt ?? hold.started) < 120_000) continue
        if (hold.phase === 'dispatched') hold.phase = 'unresolved'
        const query = claimReceipt(hold, now())
        if (query) lookups.push(query)
        const entry = await tx.entry(hold.turnId ?? hold.request)
        const unsent = hold.phase === 'prepared'
        if (unsent) release(budget, hold.request)
        else hold.phase = 'unresolved'
        if (entry && entry.epoch === tx.account.epoch && entry.phase === 'pending') {
          entry.phase = unsent ? 'done' : 'unknown'
          const reply = unsent ? notSent : verifying
          entry.turn.reply = entry.settingsChanged ? { ...reply, settingsChanged: entry.settingsChanged } : reply
          await publish(tx, entry, now())
        }
      }
      const image = tx.account.drawing?.request
      return { proofs, lookups, erased: image && !await tx.entry(image) ? image : undefined }
    })
    for (const request of proofs) await settleKnown(owner, request)
    for (const query of lookups) {
      if (await recoverOriginal(store, model, owner, query, now)) await settleKnown(owner, query.request)
    }
    if (!only && erased) await status(owner, erased)
  }

  async function dispatchChat(owner: string, command: Pick<InkCommand, 'id' | 'epoch'>, initial: Chat): Promise<InkReply> {
    let job = initial
    let attempted = false
    try {
      for (;;) {
        const { request } = job
        let post = await model.prepare(job.draft)
        if (!post || !await safeToSend(owner, command, job)) return await mark(owner, request, notSent)
        let receipt: ModelReceipt
        for (let i = 0; ; i++) {
          attempted = true
          try { receipt = await post(onResponse(store, owner, request)); break }
          catch (error) {
            if (!(error instanceof ProviderRefusal)) throw error
            attempted = false
            const omit = error.unsupportedTools && job.draft.tools?.length && request === initial.request &&
              !job.draft.messages.some(message => message.role === 'tool')
            if (i || (!error.retryMs && !omit)) return await mark(owner, request, { ...notSent, failure: 'refused' })
            const retry = await store.control(owner, async tx => {
              const row = reservationFor(tx.account, request)
              if (!row || row.hold.phase !== 'dispatched' || row.slot.proof || row.hold.gateway) return false
              const { hold } = row
              hold.phase = 'prepared'
              delete hold.dispatchedAt
              return true
            })
            if (!retry) return verifying
            if (omit) {
              job = { ...job, draft: { ...job.draft, tools: undefined } }
              post = await model.prepare(job.draft)
              if (!post) return await mark(owner, request, notSent)
            } else await new Promise(resolve => setTimeout(resolve, error.retryMs))
            if (!await safeToSend(owner, command, job)) return await mark(owner, request, notSent)
          }
        }
        const next: Next | undefined = receipt.calls?.length && job.draft.tools?.length
          ? { draft: job.draft, calls: receipt.calls } : undefined
        // Only local idempotent persistence may be retried here.
        const figures = job.draft.studioFigures
        const reply = await safeRead(() => reconcileModel(owner, request, receipt, next, figures, initial.previous))
        if (!next?.job) return reply
        attempted = false
        job = next.job
      }
    } catch {
      return mark(owner, job.request, attempted ? verifying : notSent, attempted)
    }
  }

  async function execute(owner: string, input: unknown): Promise<InkReply> {
    const command = inkCommand.parse(input)
    const { outstanding, erased } = await store.control(owner, async tx => {
      const drawing = tx.account.drawing?.request
      const check = drawing && command.epoch === tx.account.epoch && (command.action.kind === 'chat' || command.action.kind === 'draw')
      const outstanding = reservations(tx.account).find(({ slot }) => slot.proof && !slot.proof.continuing)?.slot.proof?.request
        ?? tx.account.proof?.request
      return { outstanding, erased: check && !await tx.entry(drawing) ? drawing : undefined }
    })
    if (erased) {
      // Only inspect a prior receipt. A reset never triggers another draw.
      try { await status(owner, erased) } catch { /* keep the reservation */ }
    }
    let failedReceipt: string | undefined
    if (outstanding && ['chat', 'remember', 'search', 'cover', 'draw', 'delegate', 'studioConfirm'].includes(command.action.kind)) {
      // start() rechecks the hold under the same account lock before allowing
      // new spend. A ledger outage must not prevent locally revoking consent.
      try { await settleKnown(owner, outstanding) } catch { failedReceipt = outstanding }
    }
    const { job, reply } = await start(owner, command, failedReceipt)
    if (!job) return reply
    if (job.kind === 'chat') return dispatchChat(owner, command, job)
    if (job.kind === 'draw') return dispatchDrawing(owner, { id: command.id, epoch: command.epoch, picture: job.picture, plan: job.plan })
    let attempted = false
    try {
      if (!await safeToSend(owner, command, job)) return await mark(owner, command.id, notSent)
      if (job.kind === 'submit' || job.kind === 'redeem') {
        const denied = await studio.access(owner)
        if (denied) return await mark(owner, command.id, denied)
      }
      if (job.kind === 'redeem') {
        attempted = true
        const result = await studio.redeem(owner, command.id, job.offer)
        return await mark(owner, command.id, result === 'used'
          ? usedCard : { text: '卡片或用量刚刚有变化。我没再用卡，先看看最新情况吧。' })
      }
      if (job.kind === 'submit' || job.kind === 'withdraw') {
        const { delivery } = job
        if (job.kind === 'submit') {
          const blocked = await studio.check(owner, now())
          if (blocked) return await mark(owner, command.id, blocked.reply, false, blocked.offer)
        }
        attempted = true
        const status = job.kind === 'submit' ? await studio.send(owner, delivery, command.id) : await studio.withdraw(owner, delivery)
        return await taskResult(owner, command.id, delivery, status, job.parent)
      }
      return await mark(owner, command.id, notSent)
    } catch {
      // An unacknowledged dispatch is not proof of failure. Never resend,
      // substitute a different route or refund an unresolved provider call.
      return mark(owner, command.id, attempted ? verifying : notSent, attempted)
    }
  }

  async function retry(owner: string, input: unknown): Promise<InkReply> {
    const { epoch, request, attempt = request } = inkRetry.parse(input)
    const command = { id: request, epoch }
    const plan = await store.locked<Planned>(owner, async tx => {
      const { account } = tx
      const entry = await tx.entry(request)
      const stale = { ...notSent, failure: 'stale' as const }
      if (!account.profile || account.epoch !== epoch || entry?.epoch !== epoch || entry.hidden) return rejected(stale)
      // A lost HTTP response, a double click and a second device all refer
      // to the same failure. Only that failure can be consumed here.
      if (entry.phase !== 'done' || entry.turn.reply.delivery !== 'not-sent' ||
          !entry.chatRetry || entry.chatRetry.attempt !== attempt) return rejected(await replay(owner, entry))
      if (entry.delivery || entry.picture || entry.redemption || entry.withdrawing || entry.observation ||
          entry.feedback || entry.accepted !== undefined || entry.answeredBy || entry.replySequence ||
          entry.studioOffer && entry.studioOffer.deadline <= now() || entry.memoryRevision !== contextRevision(account)) return rejected(stale)
      if (reservations(account).some(({ hold, slot }) => (hold.turnId ?? hold.request) === request || slot.proof)) {
        return rejected({ ...verifying, failure: 'unknown' })
      }
      const subscription = await studio.plan(owner)
      const tariff = await model.current()
      if (!subscription || !tariff) return rejected({ ...notSent, failure: 'unavailable' })
      deferUnknown(account)
      const started = now()
      const available = dialogueCapacity(account.budget, subscription, policy, started)
      if (!available.free) return rejected(available.awaitingReceipt ? { ...verifying, failure: 'unknown' }
        : { ...limitReply(subscription, account.profile.name, available.next), failure: 'quota' })
      const balance = entry.privateBalance ? privateUsage(account.budget, subscription, policy, started, minimumChat) : undefined
      const rebuilt = await rebuildChat(tx, studio, owner, entry, tariff, available.free, started, balance)
      if (!rebuilt) return rejected(stale)
      const id = randomUUID()
      if (!reserve(account.budget, { request: id, turnId: request, epoch, version: contextRevision(account), started,
        plan: subscription, cap: available.cap, minimum: minimumChat, ceiling: rebuilt.draft.ceiling,
        pool: available.pool, tariff }, policy)) return rejected({ ...notSent, failure: 'quota' })
      // Keep the original row, timestamp and command fingerprint. A distinct
      // receipt key lets a late response settle only the attempt that sent it.
      await tx.issue(id)
      entry.chatRetry.attempt = id
      entry.chatRetry.retried = true
      entry.phase = 'pending'
      entry.turn.reply = entry.settingsChanged ? { ...verifying, settingsChanged: entry.settingsChanged } : verifying
      await tx.save(entry)
      return { job: { kind: 'chat', ...rebuilt, request: id }, reply: verifying }
    })
    return plan.job?.kind === 'chat' ? dispatchChat(owner, command, plan.job) : plan.reply
  }

  async function status(owner: string, request: string, epoch?: number): Promise<InkReply> {
    const inspect = () => store.control(owner, async tx => {
      const current = epoch !== undefined && tx.account.epoch === epoch
      const entry = await tx.entry(request)
      const drawing = tx.account.drawing?.request === request ? tx.account.drawing : undefined
      const row = reservations(tx.account).find(({ hold }) => (hold.turnId ?? hold.request) === request)
      const known = row && row.slot.proof?.request === row.hold.request ? row.hold.request : undefined
      const absent = current && !entry && !drawing && !row && !await tx.issued(request)
      const deviceReady = current && entry?.hidden && entry.deviceClaim && entry.epoch === epoch &&
        entry.version === tx.account.version && now() - Date.parse(entry.turn.at) <= 120000 &&
        !tx.account.reminderQuestionId && !tx.account.coverQuestionId
      return { entry, known, drawing, absent, deviceReady, checking: row?.hold.phase === 'unresolved' }
    })
    let checked = await inspect()
    if (epoch !== undefined && checked.checking && !checked.known && checked.entry?.epoch === epoch) {
      await review(owner, request)
      checked = await inspect()
    }
    const { entry, known, drawing, absent, deviceReady } = checked
    if (absent) return { text: '', absent: true }
    if (deviceReady) return { text: '', deviceReady: true }
    if (epoch !== undefined && entry?.epoch !== epoch && !drawing) return { ...notSent, failure: 'stale' }
    if (entry?.hidden) return outdated
    if (known) return settleKnown(owner, known)
    if (!entry && drawing) {
      const result = await safeRead(() => pictures.inspect(owner, drawing))
      if (result.state === 'pending') return { text: '上一张图还在核对中。', component: { kind: 'recheck', request } }
      await receivePicture(owner, request, result)
      return { text: '之前的画图请求已经结束。重置前的图片不会回到对话。' }
    }
    if (!entry) return outdated
    if (entry.phase === 'done') return replay(owner, entry)
    if (entry.picture) {
      // Do not race the live sender. After a restart only inspect the old
      // ticket and retire the unsubmitted brief without starting paid work.
      if (entry.waitingForPicture || drawing?.replacement && entry.phase === 'pending') {
        if (now() - Date.parse(entry.turn.at) < env.aiImageTimeoutMs + 60_000) return entry.turn.reply
        await store.control(owner, async tx => {
          const active = tx.account.drawing
          const parent = entry.waitingForPicture?.parent ?? request
          if (active?.request === parent && active.replacement === (entry.waitingForPicture ? request : drawing?.replacement)) {
            await settleDrawing(tx, parent, false, false, now())
          }
        })
        if (entry.waitingForPicture) return store.control(owner, async tx => (await tx.entry(request))?.turn.reply ?? outdated)
      }
      const state = await safeRead(() => pictures.inspect(owner, entry.picture!))
      if (state.state === 'pending') return entry.turn.reply
      return (await receivePicture(owner, request, state)).reply
    }
    if (entry.redemption) {
      const used = await safeRead(() => studio.used(owner, request, entry.redemption!))
      return used ? mark(owner, request, usedCard) : entry.turn.reply
    }
    const parent = entry.withdrawing
    const original = parent ? await store.control(owner, tx => tx.entry(parent)) : entry
    if (!original?.delivery || !parent && original.phase === 'cancel-pending') return replay(owner, entry)
    const state = await safeRead(() => studio.inspect(owner, original.delivery!))
    // An early poll can run before send or withdrawal is allowed to start.
    // An absent queue row or still queued draft is not a failed operation.
    if (state === 'pending' || parent && state === 'queued') return replay(owner, entry)
    return taskResult(owner, request, original.delivery, state, parent, true)
  }

  async function react(owner: string, input: unknown) {
    const event = inkReaction.parse(input)
    return store.control(owner, tx => reactToTurn(tx, studio, owner, event, now()))
  }

  async function seen(owner: string, input: unknown) {
    const { epoch, through } = inkSeen.parse(input)
    return store.control(owner, async tx => acknowledgeThrough(tx.account, epoch, through))
  }

  async function permittedAgreements(owner: string, account: Pick<Account, 'agreements'>) {
    const books = new Set(account.agreements.flatMap(a => a.novelId ? [a.novelId] : []))
    if (!books.size) return account.agreements
    const sessions = new Set(account.agreements.flatMap(a => a.kind === 'watch' && a.follow ? [a.follow.sessionId] : []))
    if (sessions.size && !await studio.accountAllowed(owner, ['task_context_list'])) sessions.clear()
    const allowed = await studio.readable(owner, { books, sessions, chapters: new Set() })
    return account.agreements.filter(a => (!a.novelId || allowed.books.has(a.novelId)) &&
      (a.kind !== 'watch' || !a.follow || sessions.has(a.follow.sessionId) && allowed.sessions.get(a.follow.sessionId) === a.novelId))
  }

  function stamped(turn: InkTurn) {
    return { ...turn, stamp: hash(turn).slice(0, 24) }
  }

  // Revalidate only the visible part of a cached page. The stamp is an
  // equality hint on a fresh, permission-filtered projection, never a grant.
  async function checkHistory(owner: string, input: unknown): Promise<InkHistoryDelta> {
    const request = inkHistoryCheck.parse(input)
    return store.history(owner, async tx => {
      const { epoch, version, profile, agreements } = tx.account
      const inbox = snapshot(tx.account)
      const prior = new Map(request.items.map(item => [item.id, item.stamp]))
      const rows = profile && request.epoch === epoch ? await tx.entries([...prior.keys()]) : []
      const live = await readableTurns(studio, owner, rows.filter(row => row.epoch === epoch), {
        active: new Set(agreements.map(a => a.id)), now: now(),
      })
      const changed = live.map(stamped).filter(row => {
        const stale = prior.get(row.id) !== row.stamp
        prior.delete(row.id)
        return stale
      })
      return { epoch, version, inbox, changed, missing: [...prior.keys()] }
    })
  }

  async function view(owner: string, before?: string): Promise<InkView> {
    return store.history(owner, async tx => {
      const { profile, epoch, version } = tx.account
      const limit = before ? 50 : 100
      const page = profile ? await tx.recent(limit + 1, before) : []
      const visible = profile ? await readableTurns(studio, owner, page, {
        active: new Set(tx.account.agreements.map(a => a.id)), now: now(),
      }) : []
      // Keep a request, its acknowledgement and its answer together. Use
      // an exclusive turn cursor, so a new arrival cannot shift older pages.
      let first = visible.length
      for (let bubbles = 0; first > 0 && bubbles < limit;) {
        const turn = visible[--first]
        const answer = turn.reply.text || turn.reply.component || turn.reply.delivery || turn.pending
        bubbles += Math.max(1, Number(!!turn.message || !!turn.image) + Number(!!turn.acknowledgement) + Number(!!answer && !turn.answeredBy))
      }
      const entries = page.slice(first)
      const turns = visible.slice(first).map(stamped)
      const history = first ? { before: turns[0].id } : {}
      const inbox = snapshot(tx.account)
      const unread: NonNullable<InkView['unread']> = []
      // The focused reply view hides unrelated messages. Provide only the
      // deliveries actually projected into this page, in arrival order.
      if (!before && inbox.received > inbox.seen) entries.forEach((entry, index) => {
        const turn = turns[index]
        if (entry.ackSequence && entry.ackSequence > inbox.seen && turn.acknowledgement) {
          unread.push({ key: turn.id + ':ack', sequence: entry.ackSequence })
        }
        if (entry.replySequence && entry.replySequence > inbox.seen && !turn.answeredBy && (turn.reply.text || turn.reply.component)) {
          unread.push({ key: turn.id + ':ink', sequence: entry.replySequence })
        }
      })
      unread.sort((a, b) => a.sequence - b.sequence)
      const picker = !before && entries.find(row => row.turn.id === tx.account.coverQuestionId)
      const coverQuestionId = picker && picker.choice && !picker.choice.used && picker.choice.deadline > now() ? picker.turn.id : undefined
      const agreements = !before && profile && (await permittedAgreements(owner, tx.account)).map(a => ({
        id: a.id, kind: a.kind, text: a.text, ...(a.kind === 'remind' && { due: a.due, zone: a.zone, ...(a.repeat && { repeat: a.repeat }) }),
      }))
      return { profile, epoch, version, turns, history, inbox, ...(agreements && { agreements }), ...(coverQuestionId && { coverQuestionId }),
        ...(unread.length && { unread }), silence: tx.account.silence,
        ...(tx.account.quietOnce && tx.account.quietOnce.end > now() && { quietOnce: tx.account.quietOnce }) }
    })
  }

  function memories(owner: string, before?: string) {
    return store.locked(owner, tx => memoryPage(studio, owner, tx.account, before))
  }

  async function workMemory(owner: string, novelId: string, sessionId: string, topic = '') {
    return store.locked(owner, async tx => {
      if (!tx.account.profile || !await studio.target(owner, novelId, sessionId)) return null
      return { epoch: tx.account.epoch, version: tx.account.version,
        facts: (await relevantNotes(studio, owner, tx.account.notes, topic, novelId, 12, true)).map(({ label, value }) => ({ label, value })) }
    })
  }

  // The outbox consumer can be called by an existing clock. No timers are
  // started on import. A saved reminder requires no model call or budget.
  async function due(): Promise<{ owner: string; turnId: string }[]> {
    const moment = now()
    const owners = await store.due(moment, 50)
    const arrivals: { owner: string; turnId: string }[] = []
    for (const owner of owners) {
      const results = await store.control(owner, async tx => {
        const { account } = tx
        const fired: { owner: string; turnId: string }[] = []
        const retained = []
        for (const a of account.agreements) {
          if (a.kind === 'watch' && a.follow && a.follow.next <= moment) {
            if (!account.profile) continue
            const checked = await checkTaskWatch(tx, studio, owner, a, moment)
            if (checked.keep) retained.push(a)
            if (checked.id) fired.push({ owner, turnId: checked.id })
            continue
          }
          if (a.kind !== 'remind' || a.due > moment) { retained.push(a); continue }
          if (!account.profile || a.novelId && !await studio.hasBook(owner, a.novelId)) continue
          const id = randomUUID()
          const turn = { id, at: new Date(moment).toISOString(), reply: { text: '到约好的时间了。' + a.text } }
          const next = nextReminder(a, moment)
          await publish(tx, { turn, version: account.version, epoch: account.epoch, phase: 'done', notification: 'agreed',
            ...(next && { recurringId: a.id }), scope: a.novelId, fingerprint: hash(a.id) })
          if (next) retained.push({ ...a, due: next, latestDelivery: id })
          else if (a.anchor) {
            const source = await tx.entry(a.anchor)
            if (source && source.epoch === account.epoch) {
              source.outcome = 'done'
              await tx.save(source)
            }
          }
          fired.push({ owner, turnId: id })
        }
        // Delivering a scheduled message does not revoke the model's
        // context. Changes to the agreement still require its live ID.
        if (fired.length || retained.length !== account.agreements.length) account.agreements = retained
        return fired
      })
      arrivals.push(...results)
    }
    return arrivals
  }

  async function observe(owner: string, signal: ChapterSignal) {
    return platformRead(owner, signal)
  }

  async function reviewReaction(owner: string, input: unknown) {
    const event = inkReaction.parse(input)
    await platformRead(owner, undefined, event)
    return { ok: true }
  }

  async function platformRead(owner: string, signal?: ChapterSignal, feedback?: ReturnType<typeof inkReaction.parse>) {
    const outstanding = await store.control(owner, async tx => tx.account.platform.proof?.request)
    if (outstanding) {
      try { await settleKnown(owner, outstanding) } catch { return null }
    }
    const planned = signal ? await planObservation(store, studio, model, policy, owner, signal, now())
      : feedback && await planFeedback(store, studio, model, policy, owner, feedback, now())
    if (!planned) return null
    const { id, draft } = planned
    let posted = false
    try {
      const send = await model.prepare(draft)
      const valid = send && await store.control(owner, async tx => {
        const a = tx.account
        const hold = a.platform.budget.hold
        const plan = await studio.plan(owner)
        if (!hold || hold.phase !== 'prepared' || !plan || hold.plan !== plan || hold.request !== id ||
          hold.epoch !== a.epoch || hold.version !== a.version || hasActiveRequest(a.budget) || !dialogueCapacity(a.budget, plan, policy, now()).free ||
          !isDeepStrictEqual(await model.current(), draft.tariff)) return false
        if (signal) {
          if (!await studio.chapter(owner, signal)) return false
          const row = await tx.entry(id)
          if (row?.dependencies && !await readableSource(studio, owner, { ...row, hidden: false })) return false
        } else {
          const offer = (await tx.entry(id))?.feedback
          if (!offer || !await currentFeedback(tx, owner, studio, offer, now())) return false
        }
        hold.phase = 'dispatched'
        hold.dispatchedAt = now()
        return true
      })
      if (!valid || !send) {
        await mark(owner, id, notSent)
        return null
      }
      posted = true
      const response = await send(onResponse(store, owner, id))
      const reply = await safeRead(() => reconcileModel(owner, id, response))
      return reply.component?.kind === 'passage' ? { turnId: id } : null
    } catch (error) {
      if (error instanceof ProviderRefusal) posted = false
      await mark(owner, id, posted ? verifying : notSent, posted)
      return null
    }
  }

  // The transport obtains a fresh decision at delivery time. Push conveys
  // only a pointer. Opening it requires a fresh authenticated read.
  async function notification(owner: string, id: string, present: boolean, deviceQuiet: boolean) {
    return store.control(owner, async tx => {
      const entry = await tx.entry(id)
      if (!entry?.notification || entry.hidden || present || entry.epoch !== tx.account.epoch
        || !entry.replySequence || entry.replySequence <= snapshot(tx.account).seen
        || entry.recurringId && !tx.account.agreements.some(a =>
          a.kind === 'remind' && a.id === entry.recurringId && a.latestDelivery === id)
        || quietNow(tx.account.silence, now(), deviceQuiet, tx.account.quietOnce)
        || entry.scope && !await studio.hasBook(owner, entry.scope)) return null
      if (entry.notification === 'result') {
        if (entry.watchId) {
          const setting = tx.account.bookAttention?.find(rule => rule.novelId === entry.scope)
          if (setting && (setting.muted || (entry.observation?.savedAt ?? 0) <= setting.since)) return null
          if (!tx.account.agreements.some(a => a.kind === 'watch' && a.id === entry.watchId && a.novelId === entry.scope) ||
              (await replay(owner, entry)).component?.kind !== 'passage') return null
        } else if (entry.completedRun) {
          const card = (await replay(owner, entry)).component
          if (card?.kind !== 'session') return null
          const completed = await studio.taskState(owner, card.novelId, card.sessionId, entry.completedRun)
          if (!completed || completed === 'ambiguous' || completed.runId !== entry.completedRun || completed.state !== 'done') return null
        } else {
          const task = (await replay(owner, entry)).component
          if (task?.kind !== 'task' || task.status !== 'done' || !entry.delivery ||
              await studio.inspect(owner, entry.delivery) !== 'done') return null
        }
      }
      if (entry.notification === 'attention' && entry.watchId) {
        const watch = tx.account.agreements.find(a => a.id === entry.watchId)
        if (watch?.kind !== 'watch' || !watch.follow || !entry.approvalKey || watch.follow.waitingKey !== entry.approvalKey) return null
        const { runId, sessionId } = watch.follow
        const card = (await replay(owner, entry)).component
        if (card?.kind !== 'session' || card.sessionId !== sessionId || card.novelId !== watch.novelId) return null
        const current = await studio.taskState(owner, watch.novelId, sessionId, runId)
        if (!current || current === 'ambiguous' || current.runId !== runId || current.waiting?.key !== entry.approvalKey) return null
      } else if (entry.notification === 'attention') {
        if (!entry.followUp) return null
        const parent = entry.turn.resultOf && await tx.entry(entry.turn.resultOf)
        if (!parent || parent.approvalId !== id || !parent.delivery) return null
        const current = await studio.inspect(owner, parent.delivery)
        if (typeof current === 'string' ? current !== 'approval' || parent.approvalKey !== current
          : parent.approvalKey !== current.key) return null
        if ((await replay(owner, entry)).component?.kind !== 'task') return null
      }
      return { turnId: id, kind: entry.notification }
    })
  }

  return { execute, retry, view, checkHistory, review, inbox: (owner: string) => store.inbox(owner), seen, react, reviewReaction, status, memories, workMemory, due, observe, notification, reconcileModel }
}
