import { z } from 'zod'
import { protectedCopy, type CommunityQuery, type CommunityRef } from './community-read-projection.js'
import type { CommunityReadRequest } from './community-read-request.js'
import { validCommunityText, type CommunitySendRequest } from './community-send-request.js'
import { failed, label, liveOffer, previous, receipt, supplied } from './personal-common.js'
import { privateChoice, send } from './private-actions.js'
import { inkTool, type InkTool, type ToolContext } from './tool-contract.js'

const channels = ['inbox', 'announcement', 'personal', 'direct', 'system'] as const
const posts = ['posts', 'comments', 'replies'] as const
const markArea = z.enum([...channels, 'interactions', 'followers'])
const text = label.max(64)
const index = z.int().min(1).max(5)
const page = z.int().min(1).max(1000).optional()
const group = '社区消息'
const stale = () => failed('选择与最近列表不符或已过期，请重新查询或澄清范围')

async function snapshot(ctx: ToolContext) {
  const state = (await previous(ctx))?.communityRead
  if (state?.owner === ctx.owner && state.at <= ctx.now && ctx.now - state.at <= 300000) return state
}

async function read(ctx: ToolContext, request: CommunityReadRequest) {
  const { studio, owner, entry, now } = ctx
  if (!studio.communityRead) return failed('当前环境无法读取站内消息')
  const denied = await studio.access(owner)
  if (denied) return receipt(denied)
  const result = await studio.communityRead(owner, request, now)
  entry.noArchive = entry.accountContext = entry.communityPrivate = true
  entry.communityRead = result.state
  const reply = { ...result.reply, ...(result.changed && { messagesChanged: true as const }) }
  return receipt(reply, request.action === 'summary' || !!result.state && request.action === 'read' || !!result.changed, {
    ...(request.action === 'mark' && { changed: !!result.changed }),
    ...(result.state && { area: result.state.query.area, page: result.state.query.page, displayed: result.state.refs.length }),
  })
}

function sameArea(ref: CommunityRef, area: string) {
  return ref.area === area || area === 'inbox' && (ref.area === 'announcement' || ref.area === 'personal')
}

const query = z.strictObject({
  area: z.enum([...channels, ...posts]), page, keyword: text.optional(), peer: text.optional(),
  scope: z.enum(['mine', 'liked', 'saved', 'received']).optional(), unread: z.boolean().optional(),
  index: index.optional().describe('查看上一页结果中一条的详情，或进入帖子评论/评论回复'),
  previousPage: z.literal(true).optional().describe('沿用上次范围翻页，省略 page 时前进一页'),
})

async function lookup(ctx: ToolContext, args: z.infer<typeof query>) {
  const { area, index, keyword, peer, scope, unread, page, previousPage } = args
  if (previousPage || index) {
    if (previousPage && index || keyword || peer || scope || unread !== undefined) return stale()
    const state = await snapshot(ctx)
    if (!state) return stale()
    const context = { owner: state.owner, at: state.at }
    if (previousPage) {
      if (state.query.area !== area) return stale()
      return read(ctx, { action: 'read', query: { ...state.query, page: page ?? state.query.page + 1 }, context })
    }
    const ref = state.refs[index! - 1]
    if (!ref) return stale()
    const child = area === 'comments' && ref.area === 'posts' || area === 'replies' && ref.area === 'comments'
    if (!child && !sameArea(ref, area)) return stale()
    const target: CommunityQuery = child ? { area, thread: ref, page: page ?? 1 }
      : { area: ref.area, target: ref, page: page ?? 1 }
    return read(ctx, { action: 'read', query: target, context })
  }
  const publicArea = area === 'posts' || area === 'comments' || area === 'replies'
  if ((keyword || scope) && !publicArea || peer && area !== 'direct' || publicArea && unread !== undefined ||
      scope === 'saved' && area !== 'posts' || scope === 'received' && area === 'posts' ||
      keyword && protectedCopy(keyword) || peer && protectedCopy(peer)) return failed('查询条件与所选范围不符或包含敏感信息')
  return read(ctx, { action: 'read', query: { area, keyword, peer, scope, unread, page: page ?? 1 } })
}

const mark = z.strictObject({
  area: markArea, target: z.enum(['all', 'page', 'item', 'conversation', 'peer']),
  index: index.optional(), peer: text.optional(),
})
async function markRead(ctx: ToolContext, { area, target, index, peer }: z.infer<typeof mark>) {
  if ((target === 'peer') !== !!peer || (target === 'item' || target === 'conversation') !== !!index) return stale()
  if (target === 'all') return read(ctx, { action: 'mark', area })
  if (peer) return area === 'direct' && !protectedCopy(peer) && supplied(ctx, peer)
    ? read(ctx, { action: 'mark', area, peer }) : stale()
  const state = await snapshot(ctx)
  if (!state || area === 'interactions' || area === 'followers') return stale()
  const selected = target === 'conversation' && state.query.target
  const refs = selected && index === 1 ? [selected] : index ? state.refs.slice(index - 1, index) : state.refs
  if (!refs.length || refs.some(ref => !sameArea(ref, area))) return stale()
  const conversation = target === 'conversation'
  if (conversation && (area !== 'direct' && area !== 'system' || !refs[0].conversationId) ||
      !conversation && refs.some(ref => ref.conversationId && ref.id !== ref.conversationId)) return stale()
  return read(ctx, { action: 'mark', area, refs, ...(conversation && { wholeConversation: true }),
    context: { owner: state.owner, at: state.at } })
}

const draft = z.strictObject({
  destination: z.enum(['post', 'comment', 'reply', 'direct']),
  content: z.string().min(1).max(4000), conversation: z.literal(true).optional(), index: index.optional(), nickname: text.optional(),
})
async function preview(ctx: ToolContext, { destination, content, index, nickname, conversation }: z.infer<typeof draft>) {
  if (!ctx.studio.communitySend) return failed('当前环境无法生成发送预览')
  if (!validCommunityText(content) || !supplied(ctx, content) && protectedCopy(content)) return failed('请提供适合发送的正文')
  if (conversation && (destination !== 'direct' || nickname || index)) return stale()
  let request: Extract<CommunitySendRequest, { kind: 'preview' }>
  if (destination === 'post' && !index && !nickname) {
    request = { kind: 'preview', content, destination: { kind: 'post' } }
  } else if (destination === 'direct' && nickname && !index && supplied(ctx, nickname) && !protectedCopy(nickname)) {
    request = { kind: 'preview', content, destination: { kind: 'direct', nickname } }
  } else {
    if (!index && !conversation || nickname) return stale()
    const state = await snapshot(ctx)
    const ref = conversation ? state?.query.target : state?.refs[index! - 1]
    if (!state || !ref?.stamp) return stale()
    const source = { owner: state.owner, at: state.at, ref }
    if (destination === 'direct' && ref.area === 'direct' && ref.conversationId && ref.peerId) {
      request = { kind: 'preview', content, source, destination: { kind: 'direct',
        conversationId: ref.conversationId, peerId: ref.peerId,
        ...(ref.id !== ref.conversationId && { messageId: ref.id }) } }
    } else if (ref.postId && (destination === 'comment' && ref.area === 'posts' && ref.id === ref.postId ||
        destination === 'reply' && (ref.area === 'comments' || ref.area === 'replies'))) {
      request = { kind: 'preview', content, source, destination: { kind: 'comment', postId: ref.postId,
        ...(destination === 'reply' && { parentId: ref.id }) } }
    } else return stale()
  }
  const reply = await send(ctx, request)
  return receipt(reply, false, {}, reply.component?.kind === 'communitySend' && liveOffer(ctx, ctx.entry.communitySendOffer))
}

export const communityTools: InkTool[] = [
  inkTool('community_read', group, '查社区帖子、评论、回复(keyword/scope)，站内通知和公告(inbox)、个人通知邮件(personal)、本人私信(direct，可填 peer)或系统消息。原文仅本人可见。', query, 'read', lookup),
  inkTool('community_unread', group, '查本人未读数，不读取或标记正文。省略 area 查总数及分项。', z.strictObject({
    area: markArea.optional(),
  }), 'read', (ctx, { area }) => read(ctx, { action: 'summary', area })),
  inkTool('community_mark_read', group, '按本人明确指定的范围标记已读。all 仅用于明确全部，page 为刚才一页，item 按序号，conversation 按消息序号标整个会话，peer 按私信昵称。', mark, 'write', markRead),
  inkTool('community_send_preview', group, '仅生成帖子、评论、回复或私信预览。按用户要求拟稿或沿用其原文。评论/回复按刚才列表序号，私信指定明确昵称、序号或 conversation=true 回复当前会话。仅本人点击卡片后提交。', draft, 'confirm', preview),
  inkTool('community_send_cancel', group, '取消最近尚未确认的社区发送预览，不能撤回已发送的消息。', z.strictObject({}), 'write', async ctx => {
    const prior = await previous(ctx)
    const offer = prior?.communitySendOffer
    if (!prior || !offer || offer.version !== 1 || offer.owner !== ctx.owner || offer.turnId !== prior.turn.id ||
        offer.deadline <= ctx.now || offer.deadline > ctx.now + 300000) return stale()
    const reply = await privateChoice(ctx, { kind: 'communitySendCancel', offerId: prior.turn.id })
    const stored = await ctx.tx.entry(prior.turn.id)
    return receipt(reply, !!stored && stored.epoch === ctx.tx.account.epoch && !stored.hidden &&
      stored.phase === 'done' && !stored.communitySendOffer && !stored.turn.reply.component)
  }),
]
