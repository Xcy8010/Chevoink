import type { CommunityReadState, CommunityRef } from './community-read-projection.js'

type Destination =
  | { kind: 'post' }
  | { kind: 'direct'; nickname: string }
  | { kind: 'direct'; conversationId: string; peerId: string; messageId?: string }
  | { kind: 'comment'; postId: string; parentId?: string }
type Draft = { kind: 'preview'; destination: Destination; content: string; source?: { owner: string; at: number; ref: CommunityRef } }
export type CommunitySendOffer = {
  version: 1; owner: string; turnId: string; deadline: number; stamp: string; draft: Draft
}
export type CommunitySendRequest =
  | Draft
  | { kind: 'confirm' | 'cancel'; offer: CommunitySendOffer }
  | { kind: 'clarify'; need: 'target' | 'body' }

const quote = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/u
const unquote = (value: string) => quote.exec(value)?.slice(1).find(Boolean) ?? value
const missing = (need: 'target' | 'body'): CommunitySendRequest => ({ kind: 'clarify', need })
export function validCommunityText(content: string) {
  return content.length > 0 && content.length <= 4000 && content.trim() === content &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(content.replace(/[\t\r\n]/gu, ''))
}

function selected(label: string, previous?: CommunityReadState): CommunityRef | undefined {
  if (!previous?.refs.length) return
  const index = /第?([一二三四五]|[1-9]\d?)(?:条|个|篇|封|则|楼|帖)/u.exec(label)?.[1]
  if (index) return previous.refs[(Number(index) || '一二三四五'.indexOf(index) + 1) - 1]
  const [first] = previous.refs
  if (previous.refs.length === 1) return first
  if (first.area === 'direct' && previous.refs.every(item => item.area === 'direct' &&
    item.conversationId === first.conversationId && item.peerId === first.peerId)) {
    const target = previous.query.target
    if (target?.area === 'direct' && target.id === first.conversationId && target.conversationId === first.conversationId
      && target.peerId === first.peerId) return target
  }
}

function reference(label: string, content: string, previous?: CommunityReadState): CommunitySendRequest {
  const ref = selected(label, previous)
  if (!ref || !previous) return missing('target')
  const source = { owner: previous.owner, at: previous.at, ref }
  if (ref.area === 'direct' && ref.conversationId && ref.peerId && !/评论|回复区|帖子|动态|跟帖/u.test(label)) {
    return { kind: 'preview', content, source, destination: {
      kind: 'direct', conversationId: ref.conversationId, peerId: ref.peerId,
      ...(ref.id !== ref.conversationId ? { messageId: ref.id } : {}),
    } }
  }
  if (!ref.postId || /私信|私聊|消息|会话|对方|他|她/u.test(label)) return missing('target')
  if (ref.area === 'posts' && ref.postId === ref.id && !/^回复.*(?:评论|回复)$/u.test(label)) {
    return { kind: 'preview', content, source, destination: { kind: 'comment', postId: ref.postId } }
  }
  if ((ref.area === 'comments' || ref.area === 'replies') && !/帖子|动态/u.test(label)) {
    return { kind: 'preview', content, source, destination: { kind: 'comment', postId: ref.postId, parentId: ref.id } }
  }
  return missing('target')
}

// The caller supplies only the author's own unquoted turn. A read result may
// identify an object, never a message body, a nickname to look up, or consent.
export function communitySendRequest(raw: string, previous?: CommunityReadState): CommunitySendRequest | undefined {
  if (!raw || raw.length > 4000) return
  const text = raw.trim().replace(/^(?:请你|请)?(?:帮我|替我|麻烦你)?\s*/u, '')
  const pieces = /^([^\r\n：:]{1,140}?)(?:[，,]?\s*(?:内容|正文)(?:是|为)?\s*[：:]?|[：:])([\s\S]*)$/u.exec(text)
    ?? /^([^\r\n]{1,120}?)\s*(「[^」]+」|“[^”]+”|"[^"]+"|『[^』]+』)$/u.exec(text)
  const header = (pieces?.[1] ?? text).trim().replace(/[，,]$/u, '')
  if (header.length > 140 || /[\r\n]/u.test(header)) return
  const content = unquote((pieces?.[2] ?? '').trim()).trim()
  const post = /^(?:在|向|到)?(?:社区|广场|社区广场)?(?:发|发布|发表|新建)(?:一条|一个|一篇|个|条)?(?:社区)?(?:动态|帖子|帖)(?:到社区)?$/u.test(header)
  const reply = /^(?:回复|回|评论|跟帖|私信回复)(?:(?:本页|刚才|上面)?(?:这|那|第?[一二三四五\d]{1,2})(?:条|个|篇|封|则|楼|帖)?)?(?:的)?(?:私信|消息|会话|帖子|动态|评论|回复)?$/u.test(header)
    || /^(?:回复|回)(?:他|她|对方)(?:的私信|的消息)?$/u.test(header)
    || /^(?:给|在|为|向)(?:本页|刚才|上面)?(?:这|那|第?[一二三四五\d]{1,2})(?:条|个|篇|封|则|楼|帖)?(?:帖子|动态|评论|回复|私信|会话)(?:下|里|下面)?(?:发表|发一条|发)?(?:评论|回复|私信|消息|跟帖)$/u.test(header)
  const recipient = /^(?:给|向|对)\s*(.{1,76}?)\s*(?:发|发送|写|发起)(?:一条|一封|条|个)?(?:私信|私聊消息)$/u.exec(header)
    ?? /^(?:发|发送|写)?(?:一条|一封)?私信(?:给|至|\s+|(?=[@「『“"]))\s*(.{1,76})$/u.exec(header)
  if (!post && !reply && !recipient) return
  if (!validCommunityText(content)) return missing('body')
  if (post) return { kind: 'preview', destination: { kind: 'post' }, content }
  if (reply) return reference(header, content, previous)
  const name = unquote(recipient![1].trim().replace(/^@/u, '')).trim()
  if (!name || name.length > 64 || /[「」『』“”"：:，,。；;!?？！\p{C}]/u.test(name) ||
    /^(?:他|她|对方|它|这人|那人|这位作者|此人|所有人|大家|全部好友|群发|用户|上一个|刚才那位)$/u.test(name)) return missing('target')
  return { kind: 'preview', destination: { kind: 'direct', nickname: name }, content }
}
