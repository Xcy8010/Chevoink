import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { choiceMessage } from '../../../shared/ink-dialogue.js'
import { requestedCopy } from './conversation-copy.js'
import { answerCoverQuestion, closedSelection, coverDialogue, declinesCover, updateCoverQuestion } from './cover-dialogue.js'
import { inkPresentation } from '../../../shared/ink-markup.js'
import { asksAboutWorkCost, privateAttachment, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { cancelImageEdit, deferImageEdit, imageRequest, type ImageQuestion, type ImageRequest } from '../../../shared/ink-image-request.js'
import { acknowledge, reactToTurn, sourceFor, type Quote } from './dialogue.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'
import { acknowledgeThrough, delivered, followUp, publish, snapshot } from './inbox.js'
import { inkCommand, inkReaction, inkSeen, type InkAction, type InkCommand, type InkReply, type InkResult, type InkView } from '../../../shared/contracts/ink-assistant.js'
import { cost, limitReply, metering, reserve, settle, type Policy } from './allowance.js'
import { claimReceipt, onResponse, recoverOriginal } from './recovery.js'
import { ProviderRefusal, conversationContext, dialogueCapacity, fit, minimumChat, type Draft, type InkModel, type ModelReceipt } from './model.js'
import { addressedText, privateRequest } from './requests.js'
import { readingRequest, taskBrief, withoutWorkspace } from './reading.js'
import { noteFor, settings, visibleNotes } from './memory.js'
import { orderBinding } from './author-queue.js'
import { taskDraft, type Status, type StudioState, type StudioAction, type StudioBridge } from './workspace.js'
import { decodePrivateArt, uploadPath, validPreview } from './private-art.js'
import { contextFor, inheritAccess, readableSource, readableTurns } from './history.js'
import { imageReply, newPicture, type ArtState, type Picture, type Pictures } from './pictures.js'
import { observationReply, planObservation, quietNow, type ChapterSignal } from './attention.js'
import type { Account, CardOffer, Delivery, InkStore, Journal, RecordEntry } from './store.js'

export type Dependencies = {
  store: InkStore
  studio: StudioBridge
  pictures: Pictures
  model: InkModel
  policy: Policy
  now?: () => number
}

const funding = (a: Account, request: string) => a.platform.budget.hold?.request === request ? a.platform : a
const workPrice: InkReply = { text: '联网搜索和画图用的是创作区额度，交给创作会话的任务也是。这次没扣费。' }
const paused: InkReply = { text: '好，我先不执行。这次没有扣费。' }
const inactive: InkReply = { text: '还没领养小墨。要去选个名字吗？' }
const outdated: InkReply = { text: '这里刚有变化，先看一下新的内容吧。' }
const unavailable: InkReply = { text: '我现在看不到这部作品。可以换一部，或者先聊聊你的想法。' }
const verifying: InkReply = { text: '上一条还没收到回音。我会先核对原来的结果。', component: { kind: 'recheck' } }
const notSent: InkReply = { text: '这条还没发出去。先留在这里，稍后再试吧。' }
const usedCard: InkReply = { text: '用好了一张重置卡，创作额度已经恢复。要继续刚才的事吗？' }
const rejected = (reply: InkReply) => ({ reply })
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const contextRevision = (a: Account) => a.memoryRevision ?? a.version
const fingerprint = (command: InkCommand) => hash([command.epoch, command.action, command.formId])

type Job =
  | { kind: 'chat'; draft: Draft }
  | { kind: 'draw'; picture: Picture }
  | { kind: 'submit' | 'withdraw'; delivery: Delivery; parent?: string }
  | { kind: 'redeem'; offer: CardOffer }
type Planned = { reply: InkReply; job?: Job }

function report(delivery: Delivery, status: Status, result?: InkResult | null): InkReply {
  const label = '「' + delivery.target.title + '」'
  const replies: Record<Status, string> = {
    pending: '还没确认是否送到' + label + '。我先核对原会话，不会再发一遍。',
    queued: '我把这件事排进' + label + '了，等前面的工作做完就开始。',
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
  return { text, component: { kind: 'task', status: status === 'approval' || status === 'question' || status === 'changed' ? 'attention' : status, ...(result ? { result } : {}), by: delivery.sender, target: delivery.target } }
}

function plainText(action: InkAction) {
  if ('text' in action) return action.text
  if (action.kind === 'search') return action.query
  if (action.kind === 'cover') return action.brief
  if (action.kind === 'draw') return action.prompt
  return choiceMessage(action)
}

async function persist(tx: Journal, entry: RecordEntry, reply: InkReply, job?: Job): Promise<Planned> {
  entry.turn.reply = reply
  if (job?.kind === 'draw') entry.turn.acknowledgement = job.picture.shape === 'jacket' ? '好，我来画封面。' : '好，我来画。'
  if (job?.kind === 'submit') entry.turn.acknowledgement = job.delivery.mode === 'search'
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

// A phrase in a manuscript or a model completion cannot enter this function.
// Match only a direct, fully addressed author command, never a quoted example,
// a vague suggestion, or a request to resume/approve a previous operation.
async function address(studio: StudioBridge, owner: string, action: Extract<InkAction, { kind: 'chat' }>, account: Account, time: number, previous?: ImageQuestion, last?: RecordEntry): Promise<(InkAction & { targetFrom?: string }) | (InkReply & { targetQuestion?: RecordEntry['targetQuestion']; privateQuestion?: RecordEntry['privateQuestion'] }) | Extract<ImageRequest, { kind: 'clarify' }>> {
  const { version } = account
  const text = addressedText(action.text, account.profile!.name)
  // The answer to “what should I remind you about?” is inert text, even
  // when it looks exactly like a work order or an image request.
  if (last?.privateQuestion?.kind === 'subject') {
    return privateRequest({ ...action, text }, account, time, last.privateQuestion)
      ?? { text: '这次先没设置提醒。想好了把时间和事项一起发给我吧。' }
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
  if (/(?:剩余|还剩|多少|几条|查看|查询).{0,10}(?:额度|用量|余额|次数)|(?:额度|余额|用量).{0,8}(?:还剩|多少|几次)/u.test(text)) {
    return { text: '小墨和创作区的用量分开算。现在可以正常聊，需要休息时我会告诉你。' }
  }
  const privateAction = privateRequest({ ...action, text }, account, time, last?.privateQuestion)
  if (privateAction) return privateAction
  if (asksAboutWorkCost(text)) return workPrice
  if (refusesSpending(action.text) || refusesSpending(text)) return paused
  if (recallsWork(text)) return action
  // Only a direct request from the author or the immediate answer to a
  // scoped question can draw. Never parse the quoted source or model text.
  if (workOnHold(text) && /^(?:(?:请你?|帮我|麻烦你|给我|替我|为我|现在|直接|再)\s*){0,3}(?:交给|发给|让|联网|上网|查一下|搜索|画|绘|生成|设计|做|制作|出图|\/画图)/u.test(text)) return paused
  const art = imageRequest(text, previous)
  if (art?.kind === 'cancel') return { text: '好，先不画。' }
  if (art) return art
  // Only the author can supply a public search query or a work order. A
  // clarification must select one of the server's original scoped targets.
  const recent = last?.turn.reply.component
  if (last?.targetQuestion && recent?.kind === 'target') {
    const quoted = text.replace(/^[「“]|[」”]$/gu, '')
    const options = recent.options.filter(o => quoted === o.title || text === '《' + o.novelTitle + '》「' + o.title + '」')
    if (options.length === 1) {
      const { sessionId, novelId } = options[0]
      const pending = last.targetQuestion
      return pending.kind === 'search'
        ? { kind: 'search', novelId, sessionId, query: pending.query, targetFrom: last.turn.id }
        : { kind: 'delegate', novelId, sessionId, text: pending.text, targetFrom: last.turn.id }
    }
  }
  const ask = /^(?:请你?|帮我|麻烦你)?(?:联网搜(?:索)?|联网查(?:一下)?|上网查(?:一下)?|查一下网上的资料|搜索一下|联网检索)[，,：:\s]*(.*)$/u.exec(text)
  if (ask && (!ask[1].trim() || ask[1].length > 120 || /[「」“”]|(?:本书|我的|这部|原文|整章|稿件|上面|这段|私稿)/u.test(ask[1]))) {
    return { text: '要查什么公开资料？给我几个关键词就行，我会把稿子留在这里。' }
  }
  const match = /^(?:请你?|帮我|麻烦你)?(?:交给|发给|让)(?:创作会话|会话)?「([^「」\n]{1,160})」[，,：:\s]*(.+)$/us.exec(text)
  const current = /^(?:请你?|帮我|麻烦你)?(?:交给|发给|让)(?:当前|这个|当前的)?(?:创作会话|任务会话)[，,：:\s]*(.+)$/us.exec(text)
  const order = (match?.[2] || current?.[1] || '').trim()
  if (!ask && (!order || /[?？]$/u.test(text))) return action
  if (!ask && /^(?:取消订阅|取消授权|清空|删除作品|删除整本|重置|发给读者|发布作品|审批|授权|支付|购买)/u.test(order)) {
    return { text: '这一步会影响账号或作品，请在对应页面亲自确认。' }
  }
  const scoped = action.novelId && action.sessionId && !match
    ? await safeRead(() => studio.target(owner, action.novelId!, action.sessionId!)) : null
  if (action.sessionId && !match && !scoped) return { text: '刚才的会话找不到了。换一个会话再交给我吧。' }
  const options = scoped ? [scoped] : await safeRead(() => studio.lookup(owner, match?.[1], action.novelId))
  if (options.length === 1 && (!current || !action.sessionId || scoped)) {
    const { novelId, sessionId } = options[0]
    return ask ? { kind: 'search', novelId, sessionId, query: ask[1].trim() }
      : { kind: 'delegate', novelId, sessionId, text: order }
  }
  if (!options.length) return { text: '没找到能接这件事的会话。告诉我作品名和会话名吧。' }
  return { text: '想交给哪个创作会话？', component: { kind: 'target', options },
    targetQuestion: ask ? { kind: 'search', query: ask[1].trim() } : { kind: 'delegate', text: order } }
}

export function createInkService({ store, studio, model, pictures, policy, now = Date.now }: Dependencies) {
  async function replay(owner: string, entry: RecordEntry) {
    return (await readableTurns(studio, owner, [entry]))[0].reply
  }
  async function prepareDelivery(tx: Journal, owner: string, entry: RecordEntry, action: StudioAction) {
    if (action.kind === 'delegate' && readCreditResetCardCommand(action.text) === 'use') {
      return persist(tx, entry, { text: '用卡需要你单独确认。这条没有发给创作会话。' })
    }
    const target = await safeRead(() => studio.target(owner, action.novelId, action.sessionId))
    if (!target) return persist(tx, entry, unavailable)
    const limit = await studio.check(owner, now())
    if (limit) {
      entry.offer = limit.offer
      return persist(tx, entry, limit.reply)
    }
    entry.scope = target.novelId
    entry.delivery = taskDraft(action, tx.account.profile!.name, target, randomUUID())
    entry.approvedOrder = orderBinding(entry, entry.delivery)
    return persist(tx, entry, report(entry.delivery, 'pending'), { kind: 'submit', delivery: entry.delivery })
  }

  async function start(owner: string, command: InkCommand): Promise<Planned> {
    return store.locked(owner, async tx => {
      const { account } = tx
      const old = await tx.entry(command.id)
      if (old) return rejected(!old.hidden && old.fingerprint === fingerprint(command) ? await replay(owner, old) : outdated)
      if (account.epoch !== command.epoch || await tx.issued(command.id)) return rejected(outdated)
      const entry: RecordEntry = { fingerprint: fingerprint(command), phase: 'done', version: account.version, epoch: account.epoch,
        turn: { id: command.id, at: new Date(now()).toISOString(), message: plainText(command.action), reply: verifying } }
      const requested = command.action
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
        await tx.erase()
        account.notes = []
        delete account.feedbackAt
        delete account.reminderQuestionId
        delete account.coverQuestionId
        // The unresolved request keeps only its ID and fingerprint.
        // Its text, previews and every ability to apply are gone.
        delete account.inbox
        account.observationsAfter = now()
        account.epoch++
        account.memoryRevision = ++account.version
        if (requested.agreements === 'cancel') account.agreements = []
        return rejected({ text: requested.agreements === 'keep' ? '对话和记忆已重置，约定还在。' : '对话和记忆已重置，提醒和关注也已取消。' })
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
      const pendingQuestion = account.reminderQuestionId ?? account.coverQuestionId
      const prior = requested.kind !== 'chat' ? undefined : pendingQuestion
        ? await tx.entry(pendingQuestion) : (await tx.recent(1))[0]
      const age = prior ? now() - Date.parse(prior.turn.at) : Infinity
      // Presentation changes can be invisible between a reminder question and
      // its answer. Only private follow-ups may survive such a version change.
      const current = prior && prior.epoch === account.epoch && prior.phase === 'done' && !prior.hidden &&
        (prior.version === account.version || prior.privateQuestion &&
          (prior.memoryRevision ?? prior.version) === contextRevision(account))
      const recentSubject = prior?.privateQuestion?.kind === 'subject' && age >= 0 && age <= 600000
      const fresh = current && age >= 0 && age <= 600000
      // An author can withdraw a pending change even if chat has no
      // allowance, a provider is still settling, or access has been revoked.
      if (requested.kind === 'chat' && !requested.image && !requested.document && prior?.choice &&
          account.coverQuestionId === prior.turn.id && prior.epoch === account.epoch &&
          (!requested.replyTo || requested.replyTo.side === 'ink' && requested.replyTo.turnId === prior.turn.id) &&
          declinesCover(addressedText(requested.text, account.profile!.name))) {
        return persist(tx, entry, { text: '好，先不换。图还在对话里。' })
      }
      const local = requested.kind === 'chat' && !requested.image && !requested.document && !requested.replyTo &&
        !recentSubject && (!prior?.choice || prior.choice.deadline <= now())
        ? privateRequest({ ...requested, text: addressedText(requested.text, account.profile!.name) }, account, now()) : undefined
      const revoke = local && 'kind' in local && (local.kind === 'cancel' || local.kind === 'forget') ? local : undefined
      if (revoke && prior?.choice && requested.kind === 'chat') {
        // Expired pickers must not block opting out. Preserve a conflicting
        // title (including a work outside the first page) as a title.
        const title = requested.text.trim().replace(/[。！!]$/u, '').trim()
        if (prior.choice.books.some(b => b.title === title || b.title === requested.text) ||
            (await tx.gallery.books(title, undefined, true)).some(b => b.title === title)) return rejected(closedSelection)
      }
      if (!revoke && ['chat', 'delegate', 'cover', 'draw', 'search', 'watch', 'remind'].includes(requested.kind)) {
        plan = await studio.plan(owner)
        if (!plan) return rejected(notSent)
        const capacity = dialogueCapacity(account.budget, plan, policy, now())
        if (!capacity.free) return rejected(limitReply(plan, account.profile!.name, capacity.next))
        if (account.budget.hold) return rejected(verifying)
      }
      if (requested.kind === 'delegate' || requested.kind === 'cover' || requested.kind === 'search' || requested.kind === 'draw') {
        const instruction = plainText(requested)!
        if (asksAboutWorkCost(instruction)) return rejected(workPrice)
        if (refusesSpending(instruction) || workOnHold(instruction) ||
            requested.kind === 'draw' && deferImageEdit(instruction)) return rejected(paused)
      }
      let action: InkAction = revoke ?? requested
      if (revoke && requested.kind === 'chat') entry.scope = requested.novelId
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
      async function begin(reply: InkReply, job: Job) {
        if (attached) entry.turn.image = uploadPath(command.id)
        const result = await persist(tx, entry, reply, job)
        if (attached) await tx.attach!(command.id, attached.bytes, extra)
        return result
      }
      let quote: Quote | undefined
      const parents: RecordEntry[] = []
      if (requested.kind === 'chat' && !revoke) {
        const parent = requested.replyTo ? await sourceFor(tx, studio, owner, requested.replyTo) : undefined
        if (requested.replyTo && (!parent || parent.row.scope && requested.novelId && requested.novelId !== parent.row.scope)) return rejected(outdated)
        entry.scope = requested.novelId ?? parent?.row.scope
        if (entry.scope && !await safeRead(() => studio.hasBook(owner, entry.scope!))) return rejected(unavailable)
        if (parent) {
          entry.turn.replyTo = requested.replyTo
          quote = parent.quote
          parents.push(parent.row)
          inheritAccess(entry, parents)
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
        if (addressed?.privateQuestion?.kind === 'subject' && (!answering || attached || requested.document)) {
          return persist(tx, entry, { text: '这条提醒还没设置。把时间和事项一起告诉我吧。' })
        }
        const chat = { ...requested, novelId: entry.scope }
        const parsed = requested.document ? chat : attached
          ? requested.image?.revise && !deferImageEdit(chat.text) ? { kind: 'draw' as const, prompt: chat.text,
            shape: attached.width > attached.height * 1.12 ? 'wide' as const : attached.height > attached.width * 1.12 ? 'tall' as const : 'square' as const }
          : chat
          : await address(studio, owner, chat, account, now(), question,
            answering && (!requested.replyTo || prior.privateQuestion) ? prior : undefined)
        if (!('kind' in parsed)) {
          const { targetQuestion, privateQuestion, ...reply } = parsed
          if (privateQuestion) {
            entry.privateQuestion = privateQuestion
            entry.memoryRevision = contextRevision(account)
          }
          if (targetQuestion) entry.targetQuestion = targetQuestion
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
        if ('targetFrom' in parsed && parsed.targetFrom) entry.targetFrom = parsed.targetFrom
        action = parsed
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
        entry.picture = newPicture(action, sources)
        account.drawing = { request: command.id, operation: entry.picture.operation, stamp: entry.picture.stamp }
        return begin(imageReply({ state: 'pending' }), { kind: 'draw', picture: entry.picture })
      }
      if (action.kind === 'choose-book' || action.kind === 'apply-cover') {
        const reply = await coverDialogue(tx, studio, owner, entry, action, now())
        return reply ? persist(tx, entry, reply) : rejected(outdated)
      }
      if (action.kind === 'forget' && !noteFor(action, account)) return rejected(outdated)
      const beforeSettings = contextRevision(account)
      const settingsReply = settings(account, action, now())
      if (settingsReply) {
        // A nickname or appearance change is still the same conversation.
        // Remembering, correcting or erasing facts fences older model context.
        account.memoryRevision = ['adopt', 'remember', 'forget'].includes(action.kind) ? account.version : beforeSettings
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
        return persist(tx, entry, settingsReply)
      }
      if (action.kind === 'search' || action.kind === 'cover' || action.kind === 'delegate') return prepareDelivery(tx, owner, entry, action)
      if (action.kind !== 'chat') return rejected(outdated)
      if (!plan) return rejected(notSent)
      const moment = now()
      const available = dialogueCapacity(account.budget, plan, policy, moment)
      if (!available.free) return rejected(limitReply(plan, account.profile!.name, available.next))
      const focus = !attached && !action.document
        ? readingRequest(addressedText(action.text, account.profile!.name), novelId, action.zone ?? 'Asia/Shanghai', moment)
        : undefined
      if (focus?.ask) return persist(tx, entry, { text: focus.ask })
      if (focus?.tasks) {
        if (focus.current && !action.sessionId) return persist(tx, entry, { text: '想看哪个会话的进度？告诉我会话名吧。' })
        const tasks = await safeRead(() => studio.tasks(owner, { ...focus.tasks, session: focus.current ? action.sessionId : undefined }))
        if (!tasks.length) return persist(tx, entry, { text: '没找到对应的创作会话。' })
        for (const { target } of tasks) (entry.dependencies ??= []).push({ sessionId: target.sessionId, novelId: target.novelId })
        return persist(tx, entry, taskBrief(tasks))
      }
      const reference = focus?.chapter ? await safeRead(() => studio.excerpt(owner, focus.book, focus.chapter!)) : undefined
      if (focus?.chapter && !reference) return persist(tx, entry, { text: '没找到对应的章节。把作品名和章节告诉我吧。' })
      if (reference && 'problem' in reference) return persist(tx, entry, { text: reference.problem })
      if (reference && parents.some(parent => parent.scope && parent.scope !== reference.novelId)) {
        return persist(tx, entry, { text: '引用的消息和原文属于不同作品。想先看哪一本？' })
      }
      const scope = reference?.novelId ?? novelId
      entry.scope = scope
      if (focus?.chapter?.titleOnly && reference) {
        entry.dependencies = [{ novelId: reference.novelId, chapterId: reference.chapterId, savedAt: reference.savedAt }]
        return persist(tx, entry, { text: reference.chapterTitle ? '这一章叫「' + reference.chapterTitle + '」。' : '这一章还没有标题。' })
      }
      const tariff = await model.current()
      if (!tariff) return rejected(notSent)
      const privateOnly = withoutWorkspace(action.text)
      const recent = privateOnly ? [] : await tx.recent(20)
      const revision = contextRevision(account)
      const candidates = recent.filter(row => row.scope === scope && (row.memoryRevision ?? row.version) === revision)
      if (!quote && /(?:刚才|刚刚|上次|最近|之前).{0,24}(?:交办|交给|委托|发给|派给|哪个会话)|(?:交给|发给)了?哪[一个]/u.test(action.text)) {
        const job = candidates.filter(row => row.delivery && row.turn.reply.component?.kind === 'task').at(-1)
        if (job) {
          const original = await sourceFor(tx, studio, owner, { turnId: job.turn.id, side: 'user' })
          if (original) {
            quote = original.quote
            parents.push(original.row)
          }
        }
      }
      const history = await contextFor(studio, owner, candidates.filter(row => row.context && row.phase === 'done'))
      inheritAccess(entry, [...parents, ...history])
      if (reference) {
        const { novelId, chapterId, savedAt, novelTitle: title } = reference
        const refs = entry.dependencies ??= []
        if (!refs.some(r => 'chapterId' in r && r.chapterId === chapterId && r.savedAt === savedAt)) {
          refs.push({ novelId, chapterId, savedAt })
        }
        entry.passage = { novelId, chapterId, savedAt, title }
      }
      const messages = conversationContext(account.profile!, action.text, privateOnly ? [] : visibleNotes(account.notes, scope), history,
        reference?.text, privateOnly ? undefined : quote, action.document)
      const draft = fit(messages, tariff, available.free, attached?.bytes)
      if (!draft) return rejected({ text: '这次要看的内容有点多。可以先发最想聊的那一段，或稍后再试。' })
      entry.memoryRevision = contextRevision(account)
      const held = reserve(account.budget, { request: command.id, epoch: command.epoch, version: entry.memoryRevision, started: moment,
        plan, cap: available.cap, minimum: minimumChat, ceiling: draft.ceiling, pool: available.pool, tariff }, policy)
      if (!held) return rejected(verifying)
      if (reference) {
        entry.work = /核对|检查|对照|矛盾|泄底|暴露/u.test(action.text) ? 'checking' : 'reading'
        entry.turn.acknowledgement = entry.work === 'checking' ? '我看看原文里是怎么写的。' : focus?.chapter?.index ? '我翻一下这一章。' : '我翻一下最近那段。'
      } else if (/^(?:请)?(?:帮我)?(?:整理成表|列个表|做个表|整理一下.{1,26}线索)/u.test(action.text)) {
        entry.work = 'organizing'
        entry.turn.acknowledgement = '我来整理一下。'
      }
      return begin(verifying, { kind: 'chat', draft })
    })
  }

  async function safeToSend(owner: string, command: InkCommand, job: Job) {
    return store.locked(owner, async tx => {
      const entry = await tx.entry(command.id)
      const account = tx.account
      if (!entry || entry.phase !== 'pending' || account.epoch !== command.epoch || !account.profile) return false
      if (entry.scope && !await studio.hasBook(owner, entry.scope)) return false
      if (entry.turn.replyTo && !await sourceFor(tx, studio, owner, entry.turn.replyTo)) return false
      if (entry.dependencies && !await readableSource(studio, owner, entry)) return false
      if (job.kind === 'chat') {
        const hold = account.budget.hold
        const current = await model.current()
        if (hold?.request !== command.id || hold.version !== contextRevision(account) || hold.plan !== await studio.plan(owner)
          || !current || !isDeepStrictEqual(current, hold.tariff) || hold.phase !== 'prepared') return false
        hold.phase = 'dispatched'
        hold.dispatchedAt = now()
      }
      if (job.kind === 'draw') {
        const plan = await studio.plan(owner)
        return account.drawing?.request === command.id && !account.budget.hold && !!plan && dialogueCapacity(account.budget, plan, policy, now()).free > 0
      }
      if (job.kind === 'submit') {
        const d = job.delivery
        const plan = await studio.plan(owner)
        return !!plan && dialogueCapacity(account.budget, plan, policy, now()).free > 0
          && !!await studio.target(owner, d.target.novelId, d.target.sessionId)
      }
      return true
    })
  }

  // Record the provider's one receipt before settlement. A failed ledger
  // transaction can be retried from stored facts without another model call.
  async function settleKnown(owner: string, request: string): Promise<InkReply> {
    return store.locked(owner, async tx => {
      const { account } = tx
      const entry = await tx.entry(request)
      const fund = funding(account, request)
      const proof = fund.proof
      if (!proof || proof.request !== request || fund.budget.hold?.request !== request) return entry?.turn.reply ?? outdated
      const hold = fund.budget.hold
      const debit = proof.refundedQuota ? { price: 0, hold } : settle(fund.budget, request, proof.usage, proof.receivedAt)
      if (proof.refundedQuota) delete fund.budget.hold
      await tx.charge({ request, receipt: proof.receipt, price: debit.price, card: debit.hold.tariff, usage: proof.usage, at: proof.receivedAt,
        ...(hold.disputed && { disputed: hold.disputed }), ...(hold.gateway && { gatewayId: hold.gateway.id }), ...(proof.refundedQuota && { refundedQuota: proof.refundedQuota }) })
      delete fund.proof
      if (!entry || account.epoch !== debit.hold.epoch) return outdated
      const valid = (entry.observation ? account.version : contextRevision(account)) === debit.hold.version && (!entry.scope || await studio.hasBook(owner, entry.scope))
        && (!entry.dependencies || Boolean(await readableSource(studio, owner, entry)))
      if (entry.observation) {
        const plan = valid && await studio.plan(owner)
        const visible = plan && dialogueCapacity(account.budget, plan, policy, now()).free > 0
          ? await observationReply(studio, owner, entry.observation, entry.accepted) : undefined
        if (visible) entry.turn.at = new Date(now()).toISOString()
        entry.hidden = !visible
        entry.phase = 'done'
        entry.turn.reply = visible ?? { text: '' }
        delete entry.accepted
        await publish(tx, entry, now())
        return entry.turn.reply
      }
      entry.context = valid && Boolean(entry.accepted)
      entry.phase = 'done'
      entry.turn.reply = valid
        ? inkPresentation(entry.accepted ? requestedCopy(entry.turn.message, entry.accepted) : '刚才的回复没能完整送到。你希望我先看哪一部分？')
        : outdated
      if (entry.context && entry.passage && !entry.turn.reply.component) {
        const { title, novelId, chapterId } = entry.passage
        entry.turn.reply.component = { kind: 'passage', title, novelId, chapterId, quote: '' }
      }
      delete entry.accepted
      await publish(tx, entry, now())
      return entry.turn.reply
    })
  }

  async function reconcileModel(owner: string, request: string, receipt: ModelReceipt): Promise<InkReply> {
    const disputed = await store.locked(owner, async tx => {
      const { account } = tx
      const fund = funding(account, request)
      if (fund.budget.hold?.request !== request) return
      if (fund.proof) {
        if (fund.proof.receipt !== receipt.receipt || !isDeepStrictEqual(fund.proof.usage, receipt.usage)) {
          throw Error('Conflicting assistant receipt')
        }
        return
      }
      if (!receipt.receipt.trim() || receipt.receipt.length > 256) throw Error('Missing assistant receipt')
      const entry = await tx.entry(request)
      const usage = metering.parse(receipt.usage)
      const hold = fund.budget.hold
      let valid = false
      try { valid = cost(hold.tariff, usage) <= hold.ceiling } catch { /* invalid metering is not a debit */ }
      if (!valid) {
        hold.disputed ??= { receipt: receipt.receipt, usage, receivedAt: now() }
        hold.phase = 'unresolved'
        return true
      }
      fund.proof = { request, receipt: receipt.receipt, usage, receivedAt: now() }
      if (entry && entry.epoch === account.epoch) {
        entry.accepted = receipt.answer
        await tx.save(entry)
      }
    })
    return disputed ? mark(owner, request, verifying, true) : settleKnown(owner, request)
  }

  async function mark(owner: string, request: string, outcome: InkReply, unknown = false, offer?: CardOffer) {
    return store.locked(owner, async tx => {
      const entry = await tx.entry(request)
      const fund = funding(tx.account, request)
      if (fund.budget.hold?.request === request && !fund.proof) {
        if (unknown) fund.budget.hold.phase = 'unresolved'
        else delete fund.budget.hold
      }
      if (!unknown && tx.account.drawing?.request === request) delete tx.account.drawing
      if (!entry) return outdated
      if (entry.phase !== 'pending' && !(entry.phase === 'unknown' && entry.redemption && !unknown)) return entry.turn.reply
      if (!unknown && entry.withdrawing) {
        const original = await tx.entry(entry.withdrawing)
        if (original?.phase === 'cancel-pending') {
          original.phase = 'queued'
          await tx.save(original)
        }
      }
      entry.phase = unknown ? 'unknown' : 'done'
      entry.offer = offer
      entry.turn.reply = outcome
      await publish(tx, entry, now())
      return outcome
    })
  }

  async function taskResult(owner: string, request: string, delivery: Delivery, observation: StudioState, parent?: string, fromPoll = false) {
    const status = typeof observation === 'string' ? observation : observation.kind
    const waiting = status === 'approval' || status === 'question'
    const key = typeof observation === 'string' ? status : observation.key
    const proof = ['attention', 'done'].includes(status) ? await safeRead(() => studio.result(owner, delivery)) : null
    return store.locked(owner, async tx => {
      const entry = await tx.entry(request)
      if (!entry) return outdated
      const original = parent ? await tx.entry(parent) : entry
      if (!original || original.delivery?.queueId !== delivery.queueId) return outdated
      if (!parent && original.phase === 'cancel-pending') return replay(owner, original)
      if (original.phase === 'done' || parent && entry.phase === 'done') return replay(owner, entry)
      if (fromPoll && status === 'queued' && original.turn.reply.component?.kind === 'task'
        && original.turn.reply.component.status === 'running') return replay(owner, entry)
      const answer = await studio.target(owner, delivery.target.novelId, delivery.target.sessionId)
        ? report(delivery, status, proof) : unavailable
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
      if (status === 'attention' && answer.component?.kind === 'task') original.notification = 'attention'
      original.phase = status === 'pending' ? 'unknown' : status === 'queued' || status === 'running' || waiting ? 'queued' : 'done'
      if (parent) await tx.save(original)
      else await publish(tx, original, now())
      if (parent) {
        entry.phase = 'done'
        entry.turn.reply = status === 'withdrawn' ? answer : { text: status === 'pending' ? verifying.text : '没能撤回，请看原会话的最新状态。' }
        await publish(tx, entry, now())
      }
      return entry.turn.reply
    })
  }

  async function pictureResult(owner: string, request: string, state: ArtState) {
    const gate = state.state === 'credits' ? await studio.check(owner, now()) : null
    return store.locked(owner, async tx => {
      const entry = await tx.entry(request)
      if (!entry?.picture || tx.account.epoch !== entry.epoch) {
        if (state.state !== 'pending' && tx.account.drawing?.request === request) delete tx.account.drawing
        return outdated
      }
      if (entry.phase === 'done') return entry.turn.reply
      if (state.state === 'ready') {
        if (!validPreview(state.asset)) return entry.turn.reply
        entry.picture.asset = state.asset
      }
      if (gate?.offer) entry.offer = gate.offer
      entry.turn.reply = gate?.reply ?? imageReply(state)
      entry.phase = state.state === 'pending' ? 'unknown' : 'done'
      if (entry.phase === 'done' && tx.account.drawing?.request === request) delete tx.account.drawing
      await publish(tx, entry, now())
      return entry.turn.reply
    })
  }

  // Called by the indexed background consumer. No contact with the model,
  // neither when a process died before sending nor after a lost response.
  async function review(owner: string) {
    const { proofs, erased, lookups } = await store.locked(owner, async tx => {
      const lookups: NonNullable<ReturnType<typeof claimReceipt>>[] = []
      const proofs: string[] = []
      for (const fund of [tx.account, tx.account.platform]) {
        const hold = fund.budget.hold
        if (!hold) continue
        if (fund.proof?.request === hold.request) { proofs.push(hold.request); continue }
        if (now() - (hold.dispatchedAt ?? hold.started) < 120_000) continue
        if (hold.phase === 'dispatched') hold.phase = 'unresolved'
        const query = claimReceipt(hold, now())
        if (query) lookups.push(query)
        const entry = await tx.entry(hold.request)
        const unsent = hold.phase === 'prepared'
        if (unsent) delete fund.budget.hold
        else hold.phase = 'unresolved'
        if (entry && entry.epoch === tx.account.epoch && entry.phase === 'pending') {
          entry.phase = unsent ? 'done' : 'unknown'
          entry.turn.reply = unsent ? notSent : verifying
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
    if (erased) await status(owner, erased)
  }

  async function execute(owner: string, input: unknown): Promise<InkReply> {
    const command = inkCommand.parse(input)
    const { outstanding, erased } = await store.locked(owner, async tx => {
      const drawing = tx.account.drawing?.request
      const check = drawing && command.epoch === tx.account.epoch && (command.action.kind === 'chat' || command.action.kind === 'draw')
      return { outstanding: tx.account.proof?.request, erased: check && !await tx.entry(drawing) ? drawing : undefined }
    })
    if (erased) {
      // Only inspect a prior receipt. A reset never triggers another draw.
      try { await status(owner, erased) } catch { /* keep the reservation */ }
    }
    if (outstanding && ['chat', 'search', 'cover', 'draw', 'delegate'].includes(command.action.kind)) {
      // start() rechecks the hold under the same account lock before allowing
      // new spend. A ledger outage must not prevent locally revoking consent.
      try { await settleKnown(owner, outstanding) } catch { /* keep proof and hold */ }
    }
    const { job, reply } = await start(owner, command)
    if (!job) return reply
    let attempted = false
    try {
      const post = job.kind === 'chat' ? await model.prepare(job.draft) : null
      if ((job.kind === 'chat' && !post) || !await safeToSend(owner, command, job)) return await mark(owner, command.id, notSent)
      if (job.kind === 'chat' && post) {
        for (let i = 0; ; i++) {
          attempted = true
          let receipt
          try { receipt = await post(onResponse(store, owner, command.id)) }
          catch (error) {
            if (!(error instanceof ProviderRefusal)) throw error
            attempted = false
            if (i || !error.retryMs) return await mark(owner, command.id, notSent)
            const retry = await store.locked(owner, async tx => {
              const hold = tx.account.budget.hold
              if (hold?.request !== command.id || hold.phase !== 'dispatched' || tx.account.proof) return false
              hold.phase = 'prepared'
              delete hold.dispatchedAt
              return true
            })
            if (!retry) return verifying
            await new Promise(resolve => setTimeout(resolve, error.retryMs))
            if (!await safeToSend(owner, command, job)) return await mark(owner, command.id, notSent)
            continue
          }
          // Only local, idempotent persistence may be retried here.
          return await safeRead(() => reconcileModel(owner, command.id, receipt))
        }
      }
      if (job.kind === 'draw' || job.kind === 'submit' || job.kind === 'redeem') {
        const denied = await studio.access(owner)
        if (denied) return await mark(owner, command.id, denied)
      }
      if (job.kind === 'draw') {
        const blocked = await studio.check(owner, now())
        if (blocked) return await mark(owner, command.id, blocked.reply, false, blocked.offer)
        attempted = true
        return await pictureResult(owner, command.id, await pictures.draw(owner, job.picture))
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

  async function status(owner: string, request: string): Promise<InkReply> {
    const { entry, known, drawing } = await store.locked(owner, async tx => ({
      drawing: tx.account.drawing?.request === request ? tx.account.drawing : undefined,
      entry: await tx.entry(request), known: tx.account.proof?.request === request,
    }))
    if (entry?.hidden) return outdated
    if (known) return settleKnown(owner, request)
    if (!entry && drawing) {
      const result = await safeRead(() => pictures.inspect(owner, drawing))
      if (result.state === 'pending') return { text: '上一张图还在核对中。', component: { kind: 'recheck', request } }
      await pictureResult(owner, request, result)
      return { text: '之前的画图请求已经结束。重置前的图片不会回到对话。' }
    }
    if (!entry) return outdated
    if (entry.phase === 'done') return replay(owner, entry)
    if (entry.picture) {
      const state = await safeRead(() => pictures.inspect(owner, entry.picture!))
      if (state.state === 'pending') return entry.turn.reply
      return pictureResult(owner, request, state)
    }
    if (entry.redemption) {
      const used = await safeRead(() => studio.used(owner, request, entry.redemption!))
      return used ? mark(owner, request, usedCard) : entry.turn.reply
    }
    const parent = entry.withdrawing
    const original = parent ? await store.locked(owner, tx => tx.entry(parent)) : entry
    if (!original?.delivery || !parent && original.phase === 'cancel-pending') return replay(owner, entry)
    const state = await safeRead(() => studio.inspect(owner, original.delivery!))
    // An early poll can run before send or withdrawal is allowed to start.
    // An absent queue row or still queued draft is not a failed operation.
    if (state === 'pending' || parent && state === 'queued') return replay(owner, entry)
    return taskResult(owner, request, original.delivery, state, parent, true)
  }

  async function react(owner: string, input: unknown) {
    const event = inkReaction.parse(input)
    return store.locked(owner, tx => reactToTurn(tx, studio, owner, event, now()))
  }

  async function seen(owner: string, input: unknown) {
    const { epoch, through } = inkSeen.parse(input)
    return store.locked(owner, async tx => acknowledgeThrough(tx.account, epoch, through))
  }

  async function view(owner: string, before?: string): Promise<InkView> {
    return store.locked(owner, async tx => {
      const { profile, epoch, version } = tx.account
      const entries = profile ? await tx.recent(40, before) : []
      const turns = profile ? await readableTurns(studio, owner, entries, {
        active: new Set(tx.account.agreements.map(a => a.id)), now: now(),
      }) : []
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
      return { profile, epoch, version, turns, inbox, ...(coverQuestionId && { coverQuestionId }),
        ...(unread.length && { unread }), silence: tx.account.silence }
    })
  }

  async function workMemory(owner: string, novelId: string, sessionId: string) {
    return store.locked(owner, async tx => {
      if (!tx.account.profile || !await studio.target(owner, novelId, sessionId)) return null
      return { epoch: tx.account.epoch, version: tx.account.version,
        facts: visibleNotes(tx.account.notes, novelId, true).map(({ label, value }) => ({ label, value })) }
    })
  }

  // The outbox consumer can be called by an existing clock. No timers are
  // started on import. A saved reminder requires no model call or budget.
  async function due(): Promise<{ owner: string; turnId: string }[]> {
    const moment = now()
    const owners = await store.due(moment, 50)
    const arrivals: { owner: string; turnId: string }[] = []
    for (const owner of owners) {
      const results = await store.locked(owner, async tx => {
        const { account } = tx
        const fired: { owner: string; turnId: string }[] = []
        const retained = []
        for (const a of account.agreements) {
          if (a.kind !== 'remind' || a.due > moment) { retained.push(a); continue }
          if (!account.profile || a.novelId && !await studio.hasBook(owner, a.novelId)) continue
          const id = randomUUID()
          const turn = { id, at: new Date(moment).toISOString(), reply: { text: '到约好的时间了。' + a.text } }
          await publish(tx, { turn, version: account.version, epoch: account.epoch, phase: 'done', notification: 'agreed', scope: a.novelId, fingerprint: hash(a.id) })
          if (a.anchor) {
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
        if (retained.length !== account.agreements.length) account.agreements = retained
        return fired
      })
      arrivals.push(...results)
    }
    return arrivals
  }

  async function observe(owner: string, signal: ChapterSignal) {
    const outstanding = await store.locked(owner, async tx => tx.account.platform.proof?.request)
    if (outstanding) {
      try { await settleKnown(owner, outstanding) } catch { return null }
    }
    const planned = await planObservation(store, studio, model, policy, owner, signal, now())
    if (!planned) return null
    const { id, draft } = planned
    let posted = false
    try {
      const send = await model.prepare(draft)
      const valid = send && await store.locked(owner, async tx => {
        const a = tx.account
        const hold = a.platform.budget.hold
        const plan = await studio.plan(owner)
        if (!hold || hold.phase !== 'prepared' || !plan || hold.plan !== plan || hold.request !== id ||
          hold.epoch !== a.epoch || hold.version !== a.version || a.budget.hold || !dialogueCapacity(a.budget, plan, policy, now()).free ||
          !isDeepStrictEqual(await model.current(), draft.tariff) || !await studio.chapter(owner, signal)) return false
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
    return store.locked(owner, async tx => {
      const entry = await tx.entry(id)
      if (!entry?.notification || entry.hidden || present || entry.epoch !== tx.account.epoch
        || !entry.replySequence || entry.replySequence <= snapshot(tx.account).seen
        || quietNow(tx.account.silence, now(), deviceQuiet)
        || entry.scope && !await studio.hasBook(owner, entry.scope)) return null
      if (entry.notification === 'attention') {
        if (entry.followUp) {
          const parent = entry.turn.resultOf && await tx.entry(entry.turn.resultOf)
          if (!parent || parent.approvalId !== id || !parent.delivery) return null
          const current = await studio.inspect(owner, parent.delivery)
          if (typeof current === 'string' ? current !== 'approval' || parent.approvalKey !== current
            : parent.approvalKey !== current.key) return null
        }
        if ((await replay(owner, entry)).component?.kind !== 'task') return null
      }
      return { turnId: id, kind: entry.notification }
    })
  }

  return { execute, view, review, inbox: (owner: string) => store.inbox(owner), seen, react, status, workMemory, due, observe, notification, reconcileModel }
}
