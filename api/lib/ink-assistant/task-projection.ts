import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { recallable } from './archive.js'
import { activityKind } from './context-facts.js'
import { noLongTermMemory, privateMemory } from './decisions.js'
import { containsCredential } from './disclosure.js'
import { inheritAccess, visibleContext } from './history.js'
import { validPreview } from './private-art.js'
import type { RecordEntry } from './store.js'
import { offerLabel } from './studio-tools.js'
import type { ToolContext } from './tool-contract.js'

// A delayed publication is a mirror, except for private previews explicitly
// moved by the inbox. Check both ends under the same owner lock. Never use a
// copy of a button to recover permissions or to perform an action.
function boundTurn(source: RecordEntry, visible: RecordEntry) {
  return source.phase === 'done' && visible.phase === 'done' && !source.turn.resultOf &&
    source.answeredBy === visible.turn.id && visible.followUp && visible.turn.resultOf === source.turn.id &&
    visible.turn.replyTo?.turnId === source.turn.id && visible.version === source.version &&
    Date.parse(visible.turn.at) >= Date.parse(source.turn.at)
}

async function pendingCard(ctx: ToolContext, row: RecordEntry, byId: Map<string, RecordEntry>) {
  const { tx, owner, studio, now } = ctx
  const card = row.turn.reply.component
  if (!card || row.phase !== 'done' || row.actionConsumedBy || row.version !== tx.account.version) return
  const proofs = [row]
  const live = (deadline: number, minutes: number) => deadline > now && deadline <= now + minutes * 60000
  if (row.answeredBy) {
    const tail = byId.get(row.answeredBy)
    if (!tail || !boundTurn(row, tail) || tail.actionConsumedBy ||
        !isDeepStrictEqual(card, tail.turn.reply.component) ||
        !isDeepStrictEqual(row.actionOffer, tail.actionOffer) || !isDeepStrictEqual(row.studioOffer, tail.studioOffer)) return
    proofs.push(tail)
  }
  if (row.turn.resultOf) {
    const origin = byId.get(row.turn.resultOf)
    if (!origin || !boundTurn(origin, row) || origin.actionConsumedBy ||
        !['profileAvatar', 'communitySend', 'authorModel'].includes(card.kind)) return
    proofs.push(origin)
  }
  if (card.kind === 'action') {
    const offer = row.actionOffer
    const origin = row.actionSource ? byId.get(row.actionSource) : row
    if (!offer || !origin?.turn.message || origin.phase !== 'done' || origin.version !== row.version ||
        !live(offer.deadline, 5) || offer.label !== card.label || offer.detail !== card.detail ||
        row.actionSource && (!row.followUp || row.turn.replyTo?.turnId !== origin.turn.id)) return
    const action = offer.action
    if (offer.traceIndex !== undefined && origin.tools?.steps[offer.traceIndex]?.state !== 'pending' ||
        (action.kind === 'quiet' || action.kind === 'contact' || action.kind === 'letter' || action.kind === 'historyDocument' || action.kind === 'renameBook' || action.kind === 'mission' || action.kind === 'workbench') && (action.owner !== owner || action.origin !== origin.turn.id) ||
      action.kind === 'publicProfile' && (action.owner !== owner || action.origin !== origin.turn.id) ||
        action.kind === 'restore' && (action.owner !== owner || action.originId !== origin.turn.id)) return
    if (row !== origin) proofs.push(origin)
    return { proofs, type: action.kind, task: ['submit', 'pause', 'withdraw'].includes(action.kind) }
  }
  if (card.kind === 'studio') {
    const offer = row.studioOffer
    if (offer && live(offer.deadline, 5) && offer.sender === tx.account.profile?.name &&
        offerLabel(offer) === card.label && row.turn.message) return { proofs, type: 'studio', task: true, menu: true }
    return
  }
  if (card.kind === 'studio-limit') {
    const offer = row.offer
    if (!offer?.cardId || !offer.cycle || offer.usedBy || !live(offer.deadline, 5) || !card.next.includes('confirm-card')) return
    // Only the latest visible menu can reach this point. Re-read eligibility
    // without replacing the original deadline or consuming the card.
    const current = await studio.check(owner, now, offer.requested)
    if (!current?.offer || current.offer.cardId !== offer.cardId || current.offer.cycle !== offer.cycle ||
        current.offer.usedBy || current.offer.deadline <= now || current.reply.component?.kind !== 'studio-limit' ||
        !current.reply.component.next.includes('confirm-card')) return
    return { proofs, type: '重置卡', menu: true }
  }
  if (card.kind === 'books') {
    const choice = row.choice
    if (tx.account.coverQuestionId !== row.turn.id || !choice?.books.length || choice.used || !live(choice.deadline, 15) ||
        card.options.length !== choice.books.length || !!card.askTitle !== (choice.books.length > 1) ||
        choice.books.some((book, i) => card.options[i].id !== book.id || card.options[i].title !== book.title)) return
    const image = byId.get(choice.source)
    const asset = image?.picture?.asset
    if (!image || image.phase !== 'done' || !asset || !validPreview(asset) || asset.url !== card.url) return
    proofs.push(image)
    return { proofs, type: '作品封面', selecting: !!card.askTitle }
  }
  const preview = card.kind === 'craft' ? row.craftOffer : card.kind === 'authorModel' ? row.authorModelOffer :
    card.kind === 'communitySend' && row.communityPrivate && row.turn.reply.plain ? row.communitySendOffer : undefined
  // Avatar approval requires the preview itself to remain the latest row.
  // Opening this new request already superseded that grant.
  if (preview && preview.owner === owner && preview.turnId === row.turn.id && preview.deadline > now) {
    return { proofs, type: '私密操作', menu: true }
  }
}

export async function taskProjection(ctx: ToolContext) {
  const { tx, studio, owner, entry, now } = ctx
  const candidates = await tx.taskRows(now, entry.turn.id)
  const rows = candidates.slice(0, 40)
  const links = new Set(rows.flatMap(row => [row.answeredBy, row.turn.resultOf, row.actionSource, row.choice?.source])
    .filter((id): id is string => !!id && z.uuid().safeParse(id).success))
  for (const row of rows) links.delete(row.turn.id)
  const related = links.size ? await tx.entries([...links]) : []
  const visible = await visibleContext(studio, owner, [...rows, ...related].filter(row =>
    row.turn.id !== entry.turn.id && row.epoch === tx.account.epoch && !row.hidden &&
    row.version <= tx.account.version && Date.parse(row.turn.at) <= now))
  const byId = new Map(visible.map(row => [row.turn.id, row]))
  const list = []
  let truncated = candidates.length > rows.length
  let canReadTasks: boolean | undefined
  for (const row of rows) {
    if (!byId.has(row.turn.id)) continue
    const card = row.turn.reply.component
    const pending = await pendingCard(ctx, row, byId)
    const running = card?.kind === 'task' && ['queued', 'pending', 'running'].includes(card.status)
    if (!pending && row.phase === 'done' && !running &&
        (tx.account.assistantMemoryDisabled || !row.picture && !row.delivery && !row.pause && !row.redemption)) continue
    const task = row.delivery || row.pause || row.withdrawing || card?.kind === 'task' || pending?.task
    if (task && !(canReadTasks ??= await studio.accountAllowed(owner, ['task_context_list']))) continue
    if (list.length >= 8) { truncated = true; break }
    if (task || pending?.type === '重置卡') {
      entry.readTools = [...new Set([...(entry.readTools ?? []), task ? 'task_context_list' : 'account_credits'])]
    }
    inheritAccess(entry, pending?.proofs ?? [row])
    const target = card?.kind === 'task' ? card.target : undefined
    // Preserve the existing authorized handoff summary. No preview text,
    // receipt IDs, private card contents or uncommitted prompts are sent.
    const goal = !pending && row.delivery?.mode === 'delegate' && !row.delivery.attachments &&
      recallable(tx.account, row, row.scope) && !row.tools?.private && (row.phase === 'done' || row.phase === 'queued')
      ? row.turn.message : undefined
    const status = pending ? pending.selecting ? '等待选书' : '等待确认' :
      row.phase === 'unknown' || row.phase === 'cancel-pending' ? row.phase : card?.kind === 'task' ? card.status : row.phase
    list.push({ at: row.turn.at, status, step: row.work, reported: row.phase === 'done' && !!(row.answeredBy || row.turn.reply.text || card),
      work: target?.novelTitle, session: target?.title, ...(pending?.menu && { notice: '原菜单可能需重新预览' }),
      type: pending?.type ?? (card && card.kind !== 'recheck' ? card.kind : activityKind(row)),
      request: goal && !containsCredential(goal) && !privateMemory(goal) && !noLongTermMemory(goal) ? goal.slice(0, 120) : undefined })
  }
  return { data: truncated ? { items: list, truncated, notice: '仅部分可见记录，可进一步按会话或原请求核实。' } : list }
}
