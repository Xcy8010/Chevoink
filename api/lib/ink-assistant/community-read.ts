import type { Prisma } from '@prisma/client'
import { readableCommunity } from './community-access.js'
import { markBadge, markInbox, readInbox, summary } from './community-read-inbox.js'
import { markMessages, readMessages } from './community-read-messages.js'
import { communityPosts } from './community-read-posts.js'
import { answer, type CommunityReadResult } from './community-read-projection.js'
import type { CommunityReadRequest } from './community-read-request.js'

export { communityReadRequest, type CommunityReadRequest } from './community-read-request.js'
export type { CommunityReadState, CommunityReadResult, CommunityRef, CommunityQuery } from './community-read-projection.js'

const clarify = {
  mark: '请明确指定要标为已读的范围，例如“把第一条通知标为已读”或“全部公告标为已读”。私信只能按整个会话标记。',
  private: '只能查看你本人的私信。可以先说“查看我的私信会话”，再选择具体会话。',
  target: '请按刚才列表中的序号选一条，例如“查看第二条”。',
  unsafe: '请使用简短、无敏感信息的关键词查询。',
}

// Only an authenticated author's own request reaches this deterministic
// projection. Never pass the resulting quotes to a model or action parser.
export async function runCommunityRead(db: Prisma.TransactionClient, owner: string, request: CommunityReadRequest,
  now = Date.now()): Promise<CommunityReadResult> {
  const ctx = { db, owner, now }
  const previous = request.context
  if (previous && (previous.owner !== owner || !Number.isFinite(previous.at) || previous.at > now || now - previous.at > 300_000)) {
    return answer('刚才的选择已失效，请重新查看列表。')
  }
  if (request.action === 'clarify') return answer(clarify[request.reason])
  if (request.action === 'summary') return summary(ctx, request.area)
  const refs = request.action === 'mark' ? request.refs
    : [request.query.target, request.query.thread].flatMap(ref => ref ? [ref] : [])
  if (refs?.length) {
    const current = await readableCommunity(db, owner, refs, now)
    if (refs.some(ref => !ref.stamp || !current.has(ref.stamp))) return answer('内容或查看权限已变化，请重新查看列表。')
  }
  if (request.action === 'mark') {
    if (request.refs && (!previous || !request.refs.length)) return answer(clarify.mark)
    const { area } = request
    if (area === 'direct' || area === 'system') return markMessages(ctx, area, request, previous?.at ?? now)
    if (area === 'followers' || area === 'interactions') return markBadge(ctx, area)
    return markInbox(ctx, area, request, previous?.at ?? now)
  }
  const { query } = request
  const { area } = query
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > 1000) return answer('请缩小范围后再查询。')
  if (area === 'direct' || area === 'system') return readMessages(ctx, area, query)
  if (area === 'personal' || area === 'announcement' || area === 'inbox') return readInbox(ctx, area, query)
  return communityPosts(ctx, query)
}
