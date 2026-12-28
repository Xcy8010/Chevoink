import type { Prisma } from '@prisma/client'
import type { InkLink } from '../../../shared/contracts/ink-assistant.js'
import { assertMessageAllowed } from '../data-access.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { excerpt, protectedCopy } from './community-read-projection.js'
import type { CommunitySendOffer } from './community-send-request.js'
import { stamp } from './craft-plan.js'

type Draft = CommunitySendOffer['draft']
type Db = Prisma.TransactionClient
type Target = {
  stamp: string; title: string; label: string; links?: InkLink[]
  direct?: { peerId: string; conversationId?: string }
}
export const gone = '收件人、目标或权限已变化。没有发送，请重新选择。'
const hidden = (name: string) => !name.trim() || protectedCopy(name) || /[\p{C}]/u.test(name)

async function direct(tx: Db, owner: string, destination: Extract<Draft['destination'], { kind: 'direct' }>, confirm: boolean,
  facts: unknown[]): Promise<Target | string> {
  await assertGovernanceAllowed(owner, 'direct_message', tx)
  const people = await tx.user.findMany({
    where: { bannedAt: null, ...('nickname' in destination ? { nickname: destination.nickname } : { id: destination.peerId }) },
    select: { id: true, nickname: true }, take: 2,
  })
  if (people.length > 1) return '有多位同名用户，请从私信列表指定具体会话。'
  const peer = people[0]
  if (!peer || peer.id === owner || hidden(peer.nickname)) return '没有找到可明确识别的私信收件人。'
  const selected = 'conversationId' in destination ? destination : undefined
  if (confirm) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${peer.id} AND banned_at IS NULL FOR SHARE`
    if (!await tx.user.findFirst({ where: { id: peer.id, nickname: peer.nickname, bannedAt: null }, select: { id: true } })) return gone
  }
  const rooms = await tx.conversation.findMany({
    where: { type: 'direct', id: selected?.conversationId, AND: [
      { members: { some: { userId: owner } } }, { members: { some: { userId: peer.id } } },
    ] },
    select: { id: true }, take: 2,
  })
  if (rooms.length > 1 || selected && !rooms.length) return gone
  const conversationId = rooms[0]?.id
  if (conversationId) {
    if (confirm) {
      await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${conversationId} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM conversation_members WHERE conversation_id = ${conversationId} FOR SHARE`
    }
    const room = await tx.conversation.findFirst({
      where: { id: conversationId, type: 'direct' }, select: { members: { select: { userId: true, id: true }, orderBy: { id: 'asc' } } },
    })
    if (room?.members.length !== 2 || ![owner, peer.id].every(id => room.members.some(item => id === item.userId))) return gone
    if (selected?.messageId) {
      if (confirm) await tx.$queryRaw`SELECT id FROM messages WHERE id = ${selected.messageId} AND conversation_id = ${conversationId} FOR SHARE`
      if (!await tx.message.findFirst({ where: { id: selected.messageId, conversationId }, select: { id: true } })) return gone
    }
    await assertMessageAllowed(owner, conversationId, tx)
    facts.push(room.members.map(member => member.id), selected?.messageId)
  }
  return {
    title: '私信收件人「' + peer.nickname + '」', label: '确认发送私信',
    direct: { peerId: peer.id, conversationId },
    stamp: stamp([...facts, peer.id, peer.nickname, conversationId]),
    ...(conversationId ? { links: [{ kind: 'message', conversationId, title: '核对私信会话' }] } : {}),
  }
}

function preview(author: string, text: string) {
  const who = hidden(author) ? '社区用户' : excerpt(author, 64)
  const what = protectedCopy(text) ? '请打开原文核对' : excerpt(text, 54) || '图片帖'
  return '「' + who + '」的「' + what + '」'
}

export async function sendTarget(tx: Db, owner: string, draft: Draft, confirm: boolean): Promise<Target | string> {
  if (confirm) await tx.$queryRaw`SELECT id FROM users WHERE id = ${owner} FOR SHARE`
  const sender = await tx.user.findFirst({ where: { id: owner, bannedAt: null }, select: { id: true, tokenVersion: true } })
  if (!sender) return gone
  const { destination, content } = draft
  const facts: unknown[] = [sender.id, sender.tokenVersion, destination.kind, content, draft.source?.ref.stamp]
  if (destination.kind === 'direct') return direct(tx, owner, destination, confirm, facts)
  if (destination.kind === 'post') {
    await assertGovernanceAllowed(owner, 'post', tx)
    return { stamp: stamp(facts), title: '发布到墨域公开社区，提交后按社区规则审核。', label: '确认提交帖子' }
  }
  await assertGovernanceAllowed(owner, 'post_comment', tx)
  const { postId, parentId } = destination
  if (confirm) {
    await tx.$queryRaw`SELECT id FROM posts WHERE id = ${postId} FOR UPDATE`
    if (parentId) await tx.$queryRaw`SELECT id FROM comments WHERE id = ${parentId} AND post_id = ${postId} FOR UPDATE`
  }
  const select = { id: true, userId: true, content: true, author: { select: { nickname: true } } }
  const post = await tx.post.findFirst({ where: { id: postId, auditStatus: { not: 'rejected' } }, select })
  if (!post) return gone
  facts.push(post.id, post.userId, post.author.nickname, post.content)
  let title = '评论帖子' + preview(post.author.nickname, post.content)
  if (parentId) {
    const comment = await tx.comment.findFirst({
      where: { id: parentId, postId, targetType: 'post', targetId: postId, auditStatus: { not: 'rejected' } },
      select: { ...select, rootId: true, parentId: true },
    })
    if (!comment) return gone
    facts.push(comment.id, comment.userId, comment.author.nickname, comment.content, comment.parentId, comment.rootId)
    title = '在帖子' + preview(post.author.nickname, post.content) + '下回复' + preview(comment.author.nickname, comment.content)
  }
  return {
    stamp: stamp(facts), title: title + '，提交后按社区规则审核。', label: parentId ? '确认提交回复' : '确认提交评论',
    links: [{ kind: 'post', postId, commentId: parentId, title: parentId ? '核对原评论' : '核对原帖' }],
  }
}
