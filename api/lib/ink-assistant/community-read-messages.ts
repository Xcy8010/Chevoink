import { Prisma } from '@prisma/client'
import type { Mark } from './community-read-request.js'
import { answer, chatRef, excerpt, marked, page, pageSize, protectedCopy, type CommunityContext, type CommunityQuery,
  type CommunityReadResult, type ConversationArea, type Item } from './community-read-projection.js'

type Thread = { id: string; membership: string; peerId: string | null; name: string | null; unread: bigint }
const title = (area: ConversationArea) => area === 'direct' ? '私信' : '系统消息'
const unavailable = () => answer('找不到可查看的会话，请重新选择。')

export async function messageCounts({ db, owner }: CommunityContext) {
  // No preview, title, sender or content fields in an unread-count request.
  const rows = await db.$queryRaw<{ area: ConversationArea; count: bigint }[]>`
    SELECT c.type::text AS area, COUNT(*) AS count
      FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id
      JOIN messages msg ON msg.conversation_id = c.id
     WHERE m.user_id = ${owner} AND msg.sender_id <> ${owner}
       AND (m.last_read_at IS NULL OR msg.created_at > m.last_read_at)
     GROUP BY c.type`
  const result = { direct: 0, system: 0 }
  for (const row of rows) result[row.area] = Number(row.count)
  return result
}

async function threads({ db, owner }: CommunityContext, area: ConversationArea, query: CommunityQuery) {
  // The direct channel is a two-person conversation. Do not disambiguate
  // same-name users by exposing a preview or looking up unrelated accounts.
  return db.$queryRaw<Thread[]>`
    SELECT c.id, m.id AS membership, other."peerId", CASE WHEN c.type = 'direct' THEN u.nickname ELSE c.title END AS name,
           unread.n AS unread
      FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN LATERAL (
        SELECT MIN(p.user_id) AS "peerId", COUNT(*) AS n FROM conversation_members p
         WHERE p.conversation_id = c.id AND p.user_id <> ${owner} AND c.type = 'direct'
      ) other ON TRUE
      LEFT JOIN users u ON u.id = other."peerId"
      CROSS JOIN LATERAL (
        SELECT COUNT(*) AS n FROM messages msg
         WHERE msg.conversation_id = c.id AND msg.sender_id <> ${owner}
           AND (m.last_read_at IS NULL OR msg.created_at > m.last_read_at)
      ) unread
     WHERE m.user_id = ${owner} AND c.type::text = ${area}
       AND (c.type <> 'direct' OR other.n = 1)
       ${query.peer ? Prisma.sql`AND u.nickname = ${query.peer}` : Prisma.empty}
       ${query.unread ? Prisma.sql`AND unread.n > 0` : Prisma.empty}
     ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC, c.id DESC
     LIMIT ${pageSize + 1} OFFSET ${(query.page - 1) * pageSize}`
}

function conversation(row: Thread, area: ConversationArea): Item {
  const name = row.name && !protectedCopy(row.name) ? excerpt(row.name, 26) : title(area)
  return {
    ref: chatRef(area, row.id, row.peerId, row.membership, row.name),
    line: `${name} · ${row.unread} 条未读`, link: { kind: 'message', conversationId: row.id, title: name },
  }
}

async function messages(ctx: CommunityContext, area: ConversationArea, query: CommunityQuery): Promise<CommunityReadResult> {
  const { owner, db } = ctx
  const { target } = query
  if (!target?.conversationId || target.area !== area || (area === 'direct' && !target.peerId)) return unavailable()
  const conversationId = target.conversationId
  const member = { id: conversationId, type: area,
    AND: [{ members: { some: { userId: owner } } }, ...(area === 'direct' ? [
      { members: { some: { userId: target.peerId }, every: { userId: { in: [owner, target.peerId!] } } } },
    ] : [])] }
  const mine = await db.conversationMember.findFirst({ where: { userId: owner, conversation: member }, select: { id: true, lastReadAt: true } })
  if (!mine) return unavailable()
  const detail = target.id !== conversationId
  const rows = await db.message.findMany({
    where: { conversationId, conversation: member, id: detail ? target.id : undefined,
      ...(query.unread && { senderId: { not: owner }, createdAt: { gt: mine.lastReadAt ?? new Date(0) } }) },
    select: { id: true, senderId: true, type: true, content: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * pageSize, take: pageSize + 1,
  })
  const items = rows.map((row): Item => {
    const author = area === 'system' ? '系统' : row.senderId === owner ? '我' : '对方'
    const content = !['text', 'system'].includes(row.type) ? '图片或卡片，请在消息页查看。'
      : protectedCopy(row.content) ? '该消息含敏感信息，请在消息页查看。' : excerpt(row.content, detail ? 1200 : 160)
    return { ref: chatRef(area, conversationId, target.peerId ?? null, mine.id, row), line: `${author}「${content}」`,
      link: { kind: 'message', conversationId, messageId: row.id, title: author + '的消息' } }
  })
  return page(ctx, query, title(area) + ' · 从新到旧', items, '未改变会话的已读状态。')
}

export async function readMessages(ctx: CommunityContext, area: ConversationArea, query: CommunityQuery): Promise<CommunityReadResult> {
  if (query.target) return messages(ctx, area, query)
  const items = (await threads(ctx, area, query)).map(row => conversation(row, area))
  if ((query.peer || area === 'system') && query.page === 1 && items.length === 1) {
    return messages(ctx, area, { area, page: 1, unread: query.unread, target: items[0].ref })
  }
  return page(ctx, query, title(area) + '会话', items, '说“查看第一个”可以读取会话内容。')
}

export async function markMessages(ctx: CommunityContext, area: ConversationArea, request: Mark, cutoff: number): Promise<CommunityReadResult> {
  let refs = request.refs
  // Validate the original message stamp in runCommunityRead before resolving
  // an explicit "这个会话" to its containing conversation.
  if (request.wholeConversation) {
    const source = refs?.[0]
    if (!source?.conversationId || refs?.length !== 1) return unavailable()
    refs = [{ ...source, id: source.conversationId }]
  }
  if (request.peer) {
    const query = { area, page: 1, peer: request.peer }
    const items = (await threads(ctx, area, query)).map(row => conversation(row, area))
    if (items.length !== 1) return page(ctx, query, '私信会话', items, '有同名会话，请先核对，再明确指定要标为已读的序号。')
    refs = [items[0].ref]
  }
  if (refs && (!refs.length || refs.some(ref => ref.area !== area || ref.id !== ref.conversationId || (area === 'direct' && !ref.peerId)))) return unavailable()
  const { db, owner } = ctx
  const limit = new Date(cutoff)
  // A selection advances only to the snapshot the author saw. Use the most
  // recent eligible message time, not the wall clock of a delayed follow-up.
  const allowed = refs?.map(ref => area === 'system' ? Prisma.sql`c.id = ${ref.id}` : Prisma.sql`(c.id = ${ref.id}
    AND EXISTS (SELECT 1 FROM conversation_members p WHERE p.conversation_id = c.id AND p.user_id = ${ref.peerId})
    AND NOT EXISTS (SELECT 1 FROM conversation_members p WHERE p.conversation_id = c.id AND p.user_id NOT IN (${owner}, ${ref.peerId})))`)
  const count = await db.$executeRaw`
    UPDATE conversation_members m SET last_read_at = latest.at
      FROM conversations c CROSS JOIN LATERAL (
        SELECT MAX(msg.created_at) AS at FROM messages msg
         WHERE msg.conversation_id = c.id AND msg.sender_id <> ${owner} AND msg.created_at <= ${limit}
      ) latest
     WHERE m.user_id = ${owner} AND m.conversation_id = c.id AND c.type::text = ${area}
       ${allowed ? Prisma.sql`AND (${Prisma.join(allowed, ' OR ')})` : Prisma.empty}
       AND latest.at IS NOT NULL AND (m.last_read_at IS NULL OR m.last_read_at < latest.at)`
  return marked(`${count} 个${title(area)}会话`, count)
}
