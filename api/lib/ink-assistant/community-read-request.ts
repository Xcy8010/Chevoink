import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { type CommunityQuery, type CommunityReadState, type CommunityRef, type ConversationArea,
  type NoticeArea, protectedCopy } from './community-read-projection.js'

export type MarkArea = NoticeArea | ConversationArea | 'interactions' | 'followers'
export type Mark = { action: 'mark'; area: MarkArea; refs?: CommunityRef[]; peer?: string; wholeConversation?: true }
type Read = { action: 'read'; query: CommunityQuery } | { action: 'summary'; area?: MarkArea }
export type CommunityReadRequest = (Read | Mark | { action: 'clarify'; reason: 'private' | 'mark' | 'target' | 'unsafe' }) &
  { context?: { owner: string; at: number } }
const ask = (reason: 'private' | 'mark' | 'target' | 'unsafe'): CommunityReadRequest => ({ action: 'clarify', reason })
const read = (query: Omit<CommunityQuery, 'page'> & { page?: number }): Read => ({ action: 'read', query: { page: 1, ...query } })
const areas: Record<string, MarkArea> = {
  通知: 'inbox', 通知中心: 'inbox', 通知和公告: 'inbox', 站内通知和公告: 'inbox', 公告: 'announcement', 站内公告: 'announcement', 网站公告: 'announcement',
  个人通知: 'personal', 站内通知: 'personal', 站内邮件: 'personal', 站内通知邮件: 'personal', 通知邮件: 'personal', 站内信: 'personal',
  私信: 'direct', 私聊: 'direct', 私信会话: 'direct', 系统通知: 'system', 系统消息: 'system',
  互动消息: 'interactions', 互动通知: 'interactions', 新关注: 'followers', 新粉丝: 'followers',
}
function areaFor(label: string) {
  return Object.prototype.hasOwnProperty.call(areas, label) ? areas[label] : undefined
}

function atIndex(label: string) {
  const value = /^第?([一二三四五六七八九十]|[1-9]\d?)(?:条|个|篇|封|则|楼|帖)?$/u.exec(label)?.[1]
  return value ? (Number(value) || '一二三四五六七八九十'.indexOf(value) + 1) - 1 : -1
}
function pick(previous: CommunityReadState, label: string) {
  if (/^(?:这|那|刚才那|上面那)?(?:个|条|篇|封|则|帖)?$/u.test(label) && previous.refs.length === 1) return previous.refs[0]
  return previous.refs[atIndex(label)]
}
function follow(phrase: string, previous: CommunityReadState): CommunityReadRequest | undefined {
  const more = /^(?:再|翻到)?(下一页|上一页|再来一页|第([1-9]\d{0,2})页)$/u.exec(phrase)
  if (more) return read({ ...previous.query, page: Number(more[2]) || Math.max(1, previous.query.page + (more[1] === '上一页' ? -1 : 1)) })
  const match = /^((?:第?[一二三四五六七八九十\d]+|这|那|刚才那|上面那)(?:个|条|篇|封|则|帖(?!子)|楼)?)?(帖子|评论|回复|通知|公告|私信|消息|会话|邮件)?的?(原文|全文|详情|内容|评论区?|回复|跟帖)?$/u.exec(phrase)
  if (!match || (!match[1] && !match[3] && !['评论', '回复'].includes(match[2]))) return
  const ref = pick(previous, match[1] ?? '')
  if (!ref) return ask('target')
  const category = match[2]
  if ((category === '公告' && ref.area !== 'announcement') || (category === '邮件' && ref.area !== 'personal') ||
    (category === '通知' && !['personal', 'announcement'].includes(ref.area)) || (category === '私信' && ref.area !== 'direct') ||
    (category === '会话' && !ref.conversationId) || (category === '帖子' && ref.area !== 'posts') ||
    (['评论', '回复'].includes(category) && !ref.postId)) return ask('target')
  if (/评论|回复|跟帖/u.test(match[3] ?? '') || (category === '评论' && ref.area === 'posts') || (category === '回复' && ref.area !== 'replies')) {
    if (!ref.postId) return
    return read({ area: ref.area === 'posts' ? 'comments' : 'replies', thread: ref })
  }
  return read({ area: ref.area, target: ref })
}

const directPeer = /^(?:(?:我)?(?:和|跟|与))?(.{1,64}?)(?:发给我|给我发|发来|给我)?的(?:私信|私聊)(?:会话|记录|内容|消息)?$/u
function peerOf(value: string) {
  const name = directPeer.exec(value)?.[1]?.replace(/^@/u, '')
  if (name && !/^(?:我|我的|别人|他|她|对方|他们|所有|全部|未读|最近|最新|收到|我收到)$/u.test(name)) return name
}

function marking(phrase: string, previous?: CommunityReadState): CommunityReadRequest | undefined {
  if (!/标(?:记)?(?:为|成)?已读|设为已读|一键已读/u.test(phrase)) return
  // Exact author imperatives only. A naked "已读", question, excerpt, or a
  // compound request cannot expand the target to an entire inbox.
  const match = /^(?:把|将)?(.{0,84}?)(?:标(?:记)?(?:为|成)?已读|设为已读|一键已读)$/u.exec(phrase)
  if (!match) return ask('mark')
  const what = match[1].replace(/^我的?/u, '')
  const all = /^(?:全部|所有|全部的|所有的|全体)|(?:全部|都|全)$/u.test(what) || phrase.endsWith('一键已读')
  const label = what.replace(/^(?:全部|所有|全体)的?/u, '').replace(/(?:全部|都|全)$/u, '').replace(/^未读的?/u, '')
  const area = areaFor(label)
  if (all) return area ? { action: 'mark', area } : ask('mark')
  if (previous && /^(?:这个|当前)(?:私信)?会话$/u.test(label)) {
    const target = previous.query.target ?? pick(previous, '')
    if (!target?.conversationId || !['direct', 'system'].includes(target.area) || (label.includes('私信') && target.area !== 'direct')) return ask('mark')
    return { action: 'mark', area: target.area as ConversationArea, refs: [target], wholeConversation: true,
      context: { owner: previous.owner, at: previous.at } }
  }
  const selected = /^(第?[一二三四五六七八九十\d]+(?:个|条|封|则)?|这(?:个|条|封|些|一?页)|刚才那条|那条)?(.*)$/u.exec(label)
  const source = selected?.[2] ? areaFor(selected[2]) : undefined
  if (previous && (!selected?.[2] || source)) {
    const stated = selected?.[1] ?? ''
    const ref = pick(previous, stated)
    const refs = /^这(?:些|一?页)$/u.test(stated) ? previous.refs : ref ? [ref] : []
    const selectedArea = source ?? previous.query.area
    if (!refs.length || !['inbox', 'personal', 'announcement', 'direct', 'system'].includes(selectedArea)) return ask('mark')
    if (!refs.every(r => r.area === selectedArea || (selectedArea === 'inbox' && (r.area === 'personal' || r.area === 'announcement')))) return ask('mark')
    if (refs.some(r => r.conversationId && r.id !== r.conversationId)) return ask('mark')
    return { action: 'mark', area: selectedArea as MarkArea, refs, context: { owner: previous.owner, at: previous.at } }
  }
  const peer = peerOf(label)
  if (peer && !protectedCopy(peer)) return { action: 'mark', area: 'direct', peer }
  return ask('mark')
}

function posts(phrase: string, search: boolean, quoted?: string): CommunityReadRequest | undefined {
  const related = /社区|帖子|发帖|贴子|帖$|评论|跟帖|回复我的|谁回复了我|收到的回复|我的回复/u.test(phrase)
  if (!related || /(?:别人的|他人的|她的|他的|其他人的)(?:收藏|点赞|赞过)/u.test(phrase)) return
  const scope = /^(?:我收到的|收到的|回复我的|谁回复了我|我的帖子下的)/u.test(phrase) ? 'received'
    : /^(?:我|我的)(?:在社区)?收藏/u.test(phrase) ? 'saved'
    : /^(?:我|我的)(?:在社区)?(?:点赞|点过赞|赞过|喜欢)/u.test(phrase) ? 'liked'
    : /^(?:我的|我(?:在社区)?(?:发|写|评论|回复|发布|发表))/u.test(phrase) ? 'mine' : undefined
  const area = /回复|跟帖/u.test(phrase) ? 'replies' : /评论/u.test(phrase) ? 'comments' : 'posts'
  if (scope === 'saved' && area !== 'posts') return
  // Decide the channel and collection only from the author's instruction.
  // A quoted keyword can mention "我的评论" or "私信" without selecting them.
  const keyword = quoted ?? phrase.replace(/^(?:我收到的|收到的|回复我的|谁回复了我|我的帖子下的|我的?|在社区|社区里?|公开|最近|最新|全部|所有|发布过?|发表过?|发过?|写过?|收藏过?|点赞过?|点过赞|赞过|喜欢|关于|包含|有关|的)+/u, '')
    .replace(/^(?:搜索|搜一下|搜搜|搜|查找|找找|找)/u, '').replace(/^关于/u, '')
    .replace(/(?:相关的?|的)?(?:帖子|贴子|帖|评论|回复|跟帖|发帖|动态|话题)(?:有哪些|列表|内容)?$/u, '')
    .replace(/^(?:话题|帖子|评论|回复)(?:中|里|[:：])?/u, '').replace(/^#(.+?)#?$/u, '$1').trim()
  if (!search && !scope && keyword && !/社区|帖子|帖$|话题/u.test(phrase)) return
  if (!search && !scope && !/社区|帖子|帖$|话题|公开/u.test(phrase)) return
  if (quoted === '' || keyword.length > 64 || protectedCopy(keyword)) return ask('unsafe')
  return read({ area, scope, keyword: keyword || undefined })
}

export function communityReadRequest(text: string, previous?: CommunityReadState): CommunityReadRequest | undefined {
  if (!text || text.length > 300 || /[\r\n]/u.test(text)) return
  const original = text.trim().normalize('NFKC')
  const raw = original.replace(/[,。 ]*(?:但|并)?(?:不要|不用|别|不)标(?:记)?(?:为|成)?已读[。!]*$/u, '')
  const { quoted, masked } = maskAuthorQuotations(raw)
  if (quoted.length > 1 || quoted.some(q => !q.closed || q.kind === 'code')) return
  const outside = masked.replace(/[\s\p{Cf}]/gu, '')
  if (/不要|不必|不许|不用|不能|不准|别(?:查|看|读|标|动)|禁止|不(?:查|看|读|标)|如果|假设|比如|示例|模拟|翻译|台词|引用|转述|附件|提醒我|如何|怎么|请问能否|发私信|发个私信|发一条私信|转发|发送|帮我回复|帮我评论|写一|代发|发个帖|发一条帖/u.test(outside)) return
  const q = quoted[0]
  const value = q ? raw.slice(q.contentStart, q.contentEnd).trim() : ''
  const clean = (q ? raw.slice(0, q.start) + '◎' + raw.slice(q.end) : raw).replace(/[\s\p{Cf}]/gu, '')
    .replace(/^(?:小墨[,、]?)?(?:请你?|麻烦你?|帮我|替我|给我|我想|我要){0,4}/u, '').replace(/[。!~]+$/u, '')
  const mark = marking(clean, previous)
  if (mark) return q || original !== raw ? ask('mark') : mark
  const verb = /^(?:在社区(?:里|中)?|去社区|到社区)?(?:查看|看看|看一下|看一看|看下|看|查一下|查查|查下|查询|查找|查|搜索|搜一下|搜搜|搜|找一下|找找|找|打开|读一下|读读|读|列出|列一下|显示|告诉我|有哪些|有什么|有没有|有多少|还有多少|有几条)/u.exec(clean)?.[0] ?? ''
  const rest = clean.slice(verb.length).replace(/[吗呢呀啊?]+$/u, '').replace(/^条(?=未读)/u, '')
  if (!rest) return
  if (previous && !q) {
    const next = follow(rest, previous)
    if (next) return { ...next, context: { owner: previous.owner, at: previous.at } }
  }
  const count = /多少|几条|未读数|未读汇总|未读统计|有没有/u.test(clean)
  const base = rest.replace(/^(?:我的?|还有|有|最近的?|最新的?|收到的|全部|所有|未读的?|多少条?|几条)+/u, '')
  const category = base.replace(/(?:里|中)?(?:还有?|有)?(?:多少|几条|什么|哪些)?(?:条)?(?:未读(?:数|汇总|统计)?|消息|内容|列表|记录|有哪些)?$/u, '')
  const area = areaFor(base) ?? areaFor(category)
  if (!q && (area || /^(?:我(?:的|有)?)?(?:还有?|有)?(?:多少条?|几条)?未读(?:消息|汇总|统计|数|通知|站内消息)?$|^(?:我的?)?(?:站内消息|消息|消息中心)(?:还有几条未读|有多少未读)?$/u.test(rest))) {
    if (!area || area === 'interactions' || area === 'followers' || count || (!verb && /未读/u.test(rest) && !/哪些|什么/u.test(clean))) {
      return { action: 'summary', area }
    }
    return read({ area, unread: rest.includes('未读') })
  }
  const peer = peerOf(rest)
  if (verb && peer && !/别人|他人|其他人|她的|他的|他们|别人之间|之间|发给他|发给她/u.test(peer)) {
    const name = peer === '◎' ? value : peer
    if (!name || name.length > 64 || name.includes('◎') || protectedCopy(name)) return ask('unsafe')
    return read({ area: 'direct', peer: name })
  }
  if (/私信|私聊/u.test(rest)) return verb ? ask('private') : undefined
  if (!verb && !/^(?:我的?|社区|公开|最近|最新|谁回复了我)/u.test(rest)) return
  return posts((verb.includes('社区') ? '社区' : '') + rest, /搜|找/u.test(verb), q ? value : undefined)
}
