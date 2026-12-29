import { randomUUID } from 'node:crypto'
import { finishTrace, startTrace } from './run-trace.js'
import type { InkReaction } from '../../../shared/contracts/ink-assistant.js'
import { addressedText } from '../../../shared/ink-work-intent.js'
import { allowance, deferUnknown, hasActiveRequest, reserve, type Policy } from './allowance.js'
import { quietNow } from './attention.js'
import { dialogueCopy, safeFeedbackQuestion } from './conversation-copy.js'
import { recallable } from './archive.js'
import { privateReceipt } from './history.js'
import { sourceFor } from './dialogue.js'
import { delivered, followUp, snapshot } from './inbox.js'
import { dialogueCapacity, fit, type InkModel } from './model.js'
import type { InkStore, ControlJournal, ReactionOffer, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

// The badge is committed before review starts. No text, billing choice or
// ability to run a command is accepted from the client in the second step.
export async function currentFeedback(tx: ControlJournal, owner: string, studio: StudioBridge, offer: ReactionOffer, now: number) {
  const { account } = tx
  const { target, revision, received, version, at } = offer
  if (target.side === 'user' || !account.profile || account.version !== version || now - at > 60_000 ||
      account.drawing || hasActiveRequest(account.budget) || quietNow(account.silence, now, false, account.quietOnce) ||
      snapshot(account).received !== received) return
  if (offer.latest && offer.latest !== await tx.latestVisibleId()) return
  const source = await sourceFor(tx, studio, owner, target)
  const tag = source?.row.turn.reactions?.[target.side]
  if (!source || privateReceipt(source.row) || !recallable(account, source.row, source.row.scope) || !tag?.emoji || tag.revision !== revision || source.row.asked) return
  let previous = source.row.turn.message
  const parent = source.row.turn.resultOf
  if (parent) {
    const origin = await sourceFor(tx, studio, owner, { turnId: parent, side: 'user' })
    if (!origin || origin.row.answeredBy !== source.row.turn.id ||
        !recallable(account, origin.row, source.row.scope)) return
    previous = origin.quote.text
  }
  return { ...source, tag, previous }
}

export async function planFeedback(store: InkStore, studio: StudioBridge, model: InkModel, policy: Policy,
  owner: string, event: InkReaction, now: number) {
  return store.control(owner, async tx => {
    const a = tx.account
    const offer = a.reactionOffer
    if (!offer || !event.emoji || !a.profile || event.epoch !== a.epoch || offer.revision !== event.revision ||
        offer.target.side !== event.target.side || offer.target.turnId !== event.target.turnId) return
    deferUnknown(a)
    deferUnknown(a.platform)
    const source = await currentFeedback(tx, owner, studio, offer, now)
    if (!source || source.tag.emoji !== event.emoji) return
    delete a.reactionOffer
    if (a.platform.budget.hold) return
    const plan = await studio.plan(owner)
    if (!plan || !dialogueCapacity(a.budget, plan, policy, now).free) return
    const pool = allowance(a.platform.budget, plan, policy, now, true)
    if (!pool.free) return
    const tariff = await model.current()
    if (!tariff) return
    const context = { 昵称: a.profile.name, 对方之前说: source.previous?.slice(0, 300),
      我的消息: source.quote.text.slice(0, 600), 有配图: source.picture, 对方贴的表情: source.tag.emoji }
    const proposal = fit([
      { role: 'system', content: '你是启创墨域的私人助理小墨，也认得用户给你的昵称。这是刚收到的表情反馈。多数表情只是回应或对故事的感受，安静收下时返回 null。若结合原话确实觉得对方不满意或困惑，可以针对具体内容轻声问一句。' },
      { role: 'user', content: JSON.stringify(context) },
    ], tariff, pool.free, undefined, undefined, 'cloud')
    if (!proposal) return
    const maxOutput = Math.min(proposal.maxOutput, 120)
    const ceiling = proposal.ceiling - (proposal.maxOutput - maxOutput) * tariff.output
    const id = randomUUID()
    if (!reserve(a.platform.budget, { request: id, epoch: a.epoch, version: a.version, started: now, plan, cap: pool.cap,
      pool: 'proactive', ceiling, tariff }, policy)) return
    await tx.issue(id)
    await tx.save({ turn: { id, at: new Date(now).toISOString(), reply: { text: '' } }, epoch: a.epoch,
      version: a.version, phase: 'pending', feedback: offer, trace: startTrace('proactive', now), hidden: true, fingerprint: 'feedback:' + id })
    return { id, draft: { ...proposal, ceiling, maxOutput } }
  })
}

export async function finishFeedback(tx: ControlJournal, owner: string, studio: StudioBridge, row: RecordEntry,
  valid: boolean, policy: Policy, now: number) {
  const offer = row.feedback
  const question = dialogueCopy(row.accepted?.trim() ?? '')
  row.phase = 'done'
  row.turn.reply = { text: '' }
  finishTrace(row, now)
  delete row.accepted
  await tx.save(row)
  if (!valid || !offer || !question || !/[?？][\s”」]*$/u.test(question)) return
  const source = await currentFeedback(tx, owner, studio, offer, now)
  if (!source || !safeFeedbackQuestion(addressedText(source.previous ?? '', tx.account.profile?.name ?? ''), question)) return
  const plan = await studio.plan(owner)
  if (!plan || !dialogueCapacity(tx.account.budget, plan, policy, now).free) return
  source.tag.question = question
  source.row.asked = true
  await tx.save(source.row)
  await followUp(tx, source.row, { text: question }, now, offer.target.side, delivered(tx.account))
  tx.account.feedbackAt = now
}
