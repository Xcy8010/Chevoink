import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { compactInkText as compact, containsCredential as sharedCredential } from '../../../shared/ink-chat-privacy.js'

// Check actual contact values before masking quotations or distinguishing
// a tutorial from an account request. This boundary also covers attachments,
// previous messages, memory and tool results before they reach the provider.
export function containsCredential(raw: string) {
  if (sharedCredential(raw)) return true
  const text = compact(raw)
  return /(?:^|[^\da-zA-Z])(?:\+?86[-.]?)?1[3-9]\d[-.]?\d{4}[-.]?\d{4}(?![\da-zA-Z])|(?:手机|电话|证件|身份证|银行卡)(?:号码?|的|尾号|后四位|是|为|[:=]){0,5}["'“「]?[\d.-]{4,}/iu.test(text) ||
    text.includes('@') && /[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}/iu.test(text)
}

// Inputs are private to their purpose. Allow a verified *percentage* to
// match a percentage only, not a time, a plan tier or an amount in credits.
type Values = Record<string, unknown>
const object = (value: unknown): Values => value && typeof value === 'object' && !Array.isArray(value) ? value as Values : {}
const amount = /(?:[0-9]+(?:[.,][0-9]+)*|[零〇一二三四五六七八九十百千万亿两]+)(?:点[一二三四五六七八九零]+)?(?:万|亿|[kKmM])?/gu
const privateField = /(?:手机(?:的)?(?:号|尾号|后四位|开头|绑定|换绑|是多少|是什么号码)|电话号|邮箱|实名|真实姓名|证件号|身份证|登录(?:地点|地|时间|记录|日志|历史|过的设备|IP)|IP地址|设备(?:ID|标识|指纹|号)|用户(?:ID|编号)|UID|(?:绑定|换绑|绑定的|预留的?)(?:详情|情况|账号|方式|信息|手机号?|邮箱|微信)|支付(?:方式|详情|流水|资料|记录|订单)|(?:交易|充值|消费|购买)(?:明细|流水|订单|记录)|银行卡|登录密码|验证码|密钥|API[-_]?key|后台配置|服务商路由|供应商路由)/iu

export function confidentialRequest(raw: string) {
  if (containsCredential(raw)) return true
  return compact(maskAuthorQuotations(raw).masked).split(/[。!?;,]/u).some(s => {
    if (!privateField.test(s) || /(?:写一|小说|角色|人物|台词|翻译|改写|故事|章节|我在写|教程|假设)/u.test(s)) return false
    return /(?:查|读|看|我的|显示|列出|列一下|告诉|说说|获取|导出|复制|是多少|是什么|开头|尾号|有没有|多少|后四位|脱敏|绑定|修改|重置|更换|换绑|改密|改成|帮我|改一下)/u.test(s) || s.length < 16
  })
}

// For legacy transcripts and third-party task summaries where no original
// field provenance is available. Do not disclose a combined amount even if
// it happens to match the reported reward balance.
const internalField = /(?:bonusBalance|purchasedBalance|dailyAllowance|allowance|used|remaining|charged|reserved|available|balance|price|cost|total|input|output)(?:Milli|Micros|Credits|Tokens|Units)["'”]?(?:[=:]|为|是)|(?:["']?(?:modelConfigId|billingRoute|providerRoute|upstreamCost|accessToken|authToken|sessionToken|resetToken|apiKey|userId)["']?[:=])/iu
const restrictedAmount = /(?:套餐|订阅|会员|可用额度|额度池|上限|限额|总额度|总量|已购|付费额度|耗费|总共(?:可用|剩余)|扣除|扣了)(?:的|每月|每周|每期|一共|总共|总计|总量|一共是|共有|约为|有|含|包含|提供|价值|为|是|可用|剩余|还有|还剩|限额|上限|可用量|封顶|额度|余额|合计|约|[:=]){0,9}(?:[零〇一二三四五六七八九十百千万亿两]+(?:点|百|千|万|亿|积分|额度|条|次|轮)|[0-9][0-9,.]*(?:万|亿|credits?|点(?:数|额度)?|条|轮|次|积分))/iu
const privateData = /(?:真实姓名|实名(?:姓名|信息|名字)?)(?:叫做?|是|为|[:=]|写的(?:是)?|登记为)["'“「]?[\p{Script=Han}·]{2,}|(?:充值|支付|登录(?:IP|地址|设备|记录)?|真实姓名|证件号|邮箱|手机号?|银行卡|内部编号|用户ID|UID|设备标识|IP地址|API[-_]?key|secret|password)(?:地址|信息|号码|记录|详情|尾号|是|为|[:=]|后四位){0,4}[\w+@.*-]{3,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:sk|pk)-[a-z0-9_-]{10,}|(?:^|\D)1[3-9]\d{9}(?:\D|$)/iu
const unverifiedCount = /(?:还[能可]|可用|剩余)(?:以|用|再|聊|对话|发|画|写|说|问|请求|调用|支持|发送|约|大概|生成|回答|剩下|大约|:|是|为)*[\d零一二三四五六七八九十百千万两]+(?:次|轮|句(?:话)?|条消息|条对话|张图|条回复|个问题|个请求|幅图)/u
const conversion = /(?:内部|模型|缓存|上游|输入|输出|计费|计算|平台)(?:换算|折算|倍率|成本|单价|系数|价格|费率).{0,8}\d|(?:供应商|上游|模型路由|内部换算)(?:是|为|[:=])/iu
const undisclosed = /(?:套餐|会员|创作区|聊天|小墨|额度|余额|用量|奖励|已购|扣费|点数|积分|credits?|tokens?|账单|算力|总量|余量|上限|限额|成本|费率)/iu
const countLabel = /(?:预扣|结算|余额|额度|余量|消耗|成本|合计|总共|总量|计费|换算|折算|倍率|费用|总数|扣费|点数|用掉|用了|剩余|还剩|可用|用量|已用|上限|单价|抵扣|赠送|总额|消耗量|花费|扣除|已购|扣了|等于|相当于)(?:约|共|还|可用|是|为|有|剩余|了|达|:|=|不到)*$/u
const rewardAmount = /奖励(?:额度|余额)?(?:还有|还剩|余额|剩余|为|是|:|有)*(\d+(?:,\d{3})*(?:\.\d+)?)(?:个)?(?:credits?|积分|点|额度)?/giu

export function protectedCopy(raw: string, verifiedReward = false) {
  const text = compact(raw)
  if (internalField.test(text) || containsCredential(text) || restrictedAmount.test(text) || privateData.test(text) || unverifiedCount.test(text) || conversion.test(text)) return true
  if (!undisclosed.test(text)) return false
  if (/奖励与已购|已购与奖励|奖励(?:加|和|\+|及)已购/u.test(text)) return true
  const copy = text.replace(rewardAmount, '奖励')
  if (!verifiedReward && copy !== text) return true
  for (const hit of copy.matchAll(amount)) {
    const left = copy.slice(Math.max(0, hit.index - 14), hit.index)
    const right = copy.slice(hit.index + hit[0].length)
    if (/^(?:个)?(?:credits?|tokens?|点额度|额度|积分)/iu.test(right)) return true
    if (!countLabel.test(left) || /^(?:%|年|月|天|日|时|分|:|张|个|本|周|小时|分钟|次使用记录)/u.test(right)) continue
    if (/^(?:$|[。，,；;！!、]|点|条消息|字|元|万|亿|次|轮)/u.test(right)) return true
  }
  return false
}

const financial = /(?:会员|额度|余额|余量|总量|用量|限额|credits?|tokens?|套餐|重置卡|奖励|剩余|还剩|消耗|已用|扣费|占比|还能聊|还能发|还可以发|可用次数|上限|还可以聊|重置时间|用卡门槛)/iu
const digits = (s: string) => s.match(/\d+(?:\.\d+)?/gu) ?? []
type Pool = 'personal' | 'studio' | 'history'
function subjectAt(s: string, index: number): Pool | undefined {
  const lead = s.slice(Math.max(0, index - 82), index)
  const labels = [...lead.matchAll(/小墨|私人助[理手]|聊天(?:额度|用量|剩余)|对话额度|(?:我自己|我这边|我的)(?:的)?(?:额度|用量|还剩)|创作区|创作任务|写作额度|套餐|订阅|会员|(?:plus|pro\d*|ultra|free)(?:档|版)?|重置前|重置后|上个周期|新周期|上周|占比|趋势|各占|消耗分布/giu)]
  const label = labels.at(-1)?.[0]
  if (!label) return
  if (/^(?:小墨|私人助|聊天|对话|我)/u.test(label)) return 'personal'
  if (/^(?:重置|上个|新周|上周|占比|趋势|各占|消耗)/u.test(label)) return 'history'
  return 'studio'
}

function permitted(facts: Values) {
  const times = new Set<string>()
  const percentages: Record<Pool, Set<string>> = { personal: new Set(), studio: new Set(), history: new Set() }
  const counts = new Set<string>()
  const visit = (value: unknown, key: string, pool: Pool) => {
    if (typeof value === 'string') {
      if (/剩余|占比|趋势|时段/u.test(key)) {
        for (const match of value.matchAll(/(\d+(?:\.\d+)?)%/gu)) percentages[pool].add(match[1])
      }
      if (/时间|日期|生效|到期|结束|开始|恢复方式|重置|时段|区间/u.test(key)) digits(value).forEach(n => times.add(n))
    } else if (typeof value === 'number' && /页|数量/u.test(key)) counts.add(String(value))
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => visit(v, k, pool))
  }
  // User-editable fields (including novel names, aliases and biographies)
  // never authorize numbers in an account response.
  for (const key of ['小墨额度', '创作区额度', '当前套餐', '重置卡', '重置记录', '最近一次使用重置卡',
    '最近一次用卡详情', '创作区用量历史', '套餐用量历史']) {
    visit(facts[key], key, key === '小墨额度' ? 'personal' : key === '创作区额度' ? 'studio' : 'history')
  }
  const populated = (Object.keys(percentages) as Pool[]).filter(k => percentages[k].size)
  return { times, percentages, fallback: populated.length === 1 ? populated[0] : undefined,
    counts, reward: object(facts.创作区额度).奖励额度Credits }
}

// Match calendar fields as a unit. Individual digits from another date,
// a plan tier, page number or expiry group cannot establish a current fact.
const calendar = /(?:(?:(\d{4})[-年/])?(\d{1,2})[-月/](\d{1,2})[日号]?T?)?(\d{1,2})[:时点](\d{2})分?|(?:(\d{4})[-年/])?(\d{1,2})[-月/](\d{1,2})[日号]?/gu
function verifiedDates(text: string, facts: Values, groupCounts: Set<number>) {
  const groups = object(facts.重置卡).本页
  const expiring = Array.isArray(groups) ? groups.map(object) : []
  const plan = object(facts.当前套餐)
  const studio = object(facts.创作区额度)
  let invalid = false
  const copy = text.replace(calendar, (match, y, m, d, h, min, year, month, day, index: number) => {
    const clause = text.slice(Math.max(0, index - 60), index).split(/[。;,!?]/u).at(-1) ?? ''
    const next = text.slice(index + match.length, index + match.length + 40).split(/[。;,!?]/u)[0]
    const label = [...clause.matchAll(/重置卡|用卡|会员|套餐|重置|恢复|聊天|小墨|创作区/gu)].at(-1)?.[0]
    const group = (label === '重置卡' || label === '用卡') && /到期|过期/u.test(clause + next)
    const count = /(\d+)张重置卡(?:在|于)?$/u.exec(clause)
    const candidates = group ? expiring.filter(row => !count || row.张数 === Number(count[1])).map(row => row.到期时间)
      : label === '重置' || /^(?:北京时间)?重置/u.test(next) ? [studio.额度重置时间]
      : label === '恢复' || label === '小墨' || label === '聊天' ? [object(facts.小墨额度).下次恢复时间]
      : /生效/u.test(clause + next) ? [object(plan.待生效套餐).生效时间]
      : /到期/u.test(clause + next) ? [plan.会员到期时间]
      : undefined
    if (!candidates) return match
    const verified = candidates.some(value => {
      if (typeof value !== 'string') return false
      const parts = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d) 北京时间$/u.exec(value)
      return parts && [y ?? year, m ?? month, d ?? day, h, min].every((v, i) => v == null || Number(v) === Number(parts[i + 1]))
    })
    if (!verified) invalid = true
    if (group && count) groupCounts.add(index - count[0].length)
    return ' '.repeat(match.length)
  })
  return invalid ? undefined : copy
}

export function validAccountCopy(raw: string, facts?: Values) {
  const text = compact(raw)
  if (protectedCopy(text, !!facts?.创作区额度)) return false
  if (/(?:已(?:经)?(?:为你|帮你)?(?:重置了?(?:你的?)?(?:创作区)?额度|使用了?(?:一张)?重置卡)|额度已(?:经)?重置)/u.test(text)) return false
  if (/重置卡/u.test(text) && /(?:[零一二三四五六七八九十百千万两]+|\d+)张/u.test(text) && !facts?.重置卡) return false
  if (!facts && /(?:重置时间|用卡门槛).{0,16}\d/u.test(text)) return false
  const inventory = facts?.重置卡 && /[\d零一二三四五六七八九十百千万两]张/u.test(text)
  if (!inventory && !financial.test(text) && !/(?:小墨|创作区|私人助[手理]).{0,16}\d+(?:\.\d+)?%/u.test(text) || !/\d|[零一二三四五六七八九十百千万两]+(?:次|条|点|轮|万|个|元|张)/u.test(text)) return true
  if (!facts) return !/(?:小墨|创作区|私人助[手理]).{0,16}\d+(?:\.\d+)?%|(?:额度|余额|剩余用量|剩余次数|可用次数|用量还剩|你还(?:能|可以)(?:再)?(?:聊|发)|消耗|扣费|已用|占比).{0,22}(?:\d|[零一二三四五六七八九十百千万两]+(?:次|条|点|轮|万|元))|(?:还(?:能|剩)|剩余|剩下|余下|用掉|已使用|可用)[^。!?]{0,12}?\d+(?:credits?|tokens?|额度|次对话|条消息|轮对话|点数|%)/iu.test(text)
  const allowed = permitted(facts)
  const withoutReward = text.replace(rewardAmount,
    (full: string, n: string, index: number) => typeof allowed.reward === 'number' && subjectAt(text, index) !== 'personal' &&
      Number(n.replace(/,/gu, '')) === allowed.reward ? '奖励' : full)
  if (withoutReward.search(rewardAmount) >= 0) return false
  if (/\d+(?:credits?|tokens?|点|积分|额度)|(?:总量|总数|底数|已购|绝对|精确|反推|扣了|扣费|收费|单价|余量|换算|折合|折算).{0,12}\d/iu.test(withoutReward.replace(/\d+点(?:钟|半|\d+分)?/gu, ''))) return false
  if (/(?:门槛|低于|高于|小于|大于|阈值|已用|用掉|已消耗)[^。;,]{0,12}\d+(?:\.\d+)?%|\d+(?:\.\d+)?%(?:以下|以上|才可|是门槛)/u.test(withoutReward)) return false
  if (/(?:重置|恢复|到期).{0,32}(?:美东|纽约|伦敦|UTC(?!\+0?8)|GMT(?!\+0?8))/iu.test(withoutReward)) return false
  const cards = object(facts.重置卡)
  const plan = object(facts.当前套餐)
  const tier = plan.套餐名称 ?? object(facts.创作区额度).套餐名称
  const normalized = withoutReward.replace(/[零一二三四五六七八九两](?=张)/gu, s => String('零一二三四五六七八九'.indexOf(s === '两' ? '二' : s)))
  const groupCounts = new Set<number>()
  const copy = verifiedDates(normalized, facts, groupCounts)
  if (copy === undefined || /[零一二三四五六七八九十百千万两]\d*张/u.test(copy)) return false
  for (const hit of copy.matchAll(amount)) {
    const n = hit[0]
    if (!/^\d/u.test(n)) continue
    const right = copy.slice(hit.index + n.length)
    const left = copy.slice(Math.max(0, hit.index - 12), hit.index)
    if (right.startsWith('%')) {
      const pool = subjectAt(copy, hit.index) ?? allowed.fallback
      if (!pool || !allowed.percentages[pool].has(n)) return false
    } else if (right.startsWith('张')) {
      if (!groupCounts.has(hit.index) && (String(cards.可用张数) !== n || typeof cards.可用张数 !== 'number')) return false
    } else if (right.startsWith('天')) {
      if (String(plan.会员剩余天数) !== n) return false
    } else if (/pro$/iu.test(left)) {
      if (typeof tier !== 'string' || compact(tier).toLowerCase() !== 'pro' + n) return false
    } else if (/^[年月日号时分秒点:]/u.test(right) || left.endsWith(':') || left.endsWith('T') || /^\d{4}-/u.test(n + right) || /[-/]\d{0,2}$/u.test(left) || right.startsWith('小时')) {
      if (!allowed.times.has(n) && !allowed.times.has(n.padStart(2, '0'))) return false
    } else if (/^(?:个?月|页|条记录|个作品)/u.test(right)) {
      if (!allowed.counts.has(n)) return false
    } else if (!/^(?:[、.)]|款|步)/u.test(right)) return false
  }
  return true
}
