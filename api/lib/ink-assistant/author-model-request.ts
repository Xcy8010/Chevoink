import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'

export type Effort = NonNullable<AgentModelSelection['reasoningEffort']>
export const efforts: Record<Effort, string> = {
  none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
}
type Scope = 'global' | 'novel' | 'session'
export type ModelCommand = {
  kind: 'inspect' | 'change'; task: 'main' | 'chapter_writing'; scope?: Scope; bookTitle?: string
  label?: string; custom?: boolean; effort?: Effort; clear?: true; page?: number
}
export type AuthorModelOffer = {
  version: 1; owner: string; turnId: string; deadline: number; stage: 'read' | 'apply' | 'undo'
  command: ModelCommand; scope: Scope; novelId?: string; title?: string; sessionId?: string
  revision?: number; to?: AgentModelSelection | null; stamp?: string
}
export type AuthorModelRequest = ModelCommand | { kind: 'confirm' | 'cancel'; offer: AuthorModelOffer }

const effortNames = new Map(Object.entries(efforts).flatMap(([key, label]) =>
  [[label, key as Effort], [key, key as Effort]] as const))
const strength = /(?:思考|推理)(?:强度|力度|深度|档位)?(?:设置为|调整为|调整到|调到|调为|改成|改为|换成|设为|调成|切到|切换为|切换到|用|为|选|开到|[:：])?\s*(最高|极高|极低|最少|轻度|关闭|关掉|低|中|高|none|minimal|low|medium|high|xhigh|max)(?:档)?$/iu
const named = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/u

// This only opens a settings review. A change always needs a server-issued
// card, independently of any words in a previous conversation or manuscript.
export function authorModelRequest(raw: string): ModelCommand | undefined {
  if (!raw || raw.length > 400 || /[\r\n]/u.test(raw)) return
  const source = raw.trim().replace(/^(?:请你|请)?(?:帮我|给我|麻烦你|麻烦)?\s*/u, '').replace(/[。！!?？\s]+$/u, '')
  if (!/(?:模型|思考强度|思考档位|推理强度|推理档位)/u.test(source)) return
  const outside = source.replace(/「[^」]*」|“[^”]*”|"[^"]*"|『[^』]*』/gu, part => ' '.repeat(part.length))
  if (/(?:你的|小墨|底层|接口|地址|提供商|内部|密钥|渠道|系统提示|账号密码|不要|不能|不想|示例|比如|如何|怎么|建议|推荐)/u.test(outside)) return
  const book = outside.match(/《([^《》]{1,160})》/u)
  if (book && (!book[1].trim() || /《/u.test(outside.slice(book.index! + book[0].length)))) return
  const withoutBook = outside.replace(/《[^》]*》/gu, '')
  const global = /全局|全部作品|所有作品|所有书|全账号/u.test(withoutBook)
  const session = /当前(?:会话|窗口|对话)|这个(?:会话|窗口|对话)|本(?:会话|窗口|对话)/u.test(withoutBook)
  const novel = !!book || /本书|这部作品|当前作品|当前这本书/u.test(withoutBook)
  if (Number(global) + Number(session) + Number(novel) > 1) return
  const scope = global ? 'global' : session ? 'session' : novel ? 'novel' : undefined
  const task = /主\s*(?:Agent|助手|模型)/iu.test(outside) ? 'main' : 'chapter_writing'
  const base: Pick<ModelCommand, 'task' | 'scope' | 'bookTitle'> = { task, ...(scope ? { scope } : {}), ...(book ? { bookTitle: book[1].trim() } : {}) }
  const noTitle = (book ? source.slice(0, book.index) + source.slice(book.index! + book[0].length) : source)
    .replace(/^(查看|列出|查询|查一下|显示|看看|看一下|重置|移除|取消|清除|设置|修改|切换|更换)(?:当前这本书|当前作品|这部作品|这本书|本书|全局|全部作品|所有作品|所有书|全账号|(?:当前|这个|本)(?:会话|窗口|对话))的?/u, '$1')
  let text = noTitle.replace(/^(?:把|将|为|给|在)?(?:我的)?(?:当前这本书|当前作品|这部作品|这本书|本书|全局|全部作品|所有作品|所有书|全账号|(?:当前|这个|本)(?:会话|窗口|对话))?(?:的|里|中)?/u, '').trim()
  text = text.replace(/^(?:主\s*Agent|主助手)\s*(?:的)?/iu, '主')
  const normalized = text.replace(/\s+/gu, '')
  if (/^(?:(?:查看|列出|看一下|看看|查询|查一下|显示|我|目前|现在|当前|默认|可用|能用|有哪些|有什么|能选|可选|的|写作|正文|创作|主|模型|和|及|推理强度|思考强度|思考档位|列表|清单|档位|公开|价格|倍率|费用|是什么|用哪个|是哪个|用的是|哪个|是多少|支持哪些|第[1-9]\d{0,3}页)){1,16}$/u.test(normalized)
    && /模型|强度|档位/u.test(normalized)) {
    return { ...base, kind: 'inspect', page: Number(normalized.match(/第(\d+)页/u)?.[1] ?? 1) }
  }
  if (/^(?:取消|移除|清除|重置)(?:默认)?(?:写作|正文|创作|主)?模型(?:设置|分配|选择)?$/u.test(normalized) ||
      /^(?:默认)?(?:写作|正文|创作|主)?模型(?:恢复默认|恢复继承|跟随全局)$/u.test(normalized)) {
    return { ...base, kind: 'change', clear: true }
  }
  const tail = text.match(strength)
  let effort: Effort | undefined
  if (tail) {
    const selected = tail[1].toLowerCase().replace(/最少|轻度/u, '极低').replace('关掉', '关闭')
    effort = effortNames.get(selected)
    text = text.slice(0, tail.index).replace(/[，,、\s]*(?:并|并把|并将|把|将|的)?\s*$/u, '').trim()
    if (/^(?:默认)?(?:写作|正文|创作|主)?(?:模型)?$/u.test(text)) return { ...base, kind: 'change', effort }
  }
  const choice = text.match(/^(?:默认)?(?:写作|正文(?:写作)?|创作|主)?模型\s*(?:切换为|切换到|换成|换为|设为|设置为|改为|改成|使用|选用|用|选择|切到|改用|[:：])\s*(.+)$/u)
    ?? text.match(/^(?:设置|选择|切换|修改|更换|改用)(?:默认)?(?:写作|正文|创作|主)?模型(?:为|到|成)?\s*(.+)$/u)
    ?? text.match(/^(?:用|使用)?(.+?)(?:作为|设为|设置为|用作)(?:默认)?(?:写作|正文|创作|主)?模型$/u)
  if (!choice) return
  const name = choice[1].trim()
  const custom = /^(?:自定义|内置)(?:模型)?\s*/u.exec(name)
  const value = name.slice(custom?.[0].length ?? 0).trim()
  const quoted = named.exec(value)
  if (!quoted && /[「」“”『』"《》，,。！？!?；;]|思考|推理|然后|并|继续|写一|怎么样|可以|好吗|了吗|呢|吧|帮我/u.test(value)) return
  const label = (quoted?.slice(1).find(Boolean) ?? value).trim()
  if (!label || label.length > 80) return
  return { ...base, kind: 'change', label, ...(custom ? { custom: custom[0].startsWith('自定义') } : {}), ...(effort ? { effort } : {}) }
}
