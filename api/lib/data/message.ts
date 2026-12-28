import { assertGovernanceAllowed } from '../governance-access.js'
/**
 * 私信会话域数据访问
 * 由 data-access.ts 按域拆分而来（声明顺序与原文件一致）；
 * 本文件为 api/lib/data-access.ts 桶文件的重导出源，禁止绕过桶文件新增消费者。
 */
import type { Prisma } from '@prisma/client'
import type { Conversation, Message, SendMessageRequest } from '../../../shared/contracts/index.js'
import { storeMessageImageDataUrl } from '../message-image-storage.js'
import { DataAccessError, prisma } from '../prisma.js'
import { attachDirectFollowRelations, attachMessageCards, buildPagination, conversationInclude, ensureConversationMember, ensureNonEmptyText, ensureUserExists, toConversation, toMessage } from './internal.js'



/** 创建或复用与目标用户的双人直聊会话；目标用户不存在时返回 null */
export async function createDirectConversationData(
  viewerUserId: string,
  targetUserId: string,
  transaction?: Prisma.TransactionClient,
): Promise<Conversation | null> {
  if (!transaction) return prisma.$transaction(tx => createDirectConversationData(viewerUserId, targetUserId, tx))
  await ensureUserExists(viewerUserId, transaction)

  if (viewerUserId === targetUserId) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '不能给自己发私信。')
  }

  const target = await transaction.user.findUnique({ where: { id: targetUserId }, select: { id: true } })
  if (!target) {
    return null
  }

  // 已存在的双人直聊直接复用，避免重复建会话
  // Both composers share a pair lock to prevent a parallel first contact
  // from creating a second conversation and a separate stranger quota.
  const pair = JSON.stringify(['direct', ...[viewerUserId, targetUserId].sort()])
  await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${pair}, 0))::text`
  const existing = await transaction.conversation.findFirst({
    where: {
      type: 'direct',
      AND: [
        { members: { some: { userId: viewerUserId } } },
        { members: { some: { userId: targetUserId } } },
      ],
    },
    include: conversationInclude,
  })

  if (existing) {
    const [enriched] = await attachDirectFollowRelations([toConversation(existing, viewerUserId)], viewerUserId, transaction)
    return enriched
  }

  const created = await transaction.conversation.create({
    data: {
      type: 'direct',
      members: {
        create: [{ userId: viewerUserId }, { userId: targetUserId }],
      },
    },
    include: conversationInclude,
  })

  const [enriched] = await attachDirectFollowRelations([toConversation(created, viewerUserId)], viewerUserId, transaction)
  return enriched
}



export async function listConversationsData(userId: string, page: number, pageSize: number) {
  await ensureUserExists(userId)

  const [items, total] = await prisma.$transaction([
    prisma.conversation.findMany({
      where: {
        members: {
          some: {
            userId,
          },
        },
      },
      include: conversationInclude,
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.conversation.count({
      where: {
        members: {
          some: {
            userId,
          },
        },
      },
    }),
  ])

  // 按成员 lastReadAt 计算真实未读数（他人发送且晚于上次已读）
  const unreadCounts = await Promise.all(
    items.map((item) => {
      const member = item.members.find((entry) => entry.userId === userId)
      return prisma.message.count({
        where: {
          conversationId: item.id,
          senderId: { not: userId },
          createdAt: { gt: member?.lastReadAt ?? new Date(0) },
        },
      })
    }),
  )

  return {
    items: await attachDirectFollowRelations(
      items.map((item, index) => ({ ...toConversation(item, userId), unreadCount: unreadCounts[index] })),
      userId,
    ),
    pagination: buildPagination(page, pageSize, total),
  }
}



export async function markConversationReadData(
  userId: string,
  conversationId: string,
): Promise<{ conversationId: string; lastReadAt: string }> {
  await ensureConversationMember(userId, conversationId)

  const now = new Date()
  await prisma.conversationMember.updateMany({
    where: { conversationId, userId },
    data: { lastReadAt: now },
  })

  return { conversationId, lastReadAt: now.toISOString() }
}



export async function listMessagesData(userId: string, conversationId: string, page: number, pageSize: number) {
  const conversation = await ensureConversationMember(userId, conversationId)

  const total = await prisma.message.count({
    where: { conversationId },
  })
  // 倒序分页：page 1 = 最新 pageSize 条（聊天窗口默认落在最新对话），page 2 起往前翻历史；
  // 取回后反转回时间正序供前端直接渲染（此前正序 skip 导致长会话永远看不到最新消息）
  const rows = await prisma.message.findMany({
    where: { conversationId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * pageSize,
    take: pageSize,
  })
  const items = rows.reverse()

  const [conversationPayload] = await attachDirectFollowRelations([toConversation(conversation, userId)], userId)

  return {
    conversation: conversationPayload,
    items: await attachMessageCards(items.map(toMessage)),
    pagination: buildPagination(page, pageSize, total),
  }
}



export async function assertMessageAllowed(userId: string, conversationId: string, tx: Prisma.TransactionClient) {
  await assertGovernanceAllowed(userId, 'direct_message', tx)
  const conversation = await ensureConversationMember(userId, conversationId, tx)

  // 防骚扰：未互关的直聊属于陌生消息，单方最多发 3 条，互关后不限
  if (conversation.type === 'direct') {
    const counterpart = conversation.members.find((member) => member.userId !== userId)

    if (counterpart) {
      const followBondCount = await tx.userFollow.count({
        where: {
          OR: [
            { followerId: userId, followingId: counterpart.userId },
            { followerId: counterpart.userId, followingId: userId },
          ],
        },
      })

      if (followBondCount < 2) {
        const sentCount = await tx.message.count({
          where: { conversationId, senderId: userId },
        })

        if (sentCount >= 3) {
          throw new DataAccessError(
            403,
            'STRANGER_MESSAGE_LIMIT',
            '你们还没有互相关注，最多只能发送 3 条陌生消息，等对方回关后再继续聊吧。',
          )
        }
      }
    }
  }

}

export async function sendMessageData(userId: string, conversationId: string, input: SendMessageRequest,
  transaction?: Prisma.TransactionClient): Promise<Message | null> {
  const save = async (tx: Prisma.TransactionClient) => {
    // Keep the membership and stranger-quota checks in the serialized send.
    await tx.$queryRaw`SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id
      WHERE c.id = ${conversationId} AND m.user_id = ${userId} FOR UPDATE OF c`
    await assertMessageAllowed(userId, conversationId, tx)
    ensureNonEmptyText(input.content, 'content')
    // 图片消息：前端传 base64 数据 URL，落盘后正文只存图片地址，避免数据库膨胀
    const content = input.type === 'image' ? await storeMessageImageDataUrl(input.content) : input.content
    const created = await tx.message.create({
      data: {
        conversationId,
        senderId: userId,
        type: input.type,
        content,
        relatedId: input.relatedId ?? null,
      },
    })

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        // 预览列为 VarChar(240)：图片用占位文案，长文本截断防溢出
        lastMessagePreview: input.type === 'image' ? '[图片]' : input.content.slice(0, 200),
        lastMessageAt: created.createdAt,
      },
    })

    return created
  }
  const message = transaction ? await save(transaction) : await prisma.$transaction(save)

  // 回填卡片富数据：发送方乐观替换 pending 消息时直接拿到可渲染的卡片
  const [withCard] = await attachMessageCards([toMessage(message)])
  return withCard
}
