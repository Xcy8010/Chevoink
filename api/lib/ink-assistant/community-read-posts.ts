import type { Prisma } from '@prisma/client'
import { visibleComments } from './community-access.js'
import { answer, excerpt, page, pageSize, postRef, protectedCopy, type CommunityContext, type CommunityQuery,
  type CommunityReadResult, type Item, type PublicEntry } from './community-read-projection.js'

// Match public post and comment visibility in governance-cases.ts. The app's
// publication path initially assigns pending even to live community posts.
const visible = { auditStatus: { not: 'rejected' } } as const
const postFields = { id: true, userId: true, content: true, author: { select: { nickname: true } } } as const
const recent = [{ createdAt: 'desc' }, { id: 'desc' }] as const

function card(row: PublicEntry, detail: boolean): Item {
  const ref = postRef(row)
  const { area } = ref
  const label = area === 'posts' ? '帖子' : area === 'comments' ? '评论' : '回复'
  const postId = row.postId ?? row.id
  const name = protectedCopy(row.author.nickname) ? '社区用户' : excerpt(row.author.nickname, 24)
  const content = protectedCopy(row.content) ? '该内容含敏感信息，请在社区查看。' : excerpt(row.content, detail ? 1400 : 96) || '图片帖'
  const title = name + '的' + label
  return {
    ref,
    line: `${title}「${content}」`,
    link: { kind: 'post', postId, ...(row.postId && { commentId: row.id }), title },
  }
}

// Escape PostgreSQL LIKE metacharacters. Searching for "_" or "%" should
// match the literal text, never silently widen the requested scope.
function contains(keyword: string) {
  return { contains: keyword.replace(/[\\_%]/gu, '\\$&'), mode: 'insensitive' as const }
}

export async function communityPosts(ctx: CommunityContext, query: CommunityQuery): Promise<CommunityReadResult> {
  const { owner, db } = ctx
  const { keyword, scope, target, thread, area } = query
  const paging = { skip: (query.page - 1) * pageSize, take: pageSize + 1 }
  if (area === 'posts') {
    const term = keyword && contains(keyword)
    const where: Prisma.PostWhereInput = {
      ...visible, id: target?.id, ...(scope === 'mine' && { userId: owner }),
      ...(term && { OR: [{ content: term }, { topic: { name: term } }, { topicLinks: { some: { topic: { name: term } } } },
        { author: { nickname: term } }] }),
    }
    const byOwner = { where: { userId: owner, post: where }, select: { post: { select: postFields } }, orderBy: [...recent], ...paging }
    const rows = scope === 'liked' ? (await db.postLike.findMany(byOwner)).map(r => r.post)
      : scope === 'saved' ? (await db.postBookmark.findMany(byOwner)).map(r => r.post)
        : await db.post.findMany({ where, select: postFields, orderBy: [...recent], ...paging })
    const title = scope === 'mine' ? '我发布的帖子' : scope === 'liked' ? '我点赞的帖子' : scope === 'saved' ? '我收藏的帖子' : '社区帖子'
    return page(ctx, query, title, rows.map(row => card(row, Boolean(target))))
  }
  const postId = thread?.postId ?? target?.postId
  const replies = area === 'replies'
  if (thread && !postId) return answer('需要先选一条公开帖子或评论。')
  if (thread && thread.area !== 'posts') {
    const root = await db.comment.findFirst({
      where: { id: thread.id, postId, targetId: postId, targetType: 'post', ...visible, post: visible },
      select: { id: true },
    })
    if (!root) return answer('这条评论已不可用。')
  }
  const where: Prisma.CommentWhereInput = {
    ...visible, id: target?.id, targetType: 'post', postId: postId ?? { not: null }, targetId: postId,
    post: { ...visible, ...(scope === 'received' && !replies && { userId: owner }) },
    parentId: replies ? { not: null } : null,
    ...(replies && { parent: { ...visible, targetType: 'post', postId, ...(scope === 'received' && { userId: owner }) } }),
    ...(thread && replies && { OR: [{ parentId: thread.id }, { rootId: thread.id }] }),
    ...(keyword && { content: contains(keyword) }),
    ...(scope === 'mine' && { userId: owner }),
    ...(scope === 'received' && { userId: { not: owner } }),
    ...(scope === 'liked' && { likes: { some: { userId: owner } } }),
  }
  const rows = await db.comment.findMany({ where, select: { ...postFields, postId: true, parentId: true, rootId: true, targetId: true,
    parent: { select: { postId: true, targetId: true } } },
    orderBy: [...recent], ...paging })
  const title = (scope === 'mine' ? '我发的' : scope === 'liked' ? '我点赞的' : scope === 'received' ? '我收到的' : '社区') +
    (replies ? '回复' : '评论')
  return page(ctx, query, title, (await visibleComments(db, rows)).map(row => card(row, Boolean(target))))
}
