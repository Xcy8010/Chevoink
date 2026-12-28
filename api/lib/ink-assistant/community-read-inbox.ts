import { readAnnouncementInbox } from '../site-announcement-inbox.js'
import type { Mark, MarkArea } from './community-read-request.js'
import { messageCounts } from './community-read-messages.js'
import { answer, excerpt, marked, noticeRef, page, pageSize, protectedCopy, type CommunityContext, type CommunityQuery,
  type CommunityReadResult, type Item, type NoticeArea } from './community-read-projection.js'

type Notice = { source: 'announcement' | 'personal'; id: string; title: string; body: string; at: number; unread: boolean }
const label = { personal: '个人通知', announcement: '公告', inbox: '站内通知', direct: '私信', system: '系统消息',
  interactions: '互动消息', followers: '新关注' }

async function announcements({ db, owner, now }: CommunityContext): Promise<Notice[]> {
  // Only the bell's currently published versions. Drafts, withdrawn items and
  // future publications cannot be recovered by replaying a previous selection.
  const inbox = await readAnnouncementInbox(owner, db, false)
  return inbox.items.filter(item => Date.parse(item.publishedAt) <= now).map(item => ({
    source: 'announcement', id: item.versionId, title: item.title, body: item.body,
    at: Date.parse(item.publishedAt), unread: item.unread,
  }))
}

function notification(row: Notice, detail: boolean): Item {
  const sensitive = protectedCopy(row.title, row.body)
  const title = sensitive ? label[row.source] : excerpt(row.title, 48)
  const body = sensitive ? '内容涉及敏感信息，请在通知中心查看。' : excerpt(row.body, detail ? 1400 : 96)
  return {
    ref: noticeRef(row.source, row.id, row.title, row.body, row.at),
    line: `${row.unread ? '未读' : '已读'} · ${title}「${body}」`,
    link: { kind: 'notification', source: row.source, notificationId: row.id, title },
  }
}

export async function readInbox(ctx: CommunityContext, area: NoticeArea, query: CommunityQuery): Promise<CommunityReadResult> {
  const { target, unread } = query
  const rows = area === 'personal' ? [] : (await announcements(ctx)).filter(
    item => (!unread || item.unread) && (!target || item.id === target.id))
  const offset = (query.page - 1) * pageSize
  const skip = area === 'announcement' ? 0 : Math.max(0, offset - rows.length)
  if (area !== 'announcement') {
    // PersonalNotification is the app's own inbox. The external mail queue,
    // recipient addresses and delivery snapshots are deliberately not queried.
    const items = await ctx.db.userNotification.findMany({
      where: { userId: ctx.owner, id: target?.id, createdAt: { lte: new Date(ctx.now) }, ...(unread && { readAt: null }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take: offset - skip + pageSize + 1,
      select: { id: true, title: true, body: true, readAt: true, createdAt: true },
    })
    for (const row of items) rows.push({ source: 'personal', id: row.id, title: row.title, body: row.body,
      at: row.createdAt.getTime(), unread: row.readAt === null })
  }
  const start = offset - skip
  const cards = rows.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)).slice(start, start + pageSize + 1)
    .map(row => notification(row, Boolean(target)))
  return page(ctx, query, label[area], cards)
}

export async function markInbox(ctx: CommunityContext, area: NoticeArea, request: Mark, cutoff: number): Promise<CommunityReadResult> {
  const { db, owner } = ctx
  const { refs } = request
  const personal = refs?.filter(ref => ref.area === 'personal').map(ref => ref.id)
  const selected = refs?.filter(ref => ref.area === 'announcement').map(ref => ref.id)
  let count = 0
  if (area !== 'personal' && (!selected || selected.length)) {
    const items = (await announcements(ctx)).filter(item => item.unread && item.at <= cutoff && (!selected || selected.includes(item.id)))
    if (items.length) count += (await db.siteAnnouncementRead.createMany({
      data: items.map(item => ({ userId: owner, versionId: item.id })), skipDuplicates: true,
    })).count
  }
  if (area !== 'announcement' && (!personal || personal.length)) {
    count += (await db.userNotification.updateMany({
      where: { userId: owner, readAt: null, createdAt: { lte: new Date(cutoff) }, ...(personal && { id: { in: personal } }) },
      data: { readAt: new Date(ctx.now) },
    })).count
  }
  return marked(`${count} 条${label[area]}`, count)
}

// Match the interactions and new-follower badges in data/user.ts without
// starting a nested transaction or fetching any user profile or message text.
async function badges({ db, owner }: CommunityContext) {
  const user = await db.user.findUniqueOrThrow({ where: { id: owner }, select: { interactionsSeenAt: true, followersSeenAt: true } })
  const other = { userId: { not: owner }, ...(user.interactionsSeenAt && { createdAt: { gt: user.interactionsSeenAt } }) }
  const followers = await db.userFollow.count({ where: { followingId: owner,
    ...(user.followersSeenAt && { createdAt: { gt: user.followersSeenAt } }) } })
  const likes = await db.postLike.count({ where: { ...other, post: { userId: owner } } })
  const comments = await db.commentLike.count({ where: { ...other, comment: { userId: owner } } })
  const saves = await db.novelFavorite.count({ where: { ...other, novel: { authorId: owner } } })
  const replies = await db.comment.count({ where: { ...other, OR: [
    { targetType: 'novel', novel: { authorId: owner } }, { targetType: 'chapter', chapter: { authorId: owner } },
    { targetType: 'post', post: { userId: owner } }, { parent: { userId: owner } },
  ] } })
  return { followers, interactions: likes + comments + saves + replies }
}

export async function markBadge({ db, owner, now }: CommunityContext, area: 'interactions' | 'followers') {
  const field = area === 'interactions' ? 'interactionsSeenAt' : 'followersSeenAt'
  const at = new Date(now)
  if (!(await badges({ db, owner, now }))[area]) return marked(label[area], 0)
  const { count } = await db.user.updateMany({ where: { id: owner, OR: [{ [field]: null }, { [field]: { lt: at } }] }, data: { [field]: at } })
  return marked(label[area], count)
}

export async function summary(ctx: CommunityContext, area?: MarkArea): Promise<CommunityReadResult> {
  const counts: Partial<Record<MarkArea, number>> = {}
  if (!area || area === 'direct' || area === 'system') Object.assign(counts, await messageCounts(ctx))
  if (!area || area === 'interactions' || area === 'followers') Object.assign(counts, await badges(ctx))
  if (!area || area === 'personal' || area === 'inbox') counts.personal = await ctx.db.userNotification.count({
    where: { userId: ctx.owner, readAt: null, createdAt: { lte: new Date(ctx.now) } },
  })
  if (!area || area === 'announcement' || area === 'inbox') counts.announcement = (await announcements(ctx)).filter(item => item.unread).length
  if (area && area !== 'inbox') return answer(`${label[area]}有 ${counts[area]} 条未读。`)
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
  return answer(`共有 ${total} 条未读。` + (Object.keys(counts) as MarkArea[]).map(key => `${label[key]} ${counts[key]} 条`).join('，') + '。')
}
