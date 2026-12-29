import type { Prisma } from '@prisma/client'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { createCommentSchema, createPostSchema } from '../../../shared/contracts/index.js'
import { createCommentData, createDirectConversationData, createPostData, sendMessageData } from '../data-access.js'
import { DataAccessError } from '../prisma.js'
import { validCommunityText, type CommunitySendOffer, type CommunitySendRequest } from './community-send-request.js'
import { gone, sendTarget } from './community-send-target.js'
import { readableCommunity } from './community-access.js'

export { type CommunitySendOffer, type CommunitySendRequest } from './community-send-request.js'

type Receipt = { reply: InkReply; offer?: CommunitySendOffer; error?: 'conflict' | 'denied'; choice?: 'cancelled' | 'committed' }
const refuse = (text: string, error: Receipt['error'] = 'conflict'): Receipt => ({ reply: { text, plain: true }, error })
const stale = '这次预览已过期或内容有变化。没有发送，请重新预览。'

// The owner-locked journal validates and consumes the source card in this
// transaction. Only text is allowed. No upload, notification transport, model
// or other external call can run between the write and its durable receipt.
export async function runCommunitySend(tx: Prisma.TransactionClient, owner: string, request: CommunitySendRequest,
  context: { turnId: string; now: number }): Promise<Receipt> {
  if (request.kind === 'clarify') return refuse(request.need === 'body'
    ? '请在冒号后写出要发送的完整原文。预览并点击确认后才会提交。'
    : '请明确指定收件人、帖子或评论。可以先查看对应列表，再按序号指定。')
  const original = 'offer' in request ? request.offer : undefined
  if (original && (original.version !== 1 || original.owner !== owner || original.deadline <= context.now ||
    original.deadline > context.now + 300_000)) return refuse(stale)
  if (request.kind === 'cancel') return { reply: { text: '已取消，没有发送。', plain: true }, choice: 'cancelled' }
  const draft = request.kind === 'preview' ? request : request.offer.draft
  const { source, destination, content } = draft
  const referenced = destination.kind === 'comment' || destination.kind === 'direct' && 'conversationId' in destination
  if (referenced !== !!source || source && !source.ref?.stamp) return refuse(stale)
  if (!validCommunityText(content) || source && (source.owner !== owner || source.at > context.now ||
    context.now - source.at > 300_000)) return refuse(stale)
  let target: Awaited<ReturnType<typeof sendTarget>>
  try {
    target = await sendTarget(tx, owner, draft, !!original)
  } catch (error) {
    if (error instanceof DataAccessError) {
      if (error.code === 'STRANGER_MESSAGE_LIMIT') return refuse('对方尚未与你互相关注，已达到 3 条陌生消息上限。没有发送。', 'denied')
      if (error.code === 'ACCOUNT_FEATURE_RESTRICTED') return refuse('当前账号的这项社区功能受到限制。没有发送。', 'denied')
      if (['CONVERSATION_FORBIDDEN', 'CONVERSATION_NOT_FOUND'].includes(error.code)) return refuse(gone)
    }
    throw error
  }
  if (typeof target === 'string') return refuse(target)
  // Recheck after target locks. The source may have changed since it was
  // read, even before the author asked for this preview.
  if (source && !((await readableCommunity(tx, owner, [source.ref])).has(source.ref.stamp!))) return refuse(stale)
  if (!original) {
    const deadline = Math.min(context.now, source?.at ?? context.now) + 300_000
    return {
      offer: { version: 1, owner, turnId: context.turnId, deadline, stamp: target.stamp, draft },
      reply: { text: target.title + '\n请核对下方完整原文，点击确认后才会提交。\n\n' + content,
        plain: true, links: target.links, component: { kind: 'communitySend', label: target.label } },
    }
  }
  if (request.kind !== 'confirm' || original.stamp !== target.stamp) return refuse(stale)
  if (destination.kind === 'post') {
    const input = createPostSchema.parse({ content })
    const post = await createPostData(owner, input, tx)
    return { choice: 'committed', reply: { text: '帖子已提交，审核状态请在社区查看。', plain: true,
      links: [{ kind: 'post', postId: String(post.id), title: '查看帖子' }] } }
  }
  if (destination.kind === 'comment') {
    const input = createCommentSchema.parse({ targetType: 'post', targetId: destination.postId, parentId: destination.parentId, content })
    const comment = await createCommentData(owner, input, tx)
    const label = destination.parentId ? '回复' : '评论'
    return { choice: 'committed', reply: { text: label + '已提交，审核状态请在社区查看。', plain: true,
      links: [{ kind: 'post', postId: destination.postId, commentId: String(comment.id), title: '查看' + label }] } }
  }
  if (!target.direct) return refuse(gone)
  const { peerId } = target.direct
  let conversationId = target.direct.conversationId
  if (!conversationId) {
    const conversation = await createDirectConversationData(owner, peerId, tx)
    if (!conversation || conversation.counterpart?.id !== peerId) throw new DataAccessError(409, 'CONVERSATION_CHANGED', gone)
    conversationId = String(conversation.id)
  }
  const sent = await sendMessageData(owner, conversationId, { type: 'text', content }, tx)
  if (!sent || sent.content !== content) throw new DataAccessError(409, 'CONVERSATION_CHANGED', gone)
  return { choice: 'committed', reply: { text: '私信已发送。', plain: true, messagesChanged: true,
    links: [{ kind: 'message', conversationId, messageId: String(sent.id), title: '查看私信' }] } }
}
