import { queue } from '../unit/ink-assistant-personal.fixture.js'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore, type InkStore } from '../../api/lib/ink-assistant/store.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { prisma } from '../../api/lib/prisma.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { available, withWriter } from '../support/ink-assistant-writing.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'

async function actor(db: PrismaClient, owner: string) {
  const f = fixture()
  const store = postgresInkStore(db)
  const boot = (journal: InkStore) => createInkService({ ...f, store: journal, studio: studioBridge(db), now: () => f.state.now })
  const service = boot(store)
  await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
  const chat = async (text: string, args: object, tool = 'community_send_preview') => {
    queue(f, tool, args)
    const input = command({ kind: 'chat', text })
    return { id: input.id, ...await service.execute(owner, input) }
  }
  const decide = async (offerId: string, confirm = true, id = randomUUID()) => {
    const before = f.post.mock.calls.length
    const reply = await service.execute(owner,
      command({ kind: confirm ? 'communitySendConfirm' : 'communitySendCancel', offerId }, 0, id))
    expect(f.post).toHaveBeenCalledTimes(before)
    return reply
  }
  const read = (id: string) => store.locked(owner, journal => journal.entry(id))
  return { chat, decide, read, owner, store, boot, f, service }
}

type Actor = Awaited<ReturnType<typeof actor>>
const nickname = () => '灯塔搭档' + randomUUID().replace(/[^a-f]/gu, '').slice(0, 5)
async function peer(db: PrismaClient, name = nickname()) {
  return db.user.create({ data: { id: randomUUID(), nickname: name, phoneVerifiedAt: new Date(), passwordHash: 'fixture-only' } })
}

// Roll back all community data, private messages and local notification counts
// even on success. Nothing can be observed by an external dispatcher.
function isolated(run: (db: PrismaClient, writer: Actor) => Promise<void>) {
  return withWriter(async owner => {
    const discard = new Error('discard private community fixture')
    await temporaryJournal(owner, async db => {
      const writer = await actor(db, owner)
      await run(db, writer)
      expect(JSON.stringify(writer.f.model.prepare.mock.calls)).not.toContain('conversationId')
      throw discard
    }).catch(error => { if (error !== discard) throw error })
    expect(await prisma.post.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.comment.count({ where: { userId: owner } })).toBe(0)
    expect(await prisma.message.count({ where: { senderId: owner } })).toBe(0)
  })
}

describe.runIf(available)('小墨社区发送预览、确认和撤回权限', () => {
  it('publishes the exact approved plain text once, preserving pending audit and topic links', () => isolated(async (db, writer) => {
    const { chat, decide, read, owner } = writer
    const content = '#海港交流#\n潮水回来了。  **这是正文**\n\n下一行也保留。'
    const preview = await chat('帮我发布一条动态：' + content, { destination: 'post', content })
    expect(preview).toMatchObject({ plain: true, component: { kind: 'communitySend', label: '确认提交帖子' } })
    expect(preview.statusText?.endsWith('\n\n' + content)).toBe(true)
    expect(await read(preview.id)).toMatchObject({ accountContext: true, noArchive: true, communityPrivate: true,
      communitySendOffer: { owner, turnId: preview.id, draft: { content } } })
    expect(await db.post.count({ where: { userId: owner } })).toBe(0)
    const copies = await Promise.allSettled([decide(preview.id), decide(preview.id)])
    for (const copy of copies) if (copy.status === 'rejected') throw copy.reason
    expect(copies.filter(copy => copy.status === 'fulfilled' && copy.value.text.includes('帖子已提交'))).toHaveLength(1)
    const posts = await db.post.findMany({ where: { userId: owner } })
    expect(posts).toMatchObject([{ content, auditStatus: 'pending' }])
    expect(await db.postTopic.count({ where: { postId: posts[0].id } })).toBe(1)
    expect((await db.user.findUniqueOrThrow({ where: { id: owner } })).postCount).toBe(1)
    const consumed = await read(preview.id)
    expect(consumed?.communitySendOffer).toBeUndefined()
    expect(consumed?.turn.reply).toEqual({ plain: true, text: preview.text, statusText: preview.statusText })
  }), 30_000)

  it('previews a direct recipient without creating a conversation, rechecks membership and enforces the stranger limit', () => isolated(async (db, writer) => {
    const { chat, decide, owner } = writer
    const recipient = await peer(db)
    const phrase = '给「' + recipient.nickname + '」发私信：'
    const content = '第一句。\n第二句。'
    const preview = await chat(phrase + content, { destination: 'direct', nickname: recipient.nickname, content: content })
    expect(preview.statusText).toContain(recipient.nickname)
    expect(preview.statusText?.endsWith('\n\n' + content)).toBe(true)
    expect(await db.conversationMember.count({ where: { userId: owner } })).toBe(0)
    await db.$executeRaw`INSERT INTO ink_test_authors VALUES (${recipient.id})`
    const other = await actor(db, recipient.id)
    expect((await other.decide(preview.id)).text).not.toContain('已发送')
    expect(await db.message.count({ where: { senderId: owner } })).toBe(0)
    const clicked = randomUUID()
    const sent = await decide(preview.id, true, clicked)
    expect(sent).toMatchObject({ messagesChanged: true, links: [{ kind: 'message' }] })
    expect((await decide(preview.id, true, clicked)).text).toBe(sent.text)
    const [message] = await db.message.findMany({ where: { senderId: owner } })
    expect(message).toMatchObject({ type: 'text', content })
    const room = message.conversationId
    expect(await db.conversationMember.count({ where: { conversationId: room } })).toBe(2)
    expect((await chat('查看我的私信', { area: 'direct' }, 'community_read')).statusText).toContain(recipient.nickname)
    const follow = await chat('回复第一条私信：第二封', { destination: 'direct', index: 1, content: '第二封' })
    expect(follow.links).toEqual([expect.objectContaining({ kind: 'message', conversationId: room })])
    await decide(follow.id)
    const third = await chat(phrase + '第三封', { destination: 'direct', nickname: recipient.nickname, content: '第三封' })
    const racing = await chat(phrase + '第四封', { destination: 'direct', nickname: recipient.nickname, content: '第四封' })
    await decide(third.id)
    expect((await decide(racing.id)).text).toContain('3 条陌生消息上限')
    expect((await chat(phrase + '第五封', { destination: 'direct', nickname: recipient.nickname, content: '第五封' })).component).toBeUndefined()
    expect(await db.message.count({ where: { conversationId: room } })).toBe(3)
    await db.userFollow.createMany({ data: [
      { followerId: owner, followingId: recipient.id }, { followerId: recipient.id, followingId: owner },
    ] })
    const stale = await chat(phrase + '收件人退出', { destination: 'direct', nickname: recipient.nickname, content: '收件人退出' })
    expect(stale.component?.kind).toBe('communitySend')
    await db.conversationMember.deleteMany({ where: { userId: recipient.id, conversationId: room } })
    await decide(stale.id)
    expect(await db.message.count({ where: { senderId: owner } })).toBe(3)
    expect(await db.conversationMember.count({ where: { userId: owner } })).toBe(1)
  }), 30_000)

  it('targets a selected visible post and parent comment and refuses edited or withdrawn material', () => isolated(async (db, writer) => {
    const { owner, chat, decide } = writer
    const post = await db.post.create({ data: { userId: owner, content: '第一天值班', excerpt: '第一天值班', auditStatus: 'approved' } })
    expect((await chat('查看我的帖子', { area: 'posts', scope: 'mine' }, 'community_read')).statusText).toContain('第一天值班')
    await db.post.update({ where: { id: post.id }, data: { content: '更新于预览之前' } })
    const changed = await chat('评论第一条帖子：原先的首条留言', { destination: 'comment', index: 1, content: '原先的首条留言' })
    expect(changed.component?.kind).not.toBe('communitySend')
    expect(await db.comment.count({ where: { postId: post.id } })).toBe(0)
    expect((await chat('查看我的帖子', { area: 'posts', scope: 'mine' }, 'community_read')).statusText).toContain('更新于预览之前')
    const stale = await chat('评论第一条帖子：首条留言', { destination: 'comment', index: 1, content: '首条留言' })
    expect(stale.component?.kind).toBe('communitySend')
    await db.post.update({ where: { id: post.id }, data: { content: '校订后的帖子' } })
    expect((await decide(stale.id)).text).toContain('没有发送')
    expect(await db.comment.count({ where: { postId: post.id } })).toBe(0)
    await chat('查看我的帖子', { area: 'posts', scope: 'mine' }, 'community_read')
    const first = await chat('在这条帖子下评论：灯已点亮。', { destination: 'comment', index: 1, content: '灯已点亮。' })
    expect(first.links).toEqual([expect.objectContaining({ postId: post.id })])
    await decide(first.id)
    const parent = await db.comment.findFirstOrThrow({ where: { userId: owner, postId: post.id } })
    expect(parent).toMatchObject({ content: '灯已点亮。', parentId: null, auditStatus: 'pending' })
    expect((await chat('查看我的评论', { area: 'comments', scope: 'mine' }, 'community_read')).statusText).toContain(parent.content)
    const reply = await chat('回复第一条评论：船已离岸。', { destination: 'reply', index: 1, content: '船已离岸。' })
    expect(reply.statusText).toContain('灯已点亮。')
    expect(reply.links).toEqual([expect.objectContaining({ commentId: parent.id, postId: post.id })])
    await decide(reply.id)
    const replies = await db.comment.findMany({ where: { parentId: parent.id } })
    expect(replies).toMatchObject([{ userId: owner, rootId: parent.id, postId: post.id, auditStatus: 'pending', content: '船已离岸。' }])
    await chat('查看我的评论', { area: 'comments', scope: 'mine' }, 'community_read')
    const removed = await chat('回复第一条评论：不应提交', { destination: 'reply', index: 1, content: '不应提交' })
    await db.comment.update({ where: { id: parent.id }, data: { auditStatus: 'rejected' } })
    expect((await decide(removed.id)).text).toContain('没有发送')
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).commentCount).toBe(2)
    expect((await db.comment.findUniqueOrThrow({ where: { id: parent.id } })).replyCount).toBe(1)
  }), 30_000)

  it('rejects ambiguous recipients, cancellation, expiration, reauthentication and newly imposed restrictions', () => isolated(async (db, writer) => {
    const { owner, chat, decide, f } = writer
    const first = await peer(db)
    await peer(db, first.nickname)
    const ambiguous = await chat('私信给' + first.nickname + '：你好', { destination: 'direct', nickname: first.nickname, content: '你好' })
    expect(ambiguous.statusText).toContain('同名')
    expect(ambiguous.component).toBeUndefined()
    const cancelled = await chat('发帖：取消测试', { destination: 'post', content: '取消测试' })
    expect((await decide(cancelled.id, false)).text).toContain('已取消')
    await decide(cancelled.id)
    const expired = await chat('发帖：超时测试', { destination: 'post', content: '超时测试' })
    f.state.now += 300_001
    expect((await decide(expired.id)).text).toContain('过期')
    const previousLogin = await chat('发帖：登录版本变化', { destination: 'post', content: '登录版本变化' })
    await db.user.update({ where: { id: owner }, data: { tokenVersion: { increment: 1 } } })
    expect((await decide(previousLogin.id)).text).toContain('没有发送')
    const revoked = await chat('发帖：权限收回测试', { destination: 'post', content: '权限收回测试' })
    await db.accountRestriction.create({ data: { userId: owner, scope: 'post', reason: '隔离测试', clause: '临时收回发帖权限' } })
    expect((await decide(revoked.id)).text).toContain('受到限制')
    expect((await chat('发帖：受限用户', { destination: 'post', content: '受限用户' })).component).toBeUndefined()
    expect(await db.post.count({ where: { userId: owner } })).toBe(0)
    expect(await db.conversationMember.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)

  it('rolls back a real post when interrupted before the owner transaction commits', () => withWriter(async owner => {
    const interruption = new Error('simulated interrupted journal')
    await expect(temporaryJournal(owner, async db => {
      const { chat, boot, store } = await actor(db, owner)
      const preview = await chat('发帖：写入后模拟中断', { destination: 'post', content: '写入后模拟中断' })
      const failing: InkStore = { ...store, locked: (id, run) => store.locked(id, async tx => {
        await run(tx)
        expect(await db.post.count({ where: { userId: owner } })).toBe(1)
        expect((await tx.entry(preview.id))?.communitySendOffer).toBeUndefined()
        throw interruption
      }) }
      await boot(failing).execute(owner, command({ kind: 'communitySendConfirm', offerId: preview.id }))
    })).rejects.toBe(interruption)
    expect(await prisma.post.count({ where: { userId: owner } })).toBe(0)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner } })).postCount).toBe(0)
  }), 30_000)
})
