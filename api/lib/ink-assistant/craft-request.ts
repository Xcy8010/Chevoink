import { chapterNumber, numeric, rangeDash } from '../agent/writing-target-range.js'

type Shelf = 'skill' | 'style'
type List = { kind: 'shelf'; shelf: Shelf; enabled: boolean; search: string; page: number; source?: { novelId: string; sessionId?: string } }
type Change =
  | { kind: 'toggle'; shelf: Shelf; name: string; enable: boolean }
  | { kind: 'sample'; orders: number[]; name: string }
  | { kind: 'study'; name: string }
export type CraftCommand = (List | Change) & { bookTitle?: string }
export type CraftOffer = {
  version: 1; owner: string; turnId: string; deadline: number; novelId: string; title: string; sessionId?: string
  command: CraftCommand; stage: 'preview' | 'apply' | 'page'; stamp: string; readApproved?: true
}
export type CraftRequest = CraftCommand | { kind: 'confirm'; offer: CraftOffer }

// These are shortcuts to inspect metadata or *offer* a Studio operation. The
// author's writing instructions and recommendations still belong to the Agent.
// No text or previous message can confirm a change, including "yes" and "go on".
const named = (text: string) => {
  const quoted = text.trim().match(/^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/u)
  if (quoted) {
    const inner = (quoted[1] ?? quoted[2] ?? quoted[3] ?? quoted[4]).trim()
    return inner.length <= 160 ? inner : ''
  }
  const value = text.trim()
  return value.length <= 160 && !/[，。！？,!?；;“”「」『』《》"\n]/u.test(value) ? value : ''
}
const bookshelf = (label: string): Shelf => label.includes('技能') ? 'skill' : 'style'
const ordinal = new RegExp('^第?(' + numeric + ')章?$', 'u')
const between = new RegExp('^(?:第)?(' + numeric + ')章?(?:到|至|' + rangeDash + ')第?(' + numeric + ')章$', 'u')

function chapters(text: string): number[] {
  const source = text.replace(/\s+/gu, '')
  const first = source.match(new RegExp('^前(' + numeric + ')章$', 'u'))
  const range = source.match(between)
  if (range || first) {
    const start = first ? 1 : chapterNumber(range![1])
    const end = chapterNumber(first ? first[1] : range![2])
    return start && end && end >= start && end - start < 12
      ? Array.from({ length: end - start + 1 }, (_, i) => start + i) : []
  }
  if (!source.endsWith('章')) return []
  const indexes = source.split(/[和、与及，,]/u).map(piece => chapterNumber(piece.match(ordinal)?.[1] ?? ''))
  return indexes.length <= 12 && indexes.every((i): i is number => i !== null) ? [...new Set(indexes)] : []
}

function change(text: string): Change | undefined {
  const sample = text.match(/^(?:从|用|把|拿|将|基于)(.{1,90}?章)(?:的正文|的内容)?[，,\s]*(?:来)?(?:提取|新建|创建|保存为|存为|生成)(?:一份|一个)?(?:我的|私人)?文笔(?:样本|样章)?(?:[，,\s]*(?:取名|命名|名|叫)(?:为|叫)?\s*(.+))?$/u)
  if (sample) {
    const orders = chapters(sample[1])
    const name = named(sample[2] ?? '')
    if (orders.length && (!sample[2] || name)) return { kind: 'sample', orders, name }
    return
  }
  const study = text.match(/^(?:开始)?学习(?:我的|私人)?文笔\s*(.+)$/u)
  if (study && named(study[1])) return { kind: 'study', name: named(study[1]) }
  const action = text.match(/^(启用|开启|打开|使用|切换到|停用|禁用|关闭|取消使用)(?:当前|我的|私人)?(文笔|技能)\s*(.*)$/u)
  const suffix = text.match(/^(启用|开启|打开|使用|停用|禁用|关闭|取消使用)(.+?)(?:这个|这份|这项)?(文笔|技能)$/u)
  const replace = text.match(/^(?:把|将)?(?:当前)?(文笔|技能)(?:切换到|换成|改用|改成|切换为)\s*(.+)$/u)
  if (!action && !suffix && !replace) return
  const enable = !/^(?:停用|禁用|关闭|取消使用)/u.test(text)
  const shelf = bookshelf(action?.[2] ?? suffix?.[3] ?? replace![1])
  const raw = action?.[3] ?? suffix?.[2] ?? replace![2]
  const name = named(raw)
  if (!name && (raw || enable || shelf !== 'style')) return
  if (name && !/^[“「『"]/u.test(raw) && /(?:写|创作|修改|继续|然后|顺便|再帮|怎么样|怎么用|好吗|吗|呢|吧|并)/u.test(name)) return
  return { kind: 'toggle', shelf, name, enable }
}

function list(text: string): List | undefined {
  const page = Number(text.match(/第([1-9]\d{0,4})页$/u)?.[1] ?? 1)
  const query = text.replace(/第[1-9]\d{0,4}页$/u, '').trim()
  const search = query.match(/^(?:在)?(技能|文笔)(?:库|目录)?(?:里|中)?(?:搜索|查找|检索)\s*(.+)$/u)
    ?? query.match(/^(?:搜索|查找|检索)(?:我的)?(技能|文笔)(?:库)?\s*(.+)$/u)
  if (search && named(search[2])) return { kind: 'shelf', shelf: bookshelf(search[1]), page, search: named(search[2]), enabled: false }
  const match = query.match(/^(?:看看|查看|看一下|看下|列出|列一下|显示|查一下|查查|查询|打开)?(?:我|本人|目前|现在|当前|正在用|启用了哪些|已启用|已安装|可用|所有|全部|有哪些|都有哪些|有什么|的){0,7}(文笔|技能)(?:库|列表|清单|目录)?(?:里)?(?:都)?(?:有哪些|有什么|有几个|是什么|用的是哪个|是哪个|用了哪些|启用了哪些|有哪些可用的|呢)?$/u)
  if (!match) return
  return { kind: 'shelf', shelf: bookshelf(match[1]), page, search: '', enabled: /启用|正在用|用了|当前/u.test(query) }
}

export function craftRequest(text: string, previous?: CraftOffer): CraftCommand | undefined {
  if (!text || text.length > 500 || /[\r\n]/u.test(text)) return
  const source = text.trim().replace(/[。！!?？\s]+$/u, '').replace(/^(?:请你|请)?(?:帮我|给我|麻烦你|麻烦)?\s*/u, '')
  if (previous?.stage === 'page' && previous.command.kind === 'shelf' && /^(?:下一页|上一页|再来一页|第[1-9]\d{0,4}页)$/u.test(source)) {
    const page = Number(source.match(/\d+/u)?.[0] ?? previous.command.page + (source === '上一页' ? -1 : 1))
    return { ...previous.command, bookTitle: previous.title, source: { novelId: previous.novelId, sessionId: previous.sessionId }, page: Math.max(1, page) }
  }
  if (!/技能|文笔/u.test(source)) return
  const outside = source.replace(/「[^」]*」|“[^”]*”|"[^"]*"|『[^』]*』/gu, part => ' '.repeat(part.length))
  const title = outside.match(/(?:给|为|在)?《([^《》]{1,160})》(?:这本书|这部作品)?(?:里|中|的)?/u)
  const subject = title ? source.slice(0, title.index) + source.slice(title.index! + title[0].length) : source
  const commandText = subject.replace(/(?:给|为|在)?(?:这本书|这部作品|当前作品|本书)(?:里|中|的)?\s*/u, '').trim()
  const command = list(commandText) ?? change(commandText)
  if (command) return title ? { ...command, bookTitle: title[1].trim() } : command
}
