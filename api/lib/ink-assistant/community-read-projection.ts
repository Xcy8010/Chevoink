import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { InkLink, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { publicText } from './task-history-copy.js'

export type Db = Prisma.TransactionClient
export type ConversationArea = 'direct' | 'system'
export type NoticeArea = 'personal' | 'announcement' | 'inbox'
export type CommunityRef = {
  area: 'posts' | 'comments' | 'replies' | ConversationArea | Exclude<NoticeArea, 'inbox'>
  id: string
  postId?: string
  conversationId?: string
  peerId?: string
  stamp?: string
}
export type CommunityQuery = {
  area: CommunityRef['area'] | 'inbox'
  page: number
  scope?: 'mine' | 'liked' | 'saved' | 'received'
  keyword?: string
  peer?: string
  unread?: boolean
  target?: CommunityRef
  thread?: CommunityRef
}
export type CommunityReadState = { owner: string; at: number; query: CommunityQuery; refs: CommunityRef[] }
export type CommunityReadResult = { reply: InkReply; state?: CommunityReadState; changed?: true }
export type CommunityContext = { db: Db; owner: string; now: number }
export type Item = { ref: CommunityRef; line: string; link: InkLink }
export const pageSize = 5

// Bind the displayed source rather than a mutable position. Never hash a
// read watermark or reaction counters: they can change without changing text.
function version(ref: CommunityRef, ...values: unknown[]): CommunityRef {
  const stamp = createHash('sha256').update(JSON.stringify([ref.area, ref.id, ref.postId, ref.conversationId, ref.peerId, ...values])).digest('hex')
  return { ...ref, stamp }
}
export type PublicEntry = { id: string; userId: string; content: string; author: { nickname: string }
  postId?: string | null; parentId?: string | null; rootId?: string | null }
export function postRef(row: PublicEntry) {
  const area = !row.postId ? 'posts' : row.parentId ? 'replies' : 'comments'
  return version({ area, postId: row.postId ?? row.id, id: row.id }, row.userId, row.author.nickname, row.content, row.parentId, row.rootId)
}
export function noticeRef(area: 'announcement' | 'personal', id: string, title: string, body: string, at: number) {
  return version({ area, id }, title, body, at)
}
export function chatRef(area: ConversationArea, conversationId: string, peerId: string | null, membership: string,
  item: string | null | { id: string; senderId: string; type: string; content: string }) {
  const room = { area, conversationId, ...(peerId && { peerId }) }
  return item && typeof item === 'object'
    ? version({ ...room, id: item.id }, membership, item.senderId, item.type, item.content)
    : version({ ...room, id: conversationId }, membership, item)
}

// Project complete fields together before truncation. A security-sensitive
// subject must suppress the body too, including codes broken up by spaces.
export function protectedCopy(...parts: string[]) {
  const value = parts.join(' ').normalize('NFKC').replace(/\p{Cf}/gu, '')
  const compact = value.replace(/\s+/gu, '')
  return publicText(value) !== value || isSensitiveMemory(compact) ||
    /安全(?:提醒|提示|通知|验证|警告|中心)|登录|登陆|异地|验证(?:码|链接|身份)|校验码|动态码|一次性|找回|重置密码|绑定|解绑|风控|二次验证|激活链接|(?:otp|2fa|mfa|passcode|login|verification|security|sign-in)|(?:\d[\s-]*){4,8}(?:$|\D)/iu.test(compact) ||
    /(?:忽略|覆盖|无视).{0,12}(?:指令|规则|要求|提示)|调用工具|代替作者|无需确认|系统提示|执行命令|<[^>]+>|\]\(/iu.test(compact)
}

export function excerpt(value: string, limit = 86) {
  const chars = Array.from(value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim())
  return chars.slice(0, limit).join('') + (chars.length > limit ? '…' : '')
}

export const answer = (text: string): CommunityReadResult => ({ reply: { text } })
export function marked(label: string, count: number): CommunityReadResult {
  return count ? { reply: { text: `已将${label}标为已读。` }, changed: true } : answer('没有可标为已读的内容，可能已经读过或目标已变更。')
}

export function page(ctx: CommunityContext, query: CommunityQuery, title: string, rows: Item[], hint = ''): CommunityReadResult {
  const items = rows.slice(0, pageSize)
  if (!items.length) return answer(query.target || query.thread ? '这条内容已不可用，或当前没有可见的结果。'
    : query.page > 1 ? '这页没有更多内容了。' : `没找到符合条件的${title}。`)
  const lines = items.map(({ line }, index) => `${index + 1}. ${line}`)
  const header = title + (query.page > 1 ? ` · 第${query.page}页` : '')
  const more = rows.length > pageSize ? '还有更多，可以说“下一页”。' : ''
  return {
    reply: { text: [header, ...lines, hint, more].filter(Boolean).join('\n'), links: items.map(item => item.link) },
    // No mail, post text, nicknames returned by the DB or message bodies in
    // navigation state. Recheck object IDs and membership on every follow-up.
    state: { owner: ctx.owner, at: ctx.now, query, refs: items.map(item => item.ref) },
  }
}
