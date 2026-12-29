import { project } from '../unit/ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { type CommunityReadRequest, type CommunityReadResult, runCommunityRead, type CommunityReadState } from '../../api/lib/ink-assistant/community-read.js'
import { readableCommunity } from '../../api/lib/ink-assistant/community-access.js'

type Db = Prisma.TransactionClient
const now = Date.now()
const before = (ms: number) => new Date(now - ms)
const suffix = () => randomUUID().replace(/[\d-]/gu, 'x').slice(0, 10)

// In the isolated test DB use real relation constraints, synthetic users
// and an unconditional rollback, including any read-state mutations.
async function isolated(run: (tx: Db, owner: string, other: string, third: string) => Promise<void>) {
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  const rollback = new Error('discard community fixtures')
  await prisma.$transaction(async tx => {
    await tx.user.createMany({ data: ids.map((id, i) => ({ id, nickname: i === 0 ? '主角' : '同名鱼', passwordHash: 'test-only', createdAt: before(60_000) })) })
    await run(tx, ids[0], ids[1], ids[2])
    throw rollback
  }, { timeout: 20000 }).catch(error => { if (error !== rollback) throw error })
}

function client(tx: Db, owner: string) {
  return async (text: string, args: { count?: boolean; [key: string]: unknown }, previous?: CommunityReadState, at = now): Promise<CommunityReadResult> => {
    const { count, ...input } = args
    const name = count ? 'community_unread' : args.target ? 'community_mark_read' : 'community_read'
    const { request, result } = await project(text, name, input, { communityRead: previous }, owner, at)
    if (!request) {
      expect(result.status).toBe('failed')
      return runCommunityRead(tx, owner, { action: 'clarify', reason: 'target' }, at)
    }
    return runCommunityRead(tx, owner, request as CommunityReadRequest, at)
  }
}

it('keeps community search, scoped collections and nested replies public and rechecks the post', () =>
  isolated(async (tx, owner, other) => {
    const ask = client(tx, owner)
    const word = '初稿' + suffix()
    const add = (userId: string, content: string, auditStatus: 'approved' | 'pending' | 'rejected') =>
      tx.post.create({ data: { userId, content, auditStatus, excerpt: '摘要' } })
    const post = await add(other, word + '新贴', 'pending')
    const mine = await add(owner, '我的发布', 'approved')
    await add(other, word + '不可见', 'rejected')
    await tx.postLike.create({ data: { userId: owner, postId: post.id } })
    await tx.postBookmark.createMany({ data: [{ userId: owner, postId: post.id }, { userId: other, postId: mine.id }] })
    const base = { postId: post.id, targetId: post.id, targetType: 'post' as const }
    const comment = await tx.comment.create({ data: { ...base, userId: owner, content: '转折自然' } })
    const reply = await tx.comment.create({ data: { ...base, userId: other, content: '谢谢反馈', parentId: comment.id, rootId: comment.id } })
    await tx.comment.create({ data: { ...base, userId: other, content: '隐藏评论', auditStatus: 'rejected' } })
    const search = await ask(`在社区搜索“${word}”`, { area: 'posts', keyword: word })
    expect(search.state?.refs.map(r => r.id)).toEqual([post.id])
    expect(search.reply.text).not.toContain('不可见')
    for (const [text, scope] of [['查看我的收藏帖子', 'saved'], ['我点赞的帖子', 'liked']]) expect((await ask(text, { area: 'posts', scope })).state?.refs.map(r => r.id)).toEqual([post.id])
    expect((await ask('查看我发的帖子', { area: 'posts', scope: 'mine' })).state?.refs.map(r => r.id)).toEqual([mine.id])
    const comments = await ask('看第一条的评论', { area: 'comments', index: 1 }, search.state)
    expect(comments.state?.refs.map(r => r.id)).toEqual([comment.id])
    const replies = await ask('看第一条的回复', { area: 'replies', index: 1 }, comments.state)
    expect(replies.reply.text).toContain('谢谢反馈')
    expect(replies.reply.links?.[0]).toMatchObject({ kind: 'post', postId: post.id, commentId: reply.id })
    expect((await ask('谁回复了我', { area: 'replies', scope: 'received' })).reply.text).toContain('谢谢反馈')
    await tx.post.update({ where: { id: post.id }, data: { auditStatus: 'rejected' } })
    expect((await ask('查看第一条', { area: 'replies', index: 1 }, replies.state)).reply.text).not.toContain('谢谢反馈')
    expect((await ask('查看我的收藏帖子', { area: 'posts', scope: 'saved' })).state).toBeUndefined()
  }))

it('counts only member unread messages, handles duplicate names and never reads or marks a different conversation', () =>
  isolated(async (tx, owner, other, third) => {
    const ask = client(tx, owner)
    const create = (a: string, b: string, time: number) => tx.conversation.create({ data: {
      type: 'direct', members: { create: [{ userId: a }, { userId: b }] }, lastMessageAt: before(time),
    } })
    const first = await create(owner, other, 5000)
    const second = await create(owner, third, 10000)
    const unrelated = await create(other, third, 2000)
    const sent = (conversationId: string, senderId: string, content: string, time: number) =>
      tx.message.create({ data: { conversationId, senderId, type: 'text', content, createdAt: before(time) } })
    await sent(first.id, owner, '我的回复', 11000)
    await sent(first.id, other, '安全通知 密码 confidential', 7000)
    await sent(first.id, other, '我读完了第二章', 5000)
    await sent(second.id, third, '另一位同名读者', 10000)
    await sent(unrelated.id, third, '不可读取的私信', 2000)
    const unread = await ask('我还有多少条未读私信', { area: 'direct', count: true })
    expect(unread.reply.text).toContain('3 条未读')
    expect(unread.state).toBeUndefined()
    const chats = await ask('查看同名鱼的私信', { area: 'direct', peer: '同名鱼' })
    expect(chats.state?.refs.map(r => r.id)).toEqual([first.id, second.id])
    expect(JSON.stringify(chats)).not.toMatch(/第二章|同名读者|不可读取|confidential/u)
    const read = await ask('查看第一个', { area: 'direct', index: 1 }, chats.state)
    expect(read.reply.text).toContain('我读完了第二章')
    expect(JSON.stringify(read)).not.toMatch(/同名读者|不可读取|confidential/u)
    expect(await tx.conversationMember.count({ where: { userId: owner, lastReadAt: { not: null } } })).toBe(0)
    await sent(first.id, other, '随后到达的新消息', -500)
    expect((await ask('把第一个私信会话标为已读', { area: 'direct', target: 'item', index: 1 }, chats.state, now + 1000)).changed).toBe(true)
    expect((await ask('有几条未读私信', { area: 'direct', count: true }, undefined, now + 1000)).reply.text).toContain('2 条未读')
    const peer = await ask('查看第二个', { area: 'direct', index: 2 }, chats.state, now + 1000)
    const detail = await ask('查看第一条', { area: 'direct', index: 1 }, peer.state, now + 1000)
    expect((await ask('把这条标为已读', { area: 'direct', target: 'item', index: 1 }, detail.state, now + 1000)).changed).toBeUndefined()
    expect((await ask('把这个会话标为已读', { area: 'direct', target: 'conversation', index: 1 }, detail.state, now + 1000)).changed).toBe(true)
    expect((await ask('有几条未读私信', { area: 'direct', count: true }, undefined, now + 1000)).reply.text).toContain('1 条未读')
    await sent(second.id, third, '另一条新消息', -1200)
    const wrong: CommunityReadState = { ...chats.state!, refs: [{ area: 'direct', id: unrelated.id, conversationId: unrelated.id, peerId: third }] }
    expect((await ask('查看第一个', { area: 'direct', index: 1 }, wrong)).state).toBeUndefined()
    expect((await ask('把第一个私信会话标为已读', { area: 'direct', target: 'item', index: 1 }, wrong)).changed).toBeUndefined()
    await tx.conversationMember.deleteMany({ where: { userId: owner, conversationId: first.id } })
    expect((await ask('查看第一个', { area: 'direct', index: 1 }, chats.state)).state).toBeUndefined()
    expect((await ask('把全部私信标为已读', { area: 'direct', target: 'all' }, undefined, now + 2000)).changed).toBe(true)
    expect(await tx.conversationMember.count({ where: { userId: { not: owner }, lastReadAt: { not: null } } })).toBe(0)
  }))

it('shows only safe owner mail and current bell versions, scoped marking cannot spill onto newly arrived notifications', () =>
  isolated(async (tx, owner, other) => {
    const ask = client(tx, owner)
    const mail = (userId: string, title: string, body: string, time: number) =>
      tx.userNotification.create({ data: { userId, title, body, createdAt: before(time) } })
    const safe = await mail(owner, '活动提醒', '活动将在周五开始', 5000)
    await mail(owner, '验证登录', '秘密内容', 6000)
    await mail(other, '他人通知', '他人正文', 4000)
    const list = await ask('查看站内通知邮件', { area: 'personal' })
    expect(list.reply.text).toContain('活动将在周五开始')
    expect(JSON.stringify(list)).not.toMatch(/验证登录|秘密内容|他人正文|他人通知/u)
    expect(await tx.userNotification.count({ where: { userId: owner, readAt: null } })).toBe(2)
    await mail(owner, '新通知', '稍后到达', -200)
    expect((await ask('把第一条标为已读', { area: 'personal', target: 'item', index: 1 }, list.state, now + 500)).changed).toBe(true)
    expect(await tx.userNotification.findFirst({ where: { id: safe.id, userId: owner } })).toMatchObject({ readAt: before(-500) })
    expect((await ask('把第一条标为已读', { area: 'personal', target: 'item', index: 1 }, list.state, now + 600)).changed).toBeUndefined()
    expect(await tx.userNotification.count({ where: { userId: other, readAt: null } })).toBe(1)
    expect(await tx.userNotification.count({ where: { userId: owner, readAt: null } })).toBe(2)
    const content = await tx.siteContent.create({ data: { kind: 'announcement', key: randomUUID(), draft: { title: '仅草稿' } } })
    const version = await tx.siteContentVersion.create({ data: { contentId: content.id, contentVersion: 1, hash: 'test', publishedAt: before(1000),
      payload: { scope: 'both', title: '活动公告', body: '报名已开放', startsAt: before(1000).toISOString(), endsAt: null, dismissal: { mode: 'version' } },
    } })
    await tx.siteContent.update({ where: { id: content.id }, data: { publishedVersionId: version.id } })
    const announcements = await ask('查看未读公告', { area: 'announcement', unread: true })
    expect(announcements.reply.text).toContain('报名已开放')
    expect(announcements.reply.text).not.toContain('仅草稿')
    const selected = announcements.state!.refs.findIndex(ref => ref.id === version.id) + 1
    expect(selected).toBeGreaterThan(0)
    const current = announcements.state!.refs[selected - 1]
    expect((await readableCommunity(tx, owner, [current])).has(current.stamp!)).toBe(true)
    await tx.siteContent.update({ where: { id: content.id }, data: { withdrawn: true } })
    expect((await readableCommunity(tx, owner, [current])).size).toBe(0)
    expect((await ask(`把第${selected}条公告标为已读`, { area: 'announcement', target: 'item', index: selected }, announcements.state)).changed).toBeUndefined()
    await tx.siteContent.update({ where: { id: content.id }, data: { withdrawn: false } })
    expect((await ask(`把第${selected}条公告标为已读`, { area: 'announcement', target: 'item', index: selected }, announcements.state)).changed).toBe(true)
    expect(await tx.siteAnnouncementRead.count({ where: { versionId: version.id, userId: owner } })).toBe(1)
    expect(await tx.siteAnnouncementRead.count({ where: { versionId: version.id, userId: other } })).toBe(0)
  }))

it('separates the system conversation from interaction badges and new followers in a combined unread summary', () =>
  isolated(async (tx, owner, other) => {
    const ask = client(tx, owner)
    await tx.userFollow.create({ data: { followerId: other, followingId: owner, createdAt: before(5000) } })
    const post = await tx.post.create({ data: { userId: owner, content: '作者的帖子', excerpt: '帖子' } })
    await tx.postLike.create({ data: { postId: post.id, userId: other, createdAt: before(4500) } })
    await tx.conversation.create({ data: { type: 'system', members: { create: [{ userId: owner }] },
      messages: { create: [{ type: 'system', senderId: other, content: '系统内容', createdAt: before(4000) }] } } })
    const summary = await ask('有多少未读消息', { count: true })
    for (const badge of ['系统消息 1 条', '互动消息 1 条', '新关注 1 条']) expect(summary.reply.text).toContain(badge)
    expect(summary.reply.text).not.toContain('系统内容')
    expect((await ask('查看系统消息', { area: 'system' })).reply.text).toContain('系统内容')
    expect((await ask('把全部互动消息标为已读', { area: 'interactions', target: 'all' })).changed).toBe(true)
    expect((await ask('把全部新关注标为已读', { area: 'followers', target: 'all' })).changed).toBe(true)
    const updated = await ask('未读汇总', { count: true })
    for (const badge of ['系统消息 1 条', '互动消息 0 条', '新关注 0 条']) expect(updated.reply.text).toContain(badge)
    expect((await ask('把所有系统消息标为已读', { area: 'system', target: 'all' })).changed).toBe(true)
    expect((await ask('未读汇总', { count: true })).reply.text).toContain('系统消息 0 条')
  }))

it('revalidates a mixed historical page by current content, membership and permission rather than its old position', () =>
  isolated(async (tx, owner, other) => {
    const ask = client(tx, owner)
    const post = await tx.post.create({ data: { userId: owner, content: '曾经的标题', excerpt: '标题' } })
    const comment = await tx.comment.create({ data: { userId: owner, content: '原评论', targetType: 'post', targetId: post.id, postId: post.id } })
    const mail = await tx.userNotification.create({ data: { userId: owner, title: '活动', body: '通知', createdAt: before(1000) } })
    const room = await tx.conversation.create({ data: { type: 'direct', members: { create: [{ userId: owner }, { userId: other }] } } })
    const message = await tx.message.create({ data: { conversationId: room.id, senderId: other, type: 'text', content: '私信内容' } })
    const postList = await ask('查看我的帖子', { area: 'posts', scope: 'mine' })
    const comments = await ask('查看我的评论', { area: 'comments', scope: 'mine' })
    const notices = await ask('查看个人通知', { area: 'personal' })
    const chats = await ask('查看我的私信', { area: 'direct' })
    const read = await ask('查看第一个', { area: 'direct', index: 1 }, chats.state)
    const detail = await ask('查看第一条', { area: 'direct', index: 1 }, read.state)
    const refs = [postList, comments, notices, chats, read].flatMap(result => result.state!.refs)
    expect((await readableCommunity(tx, owner, refs)).size).toBe(5)
    expect((await readableCommunity(tx, other, refs)).size).toBe(2)
    await tx.post.update({ where: { id: post.id }, data: { content: '另一个标题' } })
    await tx.comment.update({ where: { id: comment.id }, data: { content: '新评论' } })
    await tx.userNotification.update({ where: { id: mail.id }, data: { body: '新通知' } })
    await tx.message.update({ where: { id: message.id }, data: { content: '更正后的消息' } })
    expect((await readableCommunity(tx, owner, refs)).size).toBe(1)
    expect((await ask('把这个会话标为已读', { area: 'direct', target: 'conversation', index: 1 }, detail.state)).changed).toBeUndefined()
    expect((await ask('把第一条标为已读', { area: 'personal', target: 'item', index: 1 }, notices.state)).changed).toBeUndefined()
    expect((await ask('查看第一条', { area: 'comments', index: 1 }, comments.state)).state).toBeUndefined()
    await tx.conversationMember.deleteMany({ where: { userId: owner, conversationId: room.id } })
    await tx.conversationMember.create({ data: { userId: owner, conversationId: room.id } })
    expect((await readableCommunity(tx, owner, refs)).size).toBe(0)
    expect((await ask('查看第一个', { area: 'direct', index: 1 }, chats.state)).state).toBeUndefined()
  }))
