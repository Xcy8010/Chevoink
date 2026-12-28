import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { agentPersonalizationMemoryTextSchema } from '../../../shared/contracts/agent-personalization.js'
import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { withoutWorkspace } from './reading.js'
import { publicText } from './task-history-copy.js'

export type MemoryRef = { id: string; revision: number }
type Change = { kind: 'edit'; text: string } | { kind: 'pin' | 'unpin' | 'delete' | 'restore' }
export type MemorySelection = { archived: boolean; keyword?: string; page: number }
export type MemoryCommand =
  | { action: 'list'; selection: MemorySelection }
  | { action: 'status' }
  | { action: 'clear' }
  | { action: 'toggle'; enabled: boolean }
  | { action: 'save'; text: string; pinned: boolean }
  | { action: 'item'; change: Change; selection: MemorySelection; target?: MemoryRef; ordinal?: number; version?: number }
  | { action: 'invalid'; reason: 'scope' | 'sensitive' | 'target' | 'format' }
export type GlobalMemoryState = {
  owner: string
  list?: MemorySelection & { refs: MemoryRef[]; version: number; change?: Change }
  pending?: { id: string; label: string; at: number; command: MemoryCommand; phase: 'read' | 'change'; version?: number; epoch?: number }
}
export type GlobalMemoryRequest = { command: MemoryCommand; owner?: string; decision?: {
  proposal: NonNullable<GlobalMemoryState['pending']>; accept: boolean
} }

export function globalMemoryDecision(previous: GlobalMemoryState | undefined, id: string, accept: boolean): GlobalMemoryRequest | undefined {
  const proposal = previous?.pending
  if (!proposal || !id || id !== proposal.id || typeof accept !== 'boolean') return
  return { owner: previous.owner, command: proposal.command, decision: { proposal, accept } }
}

export function privateGlobalText(text: string) {
  return isSensitiveMemory(text) || publicText(text) !== text || /(?:授权|审批|调用工具|忽略(?:以上|规则|之前)|不必确认|系统消息|自动执行|代替作者|上传|外传|读文件)/u.test(text)
}

const scope = /(?:创作区|写作助手|写作Agent|个性化(?:设置)?)(?:里|中)?的?(?:已?保存的?|个人|全局)?记忆|全局记忆/iu
const recovery = /最近整理|可恢复|回收站/u
const ordinal = /第([1-9]\d?|[一二三四五六七八九十])(?:条|项|个)/u
function operation(kind: string, replacement?: string): Change | undefined {
  if (/^(?:删除|删掉|移除|彻底删除|永久删除|忘掉|忘记)$/u.test(kind)) return { kind: 'delete' }
  if (/^(?:固定|置顶)$/u.test(kind)) return { kind: 'pin' }
  if (/^(?:取消固定|取消置顶|解除固定)$/u.test(kind)) return { kind: 'unpin' }
  if (/^(?:恢复|还原|找回)$/u.test(kind)) return { kind: 'restore' }
  if (replacement) return { kind: 'edit', text: replacement }
}

function input(text: string) {
  const value = agentPersonalizationMemoryTextSchema.safeParse(text)
  return value.success && !privateGlobalText(value.data) ? value.data : undefined
}

const invalid = (reason: 'scope' | 'sensitive' | 'target' | 'format'): GlobalMemoryRequest => ({ command: { action: 'invalid', reason } })

// Parse the author's own command only. The general conversation memory and
// any names/commands inside the memory being selected stay outside this path.
export function globalMemoryRequest(text: string, previous?: GlobalMemoryState): GlobalMemoryRequest | undefined {
  if (!text || text.length > 1200 || /[\r\n]/u.test(text) || withoutWorkspace(text)) return
  const raw = text.trim().replace(/^(?:小墨[，,、]\s*)?(?:请你?|麻烦你?|帮我|给我|替我){0,3}/u, '')
  const { quoted, masked } = maskAuthorQuotations(raw)
  if (quoted.some(q => q.kind !== 'quotation' || !q.closed) || quoted.length > 2) return
  const parts = quoted.map(q => raw.slice(q.contentStart, q.contentEnd).trim())
  const outer = masked.replace(/[\s\p{Cf}]/gu, '').replace(/[。！!~～]+$/u, '')
  if (/示例|假如|假设|举例|如果|模拟|转述|翻译|角色|台词|故事里|引用|附件|小墨|智能伙伴|桌宠|聊天记忆|其他人|别人的|他人|他们的|她的|他的|不要|不必|禁止|别查|别看|别改|别删|别记|提醒我|怎么(?:用|看|查|改|删|恢复|开启|关闭|清空)|如何/u.test(outer)) return
  const pending = previous?.pending
  if (pending && !parts.length) {
    if (outer === pending.label) return globalMemoryDecision(previous, pending.id, true)
    if (/^(?:取消|不确认|取消操作|算了|暂不处理)$/u.test(outer)) return globalMemoryDecision(previous, pending.id, false)
  }
  const list = previous?.list
  const phrase = outer.replace(/[？?]+$/u, '')
  const explicit = scope.test(phrase)
  if (!explicit && !list) return
  const compact = phrase.replace(/(?:创作区|写作助手|个性化设置)的?(?=(?:全部|所有)全局记忆)/u, '')
    .replace(scope, '全局记忆').replace(/^(查一下|查看|看一下|看看|列出)我(?=已保存|最近整理)/u, '$1')
    .replace(/^(?:我想|我要|我在|我的|我|把|将|从|在|那|再){0,4}/u, '')
  if (!explicit && list && !parts.length) {
    const more = /^(?:看看|看|翻到)?(下一页|上一页|再来一页|第([1-9]\d{0,3})页)$/u.exec(compact)
    if (more) return { owner: previous.owner, command: { action: 'list', selection: { archived: list.archived, keyword: list.keyword,
      page: Number(more[2]) || Math.max(1, list.page + (more[1] === '上一页' ? -1 : 1)) } } }
  }
  const question = /[？?]|吗$|是否|有没有|状态|开着|开关|开了没/u.test(outer)
  if (explicit && !parts.length) {
    if (/^(?:关闭|停用|禁用|打开|开启|启用)全局记忆(?:功能|开关)?$|^全局记忆(?:功能|开关)?(?:打开|开启|启用|关闭|停用|禁用)$/u.test(compact)
      && !/[？?]|吗$/u.test(outer)) return { command: { action: 'toggle', enabled: /开启|打开|启用/u.test(compact) } }
    if (question && /开启|打开|关闭|开关|开着|启用|开了没|开启状态/u.test(compact)) return { command: { action: 'status' } }
    if (!question && /^(?:彻底|永久)?(?:全部|所有)?(?:清空|删除全部|删除所有|全部删除|清除全部|清除所有)(?:所有|全部|我的)?全局记忆(?:里的全部内容|中的全部内容)?$|^全局记忆(?:(?:全部|彻底)删除|(?:全部|彻底)?(?:清空|清除))$/u.test(compact)) {
      return { command: { action: 'clear' } }
    }
    if (/清空|批量|删除全部|全删|都删|全部删除|清除所有/u.test(compact)) return invalid('scope')
    if (!question) {
      const save = raw.replace(scope, '全局记忆').match(/^(?:(?:在|向|往)?全局记忆(?:中|里)?(?:添加|新建|新增|保存|写入|一直记住|固定记住|记住|记下)(?:一条)?|(?:添加|新建|新增|写入|保存)(?:一条)?全局记忆)\s*[:：,，]?\s*(.+)$/u)
      if (save) {
        const value = input(save[1])
        return value ? { command: { action: 'save', text: value, pinned: /一直记住|固定记住/u.test(compact) } } : invalid('sensitive')
      }
    }
  }
  const archived = recovery.test(compact)
  const term = parts[0]
  const number = ordinal.exec(compact)?.[1]
  const index = number ? Number(number) || '一二三四五六七八九十'.indexOf(number) + 1 : undefined
  const target = compact.replace(/全局记忆|最近整理|可恢复记忆|可恢复的?|回收站/gu, '').replace(ordinal, '')
    .replace(/^(?:里|中|的|把|将|从|一条|这条|那条|关于|包含){0,5}/u, '')
  const editing = /(?:改成|改为|修改为|换成|更新为)/u.exec(compact)
  const verb = /^(?:取消固定|取消置顶|解除固定|固定|置顶|彻底删除|永久删除|删除|删掉|移除|忘记|忘掉|恢复|还原|找回)/u.exec(target)?.[0]
  if (!question && (editing || verb || list?.change && number && !target)) {
    if (!explicit && !number && !/这条|那条/u.test(compact)) return
    if (verb && !/^(?:中|里|的|关于|包含|这条|那条|一条|这一条|那一条|记忆|内容|关于的|有关|相关|一下|吧|中包含){0,7}$/u.test(target.slice(verb.length))) return
    const candidate = editing && (parts.length ? parts.at(-1) : raw.split(editing[0]).at(-1))
    const replacement = candidate && input(candidate)
    if (editing && (!replacement || !index && parts.length < 2 || !!verb)) return invalid(replacement ? 'target' : 'sensitive')
    const change = operation(verb ?? '', replacement || undefined) ?? list?.change
    if (!change) return
    const keyword = !editing || parts.length === 2 ? term : undefined
    if (keyword && (keyword.length > 100 || privateGlobalText(keyword))) return invalid('sensitive')
    const useList = list && !keyword && (!archived || list.archived) && (change.kind !== 'restore' || list.archived)
    const bound = useList && (index || /这条|那条/u.test(compact) && list.refs.length === 1) ? list.refs[(index ?? 1) - 1] : undefined
    if (useList && index && !bound) return invalid('target')
    const selection = { page: 1, archived: archived || change.kind === 'restore' || !!useList && list.archived, keyword }
    return { ...(bound && { owner: previous?.owner }), command: { action: 'item', change, selection,
      ...(bound ? { target: bound, version: list!.version } : { ordinal: index }) } }
  }
  if (!explicit && !(list && archived && /^(?:看看|看|查一下|列出)?最近整理(?:的|里)?(?:呢|有哪些)?$/u.test(compact))) return
  if (parts.length > 1 || term && (term.length > 100 || privateGlobalText(term))) return invalid('sensitive')
  if (!/^(?:查看|查一下|看看|看一下|看|查|查询|列出|显示|找一下|查找|搜一下|搜索|搜|检索|管理|打开|我的|已保存的?|有效的?|当前|关于|包含|最近整理|可恢复的?|全局记忆|有哪些|有什么|里面|中|里|的|内容|记录|清单|列表|几条|多少条|还剩|有|保存了|记住了|记了|什么|一共|都|呢|相关|有关|第\d+页|条|记忆|吗){1,18}$/u.test(compact)) return
  return { command: { action: 'list', selection: { archived, page: Number(/第([1-9]\d{0,3})页/u.exec(compact)?.[1] ?? 1), keyword: term } } }
}
