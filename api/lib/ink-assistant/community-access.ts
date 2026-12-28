import { publishedAnnouncementSchema } from '../../../shared/contracts/site-content.js'
import { chatRef, noticeRef, postRef, type CommunityRef, type Db } from './community-read-projection.js'

const visible = { auditStatus: { not: 'rejected' } } as const
const fields = { id: true, userId: true, content: true, author: { select: { nickname: true } } } as const

type Comment = {
  postId: string | null; targetId: string; rootId: string | null; parentId: string | null
  parent: { postId: string | null; targetId: string } | null
}
export async function visibleComments<T extends Comment>(db: Db, rows: T[]) {
  const roots = [...new Set(rows.flatMap(row => row.rootId && row.rootId !== row.parentId ? [row.rootId] : []))]
  const lookup = roots.length ? await db.comment.findMany({
    where: { id: { in: roots }, ...visible, targetType: 'post', parentId: null, post: visible },
    select: { id: true, postId: true, targetId: true },
  }) : []
  const allowed = new Map(lookup.filter(root => root.postId === root.targetId).map(root => [root.id, root.postId]))
  return rows.filter(row => row.postId && row.postId === row.targetId &&
    (!row.parentId || (row.parent?.postId === row.postId && row.parent.targetId === row.targetId)) &&
    (!row.rootId || row.rootId === row.parentId || allowed.get(row.rootId) === row.postId))
}

// Reconstruct stamps only from currently visible rows. Batch the current page
// by resource type; never load a conversation's history, inbox or full feed.
export async function readableCommunity(db: Db, owner: string, refs: CommunityRef[], now = Date.now()) {
  const allowed = new Set<string>()
  if (!owner || !refs.length) return allowed
  const ids = (...areas: CommunityRef['area'][]) => [...new Set(refs.filter(ref => areas.includes(ref.area)).map(ref => ref.id))]
  const keep = (ref: CommunityRef) => { if (ref.stamp) allowed.add(ref.stamp) }
  const posts = ids('posts')
  if (posts.length) {
    const rows = await db.post.findMany({ where: { id: { in: posts }, ...visible }, select: fields })
    for (const row of rows) keep(postRef(row))
  }
  const comments = ids('comments', 'replies')
  if (comments.length) {
    const rows = await db.comment.findMany({
      where: { id: { in: comments }, ...visible, targetType: 'post', post: visible, OR: [
        { parentId: null }, { parent: { ...visible, targetType: 'post' } },
      ] },
      select: { ...fields, postId: true, targetId: true, parentId: true, rootId: true,
        parent: { select: { postId: true, targetId: true } } },
    })
    for (const row of await visibleComments(db, rows)) keep(postRef(row))
  }
  const personal = ids('personal')
  if (personal.length) {
    const items = await db.userNotification.findMany({
      where: { userId: owner, id: { in: personal }, createdAt: { lte: new Date(now) } },
      select: { id: true, title: true, body: true, createdAt: true },
    })
    for (const row of items) keep(noticeRef('personal', row.id, row.title, row.body, row.createdAt.getTime()))
  }
  const versions = ids('announcement')
  if (versions.length) {
    const items = await db.siteContentVersion.findMany({
      where: { id: { in: versions }, content: { kind: 'announcement', withdrawn: false, deletedAt: null } },
      select: { id: true, publishedAt: true, payload: true, content: { select: { publishedVersionId: true } } },
    })
    for (const item of items) {
      if (item.content.publishedVersionId !== item.id) continue
      const post = publishedAnnouncementSchema.safeParse(item.payload).data
      if (!post) continue
      const start = Math.max(Date.parse(post.startsAt), item.publishedAt.getTime())
      if (start <= now && (!post.endsAt || start < Date.parse(post.endsAt))) {
        keep(noticeRef('announcement', item.id, post.title, post.body, start))
      }
    }
  }
  const rooms = [...new Set(refs.flatMap(ref => ref.conversationId ? [ref.conversationId] : []))]
  if (rooms.length) {
    const messages = refs.flatMap(ref => ref.conversationId && ref.id !== ref.conversationId ? [ref.id] : [])
    const items = await db.conversation.findMany({
      where: { id: { in: rooms }, members: { some: { userId: owner } } },
      select: { id: true, type: true, title: true,
        members: { select: { userId: true, id: true, user: { select: { nickname: true } } } },
        messages: { where: { id: { in: messages } }, select: { id: true, senderId: true, type: true, content: true } } },
    })
    for (const room of items) {
      const member = room.members.find(row => row.userId === owner)
      const peer = room.type === 'direct' ? room.members.find(row => row.userId !== owner) : undefined
      if (!member || (room.type === 'direct' && (room.members.length !== 2 || !peer))) continue
      const peerId = peer?.userId ?? null
      keep(chatRef(room.type, room.id, peerId, member.id, peer?.user.nickname ?? room.title))
      for (const item of room.messages) keep(chatRef(room.type, room.id, peerId, member.id, item))
    }
  }
  return new Set(refs.flatMap(ref => ref.stamp && allowed.has(ref.stamp) ? [ref.stamp] : []))
}
